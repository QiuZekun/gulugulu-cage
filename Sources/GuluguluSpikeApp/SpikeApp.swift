import AppKit
import Darwin
import Foundation
import GuluguluCore
import SwiftUI

struct HeadlessVerifyOptions: Sendable {
    var repoRoot: URL
    var memoryMB: UInt64 = 512
    var idleBalloonMB: UInt64? = nil
    var touchBurstMB: Int = 280
    var shrinkTargetMB: UInt64 = 200
    var enableGraphics: Bool = false
    var verboseBoot: Bool = false
    var checkpointDir: URL? = nil
    var reportJSONPath: URL? = nil

    static func parse(arguments: [String]) -> HeadlessVerifyOptions {
        var cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        if let execPath = Bundle.main.executableURL?.path,
           let range = execPath.range(of: "/.build/") {
            let rootPath = String(execPath[..<range.lowerBound])
            if FileManager.default.fileExists(atPath: rootPath + "/Package.swift") {
                cwd = URL(fileURLWithPath: rootPath, isDirectory: true)
            }
        }

        var opts = HeadlessVerifyOptions(repoRoot: cwd)
        var idx = 1
        while idx < arguments.count {
            let arg = arguments[idx]
            switch arg {
            case "--repo-root" where idx + 1 < arguments.count:
                opts.repoRoot = URL(fileURLWithPath: arguments[idx + 1], isDirectory: true)
                idx += 1
            case "--memory-mb" where idx + 1 < arguments.count:
                opts.memoryMB = UInt64(arguments[idx + 1]) ?? opts.memoryMB
                idx += 1
            case "--idle-balloon-mb" where idx + 1 < arguments.count:
                opts.idleBalloonMB = UInt64(arguments[idx + 1])
                idx += 1
            case "--touch-burst-mb" where idx + 1 < arguments.count:
                opts.touchBurstMB = Int(arguments[idx + 1]) ?? opts.touchBurstMB
                idx += 1
            case "--shrink-target-mb" where idx + 1 < arguments.count:
                opts.shrinkTargetMB = UInt64(arguments[idx + 1]) ?? opts.shrinkTargetMB
                idx += 1
            case "--enable-graphics":
                opts.enableGraphics = true
            case "--verbose-boot":
                opts.verboseBoot = true
            case "--checkpoint-dir" where idx + 1 < arguments.count:
                opts.checkpointDir = URL(fileURLWithPath: arguments[idx + 1], isDirectory: true)
                idx += 1
            case "--report-json" where idx + 1 < arguments.count:
                opts.reportJSONPath = URL(fileURLWithPath: arguments[idx + 1])
                idx += 1
            default:
                break
            }
            idx += 1
        }
        return opts
    }
}

struct Step01VerificationReport: Codable, Sendable {
    let pid: Int32
    let vmServicePID: Int32?
    let configuredMemoryMB: UInt64
    let configuredNetworkDevices: Int
    let coldBootReadySeconds: Double
    let vsockHandshakeRttMs: Double
    let guestKernel: String
    let guestArch: String
    let guestVsockNsMode: String
    let guestNetInterfaces: [String]
    let guestLoadedModules: [String]
    let guestUserProcs: Int
    let idleHostMemory: HostMemorySample
    let idleGuestMemInfoKB: GuestMemInfoKB
    let preBalloonHostMemory: HostMemorySample
    let preBalloonGuestMemInfoKB: GuestMemInfoKB
    let postBalloonTargetMB: UInt64
    let postBalloonHostMemory: HostMemorySample
    let postBalloonGuestMemInfoKB: GuestMemInfoKB
}

