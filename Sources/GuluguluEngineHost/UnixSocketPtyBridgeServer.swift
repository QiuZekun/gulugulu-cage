import Darwin
import Foundation
import GuluguluCore
@preconcurrency import Virtualization

final class PtyVsockConnectionBox: @unchecked Sendable {
    let connection: VZVirtioSocketConnection
    init(_ connection: VZVirtioSocketConnection) {
        self.connection = connection
    }
}

private final class DedicatedPtyPosixThreadBox: @unchecked Sendable {
    let name: String
    let body: @Sendable () -> Void

    init(name: String, body: @escaping @Sendable () -> Void) {
        self.name = name
        self.body = body
    }
}

private func guluguluPtyThreadTrampoline(_ rawPtr: UnsafeMutableRawPointer) -> UnsafeMutableRawPointer? {
    let box = Unmanaged<DedicatedPtyPosixThreadBox>.fromOpaque(rawPtr).takeRetainedValue()
    if !box.name.isEmpty {
        _ = box.name.withCString { Darwin.pthread_setname_np($0) }
    }
    autoreleasepool {
        box.body()
    }
    return nil
}

private func spawnDedicatedPtyPosixThread(
    name: String,
    stackSize: Int = 512 * 1024,
    qos: qos_class_t = QOS_CLASS_USER_INITIATED,
    _ body: @escaping @Sendable () -> Void
) {
    var attr = pthread_attr_t()
    Darwin.pthread_attr_init(&attr)
    defer { Darwin.pthread_attr_destroy(&attr) }

    _ = Darwin.pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED)
    let minStack = max(Int(PTHREAD_STACK_MIN), 65536)
    let alignedStack = max(minStack, (stackSize + 16383) & ~16383)
    _ = Darwin.pthread_attr_setstacksize(&attr, alignedStack)
    _ = Darwin.pthread_attr_set_qos_class_np(&attr, qos, 0)

    let box = DedicatedPtyPosixThreadBox(name: name, body: body)
    let opaque = Unmanaged.passRetained(box).toOpaque()
    var tid: pthread_t?
    let rc = Darwin.pthread_create(&tid, &attr, guluguluPtyThreadTrampoline, opaque)
    if rc != 0 {
        _ = Unmanaged<DedicatedPtyPosixThreadBox>.fromOpaque(opaque).takeRetainedValue()
        let fallback = Thread {
            if !name.isEmpty {
                _ = name.withCString { Darwin.pthread_setname_np($0) }
            }
            body()
        }
        fallback.qualityOfService = .userInitiated
        fallback.stackSize = alignedStack
        fallback.start()
    }
}

private struct PtyByteQueue {
    private var storage: [UInt8] = []
    private var head: Int = 0

    var count: Int { storage.count - head }
    var isEmpty: Bool { head >= storage.count }

    mutating func append(_ ptr: UnsafePointer<UInt8>, count: Int) {
        guard count > 0 else { return }
        compactIfNeeded()
        storage.append(contentsOf: UnsafeBufferPointer(start: ptr, count: count))
    }

    mutating func append(_ bytes: [UInt8]) {
        guard !bytes.isEmpty else { return }
        compactIfNeeded()
        storage.append(contentsOf: bytes)
    }

    mutating func consume(_ n: Int) {
        guard n > 0 else { return }
        head = min(storage.count, head + n)
        if head >= storage.count {
            head = 0
            if storage.capacity > 32768 {
                storage = []
            } else {
                storage.removeAll(keepingCapacity: true)
            }
        }
    }

    mutating func clearAndRelease() {
        head = 0
        storage = []
    }

    func withUnreadUnsafeBytes<R>(_ body: (UnsafePointer<UInt8>, Int) -> R) -> R {
        let unread = storage.count - head
        return storage.withUnsafeBufferPointer { buf in
            let base = buf.baseAddress!.advanced(by: head)
            return body(base, unread)
        }
    }

    private mutating func compactIfNeeded() {
        if head > 0 && (head >= 16384 || head * 2 >= storage.count) {
            storage.removeFirst(head)
            head = 0
        }
    }
}

