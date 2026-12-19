import AppKit
import Darwin
import Foundation

enum UnixSocketServerError: Error, LocalizedError {
    case socketPathTooLong(String, maxBytes: Int)
    case socketPathIsDirectory(String)
    case socketCreationFailed(Int32)
    case bindFailed(String, errno: Int32)
    case chmodFailed(String, errno: Int32)
    case permissionVerificationFailed(String, actualOctal: String)
    case listenFailed(Int32)

    var errorDescription: String? {
        switch self {
        case .socketPathTooLong(let path, let maxBytes):
            return "Unix Domain Socket path '\(path)' exceeds \(maxBytes)-byte sun_path limit"
        case .socketPathIsDirectory(let path):
            return "Unix Domain Socket path '\(path)' is an existing directory"
        case .socketCreationFailed(let code):
            return "socket(AF_UNIX, SOCK_STREAM) failed errno=\(code)"
        case .bindFailed(let path, let code):
            return "bind(\(path)) failed errno=\(code) (\(String(cString: strerror(code))))"
        case .chmodFailed(let path, let code):
            return "chmod(\(path), 0600) failed errno=\(code)"
        case .permissionVerificationFailed(let path, let actual):
            return "Unix Domain Socket '\(path)' permissions \(actual) != expected 0600"
        case .listenFailed(let code):
            return "listen(AF_UNIX) failed errno=\(code)"
        }
    }
}

private final class ClientWriteChannel: @unchecked Sendable {
    private let lock = NSLock()
    private var fd: Int32
    private var closed = false

    init(fd: Int32) {
        self.fd = fd
    }

    func send(_ data: Data) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !closed, fd >= 0 else { return false }

        return data.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return true }
            var offset = 0
            while offset < rawBuf.count {
                let n = Darwin.write(fd, base.advanced(by: offset), rawBuf.count - offset)
                if n < 0 {
                    if errno == EINTR { continue }
                    return false
                }
                if n == 0 {
                    return false
                }
                offset += n
            }
            return true
        }
    }

    func shutdownAndClose() {
        lock.lock()
        let current = fd
        fd = -1
        let alreadyClosed = closed
        closed = true
        lock.unlock()

        if !alreadyClosed && current >= 0 {
            _ = Darwin.shutdown(current, SHUT_RDWR)
            Darwin.close(current)
        }
    }
}

/// Line-delimited JSON-RPC 2.0 server over an owner-only (`0600`) local Unix Domain Socket.
final class UnixSocketRPCServer: @unchecked Sendable {
    let socketPath: String
    private let controller: EngineHostController
    private let onRequestShutdown: @Sendable () -> Void

    private let lock = NSLock()
    private var listenFD: Int32 = -1
    private var running: Bool = false
    private var activeClients: [UInt64: ClientWriteChannel] = [:]
    private var nextClientID: UInt64 = 1

    init(
        socketPath: String,
        controller: EngineHostController,
        onRequestShutdown: @escaping @Sendable () -> Void
    ) {
        self.socketPath = socketPath
        self.controller = controller
        self.onRequestShutdown = onRequestShutdown
    }

