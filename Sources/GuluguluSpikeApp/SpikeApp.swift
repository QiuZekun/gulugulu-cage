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

    // Step 0.2 options
    var liveMode: Bool = false
    var cageAProxyURL: String? = nil
    var cageBProxyURL: String? = nil
    var remoteDNSHost: String = "8.8.8.8"
    var requestsPerCage: Int = 20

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

struct GuluguluSpikeGUIApp: App {
    private let repoRoot: URL

    init() {
        let opts = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
        self.repoRoot = opts.repoRoot
    }

    var body: some Scene {
        WindowGroup("Gulugulu Cage - Spike 0.2") {
            SpikeWorkbenchView(repoRoot: repoRoot)
        }
    }
}

@main
enum SpikeAppEntrypoint {
    static func main() {
        if CommandLine.arguments.contains("--headless-verify-0.2") {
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
