import Darwin
import Foundation
import GuluguluCore
@preconcurrency import Virtualization

struct EngineHostOptions: Sendable {
    var socketPath: String
    var ptySocketPath: String
    var engineDir: URL
    var dataDiskURL: URL? = nil
    var trustedIdentitiesURL: URL? = nil
    var mockProxies: Bool = false
    var cpuCount: Int = EngineVMConfiguration.defaultEngineCPUCount
    var memoryMB: UInt64 = EngineVMConfiguration.defaultEngineMemorySizeMB
    var remoteDNSHost: String = "8.8.8.8"
    var ephemeralRootfs: Bool = false
    var showHelp: Bool = false

    static func deriveDefaultPtySocketPath(from rpcSocketPath: String) -> String {
        let url = URL(fileURLWithPath: rpcSocketPath)
        let parent = url.deletingLastPathComponent()
        let fileName = url.lastPathComponent
        if fileName == "engine.sock" {
            return parent.appendingPathComponent("pty.sock").path
        }
        let stem = url.deletingPathExtension().lastPathComponent
        let candidate = parent.appendingPathComponent("\(stem)-pty.sock").path
        if candidate.utf8.count <= 102 {
            return candidate
        }
        return parent.appendingPathComponent("pty.sock").path
    }

    static func parse(
        arguments: [String],
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) throws -> EngineHostOptions {
        var repoRoot = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        if let execPath = CommandLine.arguments.first {
            let absExec = URL(fileURLWithPath: execPath).standardizedFileURL.path
            if let range = absExec.range(of: "/.build/") {
                let candidate = String(absExec[..<range.lowerBound])
                if FileManager.default.fileExists(atPath: candidate + "/Package.swift") {
                    repoRoot = URL(fileURLWithPath: candidate, isDirectory: true)
                }
            }
        }

        let defaultSock = environment["GULUGULU_ENGINE_SOCKET"]
            ?? (NSTemporaryDirectory() as NSString).appendingPathComponent("gulugulu-engine.sock")
        let explicitEnvPtySock = environment["GULUGULU_ENGINE_PTY_SOCKET"]?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let defaultPtySock = (explicitEnvPtySock?.isEmpty == false)
            ? explicitEnvPtySock!
            : deriveDefaultPtySocketPath(from: defaultSock)
        var hasExplicitPtySock = (explicitEnvPtySock?.isEmpty == false)

        let defaultEngineDir: URL
        if let envEngine = environment["GULUGULU_ENGINE_DIR"], !envEngine.isEmpty {
            defaultEngineDir = URL(fileURLWithPath: envEngine, isDirectory: true)
        } else {
            defaultEngineDir = repoRoot.appendingPathComponent(".build/engine", isDirectory: true)
        }

        var opts = EngineHostOptions(
            socketPath: defaultSock,
            ptySocketPath: defaultPtySock,
            engineDir: defaultEngineDir
        )
        if let envDNS = environment["CAGE_REMOTE_DNS"], !envDNS.isEmpty {
            opts.remoteDNSHost = envDNS
        }
        if let envDataDisk = environment["GULUGULU_DATA_DISK"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !envDataDisk.isEmpty {
            opts.dataDiskURL = URL(fileURLWithPath: envDataDisk).standardizedFileURL
        }
        if let envTrusted = environment["GULUGULU_TRUSTED_IDENTITIES"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !envTrusted.isEmpty {
            opts.trustedIdentitiesURL = URL(fileURLWithPath: envTrusted).standardizedFileURL
        }

        var idx = 1
        while idx < arguments.count {
            let arg = arguments[idx]
            switch arg {
            case "--socket", "-s":
                guard idx + 1 < arguments.count else {
                    throw EngineHostRPCError.invalidParams("Missing value for --socket")
                }
                opts.socketPath = arguments[idx + 1]
                if !hasExplicitPtySock {
                    opts.ptySocketPath = deriveDefaultPtySocketPath(from: opts.socketPath)
                }
                idx += 1
            case "--pty-socket":
                guard idx + 1 < arguments.count else {
                    throw EngineHostRPCError.invalidParams("Missing value for --pty-socket")
                }
                opts.ptySocketPath = arguments[idx + 1]
                hasExplicitPtySock = true
                idx += 1
            case "--engine-dir":
                guard idx + 1 < arguments.count else {
                    throw EngineHostRPCError.invalidParams("Missing value for --engine-dir")
                }
                opts.engineDir = URL(fileURLWithPath: arguments[idx + 1], isDirectory: true)
                idx += 1
            case "--data-disk":
                guard idx + 1 < arguments.count else {
                    throw EngineHostRPCError.invalidParams("Missing value for --data-disk")
                }
                let rawDisk = arguments[idx + 1].trimmingCharacters(in: .whitespacesAndNewlines)
                guard !rawDisk.isEmpty else {
                    throw EngineHostRPCError.invalidParams("Empty path for --data-disk")
                }
                opts.dataDiskURL = URL(fileURLWithPath: rawDisk).standardizedFileURL
                idx += 1
            case "--trusted-identities":
                guard idx + 1 < arguments.count else {
                    throw EngineHostRPCError.invalidParams("Missing value for --trusted-identities")
                }
                let rawTrusted = arguments[idx + 1].trimmingCharacters(in: .whitespacesAndNewlines)
                guard !rawTrusted.isEmpty else {
                    throw EngineHostRPCError.invalidParams("Empty path for --trusted-identities")
                }
                opts.trustedIdentitiesURL = URL(fileURLWithPath: rawTrusted).standardizedFileURL
                idx += 1
            case "--mock-proxies":
                opts.mockProxies = true
            case "--ephemeral-rootfs":
                opts.ephemeralRootfs = true
            case "--cpu-count":
                guard idx + 1 < arguments.count, let v = Int(arguments[idx + 1]), v >= 1 else {
                    throw EngineHostRPCError.invalidParams("Invalid value for --cpu-count")
                }
                opts.cpuCount = v
                idx += 1
            case "--memory-mb":
                guard idx + 1 < arguments.count, let v = UInt64(arguments[idx + 1]), v >= 128 else {
                    throw EngineHostRPCError.invalidParams("Invalid value for --memory-mb")
                }
                opts.memoryMB = v
                idx += 1
            case "--remote-dns":
                guard idx + 1 < arguments.count else {
                    throw EngineHostRPCError.invalidParams("Missing value for --remote-dns")
                }
                opts.remoteDNSHost = arguments[idx + 1]
                idx += 1
            case "--help", "-h":
                opts.showHelp = true
            default:
                throw EngineHostRPCError.invalidParams("Unknown CLI argument '\(arg)'")
            }
            idx += 1
        }

        return opts
    }

    static var usageText: String {
        """
        Usage: gulugulu-engine-host [options]
          --socket <path>        Unix Domain Socket path for JSON-RPC (created with mode 0600)
          --pty-socket <path>    Unix Domain Socket path for binary PTY streams (default: pty.sock, mode 0600)
          --engine-dir <dir>     Directory containing vmlinuz, initrd.img, rootfs.ext4
          --data-disk <path>     Persistent user data disk image (8 GiB sparse ext4 mounted at /data via /dev/vdb)
          --trusted-identities <path> Trusted diskless-preflighted engine digest registry JSON
          --mock-proxies         Start built-in offline IN/US dual LocalMockSocksServer instances
          --ephemeral-rootfs     Clone rootfs.ext4 via APFS CoW before booting so source stays pristine
          --cpu-count <n>        Requested vCPU count (default: 4, clamped to host cores)
          --memory-mb <mb>       Max physical memory ceiling in MB (default: 2048, paired with Virtio-Balloon)
          --remote-dns <ipv4>    Default remote DNS server translated over TCP:53 (default: 8.8.8.8)
          --help                 Show this help message
        """
    }
}

enum EngineHostRPCError: Error, LocalizedError {
    case parseError(String)
    case invalidRequest(String)
    case methodNotFound(String)
    case invalidParams(String)
    case engineStateError(String)
    case internalError(String)

    var rpcCode: Int {
        switch self {
        case .parseError:
            return -32700
        case .invalidRequest:
            return -32600
        case .methodNotFound:
            return -32601
        case .invalidParams:
            return -32602
        case .engineStateError:
            return -32001
        case .internalError:
            return -32603
        }
    }

    var errorDescription: String? {
        switch self {
        case .parseError(let msg),
             .invalidRequest(let msg),
             .invalidParams(let msg),
             .engineStateError(let msg),
             .internalError(let msg):
            return msg
        case .methodNotFound(let method):
            return "Unknown RPC method '\(method)'"
        }
    }
}

private struct SendableJSONDictBox: @unchecked Sendable {
    let dict: [String: Any]
}

private final class GuestEventVsockListenerBridge: NSObject, VZVirtioSocketListenerDelegate, @unchecked Sendable {
    private let handler: @Sendable (Data) async -> Data

    init(handler: @escaping @Sendable (Data) async -> Data) {
        self.handler = handler
        super.init()
    }

    @objc(listener:shouldAcceptNewConnection:fromSocketDevice:)
    func listener(
        _ listener: VZVirtioSocketListener,
        shouldAcceptNewConnection connection: VZVirtioSocketConnection,
        from socketDevice: VZVirtioSocketDevice
    ) -> Bool {
        let dupFD = Darwin.dup(connection.fileDescriptor)
        guard dupFD >= 0 else {
            connection.close()
            return false
        }
        var yes: Int32 = 1
        _ = Darwin.setsockopt(dupFD, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

        let retainedConn = PtyVsockConnectionBox(connection)
        let eventHandler = self.handler
        spawnDedicatedIOThread(fd: dupFD, retainedConn: retainedConn, handler: eventHandler)
        return true
    }

    private func spawnDedicatedIOThread(
        fd: Int32,
        retainedConn: PtyVsockConnectionBox,
        handler: @escaping @Sendable (Data) async -> Data
    ) {
        DispatchQueue.global(qos: .userInitiated).async {
            var lineBuf = Data()
            var byte: UInt8 = 0
            while lineBuf.count < 32768 {
                let n = Darwin.read(fd, &byte, 1)
                if n < 0 {
                    if errno == EINTR { continue }
                    break
                }
                if n == 0 || byte == 0x0A {
                    break
                }
                lineBuf.append(byte)
            }

            guard !lineBuf.isEmpty else {
                Darwin.close(fd)
                retainedConn.connection.close()
                return
            }

            let sema = DispatchSemaphore(value: 0)
            final class ReplyBox: @unchecked Sendable {
                var data = Data("{\"ok\":false,\"error\":\"unhandled\"}\n".utf8)
            }
            let replyBox = ReplyBox()
            Task {
                replyBox.data = await handler(lineBuf)
                sema.signal()
            }
            sema.wait()

            replyBox.data.withUnsafeBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return }
                var off = 0
                while off < rawBuf.count {
                    let w = Darwin.write(fd, base.advanced(by: off), rawBuf.count - off)
                    if w < 0 {
                        if errno == EINTR { continue }
                        break
                    }
                    if w == 0 { break }
                    off += w
                }
            }
            Darwin.close(fd)
            retainedConn.connection.close()
        }
    }
}

@MainActor
final class EngineHostController {
    let options: EngineHostOptions
    weak var ptyBridgeServer: UnixSocketPtyBridgeServer?
    var rpcNotificationBroadcaster: (@Sendable (String, [String: Any]) -> Void)?

    private let vsockClient = VsockControlClient()
    private let proxyMux = CageProxyMultiplexer()
    private var guestEventVsockListener: VZVirtioSocketListener?
    private var guestEventListenerDelegate: GuestEventVsockListenerBridge?
    private var nextOpenUrlEventSeq: Int = 1
    private var recentOpenUrlEvents: [[String: Any]] = []

    private var vmManager: EngineVMManager?
    private var vmTransitionInProgress: Bool = false
    private var activeEngineStartTask: Task<SendableJSONDictBox, any Error>?
    private var activeReclaimMemoryTask: Task<SendableJSONDictBox, any Error>?
    private var desiredBalloonTargetMB: UInt64?
    private var cachedVmReusableBytes: UInt64 = 0
    private var activeCageEnsureTasks: [String: Task<SendableJSONDictBox, any Error>] = [:]
    private var activeEngineDir: URL
    private var activeDataDiskURL: URL?
    private var activeRootfsURL: URL?
    private var ephemeralRootfsTempURL: URL?
    private var activeBootInstanceID: String?
    private var activeManifestImageVersion: String?
    private var currentBootIsDisklessPreflight: Bool = false
    private var totalVmBootsCount: Int = 0
    private var disklessVmBootsCount: Int = 0
    private var dataDiskAttachedVmBootsCount: Int = 0

    private var lastColdBootSeconds: Double?
    private var lastPingRttMs: Double?

    private var mockServerA: LocalMockSocksServer?
    private var mockServerB: LocalMockSocksServer?
    private var extraMockServers: [String: LocalMockSocksServer] = [:]
    private var dynamicMockServers: [String: LocalMockSocksServer] = [:]
    private var knownDynamicMockURLs: Set<String> = []
    private var nextDynamicMockSeq: Int = 1

    private var initializedNetnsCages: Set<String> = []
    private var guestNetStatuses: [String: GuestCageNetStatus] = [:]
    private var activeContainerCages: Set<String> = []
    private var guestContainerStatuses: [String: GuestCageContainerStatusResponse] = [:]
    private var workspaceMountsByCage: [String: [String: CageWorkspaceMountEntry]] = [:]
    private var workspaceMountOrderByCage: [String: [String]] = [:]

    private var powerEventSeq: Int = 0
    private var systemSuspended: Bool = false
    private var lastPowerEvent: String?
    private var lastPowerEventSource: String?
    private var lastPowerEventAt: String?
    private var lastClockSyncResult: [String: Any]?

    init(options: EngineHostOptions) throws {
        self.options = options
        self.activeEngineDir = options.engineDir
        self.activeDataDiskURL = options.dataDiskURL
        if options.mockProxies {
            let srvA = LocalMockSocksServer(identity: .indiaProxyA)
            let srvB = LocalMockSocksServer(identity: .usProxyB)
            let portA = try srvA.start()
            let portB = try srvB.start()
            self.mockServerA = srvA
            self.mockServerB = srvB
            fputs(
                "[gulugulu-engine-host] Built-in mock proxies listening: IN=\(srvA.socks5URLString) (127.0.0.1:\(portA)), US=\(srvB.socks5URLString) (127.0.0.1:\(portB))\n",
                stderr
            )
        }
    }

    func handleRequestLine(_ rawLine: Data) async -> (responseLine: Data, shouldShutdownDaemon: Bool) {
        let parsedObj: Any
        do {
            parsedObj = try JSONSerialization.jsonObject(with: rawLine, options: [])
        } catch {
            let errLine = Self.serializeErrorResponse(
                id: NSNull(),
                code: EngineHostRPCError.parseError("").rpcCode,
                message: "Invalid JSON payload: \(error.localizedDescription)"
            )
            return (errLine, false)
        }

        guard let dict = parsedObj as? [String: Any] else {
            let errLine = Self.serializeErrorResponse(
                id: NSNull(),
                code: EngineHostRPCError.invalidRequest("").rpcCode,
                message: "JSON-RPC request must be a JSON object"
            )
            return (errLine, false)
        }

        let rpcID: Any = dict["id"] ?? NSNull()
        guard let method = dict["method"] as? String, !method.isEmpty else {
            let errLine = Self.serializeErrorResponse(
                id: rpcID,
                code: EngineHostRPCError.invalidRequest("").rpcCode,
                message: "Missing string field 'method'"
            )
            return (errLine, false)
        }

        let params: [String: Any]
        if let rawParams = dict["params"], !(rawParams is NSNull) {
            guard let objParams = rawParams as? [String: Any] else {
                let errLine = Self.serializeErrorResponse(
                    id: rpcID,
                    code: EngineHostRPCError.invalidParams("").rpcCode,
                    message: "'params' must be a JSON object when provided"
                )
                return (errLine, false)
            }
            params = objParams
        } else {
            params = [:]
        }

        do {
            let (resultObj, shouldShutdown) = try await dispatchMethod(method: method, params: params)
            let okLine = try Self.serializeSuccessResponse(id: rpcID, result: resultObj)
            return (okLine, shouldShutdown)
        } catch let rpcErr as EngineHostRPCError {
            let errLine = Self.serializeErrorResponse(
                id: rpcID,
                code: rpcErr.rpcCode,
                message: rpcErr.localizedDescription
            )
            return (errLine, false)
        } catch {
            let errLine = Self.serializeErrorResponse(
                id: rpcID,
                code: -32000,
                message: error.localizedDescription
            )
            return (errLine, false)
        }
    }

    func gracefulShutdown() async {
        ptyBridgeServer?.severAllActiveSessions()
        vsockClient.closePersistentConnections()
        detachGuestEventVsockListener()
        proxyMux.unbindAll()
        mockServerA?.stop()
        mockServerB?.stop()
        mockServerA = nil
        mockServerB = nil
        for (_, srv) in extraMockServers {
            srv.stop()
        }
        extraMockServers.removeAll()
        for (_, srv) in dynamicMockServers {
            srv.stop()
        }
        dynamicMockServers.removeAll()
        knownDynamicMockURLs.removeAll()

        if let manager = vmManager {
            if let vm = manager.virtualMachine, manager.stateDescription == "running" {
                if let syncErr = await vsockClient.requestGuestShutdownBestEffort(on: vm) {
                    fputs(
                        "[gulugulu-engine-host] ERROR: sync_data_disk failed during daemon gracefulShutdown: \(syncErr.localizedDescription)\n",
                        stderr
                    )
                }
                await waitForGuestCleanPoweroff(vm)
            }
            try? await manager.stop()
        }
        vmManager = nil
        currentBootIsDisklessPreflight = false
        activeRootfsURL = nil
        activeBootInstanceID = nil
        activeManifestImageVersion = nil
        desiredBalloonTargetMB = nil
        cachedVmReusableBytes = 0
        cleanupEphemeralRootfs()
        initializedNetnsCages.removeAll()
        guestNetStatuses.removeAll()
        activeContainerCages.removeAll()
        guestContainerStatuses.removeAll()
        workspaceMountsByCage.removeAll()
        workspaceMountOrderByCage.removeAll()
    }

    func openGuestPtyVsockConnection() async throws -> PtyVsockConnectionBox {
        if let inflightBoot = activeEngineStartTask {
            _ = try await inflightBoot.value
        }
        let vm = try requireRunningVM()
        guard let socketDevice = vm.socketDevices.compactMap({ $0 as? VZVirtioSocketDevice }).first else {
            throw VsockControlError.missingSocketDevice
        }
        return try await withCheckedThrowingContinuation { continuation in
            socketDevice.connect(toPort: VsockControlClient.defaultPtyPort) { result in
                switch result {
                case .success(let conn):
                    continuation.resume(returning: PtyVsockConnectionBox(conn))
                case .failure(let err):
                    continuation.resume(throwing: err)
                }
            }
        }
    }

    // MARK: - RPC Dispatch