private func configureNonBlockingStreamFD(_ fd: Int32) {
    let flags = Darwin.fcntl(fd, F_GETFL, 0)
    if flags >= 0 && (flags & O_NONBLOCK) == 0 {
        _ = Darwin.fcntl(fd, F_SETFL, flags | O_NONBLOCK)
    }
    var yes: Int32 = 1
    _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
}

/// Pure non-blocking `kqueue` (`kevent64`) bidirectional PTY stream bridge over an owner-only (`0600`)
/// local Unix Domain Socket (`pty.sock` <-> Guest `AF_VSOCK:5001`).
///
/// Runs all stream I/O on a single dedicated POSIX thread with zero `DispatchQueue.global` usage,
/// preventing GCD thread-pool starvation regardless of concurrent open terminal tabs or throughput.
final class UnixSocketPtyBridgeServer: @unchecked Sendable {
    private static let wakeupIdent: UInt64 = 0x5054_595F_5741_4B45
    private static let timerIdent: UInt64 = 0x5054_595F_5449_4D52
    private static let highWaterBytes: Int = 524_288
    private static let lowWaterBytes: Int = 131_072

    private enum FDOwner {
        case listener
        case client(UInt64)
        case vsock(UInt64)
    }

    private struct FDFilterState {
        var readAdded = false
        var readEnabled = false
        var writeAdded = false
        var writeEnabled = false
    }

    private final class PtyBridgeSession {
        let sessionID: UInt64
        var clientFD: Int32
        var vsockFD: Int32 = -1
        var vsockBox: PtyVsockConnectionBox?
        var dialingVsock: Bool = true
        var clientReadEOF: Bool = false
        var vsockReadEOF: Bool = false
        var clientShutdownWriteSent: Bool = false
        var vsockShutdownWriteSent: Bool = false
        var halfCloseDeadline: ContinuousClock.Instant?
        var clientToVsockBuf = PtyByteQueue()
        var vsockToClientBuf = PtyByteQueue()

        init(sessionID: UInt64, clientFD: Int32) {
            self.sessionID = sessionID
            self.clientFD = clientFD
        }
    }

    private enum Command: Sendable {
        case attachVsock(sessionID: UInt64, vsockFD: Int32, box: PtyVsockConnectionBox)
        case failVsockDial(sessionID: UInt64, message: String)
        case severAll(done: DispatchSemaphore?)
        case stop(done: DispatchSemaphore?)
    }

    let socketPath: String
    private let dialGuestPtyVsock: @Sendable () async throws -> PtyVsockConnectionBox

    private let kq: Int32
    private let cmdLock = NSLock()
    private var pendingCommands: [Command] = []
    private var wakeupArmed = false
    private var running = false
    private var activeCountSnapshot: Int = 0
    private var totalAcceptedSnapshot: Int = 0

    // Confined exclusively to the dedicated `gulugulu.pty.kqueue` thread once started:
    private var listenFD: Int32 = -1
    private var shouldExitLoop = false
    private var nextSessionID: UInt64 = 1
    private var sessions: [UInt64: PtyBridgeSession] = [:]
    private var fdOwners: [Int32: FDOwner] = [:]
    private var fdFilters: [Int32: FDFilterState] = [:]
    private var pendingChanges: [kevent64_s] = []
    private var scratchBuffer = [UInt8](repeating: 0, count: 65536)

    init(
        socketPath: String,
        dialGuestPtyVsock: @escaping @Sendable () async throws -> PtyVsockConnectionBox
    ) {
        self.socketPath = socketPath
        self.dialGuestPtyVsock = dialGuestPtyVsock

        let created = Darwin.kqueue()
        precondition(created >= 0, "kqueue() failed in UnixSocketPtyBridgeServer errno=\(errno)")
        self.kq = created

        var initEvents: [kevent64_s] = [
            kevent64_s(
                ident: Self.wakeupIdent,
                filter: Int16(EVFILT_USER),
                flags: UInt16(EV_ADD | EV_CLEAR),
                fflags: 0,
                data: 0,
                udata: 0,
                ext: (0, 0)
            ),
            kevent64_s(
                ident: Self.timerIdent,
                filter: Int16(EVFILT_TIMER),
                flags: UInt16(EV_ADD | EV_ENABLE),
                fflags: 0,
                data: 200,
                udata: 0,
                ext: (0, 0)
            )
        ]
        _ = initEvents.withUnsafeMutableBufferPointer { buf in
            Darwin.kevent64(created, buf.baseAddress, Int32(buf.count), nil, 0, 0, nil)
        }
    }

