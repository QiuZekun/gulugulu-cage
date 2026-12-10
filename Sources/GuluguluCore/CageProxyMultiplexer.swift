import Darwin
import Foundation
@preconcurrency import Virtualization

public enum UpstreamProxyScheme: String, Sendable, Codable, Equatable {
    case socks5
    case http
}

public struct UpstreamProxyEndpoint: Sendable, Codable, Equatable {
    public let scheme: UpstreamProxyScheme
    public let host: String
    public let port: UInt16
    public let username: String?
    public let password: String?

    public init(
        scheme: UpstreamProxyScheme,
        host: String,
        port: UInt16,
        username: String? = nil,
        password: String? = nil
    ) {
        self.scheme = scheme
        self.host = host
        self.port = port
        self.username = username
        self.password = password
    }

    public var redactedDescription: String {
        let authPrefix = (username != nil && !(username?.isEmpty ?? true)) ? "***@" : ""
        return "\(scheme.rawValue)://\(authPrefix)\(host):\(port)"
    }

    public static func parse(_ rawURL: String) throws -> UpstreamProxyEndpoint {
        let trimmed = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let comps = URLComponents(string: trimmed),
              let rawScheme = comps.scheme?.lowercased(),
              let host = comps.host,
              !host.isEmpty,
              let intPort = comps.port,
              (1...65535).contains(intPort)
        else {
            throw CageProxyError.invalidProxyURL(rawURL)
        }

        let scheme: UpstreamProxyScheme
        switch rawScheme {
        case "socks5", "socks5h":
            scheme = .socks5
        case "http":
            scheme = .http
        default:
            throw CageProxyError.unsupportedProxyScheme(rawScheme)
        }

        let user = comps.percentEncodedUser?.removingPercentEncoding
        let pass = comps.percentEncodedPassword?.removingPercentEncoding
        return UpstreamProxyEndpoint(
            scheme: scheme,
            host: host,
            port: UInt16(intPort),
            username: (user?.isEmpty == true) ? nil : user,
            password: pass
        )
    }
}

public struct CageProxyBinding: Sendable, Codable, Equatable {
    public let cageID: String
    public let vsockPort: UInt32
    public let gatewayDNSIPv4: String
    public var remoteDNSHost: String
    public var remoteDNSPort: UInt16
    public var upstream: UpstreamProxyEndpoint

    public init(
        cageID: String,
        vsockPort: UInt32,
        gatewayDNSIPv4: String,
        remoteDNSHost: String = "8.8.8.8",
        remoteDNSPort: UInt16 = 53,
        upstream: UpstreamProxyEndpoint
    ) {
        self.cageID = cageID
        self.vsockPort = vsockPort
        self.gatewayDNSIPv4 = gatewayDNSIPv4
        self.remoteDNSHost = remoteDNSHost
        self.remoteDNSPort = remoteDNSPort
        self.upstream = upstream
    }
}

public struct CageGatewayMetrics: Sendable, Codable, Equatable {
    public let cageID: String
    public let vsockPort: UInt32
    public let upstreamProxy: String
    public let killSwitchEngaged: Bool
    public let activeSessions: Int
    public let totalAcceptedConnections: Int
    public let tcpConnectRequests: Int
    public let udpDnsTranslatedQueries: Int
    public let blockedNonDnsUdpFrames: Int
    public let rejectedByKillSwitch: Int
    public let upstreamFailures: Int
}

public enum CageProxyError: Error, LocalizedError {
    case invalidProxyURL(String)
    case unsupportedProxyScheme(String)
    case missingSocketDevice
    case unknownCage(String)
    case upstreamConnectFailed(String)
    case upstreamHandshakeFailed(String)

    public var errorDescription: String? {
        switch self {
        case .invalidProxyURL(let url):
            return "Invalid upstream proxy URL '\(url)' (expected socks5://[user:pass@]host:port or http://[user:pass@]host:port)"
        case .unsupportedProxyScheme(let scheme):
            return "Unsupported proxy scheme '\(scheme)' (supported: socks5, socks5h, http)"
        case .missingSocketDevice:
            return "VZVirtioSocketDevice is not attached to VZVirtualMachine"
        case .unknownCage(let id):
            return "Cage '\(id)' is not registered in CageProxyMultiplexer"
        case .upstreamConnectFailed(let msg):
            return "Upstream proxy connection failed: \(msg)"
        case .upstreamHandshakeFailed(let msg):
            return "Upstream proxy handshake failed: \(msg)"
        }
    }
}