@MainActor
enum HeadlessVerifier {
    static func run(options: HeadlessVerifyOptions) async -> Int32 {
        let pid = ProcessInfo.processInfo.processIdentifier
        print("==> [GuluguluSpikeApp] Headless Step 0.1 verification (PID=\(pid))")
        fflush(stdout)

        var vmConfig = EngineVMConfiguration.defaultGuestArtifacts(baseDirectory: options.repoRoot)
        vmConfig.memorySizeMB = options.memoryMB
        vmConfig.enableGraphics = options.enableGraphics
        if options.verboseBoot {
            vmConfig.kernelCommandLine = "init=/sbin/spike-init console=hvc0 earlycon root=/dev/vda rw noresume init_on_alloc=0 init_on_free=0 loglevel=7 ipv6.disable=1"
        }

        let manager = EngineVMManager(config: vmConfig)
        let vsock = VsockControlClient()

        do {
            _ = try manager.buildVirtualMachine()
            guard manager.configuredNetworkDeviceCount == 0 else {
                fputs("FAIL: expected 0 network devices, found \(manager.configuredNetworkDeviceCount)\n", stderr)
                return 2
            }

            let t0 = try await manager.start()
            guard let vm = manager.virtualMachine else {
                fputs("FAIL: VZVirtualMachine nil after start\n", stderr)
                return 2
            }

            let ready = try await vsock.waitUntilReady(on: vm, bootStart: t0, timeoutSeconds: 10.0)
            print(
                String(
                    format: "==> [Boot] vsock:5000 ready in %.3fs (ping RTT=%.2fms, kernel=%@, arch=%@, NICs=%@, procs=%d)",
                    ready.coldBootSeconds,
                    ready.handshakeRttMs,
                    ready.status.kernel,
                    ready.status.arch,
                    ready.status.net_ifaces.joined(separator: ","),
                    ready.status.user_procs
                )
            )
            fflush(stdout)

            if let idleBalloon = options.idleBalloonMB {
                try manager.setBalloonTargetMemory(megabytes: idleBalloon)
                try await Task.sleep(for: .milliseconds(500))
            } else {
                try await Task.sleep(for: .milliseconds(250))
            }

            let idleStatus = try await vsock.ping(on: vm).value
            let idleHostMem = try MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: vmConfig.rootfsURL)
            print(
                String(
                    format: "==> [Idle] Host total phys_footprint=%.2f MB (App=%.2f MB + VZ[pid=%d]=%.2f MB) | Guest MemUsed=%.2f / %.2f MB",
                    idleHostMem.totalPhysFootprintMB,
                    idleHostMem.appPhysFootprintMB,
                    idleHostMem.vmServicePID ?? -1,
                    idleHostMem.vmServicePhysFootprintMB,
                    idleStatus.meminfo_kb.memUsedMB,
                    idleStatus.meminfo_kb.memTotalMB
                )
            )
            fflush(stdout)

            try await syncCheckpoint(name: "1_idle", dir: options.checkpointDir)

            // Phase 2: Touch temporary pages in Guest and release them inside Guest
            if options.touchBurstMB > 0 {
                _ = try await vsock.touchGuestMemory(mb: options.touchBurstMB, on: vm)
                try await Task.sleep(for: .milliseconds(150))
                _ = try await vsock.releaseGuestMemory(on: vm)
                try await Task.sleep(for: .milliseconds(250))
            }

            let preBalloonStatus = try await vsock.ping(on: vm).value
            let preBalloonHostMem = try MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: vmConfig.rootfsURL)
            print(
                String(
                    format: "==> [Pre-Balloon] Host total phys_footprint=%.2f MB (VZ=%.2f MB) | Guest MemUsed=%.2f / %.2f MB",
                    preBalloonHostMem.totalPhysFootprintMB,
                    preBalloonHostMem.vmServicePhysFootprintMB,
                    preBalloonStatus.meminfo_kb.memUsedMB,
                    preBalloonStatus.meminfo_kb.memTotalMB
                )
            )
            fflush(stdout)

            try await syncCheckpoint(name: "2_pre_balloon", dir: options.checkpointDir)