    private func dispatchMethod(method: String, params: [String: Any]) async throws -> (Any, Bool) {
        switch method {
        case "engine.status", "engine.ping", "daemon.ping":
            let includeGuest = (params["include_guest_ping"] as? Bool) ?? true
            return (try await buildStatusSnapshot(includeGuestPing: includeGuest), false)

        case "engine.memory_footprint":
            return (try handleMemoryFootprint(params: params), false)

        case "engine.start":
            return (try await handleEngineStart(params: params), false)

        case "engine.stop":
            return (try await handleEngineStop(params: params), false)

        case "engine.set_balloon":
            return (try await handleSetBalloon(params: params), false)

        case "engine.reclaim_memory", "engine.drop_caches":
            return (try await handleReclaimMemory(params: params), false)

        case "engine.audit_components":
            let vm = try requireRunningVM()
            let audit = try await vsockClient.auditEngineComponents(on: vm)
            return (try Self.encodeToJSONObject(audit), false)

        case "engine.root_net_probe":
            let vm = try requireRunningVM()
            let targets = (params["targets"] as? [String])
                ?? ["1.1.1.1:80", "8.8.8.8:53", "198.18.100.10:80", "103.21.244.10:443"]
            let res = try await vsockClient.probeRootZeroNetwork(targets: targets, on: vm)
            return (try Self.encodeToJSONObject(res), false)

        case "engine.power_event":
            return (try await handlePowerEvent(params: params, source: "rpc"), false)

        case "engine.sync_clock":
            return (try await handleSyncClock(params: params), false)

        case "engine.sync_data_disk":
            let vm = try requireRunningVM()
            let prepareShutdown = (params["prepare_shutdown"] as? Bool) ?? false
            let strict = (params["strict"] as? Bool) ?? false
            let res: GuestSyncDataDiskResponse
            if strict {
                res = try await vsockClient.syncGuestDataDisk(
                    prepareForShutdown: prepareShutdown,
                    on: vm
                )
            } else {
                res = try await vsockClient.querySyncGuestDataDisk(
                    prepareForShutdown: prepareShutdown,
                    on: vm
                )
            }
            return (try Self.encodeToJSONObject(res), false)

        case "engine.test_configure_sync_fault":
            if let vmStopErr = params["vm_stop_error"] as? String {
                let clean = vmStopErr.trimmingCharacters(in: .whitespacesAndNewlines)
                vmManager?.simulatedStopErrorReasonForTesting = clean.isEmpty ? nil : clean
            } else if params.keys.contains("vm_stop_error") {
                vmManager?.simulatedStopErrorReasonForTesting = nil
            }
            let vm = try requireRunningVM()
            let errReason = params["error"] as? String
            let devFsyncErr = params["device_fsync_error"] as? String
            let holdBusy = (params["hold_busy_fd"] as? Bool) ?? false
            var res = try await vsockClient.configureGuestSyncFaultForTesting(
                errorReason: errReason,
                deviceFsyncError: devFsyncErr,
                holdBusyFD: holdBusy,
                on: vm
            )
            res["vm_stop_error"] = vmManager?.simulatedStopErrorReasonForTesting ?? NSNull()
            return (res, false)

        case "mock_proxy.control":
            return (try handleMockProxyControl(params: params), false)

        case "cage.preflight_probe":
            return (try await handlePreflightProbe(params: params), false)

        case "cage.bind_gateway":
            return (try handleBindGateway(params: params), false)

        case "cage.reconnect_gateway":
            return (try await handleReconnectGateway(params: params), false)

        case "cage.unbind_gateway":
            return (try handleUnbindGateway(params: params), false)

        case "cage.set_kill_switch":
            return (try handleSetKillSwitch(params: params), false)

        case "cage.setup_netns":
            return (try await handleSetupNetns(params: params), false)

        case "cage.teardown_netns":
            return (try await handleTeardownNetns(), false)

        case "cage.start_container":
            return (try await handleStartContainer(params: params), false)

        case "cage.freeze":
            return (try await handleCageFreeze(params: params), false)

        case "cage.thaw":
            return (try await handleCageThaw(params: params), false)

        case "cage.container_status":
            return (try await handleCageContainerStatus(params: params), false)

        case "cage.destroy_container":
            return (try await handleDestroyContainer(params: params), false)

        case "cage.mount_workspace":
            return (try await handleMountWorkspace(params: params), false)

        case "cage.unmount_workspace":
            return (try await handleUnmountWorkspace(params: params), false)

        case "cage.list_workspaces":
            return (try await handleListWorkspaces(params: params), false)

        case "cage.export_state":
            return (try await handleCageExportState(params: params), false)

        case "cage.import_state":
            return (try await handleCageImportState(params: params), false)

        case "cage.ensure_pty_ready":
            return (try await handleEnsurePtyReady(params: params), false)

        case "cage.exec":
            return (try await handleCageExec(params: params), false)

        case "cage.security_probe":
            return (try await handleCageSecurityProbe(params: params), false)

        case "cage.loopback_isolation_probe":
            return (try await handleLoopbackIsolationProbe(params: params), false)

        case "cage.register_oauth_callback":
            return (try handleRegisterOAuthCallback(params: params), false)

        case "cage.revoke_oauth_callback":
            return (try handleRevokeOAuthCallback(params: params), false)

        case "cage.oauth_status":
            return (try handleOAuthStatus(params: params), false)

        case "daemon.shutdown":
            return (["shutting_down": true, "daemon_pid": Int(getpid())], true)

        default:
            throw EngineHostRPCError.methodNotFound(method)
        }
    }

    // MARK: - Engine Lifecycle Handlers

    private func resolveAndRememberDataDiskURL(from params: [String: Any]) -> URL? {
        if let rawPath = params["data_disk_path"] as? String {
            let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                let resolved = URL(fileURLWithPath: trimmed).standardizedFileURL
                self.activeDataDiskURL = resolved
                return resolved
            }
        }
        return self.activeDataDiskURL ?? self.options.dataDiskURL
    }

    private func resolveDataDiskURLForBoot(from params: [String: Any]) -> (url: URL?, isDisklessPreflight: Bool) {
        let explicitDiskless =
            ((params["diskless_preflight"] as? Bool) == true) ||
            (params["data_disk_path"] is NSNull)
        if explicitDiskless {
            return (nil, true)
        }
        return (resolveAndRememberDataDiskURL(from: params), false)
    }

    private func effectiveTrustedIdentitiesURL(forDataDisk dataDiskURL: URL) -> URL {
        if let explicit = options.trustedIdentitiesURL {
            return explicit.standardizedFileURL
        }
        return dataDiskURL
            .standardizedFileURL
            .deletingLastPathComponent()
            .appendingPathComponent("trusted-engine-identities.json")
    }