    func start() throws {
        var sunAddr = sockaddr_un()
        let maxPathBytes = MemoryLayout.size(ofValue: sunAddr.sun_path) - 1
        let pathUTF8 = Array(socketPath.utf8)
        guard !pathUTF8.isEmpty, pathUTF8.count <= maxPathBytes else {
            throw UnixSocketServerError.socketPathTooLong(socketPath, maxBytes: maxPathBytes)
        }

        let socketURL = URL(fileURLWithPath: socketPath)
        let parentURL = socketURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(
            at: parentURL,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )

        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: socketPath, isDirectory: &isDir) {
            if isDir.boolValue {
                throw UnixSocketServerError.socketPathIsDirectory(socketPath)
            }
            _ = Darwin.unlink(socketPath)
        }

        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw UnixSocketServerError.socketCreationFailed(errno)
        }

        var yes: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

        sunAddr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        sunAddr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &sunAddr.sun_path) { rawPathBuf in
            rawPathBuf.initializeMemory(as: UInt8.self, repeating: 0)
            for (idx, byte) in pathUTF8.enumerated() {
                rawPathBuf[idx] = byte
            }
        }

        // Enforce 0600 atomically from creation via umask(0177) + explicit chmod(0600)
        let previousUmask = Darwin.umask(0o177)
        let bindRC = withUnsafePointer(to: &sunAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        let bindErrno = errno
        _ = Darwin.umask(previousUmask)

        guard bindRC == 0 else {
            Darwin.close(fd)
            throw UnixSocketServerError.bindFailed(socketPath, errno: bindErrno)
        }

        guard Darwin.chmod(socketPath, mode_t(0o600)) == 0 else {
            let err = errno
            Darwin.close(fd)
            _ = Darwin.unlink(socketPath)
            throw UnixSocketServerError.chmodFailed(socketPath, errno: err)
        }

        var st = Darwin.stat()
        guard Darwin.lstat(socketPath, &st) == 0 else {
            let err = errno
            Darwin.close(fd)
            _ = Darwin.unlink(socketPath)
            throw UnixSocketServerError.chmodFailed(socketPath, errno: err)
        }
        let modePerm = Int(st.st_mode & 0o777)
        guard modePerm == 0o600 else {
            Darwin.close(fd)
            _ = Darwin.unlink(socketPath)
            throw UnixSocketServerError.permissionVerificationFailed(
                socketPath,
                actualOctal: String(format: "0%o", modePerm)
            )
        }

        guard Darwin.listen(fd, 128) == 0 else {
            let err = errno
            Darwin.close(fd)
            _ = Darwin.unlink(socketPath)
            throw UnixSocketServerError.listenFailed(err)
        }

        lock.lock()
        self.listenFD = fd
        self.running = true
        lock.unlock()

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.acceptLoop(serverFD: fd)
        }
    }

    func stopAndCleanupSocketFile() {
        lock.lock()
        let wasRunning = running
        running = false
        let serverFD = listenFD
        listenFD = -1
        let clients = Array(activeClients.values)
        activeClients.removeAll()
        lock.unlock()

        if serverFD >= 0 {
            _ = Darwin.shutdown(serverFD, SHUT_RDWR)
            Darwin.close(serverFD)
        }
        for client in clients {
            client.shutdownAndClose()
        }
        if wasRunning || FileManager.default.fileExists(atPath: socketPath) {
            _ = Darwin.unlink(socketPath)
        }
    }

    func broadcastNotification(method: String, params: [String: Any]) {
        let envelope: [String: Any] = [
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        ]
        guard var data = try? JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys]) else {
            return
        }
        data.append(0x0A)

        lock.lock()
        let clients = Array(activeClients.values)
        lock.unlock()

        for client in clients {
            _ = client.send(data)
        }
    }

    private func acceptLoop(serverFD: Int32) {
        while true {
            var clientAddr = sockaddr_un()
            var clientLen = socklen_t(MemoryLayout<sockaddr_un>.size)
            let clientFD = withUnsafeMutablePointer(to: &clientAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.accept(serverFD, saPtr, &clientLen)
                }
            }
            if clientFD < 0 {
                if errno == EINTR { continue }
                break
            }

            var yes: Int32 = 1
            _ = Darwin.setsockopt(clientFD, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

            lock.lock()
            if !running {
                lock.unlock()
                Darwin.close(clientFD)
                break
            }
            let clientID = nextClientID
            nextClientID += 1
            let writer = ClientWriteChannel(fd: clientFD)
            activeClients[clientID] = writer
            lock.unlock()

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.serveClient(clientID: clientID, readFD: clientFD, writer: writer)
            }
        }
    }

    private func serveClient(clientID: UInt64, readFD: Int32, writer: ClientWriteChannel) {
        let inflightGroup = DispatchGroup()
        var lineBuffer = Data()
        lineBuffer.reserveCapacity(4096)
        var readChunk = [UInt8](repeating: 0, count: 65536)
        let maxLineBytes = 16 * 1024 * 1024

        readLoop: while true {
            let n = readChunk.withUnsafeMutableBytes { rawBuf in
                Darwin.read(readFD, rawBuf.baseAddress!, rawBuf.count)
            }
            if n < 0 {
                if errno == EINTR { continue }
                break
            }
            if n == 0 {
                break
            }

            lineBuffer.append(contentsOf: readChunk[0..<n])

            while let newlineIdx = lineBuffer.firstIndex(of: 0x0A) {
                if lineBuffer.distance(from: lineBuffer.startIndex, to: newlineIdx) > maxLineBytes {
                    break readLoop
                }
                let rawLine = Data(lineBuffer[lineBuffer.startIndex..<newlineIdx])
                lineBuffer.removeSubrange(lineBuffer.startIndex...newlineIdx)

                let trimmedCheck = String(data: rawLine, encoding: .utf8)?
                    .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if trimmedCheck.isEmpty {
                    continue
                }

                inflightGroup.enter()
                let controllerRef = self.controller
                let shutdownCallback = self.onRequestShutdown
                Task {
                    let (respData, shouldShutdown) = await controllerRef.handleRequestLine(rawLine)
                    _ = writer.send(respData)
                    inflightGroup.leave()
                    if shouldShutdown {
                        shutdownCallback()
                    }
                }
            }

            if lineBuffer.count > maxLineBytes {
                break
            }
        }

        inflightGroup.wait()
        lock.lock()
        activeClients.removeValue(forKey: clientID)
        lock.unlock()
        writer.shutdownAndClose()
    }
}

@MainActor
private final class DaemonLifecycleCoordinator {
    static var shared: DaemonLifecycleCoordinator?