            // Phase 3: Trigger Virtio Memory Balloon shrink to reclaim idle Guest pages back to macOS
            let expectedInflateMB = Double(options.memoryMB > options.shrinkTargetMB ? options.memoryMB - options.shrinkTargetMB : 0)
            try manager.setBalloonTargetMemory(megabytes: options.shrinkTargetMB)
            var postBalloonHostMem = preBalloonHostMem
            var postBalloonStatus = preBalloonStatus
            for _ in 0..<20 {
                try await Task.sleep(for: .milliseconds(100))
                postBalloonStatus = try await vsock.ping(on: vm).value
                postBalloonHostMem = try MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: vmConfig.rootfsURL)
                if postBalloonStatus.meminfo_kb.memUsedMB >= expectedInflateMB + 35.0 {
                    break
                }
            }
            try await Task.sleep(for: .milliseconds(250))
            postBalloonStatus = try await vsock.ping(on: vm).value
            postBalloonHostMem = try MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: vmConfig.rootfsURL)

            print(
                String(
                    format: "==> [Post-Balloon -> %llu MB] Host total phys_footprint=%.2f MB (VZ=%.2f MB) | Guest MemUsed=%.2f / %.2f MB (Balloon reserved ~%.0f MB)",
                    options.shrinkTargetMB,
                    postBalloonHostMem.totalPhysFootprintMB,
                    postBalloonHostMem.vmServicePhysFootprintMB,
                    postBalloonStatus.meminfo_kb.memUsedMB,
                    postBalloonStatus.meminfo_kb.memTotalMB,
                    max(0.0, postBalloonStatus.meminfo_kb.memUsedMB - preBalloonStatus.meminfo_kb.memUsedMB)
                )
            )
            fflush(stdout)

            try await syncCheckpoint(name: "3_post_balloon", dir: options.checkpointDir)

            let report = Step01VerificationReport(
                pid: pid,
                vmServicePID: idleHostMem.vmServicePID,
                configuredMemoryMB: options.memoryMB,
                configuredNetworkDevices: manager.configuredNetworkDeviceCount,
                coldBootReadySeconds: ready.coldBootSeconds,
                vsockHandshakeRttMs: ready.handshakeRttMs,
                guestKernel: ready.status.kernel,
                guestArch: ready.status.arch,
                guestVsockNsMode: ready.status.vsock_ns_mode,
                guestNetInterfaces: ready.status.net_ifaces,
                guestLoadedModules: ready.status.modules,
                guestUserProcs: idleStatus.user_procs,
                idleHostMemory: idleHostMem,
                idleGuestMemInfoKB: idleStatus.meminfo_kb,
                preBalloonHostMemory: preBalloonHostMem,
                preBalloonGuestMemInfoKB: preBalloonStatus.meminfo_kb,
                postBalloonTargetMB: options.shrinkTargetMB,
                postBalloonHostMemory: postBalloonHostMem,
                postBalloonGuestMemInfoKB: postBalloonStatus.meminfo_kb
            )

            if let reportURL = options.reportJSONPath {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                let data = try encoder.encode(report)
                try FileManager.default.createDirectory(
                    at: reportURL.deletingLastPathComponent(),
                    withIntermediateDirectories: true
                )
                try data.write(to: reportURL, options: .atomic)
            }

            await vsock.requestGuestShutdown(on: vm)
            try? await Task.sleep(for: .milliseconds(150))
            await manager.stop()
            return 0
        } catch {
            fputs("FAIL: \(error.localizedDescription)\n", stderr)
            if !manager.consoleLines.isEmpty {
                fputs("--- Guest Console Output ---\n", stderr)
                for line in manager.consoleLines {
                    fputs("\(line)\n", stderr)
                }
            }
            await manager.stop()
            return 1
        }
    }

    private static func syncCheckpoint(name: String, dir: URL?) async throws {
        guard let dir else { return }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let readyFile = dir.appendingPathComponent("\(name).ready")
        let ackFile = dir.appendingPathComponent("\(name).ack")
        try Data("ready\n".utf8).write(to: readyFile, options: .atomic)

        let deadline = ContinuousClock.now.advanced(by: .seconds(15))
        while ContinuousClock.now < deadline {
            if FileManager.default.fileExists(atPath: ackFile.path) {
                return
            }
            try await Task.sleep(for: .milliseconds(25))
        }
    }
}

struct GuluguluSpikeGUIApp: App {
    private let repoRoot: URL

    init() {
        let opts = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
        self.repoRoot = opts.repoRoot
    }

    var body: some Scene {
        WindowGroup("Gulugulu Cage - Spike 0.1") {
            SpikeWorkbenchView(repoRoot: repoRoot)
        }
    }
}

@main
enum SpikeAppEntrypoint {
    static func main() {
        if CommandLine.arguments.contains("--headless-verify") {
            let options = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
            Task { @MainActor in
                let code = await HeadlessVerifier.run(options: options)
                Darwin.exit(code)
            }
            dispatchMain()
        } else {
            GuluguluSpikeGUIApp.main()
        }
    }
}