private final class ActiveVsockBox: @unchecked Sendable {
    let connection: VZVirtioSocketConnection
    init(_ connection: VZVirtioSocketConnection) {
        self.connection = connection
    }
}

/// Thread-safe per-cage gateway bound to a single `AF_VSOCK` port.
/// Strictly routes all traffic through the cage's bound `UpstreamProxyEndpoint`
/// with zero direct-connection fallback and instant physical Kill Switch severing.
private final class CageVsockGateway: NSObject, VZVirtioSocketListenerDelegate, @unchecked Sendable {
    private struct TrackedSession {
        let id: UInt64
        var fds: [Int32]
        let box: ActiveVsockBox
    }

    private let lock = NSLock()
    private var binding: CageProxyBinding
    private var killSwitchEngaged: Bool = false
    private var nextSessionID: UInt64 = 1
    private var activeSessions: [UInt64: TrackedSession] = [:]

    private var totalAcceptedConnections: Int = 0
    private var tcpConnectRequests: Int = 0
    private var udpDnsTranslatedQueries: Int = 0
    private var blockedNonDnsUdpFrames: Int = 0
    private var rejectedByKillSwitch: Int = 0
    private var upstreamFailures: Int = 0

    init(binding: CageProxyBinding) {
        self.binding = binding
        super.init()
    }

    var vsockPort: UInt32 {
        lock.lock()
        defer { lock.unlock() }
        return binding.vsockPort
    }

    func updateUpstream(_ upstream: UpstreamProxyEndpoint) {
        lock.lock()
        binding.upstream = upstream
        lock.unlock()
    }

    func setKillSwitch(engaged: Bool) {
        var sessionsToSever: [TrackedSession] = []
        lock.lock()
        killSwitchEngaged = engaged
        if engaged {
            sessionsToSever = Array(activeSessions.values)
            activeSessions.removeAll()
        }
        lock.unlock()

        for session in sessionsToSever {
            for fd in session.fds where fd >= 0 {
                _ = Darwin.shutdown(fd, SHUT_RDWR)
            }
            session.box.connection.close()
        }
    }