    private let controller: EngineHostController
    private var server: UnixSocketRPCServer?
    private var ptyBridgeServer: UnixSocketPtyBridgeServer?
    private var sigintSource: DispatchSourceSignal?
    private var sigtermSource: DispatchSourceSignal?
    private var willSleepObserver: NSObjectProtocol?
    private var didWakeObserver: NSObjectProtocol?
    private var isShuttingDown = false

    init(options: EngineHostOptions) throws {
        self.controller = try EngineHostController(options: options)
    }

    func start() throws {
        let ptyServer = UnixSocketPtyBridgeServer(
            socketPath: controller.options.ptySocketPath,
            dialGuestPtyVsock: { [weak controller] in
                guard let controller else {
                    throw EngineHostRPCError.engineStateError("EngineHostController has shut down")
                }
                return try await controller.openGuestPtyVsockConnection()
            }
        )
        try ptyServer.start()
        self.ptyBridgeServer = ptyServer
        controller.ptyBridgeServer = ptyServer

        do {
            let rpcServer = UnixSocketRPCServer(
                socketPath: controller.options.socketPath,
                controller: controller,
                onRequestShutdown: {
                    Task { @MainActor in
                        await DaemonLifecycleCoordinator.shared?.initiateGracefulShutdown(reason: "daemon.shutdown RPC")
                    }
                }
            )
            try rpcServer.start()
            self.server = rpcServer
            controller.rpcNotificationBroadcaster = { [weak rpcServer] method, params in
                rpcServer?.broadcastNotification(method: method, params: params)
            }
        } catch {
            ptyServer.stopAndCleanupSocketFile()
            self.ptyBridgeServer = nil
            throw error
        }

        installSignalHandlers()
        installWorkspacePowerObservers()

        fputs(
            "[gulugulu-engine-host] Ready (PID=\(getpid()), socket=\(controller.options.socketPath) [0600], ptySocket=\(controller.options.ptySocketPath) [0600], engineDir=\(controller.options.engineDir.path))\n",
            stderr
        )
    }

    private func installSignalHandlers() {
        Darwin.signal(SIGPIPE, SIG_IGN)
        Darwin.signal(SIGINT, SIG_IGN)
        Darwin.signal(SIGTERM, SIG_IGN)

        let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        intSrc.setEventHandler { [weak self] in
            guard let self else { return }
            Task { @MainActor in
                await self.initiateGracefulShutdown(reason: "SIGINT")
            }
        }
        intSrc.resume()
        self.sigintSource = intSrc

        let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termSrc.setEventHandler { [weak self] in
            guard let self else { return }
            Task { @MainActor in
                await self.initiateGracefulShutdown(reason: "SIGTERM")
            }
        }
        termSrc.resume()
        self.sigtermSource = termSrc
    }

    private func installWorkspacePowerObservers() {
        let wsCenter = NSWorkspace.shared.notificationCenter
        self.willSleepObserver = wsCenter.addObserver(
            forName: NSWorkspace.willSleepNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, !self.isShuttingDown else { return }
                await self.controller.handleSystemPowerNotification(
                    event: "suspend",
                    source: "nsworkspace"
                )
            }
        }

        self.didWakeObserver = wsCenter.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, !self.isShuttingDown else { return }
                await self.controller.handleSystemPowerNotification(
                    event: "resume",
                    source: "nsworkspace"
                )
            }
        }
    }

    func initiateGracefulShutdown(reason: String) async {
        guard !isShuttingDown else { return }
        isShuttingDown = true

        let wsCenter = NSWorkspace.shared.notificationCenter
        if let obs = willSleepObserver {
            wsCenter.removeObserver(obs)
            willSleepObserver = nil
        }
        if let obs = didWakeObserver {
            wsCenter.removeObserver(obs)
            didWakeObserver = nil
        }

        fputs("[gulugulu-engine-host] Shutting down (\(reason))...\n", stderr)
        ptyBridgeServer?.stopAndCleanupSocketFile()
        server?.stopAndCleanupSocketFile()
        await controller.gracefulShutdown()
        fputs("[gulugulu-engine-host] Clean exit complete.\n", stderr)
        Darwin.exit(0)
    }
}

@main
enum GuluguluEngineHostMain {
    static func main() {
        let options: EngineHostOptions
        do {
            options = try EngineHostOptions.parse(arguments: CommandLine.arguments)
        } catch {
            fputs("ERROR: \(error.localizedDescription)\n\n\(EngineHostOptions.usageText)\n", stderr)
            Darwin.exit(2)
        }

        if options.showHelp {
            print(EngineHostOptions.usageText)
            Darwin.exit(0)
        }

        Task { @MainActor in
            do {
                let coordinator = try DaemonLifecycleCoordinator(options: options)
                DaemonLifecycleCoordinator.shared = coordinator
                try coordinator.start()
            } catch {
                fputs("FATAL: \(error.localizedDescription)\n", stderr)
                Darwin.exit(1)
            }
        }

        RunLoop.main.run()
    }
}
