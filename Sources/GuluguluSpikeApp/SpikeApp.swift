import AppKit
import Darwin
import Foundation
import GuluguluCore
import SwiftUI
@preconcurrency import Virtualization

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
    var engineDir: URL? = nil
    var useFormalEngine: Bool = false
    var autoStartGUI: Bool = false

    // Step 0.2 / 0.3 options
    var liveMode: Bool = false
    var cageAProxyURL: String? = nil
    var cageBProxyURL: String? = nil
    var remoteDNSHost: String = "8.8.8.8"
    var requestsPerCage: Int = 20
    var switchIterations: Int = 20
    var explicitMemoryFlag: Bool = false

    static func parse(arguments: [String], environment: [String: String] = ProcessInfo.processInfo.environment) -> HeadlessVerifyOptions {
        var cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        if let execPath = Bundle.main.executableURL?.path,
           let range = execPath.range(of: "/.build/") {
            let rootPath = String(execPath[..<range.lowerBound])
            if FileManager.default.fileExists(atPath: rootPath + "/Package.swift") {
                cwd = URL(fileURLWithPath: rootPath, isDirectory: true)
            }
        }

        var opts = HeadlessVerifyOptions(repoRoot: cwd)
        opts.cageAProxyURL = environment["CAGE_A_PROXY"]
        opts.cageBProxyURL = environment["CAGE_B_PROXY"]
        if let envDNS = environment["CAGE_REMOTE_DNS"], !envDNS.isEmpty {
            opts.remoteDNSHost = envDNS
        }

        var idx = 1
        while idx < arguments.count {
            let arg = arguments[idx]
            switch arg {
            case "--repo-root" where idx + 1 < arguments.count:
                opts.repoRoot = URL(fileURLWithPath: arguments[idx + 1], isDirectory: true)
                idx += 1
            case "--memory-mb" where idx + 1 < arguments.count:
                opts.memoryMB = UInt64(arguments[idx + 1]) ?? opts.memoryMB
                opts.explicitMemoryFlag = true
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
            case "--engine-dir" where idx + 1 < arguments.count:
                opts.engineDir = URL(fileURLWithPath: arguments[idx + 1], isDirectory: true)
                idx += 1
            case "--engine":
                opts.useFormalEngine = true
            case "--autostart":
                opts.autoStartGUI = true
            case "--live":
                opts.liveMode = true
            case "--cage-a-proxy" where idx + 1 < arguments.count:
                opts.cageAProxyURL = arguments[idx + 1]
                idx += 1
            case "--cage-b-proxy" where idx + 1 < arguments.count:
                opts.cageBProxyURL = arguments[idx + 1]
                idx += 1
            case "--remote-dns" where idx + 1 < arguments.count:
                opts.remoteDNSHost = arguments[idx + 1]
                idx += 1
            case "--requests-per-cage" where idx + 1 < arguments.count:
                opts.requestsPerCage = max(1, Int(arguments[idx + 1]) ?? opts.requestsPerCage)
                idx += 1
            case "--switch-iterations" where idx + 1 < arguments.count:
                opts.switchIterations = max(2, Int(arguments[idx + 1]) ?? opts.switchIterations)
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

struct CageHTTPProbeRecord: Codable, Sendable {
    let index: Int
    let netns: String
    let exitCode: Int
    let elapsedMs: Double
    let rawBody: String
    let parsedCountry: String?
    let parsedIP: String?
    let parsedRoute: String?
    let parsedDnsPop: String?
    let parsedOrg: String?
}

struct Step02VerificationReport: Codable, Sendable {
    let mode: String
    let pid: Int32
    let vmServicePID: Int32?
    let configuredNetworkDevices: Int
    let coldBootReadySeconds: Double
    let guestKernel: String
    let setupCages: GuestSetupCagesResponse
    let rootZeroNetProbe: GuestRootNetProbeResponse
    let securityProbeCageA: GuestCageSecurityProbeResponse
    let securityProbeCageB: GuestCageSecurityProbeResponse
    let dnsProbeCageA: GuestCageExecResponse
    let dnsProbeCageB: GuestCageExecResponse
    let concurrentRequestsPerCage: Int
    let concurrentCageAResults: [CageHTTPProbeRecord]
    let concurrentCageBResults: [CageHTTPProbeRecord]
    let liveIfconfigCageA: String?
    let liveIfconfigCageB: String?
    let loopbackIsolation: GuestLoopbackIsolationResponse
    let killSwitchCageAFailures: [GuestCageExecResponse]
    let killSwitchCageBSurvivors: [CageHTTPProbeRecord]
    let upstreamOutageCageAFailures: [GuestCageExecResponse]
    let gatewayMetrics: [CageGatewayMetrics]
    let mockProxyAMetrics: LocalMockProxyMetrics?
    let mockProxyBMetrics: LocalMockProxyMetrics?
}

struct WorkspaceSwitchSample: Codable, Sendable {
    let index: Int
    let target: String
    let endToEndRttMs: Double
    let guestSwitchMs: Double
    let ipcConnectCount: Int
    let ipcRequestCount: Int
}

struct WorkspaceSwitchStats: Codable, Sendable {
    let count: Int
    let minRttMs: Double
    let medianRttMs: Double
    let p95RttMs: Double
    let p99RttMs: Double
    let maxRttMs: Double
    let medianGuestSwitchMs: Double
}

struct Step03VerificationReport: Codable, Sendable {
    let mode: String
    let pid: Int32
    let vmServicePID: Int32?
    let configuredMemoryMB: UInt64
    let configuredNetworkDevices: Int
    let coldBootReadySeconds: Double
    let guestKernel: String
    let launchGUI: GuestLaunchGUICagesResponse
    let scale1xCheck: GuestDisplayScaleResponse
    let scale2xCheck: GuestDisplayScaleResponse
    let switchSamples: [WorkspaceSwitchSample]
    let switchStats: WorkspaceSwitchStats
    let guiProbe: GuestGUIProbeResponse
    let dnsProbeCageA: GuestCageExecResponse
    let dnsProbeCageB: GuestCageExecResponse
    let liveExitProbeCageA: GuestCageExecResponse?
    let liveExitProbeCageB: GuestCageExecResponse?
    let dualChromiumHostMemory: HostMemorySample
    let dualChromiumGuestMemInfoKB: GuestMemInfoKB
    let balloonTargetAfterShrinkMB: UInt64
    let postBalloonGuestMemInfoKB: GuestMemInfoKB
    let gatewayMetrics: [CageGatewayMetrics]
    let mockProxyAMetrics: LocalMockProxyMetrics?
    let mockProxyBMetrics: LocalMockProxyMetrics?
}

struct Step11VerificationReport: Codable, Sendable {
    let pid: Int32
    let vmServicePID: Int32?
    let hostLogicalCPUs: Int
    let configuredCPUCount: Int
    let configuredMemoryMB: UInt64
    let configuredNetworkDevices: Int
    let manifestVerified: Bool
    let manifest: EngineImageManifest
    let coldBootVsockReadySeconds: Double
    let coldBootWaylandReadySeconds: Double
    let vsockHandshakeRttMs: Double
    let guestStatus: GuestStatusResponse
    let waylandReady: EngineWaylandReadyResponse
    let dynamicResizeOutputs: [GuestSwayOutputInfo]
    let componentAudit: EngineComponentAuditResponse
    let idleHostMemory: HostMemorySample
    let idleGuestMemInfoKB: GuestMemInfoKB
    let balloonShrinkTargetMB: UInt64
    let postBalloonGuestMemInfoKB: GuestMemInfoKB
}

struct Step12HostIMESyncAudit: Codable, Sendable {
    let currentHostInputSource: HostKeyboardInputSourceSnapshot
    let classificationChecksOK: Bool
    let hostVsockSetIMEOn: EngineIMEStatusResponse
    let hostVsockSetIMEOff: EngineIMEStatusResponse
    let hostVsockToggleIME: EngineIMEStatusResponse
}

struct Step12VerificationReport: Codable, Sendable {
    let mode: String
    let pid: Int32
    let vmServicePID: Int32?
    let hostLogicalCPUs: Int
    let configuredCPUCount: Int
    let configuredMemoryMB: UInt64
    let configuredNetworkDevices: Int
    let manifestVerified: Bool
    let manifest: EngineImageManifest
    let coldBootVsockReadySeconds: Double
    let coldBootWaylandReadySeconds: Double
    let launchGUI: GuestLaunchGUICagesResponse
    let step12Verify: EngineStep12VerifyResponse
    let hostIMESyncAudit: Step12HostIMESyncAudit
    let ultrawideResizeOutputs: [GuestSwayOutputInfo]
    let ultrawideWindowWidth: Int
    let ultrawideWindowHeight: Int
    let switchStats: WorkspaceSwitchStats
    let activeDualChromiumHostMemory: HostMemorySample
    let activeDualChromiumGuestMemInfoKB: GuestMemInfoKB
    let mockProxyAMetrics: LocalMockProxyMetrics?
    let mockProxyBMetrics: LocalMockProxyMetrics?
}

@MainActor
enum CheckpointSync {
    static func sync(name: String, dir: URL?) async throws {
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
            vmConfig.kernelCommandLine = "init=/sbin/spike-init console=hvc0 earlycon root=/dev/vda rw noresume init_on_alloc=0 init_on_free=0 loglevel=7 ipv6.disable_ipv6=1"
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

            try await CheckpointSync.sync(name: "1_idle", dir: options.checkpointDir)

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

            try await CheckpointSync.sync(name: "2_pre_balloon", dir: options.checkpointDir)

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

            try await CheckpointSync.sync(name: "3_post_balloon", dir: options.checkpointDir)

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
}

@MainActor
enum HeadlessStep02Verifier {
    static func run(options: HeadlessVerifyOptions) async -> Int32 {
        let pid = ProcessInfo.processInfo.processIdentifier
        let modeLabel = options.liveMode ? "live" : "mock"
        print("==> [GuluguluSpikeApp] Headless Step 0.2 verification (mode=\(modeLabel), PID=\(pid))")
        fflush(stdout)

        var vmConfig = EngineVMConfiguration.defaultGuestArtifacts(baseDirectory: options.repoRoot)
        vmConfig.memorySizeMB = options.memoryMB
        vmConfig.enableGraphics = false
        if options.verboseBoot {
            vmConfig.kernelCommandLine = "init=/sbin/spike-init console=hvc0 earlycon root=/dev/vda rw noresume init_on_alloc=0 init_on_free=0 loglevel=7 ipv6.disable_ipv6=1"
        }

        let manager = EngineVMManager(config: vmConfig)
        let vsock = VsockControlClient()
        let proxyMux = CageProxyMultiplexer()

        var mockServerA: LocalMockSocksServer?
        var mockServerB: LocalMockSocksServer?

        defer {
            mockServerA?.stop()
            mockServerB?.stop()
        }

        do {
            let endpointA: UpstreamProxyEndpoint
            let endpointB: UpstreamProxyEndpoint

            if options.liveMode {
                guard let rawA = options.cageAProxyURL, !rawA.isEmpty,
                      let rawB = options.cageBProxyURL, !rawB.isEmpty
                else {
                    fputs("FAIL: --live mode requires CAGE_A_PROXY and CAGE_B_PROXY (or --cage-a-proxy / --cage-b-proxy)\n", stderr)
                    return 2
                }
                endpointA = try UpstreamProxyEndpoint.parse(rawA)
                endpointB = try UpstreamProxyEndpoint.parse(rawB)
            } else {
                let srvA = LocalMockSocksServer(identity: .indiaProxyA)
                let srvB = LocalMockSocksServer(identity: .usProxyB)
                let portA = try srvA.start()
                let portB = try srvB.start()
                mockServerA = srvA
                mockServerB = srvB
                endpointA = try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portA)")
                endpointB = try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portB)")
                print("==> [MockProxies] MockProxy-A (IN) on 127.0.0.1:\(portA) | MockProxy-B (US) on 127.0.0.1:\(portB)")
                fflush(stdout)
            }

            let vm = try manager.buildVirtualMachine()
            guard manager.configuredNetworkDeviceCount == 0 else {
                fputs("FAIL: expected 0 VZ network devices, found \(manager.configuredNetworkDeviceCount)\n", stderr)
                return 2
            }

            let t0 = try await manager.start()

            try proxyMux.attach(
                bindings: [
                    CageProxyBinding(
                        cageID: "cage-a",
                        vsockPort: CageProxyMultiplexer.defaultCageAVsockPort,
                        gatewayDNSIPv4: "198.18.0.1",
                        remoteDNSHost: options.remoteDNSHost,
                        remoteDNSPort: 53,
                        upstream: endpointA
                    ),
                    CageProxyBinding(
                        cageID: "cage-b",
                        vsockPort: CageProxyMultiplexer.defaultCageBVsockPort,
                        gatewayDNSIPv4: "198.18.0.5",
                        remoteDNSHost: options.remoteDNSHost,
                        remoteDNSPort: 53,
                        upstream: endpointB
                    )
                ],
                to: vm
            )

            let ready = try await vsock.waitUntilReady(on: vm, bootStart: t0, timeoutSeconds: 10.0)
            let hostMem = try MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: vmConfig.rootfsURL)

            print(
                String(
                    format: "==> [Boot] vsock:5000 ready in %.3fs (kernel=%@, VZ PID=%d)",
                    ready.coldBootSeconds,
                    ready.status.kernel,
                    hostMem.vmServicePID ?? -1
                )
            )
            fflush(stdout)

            // Initialize dual netns + hev-socks5-tunnel + nftables inside Guest
            let setupInfo = try await vsock.setupCages(on: vm)
            print("==> [Setup] Dual netns initialized (Root NICs=\(setupInfo.root_ifaces ?? []), Root routes=\(setupInfo.root_routes ?? []))")
            fflush(stdout)

            // 1. Root Namespace zero-network assertion + per-cage AF_VSOCK/QUIC/IPv6 boundary probe
            let rootProbe = try await vsock.probeRootZeroNetwork(
                targets: ["1.1.1.1:80", "8.8.8.8:53", "198.18.100.10:80", "103.21.244.10:443"],
                on: vm
            )
            let secProbeA = try await vsock.probeCageSecurityBoundaries(netns: "netns-a", on: vm)
            let secProbeB = try await vsock.probeCageSecurityBoundaries(netns: "netns-b", on: vm)

            // 2. Remote DNS over TCP proxy verification (UDP:53 inside cage -> TCP:53 via proxy)
            let dnsArgv: [String] = options.liveMode
                ? ["dig", "+short", "+time=5", "+tries=1", "TXT", "o-o.myaddr.l.google.com"]
                : ["dig", "+short", "+time=2", "+tries=1", "TXT", "pop.dns.cage.test"]
            let dnsTaskA = Task { @MainActor in
                try await vsock.execInCage(netns: "netns-a", argv: dnsArgv, timeoutSeconds: 8.0, on: vm).value
            }
            let dnsTaskB = Task { @MainActor in
                try await vsock.execInCage(netns: "netns-b", argv: dnsArgv, timeoutSeconds: 8.0, on: vm).value
            }
            let dnsProbeA = try await dnsTaskA.value
            let dnsProbeB = try await dnsTaskB.value

            // 3. Dual-cage concurrent routing assertion (20 requests in netns-a || 20 requests in netns-b)
            let targetURL = options.liveMode ? "https://ipinfo.io/json" : "http://whoami.cage.test/json"
            let maxTimeStr = options.liveMode ? "12" : "4"
            let perCageCount = options.requestsPerCage
            let workerConcurrency = options.liveMode ? 3 : 5

            print("==> [Routing] Running \(perCageCount)x2 concurrent requests across netns-a & netns-b -> \(targetURL)...")
            fflush(stdout)

            let batchTaskA = Task { @MainActor in
                try await runCageHTTPBatch(
                    vsock: vsock,
                    vm: vm,
                    netns: "netns-a",
                    url: targetURL,
                    maxTimeSec: maxTimeStr,
                    totalCount: perCageCount,
                    parallelWorkers: workerConcurrency
                )
            }
            let batchTaskB = Task { @MainActor in
                try await runCageHTTPBatch(
                    vsock: vsock,
                    vm: vm,
                    netns: "netns-b",
                    url: targetURL,
                    maxTimeSec: maxTimeStr,
                    totalCount: perCageCount,
                    parallelWorkers: workerConcurrency
                )
            }
            let resultsA = try await batchTaskA.value
            let resultsB = try await batchTaskB.value

            var liveIfconfigA: String?
            var liveIfconfigB: String?
            if options.liveMode {
                let ifcTaskA = Task { @MainActor in
                    try await vsock.execInCage(
                        netns: "netns-a",
                        argv: ["curl", "-fsS", "--max-time", "10", "https://ifconfig.me"],
                        timeoutSeconds: 12.0,
                        on: vm
                    )
                }
                let ifcTaskB = Task { @MainActor in
                    try await vsock.execInCage(
                        netns: "netns-b",
                        argv: ["curl", "-fsS", "--max-time", "10", "https://ifconfig.me"],
                        timeoutSeconds: 12.0,
                        on: vm
                    )
                }
                liveIfconfigA = (try? await ifcTaskA.value.value.stdout)?.trimmingCharacters(in: .whitespacesAndNewlines)
                liveIfconfigB = (try? await ifcTaskB.value.value.stdout)?.trimmingCharacters(in: .whitespacesAndNewlines)
            }

            try await CheckpointSync.sync(name: "1_routing_verified", dir: options.checkpointDir)

            // 4. Independent 127.0.0.1 loopback isolation assertion (127.0.0.1:8910)
            let loopbackIso = try await vsock.probeLoopbackIsolation(
                listenNetns: "netns-a",
                probeNetns: "netns-b",
                port: 8910,
                on: vm
            )
            print("==> [Loopback] 127.0.0.1:8910 same_ns=\(loopbackIso.same_ns_reachable ?? false), cross_ns_refused=\(loopbackIso.cross_ns_refused ?? false)")
            fflush(stdout)

            // 5. Physical Kill Switch on Proxy A: netns-a must sever in <100ms while netns-b stays 100% online
            print("==> [KillSwitch] Engaging Kill Switch A (severing vsock:5101) while netns-b continues...")
            fflush(stdout)
            try proxyMux.setKillSwitch(engaged: true, forCage: "cage-a")

            let ksProbeCommandsA: [[String]] = options.liveMode
                ? [
                    ["curl", "-fsS", "--max-time", "2", "https://1.1.1.1"],
                    ["curl", "-fsS", "--max-time", "2", "https://ipinfo.io/json"],
                    ["getent", "ahostsv4", "ipinfo.io"]
                ]
                : [
                    ["curl", "-fsS", "--max-time", "2", "http://198.18.100.10/json"],
                    ["curl", "-fsS", "--max-time", "2", "http://whoami.cage.test/json"],
                    ["curl", "-fsS", "--max-time", "2", "http://198.18.100.10/json"],
                    ["curl", "-fsS", "--max-time", "2", "http://whoami.cage.test/json"],
                    ["getent", "ahostsv4", "whoami.cage.test"]
                ]

            let survivorsBTask = Task { @MainActor in
                try await runCageHTTPBatch(
                    vsock: vsock,
                    vm: vm,
                    netns: "netns-b",
                    url: targetURL,
                    maxTimeSec: maxTimeStr,
                    totalCount: options.liveMode ? 4 : 10,
                    parallelWorkers: options.liveMode ? 2 : 4
                )
            }

            var ksFailuresA: [GuestCageExecResponse] = []
            for argv in ksProbeCommandsA {
                let res = try await vsock.execInCage(netns: "netns-a", argv: argv, timeoutSeconds: 3.0, on: vm).value
                ksFailuresA.append(res)
            }
            let survivorsB = try await survivorsBTask.value

            try await CheckpointSync.sync(name: "2_kill_switch_active", dir: options.checkpointDir)

            // Bonus verification in Mock mode: re-open Mux A vsock gate, physically stop MockProxy-A,
            // and prove zero direct-connect fallback when upstream proxy itself dies.
            var upstreamOutageFailuresA: [GuestCageExecResponse] = []
            if let srvA = mockServerA {
                try proxyMux.setKillSwitch(engaged: false, forCage: "cage-a")
                srvA.stop()
                let outageIP = try await vsock.execInCage(
                    netns: "netns-a",
                    argv: ["curl", "-fsS", "--max-time", "2", "http://198.18.100.10/json"],
                    timeoutSeconds: 3.0,
                    on: vm
                ).value
                let outageDNS = try await vsock.execInCage(
                    netns: "netns-a",
                    argv: ["curl", "-fsS", "--max-time", "2", "http://whoami.cage.test/json"],
                    timeoutSeconds: 3.0,
                    on: vm
                ).value
                upstreamOutageFailuresA = [outageIP, outageDNS]
            }

            let report = Step02VerificationReport(
                mode: modeLabel,
                pid: pid,
                vmServicePID: hostMem.vmServicePID,
                configuredNetworkDevices: manager.configuredNetworkDeviceCount,
                coldBootReadySeconds: ready.coldBootSeconds,
                guestKernel: ready.status.kernel,
                setupCages: setupInfo,
                rootZeroNetProbe: rootProbe,
                securityProbeCageA: secProbeA,
                securityProbeCageB: secProbeB,
                dnsProbeCageA: dnsProbeA,
                dnsProbeCageB: dnsProbeB,
                concurrentRequestsPerCage: perCageCount,
                concurrentCageAResults: resultsA,
                concurrentCageBResults: resultsB,
                liveIfconfigCageA: liveIfconfigA,
                liveIfconfigCageB: liveIfconfigB,
                loopbackIsolation: loopbackIso,
                killSwitchCageAFailures: ksFailuresA,
                killSwitchCageBSurvivors: survivorsB,
                upstreamOutageCageAFailures: upstreamOutageFailuresA,
                gatewayMetrics: proxyMux.allMetrics(),
                mockProxyAMetrics: mockServerA?.metrics(),
                mockProxyBMetrics: mockServerB?.metrics()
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

            proxyMux.detachAll()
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
            proxyMux.detachAll()
            await manager.stop()
            return 1
        }
    }

    private static func runCageHTTPBatch(
        vsock: VsockControlClient,
        vm: VZVirtualMachine,
        netns: String,
        url: String,
        maxTimeSec: String,
        totalCount: Int,
        parallelWorkers: Int
    ) async throws -> [CageHTTPProbeRecord] {
        var records: [CageHTTPProbeRecord] = []
        records.reserveCapacity(totalCount)

        var nextIndex = 0
        while nextIndex < totalCount {
            let batchEnd = min(totalCount, nextIndex + parallelWorkers)
            let indices = Array(nextIndex..<batchEnd)
            nextIndex = batchEnd

            var tasks: [Task<CageHTTPProbeRecord, any Error>] = []
            for idx in indices {
                let t = Task { @MainActor in
                    let execRes = try await vsock.execInCage(
                        netns: netns,
                        argv: ["curl", "-fsS", "--max-time", maxTimeSec, url],
                        timeoutSeconds: (Double(maxTimeSec) ?? 5.0) + 3.0,
                        on: vm
                    ).value
                    return parseHTTPProbeRecord(index: idx, netns: netns, exec: execRes)
                }
                tasks.append(t)
            }
            for t in tasks {
                records.append(try await t.value)
            }
        }
        return records.sorted(by: { $0.index < $1.index })
    }

    private static func parseHTTPProbeRecord(
        index: Int,
        netns: String,
        exec: GuestCageExecResponse
    ) -> CageHTTPProbeRecord {
        let body = (exec.stdout ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var country: String?
        var ip: String?
        var route: String?
        var dnsPop: String?
        var org: String?

        if let data = body.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            country = obj["country"] as? String
            ip = obj["ip"] as? String
            route = obj["cage_route"] as? String
            dnsPop = obj["dns_pop"] as? String
            org = obj["org"] as? String
        }

        return CageHTTPProbeRecord(
            index: index,
            netns: netns,
            exitCode: exec.exit_code ?? -1,
            elapsedMs: exec.elapsed_ms ?? 0.0,
            rawBody: body,
            parsedCountry: country,
            parsedIP: ip,
            parsedRoute: route,
            parsedDnsPop: dnsPop,
            parsedOrg: org
        )
    }
}

@MainActor
enum HeadlessStep03Verifier {
    static func run(options: HeadlessVerifyOptions) async -> Int32 {
        let pid = ProcessInfo.processInfo.processIdentifier
        let modeLabel = options.liveMode ? "live" : "mock"
        let configuredMemMB: UInt64 = options.explicitMemoryFlag ? options.memoryMB : 2048
        print("==> [GuluguluSpikeApp] Headless Step 0.3 verification (mode=\(modeLabel), RAM=\(configuredMemMB)MB, PID=\(pid))")
        fflush(stdout)

        var vmConfig = EngineVMConfiguration.defaultGUIGuestArtifacts(
            baseDirectory: options.repoRoot,
            memorySizeMB: configuredMemMB
        )
        if options.verboseBoot {
            vmConfig.kernelCommandLine = "init=/sbin/spike-init console=hvc0 earlycon root=/dev/vda rw noresume init_on_alloc=0 init_on_free=0 loglevel=7 ipv6.disable_ipv6=1"
        }

        let manager = EngineVMManager(config: vmConfig)
        let vsock = VsockControlClient()
        let proxyMux = CageProxyMultiplexer()

        var mockServerA: LocalMockSocksServer?
        var mockServerB: LocalMockSocksServer?

        defer {
            vsock.closePersistentConnections()
            mockServerA?.stop()
            mockServerB?.stop()
        }

        do {
            let endpointA: UpstreamProxyEndpoint
            let endpointB: UpstreamProxyEndpoint

            if options.liveMode {
                guard let rawA = options.cageAProxyURL, !rawA.isEmpty,
                      let rawB = options.cageBProxyURL, !rawB.isEmpty
                else {
                    fputs("FAIL: --live mode requires CAGE_A_PROXY and CAGE_B_PROXY (or --cage-a-proxy / --cage-b-proxy)\n", stderr)
                    return 2
                }
                endpointA = try UpstreamProxyEndpoint.parse(rawA)
                endpointB = try UpstreamProxyEndpoint.parse(rawB)
            } else {
                let srvA = LocalMockSocksServer(identity: .indiaProxyA)
                let srvB = LocalMockSocksServer(identity: .usProxyB)
                let portA = try srvA.start()
                let portB = try srvB.start()
                mockServerA = srvA
                mockServerB = srvB
                endpointA = try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portA)")
                endpointB = try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portB)")
                print("==> [MockProxies] MockProxy-A (IN) on 127.0.0.1:\(portA) | MockProxy-B (US) on 127.0.0.1:\(portB)")
                fflush(stdout)
            }

            let vm = try manager.buildVirtualMachine()
            guard manager.configuredNetworkDeviceCount == 0 else {
                fputs("FAIL: expected 0 VZ network devices, found \(manager.configuredNetworkDeviceCount)\n", stderr)
                return 2
            }

            let t0 = try await manager.start()

            try proxyMux.attach(
                bindings: [
                    CageProxyBinding(
                        cageID: "cage-a",
                        vsockPort: CageProxyMultiplexer.defaultCageAVsockPort,
                        gatewayDNSIPv4: "198.18.0.1",
                        remoteDNSHost: options.remoteDNSHost,
                        remoteDNSPort: 53,
                        upstream: endpointA
                    ),
                    CageProxyBinding(
                        cageID: "cage-b",
                        vsockPort: CageProxyMultiplexer.defaultCageBVsockPort,
                        gatewayDNSIPv4: "198.18.0.5",
                        remoteDNSHost: options.remoteDNSHost,
                        remoteDNSPort: 53,
                        upstream: endpointB
                    )
                ],
                to: vm
            )

            let ready = try await vsock.waitUntilReady(on: vm, bootStart: t0, timeoutSeconds: 10.0)
            print(
                String(
                    format: "==> [Boot] vsock:5000 ready in %.3fs (kernel=%@, dev_dri=%@)",
                    ready.coldBootSeconds,
                    ready.status.kernel,
                    String(ready.status.dev_dri)
                )
            )
            fflush(stdout)

            // 1. Launch seatd + borderless Sway + wp-security-context-v1 + 5-NS Dual Sandboxed Chromiums
            print("==> [GUI] Launching seatd + Sway + 5-Namespace Dual Chromium (cage uid=1000, USER_NS sandbox)...")
            fflush(stdout)
            let launchRes = try await vsock.launchGUICages(
                scale: 2.0,
                live: options.liveMode,
                initialWorkspace: "cage-a",
                timeoutSeconds: options.liveMode ? 45.0 : 30.0,
                on: vm
            )
            print(
                String(
                    format: "==> [GUI] Dual Chromium mapped in %.1f ms (sway_pid=%d, seatd_pid=%d, active=%@)",
                    launchRes.launch_elapsed_ms ?? 0.0,
                    launchRes.sway_pid ?? -1,
                    launchRes.seatd_pid ?? -1,
                    launchRes.active_workspace ?? "?"
                )
            )
            fflush(stdout)

            // Allow initial page script (inspect.cage.test or live sites) a brief beat to settle
            try await Task.sleep(for: .milliseconds(options.liveMode ? 2500 : 600))

            // 2. Verify dynamic Retina scale synchronization (1.0x <-> 2.0x)
            let scale1x = try await vsock.setDisplayScale(1.0, on: vm)
            let scale2x = try await vsock.setDisplayScale(2.0, on: vm)

            // 3. Execute 20 consecutive cage-a <-> cage-b workspace switches over persistent vsock + i3-ipc
            let switchCount = options.switchIterations
            try await vsock.warmFastControlChannel(on: vm)
            var samples: [WorkspaceSwitchSample] = []
            samples.reserveCapacity(switchCount)

            for idx in 0..<switchCount {
                let target = (idx % 2 == 0) ? "cage-b" : "cage-a"
                let timed = try await vsock.switchWorkspace(to: target, on: vm)
                samples.append(
                    WorkspaceSwitchSample(
                        index: idx + 1,
                        target: target,
                        endToEndRttMs: timed.rttMilliseconds,
                        guestSwitchMs: timed.value.guest_switch_ms ?? 0.0,
                        ipcConnectCount: timed.value.ipc_connect_count ?? 0,
                        ipcRequestCount: timed.value.ipc_request_count ?? 0
                    )
                )
            }

            let stats = computeSwitchStats(samples: samples)
            print(
                String(
                    format: "==> [Switch x%d] End-to-End RTT: min=%.2fms, median=%.2fms, P95=%.2fms, P99=%.2fms, max=%.2fms (Guest Sway median=%.2fms)",
                    stats.count,
                    stats.minRttMs,
                    stats.medianRttMs,
                    stats.p95RttMs,
                    stats.p99RttMs,
                    stats.maxRttMs,
                    stats.medianGuestSwitchMs
                )
            )
            fflush(stdout)

            // 4. Deep audit of 5 namespaces, non-root USER_NS sandbox, Wayland security-context, Sway windows & live Chromium CDP/policies
            print("==> [Audit] Probing 5-Namespace inodes, Wayland security-context, V8 Intl/Language & chrome://policy...")
            fflush(stdout)
            let guiProbe = try await vsock.probeGUICages(live: options.liveMode, on: vm)

            let dnsArgv: [String] = options.liveMode
                ? ["dig", "+short", "+time=5", "+tries=1", "TXT", "o-o.myaddr.l.google.com"]
                : ["dig", "+short", "+time=2", "+tries=1", "TXT", "pop.dns.cage.test"]
            let dnsProbeA = try await vsock.execInCage(netns: "netns-a", argv: dnsArgv, timeoutSeconds: 8.0, on: vm).value
            let dnsProbeB = try await vsock.execInCage(netns: "netns-b", argv: dnsArgv, timeoutSeconds: 8.0, on: vm).value

            var liveExitA: GuestCageExecResponse? = nil
            var liveExitB: GuestCageExecResponse? = nil
            if options.liveMode {
                liveExitA = try await vsock.execInCage(
                    netns: "netns-a",
                    argv: ["curl", "-fsS", "--max-time", "10", "https://ipinfo.io/json"],
                    timeoutSeconds: 12.0,
                    on: vm
                ).value
                liveExitB = try await vsock.execInCage(
                    netns: "netns-b",
                    argv: ["curl", "-fsS", "--max-time", "10", "https://ipinfo.io/json"],
                    timeoutSeconds: 12.0,
                    on: vm
                ).value
            }

            // 5. Sample active dual-Chromium Host phys_footprint & Guest /proc/meminfo
            let activeGuestStatus = try await vsock.ping(on: vm).value
            let activeHostMem = try MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: vmConfig.rootfsURL)
            print(
                String(
                    format: "==> [Footprint] Dual-Chromium Host phys_footprint=%.2f MB (App=%.2f MB + VZ[pid=%d]=%.2f MB) | Guest MemUsed=%.1f / %.0f MB",
                    activeHostMem.totalPhysFootprintMB,
                    activeHostMem.appPhysFootprintMB,
                    activeHostMem.vmServicePID ?? -1,
                    activeHostMem.vmServicePhysFootprintMB,
                    activeGuestStatus.meminfo_kb.memUsedMB,
                    activeGuestStatus.meminfo_kb.memTotalMB
                )
            )
            fflush(stdout)

            try await CheckpointSync.sync(name: "1_gui_verified", dir: options.checkpointDir)

            // 6. Verify Virtio-Balloon dynamic reclamation in 2048MB GUI mode
            let usedGuestMB = UInt64(ceil(activeGuestStatus.meminfo_kb.memUsedMB))
            let balloonTarget = min(configuredMemMB, max(512, usedGuestMB + 256))
            try manager.setBalloonTargetMemory(megabytes: balloonTarget)
            try await Task.sleep(for: .milliseconds(500))
            let postBalloonGuest = try await vsock.ping(on: vm).value

            let report = Step03VerificationReport(
                mode: modeLabel,
                pid: pid,
                vmServicePID: activeHostMem.vmServicePID,
                configuredMemoryMB: configuredMemMB,
                configuredNetworkDevices: manager.configuredNetworkDeviceCount,
                coldBootReadySeconds: ready.coldBootSeconds,
                guestKernel: ready.status.kernel,
                launchGUI: launchRes,
                scale1xCheck: scale1x,
                scale2xCheck: scale2x,
                switchSamples: samples,
                switchStats: stats,
                guiProbe: guiProbe,
                dnsProbeCageA: dnsProbeA,
                dnsProbeCageB: dnsProbeB,
                liveExitProbeCageA: liveExitA,
                liveExitProbeCageB: liveExitB,
                dualChromiumHostMemory: activeHostMem,
                dualChromiumGuestMemInfoKB: activeGuestStatus.meminfo_kb,
                balloonTargetAfterShrinkMB: balloonTarget,
                postBalloonGuestMemInfoKB: postBalloonGuest.meminfo_kb,
                gatewayMetrics: proxyMux.allMetrics(),
                mockProxyAMetrics: mockServerA?.metrics(),
                mockProxyBMetrics: mockServerB?.metrics()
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

            proxyMux.detachAll()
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
            proxyMux.detachAll()
            await manager.stop()
            return 1
        }
    }

    private static func percentile(_ sorted: [Double], p: Double) -> Double {
        guard !sorted.isEmpty else { return 0.0 }
        if sorted.count == 1 { return sorted[0] }
        let rank = (p / 100.0) * Double(sorted.count - 1)
        let lo = Int(floor(rank))
        let hi = Int(ceil(rank))
        if lo == hi { return sorted[lo] }
        let weight = rank - Double(lo)
        return sorted[lo] * (1.0 - weight) + sorted[hi] * weight
    }

    private static func computeSwitchStats(samples: [WorkspaceSwitchSample]) -> WorkspaceSwitchStats {
        let rtts = samples.map(\.endToEndRttMs).sorted()
        let guestTimes = samples.map(\.guestSwitchMs).sorted()
        return WorkspaceSwitchStats(
            count: samples.count,
            minRttMs: rtts.first ?? 0.0,
            medianRttMs: percentile(rtts, p: 50.0),
            p95RttMs: percentile(rtts, p: 95.0),
            p99RttMs: percentile(rtts, p: 99.0),
            maxRttMs: rtts.last ?? 0.0,
            medianGuestSwitchMs: percentile(guestTimes, p: 50.0)
        )
    }
}