    var activeSessionCount: Int {
        cmdLock.lock()
        defer { cmdLock.unlock() }
        return activeCountSnapshot
    }

    var totalAcceptedSessions: Int {
        cmdLock.lock()
        defer { cmdLock.unlock() }
        return totalAcceptedSnapshot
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
        configureNonBlockingStreamFD(fd)

        sunAddr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        sunAddr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &sunAddr.sun_path) { rawPathBuf in
            rawPathBuf.initializeMemory(as: UInt8.self, repeating: 0)
            for (idx, byte) in pathUTF8.enumerated() {
                rawPathBuf[idx] = byte
            }
        }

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

        self.listenFD = fd
        self.fdOwners[fd] = .listener
        setFDFilter(fd: fd, isRead: true, enabled: true)

        cmdLock.lock()
        self.running = true
        cmdLock.unlock()

        spawnDedicatedPtyPosixThread(name: "gulugulu.pty.kqueue") { [weak self] in
            self?.eventLoop()
        }
    }

    func severAllActiveSessions() {
        cmdLock.lock()
        let isRunning = running
        cmdLock.unlock()
        guard isRunning else { return }

        let done = DispatchSemaphore(value: 0)
        enqueue(.severAll(done: done))
        _ = done.wait(timeout: .now() + 2.0)
    }

    func stopAndCleanupSocketFile() {
        cmdLock.lock()
        let wasRunning = running
        running = false
        cmdLock.unlock()

        if wasRunning {
            let done = DispatchSemaphore(value: 0)
            enqueue(.stop(done: done))
            _ = done.wait(timeout: .now() + 2.0)
        }

        if wasRunning || FileManager.default.fileExists(atPath: socketPath) {
            _ = Darwin.unlink(socketPath)
        }
    }

    private func enqueue(_ command: Command) {
        var shouldTrigger = false
        cmdLock.lock()
        pendingCommands.append(command)
        if !wakeupArmed {
            wakeupArmed = true
            shouldTrigger = true
        }
        cmdLock.unlock()

        if shouldTrigger && kq >= 0 {
            var trig = kevent64_s(
                ident: Self.wakeupIdent,
                filter: Int16(EVFILT_USER),
                flags: 0,
                fflags: UInt32(NOTE_TRIGGER),
                data: 0,
                udata: 0,
                ext: (0, 0)
            )
            _ = Darwin.kevent64(kq, &trig, 1, nil, 0, 0, nil)
        }
    }

    private func updateMetricsSnapshot(acceptedDelta: Int = 0) {
        let currentActive = sessions.count
        cmdLock.lock()
        activeCountSnapshot = currentActive
        if acceptedDelta > 0 {
            totalAcceptedSnapshot += acceptedDelta
        }
        cmdLock.unlock()
    }

    // MARK: - Core Non-Blocking `kevent64` Loop

    private func eventLoop() {
        var eventBuf = [kevent64_s](
            repeating: kevent64_s(ident: 0, filter: 0, flags: 0, fflags: 0, data: 0, udata: 0, ext: (0, 0)),
            count: 128
        )

        while !shouldExitLoop {
            drainPendingCommands()
            if shouldExitLoop { break }

            let nEvents: Int32 = pendingChanges.withUnsafeBufferPointer { chgBuf in
                eventBuf.withUnsafeMutableBufferPointer { evBuf in
                    Darwin.kevent64(
                        kq,
                        chgBuf.isEmpty ? nil : chgBuf.baseAddress,
                        Int32(chgBuf.count),
                        evBuf.baseAddress,
                        Int32(evBuf.count),
                        0,
                        nil
                    )
                }
            }
            pendingChanges.removeAll(keepingCapacity: true)

            if nEvents < 0 {
                if errno == EINTR { continue }
                break
            }
            if nEvents == 0 {
                continue
            }

            for idx in 0..<Int(nEvents) {
                let ev = eventBuf[idx]
                if (ev.flags & UInt16(EV_ERROR)) != 0 {
                    continue
                }
                if ev.filter == Int16(EVFILT_USER) && ev.ident == Self.wakeupIdent {
                    drainPendingCommands()
                    continue
                }
                if ev.filter == Int16(EVFILT_TIMER) && ev.ident == Self.timerIdent {
                    sweepExpiredHalfCloseSessions()
                    continue
                }

                let fd = Int32(ev.ident)
                guard let owner = fdOwners[fd] else { continue }

                switch owner {
                case .listener:
                    acceptPendingClients()

                case .client(let sid):
                    guard let sess = sessions[sid] else { continue }
                    handleSocketEvent(session: sess, ev: ev, isClientSide: true)

                case .vsock(let sid):
                    guard let sess = sessions[sid] else { continue }
                    handleSocketEvent(session: sess, ev: ev, isClientSide: false)
                }
            }
        }

        if listenFD >= 0 {
            Darwin.close(listenFD)
            listenFD = -1
        }
        for sess in Array(sessions.values) {
            closeSession(sess)
        }
        Darwin.close(kq)
    }

    private func drainPendingCommands() {
        while true {
            cmdLock.lock()
            if pendingCommands.isEmpty {
                wakeupArmed = false
                cmdLock.unlock()
                return
            }
            let batch = pendingCommands
            pendingCommands.removeAll(keepingCapacity: true)
            wakeupArmed = false
            cmdLock.unlock()

            for cmd in batch {
                switch cmd {
                case .attachVsock(let sessionID, let vsockFD, let box):
                    guard let sess = sessions[sessionID], sess.dialingVsock else {
                        Darwin.close(vsockFD)
                        box.connection.close()
                        continue
                    }
                    sess.dialingVsock = false
                    sess.vsockFD = vsockFD
                    sess.vsockBox = box
                    fdOwners[vsockFD] = .vsock(sessionID)
                    setFDFilter(fd: vsockFD, isRead: true, enabled: true)

                    if !sess.clientToVsockBuf.isEmpty {
                        if !flushQueue(&sess.clientToVsockBuf, to: vsockFD) {
                            closeSession(sess)
                            continue
                        }
                    }
                    syncFiltersAndLifecycle(session: sess)

                case .failVsockDial(let sessionID, let message):
                    guard let sess = sessions[sessionID] else { continue }
                    sess.dialingVsock = false
                    sess.vsockReadEOF = true
                    sess.clientReadEOF = true
                    let payloadObj: [String: Any] = ["ok": false, "error": message]
                    if let jsonData = try? JSONSerialization.data(withJSONObject: payloadObj, options: []) {
                        sess.vsockToClientBuf.append(Array(jsonData))
                        sess.vsockToClientBuf.append([0x0A])
                    }
                    if sess.clientFD >= 0 {
                        _ = flushQueue(&sess.vsockToClientBuf, to: sess.clientFD)
                    }
                    if sess.vsockToClientBuf.isEmpty {
                        closeSession(sess)
                    } else {
                        sess.halfCloseDeadline = ContinuousClock.now.advanced(by: .seconds(1))
                        syncFiltersAndLifecycle(session: sess)
                    }

                case .severAll(let done):
                    for sess in Array(sessions.values) {
                        closeSession(sess)
                    }
                    done?.signal()

                case .stop(let done):
                    if listenFD >= 0 {
                        unregisterFD(listenFD)
                        _ = Darwin.shutdown(listenFD, SHUT_RDWR)
                        Darwin.close(listenFD)
                        listenFD = -1
                    }
                    for sess in Array(sessions.values) {
                        closeSession(sess)
                    }
                    shouldExitLoop = true
                    done?.signal()
                }
            }
        }
    }

    private func acceptPendingClients() {
        guard listenFD >= 0 else { return }
        while true {
            var clientAddr = sockaddr_un()
            var clientLen = socklen_t(MemoryLayout<sockaddr_un>.size)
            let clientFD = withUnsafeMutablePointer(to: &clientAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.accept(listenFD, saPtr, &clientLen)
                }
            }
            if clientFD < 0 {
                let err = errno
                if err == EINTR { continue }
                break
            }

            configureNonBlockingStreamFD(clientFD)
            let sid = nextSessionID
            nextSessionID += 1

            let sess = PtyBridgeSession(sessionID: sid, clientFD: clientFD)
            sessions[sid] = sess
            fdOwners[clientFD] = .client(sid)
            setFDFilter(fd: clientFD, isRead: true, enabled: true)
            updateMetricsSnapshot(acceptedDelta: 1)

            let dialer = self.dialGuestPtyVsock
            Task { [weak self] in
                do {
                    let box = try await dialer()
                    let dupFD = Darwin.dup(box.connection.fileDescriptor)
                    guard dupFD >= 0 else {
                        let dupErr = errno
                        box.connection.close()
                        self?.enqueue(.failVsockDial(sessionID: sid, message: "dup(vsock) failed errno=\(dupErr)"))
                        return
                    }
                    configureNonBlockingStreamFD(dupFD)
                    if let self {
                        self.enqueue(.attachVsock(sessionID: sid, vsockFD: dupFD, box: box))
                    } else {
                        Darwin.close(dupFD)
                        box.connection.close()
                    }
                } catch {
                    self?.enqueue(.failVsockDial(sessionID: sid, message: error.localizedDescription))
                }
            }
        }
    }

    private func handleSocketEvent(session: PtyBridgeSession, ev: kevent64_s, isClientSide: Bool) {
        let srcFD = isClientSide ? session.clientFD : session.vsockFD
        guard srcFD >= 0 else { return }

        if ev.filter == Int16(EVFILT_WRITE) {
            let ok: Bool
            if isClientSide {
                ok = flushQueue(&session.vsockToClientBuf, to: srcFD)
                if !ok {
                    // Client disconnected while draining vsock->client buffer
                    closeSession(session)
                    return
                }
            } else {
                ok = flushQueue(&session.clientToVsockBuf, to: srcFD)
                if !ok {
                    session.vsockShutdownWriteSent = true
                    session.clientToVsockBuf.clearAndRelease()
                }
            }
        }

        if ev.filter == Int16(EVFILT_READ) {
            pumpReadable(session: session, fromClientSide: isClientSide, evFlags: ev.flags)
            if sessions[session.sessionID] == nil {
                return
            }
        }

        syncFiltersAndLifecycle(session: session)
    }

    private func pumpReadable(session: PtyBridgeSession, fromClientSide: Bool, evFlags: UInt16) {
        let readFD = fromClientSide ? session.clientFD : session.vsockFD
        let writeFD = fromClientSide ? session.vsockFD : session.clientFD
        guard readFD >= 0 else { return }

        var hitEOF = false
        for _ in 0..<6 {
            let currentBuffered = fromClientSide
                ? session.clientToVsockBuf.count
                : session.vsockToClientBuf.count
            if currentBuffered >= Self.highWaterBytes {
                break
            }

            let n = scratchBuffer.withUnsafeMutableBytes { rawBuf in
                Darwin.read(readFD, rawBuf.baseAddress!, rawBuf.count)
            }
            if n > 0 {
                if fromClientSide {
                    if writeFD >= 0 && session.clientToVsockBuf.isEmpty && !session.vsockShutdownWriteSent {
                        let written = writeImmediate(fd: writeFD, count: n)
                        if written < 0 {
                            session.vsockShutdownWriteSent = true
                        } else if written < n {
                            scratchBuffer.withUnsafeBufferPointer { ptr in
                                session.clientToVsockBuf.append(ptr.baseAddress!.advanced(by: written), count: n - written)
                            }
                        }
                    } else if !session.vsockShutdownWriteSent {
                        scratchBuffer.withUnsafeBufferPointer { ptr in
                            session.clientToVsockBuf.append(ptr.baseAddress!, count: n)
                        }
                    }
                } else {
                    if writeFD >= 0 && session.vsockToClientBuf.isEmpty && !session.clientShutdownWriteSent {
                        let written = writeImmediate(fd: writeFD, count: n)
                        if written < 0 {
                            closeSession(session)
                            return
                        } else if written < n {
                            scratchBuffer.withUnsafeBufferPointer { ptr in
                                session.vsockToClientBuf.append(ptr.baseAddress!.advanced(by: written), count: n - written)
                            }
                        }
                    } else if !session.clientShutdownWriteSent {
                        scratchBuffer.withUnsafeBufferPointer { ptr in
                            session.vsockToClientBuf.append(ptr.baseAddress!, count: n)
                        }
                    }
                }
            } else if n == 0 {
                hitEOF = true
                break
            } else {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK {
                    if (evFlags & UInt16(EV_EOF)) != 0 {
                        hitEOF = true
                    }
                    break
                }
                hitEOF = true
                break
            }
        }

        if hitEOF {
            if fromClientSide {
                session.clientReadEOF = true
            } else {
                session.vsockReadEOF = true
            }
        }
    }

    private func writeImmediate(fd: Int32, count: Int) -> Int {
        var offset = 0
        while offset < count {
            let n = scratchBuffer.withUnsafeBytes { rawBuf in
                Darwin.write(fd, rawBuf.baseAddress!.advanced(by: offset), count - offset)
            }
            if n > 0 {
                offset += n
            } else if n < 0 {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK {
                    return offset
                }
                return -1
            } else {
                break
            }
        }
        return offset
    }

    private func flushQueue(_ queue: inout PtyByteQueue, to fd: Int32) -> Bool {
        guard fd >= 0 else { return false }
        while !queue.isEmpty {
            let result: Int = queue.withUnreadUnsafeBytes { ptr, len in
                Darwin.write(fd, ptr, len)
            }
            if result > 0 {
                queue.consume(result)
            } else if result < 0 {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK {
                    return true
                }
                return false
            } else {
                return true
            }
        }
        return true
    }

    private func syncFiltersAndLifecycle(session: PtyBridgeSession) {
        guard sessions[session.sessionID] != nil else { return }

        // Propagate client -> vsock half-close once clientToVsockBuf has fully flushed
        if session.clientReadEOF && !session.dialingVsock && session.clientToVsockBuf.isEmpty {
            if session.vsockFD >= 0 && !session.vsockShutdownWriteSent {
                session.vsockShutdownWriteSent = true
                _ = Darwin.shutdown(session.vsockFD, SHUT_WR)
            }
            if session.halfCloseDeadline == nil {
                session.halfCloseDeadline = ContinuousClock.now.advanced(by: .milliseconds(500))
            }
        }

        // Propagate vsock -> client half-close once vsockToClientBuf (including 0x03 EXIT!) has fully flushed
        if session.vsockReadEOF && session.vsockToClientBuf.isEmpty {
            if session.clientFD >= 0 && !session.clientShutdownWriteSent {
                session.clientShutdownWriteSent = true
                _ = Darwin.shutdown(session.clientFD, SHUT_WR)
            }
            // Once Guest PTY stream closes and all EXIT/DATA bytes are flushed to client, close session cleanly
            closeSession(session)
            return
        }

        if session.clientReadEOF && session.vsockReadEOF &&
            session.clientToVsockBuf.isEmpty && session.vsockToClientBuf.isEmpty {
            closeSession(session)
            return
        }

        if session.clientFD >= 0 {
            let shouldReadClient = !session.clientReadEOF && session.clientToVsockBuf.count < Self.highWaterBytes
            let shouldWriteClient = !session.vsockToClientBuf.isEmpty && !session.clientShutdownWriteSent
            setFDFilter(fd: session.clientFD, isRead: true, enabled: shouldReadClient)
            setFDFilter(fd: session.clientFD, isRead: false, enabled: shouldWriteClient)
        }

        if session.vsockFD >= 0 {
            let shouldReadVsock = !session.vsockReadEOF && session.vsockToClientBuf.count < Self.highWaterBytes
            let shouldWriteVsock = !session.clientToVsockBuf.isEmpty && !session.vsockShutdownWriteSent
            setFDFilter(fd: session.vsockFD, isRead: true, enabled: shouldReadVsock)
            setFDFilter(fd: session.vsockFD, isRead: false, enabled: shouldWriteVsock)
        }
    }

    private func sweepExpiredHalfCloseSessions() {
        let now = ContinuousClock.now
        var expired: [PtyBridgeSession] = []
        for sess in sessions.values {
            if let dl = sess.halfCloseDeadline, now >= dl {
                expired.append(sess)
            }
        }
        for sess in expired {
            closeSession(sess)
        }
    }

    private func closeSession(_ session: PtyBridgeSession) {
        guard sessions.removeValue(forKey: session.sessionID) != nil else { return }

        session.clientToVsockBuf.clearAndRelease()
        session.vsockToClientBuf.clearAndRelease()

        if session.clientFD >= 0 {
            let cfd = session.clientFD
            session.clientFD = -1
            unregisterFD(cfd)
            _ = Darwin.shutdown(cfd, SHUT_RDWR)
            Darwin.close(cfd)
        }

        if session.vsockFD >= 0 {
            let vfd = session.vsockFD
            session.vsockFD = -1
            unregisterFD(vfd)
            _ = Darwin.shutdown(vfd, SHUT_RDWR)
            Darwin.close(vfd)
        }

        if let box = session.vsockBox {
            session.vsockBox = nil
            box.connection.close()
        }

        updateMetricsSnapshot()
    }

    // MARK: - `kqueue` Filter State Management

    private func setFDFilter(fd: Int32, isRead: Bool, enabled: Bool) {
        guard fd >= 0, fdOwners[fd] != nil else { return }
        var state = fdFilters[fd] ?? FDFilterState()

        if isRead {
            if enabled {
                guard !state.readEnabled else { return }
                let flags: UInt16 = state.readAdded ? UInt16(EV_ENABLE) : UInt16(EV_ADD | EV_ENABLE)
                state.readAdded = true
                state.readEnabled = true
                fdFilters[fd] = state
                stageChange(fd: fd, filter: Int16(EVFILT_READ), flags: flags)
            } else {
                guard state.readAdded && state.readEnabled else { return }
                state.readEnabled = false
                fdFilters[fd] = state
                stageChange(fd: fd, filter: Int16(EVFILT_READ), flags: UInt16(EV_DISABLE))
            }
        } else {
            if enabled {
                guard !state.writeEnabled else { return }
                let flags: UInt16 = state.writeAdded ? UInt16(EV_ENABLE) : UInt16(EV_ADD | EV_ENABLE)
                state.writeAdded = true
                state.writeEnabled = true
                fdFilters[fd] = state
                stageChange(fd: fd, filter: Int16(EVFILT_WRITE), flags: flags)
            } else {
                guard state.writeAdded && state.writeEnabled else { return }
                state.writeEnabled = false
                fdFilters[fd] = state
                stageChange(fd: fd, filter: Int16(EVFILT_WRITE), flags: UInt16(EV_DISABLE))
            }
        }
    }

    private func unregisterFD(_ fd: Int32) {
        fdOwners.removeValue(forKey: fd)
        fdFilters.removeValue(forKey: fd)
        pendingChanges.removeAll { $0.ident == UInt64(fd) }
    }

    private func stageChange(fd: Int32, filter: Int16, flags: UInt16) {
        pendingChanges.append(
            kevent64_s(
                ident: UInt64(fd),
                filter: filter,
                flags: flags,
                fflags: 0,
                data: 0,
                udata: 0,
                ext: (0, 0)
            )
        )
    }
}