    private static func readRegularFileStatWitness(at url: URL) throws -> (
        sizeBytes: UInt64,
        dev: String,
        ino: String,
        size: String,
        mtimeNs: String,
        ctimeNs: String
    ) {
        var st = Darwin.stat()
        guard Darwin.lstat(url.path, &st) == 0 else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Missing or unreadable engine artifact at \(url.path) (errno=\(errno))"
            )
        }
        let fileType = st.st_mode & S_IFMT
        guard fileType == S_IFREG else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Refusing non-regular or symlink engine artifact at \(url.path)"
            )
        }
        guard st.st_size > 0 else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Empty engine artifact at \(url.path)"
            )
        }
        let sizeU64 = UInt64(st.st_size)
        let mNs = Int64(st.st_mtimespec.tv_sec) * 1_000_000_000 + Int64(st.st_mtimespec.tv_nsec)
        let cNs = Int64(st.st_ctimespec.tv_sec) * 1_000_000_000 + Int64(st.st_ctimespec.tv_nsec)
        return (
            sizeBytes: sizeU64,
            dev: "\(st.st_dev)",
            ino: "\(st.st_ino)",
            size: "\(st.st_size)",
            mtimeNs: "\(mNs)",
            ctimeNs: "\(cNs)"
        )
    }

    private static func statWitnessEntryMatches(
        _ witnessDict: [String: Any]?,
        actual: (sizeBytes: UInt64, dev: String, ino: String, size: String, mtimeNs: String, ctimeNs: String)
    ) -> Bool {
        guard let witnessDict,
              let dev = witnessDict["dev"] as? String,
              let ino = witnessDict["ino"] as? String,
              let size = witnessDict["size"] as? String,
              let mtimeNs = witnessDict["mtimeNs"] as? String,
              let ctimeNs = witnessDict["ctimeNs"] as? String
        else {
            return false
        }
        return dev == actual.dev &&
            ino == actual.ino &&
            size == actual.size &&
            mtimeNs == actual.mtimeNs &&
            ctimeNs == actual.ctimeNs
    }

    private struct CanonicalManifestArtifactSpec {
        let filename: String
        let sizeBytes: UInt64
        let sha256: String
    }

    private struct VerifiedCanonicalManifestArtifacts {
        let vmlinuz: CanonicalManifestArtifactSpec
        let initrd: CanonicalManifestArtifactSpec
        let rootfs: CanonicalManifestArtifactSpec
    }

    private static func isValidSha256Hex(_ raw: String) -> Bool {
        guard raw.count == 64 else {
            return false
        }
        return raw.unicodeScalars.allSatisfy { scalar in
            ("0"..."9").contains(scalar) || ("a"..."f").contains(scalar)
        }
    }

    /// Strictly validates `manifest.json` bootable artifact declarations so that:
    /// - `kernel` (`vmlinuz` / `kernel`) filename MUST equal `"vmlinuz"` (`EngineVMConfiguration.canonicalKernelFilename`)
    /// - `initrd` (`initrd` / `initrd.img`) filename MUST equal `"initrd.img"` (`EngineVMConfiguration.canonicalInitrdFilename`)
    /// - `rootfs` (`rootfs` / `rootfs.ext4`) filename MUST equal `"rootfs.ext4"` (`EngineVMConfiguration.canonicalRootfsFilename`)
    /// Any custom or non-canonical filename immediately throws `ENGINE_MANIFEST_NONCANONICAL_ARTIFACT`,
    /// guaranteeing 100% path identity with `EngineVMConfiguration.defaultEngine` (`EngineVMManager`).
    @discardableResult
    private static func validateManifestCanonicalArtifacts(
        in engineDir: URL,
        requireManifest: Bool
    ) throws -> VerifiedCanonicalManifestArtifacts? {
        let cleanDir = engineDir.standardizedFileURL
        let manifestURL = cleanDir.appendingPathComponent("manifest.json")
        var manifestSt = Darwin.stat()
        guard Darwin.lstat(manifestURL.path, &manifestSt) == 0 else {
            if requireManifest {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Missing or unreadable manifest.json at \(manifestURL.path)."
                )
            }
            return nil
        }
        guard (manifestSt.st_mode & S_IFMT) == S_IFREG,
              manifestSt.st_size > 0,
              manifestSt.st_size <= 1024 * 1024
        else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Invalid or non-regular manifest.json at \(manifestURL.path)."
            )
        }

        guard let mData = try? Data(contentsOf: manifestURL),
              let mObj = (try? JSONSerialization.jsonObject(with: mData)) as? [String: Any]
        else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Malformed JSON in manifest.json at \(manifestURL.path)."
            )
        }

        guard let arts = mObj["artifacts"] as? [String: Any] else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: Engine manifest at \(manifestURL.path) is missing required artifacts dictionary."
            )
        }

        func requireCanonicalEntry(
            keys: [String],
            label: String,
            expectedFilename: String
        ) throws -> CanonicalManifestArtifactSpec {
            let presentKeys = keys.filter { key in
                guard let val = arts[key] else { return false }
                return !(val is NSNull)
            }
            guard !presentKeys.isEmpty else {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: Engine manifest at \(manifestURL.path) is missing required \(label) entry."
                )
            }
            guard presentKeys.count == 1 else {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: Engine manifest at \(manifestURL.path) contains duplicate alias keys for \(label) (\(presentKeys.joined(separator: ", ")))."
                )
            }
            guard let entryDict = arts[presentKeys[0]] as? [String: Any],
                  let rawFilename = entryDict["filename"] as? String
            else {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: Engine manifest \(label).filename at \(manifestURL.path) is missing or not a string."
                )
            }
            guard rawFilename == expectedFilename else {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: Engine manifest \(label).filename must strictly equal canonical '\(expectedFilename)' (got '\(rawFilename)'); refusing to load engine from \(cleanDir.path)."
                )
            }
            guard let sizeBytes = Self.extractUInt64(from: entryDict["sizeBytes"]),
                  sizeBytes > 0
            else {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: Engine manifest \(label).sizeBytes at \(manifestURL.path) is missing or invalid."
                )
            }
            let sha = (entryDict["sha256"] as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased() ?? ""
            guard Self.isValidSha256Hex(sha) else {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: Engine manifest \(label).sha256 at \(manifestURL.path) is not a valid 64-character SHA-256 hex digest."
                )
            }
            return CanonicalManifestArtifactSpec(
                filename: expectedFilename,
                sizeBytes: sizeBytes,
                sha256: sha
            )
        }

        let vmlinuz = try requireCanonicalEntry(
            keys: ["vmlinuz", "kernel"],
            label: "artifacts.vmlinuz",
            expectedFilename: EngineVMConfiguration.canonicalKernelFilename
        )
        let initrd = try requireCanonicalEntry(
            keys: ["initrd", "initrd.img"],
            label: "artifacts.initrd",
            expectedFilename: EngineVMConfiguration.canonicalInitrdFilename
        )
        let rootfs = try requireCanonicalEntry(
            keys: ["rootfs", "rootfs.ext4"],
            label: "artifacts.rootfs",
            expectedFilename: EngineVMConfiguration.canonicalRootfsFilename
        )

        return VerifiedCanonicalManifestArtifacts(
            vmlinuz: vmlinuz,
            initrd: initrd,
            rootfs: rootfs
        )
    }

    private static let trustedEngineIdentitiesSchemaVersion: Int = 2

    private static func extractStrictJsonInt(from raw: Any?) -> Int? {
        guard let num = raw as? NSNumber,
              CFGetTypeID(num) != CFBooleanGetTypeID()
        else {
            return nil
        }
        let dbl = num.doubleValue
        guard dbl.isFinite,
              dbl == dbl.rounded(.towardZero),
              dbl >= Double(Int.min),
              dbl <= Double(Int.max)
        else {
            return nil
        }
        return num.intValue
    }

    /// P0-02 Defense-in-Depth Hypervisor Interlock:
    /// Strictly forbids building or booting a VM with `dataDiskURL` (/dev/vdb) unless `manifest.json`
    /// strictly declares canonical artifact filenames (`vmlinuz`, `initrd.img`, `rootfs.ext4`) AND
    /// the exact same canonical on-disk files loaded by `EngineVMManager` are bound in
    /// `trusted-engine-identities.json` (`schemaVersion == 2`) to a diskless-preflight-verified
    /// `builtImageVersion >= 0.2.2` matching `manifest.json`.
    private func verifyTrustedEngineIdentityBeforeDataDiskAttach(
        engineDir: URL,
        dataDiskURL: URL,
        expectedManifestVersion: String,
        explicitIdentityKey: String?
    ) throws {
        guard let manifestArtifacts = try Self.validateManifestCanonicalArtifacts(
            in: engineDir,
            requireManifest: true
        ) else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Missing valid manifest.json in \(engineDir.path); refusing to attach \(dataDiskURL.path)."
            )
        }

        let trustURL = effectiveTrustedIdentitiesURL(forDataDisk: dataDiskURL)
        var trustSt = Darwin.stat()
        guard Darwin.lstat(trustURL.path, &trustSt) == 0,
              (trustSt.st_mode & S_IFMT) == S_IFREG,
              trustSt.st_size > 0,
              trustSt.st_size <= 4 * 1024 * 1024
        else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Refusing to attach persistent user data disk (\(dataDiskURL.path)) because engine directory (\(engineDir.path)) has not completed diskless identity preflight (missing valid \(trustURL.lastPathComponent))."
            )
        }

        guard let trustData = try? Data(contentsOf: trustURL),
              let trustRoot = (try? JSONSerialization.jsonObject(with: trustData)) as? [String: Any]
        else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Refusing to attach persistent user data disk (\(dataDiskURL.path)) because \(trustURL.lastPathComponent) is unreadable or malformed JSON."
            )
        }

        let actualSchemaVersion = Self.extractStrictJsonInt(from: trustRoot["schemaVersion"])
        guard actualSchemaVersion == Self.trustedEngineIdentitiesSchemaVersion else {
            let verDesc = actualSchemaVersion.map(String.init) ?? String(describing: trustRoot["schemaVersion"] ?? "missing")
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Refusing to attach persistent user data disk (\(dataDiskURL.path)) because \(trustURL.lastPathComponent) has unsupported schemaVersion (\(verDesc); required \(Self.trustedEngineIdentitiesSchemaVersion))."
            )
        }

        guard let entries = trustRoot["entries"] as? [String: [String: Any]],
              !entries.isEmpty
        else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Refusing to attach persistent user data disk (\(dataDiskURL.path)) because \(trustURL.lastPathComponent) contains no valid diskless-preflighted engine entries."
            )
        }

        let cleanDir = engineDir.standardizedFileURL
        let vURL = cleanDir.appendingPathComponent(EngineVMConfiguration.canonicalKernelFilename)
        let iURL = cleanDir.appendingPathComponent(EngineVMConfiguration.canonicalInitrdFilename)
        let rURL = cleanDir.appendingPathComponent(EngineVMConfiguration.canonicalRootfsFilename)

        let vStat = try Self.readRegularFileStatWitness(at: vURL)
        let iStat = try Self.readRegularFileStatWitness(at: iURL)
        let rStat = try Self.readRegularFileStatWitness(at: rURL)

        guard vStat.sizeBytes == manifestArtifacts.vmlinuz.sizeBytes,
              iStat.sizeBytes == manifestArtifacts.initrd.sizeBytes,
              rStat.sizeBytes == manifestArtifacts.rootfs.sizeBytes
        else {
            throw EngineHostRPCError.engineStateError(
                "ARTIFACT_SHA256_MISMATCH: Canonical on-disk engine artifact sizes in \(cleanDir.path) do not match manifest.json; refusing to attach \(dataDiskURL.path)."
            )
        }

        var matchedEntry: [String: Any]? = nil
        let cleanExplicitKey = explicitIdentityKey?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let expectedManifestKey = "\(manifestArtifacts.vmlinuz.sha256):\(manifestArtifacts.initrd.sha256):\(manifestArtifacts.rootfs.sha256)"

        // Fast path (<0.05ms): verify exact BigInt lstat witness recorded by verified diskless preflight on canonical URLs
        let candidateKeys: [String]
        if let cleanExplicitKey, !cleanExplicitKey.isEmpty, entries[cleanExplicitKey] != nil {
            candidateKeys = [cleanExplicitKey]
        } else {
            candidateKeys = Array(entries.keys)
        }
        for k in candidateKeys {
            guard k.lowercased() == expectedManifestKey,
                  let cand = entries[k],
                  let witness = cand["lastStatWitness"] as? [String: Any],
                  let wDir = witness["engineDir"] as? String,
                  URL(fileURLWithPath: wDir).standardizedFileURL.path == cleanDir.path,
                  (cand["vmlinuzSha256"] as? String)?.lowercased() == manifestArtifacts.vmlinuz.sha256,
                  (cand["initrdSha256"] as? String)?.lowercased() == manifestArtifacts.initrd.sha256,
                  (cand["rootfsSha256"] as? String)?.lowercased() == manifestArtifacts.rootfs.sha256,
                  Self.extractUInt64(from: cand["vmlinuzSizeBytes"]) == vStat.sizeBytes,
                  Self.extractUInt64(from: cand["initrdSizeBytes"]) == iStat.sizeBytes,
                  Self.extractUInt64(from: cand["rootfsSizeBytes"]) == rStat.sizeBytes,
                  Self.statWitnessEntryMatches(witness["vmlinuz"] as? [String: Any], actual: vStat),
                  Self.statWitnessEntryMatches(witness["initrd"] as? [String: Any], actual: iStat),
                  Self.statWitnessEntryMatches(witness["rootfs"] as? [String: Any], actual: rStat)
            else {
                continue
            }
            matchedEntry = cand
            break
        }

        // Fallback cryptographic path: stream-hash all 3 canonical files on disk via CryptoKit SHA-256
        if matchedEntry == nil {
            let vDigest: (sizeBytes: UInt64, sha256: String)
            let iDigest: (sizeBytes: UInt64, sha256: String)
            let rDigest: (sizeBytes: UInt64, sha256: String)
            do {
                vDigest = try EngineImageManifest.computeFileDigest(at: vURL)
                iDigest = try EngineImageManifest.computeFileDigest(at: iURL)
                rDigest = try EngineImageManifest.computeFileDigest(at: rURL)
            } catch {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Failed computing canonical on-disk engine artifact SHA-256 before attaching \(dataDiskURL.path): \(error.localizedDescription)"
                )
            }
            let actualKey = "\(vDigest.sha256.lowercased()):\(iDigest.sha256.lowercased()):\(rDigest.sha256.lowercased())"
            guard actualKey == expectedManifestKey else {
                throw EngineHostRPCError.engineStateError(
                    "ARTIFACT_SHA256_MISMATCH: Canonical on-disk engine artifact SHA-256 triplet in \(cleanDir.path) does not match manifest.json; refusing to attach \(dataDiskURL.path)."
                )
            }
            if let cleanExplicitKey, !cleanExplicitKey.isEmpty, cleanExplicitKey != actualKey {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Canonical on-disk engine artifact SHA-256 triplet does not match supplied trusted_identity_key; refusing to attach \(dataDiskURL.path)."
                )
            }
            if let cand = entries[actualKey],
               (cand["vmlinuzSha256"] as? String)?.lowercased() == vDigest.sha256.lowercased(),
               (cand["initrdSha256"] as? String)?.lowercased() == iDigest.sha256.lowercased(),
               (cand["rootfsSha256"] as? String)?.lowercased() == rDigest.sha256.lowercased(),
               Self.extractUInt64(from: cand["vmlinuzSizeBytes"]) == vDigest.sizeBytes,
               Self.extractUInt64(from: cand["initrdSizeBytes"]) == iDigest.sizeBytes,
               Self.extractUInt64(from: cand["rootfsSizeBytes"]) == rDigest.sizeBytes {
                matchedEntry = cand
            }
        }

        guard let verifiedEntry = matchedEntry else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: On-disk engine artifacts in \(cleanDir.path) are NOT present in \(trustURL.lastPathComponent); diskless identity preflight is strictly required before attaching \(dataDiskURL.path)."
            )
        }

        let trustedBuiltVer = (verifiedEntry["builtImageVersion"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard Self.isPersistentDataDiskEngineVersionSupported(trustedBuiltVer) else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Diskless-preflighted Guest built_image_version (\(trustedBuiltVer.isEmpty ? "missing" : trustedBuiltVer)) is below minimum safe version \(Self.minPersistentDataDiskEngineVersion); refusing to attach \(dataDiskURL.path)."
            )
        }
        guard trustedBuiltVer == expectedManifestVersion else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_VERSION_MISMATCH: Diskless-preflighted Guest built_image_version (\(trustedBuiltVer)) does not match manifest.json imageVersion (\(expectedManifestVersion)); refusing to attach \(dataDiskURL.path)."
            )
        }
    }

    private func waitForGuestCleanPoweroff(_ vm: VZVirtualMachine, maxMilliseconds: Int = 500) async {
        var waited = 0
        while waited < maxMilliseconds {
            if vm.state != .running && vm.state != .starting {
                break
            }
            try? await Task.sleep(for: .milliseconds(25))
            waited += 25
        }
    }

    private func handleEngineStart(params: [String: Any]) async throws -> [String: Any] {
        let (_, requestedDiskless) = resolveDataDiskURLForBoot(from: params)
        if !requestedDiskless {
            _ = resolveAndRememberDataDiskURL(from: params)
        }
        if let manager = vmManager,
           let vm = manager.virtualMachine,
           manager.stateDescription == "running" {
            if self.currentBootIsDisklessPreflight != requestedDiskless {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_DISKLESS_PREFLIGHT_IN_PROGRESS: Cannot reuse running VM across diskless preflight and persistent data-disk boot modes"
                )
            }
            var snapshot = try await buildStatusSnapshot(includeGuestPing: true)
            snapshot["already_running"] = true
            _ = vm
            return snapshot
        }

        if let inflight = activeEngineStartTask {
            if self.currentBootIsDisklessPreflight != requestedDiskless {
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_DISKLESS_PREFLIGHT_IN_PROGRESS: Engine VM start transition mode conflict"
                )
            }
            var snapshot = try await inflight.value.dict
            snapshot["already_running"] = true
            return snapshot
        }

        guard !vmTransitionInProgress else {
            throw EngineHostRPCError.engineStateError("Engine VM lifecycle transition is already in progress")
        }

        let paramsBox = SendableJSONDictBox(dict: params)
        let startTask = Task<SendableJSONDictBox, any Error> { @MainActor in
            self.vmTransitionInProgress = true
            defer { self.vmTransitionInProgress = false }
            let dict = try await self.performEngineColdBoot(params: paramsBox.dict)
            return SendableJSONDictBox(dict: dict)
        }
        self.activeEngineStartTask = startTask
        defer { self.activeEngineStartTask = nil }
        return try await startTask.value.dict
    }

    private static func sanitizeCmdlineTokenValue(_ raw: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-")
        let filteredScalars = raw.unicodeScalars.filter { allowed.contains($0) }
        return String(String.UnicodeScalarView(filteredScalars))
    }

    private static let minPersistentDataDiskEngineVersion = "0.2.2"

    private static func isPersistentDataDiskEngineVersionSupported(_ rawVersion: String?) -> Bool {
        guard let rawVersion else {
            return false
        }
        var cleaned = rawVersion.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.hasPrefix("v") || cleaned.hasPrefix("V") {
            cleaned.removeFirst()
        }
        guard !cleaned.isEmpty else {
            return false
        }
        let core = cleaned
            .split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
            .first
            .map(String.init) ?? cleaned
        let parts = core.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count >= 3,
              let major = Int(parts[0]),
              let minor = Int(parts[1])
        else {
            return false
        }
        let patchDigits = parts[2].prefix(while: \.isNumber)
        guard !patchDigits.isEmpty, let patch = Int(patchDigits) else {
            return false
        }
        if major != 0 {
            return major > 0
        }
        if minor != 2 {
            return minor > 2
        }
        return patch >= 2
    }

    private static func readManifestImageVersion(in engineDir: URL) -> String? {
        let manifestURL = engineDir.appendingPathComponent("manifest.json")
        guard let data = try? Data(contentsOf: manifestURL),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let ver = (obj["imageVersion"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !ver.isEmpty
        else {
            return nil
        }
        return ver
    }

    /// P0-01 Invariant:
    /// Whenever a persistent user data disk (`data_disk_path`) is configured on the host,
    /// Guest MUST explicitly report boolean `data_disk_attached` and boolean `data_disk_mounted`.
    /// - Missing (`nil`) on EITHER field, OR `data_disk_attached != true`, throws `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED`.
    /// - ONLY `data_disk_attached == true && data_disk_mounted == false` throws `DATA_DISK_NOT_MOUNTED`.
    private func requireHealthyPersistentDataDiskIfConfigured(
        on vm: VZVirtualMachine
    ) async throws -> GuestStatusResponse? {
        guard let dataDiskURL = self.activeDataDiskURL ?? self.options.dataDiskURL else {
            return nil
        }
        let gs = try await vsockClient.ping(on: vm).value
        guard let attached = gs.data_disk_attached, let mounted = gs.data_disk_mounted else {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Host configured persistent data disk (\(dataDiskURL.path)), but guest engine omitted data_disk_attached or data_disk_mounted (attached=\(String(describing: gs.data_disk_attached)), mounted=\(String(describing: gs.data_disk_mounted))). Upgrade headless engine image to v\(Self.minPersistentDataDiskEngineVersion)+."
            )
        }
        if !attached {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Host configured persistent data disk (\(dataDiskURL.path)), but guest engine did not report data_disk_attached=true (attached=\(attached), mounted=\(mounted)). Upgrade headless engine image to v\(Self.minPersistentDataDiskEngineVersion)+."
            )
        }
        if !mounted {
            throw EngineHostRPCError.engineStateError(
                "DATA_DISK_NOT_MOUNTED: Persistent user data disk /dev/vdb (\(dataDiskURL.path)) is attached but not mounted at /data (\(gs.data_disk_error ?? "unknown error")); refusing to fall back to ephemeral rootfs"
            )
        }
        return gs
    }

    private func performEngineColdBoot(params: [String: Any]) async throws -> [String: Any] {

        let dir: URL
        if let customDir = params["engine_dir"] as? String, !customDir.isEmpty {
            dir = URL(fileURLWithPath: customDir, isDirectory: true).standardizedFileURL
        } else {
            dir = options.engineDir.standardizedFileURL
        }

        let requestedCPUs = Self.extractInt(from: params["cpu_count"]) ?? options.cpuCount
        let requestedMemMB = Self.extractUInt64(from: params["memory_mb"]) ?? options.memoryMB
        let useEphemeralRootfs = (params["ephemeral_rootfs"] as? Bool) ?? options.ephemeralRootfs
        let (resolvedDataDiskURL, isDisklessPreflight) = resolveDataDiskURLForBoot(from: params)
        let bootInstanceID = UUID().uuidString.lowercased()

        // P0-02 Canonical Artifact Path Gate: Reject non-canonical manifest artifact filenames
        // BEFORE BOTH diskless preflight and persistent data-disk boots so verification path === boot path!
        try Self.validateManifestCanonicalArtifacts(
            in: dir,
            requireManifest: resolvedDataDiskURL != nil
        )
        let manifestImageVersion = Self.readManifestImageVersion(in: dir)

        // P0-02 Pre-Boot & Trusted Identity Gate: Refuse to build or start VM with a real persistent user data disk (/dev/vdb)
        // unless manifest.json carries imageVersion >= 0.2.2 AND on-disk canonical artifacts passed diskless identity preflight!
        if let dataDiskURL = resolvedDataDiskURL {
            guard let verifiedManifestVer = manifestImageVersion,
                  Self.isPersistentDataDiskEngineVersionSupported(verifiedManifestVer) else {
                let verDesc = manifestImageVersion ?? "missing"
                throw EngineHostRPCError.engineStateError(
                    "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: Refusing to boot VM and attach persistent user data disk (\(dataDiskURL.path)) because manifest.json imageVersion (\(verDesc)) in \(dir.path) is missing or below minimum safe version \(Self.minPersistentDataDiskEngineVersion)."
                )
            }
            try verifyTrustedEngineIdentityBeforeDataDiskAttach(
                engineDir: dir,
                dataDiskURL: dataDiskURL,
                expectedManifestVersion: verifiedManifestVer,
                explicitIdentityKey: params["trusted_identity_key"] as? String
            )
        }
        self.activeEngineDir = dir

        var cfg = EngineVMConfiguration.defaultEngine(
            baseDirectory: dir,
            engineDirectory: dir,
            dataDiskURL: resolvedDataDiskURL,
            cpuCount: requestedCPUs,
            memorySizeMB: requestedMemMB,
            enableGraphics: false
        )
        var extraCmdlineParts = ["gulu.boot_id=\(bootInstanceID)"]
        if let manifestImageVersion {
            let cleanVer = Self.sanitizeCmdlineTokenValue(manifestImageVersion)
            if !cleanVer.isEmpty {
                extraCmdlineParts.append("gulu.manifest_ver=\(cleanVer)")
            }
        }
        cfg.kernelCommandLine = "\(cfg.kernelCommandLine) \(extraCmdlineParts.joined(separator: " "))"

        cleanupEphemeralRootfs()
        if useEphemeralRootfs {
            let sourceRootfs = cfg.rootfsURL
            guard FileManager.default.fileExists(atPath: sourceRootfs.path) else {
                throw EngineVMError.missingArtifact(sourceRootfs.path)
            }
            let tmpPath = (NSTemporaryDirectory() as NSString)
                .appendingPathComponent("gulugulu-engine-rootfs-\(getpid())-\(UUID().uuidString.prefix(8)).ext4")
            let tmpURL = URL(fileURLWithPath: tmpPath)
            if Darwin.clonefile(sourceRootfs.path, tmpURL.path, 0) != 0 {
                try FileManager.default.copyItem(at: sourceRootfs, to: tmpURL)
            }
            cfg.rootfsURL = tmpURL
            self.ephemeralRootfsTempURL = tmpURL
        }
        self.activeRootfsURL = cfg.rootfsURL

        let manager = EngineVMManager(config: cfg)
        var initialShares: [String: (url: URL, readOnly: Bool)] = [:]
        for (_, mounts) in workspaceMountsByCage {
            for (_, entry) in mounts {
                initialShares[entry.share_key] = (
                    url: URL(fileURLWithPath: entry.host_path, isDirectory: true),
                    readOnly: entry.read_only
                )
            }
        }
        try manager.setInitialSharedDirectories(initialShares)

        let vm = try manager.buildVirtualMachine()
        guard manager.configuredNetworkDeviceCount == 0 else {
            throw EngineHostRPCError.internalError(
                "Zero-NAT invariant violated: configuredNetworkDeviceCount=\(manager.configuredNetworkDeviceCount)"
            )
        }

        self.vmManager = manager
        self.currentBootIsDisklessPreflight = isDisklessPreflight
        self.totalVmBootsCount += 1
        if resolvedDataDiskURL != nil {
            self.dataDiskAttachedVmBootsCount += 1
        } else {
            self.disklessVmBootsCount += 1
        }
        self.initializedNetnsCages.removeAll()
        self.guestNetStatuses.removeAll()
        self.activeContainerCages.removeAll()
        self.guestContainerStatuses.removeAll()
        markAllWorkspacesGuestUnmounted()

        do {
            let bootInstant = try await manager.start()
            try proxyMux.attachVirtualMachine(vm)
            try attachGuestEventVsockListener(to: vm)

            let ready = try await vsockClient.waitUntilReady(
                on: vm,
                bootStart: bootInstant,
                timeoutSeconds: 10.0
            )
            self.lastColdBootSeconds = ready.coldBootSeconds
            self.lastPingRttMs = ready.handshakeRttMs
            self.activeBootInstanceID = bootInstanceID
            self.activeManifestImageVersion = manifestImageVersion

            self.cachedVmReusableBytes = 0
            if let initialBalloonMB = Self.extractUInt64(from: params["balloon_target_mb"]) {
                self.desiredBalloonTargetMB = initialBalloonMB
                try manager.setBalloonTargetMemory(megabytes: initialBalloonMB)
            } else {
                self.desiredBalloonTargetMB = manager.currentBalloonTargetMemoryMB() ?? manager.targetBalloonMemoryMB
            }

            var snapshot = try await buildStatusSnapshot(
                includeGuestPing: false,
                preFetchedGuestStatus: ready.status
            )
            snapshot["already_running"] = false
            return snapshot
        } catch {
            detachGuestEventVsockListener()
            proxyMux.detachVirtualMachine()
            do {
                try await manager.stop()
                self.vmManager = nil
                self.currentBootIsDisklessPreflight = false
                self.activeRootfsURL = nil
                self.activeBootInstanceID = nil
                self.activeManifestImageVersion = nil
                cleanupEphemeralRootfs()
            } catch {
                // Keep self.vmManager bound so real unstopped VM state remains observable and stoppable
            }
            throw error
        }
    }

    private func handleEngineStop(params: [String: Any] = [:]) async throws -> [String: Any] {
        guard !vmTransitionInProgress else {
            throw EngineHostRPCError.engineStateError("Engine VM lifecycle transition is already in progress")
        }
        vmTransitionInProgress = true
        defer { vmTransitionInProgress = false }

        let forceWithoutSyncError = (params["force_without_sync_error"] as? Bool) ?? false
        let abortOnSyncFailure = (params["abort_on_sync_failure"] as? Bool) ?? false

        var syncFailureToThrow: Error? = nil
        if let manager = vmManager,
           let vm = manager.virtualMachine,
           manager.stateDescription == "running",
           manager.configuredDataDiskURL != nil,
           !forceWithoutSyncError {
            do {
                _ = try await vsockClient.syncGuestDataDisk(prepareForShutdown: true, on: vm)
            } catch {
                if abortOnSyncFailure {
                    // P1-04: Preserve running VM & abort upgrade disk swap immediately when sync_data_disk fails!
                    throw EngineHostRPCError.engineStateError(error.localizedDescription)
                }
                syncFailureToThrow = error
            }
        }

        ptyBridgeServer?.severAllActiveSessions()
        vsockClient.closePersistentConnections()
        detachGuestEventVsockListener()
        proxyMux.detachVirtualMachine()

        if let manager = vmManager {
            if let vm = manager.virtualMachine,
               manager.stateDescription == "running",
               manager.simulatedStopErrorReasonForTesting == nil {
                struct ShutdownAck: Decodable, Sendable { let ok: Bool }
                _ = try? await vsockClient.request(["cmd": "shutdown"], on: vm, as: ShutdownAck.self)
                await waitForGuestCleanPoweroff(vm)
            }
            // P1-02: NEVER swallow stop errors — if stopping fails or times out, throw immediately
            // while preserving `vmManager` and real VM state so callers abort directory swaps!
            try await manager.stop()
        }
        vmManager = nil
        currentBootIsDisklessPreflight = false
        activeRootfsURL = nil
        activeBootInstanceID = nil
        activeManifestImageVersion = nil
        desiredBalloonTargetMB = nil
        cachedVmReusableBytes = 0
        cleanupEphemeralRootfs()
        initializedNetnsCages.removeAll()
        guestNetStatuses.removeAll()
        activeContainerCages.removeAll()
        guestContainerStatuses.removeAll()
        markAllWorkspacesGuestUnmounted()

        if let syncFailureToThrow {
            throw EngineHostRPCError.engineStateError(syncFailureToThrow.localizedDescription)
        }

        return [
            "vm_state": "stopped",
            "vm_running": false,
            "bound_cages_preserved": proxyMux.allEndpoints().map(\.cageID)
        ]
    }

    private func handleSetBalloon(params: [String: Any]) async throws -> [String: Any] {
        guard let manager = vmManager, let vm = manager.virtualMachine, manager.stateDescription == "running" else {
            throw EngineHostRPCError.engineStateError("Headless engine VM is not running")
        }
        guard let targetMB = Self.extractUInt64(from: params["target_memory_mb"])
            ?? Self.extractUInt64(from: params["megabytes"])
            ?? Self.extractUInt64(from: params["mb"])
        else {
            throw EngineHostRPCError.invalidParams("Missing numeric 'target_memory_mb' parameter")
        }

        let previousAppliedMB = manager.currentBalloonTargetMemoryMB() ?? manager.targetBalloonMemoryMB
        self.desiredBalloonTargetMB = targetMB
        try manager.setBalloonTargetMemory(megabytes: targetMB)
        let appliedMB = manager.currentBalloonTargetMemoryMB() ?? manager.targetBalloonMemoryMB
        self.desiredBalloonTargetMB = appliedMB
        if appliedMB > previousAppliedMB {
            self.cachedVmReusableBytes = 0
        }
        let guestStatus = try? await vsockClient.ping(on: vm).value
        let memSample = try? MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: activeRootfsURL)
        if appliedMB < previousAppliedMB, let vzPid = memSample?.vmServicePID {
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(1200))
                guard let self, self.vmManager?.stateDescription == "running" else { return }
                if let tag1 = await Self.sampleVmmapGuestTag1(vzPid: vzPid) {
                    self.cachedVmReusableBytes = tag1.reusableBytes
                }
            }
        }

        var result: [String: Any] = [
            "balloon_target_mb": appliedMB,
            "configured_memory_mb": manager.configuredMemorySizeMB
        ]
        if let memSample {
            result["phys_footprint"] = Self.formatFootprintDict(memSample, reusableBytes: self.cachedVmReusableBytes)
        }
        if let guestStatus {
            result["guest_meminfo_kb"] = try Self.encodeToJSONObject(guestStatus.meminfo_kb)
        }
        return result
    }

    private func handleReclaimMemory(params: [String: Any]) async throws -> [String: Any] {
        if let inflight = activeReclaimMemoryTask {
            _ = try? await inflight.value
        }
        guard let manager = vmManager, let vm = manager.virtualMachine, manager.stateDescription == "running" else {
            return [
                "ok": true,
                "vm_running": false,
                "reclaimed": false,
                "reclaimed_cached_kb": 0,
                "balloon_pulsed": false
            ]
        }

        let paramsBox = SendableJSONDictBox(dict: params)
        let task = Task<SendableJSONDictBox, any Error> { @MainActor in
            defer { self.activeReclaimMemoryTask = nil }
            let dict = try await self.performReclaimMemoryWithBalloonPulse(
                manager: manager,
                vm: vm,
                params: paramsBox.dict
            )
            return SendableJSONDictBox(dict: dict)
        }
        self.activeReclaimMemoryTask = task
        return try await task.value.dict
    }

    private func performReclaimMemoryWithBalloonPulse(
        manager: EngineVMManager,
        vm: VZVirtualMachine,
        params: [String: Any]
    ) async throws -> [String: Any] {
        let beforeSample = try? MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: activeRootfsURL)
        let beforeTag1 = await Self.sampleVmmapGuestTag1(vzPid: beforeSample?.vmServicePID)
        let beforeReusableBytes = beforeTag1?.reusableBytes ?? 0
        let beforeRawVmBytes = beforeSample?.vmServicePhysFootprintBytes ?? beforeSample?.totalPhysFootprintBytes ?? 0
        let beforeEffectiveVmBytes = beforeRawVmBytes > beforeReusableBytes
            ? (beforeRawVmBytes - beforeReusableBytes)
            : beforeRawVmBytes

        // 1. Flush dirty buffers (`sync`) & drop Linux page cache (`echo 3 > /proc/sys/vm/drop_caches`) inside Guest
        let res = try await vsockClient.reclaimGuestMemory(on: vm)

        // 2. Controlled Virtio-Balloon pulse reclamation (`MADV_FREE_REUSABLE` idle pages back to macOS Hypervisor)
        let reclaimBalloon = (params["reclaim_balloon"] as? Bool) ?? true
        let pulseHoldMs = max(500, min(3000, Self.extractInt(from: params["pulse_hold_ms"]) ?? 1350))
        let currentAppliedMB = manager.currentBalloonTargetMemoryMB() ?? manager.targetBalloonMemoryMB
        let previousTargetMB = max(currentAppliedMB, self.desiredBalloonTargetMB ?? currentAppliedMB)
        let configuredMB = manager.configuredMemorySizeMB

        let memTotalKB = max(0, res.meminfo_kb.MemTotal)
        let memAvailableKB = max(0, res.meminfo_kb.MemAvailable)
        let balloonIndependentKB: Int
        if let anon = res.meminfo_kb.AnonPages,
           let cached = res.meminfo_kb.Cached,
           let slab = res.meminfo_kb.Slab {
            let buffers = res.meminfo_kb.Buffers ?? 0
            // Balloon pages do not appear in AnonPages/Cached/Slab/Buffers; +48 MB covers kernel stacks & page tables
            balloonIndependentKB = max(0, anon + cached + slab + buffers + 49152)
        } else {
            let rawUsedKB = max(0, memTotalKB - memAvailableKB)
            let currentBalloonInflatedKB = configuredMB > currentAppliedMB
                ? Int(configuredMB - currentAppliedMB) * 1024
                : 0
            balloonIndependentKB = max(0, rawUsedKB - currentBalloonInflatedKB)
        }
        let usedMB = UInt64(balloonIndependentKB / 1024)
        let pulseTargetMB = min(previousTargetMB, max(UInt64(384), usedMB + 192))

        var balloonPulsed = false
        var restoredTargetMB = previousTargetMB
        if reclaimBalloon && pulseTargetMB + 64 < previousTargetMB {
            do {
                try manager.setBalloonTargetMemory(megabytes: pulseTargetMB)
                balloonPulsed = true
                let targetBalloonInflatedMB = configuredMB > pulseTargetMB ? Double(configuredMB - pulseTargetMB) : 0.0
                let expectedGuestUsedMB = Double(usedMB) + targetBalloonInflatedMB * 0.94
                let initialSleepMs = min(900, pulseHoldMs)
                try? await Task.sleep(for: .milliseconds(initialSleepMs))
                var elapsedMs = initialSleepMs
                let maxWaitMs = max(pulseHoldMs, 2000)
                while elapsedMs < maxWaitMs {
                    if let cur = try? await vsockClient.ping(on: vm).value,
                       cur.meminfo_kb.memUsedMB >= expectedGuestUsedMB {
                        break
                    }
                    try? await Task.sleep(for: .milliseconds(150))
                    elapsedMs += 150
                }
            } catch {
                balloonPulsed = false
            }

            // Restore to an elastic post-reclaim ceiling (`max(768, pulseTargetMB + 320)`, capped at `desiredTarget`)
            // so Linux retains ~550+ MB free MemAvailable without forcing Apple VZ `deflate_vq` (`MADV_FREE_REUSE`)
            // to immediately re-dirty just-reclaimed page-cache pages (pass `restore_full_target: true` to force full ceiling).
            let desiredCeiling = self.desiredBalloonTargetMB ?? previousTargetMB
            let restoreFullTarget = (params["restore_full_target"] as? Bool) ?? false
            let targetToRestore: UInt64
            if restoreFullTarget {
                targetToRestore = desiredCeiling
            } else if desiredCeiling > pulseTargetMB + 256 {
                targetToRestore = min(desiredCeiling, max(UInt64(768), pulseTargetMB + 320))
            } else {
                targetToRestore = desiredCeiling
            }
            restoredTargetMB = targetToRestore
            if self.vmManager === manager && manager.stateDescription == "running" {
                try? manager.setBalloonTargetMemory(megabytes: targetToRestore)
                try? await Task.sleep(for: .milliseconds(450))
            }
        }

        let afterSample = try? MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: activeRootfsURL)
        let afterTag1 = await Self.sampleVmmapGuestTag1(vzPid: afterSample?.vmServicePID)
        let afterReusableBytes = afterTag1?.reusableBytes ?? 0
        self.cachedVmReusableBytes = afterReusableBytes
        let afterRawVmBytes = afterSample?.vmServicePhysFootprintBytes ?? afterSample?.totalPhysFootprintBytes ?? 0
        let afterEffectiveVmBytes = afterRawVmBytes > afterReusableBytes
            ? (afterRawVmBytes - afterReusableBytes)
            : afterRawVmBytes

        let beforeVmMB = ((Double(beforeEffectiveVmBytes) / (1024.0 * 1024.0)) * 100.0).rounded() / 100.0
        let afterVmMB = ((Double(afterEffectiveVmBytes) / (1024.0 * 1024.0)) * 100.0).rounded() / 100.0

        var result: [String: Any] = [
            "ok": res.ok,
            "vm_running": true,
            "reclaimed": res.ok,
            "reclaimed_cached_kb": res.reclaimed_cached_kb ?? 0,
            "balloon_pulsed": balloonPulsed,
            "balloon_previous_target_mb": previousTargetMB,
            "balloon_pulse_target_mb": pulseTargetMB,
            "balloon_restored_target_mb": restoredTargetMB,
            "before_phys_footprint_mb": beforeVmMB,
            "after_phys_footprint_mb": afterVmMB,
            "guest_meminfo_kb": try Self.encodeToJSONObject(res.meminfo_kb)
        ]
        if let before = res.before_meminfo_kb {
            result["before_meminfo_kb"] = try Self.encodeToJSONObject(before)
        }
        if let beforeSample {
            result["before_phys_footprint"] = Self.formatFootprintDict(beforeSample, reusableBytes: beforeReusableBytes)
        }
        if let afterSample {
            result["phys_footprint"] = Self.formatFootprintDict(afterSample, reusableBytes: afterReusableBytes)
        }
        return result
    }

    // MARK: - Cage Gateway & NetNS Handlers

    private func ensureExtraMockServer(regionCode: String) throws -> LocalMockSocksServer {
        let upper = regionCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if upper == "IN" {
            guard let srvA = mockServerA else {
                throw EngineHostRPCError.invalidParams("mock://in is only available when --mock-proxies is enabled")
            }
            return srvA
        }
        if upper == "US" {
            guard let srvB = mockServerB else {
                throw EngineHostRPCError.invalidParams("mock://us is only available when --mock-proxies is enabled")
            }
            return srvB
        }
        guard options.mockProxies else {
            throw EngineHostRPCError.invalidParams(
                "mock://\(upper.lowercased()) is only available when --mock-proxies is enabled"
            )
        }
        if let existing = extraMockServers[upper] {
            return existing
        }
        guard let identity = MockProxyIdentity.forRegionCode(upper) else {
            throw EngineHostRPCError.invalidParams("Unsupported built-in mock proxy region '\(regionCode)'")
        }
        let server = LocalMockSocksServer(identity: identity)
        let port = try server.start()
        extraMockServers[upper] = server
        fputs(
            "[gulugulu-engine-host] Started on-demand mock proxy \(upper)=\(server.socks5URLString) (127.0.0.1:\(port))\n",
            stderr
        )
        return server
    }

    private func resolveUpstreamProxyURL(cageID: String, params: [String: Any]) throws -> (rawURL: String, isMock: Bool) {
        if let explicitURL = params["upstream_proxy"] as? String,
           !explicitURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let trimmed = explicitURL.trimmingCharacters(in: .whitespacesAndNewlines)
            let lower = trimmed.lowercased()
            if lower.hasPrefix("mock://") {
                let regionPart = String(lower.dropFirst("mock://".count))
                    .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                let srv = try ensureExtraMockServer(regionCode: regionPart)
                return (srv.socks5URLString, true)
            }
            if let srvA = mockServerA, trimmed.caseInsensitiveCompare(srvA.socks5URLString) == .orderedSame {
                return (srvA.socks5URLString, true)
            }
            if let srvB = mockServerB, trimmed.caseInsensitiveCompare(srvB.socks5URLString) == .orderedSame {
                return (srvB.socks5URLString, true)
            }
            for (_, srv) in extraMockServers where trimmed.caseInsensitiveCompare(srv.socks5URLString) == .orderedSame {
                return (srv.socks5URLString, true)
            }
            for (_, srv) in dynamicMockServers where trimmed.caseInsensitiveCompare(srv.socks5URLString) == .orderedSame {
                return (srv.socks5URLString, true)
            }
            if knownDynamicMockURLs.contains(lower) {
                return (trimmed, true)
            }
            // Any other explicit external socks5:// or http:// proxy is NEVER treated as mock,
            // even when gulugulu-engine-host was started with --mock-proxies!
            return (trimmed, false)
        } else if options.mockProxies {
            let mockRegion = (params["mock_region"] as? String)?.uppercased()
            if let mockRegion, !mockRegion.isEmpty {
                let srv = try ensureExtraMockServer(regionCode: mockRegion)
                return (srv.socks5URLString, true)
            }
            if cageID == "cage-b" {
                guard let srvB = mockServerB else {
                    throw EngineHostRPCError.internalError("Mock proxy B is not initialized")
                }
                return (srvB.socks5URLString, true)
            } else {
                guard let srvA = mockServerA else {
                    throw EngineHostRPCError.internalError("Mock proxy A is not initialized")
                }
                return (srvA.socks5URLString, true)
            }
        } else {
            throw EngineHostRPCError.invalidParams(
                "Missing 'upstream_proxy' URL (socks5://[user:pass@]host:port or http://[user:pass@]host:port)"
            )
        }
    }

    private func extractOptionalRelayProxyURL(params: [String: Any]) -> String? {
        guard let raw = params["relay_proxy"] as? String else {
            return nil
        }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private func resolveExplicitProbeURL(params: [String: Any]) -> String? {
        if let direct = (params["probe_url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !direct.isEmpty {
            return direct
        }
        if options.mockProxies,
           let offlineEnv = ProcessInfo.processInfo.environment["GULUGULU_OFFLINE_PROBE_URL"]?
               .trimmingCharacters(in: .whitespacesAndNewlines),
           !offlineEnv.isEmpty {
            return offlineEnv
        }
        return nil
    }

    private func handlePreflightProbe(params: [String: Any]) async throws -> Any {
        let cageID = (params["cage_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedCageID = (cageID?.isEmpty == false) ? cageID! : "draft-probe"

        guard let expectedCountry = params["expected_country"] as? String,
              !expectedCountry.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty ISO-2 string 'expected_country'")
        }
        let cleanExpected = expectedCountry.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let isAutoDetect = (cleanExpected == "AUTO")

        let explicitProbeURL = resolveExplicitProbeURL(params: params)
        let timeoutMs = Self.extractInt(from: params["timeout_ms"]) ?? 7000
        let enforceKillSwitch = (params["enforce_kill_switch"] as? Bool) ?? true
        let rawRelayURL = extractOptionalRelayProxyURL(params: params)

        let resolvedProxy: (rawURL: String, isMock: Bool)
        do {
            resolvedProxy = try resolveUpstreamProxyURL(cageID: resolvedCageID, params: params)
        } catch {
            let failed = PreflightProbeResult(
                cageID: resolvedCageID,
                ok: false,
                blocked: true,
                code: .invalidProxyConfig,
                expectedCountry: cleanExpected,
                actualCountry: nil,
                exitIP: nil,
                city: nil,
                timezone: nil,
                asn: nil,
                org: nil,
                dnsPop: nil,
                latencyMs: nil,
                probeSource: nil,
                redactedProxy: PreflightRegionGuard.formatRedactedChain(
                    rawRelayURL: rawRelayURL,
                    rawExitURL: (params["upstream_proxy"] as? String) ?? ""
                ),
                reason: error.localizedDescription,
                checkedAt: ISO8601DateFormatter().string(from: Date())
            )
            if !isAutoDetect, enforceKillSwitch, proxyMux.endpointInfo(forCage: resolvedCageID) != nil {
                _ = try? proxyMux.setKillSwitch(
                    engaged: true,
                    reason: .proxyDropped,
                    forCage: resolvedCageID
                )
            }
            return try Self.encodeToJSONObject(failed)
        }

        let probeResult = await Task.detached(priority: .userInitiated) {
            PreflightRegionGuard.probe(
                cageID: resolvedCageID,
                expectedCountry: cleanExpected,
                rawProxyURL: resolvedProxy.rawURL,
                rawRelayProxyURL: rawRelayURL,
                allowAutoDetect: true,
                mockMode: resolvedProxy.isMock,
                explicitProbeURL: explicitProbeURL,
                timeoutMs: timeoutMs
            )
        }.value

        if !isAutoDetect, probeResult.blocked, enforceKillSwitch, proxyMux.endpointInfo(forCage: resolvedCageID) != nil {
            let protectiveReason: CageKillSwitchReason =
                (probeResult.code == .countryMismatch) ? .regionDrift : .proxyDropped
            _ = try? proxyMux.setKillSwitch(
                engaged: true,
                reason: protectiveReason,
                forCage: resolvedCageID
            )
        }

        return try Self.encodeToJSONObject(probeResult)
    }

    private func handleBindGateway(params: [String: Any]) throws -> Any {
        guard let rawCageID = params["cage_id"] as? String,
              !rawCageID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID = rawCageID.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawProxyURL = try resolveUpstreamProxyURL(cageID: cageID, params: params).rawURL

        let endpoint = try UpstreamProxyEndpoint.parse(rawProxyURL)
        let relayEndpoint = try extractOptionalRelayProxyURL(params: params).map {
            try UpstreamProxyEndpoint.parse($0)
        }
        let netns = params["netns"] as? String
        let remoteDNSHost = (params["remote_dns_host"] as? String) ?? options.remoteDNSHost
        let remoteDNSPort = Self.extractUInt16(from: params["remote_dns_port"]) ?? 53
        let preferredLocalPort = Self.extractUInt16(from: params["preferred_local_port"]) ?? 0
        let explicitVsockPort = Self.extractUInt32(from: params["vsock_port"])
        let ksEngaged = params["kill_switch_engaged"] as? Bool

        let info = try proxyMux.bindGateway(
            cageID: cageID,
            upstream: endpoint,
            relay: relayEndpoint,
            netns: netns,
            remoteDNSHost: remoteDNSHost,
            remoteDNSPort: remoteDNSPort,
            preferredLocalPort: preferredLocalPort,
            explicitVsockPort: explicitVsockPort,
            killSwitchEngaged: ksEngaged
        )
        return try Self.encodeToJSONObject(info)
    }

    private func handleUnbindGateway(params: [String: Any]) throws -> [String: Any] {
        guard let cageID = params["cage_id"] as? String, !cageID.isEmpty else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        if let cage = proxyMux.binding(forCage: cageID) {
            _ = cage
        }
        try proxyMux.unbindGateway(forCage: cageID)
        initializedNetnsCages.remove(cageID)
        guestNetStatuses.removeValue(forKey: cageID)
        activeContainerCages.remove(cageID)
        guestContainerStatuses.removeValue(forKey: cageID)
        if let existingMounts = workspaceMountsByCage.removeValue(forKey: cageID),
           let manager = vmManager {
            let keys = Set(existingMounts.values.map(\.share_key))
            try? manager.removeSharedDirectories(matching: keys)
        }
        workspaceMountOrderByCage.removeValue(forKey: cageID)
        return [
            "cage_id": cageID,
            "unbound": true
        ]
    }

    private func handleSetKillSwitch(params: [String: Any]) throws -> [String: Any] {
        guard let cageID = params["cage_id"] as? String, !cageID.isEmpty else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        guard let engaged = params["engaged"] as? Bool else {
            throw EngineHostRPCError.invalidParams("Missing boolean 'engaged'")
        }
        let reason: CageKillSwitchReason
        if let rawReason = (params["reason"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased(),
           !rawReason.isEmpty {
            guard let parsed = CageKillSwitchReason(rawValue: rawReason) else {
                throw EngineHostRPCError.invalidParams(
                    "Invalid kill switch 'reason' '\(rawReason)' (expected manual | proxy_dropped | region_drift | sleep_guard)"
                )
            }
            reason = parsed
        } else {
            reason = .manual
        }
        let clearProtective = (params["clear_protective_locks"] as? Bool) ?? false

        let ksResult = try proxyMux.setKillSwitch(
            engaged: engaged,
            reason: reason,
            clearProtectiveLocks: clearProtective,
            forCage: cageID
        )
        var dict = (try Self.encodeToJSONObject(ksResult) as? [String: Any]) ?? [:]
        if let metrics = proxyMux.metrics(forCage: cageID) {
            dict["metrics"] = try Self.encodeToJSONObject(metrics)
        }
        return dict
    }

    // MARK: - Step 4.2: Zero-Restart Hot-Reconnect Gateway & macOS Sleep/Wake Power Shield

    private func handleReconnectGateway(params: [String: Any]) async throws -> [String: Any] {
        let t0 = ContinuousClock.now
        guard let rawCageID = params["cage_id"] as? String,
              !rawCageID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID = rawCageID.trimmingCharacters(in: .whitespacesAndNewlines)

        guard let rawExpectedCountry = params["expected_country"] as? String,
              !rawExpectedCountry.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty ISO-2 string 'expected_country'")
        }
        let cleanExpected = rawExpectedCountry
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .uppercased()

        let explicitProbeURL = resolveExplicitProbeURL(params: params)
        let timeoutMs = Self.extractInt(from: params["timeout_ms"]) ?? 7000
        let keepSleepGuardOnUnreachable = (params["keep_sleep_guard_on_unreachable"] as? Bool) ?? false
        let rawRelayURL = extractOptionalRelayProxyURL(params: params)

        let resolvedProxy: (rawURL: String, isMock: Bool)
        let parsedEndpoint: UpstreamProxyEndpoint
        let parsedRelayEndpoint: UpstreamProxyEndpoint?
        do {
            resolvedProxy = try resolveUpstreamProxyURL(cageID: cageID, params: params)
            parsedEndpoint = try UpstreamProxyEndpoint.parse(resolvedProxy.rawURL)
            parsedRelayEndpoint = try rawRelayURL.map { try UpstreamProxyEndpoint.parse($0) }
        } catch {
            let failedPreflight = PreflightProbeResult(
                cageID: cageID,
                ok: false,
                blocked: true,
                code: .invalidProxyConfig,
                expectedCountry: cleanExpected,
                actualCountry: nil,
                exitIP: nil,
                city: nil,
                timezone: nil,
                asn: nil,
                org: nil,
                dnsPop: nil,
                latencyMs: nil,
                probeSource: nil,
                redactedProxy: PreflightRegionGuard.formatRedactedChain(
                    rawRelayURL: rawRelayURL,
                    rawExitURL: (params["upstream_proxy"] as? String) ?? ""
                ),
                reason: error.localizedDescription,
                checkedAt: ISO8601DateFormatter().string(from: Date())
            )
            let fallbackReason: CageKillSwitchReason = keepSleepGuardOnUnreachable ? .sleepGuard : .proxyDropped
            if proxyMux.endpointInfo(forCage: cageID) != nil {
                _ = try? proxyMux.transitionProtectiveLock(to: fallbackReason, forCage: cageID)
            }
            let dur = t0.duration(to: ContinuousClock.now)
            let elapsedMs = Double(dur.components.seconds) * 1000.0
                + Double(dur.components.attoseconds) / 1_000_000_000_000_000.0
            return [
                "ok": false,
                "reconnected": false,
                "cage_id": cageID,
                "protective_lock_reason": fallbackReason.rawValue,
                "manual_kill_switch_preserved": proxyMux.isManualKillSwitchEngaged(forCage: cageID),
                "preflight": try Self.encodeToJSONObject(failedPreflight),
                "gateway": try proxyMux.endpointInfo(forCage: cageID).map { try Self.encodeToJSONObject($0) } ?? NSNull(),
                "elapsed_ms": elapsedMs
            ]
        }

        let probeResult = await Task.detached(priority: .userInitiated) {
            PreflightRegionGuard.probe(
                cageID: cageID,
                expectedCountry: cleanExpected,
                rawProxyURL: resolvedProxy.rawURL,
                rawRelayProxyURL: rawRelayURL,
                allowAutoDetect: false,
                mockMode: resolvedProxy.isMock,
                explicitProbeURL: explicitProbeURL,
                timeoutMs: timeoutMs
            )
        }.value

        let dur = t0.duration(to: ContinuousClock.now)
        let elapsedMs = Double(dur.components.seconds) * 1000.0
            + Double(dur.components.attoseconds) / 1_000_000_000_000_000.0

        if probeResult.blocked || !probeResult.ok || probeResult.actualCountry != cleanExpected {
            let normalizedPreflight: PreflightProbeResult
            if probeResult.code == .ok && probeResult.actualCountry != cleanExpected {
                normalizedPreflight = PreflightProbeResult(
                    cageID: probeResult.cageID,
                    ok: false,
                    blocked: true,
                    isMock: probeResult.isMock,
                    code: .countryMismatch,
                    expectedCountry: cleanExpected,
                    actualCountry: probeResult.actualCountry,
                    exitIP: probeResult.exitIP,
                    city: probeResult.city,
                    timezone: probeResult.timezone,
                    asn: probeResult.asn,
                    org: probeResult.org,
                    dnsPop: probeResult.dnsPop,
                    latencyMs: probeResult.latencyMs,
                    probeSource: probeResult.probeSource,
                    redactedProxy: probeResult.redactedProxy,
                    reason: probeResult.reason,
                    checkedAt: probeResult.checkedAt
                )
            } else {
                normalizedPreflight = probeResult
            }

            let targetLockReason: CageKillSwitchReason
            if normalizedPreflight.code == .countryMismatch {
                targetLockReason = .regionDrift
            } else if keepSleepGuardOnUnreachable {
                targetLockReason = .sleepGuard
            } else {
                targetLockReason = .proxyDropped
            }

            if proxyMux.endpointInfo(forCage: cageID) != nil {
                _ = try? proxyMux.transitionProtectiveLock(to: targetLockReason, forCage: cageID)
            }

            return [
                "ok": false,
                "reconnected": false,
                "cage_id": cageID,
                "protective_lock_reason": targetLockReason.rawValue,
                "manual_kill_switch_preserved": proxyMux.isManualKillSwitchEngaged(forCage: cageID),
                "preflight": try Self.encodeToJSONObject(normalizedPreflight),
                "gateway": try proxyMux.endpointInfo(forCage: cageID).map { try Self.encodeToJSONObject($0) } ?? NSNull(),
                "elapsed_ms": elapsedMs
            ]
        }

        let remoteDNSHost = (params["remote_dns_host"] as? String) ?? options.remoteDNSHost
        let remoteDNSPort = Self.extractUInt16(from: params["remote_dns_port"]) ?? 53
        let updatedGateway = try proxyMux.hotReconnectGateway(
            forCage: cageID,
            upstream: parsedEndpoint,
            relay: parsedRelayEndpoint,
            remoteDNSHost: remoteDNSHost,
            remoteDNSPort: remoteDNSPort
        )

        return [
            "ok": true,
            "reconnected": true,
            "cage_id": cageID,
            "protective_lock_reason": NSNull(),
            "manual_kill_switch_preserved": updatedGateway.manualKillSwitchEngaged,
            "preflight": try Self.encodeToJSONObject(probeResult),
            "gateway": try Self.encodeToJSONObject(updatedGateway),
            "elapsed_ms": elapsedMs
        ]
    }

    private func handleSyncClock(params: [String: Any]) async throws -> [String: Any] {
        let vm = try requireRunningVM()
        let overrideSec = Self.extractInt64(from: params["unix_seconds"])
        let overrideNsec = Self.extractInt64(from: params["unix_nanos"])
        let t0 = ContinuousClock.now
        let timed = try await vsockClient.syncGuestClock(
            on: vm,
            overrideUnixSeconds: overrideSec,
            overrideUnixNanos: overrideNsec
        )
        let dur = t0.duration(to: ContinuousClock.now)
        let elapsedMs = Double(dur.components.seconds) * 1000.0
            + Double(dur.components.attoseconds) / 1_000_000_000_000_000.0
        var dict = (try Self.encodeToJSONObject(timed.value) as? [String: Any]) ?? [:]
        dict["synced"] = true
        dict["elapsed_ms"] = elapsedMs
        dict["vsock_rtt_ms"] = timed.rttMilliseconds
        self.lastClockSyncResult = dict
        return dict
    }

    private func handleMockProxyControl(params: [String: Any]) throws -> [String: Any] {
        guard options.mockProxies else {
            throw EngineHostRPCError.engineStateError(
                "mock_proxy.control is only available when gulugulu-engine-host runs with --mock-proxies"
            )
        }
        let action = ((params["action"] as? String) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        switch action {
        case "spawn":
            let regionCode = ((params["region"] as? String) ?? "IN")
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .uppercased()
            guard let baseIdentity = MockProxyIdentity.forRegionCode(regionCode) else {
                throw EngineHostRPCError.invalidParams("Unsupported mock proxy region '\(regionCode)'")
            }
            let customIP = (params["ip"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let customCity = (params["city"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let customTimezone = (params["timezone"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let seq = nextDynamicMockSeq
            nextDynamicMockSeq += 1
            let mockID = "dyn-mock-\(regionCode.lowercased())-\(seq)"
            let identity = MockProxyIdentity(
                cageRoute: mockID,
                country: baseIdentity.country,
                ip: (customIP?.isEmpty == false) ? customIP! : baseIdentity.ip,
                dnsPop: baseIdentity.dns_pop,
                resolvedTargetIPv4: baseIdentity.resolvedTargetIPv4,
                city: (customCity?.isEmpty == false) ? customCity! : baseIdentity.city,
                timezone: (customTimezone?.isEmpty == false) ? customTimezone! : baseIdentity.timezone,
                asn: baseIdentity.asn,
                org: baseIdentity.org
            )
            let server = LocalMockSocksServer(identity: identity)
            let requestedPort = Self.extractUInt16(from: params["port"]) ?? 0
            let boundPort = try server.start(port: requestedPort)
            dynamicMockServers[mockID] = server
            knownDynamicMockURLs.insert(server.socks5URLString.lowercased())
            return [
                "ok": true,
                "id": mockID,
                "region": identity.country,
                "city": identity.city,
                "timezone": identity.timezone,
                "host": "127.0.0.1",
                "port": Int(boundPort),
                "proxy_url": server.socks5URLString,
                "exit_ip": identity.ip
            ]

        case "stop":
            guard let mockID = (params["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !mockID.isEmpty
            else {
                throw EngineHostRPCError.invalidParams("Missing non-empty string 'id' for mock_proxy.control stop")
            }
            if let srv = dynamicMockServers.removeValue(forKey: mockID) {
                srv.stop()
                return [
                    "ok": true,
                    "id": mockID,
                    "stopped": true
                ]
            }
            return [
                "ok": true,
                "id": mockID,
                "stopped": false
            ]

        case "metrics":
            guard let mockID = (params["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  let srv = dynamicMockServers[mockID]
            else {
                throw EngineHostRPCError.invalidParams("Unknown dynamic mock proxy id")
            }
            return [
                "ok": true,
                "id": mockID,
                "metrics": try Self.encodeToJSONObject(srv.metrics())
            ]

        default:
            throw EngineHostRPCError.invalidParams(
                "Unsupported mock_proxy.control action '\(action)' (expected spawn | stop | metrics)"
            )
        }
    }

    func handleSystemPowerNotification(event: String, source: String) async {
        _ = try? await handlePowerEvent(params: ["event": event], source: source)
    }

    private func handlePowerEvent(params: [String: Any], source: String) async throws -> [String: Any] {
        let rawEvent = ((params["event"] as? String) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: "-", with: "_")
        guard rawEvent == "suspend" || rawEvent == "resume" || rawEvent == "network_change" else {
            throw EngineHostRPCError.invalidParams(
                "Invalid power 'event' '\(rawEvent)' (expected suspend | resume | network_change)"
            )
        }

        let nowISO = ISO8601DateFormatter().string(from: Date())
        powerEventSeq += 1
        let seq = powerEventSeq
        lastPowerEvent = rawEvent
        lastPowerEventSource = source
        lastPowerEventAt = nowISO

        // Lock-First Zero-Leak Invariant:
        // On suspend, resume, AND network_change, ALL bound cage gateways are held in `sleep_guard`
        // physical cut (0 bytes allowed out!) until Electron explicitly completes per-cage Pre-flight
        // country revalidation via `cage.reconnect_gateway`.
        let lockResults = proxyMux.engageProtectiveLockForAllCages(.sleepGuard)
        let lockedCageIDs = lockResults.map(\.cageID)
        let totalSeveredLocal = lockResults.reduce(0) { $0 + $1.severedLocalSessions }
        let totalSeveredVsock = lockResults.reduce(0) { $0 + $1.severedVsockSessions }

        if rawEvent == "suspend" {
            systemSuspended = true
            let payload: [String: Any] = [
                "ok": true,
                "seq": seq,
                "event": rawEvent,
                "source": source,
                "suspended": true,
                "vm_running": (vmManager?.stateDescription == "running" && vmManager?.virtualMachine != nil),
                "locked_cages": lockedCageIDs,
                "severed_local_sessions": totalSeveredLocal,
                "severed_vsock_sessions": totalSeveredVsock,
                "requires_preflight_revalidation": false,
                "clock_sync": NSNull(),
                "timestamp": nowISO
            ]
            if let broadcaster = rpcNotificationBroadcaster {
                let box = SendableJSONDictBox(dict: payload)
                broadcaster("engine.power_state", box.dict)
            }
            return payload
        }

        // `resume` or `network_change`:
        if rawEvent == "resume" {
            systemSuspended = false
        }
        vsockClient.closePersistentConnections()

        let vmIsRunning = (vmManager?.stateDescription == "running" && vmManager?.virtualMachine != nil)
        var clockSyncValue: Any = NSNull()
        if vmIsRunning, let vm = vmManager?.virtualMachine {
            let syncStart = ContinuousClock.now
            do {
                let timedSync = try await vsockClient.syncGuestClock(on: vm)
                let syncDur = syncStart.duration(to: ContinuousClock.now)
                let syncElapsedMs = Double(syncDur.components.seconds) * 1000.0
                    + Double(syncDur.components.attoseconds) / 1_000_000_000_000_000.0
                let syncDict: [String: Any] = [
                    "ok": true,
                    "synced": true,
                    "elapsed_ms": syncElapsedMs,
                    "vsock_rtt_ms": timedSync.rttMilliseconds,
                    "drift_ms": timedSync.value.drift_ms,
                    "abs_drift_ms": timedSync.value.abs_drift_ms ?? abs(timedSync.value.drift_ms),
                    "unix_seconds": timedSync.value.unix_seconds,
                    "unix_nanos": timedSync.value.unix_nanos,
                    "utc_iso": timedSync.value.utc_iso ?? NSNull(),
                    "error": NSNull()
                ]
                self.lastClockSyncResult = syncDict
                clockSyncValue = syncDict
            } catch {
                let syncDur = syncStart.duration(to: ContinuousClock.now)
                let syncElapsedMs = Double(syncDur.components.seconds) * 1000.0
                    + Double(syncDur.components.attoseconds) / 1_000_000_000_000_000.0
                let errDict: [String: Any] = [
                    "ok": false,
                    "synced": false,
                    "elapsed_ms": syncElapsedMs,
                    "drift_ms": 0.0,
                    "abs_drift_ms": 0.0,
                    "unix_seconds": 0,
                    "unix_nanos": 0,
                    "utc_iso": NSNull(),
                    "error": error.localizedDescription
                ]
                self.lastClockSyncResult = errDict
                clockSyncValue = errDict
            }
        }

        let payload: [String: Any] = [
            "ok": true,
            "seq": seq,
            "event": rawEvent,
            "source": source,
            "suspended": systemSuspended,
            "vm_running": vmIsRunning,
            "locked_cages": lockedCageIDs,
            "severed_local_sessions": totalSeveredLocal,
            "severed_vsock_sessions": totalSeveredVsock,
            "requires_preflight_revalidation": true,
            "clock_sync": clockSyncValue,
            "timestamp": nowISO
        ]
        if let broadcaster = rpcNotificationBroadcaster {
            let box = SendableJSONDictBox(dict: payload)
            broadcaster("engine.power_state", box.dict)
        }
        return payload
    }

    private func handleSetupNetns(params: [String: Any]) async throws -> Any {
        let vm = try requireRunningVM()
        _ = try await requireHealthyPersistentDataDiskIfConfigured(on: vm)

        let requestedIDs: [String]
        if let singleID = params["cage_id"] as? String, !singleID.isEmpty {
            requestedIDs = [singleID]
        } else if let listIDs = params["cage_ids"] as? [String], !listIDs.isEmpty {
            requestedIDs = listIDs
        } else {
            requestedIDs = proxyMux.allEndpoints().map(\.cageID)
        }

        guard !requestedIDs.isEmpty else {
            throw EngineHostRPCError.invalidParams(
                "No cages bound in CageProxyMultiplexer; call 'cage.bind_gateway' before 'cage.setup_netns'"
            )
        }

        var specs: [GuestCageSetupSpec] = []
        for cid in requestedIDs {
            guard let binding = proxyMux.binding(forCage: cid) else {
                throw CageProxyError.unknownCage(cid)
            }
            specs.append(GuestCageSetupSpec(from: binding))
        }

        let setupResp = try await vsockClient.setupCages(specs: specs, on: vm)
        if let cages = setupResp.cages {
            for item in cages {
                initializedNetnsCages.insert(item.cage_id)
                guestNetStatuses[item.cage_id] = item
            }
        }
        return try Self.encodeToJSONObject(setupResp)
    }

    private func handleTeardownNetns() async throws -> [String: Any] {
        let vm = try requireRunningVM()
        try await vsockClient.teardownCages(on: vm)
        initializedNetnsCages.removeAll()
        guestNetStatuses.removeAll()
        activeContainerCages.removeAll()
        guestContainerStatuses.removeAll()
        return ["torn_down": true]
    }

    // MARK: - Step 2.2: Dynamic 5-Namespace Container & cgroup.freeze Handlers

    private func handleStartContainer(params: [String: Any]) async throws -> [String: Any] {
        let vm = try requireRunningVM()
        _ = try await requireHealthyPersistentDataDiskIfConfigured(on: vm)
        guard let rawCageID = params["cage_id"] as? String,
              !rawCageID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID = rawCageID.trimmingCharacters(in: .whitespacesAndNewlines)

        let hasExplicitProxy = (params["upstream_proxy"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .isEmpty == false
            || (params["relay_proxy"] as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .isEmpty == false
            || (params["mock_region"] as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .isEmpty == false

        if hasExplicitProxy || proxyMux.binding(forCage: cageID) == nil {
            let rawProxyURL = try resolveUpstreamProxyURL(cageID: cageID, params: params).rawURL
            let endpoint = try UpstreamProxyEndpoint.parse(rawProxyURL)
            let relayEndpoint = try extractOptionalRelayProxyURL(params: params).map {
                try UpstreamProxyEndpoint.parse($0)
            }
            let netns = params["netns"] as? String
            let remoteDNSHost = (params["remote_dns_host"] as? String) ?? options.remoteDNSHost
            let remoteDNSPort = Self.extractUInt16(from: params["remote_dns_port"]) ?? 53
            let preferredLocalPort = Self.extractUInt16(from: params["preferred_local_port"]) ?? 0
            let explicitVsockPort = Self.extractUInt32(from: params["vsock_port"])
            let ksEngaged = params["kill_switch_engaged"] as? Bool

            _ = try proxyMux.bindGateway(
                cageID: cageID,
                upstream: endpoint,
                relay: relayEndpoint,
                netns: netns,
                remoteDNSHost: remoteDNSHost,
                remoteDNSPort: remoteDNSPort,
                preferredLocalPort: preferredLocalPort,
                explicitVsockPort: explicitVsockPort,
                killSwitchEngaged: ksEngaged
            )
        }

        guard let binding = proxyMux.binding(forCage: cageID) else {
            throw CageProxyError.unknownCage(cageID)
        }

        let rawTZ = (params["timezone"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let timezone = rawTZ.isEmpty ? "Etc/UTC" : rawTZ

        let rawLocale = ((params["locale"] as? String) ?? (params["lang"] as? String))?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let locale = rawLocale.isEmpty ? "en_US.UTF-8" : rawLocale

        let rawHostname = (params["hostname"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hostname: String? = rawHostname.isEmpty ? nil : rawHostname

        var registeredEntries: [CageWorkspaceMountEntry] = []
        if var existingMap = workspaceMountsByCage[cageID] {
            let orderedNames = orderedMountNames(forCage: cageID, in: existingMap)
            for mName in orderedNames {
                guard let oldEntry = existingMap[mName] else { continue }
                let freshShareKey = try WorkspacePathGuard.makeShareKey(
                    cageID: cageID,
                    mountName: mName
                )
                if let manager = vmManager, oldEntry.share_key != freshShareKey {
                    try? manager.removeSharedDirectory(shareKey: oldEntry.share_key)
                }
                let rotated = CageWorkspaceMountEntry(
                    cageID: oldEntry.cage_id,
                    mountName: oldEntry.mount_name,
                    shareKey: freshShareKey,
                    hostPath: oldEntry.host_path,
                    guestPath: oldEntry.guest_path,
                    readOnly: oldEntry.read_only,
                    guestMounted: false
                )
                existingMap[mName] = rotated
                registeredEntries.append(rotated)
            }
            workspaceMountsByCage[cageID] = existingMap
        }
        if let manager = vmManager {
            for entry in registeredEntries {
                try manager.upsertSharedDirectory(
                    shareKey: entry.share_key,
                    directoryURL: URL(fileURLWithPath: entry.host_path, isDirectory: true),
                    readOnly: entry.read_only
                )
            }
        }
        let guestWorkspaceSpecs = registeredEntries.map {
            GuestWorkspaceMountSpec(
                mountName: $0.mount_name,
                shareKey: $0.share_key,
                readOnly: $0.read_only
            )
        }

        let spec = GuestCageStartContainerSpec(
            from: binding,
            timezone: timezone,
            locale: locale,
            hostname: hostname,
            workspaces: guestWorkspaceSpecs.isEmpty ? nil : guestWorkspaceSpecs
        )
        let resp = try await vsockClient.startCageContainer(spec: spec, on: vm)
        initializedNetnsCages.insert(cageID)
        activeContainerCages.insert(cageID)
        guestContainerStatuses[cageID] = resp

        if var mountsMap = workspaceMountsByCage[cageID] {
            let mountedByName = Dictionary(
                uniqueKeysWithValues: (resp.workspaces ?? []).map { ($0.mount_name, $0.mounted) }
            )
            for (mName, var item) in mountsMap {
                item.guest_mounted = mountedByName[mName] ?? true
                mountsMap[mName] = item
            }
            workspaceMountsByCage[cageID] = mountsMap
        }

        var dict = (try Self.encodeToJSONObject(resp) as? [String: Any]) ?? [:]
        if let ep = proxyMux.endpointInfo(forCage: cageID) {
            dict["gateway"] = try Self.encodeToJSONObject(ep)
        }
        dict["workspace_mounts"] = try Self.encodeToJSONObject(sortedWorkspaceEntries(forCage: cageID))
        return dict
    }

    private func handleCageFreeze(params: [String: Any]) async throws -> Any {
        let vm = try requireRunningVM()
        guard let rawCageID = params["cage_id"] as? String,
              !rawCageID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID = rawCageID.trimmingCharacters(in: .whitespacesAndNewlines)
        let timeoutS = Self.extractDouble(from: params["timeout_s"]) ?? 5.0
        proxyMux.revokeOAuthLoopbackCallbacks(forCage: cageID)
        let resp = try await vsockClient.freezeCage(
            cageID: cageID,
            timeoutSeconds: timeoutS,
            on: vm
        )
        guestContainerStatuses[cageID] = resp
        return try Self.encodeToJSONObject(resp)
    }

    private func handleCageThaw(params: [String: Any]) async throws -> Any {
        let vm = try requireRunningVM()
        guard let rawCageID = params["cage_id"] as? String,
              !rawCageID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID = rawCageID.trimmingCharacters(in: .whitespacesAndNewlines)
        let timeoutS = Self.extractDouble(from: params["timeout_s"]) ?? 5.0
        let resp = try await vsockClient.thawCage(
            cageID: cageID,
            timeoutSeconds: timeoutS,
            on: vm
        )
        guestContainerStatuses[cageID] = resp
        return try Self.encodeToJSONObject(resp)
    }

    private func handleCageContainerStatus(params: [String: Any]) async throws -> Any {
        let vm = try requireRunningVM()
        guard let rawCageID = params["cage_id"] as? String,
              !rawCageID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID = rawCageID.trimmingCharacters(in: .whitespacesAndNewlines)
        let resp = try await vsockClient.cageContainerStatus(cageID: cageID, on: vm)
        if resp.running {
            activeContainerCages.insert(cageID)
            guestContainerStatuses[cageID] = resp
        } else {
            activeContainerCages.remove(cageID)
            guestContainerStatuses.removeValue(forKey: cageID)
        }
        return try Self.encodeToJSONObject(resp)
    }

    private func handleDestroyContainer(params: [String: Any]) async throws -> [String: Any] {
        guard let rawCageID = params["cage_id"] as? String,
              !rawCageID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID = rawCageID.trimmingCharacters(in: .whitespacesAndNewlines)
        let purgeData = (params["purge_data"] as? Bool) ?? false
        let unbindGateway = (params["unbind_gateway"] as? Bool) ?? false
        let clearWorkspaces = (params["clear_workspaces"] as? Bool) ?? purgeData
        let autoBootForPurge = (params["auto_boot_vm_for_purge"] as? Bool) ?? purgeData
        let resolvedDataDiskURL = resolveAndRememberDataDiskURL(from: params)

        if let inflightBoot = activeEngineStartTask {
            _ = try await inflightBoot.value
        }

        if purgeData,
           autoBootForPurge,
           (vmManager == nil || vmManager?.stateDescription != "running" || vmManager?.virtualMachine == nil),
           let diskURL = resolvedDataDiskURL,
           FileManager.default.fileExists(atPath: diskURL.path) {
            let useEphemeral = (params["ephemeral_rootfs"] as? Bool) ?? (options.ephemeralRootfs || true)
            var purgeBootParams: [String: Any] = [
                "ephemeral_rootfs": useEphemeral,
                "data_disk_path": diskURL.path,
                "balloon_target_mb": 448
            ]
            if let trustedKey = params["trusted_identity_key"] as? String {
                purgeBootParams["trusted_identity_key"] = trustedKey
            }
            _ = try await handleEngineStart(params: purgeBootParams)
        }

        let vm = try requireRunningVM()
        if purgeData {
            _ = try await requireHealthyPersistentDataDiskIfConfigured(on: vm)
        }

        let resp = try await vsockClient.destroyCageContainer(
            cageID: cageID,
            purgeData: purgeData,
            on: vm
        )
        if purgeData {
            guard resp.purged_data && !resp.data_preserved && resp.home_deleted_verified == true else {
                throw EngineHostRPCError.engineStateError(
                    "CAGE_HOME_PURGE_FAILED: Guest failed to confirm permanent deletion of /data/cages/\(cageID) (purged_data=\(resp.purged_data), data_preserved=\(resp.data_preserved), home_deleted_verified=\(String(describing: resp.home_deleted_verified)))"
                )
            }
        }
        proxyMux.revokeOAuthLoopbackCallbacks(forCage: cageID)
        initializedNetnsCages.remove(cageID)
        guestNetStatuses.removeValue(forKey: cageID)
        activeContainerCages.remove(cageID)
        guestContainerStatuses.removeValue(forKey: cageID)

        if let existingMounts = workspaceMountsByCage[cageID], !existingMounts.isEmpty {
            let shareKeys = Set(existingMounts.values.map(\.share_key))
            // Detach active VirtioFS shares from Virtualization.framework as soon as the container stops
            if let manager = vmManager {
                try? manager.removeSharedDirectories(matching: shareKeys)
            }
            if clearWorkspaces {
                workspaceMountsByCage.removeValue(forKey: cageID)
                workspaceMountOrderByCage.removeValue(forKey: cageID)
            } else {
                var preserved: [String: CageWorkspaceMountEntry] = [:]
                for (mName, var item) in existingMounts {
                    item.guest_mounted = false
                    preserved[mName] = item
                }
                workspaceMountsByCage[cageID] = preserved
            }
        }

        if unbindGateway, proxyMux.endpointInfo(forCage: cageID) != nil {
            try? proxyMux.unbindGateway(forCage: cageID)
        }

        var dict = (try Self.encodeToJSONObject(resp) as? [String: Any]) ?? [:]
        dict["gateway_unbound"] = unbindGateway
        dict["workspaces_cleared"] = clearWorkspaces
        return dict
    }

    // MARK: - Step 6.2: Per-Cage CLI Credential & `machine-id` State Export / Import Handlers

    private func handleCageExportState(params: [String: Any]) async throws -> [String: Any] {
        guard let rawCageID = params["cage_id"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID: String
        do {
            cageID = try WorkspacePathGuard.validateCageID(rawCageID)
        } catch let guardErr as WorkspacePathGuardError {
            throw EngineHostRPCError.invalidParams(guardErr.localizedDescription)
        }

        if let inflightBoot = activeEngineStartTask {
            _ = try await inflightBoot.value
        }

        let autoBootVM = (params["auto_boot_vm"] as? Bool) ?? false
        let useEphemeral = (params["ephemeral_rootfs"] as? Bool) ?? (options.ephemeralRootfs || true)
        let resolvedDataDiskURL = resolveAndRememberDataDiskURL(from: params)
        if autoBootVM && (vmManager == nil || vmManager?.stateDescription != "running" || vmManager?.virtualMachine == nil) {
            var bootParams: [String: Any] = [
                "ephemeral_rootfs": useEphemeral,
                "balloon_target_mb": 448
            ]
            if let resolvedDataDiskURL {
                bootParams["data_disk_path"] = resolvedDataDiskURL.path
            }
            if let trustedKey = params["trusted_identity_key"] as? String {
                bootParams["trusted_identity_key"] = trustedKey
            }
            _ = try await handleEngineStart(params: bootParams)
        }

        guard let manager = vmManager,
              let vm = manager.virtualMachine,
              manager.stateDescription == "running"
        else {
            return [
                "ok": true,
                "cage_id": cageID,
                "vm_running": false,
                "data_exists": false,
                "machine_id": NSNull(),
                "home_tar_gz_b64": "",
                "archive_bytes": 0,
                "uncompressed_bytes": 0,
                "file_count": 0,
                "included_files": [] as [String],
                "skipped_files": [] as [[String: String]]
            ]
        }

        let verifiedDiskStatus = try await requireHealthyPersistentDataDiskIfConfigured(on: vm)
        let exported = try await vsockClient.exportCageState(cageID: cageID, on: vm)
        var dict = (try Self.encodeToJSONObject(exported) as? [String: Any]) ?? [:]
        dict["vm_running"] = true
        dict["data_disk_attached"] = verifiedDiskStatus?.data_disk_attached ?? NSNull()
        dict["data_disk_mounted"] = verifiedDiskStatus?.data_disk_mounted ?? NSNull()
        if dict["machine_id"] == nil {
            dict["machine_id"] = NSNull()
        }
        return dict
    }

    private func handleCageImportState(params: [String: Any]) async throws -> [String: Any] {
        guard let rawCageID = params["cage_id"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID: String
        do {
            cageID = try WorkspacePathGuard.validateCageID(rawCageID)
        } catch let guardErr as WorkspacePathGuardError {
            throw EngineHostRPCError.invalidParams(guardErr.localizedDescription)
        }

        let machineID: String?
        if let rawMid = params["machine_id"] as? String {
            let trimmed = rawMid.trimmingCharacters(in: .whitespacesAndNewlines)
            machineID = trimmed.isEmpty ? nil : trimmed
        } else {
            machineID = nil
        }

        let homeTarGzB64: String?
        if let rawB64 = params["home_tar_gz_b64"] as? String {
            homeTarGzB64 = rawB64
        } else {
            homeTarGzB64 = nil
        }

        let stopIfRunning = (params["stop_if_running"] as? Bool) ?? false
        let autoBootVM = (params["auto_boot_vm"] as? Bool) ?? true
        let useEphemeral = (params["ephemeral_rootfs"] as? Bool) ?? (options.ephemeralRootfs || true)
        let resolvedDataDiskURL = resolveAndRememberDataDiskURL(from: params)

        if let inflightBoot = activeEngineStartTask {
            _ = try await inflightBoot.value
        }

        if autoBootVM && (vmManager == nil || vmManager?.stateDescription != "running" || vmManager?.virtualMachine == nil) {
            var bootParams: [String: Any] = [
                "ephemeral_rootfs": useEphemeral,
                "balloon_target_mb": 448
            ]
            if let resolvedDataDiskURL {
                bootParams["data_disk_path"] = resolvedDataDiskURL.path
            }
            if let trustedKey = params["trusted_identity_key"] as? String {
                bootParams["trusted_identity_key"] = trustedKey
            }
            _ = try await handleEngineStart(params: bootParams)
        }

        let vm = try requireRunningVM()
        let verifiedDiskStatus = try await requireHealthyPersistentDataDiskIfConfigured(on: vm)

        let imported = try await vsockClient.importCageState(
            cageID: cageID,
            machineID: machineID,
            homeTarGzBase64: homeTarGzB64,
            stopIfRunning: stopIfRunning,
            on: vm
        )

        if imported.container_stopped {
            proxyMux.revokeOAuthLoopbackCallbacks(forCage: cageID)
            activeContainerCages.remove(cageID)
            guestContainerStatuses.removeValue(forKey: cageID)
            initializedNetnsCages.remove(cageID)
            guestNetStatuses.removeValue(forKey: cageID)
            if var existingMounts = workspaceMountsByCage[cageID], !existingMounts.isEmpty {
                let shareKeys = Set(existingMounts.values.map(\.share_key))
                if let manager = vmManager {
                    try? manager.removeSharedDirectories(matching: shareKeys)
                }
                for (mName, var item) in existingMounts {
                    item.guest_mounted = false
                    existingMounts[mName] = item
                }
                workspaceMountsByCage[cageID] = existingMounts
            }
        }

        var dict = (try Self.encodeToJSONObject(imported) as? [String: Any]) ?? [:]
        dict["vm_running"] = true
        dict["data_disk_attached"] = verifiedDiskStatus?.data_disk_attached ?? NSNull()
        dict["data_disk_mounted"] = verifiedDiskStatus?.data_disk_mounted ?? NSNull()
        if dict["machine_id"] == nil {
            dict["machine_id"] = NSNull()
        }
        return dict
    }

    // MARK: - Step 2.3: Per-Cage Isolated VirtioFS Workspace Mount Handlers

    private func handleMountWorkspace(params: [String: Any]) async throws -> [String: Any] {
        guard let rawCageID = params["cage_id"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        guard let rawMountName = params["mount_name"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'mount_name'")
        }
        guard let rawHostPath = params["host_path"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'host_path'")
        }
        let readOnly = (params["read_only"] as? Bool) ?? false

        let cageID: String
        let mountName: String
        let shareKey: String
        let guestPath: String
        let canonicalHostURL: URL
        do {
            cageID = try WorkspacePathGuard.validateCageID(rawCageID)
            mountName = try WorkspacePathGuard.validateMountName(rawMountName)
            shareKey = try WorkspacePathGuard.makeShareKey(cageID: cageID, mountName: mountName)
            guestPath = try WorkspacePathGuard.guestWorkspacePath(mountName: mountName)
            canonicalHostURL = try WorkspacePathGuard.validateAndCanonicalizeHostDirectory(rawHostPath)
        } catch let guardErr as WorkspacePathGuardError {
            throw EngineHostRPCError.invalidParams(guardErr.localizedDescription)
        }

        var cageMounts = workspaceMountsByCage[cageID] ?? [:]

        // If replacing an existing mount_name under the same cage while VM is running, unmount old guest bind & remove old shareKey first
        if let manager = vmManager,
           let vm = manager.virtualMachine,
           manager.stateDescription == "running" {
            if let prior = cageMounts[mountName] {
                if prior.guest_mounted {
                    _ = try? await vsockClient.unmountCageWorkspace(
                        cageID: cageID,
                        mountName: mountName,
                        on: vm
                    )
                }
                if prior.share_key != shareKey {
                    try? manager.removeSharedDirectory(shareKey: prior.share_key)
                }
            }
            try manager.upsertSharedDirectory(
                shareKey: shareKey,
                directoryURL: canonicalHostURL,
                readOnly: readOnly
            )
            let guestResp = try await vsockClient.mountCageWorkspace(
                cageID: cageID,
                mountName: mountName,
                shareKey: shareKey,
                readOnly: readOnly,
                on: vm
            )
            let entry = CageWorkspaceMountEntry(
                cageID: cageID,
                mountName: mountName,
                shareKey: shareKey,
                hostPath: canonicalHostURL.path,
                guestPath: guestResp.guest_path,
                readOnly: readOnly,
                guestMounted: guestResp.mounted
            )
            cageMounts[mountName] = entry
            workspaceMountsByCage[cageID] = cageMounts
            recordWorkspaceMountOrder(cageID: cageID, mountName: mountName)
            return [
                "cage_id": entry.cage_id,
                "mount_name": entry.mount_name,
                "share_key": entry.share_key,
                "host_path": entry.host_path,
                "guest_path": entry.guest_path,
                "read_only": entry.read_only,
                "guest_mounted": entry.guest_mounted,
                "container_running": guestResp.container_running ?? activeContainerCages.contains(cageID)
            ]
        } else {
            // Pre-VM registration: validated & stored so engine.start + cage.start_container auto-attaches it
            if let manager = vmManager {
                if let prior = cageMounts[mountName], prior.share_key != shareKey {
                    try? manager.removeSharedDirectory(shareKey: prior.share_key)
                }
                try manager.upsertSharedDirectory(
                    shareKey: shareKey,
                    directoryURL: canonicalHostURL,
                    readOnly: readOnly
                )
            }
            let entry = CageWorkspaceMountEntry(
                cageID: cageID,
                mountName: mountName,
                shareKey: shareKey,
                hostPath: canonicalHostURL.path,
                guestPath: guestPath,
                readOnly: readOnly,
                guestMounted: false
            )
            cageMounts[mountName] = entry
            workspaceMountsByCage[cageID] = cageMounts
            recordWorkspaceMountOrder(cageID: cageID, mountName: mountName)
            return [
                "cage_id": entry.cage_id,
                "mount_name": entry.mount_name,
                "share_key": entry.share_key,
                "host_path": entry.host_path,
                "guest_path": entry.guest_path,
                "read_only": entry.read_only,
                "guest_mounted": false,
                "container_running": false
            ]
        }
    }

    private func handleUnmountWorkspace(params: [String: Any]) async throws -> [String: Any] {
        guard let rawCageID = params["cage_id"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        guard let rawMountName = params["mount_name"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'mount_name'")
        }

        let cageID: String
        let mountName: String
        let shareKey: String
        let guestPath: String
        do {
            cageID = try WorkspacePathGuard.validateCageID(rawCageID)
            mountName = try WorkspacePathGuard.validateMountName(rawMountName)
            shareKey = try WorkspacePathGuard.makeShareKey(cageID: cageID, mountName: mountName)
            guestPath = try WorkspacePathGuard.guestWorkspacePath(mountName: mountName)
        } catch let guardErr as WorkspacePathGuardError {
            throw EngineHostRPCError.invalidParams(guardErr.localizedDescription)
        }

        var guestUnmounted = false
        // Always unmount inside Guest FIRST before removing the host VZSharedDirectory share!
        if let manager = vmManager,
           let vm = manager.virtualMachine,
           manager.stateDescription == "running" {
            let resp = try await vsockClient.unmountCageWorkspace(
                cageID: cageID,
                mountName: mountName,
                on: vm
            )
            guestUnmounted = resp.unmounted
        }

        let removedEntry = workspaceMountsByCage[cageID]?.removeValue(forKey: mountName)
        workspaceMountOrderByCage[cageID]?.removeAll { $0 == mountName }
        if workspaceMountsByCage[cageID]?.isEmpty == true {
            workspaceMountsByCage.removeValue(forKey: cageID)
            workspaceMountOrderByCage.removeValue(forKey: cageID)
        }

        if let manager = vmManager {
            try manager.removeSharedDirectory(shareKey: removedEntry?.share_key ?? shareKey)
        }

        return [
            "cage_id": cageID,
            "mount_name": mountName,
            "share_key": removedEntry?.share_key ?? shareKey,
            "guest_path": removedEntry?.guest_path ?? guestPath,
            "unmounted": removedEntry != nil || guestUnmounted,
            "guest_unmounted": guestUnmounted
        ]
    }

    private func handleListWorkspaces(params: [String: Any]) async throws -> [String: Any] {
        guard let rawCageID = params["cage_id"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID: String
        do {
            cageID = try WorkspacePathGuard.validateCageID(rawCageID)
        } catch let guardErr as WorkspacePathGuardError {
            throw EngineHostRPCError.invalidParams(guardErr.localizedDescription)
        }

        var entries = sortedWorkspaceEntries(forCage: cageID)
        if let manager = vmManager,
           let vm = manager.virtualMachine,
           manager.stateDescription == "running",
           let guestList = try? await vsockClient.listCageWorkspaces(cageID: cageID, on: vm) {
            let liveByName = Dictionary(
                uniqueKeysWithValues: guestList.workspaces.map { ($0.mount_name, $0.mounted) }
            )
            var updatedMap = workspaceMountsByCage[cageID] ?? [:]
            for idx in entries.indices {
                let mName = entries[idx].mount_name
                if let isMounted = liveByName[mName] {
                    entries[idx].guest_mounted = isMounted
                    updatedMap[mName]?.guest_mounted = isMounted
                } else {
                    entries[idx].guest_mounted = false
                    updatedMap[mName]?.guest_mounted = false
                }
            }
            if !updatedMap.isEmpty {
                workspaceMountsByCage[cageID] = updatedMap
            }
        }

        return [
            "cage_id": cageID,
            "workspaces": try Self.encodeToJSONObject(entries)
        ]
    }

    private func sortedWorkspaceEntries(forCage cageID: String) -> [CageWorkspaceMountEntry] {
        guard let map = workspaceMountsByCage[cageID] else { return [] }
        return map.values.sorted { $0.mount_name < $1.mount_name }
    }

    private func orderedMountNames(
        forCage cageID: String,
        in map: [String: CageWorkspaceMountEntry]
    ) -> [String] {
        var result: [String] = []
        var seen = Set<String>()
        if let recorded = workspaceMountOrderByCage[cageID] {
            for name in recorded where map[name] != nil && !seen.contains(name) {
                result.append(name)
                seen.insert(name)
            }
        }
        for name in map.keys.sorted() where !seen.contains(name) {
            result.append(name)
            seen.insert(name)
        }
        return result
    }

    private func recordWorkspaceMountOrder(cageID: String, mountName: String) {
        var order = workspaceMountOrderByCage[cageID] ?? []
        if !order.contains(mountName) {
            order.append(mountName)
            workspaceMountOrderByCage[cageID] = order
        }
    }

    private func resolveDefaultPtyCwd(forCage cageID: String) -> String {
        if let map = workspaceMountsByCage[cageID], !map.isEmpty {
            let names = orderedMountNames(forCage: cageID, in: map)
            if let firstMounted = names.first(where: { map[$0]?.guest_mounted == true }),
               let entry = map[firstMounted] {
                return entry.guest_path
            }
            if let firstAny = names.first, let entry = map[firstAny] {
                return entry.guest_path
            }
        }
        return "/data/cages/\(cageID)/home"
    }

    // MARK: - Step 2.4: One-Click Auto-Ready PTY Orchestration (`cage.ensure_pty_ready`)

    private func handleEnsurePtyReady(params: [String: Any]) async throws -> [String: Any] {
        guard let rawCageID = params["cage_id"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID: String
        do {
            cageID = try WorkspacePathGuard.validateCageID(rawCageID)
        } catch let guardErr as WorkspacePathGuardError {
            throw EngineHostRPCError.invalidParams(guardErr.localizedDescription)
        }

        if let inflight = activeCageEnsureTasks[cageID] {
            return try await inflight.value.dict
        }

        let paramsBox = SendableJSONDictBox(dict: params)
        let task = Task<SendableJSONDictBox, any Error> { @MainActor in
            let dict = try await self.performEnsurePtyReady(cageID: cageID, params: paramsBox.dict)
            return SendableJSONDictBox(dict: dict)
        }
        activeCageEnsureTasks[cageID] = task
        defer { activeCageEnsureTasks.removeValue(forKey: cageID) }
        return try await task.value.dict
    }

    private func performEnsurePtyReady(cageID: String, params: [String: Any]) async throws -> [String: Any] {
        let vmWasRunning = (vmManager?.stateDescription == "running" && vmManager?.virtualMachine != nil)

        // 1. Pre-register or hot-sync any explicit `workspace_mounts` array so cold boot & container start attach them atomically
        if let rawMounts = params["workspace_mounts"] as? [[String: Any]] {
            for item in rawMounts {
                guard let mName = (item["mount_name"] as? String) ?? (item["name"] as? String),
                      let hPath = (item["host_path"] as? String) ?? (item["hostPath"] as? String)
                else {
                    continue
                }
                let ro = (item["read_only"] as? Bool) ?? (item["readOnly"] as? Bool) ?? false
                let validName = try WorkspacePathGuard.validateMountName(mName)
                let canonicalURL = try WorkspacePathGuard.validateAndCanonicalizeHostDirectory(hPath)
                if let existing = workspaceMountsByCage[cageID]?[validName],
                   existing.host_path == canonicalURL.path,
                   existing.read_only == ro,
                   (!vmWasRunning || existing.guest_mounted) {
                    continue
                }
                _ = try await handleMountWorkspace(params: [
                    "cage_id": cageID,
                    "mount_name": validName,
                    "host_path": canonicalURL.path,
                    "read_only": ro
                ])
            }
        }

        // 2. Auto cold-boot headless Linux micro-VM (~0.5-0.7s) if not already running,
        //    and expand Virtio-Balloon when requested even if the VM was already running at idle low-water mark.
        var vmColdBooted = false
        let requestedBalloonMB = Self.extractUInt64(from: params["balloon_target_mb"])
        let resolvedDataDiskURL = resolveAndRememberDataDiskURL(from: params)
        if !vmWasRunning {
            var bootParams: [String: Any] = [:]
            if let eph = params["ephemeral_rootfs"] as? Bool {
                bootParams["ephemeral_rootfs"] = eph
            }
            if let balloonMB = requestedBalloonMB {
                bootParams["balloon_target_mb"] = balloonMB
            }
            if let resolvedDataDiskURL {
                bootParams["data_disk_path"] = resolvedDataDiskURL.path
            }
            if let trustedKey = params["trusted_identity_key"] as? String {
                bootParams["trusted_identity_key"] = trustedKey
            }
            let bootSnap = try await handleEngineStart(params: bootParams)
            vmColdBooted = !((bootSnap["already_running"] as? Bool) ?? false)
        }
        if let balloonMB = requestedBalloonMB, let manager = vmManager, manager.stateDescription == "running" {
            self.desiredBalloonTargetMB = balloonMB
            if activeReclaimMemoryTask == nil {
                let currentMB = manager.currentBalloonTargetMemoryMB() ?? manager.targetBalloonMemoryMB
                if currentMB != balloonMB {
                    if balloonMB > currentMB {
                        self.cachedVmReusableBytes = 0
                    }
                    try? manager.setBalloonTargetMemory(megabytes: balloonMB)
                }
            }
        }

        let vm = try requireRunningVM()
        let verifiedDiskStatus = try await requireHealthyPersistentDataDiskIfConfigured(on: vm)

        // 3. Ensure same-origin unified proxy gateway is bound for `cageID`
        let hasExplicitProxy = (params["upstream_proxy"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .isEmpty == false
            || (params["relay_proxy"] as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .isEmpty == false
            || (params["mock_region"] as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .isEmpty == false
        if proxyMux.binding(forCage: cageID) == nil || hasExplicitProxy {
            var bindParams = params
            bindParams["cage_id"] = cageID
            _ = try handleBindGateway(params: bindParams)
        }

        // 4. Ensure 5-Namespace container is running, thawed, and aligned with CageProfile timezone & locale
        let requestedTZ = (params["timezone"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let requestedLocale = ((params["locale"] as? String) ?? (params["lang"] as? String))?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let requestedHostname = (params["hostname"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        let liveStatus = try await vsockClient.cageContainerStatus(cageID: cageID, on: vm)
        var containerColdStarted = false
        var containerThawed = false
        var finalContainerDict: [String: Any]

        let tzMismatch = !requestedTZ.isEmpty && liveStatus.running && liveStatus.timezone != requestedTZ
        if !liveStatus.running || tzMismatch {
            var startParams: [String: Any] = ["cage_id": cageID]
            startParams["timezone"] = requestedTZ.isEmpty ? (liveStatus.timezone ?? "Etc/UTC") : requestedTZ
            startParams["locale"] = requestedLocale.isEmpty ? (liveStatus.locale ?? "en_US.UTF-8") : requestedLocale
            if !requestedHostname.isEmpty {
                startParams["hostname"] = requestedHostname
            }
            finalContainerDict = try await handleStartContainer(params: startParams)
            containerColdStarted = true
        } else {
            activeContainerCages.insert(cageID)
            guestContainerStatuses[cageID] = liveStatus
            if liveStatus.is_frozen || liveStatus.frozen == 1 {
                let thawed = try await vsockClient.thawCage(
                    cageID: cageID,
                    timeoutSeconds: 5.0,
                    on: vm
                )
                guestContainerStatuses[cageID] = thawed
                containerThawed = true
                finalContainerDict = (try Self.encodeToJSONObject(thawed) as? [String: Any]) ?? [:]
            } else {
                finalContainerDict = (try Self.encodeToJSONObject(liveStatus) as? [String: Any]) ?? [:]
            }

            // Ensure any pre-registered workspaces that weren't mounted yet are mounted now
            if let map = workspaceMountsByCage[cageID] {
                for name in orderedMountNames(forCage: cageID, in: map) {
                    if let entry = map[name], !entry.guest_mounted {
                        _ = try await handleMountWorkspace(params: [
                            "cage_id": cageID,
                            "mount_name": entry.mount_name,
                            "host_path": entry.host_path,
                            "read_only": entry.read_only
                        ])
                    }
                }
            }
        }

        let effectiveBalloonMB = vmManager?.currentBalloonTargetMemoryMB()
            ?? vmManager?.targetBalloonMemoryMB
            ?? options.memoryMB

        return [
            "ok": true,
            "cage_id": cageID,
            "pty_socket_path": options.ptySocketPath,
            "pty_vsock_port": Int(VsockControlClient.defaultPtyPort),
            "balloon_target_mb": effectiveBalloonMB,
            "vm_cold_booted": vmColdBooted,
            "cold_boot_seconds": lastColdBootSeconds ?? NSNull(),
            "container_cold_started": containerColdStarted,
            "container_thawed": containerThawed,
            "data_disk_attached": verifiedDiskStatus?.data_disk_attached ?? NSNull(),
            "data_disk_mounted": verifiedDiskStatus?.data_disk_mounted ?? NSNull(),
            "default_cwd": resolveDefaultPtyCwd(forCage: cageID),
            "home_dir": "/data/cages/\(cageID)/home",
            "container": finalContainerDict,
            "workspace_mounts": try Self.encodeToJSONObject(sortedWorkspaceEntries(forCage: cageID))
        ]
    }

    private func markAllWorkspacesGuestUnmounted() {
        for (cid, var map) in workspaceMountsByCage {
            for (mName, var item) in map {
                item.guest_mounted = false
                map[mName] = item
            }
            workspaceMountsByCage[cid] = map
        }
    }

    private func handleCageExec(params: [String: Any]) async throws -> [String: Any] {
        let vm = try requireRunningVM()

        let cageID = params["cage_id"] as? String
        let explicitNetns = params["netns"] as? String
        let resolvedNetns: String

        if let explicitNetns, !explicitNetns.isEmpty {
            resolvedNetns = explicitNetns
        } else if let cageID, !cageID.isEmpty {
            if let binding = proxyMux.binding(forCage: cageID) {
                resolvedNetns = binding.netns
            } else if let containerNetns = guestContainerStatuses[cageID]?.netns, !containerNetns.isEmpty {
                resolvedNetns = containerNetns
            } else {
                throw CageProxyError.unknownCage(cageID)
            }
        } else {
            throw EngineHostRPCError.invalidParams("Provide either 'cage_id' or 'netns' for cage.exec")
        }

        guard let rawArgv = params["argv"] as? [Any], !rawArgv.isEmpty else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string array 'argv'")
        }
        let argv = rawArgv.map { String(describing: $0) }
        let timeoutS = Self.extractDouble(from: params["timeout_s"]) ?? 8.0
        var envOverrides: [String: String]? = nil
        if let rawEnv = params["env"] as? [String: Any] {
            var dict: [String: String] = [:]
            for (k, v) in rawEnv {
                dict[k] = String(describing: v)
            }
            envOverrides = dict
        }
        let cwd = params["cwd"] as? String
        let user = params["user"] as? String

        let timed = try await vsockClient.execInCage(
            netns: resolvedNetns,
            cageID: cageID,
            argv: argv,
            environment: envOverrides,
            workingDirectory: cwd,
            user: user,
            timeoutSeconds: timeoutS,
            on: vm
        )

        var out = (try Self.encodeToJSONObject(timed.value) as? [String: Any]) ?? [:]
        out["cage_id"] = cageID ?? NSNull()
        out["vsock_rtt_ms"] = timed.rttMilliseconds
        return out
    }

    private func handleCageSecurityProbe(params: [String: Any]) async throws -> Any {
        let vm = try requireRunningVM()
        let resolvedNetns: String
        if let explicitNetns = params["netns"] as? String, !explicitNetns.isEmpty {
            resolvedNetns = explicitNetns
        } else if let cageID = params["cage_id"] as? String, !cageID.isEmpty {
            guard let binding = proxyMux.binding(forCage: cageID) else {
                throw CageProxyError.unknownCage(cageID)
            }
            resolvedNetns = binding.netns
        } else {
            throw EngineHostRPCError.invalidParams("Provide 'cage_id' or 'netns' for cage.security_probe")
        }
        let res = try await vsockClient.probeCageSecurityBoundaries(netns: resolvedNetns, on: vm)
        return try Self.encodeToJSONObject(res)
    }

    private func handleLoopbackIsolationProbe(params: [String: Any]) async throws -> Any {
        let vm = try requireRunningVM()
        let listenNs: String
        if let explicit = params["listen_netns"] as? String, !explicit.isEmpty {
            listenNs = explicit
        } else if let cid = params["listen_cage_id"] as? String, !cid.isEmpty {
            if let binding = proxyMux.binding(forCage: cid) {
                listenNs = binding.netns
            } else if let cns = guestContainerStatuses[cid]?.netns, !cns.isEmpty {
                listenNs = cns
            } else {
                throw CageProxyError.unknownCage(cid)
            }
        } else {
            listenNs = "netns-a"
        }

        let probeNs: String
        if let explicit = params["probe_netns"] as? String, !explicit.isEmpty {
            probeNs = explicit
        } else if let cid = params["probe_cage_id"] as? String, !cid.isEmpty {
            if let binding = proxyMux.binding(forCage: cid) {
                probeNs = binding.netns
            } else if let cns = guestContainerStatuses[cid]?.netns, !cns.isEmpty {
                probeNs = cns
            } else {
                throw CageProxyError.unknownCage(cid)
            }
        } else {
            probeNs = "netns-b"
        }

        let port = Self.extractInt(from: params["port"]) ?? 8910
        let res = try await vsockClient.probeLoopbackIsolation(
            listenNetns: listenNs,
            probeNetns: probeNs,
            port: port,
            on: vm
        )
        return try Self.encodeToJSONObject(res)
    }

    // MARK: - Step 2.5: Same-Cage Guest `$BROWSER`/`xdg-open` Event Receiver & OAuth Loopback Allowlist

    private func attachGuestEventVsockListener(to vm: VZVirtualMachine) throws {
        detachGuestEventVsockListener()
        guard let socketDevice = vm.socketDevices.compactMap({ $0 as? VZVirtioSocketDevice }).first else {
            throw CageProxyError.missingSocketDevice
        }
        let bridge = GuestEventVsockListenerBridge { [weak self] rawLine in
            guard let self else {
                return Data("{\"ok\":false,\"error\":\"controller_stopped\"}\n".utf8)
            }
            return await self.handleIncomingGuestEventLine(rawLine)
        }
        let listener = VZVirtioSocketListener()
        listener.delegate = bridge
        socketDevice.setSocketListener(listener, forPort: VsockControlClient.defaultGuestEventPort)
        self.guestEventListenerDelegate = bridge
        self.guestEventVsockListener = listener
    }

    private func detachGuestEventVsockListener() {
        if guestEventVsockListener != nil,
           let socketDevice = vmManager?.virtualMachine?.socketDevices.compactMap({ $0 as? VZVirtioSocketDevice }).first {
            socketDevice.removeSocketListener(forPort: VsockControlClient.defaultGuestEventPort)
        }
        guestEventVsockListener?.delegate = nil
        guestEventVsockListener = nil
        guestEventListenerDelegate = nil
    }

    private func handleIncomingGuestEventLine(_ rawLine: Data) -> Data {
        let replyJSON: ([String: Any]) -> Data = { dict in
            var data = (try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]))
                ?? Data("{\"ok\":false,\"error\":\"serialization_failed\"}".utf8)
            data.append(0x0A)
            return data
        }

        guard let obj = (try? JSONSerialization.jsonObject(with: rawLine)) as? [String: Any] else {
            return replyJSON(["ok": false, "error": "invalid_json"])
        }

        let eventName = (obj["event"] as? String) ?? ""
        guard eventName == "cage.open_url" else {
            return replyJSON(["ok": false, "error": "unsupported_event:\(eventName)"])
        }

        guard let rawCageID = obj["cage_id"] as? String,
              let cageID = try? WorkspacePathGuard.validateCageID(rawCageID)
        else {
            return replyJSON(["ok": false, "error": "invalid_cage_id"])
        }

        let rawURL = (obj["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let lowerURL = rawURL.lowercased()
        guard !rawURL.isEmpty,
              rawURL.count <= 8192,
              !rawURL.contains("\r"),
              !rawURL.contains("\n"),
              (lowerURL.hasPrefix("http://") || lowerURL.hasPrefix("https://"))
        else {
            return replyJSON(["ok": false, "error": "invalid_or_disallowed_url"])
        }

        let isKnownCage = proxyMux.endpointInfo(forCage: cageID) != nil
            || activeContainerCages.contains(cageID)
            || initializedNetnsCages.contains(cageID)
        guard isKnownCage else {
            return replyJSON(["ok": false, "error": "unknown_or_inactive_cage:\(cageID)"])
        }

        if proxyMux.isKillSwitchEngaged(forCage: cageID) {
            return replyJSON(["ok": false, "error": "kill_switch_engaged:\(cageID)"])
        }

        let callbackPort = Self.extractOAuthLoopbackCallbackPort(from: rawURL)
        var registeredGrant: CageOAuthCallbackGrant?
        if let port = callbackPort, proxyMux.endpointInfo(forCage: cageID) != nil {
            registeredGrant = try? proxyMux.registerOAuthLoopbackCallback(
                port: port,
                forCage: cageID,
                ttlSeconds: 180.0,
                maxHits: 16
            )
        }

        let seq = nextOpenUrlEventSeq
        nextOpenUrlEventSeq += 1
        let nowISO = ISO8601DateFormatter().string(from: Date())
        let peerPID = Self.extractInt(from: obj["peer_pid"]) ?? 0

        let callbackPortValue: Any = callbackPort.map { Int($0) } ?? NSNull()

        let eventRecord: [String: Any] = [
            "seq": seq,
            "cage_id": cageID,
            "url": rawURL,
            "callback_port": callbackPortValue,
            "callback_allowlisted": registeredGrant != nil,
            "peer_pid": peerPID,
            "received_at": nowISO
        ]
        recentOpenUrlEvents.append(eventRecord)
        if recentOpenUrlEvents.count > 64 {
            recentOpenUrlEvents.removeFirst(recentOpenUrlEvents.count - 64)
        }

        if let broadcaster = rpcNotificationBroadcaster {
            let box = SendableJSONDictBox(dict: eventRecord)
            broadcaster("cage.open_url", box.dict)
        }

        return replyJSON([
            "ok": true,
            "seq": seq,
            "cage_id": cageID,
            "callback_port": callbackPortValue,
            "callback_allowlisted": registeredGrant != nil
        ])
    }

    private func handleRegisterOAuthCallback(params: [String: Any]) throws -> Any {
        guard let rawCageID = params["cage_id"] as? String else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let cageID: String
        do {
            cageID = try WorkspacePathGuard.validateCageID(rawCageID)
        } catch let err as WorkspacePathGuardError {
            throw EngineHostRPCError.invalidParams(err.localizedDescription)
        }

        let port: UInt16
        if let explicitPort = Self.extractUInt16(from: params["port"]), explicitPort > 0 {
            port = explicitPort
        } else if let oauthURL = params["oauth_url"] as? String,
                  let extracted = Self.extractOAuthLoopbackCallbackPort(from: oauthURL) {
            port = extracted
        } else {
            throw EngineHostRPCError.invalidParams(
                "Provide valid 'port' (1024...65535) or 'oauth_url' with a loopback redirect_uri"
            )
        }

        let ttlS = Self.extractDouble(from: params["ttl_s"]) ?? 180.0
        let maxHits = Self.extractInt(from: params["max_hits"]) ?? 16
        let grant = try proxyMux.registerOAuthLoopbackCallback(
            port: port,
            forCage: cageID,
            ttlSeconds: ttlS,
            maxHits: maxHits
        )
        return try Self.encodeToJSONObject(grant)
    }

    private func handleRevokeOAuthCallback(params: [String: Any]) throws -> [String: Any] {
        guard let rawCageID = params["cage_id"] as? String, !rawCageID.isEmpty else {
            throw EngineHostRPCError.invalidParams("Missing non-empty string 'cage_id'")
        }
        let port = Self.extractUInt16(from: params["port"])
        proxyMux.revokeOAuthLoopbackCallbacks(forCage: rawCageID, port: port)
        let revokedPortValue: Any = port.map { Int($0) } ?? NSNull()
        return [
            "ok": true,
            "cage_id": rawCageID,
            "revoked_port": revokedPortValue
        ]
    }

    private func handleOAuthStatus(params: [String: Any]) throws -> [String: Any] {
        let filterCageID = (params["cage_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        var grantsByCage: [String: Any] = [:]
        if let cid = filterCageID, !cid.isEmpty {
            grantsByCage[cid] = try Self.encodeToJSONObject(
                proxyMux.activeOAuthLoopbackCallbacks(forCage: cid)
            )
        } else {
            for ep in proxyMux.allEndpoints() {
                grantsByCage[ep.cageID] = try Self.encodeToJSONObject(
                    proxyMux.activeOAuthLoopbackCallbacks(forCage: ep.cageID)
                )
            }
        }

        let filteredEvents: [[String: Any]]
        if let cid = filterCageID, !cid.isEmpty {
            filteredEvents = recentOpenUrlEvents.filter { ($0["cage_id"] as? String) == cid }
        } else {
            filteredEvents = recentOpenUrlEvents
        }

        return [
            "active_grants_by_cage": grantsByCage,
            "recent_open_url_events": filteredEvents
        ]
    }

    /// Extracts an OAuth 2.0 loopback (`127.0.0.1` / `localhost` / `[::1]`) callback port (`1024...65535`)
    /// from `redirect_uri` (including nested `AccountChooser?continue=...` URLs up to depth 3).
    static func extractOAuthLoopbackCallbackPort(from rawURL: String, depth: Int = 0) -> UInt16? {
        guard depth <= 3 else { return nil }
        let trimmed = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let comps = URLComponents(string: trimmed),
              let queryItems = comps.queryItems,
              !queryItems.isEmpty
        else {
            return nil
        }

        let redirectKeys: Set<String> = ["redirect_uri", "redirect_url", "callback_url", "callback"]
        for item in queryItems where redirectKeys.contains(item.name.lowercased()) {
            guard let rawRedirect = item.value?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !rawRedirect.isEmpty
            else {
                continue
            }
            let candidates = [rawRedirect, rawRedirect.removingPercentEncoding].compactMap { $0 }
            for cand in candidates {
                if let rComps = URLComponents(string: cand),
                   rComps.scheme?.lowercased() == "http",
                   let rHost = rComps.host?.lowercased() {
                    let cleanHost = rHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
                    if (cleanHost == "127.0.0.1" || cleanHost == "localhost" || cleanHost == "::1"),
                       let rPort = rComps.port,
                       (1024...65535).contains(rPort) {
                        return UInt16(rPort)
                    }
                }
            }
        }

        let nestedKeys: Set<String> = ["continue", "next", "return_to", "authurl"]
        for item in queryItems where nestedKeys.contains(item.name.lowercased()) {
            if let nestedVal = item.value,
               let found = extractOAuthLoopbackCallbackPort(from: nestedVal, depth: depth + 1) {
                return found
            }
            if let decoded = item.value?.removingPercentEncoding,
               decoded != item.value,
               let found = extractOAuthLoopbackCallbackPort(from: decoded, depth: depth + 1) {
                return found
            }
        }

        return nil
    }

    // MARK: - Status Builder & Helpers

    private func handleMemoryFootprint(params: [String: Any]) throws -> [String: Any] {
        var electronPIDs: [Int32] = []
        if let rawList = params["electron_pids"] as? [Any] {
            for item in rawList {
                if let pid = Self.extractInt(from: item), pid > 0, pid <= Int(Int32.max) {
                    electronPIDs.append(Int32(pid))
                }
            }
        }

        var fallbackMap: [Int32: UInt64] = [:]
        if let rawFallback = params["fallback_rss_bytes_by_pid"] as? [String: Any] {
            for (k, v) in rawFallback {
                if let pid = Int32(k), pid > 0, let bytes = Self.extractUInt64(from: v) {
                    fallbackMap[pid] = bytes
                }
            }
        }

        let stateDesc = vmManager?.stateDescription ?? "stopped"
        let isRunning = (stateDesc == "running" && vmManager?.virtualMachine != nil)
        let sample = try MemoryFootprintProbe.sampleSystemFootprint(
            electronPIDs: electronPIDs,
            fallbackResidentBytesByPID: fallbackMap,
            rootfsURL: isRunning ? activeRootfsURL : nil,
            vmRunning: isRunning
        )

        let reusableDeduct = isRunning ? min(sample.vmServicePhysFootprintBytes, cachedVmReusableBytes) : 0
        let effectiveVmBytes = sample.vmServicePhysFootprintBytes - reusableDeduct
        let effectiveTotalBytes = sample.electronPhysFootprintBytes + sample.daemonPhysFootprintBytes + effectiveVmBytes
        let effectiveVmMB = Double(effectiveVmBytes) / (1024.0 * 1024.0)
        let effectiveTotalMB = Double(effectiveTotalBytes) / (1024.0 * 1024.0)

        return [
            "electron_pids": sample.electronPIDs.map(Int.init),
            "electron_process_count": sample.electronProcessCount,
            "electron_phys_footprint_bytes": sample.electronPhysFootprintBytes,
            "electron_phys_footprint_mb": sample.electronPhysFootprintMB,
            "electron_resident_bytes": sample.electronResidentSizeBytes,
            "electron_resident_mb": sample.electronResidentSizeMB,
            "daemon_pid": Int(sample.daemonPID),
            "daemon_phys_footprint_bytes": sample.daemonPhysFootprintBytes,
            "daemon_phys_footprint_mb": sample.daemonPhysFootprintMB,
            "vm_service_pid": sample.vmServicePID.map { Int($0) as Any } ?? NSNull(),
            "vm_service_phys_footprint_bytes": effectiveVmBytes,
            "vm_service_phys_footprint_mb": effectiveVmMB,
            "vm_running": sample.vmRunning,
            "vm_state": stateDesc,
            "total_phys_footprint_bytes": effectiveTotalBytes,
            "total_phys_footprint_mb": effectiveTotalMB,
            "total_resident_bytes": sample.totalResidentSizeBytes,
            "total_resident_mb": sample.totalResidentSizeMB,
            "sampled_at": ISO8601DateFormatter().string(from: Date())
        ]
    }

    private func requireRunningVM(allowDisklessPreflight: Bool = false) throws -> VZVirtualMachine {
        guard let manager = vmManager,
              let vm = manager.virtualMachine,
              manager.stateDescription == "running"
        else {
            throw EngineHostRPCError.engineStateError("Headless engine VM is not running (call 'engine.start' first)")
        }
        if currentBootIsDisklessPreflight && !allowDisklessPreflight {
            throw EngineHostRPCError.engineStateError(
                "ENGINE_DISKLESS_PREFLIGHT_IN_PROGRESS: Refusing cage or persistent data-disk operation while diskless identity-preflight VM is active"
            )
        }
        return vm
    }

    private func buildStatusSnapshot(
        includeGuestPing: Bool,
        preFetchedGuestStatus: GuestStatusResponse? = nil
    ) async throws -> [String: Any] {
        let stateDesc = vmManager?.stateDescription ?? "stopped"
        let isRunning = (stateDesc == "running" && vmManager?.virtualMachine != nil)

        var guestStatus: GuestStatusResponse? = preFetchedGuestStatus
        if guestStatus == nil, includeGuestPing, isRunning, let vm = vmManager?.virtualMachine {
            if let ping = try? await vsockClient.ping(on: vm) {
                guestStatus = ping.value
                lastPingRttMs = ping.rttMilliseconds
            }
        }

        let footprintSample = try? MemoryFootprintProbe.sampleEngineFootprint(
            rootfsURL: isRunning ? activeRootfsURL : nil
        )

        var cagesList: [[String: Any]] = []
        for ep in proxyMux.allEndpoints() {
            var item = (try Self.encodeToJSONObject(ep) as? [String: Any]) ?? [:]
            item["netns_initialized"] = initializedNetnsCages.contains(ep.cageID)
            item["container_running"] = activeContainerCages.contains(ep.cageID)
            if let guestNet = guestNetStatuses[ep.cageID] {
                item["guest_netns_status"] = try Self.encodeToJSONObject(guestNet)
            } else {
                item["guest_netns_status"] = NSNull()
            }
            if let containerSt = guestContainerStatuses[ep.cageID] {
                item["guest_container_status"] = try Self.encodeToJSONObject(containerSt)
            } else {
                item["guest_container_status"] = NSNull()
            }
            if let metrics = proxyMux.metrics(forCage: ep.cageID) {
                item["metrics"] = try Self.encodeToJSONObject(metrics)
            }
            item["workspace_mounts"] = try Self.encodeToJSONObject(sortedWorkspaceEntries(forCage: ep.cageID))
            cagesList.append(item)
        }

        var mockDict: [String: Any] = ["enabled": options.mockProxies]
        if let srvA = mockServerA, let srvB = mockServerB {
            mockDict["cage_a_proxy_url"] = srvA.socks5URLString
            mockDict["cage_b_proxy_url"] = srvB.socks5URLString
            mockDict["proxy_a_metrics"] = try Self.encodeToJSONObject(srvA.metrics())
            mockDict["proxy_b_metrics"] = try Self.encodeToJSONObject(srvB.metrics())
        }

        let balloonMB = vmManager?.currentBalloonTargetMemoryMB()
            ?? vmManager?.targetBalloonMemoryMB
            ?? options.memoryMB

        return [
            "daemon_pid": Int(getpid()),
            "socket_path": options.socketPath,
            "pty_socket_path": options.ptySocketPath,
            "pty_vsock_port": Int(VsockControlClient.defaultPtyPort),
            "active_pty_sessions": ptyBridgeServer?.activeSessionCount ?? 0,
            "total_pty_sessions": ptyBridgeServer?.totalAcceptedSessions ?? 0,
            "engine_dir": activeEngineDir.path,
            "data_disk_path": (isRunning && currentBootIsDisklessPreflight)
                ? NSNull()
                : (activeDataDiskURL?.path ?? NSNull()),
            "diskless_preflight": isRunning && currentBootIsDisklessPreflight,
            "total_vm_boots": totalVmBootsCount,
            "diskless_vm_boots": disklessVmBootsCount,
            "data_disk_attached_vm_boots": dataDiskAttachedVmBootsCount,
            "ephemeral_rootfs_path": ephemeralRootfsTempURL?.path ?? NSNull(),
            "boot_instance_id": (isRunning ? activeBootInstanceID : nil) ?? NSNull(),
            "manifest_image_version": (isRunning ? activeManifestImageVersion : nil) ?? NSNull(),
            "created_new_data_disk": vmManager?.createdNewDataDiskOnBuild ?? false,
            "effective_kernel_cmdline": vmManager?.effectiveKernelCommandLine ?? NSNull(),
            "vm_state": stateDesc,
            "vm_running": isRunning,
            "cold_boot_seconds": lastColdBootSeconds ?? NSNull(),
            "vsock_ping_rtt_ms": lastPingRttMs ?? NSNull(),
            "configured_cpus": vmManager?.configuredCPUCount
                ?? EngineVMConfiguration.clampedHostCPUCount(options.cpuCount),
            "configured_memory_mb": vmManager?.configuredMemorySizeMB ?? options.memoryMB,
            "configured_storage_devices": vmManager?.configuredStorageDeviceCount
                ?? (activeDataDiskURL != nil ? 2 : 1),
            "configured_network_devices": vmManager?.configuredNetworkDeviceCount ?? 0,
            "configured_graphics_devices": vmManager?.configuredGraphicsDeviceCount ?? 0,
            "configured_directory_sharing_devices": vmManager?.configuredDirectorySharingDeviceCount ?? 1,
            "virtiofs_tag": EngineVMManager.workspaceVirtioFSTag,
            "active_virtiofs_share_keys": vmManager?.activeSharedDirectoryKeys() ?? [],
            "balloon_target_mb": balloonMB,
            "phys_footprint": footprintSample.map {
                Self.formatFootprintDict($0, reusableBytes: isRunning ? self.cachedVmReusableBytes : 0)
            } ?? NSNull(),
            "guest_status": try guestStatus.map { try Self.encodeToJSONObject($0) } ?? NSNull(),
            "power_state": [
                "seq": powerEventSeq,
                "suspended": systemSuspended,
                "last_event": lastPowerEvent.map { $0 as Any } ?? NSNull(),
                "last_event_source": lastPowerEventSource.map { $0 as Any } ?? NSNull(),
                "last_event_at": lastPowerEventAt.map { $0 as Any } ?? NSNull(),
                "last_clock_sync": lastClockSyncResult.map { $0 as Any } ?? NSNull()
            ],
            "cages": cagesList,
            "mock_proxies": mockDict
        ]
    }

    private func cleanupEphemeralRootfs() {
        if let tmpURL = ephemeralRootfsTempURL {
            try? FileManager.default.removeItem(at: tmpURL)
            ephemeralRootfsTempURL = nil
        }
    }

    private struct VmmapGuestTag1Sample: Sendable {
        let residentBytes: UInt64
        let dirtyBytes: UInt64
        let reusableBytes: UInt64
    }

    nonisolated private static func sampleVmmapGuestTag1(vzPid: Int32?) async -> VmmapGuestTag1Sample? {
        guard let pid = vzPid, pid > 0 else { return nil }
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: "/usr/bin/vmmap")
                proc.arguments = ["-pages", "-summary", String(pid)]
                let outPipe = Pipe()
                proc.standardOutput = outPipe
                proc.standardError = FileHandle.nullDevice
                proc.standardInput = FileHandle.nullDevice

                do {
                    try proc.run()
                } catch {
                    continuation.resume(returning: nil)
                    return
                }

                let killItem = DispatchWorkItem {
                    if proc.isRunning {
                        proc.terminate()
                    }
                }
                DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 6.0, execute: killItem)

                let data = outPipe.fileHandleForReading.readDataToEndOfFile()
                proc.waitUntilExit()
                killItem.cancel()

                guard proc.terminationStatus == 0,
                      let text = String(data: data, encoding: .utf8)
                else {
                    continuation.resume(returning: nil)
                    return
                }

                let pageSize = UInt64(max(4096, Int(Darwin.getpagesize())))
                for rawLine in text.split(whereSeparator: \.isNewline) {
                    let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
                    guard trimmed.hasPrefix("App-Specific Tag 1") else { continue }
                    let rest = trimmed.dropFirst("App-Specific Tag 1".count)
                    let cols = rest.split(whereSeparator: { $0 == " " || $0 == "\t" })
                    guard cols.count >= 3,
                          let residentPages = UInt64(cols[1]),
                          let dirtyPages = UInt64(cols[2])
                    else {
                        continue
                    }
                    let residentBytes = residentPages * pageSize
                    let dirtyBytes = dirtyPages * pageSize
                    let reusableBytes = residentPages > dirtyPages
                        ? (residentPages - dirtyPages) * pageSize
                        : 0
                    continuation.resume(
                        returning: VmmapGuestTag1Sample(
                            residentBytes: residentBytes,
                            dirtyBytes: dirtyBytes,
                            reusableBytes: reusableBytes
                        )
                    )
                    return
                }
                continuation.resume(returning: nil)
            }
        }
    }

    nonisolated private static func formatFootprintDict(_ sample: HostMemorySample, reusableBytes: UInt64 = 0) -> [String: Any] {
        let deducted = min(sample.vmServicePhysFootprintBytes, reusableBytes)
        let effectiveVmBytes = sample.vmServicePhysFootprintBytes - deducted
        let effectiveTotalBytes = sample.appPhysFootprintBytes + effectiveVmBytes
        return [
            "daemon_phys_footprint_bytes": sample.appPhysFootprintBytes,
            "daemon_phys_footprint_mb": sample.appPhysFootprintMB,
            "vm_service_pid": sample.vmServicePID.map { Int($0) as Any } ?? NSNull(),
            "vm_service_phys_footprint_bytes": effectiveVmBytes,
            "vm_service_phys_footprint_mb": Double(effectiveVmBytes) / (1024.0 * 1024.0),
            "vm_service_reusable_bytes": deducted,
            "vm_service_reusable_mb": Double(deducted) / (1024.0 * 1024.0),
            "total_phys_footprint_bytes": effectiveTotalBytes,
            "total_phys_footprint_mb": Double(effectiveTotalBytes) / (1024.0 * 1024.0),
            "total_resident_mb": sample.totalResidentSizeMB
        ]
    }

    private static func encodeToJSONObject<T: Encodable>(_ value: T) throws -> Any {
        let data = try JSONEncoder().encode(value)
        return try JSONSerialization.jsonObject(with: data, options: [])
    }

    private static func serializeSuccessResponse(id: Any, result: Any) throws -> Data {
        let envelope: [String: Any] = [
            "jsonrpc": "2.0",
            "id": id,
            "ok": true,
            "result": result
        ]
        var data = try JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys])
        data.append(0x0A)
        return data
    }

    private static func serializeErrorResponse(id: Any, code: Int, message: String) -> Data {
        let safeID: Any = JSONSerialization.isValidJSONObject([id]) ? id : NSNull()
        let envelope: [String: Any] = [
            "jsonrpc": "2.0",
            "id": safeID,
            "ok": false,
            "error": [
                "code": code,
                "message": message
            ]
        ]
        var data = (try? JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys]))
            ?? Data("{\"jsonrpc\":\"2.0\",\"id\":null,\"ok\":false,\"error\":{\"code\":-32603,\"message\":\"internal serialization failure\"}}".utf8)
        data.append(0x0A)
        return data
    }

    private static func extractInt(from raw: Any?) -> Int? {
        if let v = raw as? Int { return v }
        if let n = raw as? NSNumber { return n.intValue }
        if let s = raw as? String { return Int(s) }
        return nil
    }

    private static func extractUInt16(from raw: Any?) -> UInt16? {
        guard let v = extractInt(from: raw), (0...65535).contains(v) else { return nil }
        return UInt16(v)
    }

    private static func extractUInt32(from raw: Any?) -> UInt32? {
        if let v = raw as? UInt32 { return v }
        if let v = extractInt(from: raw), v >= 0, v <= Int(UInt32.max) { return UInt32(v) }
        return nil
    }

    private static func extractUInt64(from raw: Any?) -> UInt64? {
        if let v = raw as? UInt64 { return v }
        if let v = raw as? Int, v >= 0 { return UInt64(v) }
        if let n = raw as? NSNumber, n.int64Value >= 0 { return n.uint64Value }
        if let s = raw as? String { return UInt64(s) }
        return nil
    }

    private static func extractInt64(from raw: Any?) -> Int64? {
        if let v = raw as? Int64 { return v }
        if let v = raw as? Int { return Int64(v) }
        if let n = raw as? NSNumber { return n.int64Value }
        if let s = raw as? String { return Int64(s) }
        return nil
    }

    private static func extractDouble(from raw: Any?) -> Double? {
        if let v = raw as? Double { return v }
        if let n = raw as? NSNumber { return n.doubleValue }
        if let s = raw as? String { return Double(s) }
        return nil
    }
}