@MainActor
enum HeadlessStep11Verifier {
    private static func secondsElapsed(since start: ContinuousClock.Instant) -> Double {
        let dur = start.duration(to: ContinuousClock.now)
        return Double(dur.components.seconds)
            + Double(dur.components.attoseconds) / 1_000_000_000_000_000_000.0
    }

    static func run(options: HeadlessVerifyOptions) async -> Int32 {
        let pid = ProcessInfo.processInfo.processIdentifier
        let engineDir = options.engineDir
            ?? options.repoRoot.appendingPathComponent(".build/engine", isDirectory: true)
        let manifestURL = engineDir.appendingPathComponent("manifest.json")

        print("==> [GuluguluEngine] Headless Step 1.1 verification (PID=\(pid), dir=\(engineDir.path))")
        fflush(stdout)

        let requestedMemMB: UInt64 = options.explicitMemoryFlag
            ? options.memoryMB
            : EngineVMConfiguration.defaultEngineMemorySizeMB
        var vmConfig = EngineVMConfiguration.defaultEngine(
            baseDirectory: options.repoRoot,
            engineDirectory: engineDir,
            memorySizeMB: requestedMemMB,
            enableGraphics: true
        )
        if options.verboseBoot {
            vmConfig.kernelCommandLine = "init=/sbin/engine-init console=hvc0 earlycon root=/dev/vda rw noresume init_on_alloc=0 init_on_free=0 loglevel=7 ipv6.disable_ipv6=1"
        }

        let manager = EngineVMManager(config: vmConfig)
        let vsock = VsockControlClient()

        do {
            // 1. Verify manifest.json & SHA-256 digests of all bootable + archive artifacts
            let manifest = try EngineImageManifest.load(from: manifestURL)
            let hasArchiveHere = FileManager.default.fileExists(
                atPath: engineDir.appendingPathComponent(manifest.archive.filename).path
            )
            try manifest.verifyAllArtifacts(in: engineDir, includeArchive: hasArchiveHere)
            print(
                String(
                    format: "==> [Manifest] SHA-256 verified (version=%@, kernel=%@, archive=%.2f MiB / %.2f MB)",
                    manifest.imageVersion,
                    manifest.kernelVersion,
                    Double(manifest.archive.sizeBytes) / (1024.0 * 1024.0),
                    Double(manifest.archive.sizeBytes) / 1_000_000.0
                )
            )
            fflush(stdout)

            // 2. Build Zero-NAT 4-vCPU / 4096MB Virtio-Balloon + Virtio-GPU formal Engine VM
            let vm = try manager.buildVirtualMachine()
            guard manager.configuredNetworkDeviceCount == 0 else {
                fputs("FAIL: expected 0 VZ network devices (Zero-NAT), found \(manager.configuredNetworkDeviceCount)\n", stderr)
                return 2
            }

            // 3. Cold-boot and measure exact wall-clock time to vsock:5000 AND Wayland (Sway IPC) ready
            let t0 = try await manager.start()
            let vsockReady = try await vsock.waitUntilReady(on: vm, bootStart: t0, timeoutSeconds: 8.0)
            let waylandReady = try await vsock.waitWaylandReady(timeoutSeconds: 8.0, on: vm)
            let coldBootWaylandSec = secondsElapsed(since: t0)

            print(
                String(
                    format: "==> [ColdBoot] vsock ready in %.3fs -> Wayland (Sway IPC) ready in %.3fs (vCPUs=%d, RAM ceiling=%llu MB, NICs=%d, Sway=%@)",
                    vsockReady.coldBootSeconds,
                    coldBootWaylandSec,
                    manager.configuredCPUCount,
                    manager.configuredMemorySizeMB,
                    manager.configuredNetworkDeviceCount,
                    waylandReady.sway_version ?? "?"
                )
            )
            fflush(stdout)

            // 4. Sample idle host phys_footprint & guest /proc/meminfo right after Wayland ready
            try await Task.sleep(for: .milliseconds(200))
            let idleStatus = try await vsock.ping(on: vm).value
            let idleHostMem = try MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: vmConfig.rootfsURL)
            print(
                String(
                    format: "==> [Idle] Host phys_footprint=%.2f MB (App=%.2f MB + VZ[pid=%d]=%.2f MB) | Guest MemUsed=%.2f / %.0f MB",
                    idleHostMem.totalPhysFootprintMB,
                    idleHostMem.appPhysFootprintMB,
                    idleHostMem.vmServicePID ?? -1,
                    idleHostMem.vmServicePhysFootprintMB,
                    idleStatus.meminfo_kb.memUsedMB,
                    idleStatus.meminfo_kb.memTotalMB
                )
            )
            fflush(stdout)

            try await CheckpointSync.sync(name: "1_idle_wayland_ready", dir: options.checkpointDir)

            // 5. Verify Virtual-1 dynamic resolution adaptation across aspect-ratio change (1920x1200 -> 2560x1440)
            try manager.reconfigurePrimaryDisplay(widthInPixels: 2560, heightInPixels: 1440)
            var resizedOutputs: [GuestSwayOutputInfo] = waylandReady.outputs ?? []
            let resizeDeadline = ContinuousClock.now.advanced(by: .milliseconds(2000))
            while ContinuousClock.now < resizeDeadline {
                try await Task.sleep(for: .milliseconds(50))
                resizedOutputs = try await vsock.getDisplayOutputs(on: vm).outputs ?? []
                if let v1 = resizedOutputs.first(where: { $0.name == "Virtual-1" }),
                   v1.pixel_width == 2560,
                   v1.pixel_height == 1440 {
                    break
                }
            }
            if !(resizedOutputs.first(where: { $0.name == "Virtual-1" }).map({ $0.pixel_width == 2560 && $0.pixel_height == 1440 }) ?? false) {
                let syncRes = try await vsock.syncDisplayMode(on: vm)
                resizedOutputs = syncRes.outputs ?? resizedOutputs
            }
            if let v1 = resizedOutputs.first(where: { $0.name == "Virtual-1" }) {
                print("==> [DisplayResize] Virtual-1 dynamically adapted -> \(v1.pixel_width)x\(v1.pixel_height) px (\(v1.logical_width)x\(v1.logical_height) logical @ \(v1.scale)x)")
                fflush(stdout)
            }

            // 6. Audit all in-guest runtime components (chromium, fcitx5, fcitx5-pinyin, zh fonts, hev, nft, secctx, cage user, 16k pages, modules)
            let audit = try await vsock.auditEngineComponents(on: vm)
            print(
                "==> [Audit] \(audit.chromium_version) | fcitx5 \(audit.fcitx5_version) (pinyin=\(audit.fcitx5_pinyin_ready)) | zh_fonts=\(audit.zh_font_count) | pageSize=\(audit.page_size_bytes)B | modules=\(audit.mandatory_modules_checked - audit.missing_modules.count)/\(audit.mandatory_modules_checked)"
            )
            fflush(stdout)

            // 7. Touch +256 MB, release, and verify Virtio-Balloon shrink on 4096 MB formal Engine VM
            _ = try await vsock.touchGuestMemory(mb: 256, on: vm)
            try await Task.sleep(for: .milliseconds(100))
            let afterRelease = try await vsock.releaseGuestMemory(on: vm)
            let balloonTargetMB = min(
                manager.configuredMemorySizeMB,
                max(384, UInt64(ceil(afterRelease.meminfo_kb.memUsedMB)) + 160)
            )
            try manager.setBalloonTargetMemory(megabytes: balloonTargetMB)
            let expectedBalloonReserveMB = Double(
                manager.configuredMemorySizeMB > balloonTargetMB
                    ? manager.configuredMemorySizeMB - balloonTargetMB
                    : 0
            )
            var postBalloonGuest = afterRelease.meminfo_kb
            for _ in 0..<25 {
                try await Task.sleep(for: .milliseconds(80))
                postBalloonGuest = try await vsock.ping(on: vm).value.meminfo_kb
                if postBalloonGuest.memUsedMB >= expectedBalloonReserveMB * 0.85 {
                    break
                }
            }

            let report = Step11VerificationReport(
                pid: pid,
                vmServicePID: idleHostMem.vmServicePID,
                hostLogicalCPUs: ProcessInfo.processInfo.activeProcessorCount,
                configuredCPUCount: manager.configuredCPUCount,
                configuredMemoryMB: manager.configuredMemorySizeMB,
                configuredNetworkDevices: manager.configuredNetworkDeviceCount,
                manifestVerified: true,
                manifest: manifest,
                coldBootVsockReadySeconds: vsockReady.coldBootSeconds,
                coldBootWaylandReadySeconds: coldBootWaylandSec,
                vsockHandshakeRttMs: vsockReady.handshakeRttMs,
                guestStatus: idleStatus,
                waylandReady: waylandReady,
                dynamicResizeOutputs: resizedOutputs,
                componentAudit: audit,
                idleHostMemory: idleHostMem,
                idleGuestMemInfoKB: idleStatus.meminfo_kb,
                balloonShrinkTargetMB: balloonTargetMB,
                postBalloonGuestMemInfoKB: postBalloonGuest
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
}

struct GuluguluSpikeGUIApp: App {
    private let repoRoot: URL
    private let windowTitle: String

    init() {
        let opts = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
        self.repoRoot = opts.repoRoot
        self.windowTitle = opts.useFormalEngine
            ? "Gulugulu Cage v0.1 — Formal Engine (Step 1.2)"
            : "Gulugulu Cage - Spike 0.3"
    }

    var body: some Scene {
        WindowGroup(windowTitle) {
            SpikeWorkbenchView(repoRoot: repoRoot)
        }
    }
}

@MainActor
enum HeadlessStep12Verifier {
    private static func secondsElapsed(since start: ContinuousClock.Instant) -> Double {
        let dur = start.duration(to: ContinuousClock.now)
        return Double(dur.components.seconds)
            + Double(dur.components.attoseconds) / 1_000_000_000_000_000_000.0
    }

    private static func percentile(_ sorted: [Double], p: Double) -> Double {
        guard !sorted.isEmpty else { return 0.0 }
        if sorted.count == 1 { return sorted[0] }
        let rank = (p / 100.0) * Double(sorted.count - 1)
        let lo = Int(floor(rank))
        let hi = Int(ceil(rank))
        if lo == hi { return sorted[lo] }
        let weight = rank - Double(lo)
        return sorted[lo] * (1.0 - weight) + sorted[hi] * weight
    }

    static func run(options: HeadlessVerifyOptions) async -> Int32 {
        let pid = ProcessInfo.processInfo.processIdentifier
        let modeLabel = options.liveMode ? "live" : "mock"
        let engineDir = options.engineDir
            ?? options.repoRoot.appendingPathComponent(".build/engine", isDirectory: true)
        let manifestURL = engineDir.appendingPathComponent("manifest.json")

        print("==> [GuluguluEngine] Headless Step 1.2 verification (mode=\(modeLabel), PID=\(pid), dir=\(engineDir.path))")
        fflush(stdout)

        let requestedMemMB: UInt64 = options.explicitMemoryFlag
            ? options.memoryMB
            : EngineVMConfiguration.defaultEngineMemorySizeMB
        var vmConfig = EngineVMConfiguration.defaultEngine(
            baseDirectory: options.repoRoot,
            engineDirectory: engineDir,
            memorySizeMB: requestedMemMB,
            enableGraphics: true
        )
        if options.verboseBoot {
            vmConfig.kernelCommandLine = "init=/sbin/engine-init console=hvc0 earlycon root=/dev/vda rw noresume init_on_alloc=0 init_on_free=0 loglevel=7 ipv6.disable_ipv6=1"
        }

        let manager = EngineVMManager(config: vmConfig)
        let vsock = VsockControlClient()
        let proxyMux = CageProxyMultiplexer()

        var mockServerA: LocalMockSocksServer?
        var mockServerB: LocalMockSocksServer?

        defer {
            vsock.closePersistentConnections()
            proxyMux.detachAll()
            mockServerA?.stop()
            mockServerB?.stop()
        }

        do {
            let manifest = try EngineImageManifest.load(from: manifestURL)
            let hasArchiveHere = FileManager.default.fileExists(
                atPath: engineDir.appendingPathComponent(manifest.archive.filename).path
            )
            try manifest.verifyAllArtifacts(in: engineDir, includeArchive: hasArchiveHere)

            let endpointA: UpstreamProxyEndpoint
            let endpointB: UpstreamProxyEndpoint
            if options.liveMode {
                guard let rawA = options.cageAProxyURL, !rawA.isEmpty,
                      let rawB = options.cageBProxyURL, !rawB.isEmpty
                else {
                    fputs("FAIL: --live mode requires CAGE_A_PROXY and CAGE_B_PROXY\n", stderr)
                    return 2
                }
                endpointA = try UpstreamProxyEndpoint.parse(rawA)
                endpointB = try UpstreamProxyEndpoint.parse(rawB)
            } else {
                let srvA = LocalMockSocksServer(identity: .indiaProxyA)
                let srvB = LocalMockSocksServer(identity: .usProxyB)
                let portA = try srvA.start()
                let portB = try srvB.start()
                mockServerA = srvA
                mockServerB = srvB
                endpointA = try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portA)")
                endpointB = try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portB)")
            }

            let vm = try manager.buildVirtualMachine()
            guard manager.configuredNetworkDeviceCount == 0 else {
                fputs("FAIL: expected 0 VZ network devices (Zero-NAT)\n", stderr)
                return 2
            }

            let t0 = try await manager.start()
            try proxyMux.attach(
                bindings: [
                    CageProxyBinding(
                        cageID: "cage-a",
                        vsockPort: CageProxyMultiplexer.defaultCageAVsockPort,
                        gatewayDNSIPv4: "198.18.0.1",
                        remoteDNSHost: options.remoteDNSHost,
                        remoteDNSPort: 53,
                        upstream: endpointA
                    ),
                    CageProxyBinding(
                        cageID: "cage-b",
                        vsockPort: CageProxyMultiplexer.defaultCageBVsockPort,
                        gatewayDNSIPv4: "198.18.0.5",
                        remoteDNSHost: options.remoteDNSHost,
                        remoteDNSPort: 53,
                        upstream: endpointB
                    )
                ],
                to: vm
            )

            let vsockReady = try await vsock.waitUntilReady(on: vm, bootStart: t0, timeoutSeconds: 8.0)
            let waylandReady = try await vsock.waitWaylandReady(timeoutSeconds: 8.0, on: vm)
            let coldBootWaylandSec = secondsElapsed(since: t0)
            print(
                String(
                    format: "==> [ColdBoot] vsock=%.3fs -> Wayland=%.3fs (vCPUs=%d, RAM=%llu MB, Sway=%@)",
                    vsockReady.coldBootSeconds,
                    coldBootWaylandSec,
                    manager.configuredCPUCount,
                    manager.configuredMemorySizeMB,
                    waylandReady.sway_version ?? "?"
                )
            )
            fflush(stdout)

            // 1. Launch 5-Namespace Dual Sandboxed Chromiums on formal gulugulu-engine
            print("==> [GUI] Launching 5-NS Dual Chromium + fcitx5-pinyin on formal gulugulu-engine...")
            fflush(stdout)
            let launchRes = try await vsock.launchGUICages(
                scale: 2.0,
                live: options.liveMode,
                initialWorkspace: "cage-a",
                timeoutSeconds: options.liveMode ? 45.0 : 30.0,
                on: vm
            )
            try await Task.sleep(for: .milliseconds(options.liveMode ? 2000 : 500))

            // 2. Run in-guest Step 1.2 end-to-end verification (chrome://policy + ManagedBookmarks +
            //    fcitx5-pinyin Ctrl+Space Chinese typing + Mac Cmd+A/X/V/Z/T/L/W/Q shortcuts + scroll perf)
            print("==> [Step 1.2 E2E] Auditing chrome://policy, ManagedBookmarks, fcitx5-pinyin & Mac Cmd shortcuts...")
            fflush(stdout)
            let step12Res = try await vsock.verifyStep12Runtime(live: options.liveMode, on: vm)

            // 2B. Verify Host -> Guest Carbon TIS InputSource monitor & `vsock.setIMEState` RPC directly from Swift host
            let hostMonitor = HostInputSourceMonitor()
            let currentHostIS = hostMonitor.startMonitoring()
            hostMonitor.stopMonitoring()
            let classifyChecksOK = (
                HostKeyboardInputSourceSnapshot.classifyIsChineseIME(
                    inputSourceID: "com.apple.inputmethod.SCIM.ITABC",
                    localizedName: "Pinyin - Simplified",
                    languages: ["zh-Hans"]
                ) == true
                && HostKeyboardInputSourceSnapshot.classifyIsChineseIME(
                    inputSourceID: "com.sogou.inputmethod.sogou.pinyin",
                    localizedName: "搜狗拼音",
                    languages: ["zh-Hans"]
                ) == true
                && HostKeyboardInputSourceSnapshot.classifyIsChineseIME(
                    inputSourceID: "im.rime.inputmethod.Squirrel.Hans",
                    localizedName: "鼠须管",
                    languages: ["zh-Hans"]
                ) == true
                && HostKeyboardInputSourceSnapshot.classifyIsChineseIME(
                    inputSourceID: "com.tencent.inputmethod.wetype.pinyin",
                    localizedName: "微信输入法",
                    languages: ["zh-Hans"]
                ) == true
                && HostKeyboardInputSourceSnapshot.classifyIsChineseIME(
                    inputSourceID: "com.apple.keylayout.ABC",
                    localizedName: "ABC",
                    languages: ["en"]
                ) == false
                && HostKeyboardInputSourceSnapshot.classifyIsChineseIME(
                    inputSourceID: "com.apple.keylayout.British",
                    localizedName: "British",
                    languages: ["en-GB"]
                ) == false
            )
            let hostSetOn = try await vsock.setIMEState(active: true, on: vm)
            let hostSetOff = try await vsock.setIMEState(active: false, on: vm)
            let hostToggleOn = try await vsock.setIMEState(action: "toggle", on: vm)
            _ = try await vsock.setIMEState(active: false, on: vm)
            let hostIMESyncAudit = Step12HostIMESyncAudit(
                currentHostInputSource: currentHostIS,
                classificationChecksOK: classifyChecksOK,
                hostVsockSetIMEOn: hostSetOn,
                hostVsockSetIMEOff: hostSetOff,
                hostVsockToggleIME: hostToggleOn
            )

            // 3. Test arbitrary non-standard window aspect ratio resize (2336x1320 @ 2x -> 1168x660 logical;
            //    note: CVT horizontal timing granularity is 8 pixels, so host rounds width to 8*scale=16px boundary)
            //    and confirm Chromium fills 100% of Virtual-1 with zero left/right black bars!
            try manager.reconfigurePrimaryDisplay(widthInPixels: 2336, heightInPixels: 1320)
            var resizedOutputs: [GuestSwayOutputInfo] = []
            let resizeDeadline = ContinuousClock.now.advanced(by: .milliseconds(2000))
            while ContinuousClock.now < resizeDeadline {
                try await Task.sleep(for: .milliseconds(50))
                resizedOutputs = try await vsock.getDisplayOutputs(on: vm).outputs ?? []
                if let v1 = resizedOutputs.first(where: { $0.name == "Virtual-1" }),
                   v1.pixel_width == 2336,
                   v1.pixel_height == 1320 {
                    break
                }
            }
            if !(resizedOutputs.first(where: { $0.name == "Virtual-1" }).map({ $0.pixel_width == 2336 && $0.pixel_height == 1320 }) ?? false) {
                resizedOutputs = try await vsock.syncDisplayMode(on: vm).outputs ?? resizedOutputs
            }
            try await Task.sleep(for: .milliseconds(250))

            // Re-verify window geometry after arbitrary aspect-ratio resize
            let postResizeVerify = try await vsock.verifyStep12Runtime(live: options.liveMode, on: vm)
            let winAfterResizeW = postResizeVerify.viewport_and_fluency?.window.width ?? 0
            let winAfterResizeH = postResizeVerify.viewport_and_fluency?.window.height ?? 0

            // 4. Quick 10x workspace switch check on formal engine
            try await vsock.warmFastControlChannel(on: vm)
            var rtts: [Double] = []
            var guestTimes: [Double] = []
            for idx in 0..<10 {
                let target = (idx % 2 == 0) ? "cage-b" : "cage-a"
                let timed = try await vsock.switchWorkspace(to: target, on: vm)
                rtts.append(timed.rttMilliseconds)
                guestTimes.append(timed.value.guest_switch_ms ?? 0.0)
            }
            rtts.sort()
            guestTimes.sort()
            let switchStats = WorkspaceSwitchStats(
                count: rtts.count,
                minRttMs: rtts.first ?? 0.0,
                medianRttMs: percentile(rtts, p: 50.0),
                p95RttMs: percentile(rtts, p: 95.0),
                p99RttMs: percentile(rtts, p: 99.0),
                maxRttMs: rtts.last ?? 0.0,
                medianGuestSwitchMs: percentile(guestTimes, p: 50.0)
            )

            let activeGuestStatus = try await vsock.ping(on: vm).value
            let activeHostMem = try MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: vmConfig.rootfsURL)

            try await CheckpointSync.sync(name: "1_step12_verified", dir: options.checkpointDir)

            let report = Step12VerificationReport(
                mode: modeLabel,
                pid: pid,
                vmServicePID: activeHostMem.vmServicePID,
                hostLogicalCPUs: ProcessInfo.processInfo.activeProcessorCount,
                configuredCPUCount: manager.configuredCPUCount,
                configuredMemoryMB: manager.configuredMemorySizeMB,
                configuredNetworkDevices: manager.configuredNetworkDeviceCount,
                manifestVerified: true,
                manifest: manifest,
                coldBootVsockReadySeconds: vsockReady.coldBootSeconds,
                coldBootWaylandReadySeconds: coldBootWaylandSec,
                launchGUI: launchRes,
                step12Verify: step12Res,
                hostIMESyncAudit: hostIMESyncAudit,
                ultrawideResizeOutputs: resizedOutputs,
                ultrawideWindowWidth: winAfterResizeW,
                ultrawideWindowHeight: winAfterResizeH,
                switchStats: switchStats,
                activeDualChromiumHostMemory: activeHostMem,
                activeDualChromiumGuestMemInfoKB: activeGuestStatus.meminfo_kb,
                mockProxyAMetrics: mockServerA?.metrics(),
                mockProxyBMetrics: mockServerB?.metrics()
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

            proxyMux.detachAll()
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
            proxyMux.detachAll()
            await manager.stop()
            return 1
        }
    }
}

@main
enum SpikeAppEntrypoint {
    static func main() {
        if CommandLine.arguments.contains("--headless-verify-1.2") {
            let options = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
            Task { @MainActor in
                let code = await HeadlessStep12Verifier.run(options: options)
                Darwin.exit(code)
            }
            dispatchMain()
        } else if CommandLine.arguments.contains("--headless-verify-1.1") {
            let options = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
            Task { @MainActor in
                let code = await HeadlessStep11Verifier.run(options: options)
                Darwin.exit(code)
            }
            dispatchMain()
        } else if CommandLine.arguments.contains("--headless-verify-0.3") {
            let options = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
            Task { @MainActor in
                let code = await HeadlessStep03Verifier.run(options: options)
                Darwin.exit(code)
            }
            dispatchMain()
        } else if CommandLine.arguments.contains("--headless-verify-0.2") {
            let options = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
            Task { @MainActor in
                let code = await HeadlessStep02Verifier.run(options: options)
                Darwin.exit(code)
            }
            dispatchMain()
        } else if CommandLine.arguments.contains("--headless-verify") {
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