    func isKillSwitchEngaged() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return killSwitchEngaged
    }

    func snapshotMetrics() -> CageGatewayMetrics {
        lock.lock()
        defer { lock.unlock() }
        return CageGatewayMetrics(
            cageID: binding.cageID,
            vsockPort: binding.vsockPort,
            upstreamProxy: binding.upstream.redactedDescription,
            killSwitchEngaged: killSwitchEngaged,
            activeSessions: activeSessions.count,
            totalAcceptedConnections: totalAcceptedConnections,
            tcpConnectRequests: tcpConnectRequests,
            udpDnsTranslatedQueries: udpDnsTranslatedQueries,
            blockedNonDnsUdpFrames: blockedNonDnsUdpFrames,
            rejectedByKillSwitch: rejectedByKillSwitch,
            upstreamFailures: upstreamFailures
        )
    }

    // MARK: - VZVirtioSocketListenerDelegate

    @objc(listener:shouldAcceptNewConnection:fromSocketDevice:)
    func listener(
        _ listener: VZVirtioSocketListener,
        shouldAcceptNewConnection connection: VZVirtioSocketConnection,
        from socketDevice: VZVirtioSocketDevice
    ) -> Bool {
        let rawFD = connection.fileDescriptor
        lock.lock()
        if killSwitchEngaged {
            rejectedByKillSwitch += 1
            lock.unlock()
            connection.close()
            return false
        }

        let dupFD = Darwin.dup(rawFD)
        guard dupFD >= 0 else {
            let err = errno
            lock.unlock()
            fputs("[CageVsockGateway] dup(fd=\(rawFD)) failed errno=\(err)\n", stderr)
            connection.close()
            return false
        }

        // Ensure blocking I/O mode on the socket description (Virtualization.framework may hand out O_NONBLOCK fds)
        let flags = Darwin.fcntl(dupFD, F_GETFL, 0)
        if flags >= 0 && (flags & O_NONBLOCK) != 0 {
            _ = Darwin.fcntl(dupFD, F_SETFL, flags & ~O_NONBLOCK)
        }

        var yes: Int32 = 1
        _ = Darwin.setsockopt(dupFD, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

        let sessionID = nextSessionID
        nextSessionID += 1
        totalAcceptedConnections += 1
        let box = ActiveVsockBox(connection)
        activeSessions[sessionID] = TrackedSession(id: sessionID, fds: [dupFD], box: box)
        let currentBinding = binding
        lock.unlock()

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.serveVsockSession(sessionID: sessionID, vsockFD: dupFD, box: box, binding: currentBinding)
        }
        return true
    }

    // MARK: - Session Handling

    private func registerUpstreamFD(_ upstreamFD: Int32, forSession sessionID: UInt64) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if killSwitchEngaged || activeSessions[sessionID] == nil {
            return false
        }
        activeSessions[sessionID]?.fds.append(upstreamFD)
        return true
    }

    private func unregisterUpstreamFD(_ upstreamFD: Int32, forSession sessionID: UInt64) {
        lock.lock()
        activeSessions[sessionID]?.fds.removeAll(where: { $0 == upstreamFD })
        lock.unlock()
    }

    private func finishSession(sessionID: UInt64, vsockFD: Int32, box: ActiveVsockBox) {
        lock.lock()
        activeSessions.removeValue(forKey: sessionID)
        lock.unlock()
        Darwin.close(vsockFD)
        box.connection.close()
    }

    private func serveVsockSession(
        sessionID: UInt64,
        vsockFD: Int32,
        box: ActiveVsockBox,
        binding: CageProxyBinding
    ) {
        defer {
            finishSession(sessionID: sessionID, vsockFD: vsockFD, box: box)
        }

        // 1. Local SOCKS5 greeting from Guest Root bridge / hev-socks5-tunnel
        guard let greet = Self.readExact(fd: vsockFD, count: 2), greet[0] == 0x05 else {
            return
        }
        let nMethods = Int(greet[1])
        guard nMethods > 0, let methods = Self.readExact(fd: vsockFD, count: nMethods) else {
            return
        }
        guard methods.contains(0x00) else {
            _ = Self.writeAll(fd: vsockFD, bytes: [0x05, 0xFF])
            return
        }
        guard Self.writeAll(fd: vsockFD, bytes: [0x05, 0x00]) else {
            return
        }

        // 2. SOCKS5 request: VER CMD RSV ATYP DST.ADDR DST.PORT
        guard let reqHead = Self.readExact(fd: vsockFD, count: 4), reqHead[0] == 0x05 else {
            return
        }
        let cmd = reqHead[1]
        let atyp = reqHead[3]
        guard let parsedTarget = Self.readSocks5Address(fd: vsockFD, firstAtyp: atyp) else {
            return
        }

        guard !isKillSwitchEngaged() else {
            return
        }

        switch cmd {
        case 0x01:
            // Standard TCP CONNECT
            lock.lock()
            tcpConnectRequests += 1
            let activeUpstream = self.binding.upstream
            lock.unlock()

            var dstHost = parsedTarget.host
            var dstPort = parsedTarget.port
            if dstHost == binding.gatewayDNSIPv4 && dstPort == 53 {
                dstHost = binding.remoteDNSHost
                dstPort = binding.remoteDNSPort
            }

            handleTCPConnect(
                sessionID: sessionID,
                vsockFD: vsockFD,
                targetHost: dstHost,
                targetPort: dstPort,
                upstream: activeUpstream
            )

        case 0x05:
            // hev-socks5-tunnel FWD_UDP (UDP-in-TCP): strictly translate port-53 DNS to remote TCP-53
            guard Self.writeAll(fd: vsockFD, bytes: [0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]) else {
                return
            }
            handleHevFwdUDP(sessionID: sessionID, vsockFD: vsockFD, binding: binding)

        default:
            _ = Self.writeAll(fd: vsockFD, bytes: [0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
        }
    }

    private func handleTCPConnect(
        sessionID: UInt64,
        vsockFD: Int32,
        targetHost: String,
        targetPort: UInt16,
        upstream: UpstreamProxyEndpoint
    ) {
        let upstreamFD: Int32
        do {
            upstreamFD = try Self.dialUpstreamTunnel(
                targetHost: targetHost,
                targetPort: targetPort,
                upstream: upstream
            )
        } catch {
            lock.lock()
            upstreamFailures += 1
            lock.unlock()
            _ = Self.writeAll(fd: vsockFD, bytes: [0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            return
        }

        guard registerUpstreamFD(upstreamFD, forSession: sessionID) else {
            Darwin.close(upstreamFD)
            return
        }
        defer {
            unregisterUpstreamFD(upstreamFD, forSession: sessionID)
            Darwin.close(upstreamFD)
        }

        guard Self.writeAll(fd: vsockFD, bytes: [0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]) else {
            return
        }

        // Full-duplex splice until EOF or Kill Switch shutdown(SHUT_RDWR)
        let group = DispatchGroup()
        group.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            Self.pumpBytes(from: vsockFD, to: upstreamFD)
            _ = Darwin.shutdown(upstreamFD, SHUT_WR)
            group.leave()
        }

        Self.pumpBytes(from: upstreamFD, to: vsockFD)
        _ = Darwin.shutdown(vsockFD, SHUT_WR)
        group.wait()
    }

    /// Translates `hev-socks5-tunnel` `FWD_UDP` (`cmd == 0x05`) port-53 DNS frames into
    /// RFC 1035 TCP-DNS queries sent strictly through the cage's bound upstream TCP proxy.
    /// Non-DNS UDP frames (port != 53) are blocked immediately.
    private func handleHevFwdUDP(
        sessionID: UInt64,
        vsockFD: Int32,
        binding: CageProxyBinding
    ) {
        while !isKillSwitchEngaged() {
            // Frame header: [uint16_be datlen][uint8 hdrlen][HevSocks5Addr (hdrlen - 3 bytes)][payload]
            guard let prefix = Self.readExact(fd: vsockFD, count: 3) else {
                return
            }
            let datLen = (Int(prefix[0]) << 8) | Int(prefix[1])
            let hdrLen = Int(prefix[2])
            let addrLen = hdrLen - 3
            guard addrLen >= 4, datLen >= 0, datLen <= 65535,
                  let rawAddr = Self.readExact(fd: vsockFD, count: addrLen),
                  let udpPayload = Self.readExact(fd: vsockFD, count: datLen)
            else {
                return
            }

            guard let parsedAddr = Self.parseRawSocks5AddrBuffer(rawAddr) else {
                return
            }

            // Defense-in-depth: block any non-DNS UDP packet at the Host multiplexer boundary
            guard parsedAddr.port == 53 else {
                lock.lock()
                blockedNonDnsUdpFrames += 1
                lock.unlock()
                return
            }

            guard !isKillSwitchEngaged() else {
                return
            }

            lock.lock()
            udpDnsTranslatedQueries += 1
            let activeUpstream = self.binding.upstream
            lock.unlock()

            let dnsHost = (parsedAddr.host == binding.gatewayDNSIPv4)
                ? binding.remoteDNSHost
                : parsedAddr.host
            let dnsPort = (parsedAddr.host == binding.gatewayDNSIPv4)
                ? binding.remoteDNSPort
                : parsedAddr.port

            if let dnsReply = performRemoteTCPDNSQuery(
                sessionID: sessionID,
                dnsPayload: udpPayload,
                remoteDNSHost: dnsHost,
                remoteDNSPort: dnsPort,
                upstream: activeUpstream
            ) {
                let frame = Self.encodeHevUDPFrame(rawAddr: rawAddr, payload: dnsReply)
                if !Self.writeAll(fd: vsockFD, bytes: frame) {
                    return
                }
            } else {
                lock.lock()
                upstreamFailures += 1
                lock.unlock()
                // Return synthetic RFC 1035 SERVFAIL (RCODE=2, 0 answers, 0 external traffic)
                // so glibc getaddrinfo inside the cage fails in <15ms instead of waiting 1000ms+ on UDP retry.
                if let servfail = Self.buildServfailDNSReply(for: udpPayload) {
                    let frame = Self.encodeHevUDPFrame(rawAddr: rawAddr, payload: servfail)
                    if !Self.writeAll(fd: vsockFD, bytes: frame) {
                        return
                    }
                }
                continue
            }
        }
    }

    private func performRemoteTCPDNSQuery(
        sessionID: UInt64,
        dnsPayload: [UInt8],
        remoteDNSHost: String,
        remoteDNSPort: UInt16,
        upstream: UpstreamProxyEndpoint
    ) -> [UInt8]? {
        guard dnsPayload.count >= 12, !isKillSwitchEngaged() else {
            return nil
        }

        guard let upstreamFD = try? Self.dialUpstreamTunnel(
            targetHost: remoteDNSHost,
            targetPort: remoteDNSPort,
            upstream: upstream
        ) else {
            return nil
        }

        guard registerUpstreamFD(upstreamFD, forSession: sessionID) else {
            Darwin.close(upstreamFD)
            return nil
        }
        defer {
            unregisterUpstreamFD(upstreamFD, forSession: sessionID)
            Darwin.close(upstreamFD)
        }

        var tcpDNSReq = [UInt8]()
        tcpDNSReq.reserveCapacity(2 + dnsPayload.count)
        tcpDNSReq.append(UInt8((dnsPayload.count >> 8) & 0xFF))
        tcpDNSReq.append(UInt8(dnsPayload.count & 0xFF))
        tcpDNSReq.append(contentsOf: dnsPayload)

        guard Self.writeAll(fd: upstreamFD, bytes: tcpDNSReq),
              let lenBytes = Self.readExact(fd: upstreamFD, count: 2)
        else {
            return nil
        }

        let respLen = (Int(lenBytes[0]) << 8) | Int(lenBytes[1])
        guard respLen >= 12, respLen <= 65535 else {
            return nil
        }
        return Self.readExact(fd: upstreamFD, count: respLen)
    }

    // MARK: - Upstream Proxy Dialers (SOCKS5 & HTTP CONNECT ONLY; ZERO Direct Fallback)

    private static func dialUpstreamTunnel(
        targetHost: String,
        targetPort: UInt16,
        upstream: UpstreamProxyEndpoint
    ) throws -> Int32 {
        let fd = try connectTCP(host: upstream.host, port: upstream.port)
        do {
            switch upstream.scheme {
            case .socks5:
                try performUpstreamSocks5Handshake(
                    fd: fd,
                    targetHost: targetHost,
                    targetPort: targetPort,
                    username: upstream.username,
                    password: upstream.password
                )
            case .http:
                try performUpstreamHTTPConnectHandshake(
                    fd: fd,
                    targetHost: targetHost,
                    targetPort: targetPort,
                    username: upstream.username,
                    password: upstream.password
                )
            }
            return fd
        } catch {
            Darwin.close(fd)
            throw error
        }
    }

    private static func connectTCP(host: String, port: UInt16) throws -> Int32 {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = SOCK_STREAM
        hints.ai_protocol = IPPROTO_TCP

        var resPtr: UnsafeMutablePointer<addrinfo>?
        let portStr = String(port)
        let gai = getaddrinfo(host, portStr, &hints, &resPtr)
        guard gai == 0, let first = resPtr else {
            throw CageProxyError.upstreamConnectFailed("getaddrinfo(\(host):\(port)) code=\(gai)")
        }
        defer { freeaddrinfo(first) }

        var lastErrno: Int32 = EHOSTUNREACH
        var cur: UnsafeMutablePointer<addrinfo>? = first
        while let info = cur {
            let fd = Darwin.socket(info.pointee.ai_family, info.pointee.ai_socktype, info.pointee.ai_protocol)
            if fd >= 0 {
                var yes: Int32 = 1
                _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
                _ = Darwin.setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &yes, socklen_t(MemoryLayout<Int32>.size))

                var tv = timeval(tv_sec: 8, tv_usec: 0)
                _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
                _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

                if Darwin.connect(fd, info.pointee.ai_addr, info.pointee.ai_addrlen) == 0 {
                    // Restore blocking read timeout for long-lived streams after handshake if needed
                    var streamTv = timeval(tv_sec: 30, tv_usec: 0)
                    _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &streamTv, socklen_t(MemoryLayout<timeval>.size))
                    return fd
                }
                lastErrno = errno
                Darwin.close(fd)
            }
            cur = info.pointee.ai_next
        }

        throw CageProxyError.upstreamConnectFailed("\(host):\(port) errno=\(lastErrno)")
    }

    private static func performUpstreamSocks5Handshake(
        fd: Int32,
        targetHost: String,
        targetPort: UInt16,
        username: String?,
        password: String?
    ) throws {
        let hasAuth = (username != nil && !(username?.isEmpty ?? true))
        let greeting: [UInt8] = hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]
        guard writeAll(fd: fd, bytes: greeting),
              let chosen = readExact(fd: fd, count: 2),
              chosen[0] == 0x05
        else {
            throw CageProxyError.upstreamHandshakeFailed("SOCKS5 method negotiation I/O failed")
        }

        if chosen[1] == 0x02 {
            guard let userBytes = username?.utf8,
                  userBytes.count <= 255
            else {
                throw CageProxyError.upstreamHandshakeFailed("SOCKS5 server requested auth but credentials invalid")
            }
            let passBytes = Array((password ?? "").utf8)
            guard passBytes.count <= 255 else {
                throw CageProxyError.upstreamHandshakeFailed("SOCKS5 password exceeds 255 bytes")
            }
            var authPacket: [UInt8] = [0x01, UInt8(userBytes.count)]
            authPacket.append(contentsOf: userBytes)
            authPacket.append(UInt8(passBytes.count))
            authPacket.append(contentsOf: passBytes)
            guard writeAll(fd: fd, bytes: authPacket),
                  let authReply = readExact(fd: fd, count: 2),
                  authReply[1] == 0x00
            else {
                throw CageProxyError.upstreamHandshakeFailed("SOCKS5 RFC1929 authentication rejected")
            }
        } else if chosen[1] != 0x00 {
            throw CageProxyError.upstreamHandshakeFailed("SOCKS5 server rejected auth methods (0x\(String(chosen[1], radix: 16)))")
        }

        var connectReq: [UInt8] = [0x05, 0x01, 0x00]
        var ipv4 = in_addr()
        var ipv6 = in6_addr()
        if targetHost.withCString({ inet_pton(AF_INET, $0, &ipv4) }) == 1 {
            connectReq.append(0x01)
            withUnsafeBytes(of: &ipv4) { connectReq.append(contentsOf: $0) }
        } else if targetHost.withCString({ inet_pton(AF_INET6, $0, &ipv6) }) == 1 {
            connectReq.append(0x04)
            withUnsafeBytes(of: &ipv6) { connectReq.append(contentsOf: $0) }
        } else {
            let hostBytes = Array(targetHost.utf8)
            guard hostBytes.count <= 255 else {
                throw CageProxyError.upstreamHandshakeFailed("Target domain too long")
            }
            connectReq.append(0x03)
            connectReq.append(UInt8(hostBytes.count))
            connectReq.append(contentsOf: hostBytes)
        }
        connectReq.append(UInt8((targetPort >> 8) & 0xFF))
        connectReq.append(UInt8(targetPort & 0xFF))

        guard writeAll(fd: fd, bytes: connectReq),
              let repHead = readExact(fd: fd, count: 4),
              repHead[0] == 0x05,
              repHead[1] == 0x00,
              readSocks5Address(fd: fd, firstAtyp: repHead[3]) != nil
        else {
            throw CageProxyError.upstreamHandshakeFailed("SOCKS5 CONNECT to \(targetHost):\(targetPort) failed")
        }
    }

    private static func performUpstreamHTTPConnectHandshake(
        fd: Int32,
        targetHost: String,
        targetPort: UInt16,
        username: String?,
        password: String?
    ) throws {
        let authority = targetHost.contains(":") ? "[\(targetHost)]:\(targetPort)" : "\(targetHost):\(targetPort)"
        var req = "CONNECT \(authority) HTTP/1.1\r\nHost: \(authority)\r\nProxy-Connection: keep-alive\r\n"
        if let username, !username.isEmpty {
            let creds = "\(username):\(password ?? "")"
            let b64 = Data(creds.utf8).base64EncodedString()
            req += "Proxy-Authorization: Basic \(b64)\r\n"
        }
        req += "\r\n"

        guard writeAll(fd: fd, bytes: Array(req.utf8)) else {
            throw CageProxyError.upstreamHandshakeFailed("HTTP CONNECT write failed")
        }

        var respBuf = [UInt8]()
        var byte: UInt8 = 0
        var foundEnd = false
        while respBuf.count < 16384 {
            let n = Darwin.read(fd, &byte, 1)
            if n < 0 {
                if errno == EINTR { continue }
                break
            }
            if n == 0 {
                break
            }
            respBuf.append(byte)
            let c = respBuf.count
            if c >= 4,
               respBuf[c - 4] == 0x0D,
               respBuf[c - 3] == 0x0A,
               respBuf[c - 2] == 0x0D,
               respBuf[c - 1] == 0x0A {
                foundEnd = true
                break
            }
        }

        guard foundEnd,
              let headerText = String(bytes: respBuf, encoding: .isoLatin1),
              let statusLine = headerText.split(whereSeparator: \.isNewline).first,
              statusLine.contains(" 200 ") || statusLine.hasSuffix(" 200")
        else {
            throw CageProxyError.upstreamHandshakeFailed("HTTP CONNECT rejected for \(authority)")
        }
    }

    // MARK: - Wire Helpers

    private static func encodeHevUDPFrame(rawAddr: [UInt8], payload: [UInt8]) -> [UInt8] {
        let hdrLen = UInt8(3 + rawAddr.count)
        var frame = [UInt8]()
        frame.reserveCapacity(3 + rawAddr.count + payload.count)
        frame.append(UInt8((payload.count >> 8) & 0xFF))
        frame.append(UInt8(payload.count & 0xFF))
        frame.append(hdrLen)
        frame.append(contentsOf: rawAddr)
        frame.append(contentsOf: payload)
        return frame
    }

    private static func buildServfailDNSReply(for query: [UInt8]) -> [UInt8]? {
        guard query.count >= 16 else { return nil }
        var idx = 12
        while idx < query.count {
            let ln = Int(query[idx])
            if ln == 0 {
                idx += 1
                break
            }
            if (ln & 0xC0) == 0xC0 {
                idx += 2
                break
            }
            idx += 1 + ln
        }
        let qEnd = idx + 4
        guard qEnd <= query.count else { return nil }

        var reply = Array(query[0..<qEnd])
        // QR=1, Opcode preserved, TC=0, RD preserved; RA=1, RCODE=2 (SERVFAIL)
        reply[2] = 0x80 | (query[2] & 0x79)
        reply[3] = 0x82
        reply[4] = 0x00
        reply[5] = 0x01
        for i in 6..<12 {
            reply[i] = 0x00
        }
        return reply
    }

    private static func readSocks5Address(fd: Int32, firstAtyp: UInt8) -> (host: String, port: UInt16)? {
        switch firstAtyp {
        case 0x01:
            guard let ip = readExact(fd: fd, count: 4),
                  let portBytes = readExact(fd: fd, count: 2)
            else { return nil }
            let host = "\(ip[0]).\(ip[1]).\(ip[2]).\(ip[3])"
            let port = (UInt16(portBytes[0]) << 8) | UInt16(portBytes[1])
            return (host, port)

        case 0x04:
            guard let ip6 = readExact(fd: fd, count: 16),
                  let portBytes = readExact(fd: fd, count: 2)
            else { return nil }
            var buf = [UInt8](repeating: 0, count: Int(INET6_ADDRSTRLEN))
            let host = ip6.withUnsafeBytes { rawPtr -> String? in
                let cPtr = buf.withUnsafeMutableBytes { $0.baseAddress!.assumingMemoryBound(to: CChar.self) }
                guard inet_ntop(AF_INET6, rawPtr.baseAddress, cPtr, socklen_t(INET6_ADDRSTRLEN)) != nil else {
                    return nil
                }
                let nulIdx = buf.firstIndex(of: 0) ?? buf.count
                return String(decoding: buf[..<nulIdx], as: UTF8.self)
            }
            guard let host else { return nil }
            let port = (UInt16(portBytes[0]) << 8) | UInt16(portBytes[1])
            return (host, port)

        case 0x03:
            guard let lenByte = readExact(fd: fd, count: 1),
                  let nameBytes = readExact(fd: fd, count: Int(lenByte[0])),
                  let portBytes = readExact(fd: fd, count: 2),
                  let host = String(bytes: nameBytes, encoding: .utf8)
            else { return nil }
            let port = (UInt16(portBytes[0]) << 8) | UInt16(portBytes[1])
            return (host, port)

        default:
            return nil
        }
    }

    private static func parseRawSocks5AddrBuffer(_ buf: [UInt8]) -> (host: String, port: UInt16)? {
        guard !buf.isEmpty else { return nil }
        switch buf[0] {
        case 0x01:
            guard buf.count >= 7 else { return nil }
            let host = "\(buf[1]).\(buf[2]).\(buf[3]).\(buf[4])"
            let port = (UInt16(buf[5]) << 8) | UInt16(buf[6])
            return (host, port)

        case 0x04:
            guard buf.count >= 19 else { return nil }
            let ip6 = Array(buf[1..<17])
            var strBuf = [UInt8](repeating: 0, count: Int(INET6_ADDRSTRLEN))
            let host = ip6.withUnsafeBytes { rawPtr -> String? in
                let cPtr = strBuf.withUnsafeMutableBytes { $0.baseAddress!.assumingMemoryBound(to: CChar.self) }
                guard inet_ntop(AF_INET6, rawPtr.baseAddress, cPtr, socklen_t(INET6_ADDRSTRLEN)) != nil else {
                    return nil
                }
                let nulIdx = strBuf.firstIndex(of: 0) ?? strBuf.count
                return String(decoding: strBuf[..<nulIdx], as: UTF8.self)
            }
            guard let host else { return nil }
            let port = (UInt16(buf[17]) << 8) | UInt16(buf[18])
            return (host, port)

        case 0x03:
            guard buf.count >= 2 else { return nil }
            let nameLen = Int(buf[1])
            guard buf.count >= 2 + nameLen + 2,
                  let host = String(bytes: buf[2..<(2 + nameLen)], encoding: .utf8)
            else { return nil }
            let port = (UInt16(buf[2 + nameLen]) << 8) | UInt16(buf[3 + nameLen])
            return (host, port)

        default:
            return nil
        }
    }

    private static func pumpBytes(from srcFD: Int32, to dstFD: Int32) {
        var buffer = [UInt8](repeating: 0, count: 32768)
        while true {
            let n = buffer.withUnsafeMutableBytes { rawBuf in
                Darwin.read(srcFD, rawBuf.baseAddress!, rawBuf.count)
            }
            if n < 0 {
                if errno == EINTR { continue }
                break
            }
            if n == 0 {
                break
            }
            var offset = 0
            while offset < n {
                let w = buffer.withUnsafeBytes { rawBuf in
                    Darwin.write(dstFD, rawBuf.baseAddress!.advanced(by: offset), n - offset)
                }
                if w < 0 {
                    if errno == EINTR { continue }
                    return
                }
                if w == 0 {
                    return
                }
                offset += w
            }
        }
    }

    private static func readExact(fd: Int32, count: Int) -> [UInt8]? {
        guard count >= 0 else { return nil }
        if count == 0 { return [] }
        var buf = [UInt8](repeating: 0, count: count)
        var offset = 0
        while offset < count {
            let n = buf.withUnsafeMutableBytes { rawBuf in
                Darwin.read(fd, rawBuf.baseAddress!.advanced(by: offset), count - offset)
            }
            if n < 0 {
                if errno == EINTR { continue }
                return nil
            }
            if n == 0 {
                return nil
            }
            offset += n
        }
        return buf
    }

    private static func writeAll(fd: Int32, bytes: [UInt8]) -> Bool {
        var offset = 0
        while offset < bytes.count {
            let n = bytes.withUnsafeBytes { rawBuf in
                Darwin.write(fd, rawBuf.baseAddress!.advanced(by: offset), bytes.count - offset)
            }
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

/// Host-side per-cage proxy router & physical Kill Switch controller over `VZVirtioSocketDevice`.
/// Binds dedicated `AF_VSOCK` ports (e.g., `5101` for `cage-a`, `5102` for `cage-b`) to isolated
/// upstream SOCKS5 or HTTP CONNECT proxies, with zero fallback to host direct routing.
@MainActor
public final class CageProxyMultiplexer: ObservableObject {
    public static let defaultCageAVsockPort: UInt32 = 5101
    public static let defaultCageBVsockPort: UInt32 = 5102

    private struct Entry {
        let listener: VZVirtioSocketListener
        let gateway: CageVsockGateway
    }

    private var entries: [String: Entry] = [:]
    private weak var attachedSocketDevice: VZVirtioSocketDevice?

    public init() {}

    public func attach(bindings: [CageProxyBinding], to vm: VZVirtualMachine) throws {
        detachAll()
        guard let socketDevice = vm.socketDevices.compactMap({ $0 as? VZVirtioSocketDevice }).first else {
            throw CageProxyError.missingSocketDevice
        }
        self.attachedSocketDevice = socketDevice

        for binding in bindings {
            let gateway = CageVsockGateway(binding: binding)
            let listener = VZVirtioSocketListener()
            listener.delegate = gateway
            socketDevice.setSocketListener(listener, forPort: binding.vsockPort)
            entries[binding.cageID] = Entry(listener: listener, gateway: gateway)
        }
    }

    public func setKillSwitch(engaged: Bool, forCage cageID: String) throws {
        guard let entry = entries[cageID] else {
            throw CageProxyError.unknownCage(cageID)
        }
        entry.gateway.setKillSwitch(engaged: engaged)
        objectWillChange.send()
    }

    public func isKillSwitchEngaged(forCage cageID: String) -> Bool {
        entries[cageID]?.gateway.isKillSwitchEngaged() ?? false
    }

    public func updateUpstream(_ upstream: UpstreamProxyEndpoint, forCage cageID: String) throws {
        guard let entry = entries[cageID] else {
            throw CageProxyError.unknownCage(cageID)
        }
        entry.gateway.updateUpstream(upstream)
        objectWillChange.send()
    }

    public func metrics(forCage cageID: String) -> CageGatewayMetrics? {
        entries[cageID]?.gateway.snapshotMetrics()
    }

    public func allMetrics() -> [CageGatewayMetrics] {
        entries.keys.sorted().compactMap { entries[$0]?.gateway.snapshotMetrics() }
    }

    public func detachAll() {
        for (_, entry) in entries {
            entry.gateway.setKillSwitch(engaged: true)
            attachedSocketDevice?.removeSocketListener(forPort: entry.gateway.vsockPort)
            entry.listener.delegate = nil
        }
        entries.removeAll()
        attachedSocketDevice = nil
    }
}
