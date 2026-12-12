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

/// Deterministic Guest `netns` / `/30` point-to-point `tun0` / `vsock` slot layout for a cage.
public struct CageNetworkSlot: Sendable, Codable, Equatable {
    public let slotIndex: Int
    public let netns: String
    public let vsockPort: UInt32
    public let bridgePort: UInt16
    public let gatewayDNSIPv4: String
    public let tunIPv4: String
    public let tunCIDR: String

    public static func make(cageID: String, slotIndex: Int, explicitNetns: String? = nil, explicitVsockPort: UInt32? = nil) -> CageNetworkSlot {
        let idx = max(0, slotIndex)
        let base = idx * 4
        let octet2 = (base >> 8) & 0xFF
        let octet3 = base & 0xFF
        let gatewayIP = "198.18.\(octet2).\(octet3 + 1)"
        let tunIP = "198.18.\(octet2).\(octet3 + 2)"

        let defaultNetns: String
        if let explicitNetns, !explicitNetns.isEmpty {
            defaultNetns = explicitNetns
        } else if cageID == "cage-a" {
            defaultNetns = "netns-a"
        } else if cageID == "cage-b" {
            defaultNetns = "netns-b"
        } else {
            let sanitized = cageID.map { ch -> Character in
                (ch.isASCII && (ch.isLetter || ch.isNumber || ch == "-" || ch == "_")) ? ch : "-"
            }
            let cleanStr = String(sanitized)
            if cleanStr.count <= 20 {
                defaultNetns = "netns-\(cleanStr)"
            } else {
                var fnv: UInt32 = 2166136261
                for byte in cageID.utf8 {
                    fnv ^= UInt32(byte)
                    fnv &*= 16777619
                }
                let hex6 = String(format: "%06x", fnv & 0xFFFFFF)
                defaultNetns = "netns-\(cleanStr.prefix(17))-\(hex6)"
            }
        }

        let vsockPort = explicitVsockPort ?? UInt32(5101 + idx)
        let bridgePort = UInt16(clamping: 10801 + idx)

        return CageNetworkSlot(
            slotIndex: idx,
            netns: defaultNetns,
            vsockPort: vsockPort,
            bridgePort: bridgePort,
            gatewayDNSIPv4: gatewayIP,
            tunIPv4: tunIP,
            tunCIDR: "\(tunIP)/30"
        )
    }
}

public struct CageProxyBinding: Sendable, Codable, Equatable {
    public let cageID: String
    public var netns: String
    public let vsockPort: UInt32
    public var bridgePort: UInt16
    public let gatewayDNSIPv4: String
    public var tunIPv4: String
    public var tunCIDR: String
    public var preferredLocalPort: UInt16
    public var remoteDNSHost: String
    public var remoteDNSPort: UInt16
    public var upstream: UpstreamProxyEndpoint

    public init(
        cageID: String,
        vsockPort: UInt32,
        gatewayDNSIPv4: String,
        remoteDNSHost: String = "8.8.8.8",
        remoteDNSPort: UInt16 = 53,
        upstream: UpstreamProxyEndpoint,
        netns: String? = nil,
        tunIPv4: String? = nil,
        tunCIDR: String? = nil,
        bridgePort: UInt16? = nil,
        preferredLocalPort: UInt16 = 0
    ) {
        let inferredSlot = max(0, Int(vsockPort) - 5101)
        let fallbackSlot = CageNetworkSlot.make(
            cageID: cageID,
            slotIndex: inferredSlot,
            explicitNetns: netns,
            explicitVsockPort: vsockPort
        )
        let resolvedTunIP: String
        if let tunIPv4, !tunIPv4.isEmpty {
            resolvedTunIP = tunIPv4
        } else {
            let parts = gatewayDNSIPv4.split(separator: ".").compactMap { Int($0) }
            if parts.count == 4, parts[3] < 254 {
                resolvedTunIP = "\(parts[0]).\(parts[1]).\(parts[2]).\(parts[3] + 1)"
            } else {
                resolvedTunIP = fallbackSlot.tunIPv4
            }
        }

        self.cageID = cageID
        self.netns = fallbackSlot.netns
        self.vsockPort = vsockPort
        self.bridgePort = bridgePort ?? fallbackSlot.bridgePort
        self.gatewayDNSIPv4 = gatewayDNSIPv4
        self.tunIPv4 = resolvedTunIP
        self.tunCIDR = tunCIDR ?? "\(resolvedTunIP)/30"
        self.preferredLocalPort = preferredLocalPort
        self.remoteDNSHost = remoteDNSHost
        self.remoteDNSPort = remoteDNSPort
        self.upstream = upstream
    }
}

/// Unified Host Web (`127.0.0.1:<local_proxy_port>`) + Guest CLI (`vsock:<vsock_port>`) endpoint descriptor.
public struct CageGatewayEndpointInfo: Sendable, Codable, Equatable {
    public let cageID: String
    public let netns: String
    public let localProxyHost: String
    public let localProxyPort: UInt16
    public let socks5ProxyURL: String
    public let socks5hProxyURL: String
    public let httpProxyURL: String
    public let vsockPort: UInt32
    public let vsockAttached: Bool
    public let gatewayDNSIPv4: String
    public let tunIPv4: String
    public let tunCIDR: String
    public let bridgePort: UInt16
    public let remoteDNSHost: String
    public let remoteDNSPort: UInt16
    public let upstreamProxy: String
    public let killSwitchEngaged: Bool

    enum CodingKeys: String, CodingKey {
        case cageID = "cage_id"
        case netns
        case localProxyHost = "local_proxy_host"
        case localProxyPort = "local_proxy_port"
        case socks5ProxyURL = "socks5_proxy_url"
        case socks5hProxyURL = "socks5h_proxy_url"
        case httpProxyURL = "http_proxy_url"
        case vsockPort = "vsock_port"
        case vsockAttached = "vsock_attached"
        case gatewayDNSIPv4 = "gateway_dns_ipv4"
        case tunIPv4 = "tun_ipv4"
        case tunCIDR = "tun_cidr"
        case bridgePort = "bridge_port"
        case remoteDNSHost = "remote_dns_host"
        case remoteDNSPort = "remote_dns_port"
        case upstreamProxy = "upstream_proxy"
        case killSwitchEngaged = "kill_switch_engaged"
    }
}

public struct CageKillSwitchResult: Sendable, Codable, Equatable {
    public let cageID: String
    public let killSwitchEngaged: Bool
    public let severedLocalSessions: Int
    public let severedVsockSessions: Int
    public let severElapsedMs: Double

    enum CodingKeys: String, CodingKey {
        case cageID = "cage_id"
        case killSwitchEngaged = "kill_switch_engaged"
        case severedLocalSessions = "severed_local_sessions"
        case severedVsockSessions = "severed_vsock_sessions"
        case severElapsedMs = "sever_elapsed_ms"
    }
}

public struct CageGatewayMetrics: Sendable, Codable, Equatable {
    public let cageID: String
    public let localProxyHost: String
    public let localProxyPort: UInt16
    public let vsockPort: UInt32
    public let vsockAttached: Bool
    public let upstreamProxy: String
    public let killSwitchEngaged: Bool
    public let activeSessions: Int
    public let activeLocalSessions: Int
    public let activeVsockSessions: Int
    public let totalAcceptedConnections: Int
    public let localAcceptedConnections: Int
    public let vsockAcceptedConnections: Int
    public let tcpConnectRequests: Int
    public let localSocks5Requests: Int
    public let localHttpConnectRequests: Int
    public let localHttpForwardRequests: Int
    public let rejectedLocalUdpAssociateRequests: Int
    public let udpDnsTranslatedQueries: Int
    public let blockedNonDnsUdpFrames: Int
    public let rejectedByKillSwitch: Int
    public let upstreamFailures: Int
}

public enum CageProxyError: Error, LocalizedError {
    case invalidCageID(String)
    case invalidProxyURL(String)
    case unsupportedProxyScheme(String)
    case missingSocketDevice
    case unknownCage(String)
    case vsockPortConflict(UInt32, existingCageID: String)
    case localListenerFailed(String)
    case upstreamConnectFailed(String)
    case upstreamHandshakeFailed(String)

    public var errorDescription: String? {
        switch self {
        case .invalidCageID(let id):
            return "Invalid cage_id '\(id)' (must be non-empty)"
        case .invalidProxyURL(let url):
            let redacted: String
            if let atIdx = url.lastIndex(of: "@"), let schemeRange = url.range(of: "://") {
                redacted = "\(url[..<schemeRange.upperBound])***@\(url[url.index(after: atIdx)...])"
            } else {
                redacted = url
            }
            return "Invalid upstream proxy URL '\(redacted)' (expected socks5://[user:pass@]host:port or http://[user:pass@]host:port)"
        case .unsupportedProxyScheme(let scheme):
            return "Unsupported proxy scheme '\(scheme)' (supported: socks5, socks5h, http)"
        case .missingSocketDevice:
            return "VZVirtioSocketDevice is not attached to VZVirtualMachine"
        case .unknownCage(let id):
            return "Cage '\(id)' is not registered in CageProxyMultiplexer"
        case .vsockPortConflict(let port, let existing):
            return "AF_VSOCK port \(port) is already bound to cage '\(existing)'"
        case .localListenerFailed(let msg):
            return "Failed to bind local loopback proxy gateway (127.0.0.1): \(msg)"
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

/// Thread-safe unified Web (`127.0.0.1:<port>`) + CLI (`AF_VSOCK:<vsockPort>`) per-cage gateway.
///
/// Security invariants:
/// 1. **100% Same-Origin Upstream**: Both the Host local proxy port (SOCKS5 + HTTP CONNECT / HTTP proxy)
///    and the Guest `vsock` tunnel converge onto the exact same `UpstreamProxyEndpoint`.
/// 2. **Zero Direct-Connection Fallback**: No code path resolves target domains locally via `getaddrinfo`
///    or dials target hosts directly; every request is tunneled strictly through `binding.upstream`.
/// 3. **Non-Proxied UDP Blockade**: Host SOCKS5 `UDP ASSOCIATE` (`0x03`) is explicitly rejected (`0x07`),
///    and Guest `hev-socks5-tunnel` `FWD_UDP` (`0x05`) permits ONLY port-53 DNS translated to remote TCP-53.
/// 4. **Synchronized Dual-End Physical Kill Switch**: `setKillSwitch(engaged: true)` atomically severs
///    all active local TCP proxy sockets AND all active `vsock` + upstream sockets via `shutdown(SHUT_RDWR)`
///    and immediately rejects new connections on both entrances.
private final class CageUnifiedGateway: NSObject, VZVirtioSocketListenerDelegate, @unchecked Sendable {
    private enum ChannelKind {
        case localProxy
        case vsock
    }

    private struct TrackedSession {
        let id: UInt64
        let channel: ChannelKind
        let primaryClientFD: Int32
        var fds: [Int32]
        let vsockBox: ActiveVsockBox?
    }

    private struct ParsedHTTPProxyRequest {
        let method: String
        let rawTarget: String
        let httpVersion: String
        let targetHost: String
        let targetPort: UInt16
        let originFormPath: String
        let headerLines: [String]
        let leftoverBody: [UInt8]
    }

    private let lock = NSLock()
    private var binding: CageProxyBinding
    private var localListenFD: Int32 = -1
    private var localBoundPort: UInt16 = 0
    private var localListenerRunning: Bool = false
    private var vsockAttachedFlag: Bool = false
    private var killSwitchEngaged: Bool = false

    private var nextSessionID: UInt64 = 1
    private var activeSessions: [UInt64: TrackedSession] = [:]

    private var localAcceptedConnections: Int = 0
    private var vsockAcceptedConnections: Int = 0
    private var tcpConnectRequests: Int = 0
    private var localSocks5Requests: Int = 0
    private var localHttpConnectRequests: Int = 0
    private var localHttpForwardRequests: Int = 0
    private var rejectedLocalUdpAssociateRequests: Int = 0
    private var udpDnsTranslatedQueries: Int = 0
    private var blockedNonDnsUdpFrames: Int = 0
    private var rejectedByKillSwitch: Int = 0
    private var upstreamFailures: Int = 0

    init(binding: CageProxyBinding) {
        self.binding = binding
        super.init()
    }

    deinit {
        shutdownGateway()
    }

    var vsockPort: UInt32 {
        lock.lock()
        defer { lock.unlock() }
        return binding.vsockPort
    }

    var localProxyPort: UInt16 {
        lock.lock()
        defer { lock.unlock() }
        return localBoundPort
    }

    func currentBinding() -> CageProxyBinding {
        lock.lock()
        defer { lock.unlock() }
        return binding
    }

    func setVsockAttached(_ attached: Bool) {
        var vsockToSever: [TrackedSession] = []
        lock.lock()
        vsockAttachedFlag = attached
        if !attached {
            for (sid, sess) in activeSessions where sess.channel == .vsock {
                vsockToSever.append(sess)
                activeSessions.removeValue(forKey: sid)
            }
        }
        lock.unlock()

        Self.severSessions(vsockToSever)
    }

    @discardableResult
    func startLocalListener(preferredPort: UInt16 = 0) throws -> UInt16 {
        lock.lock()
        if localListenerRunning, localListenFD >= 0,
           preferredPort == 0 || preferredPort == localBoundPort {
            let existing = localBoundPort
            lock.unlock()
            return existing
        }
        lock.unlock()

        stopLocalListener()

        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw CageProxyError.localListenerFailed("socket(AF_INET) errno=\(errno)")
        }

        var yes: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = preferredPort.bigEndian
        // Strictly bind 127.0.0.1 loopback only — never 0.0.0.0
        addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)

        let bindRC = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindRC == 0 else {
            let err = errno
            Darwin.close(fd)
            throw CageProxyError.localListenerFailed("bind(127.0.0.1:\(preferredPort)) errno=\(err)")
        }

        guard Darwin.listen(fd, 256) == 0 else {
            let err = errno
            Darwin.close(fd)
            throw CageProxyError.localListenerFailed("listen() errno=\(err)")
        }

        var boundAddr = sockaddr_in()
        var addrLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        let nameRC = withUnsafeMutablePointer(to: &boundAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.getsockname(fd, saPtr, &addrLen)
            }
        }
        guard nameRC == 0 else {
            let err = errno
            Darwin.close(fd)
            throw CageProxyError.localListenerFailed("getsockname() errno=\(err)")
        }

        let assignedPort = UInt16(bigEndian: boundAddr.sin_port)

        lock.lock()
        self.localListenFD = fd
        self.localBoundPort = assignedPort
        self.localListenerRunning = true
        lock.unlock()

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.localAcceptLoop(serverFD: fd)
        }

        return assignedPort
    }

    func stopLocalListener() {
        var localToSever: [TrackedSession] = []
        lock.lock()
        let serverFD = localListenFD
        localListenFD = -1
        localBoundPort = 0
        localListenerRunning = false
        for (sid, sess) in activeSessions where sess.channel == .localProxy {
            localToSever.append(sess)
            activeSessions.removeValue(forKey: sid)
        }
        lock.unlock()

        if serverFD >= 0 {
            _ = Darwin.shutdown(serverFD, SHUT_RDWR)
            Darwin.close(serverFD)
        }
        Self.severSessions(localToSever)
    }

    func shutdownGateway() {
        _ = setKillSwitch(engaged: true)
        stopLocalListener()
    }

    func updateBinding(
        upstream: UpstreamProxyEndpoint,
        remoteDNSHost: String? = nil,
        remoteDNSPort: UInt16? = nil,
        netns: String? = nil,
        severOnUpstreamChange: Bool = true
    ) {
        var sessionsToSever: [TrackedSession] = []
        lock.lock()
        let changed = (binding.upstream != upstream)
        binding.upstream = upstream
        if let remoteDNSHost, !remoteDNSHost.isEmpty {
            binding.remoteDNSHost = remoteDNSHost
        }
        if let remoteDNSPort, remoteDNSPort > 0 {
            binding.remoteDNSPort = remoteDNSPort
        }
        if let netns, !netns.isEmpty {
            binding.netns = netns
        }
        if changed && severOnUpstreamChange {
            sessionsToSever = Array(activeSessions.values)
            activeSessions.removeAll()
        }
        lock.unlock()

        if !sessionsToSever.isEmpty {
            Self.severSessions(sessionsToSever)
        }
    }

    @discardableResult
    func setKillSwitch(engaged: Bool) -> CageKillSwitchResult {
        let t0 = ContinuousClock.now
        var sessionsToSever: [TrackedSession] = []
        var cageIDCopy = ""

        lock.lock()
        cageIDCopy = binding.cageID
        killSwitchEngaged = engaged
        if engaged {
            sessionsToSever = Array(activeSessions.values)
            activeSessions.removeAll()
        }
        lock.unlock()

        var severedLocal = 0
        var severedVsock = 0
        for sess in sessionsToSever {
            switch sess.channel {
            case .localProxy:
                severedLocal += 1
            case .vsock:
                severedVsock += 1
            }
        }

        Self.severSessions(sessionsToSever)

        let dur = t0.duration(to: ContinuousClock.now)
        let elapsedMs = Double(dur.components.seconds) * 1000.0
            + Double(dur.components.attoseconds) / 1_000_000_000_000_000.0

        return CageKillSwitchResult(
            cageID: cageIDCopy,
            killSwitchEngaged: engaged,
            severedLocalSessions: severedLocal,
            severedVsockSessions: severedVsock,
            severElapsedMs: elapsedMs
        )
    }

    private static func severSessions(_ sessions: [TrackedSession]) {
        for session in sessions {
            if session.channel == .localProxy && session.primaryClientFD >= 0 {
                // Force immediate TCP RST on local 127.0.0.1 socket so WebContentsView / curl
                // aborts in <5ms instead of lingering in half-closed state.
                var rst = linger(l_onoff: 1, l_linger: 0)
                _ = Darwin.setsockopt(
                    session.primaryClientFD,
                    SOL_SOCKET,
                    SO_LINGER,
                    &rst,
                    socklen_t(MemoryLayout<linger>.size)
                )
            }
            for fd in session.fds where fd >= 0 {
                _ = Darwin.shutdown(fd, SHUT_RDWR)
            }
            session.vsockBox?.connection.close()
        }
    }

    func isKillSwitchEngaged() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return killSwitchEngaged
    }

    func endpointInfo() -> CageGatewayEndpointInfo {
        lock.lock()
        defer { lock.unlock() }
        let host = "127.0.0.1"
        let port = localBoundPort
        return CageGatewayEndpointInfo(
            cageID: binding.cageID,
            netns: binding.netns,
            localProxyHost: host,
            localProxyPort: port,
            socks5ProxyURL: "socks5://\(host):\(port)",
            socks5hProxyURL: "socks5h://\(host):\(port)",
            httpProxyURL: "http://\(host):\(port)",
            vsockPort: binding.vsockPort,
            vsockAttached: vsockAttachedFlag,
            gatewayDNSIPv4: binding.gatewayDNSIPv4,
            tunIPv4: binding.tunIPv4,
            tunCIDR: binding.tunCIDR,
            bridgePort: binding.bridgePort,
            remoteDNSHost: binding.remoteDNSHost,
            remoteDNSPort: binding.remoteDNSPort,
            upstreamProxy: binding.upstream.redactedDescription,
            killSwitchEngaged: killSwitchEngaged
        )
    }

    func snapshotMetrics() -> CageGatewayMetrics {
        lock.lock()
        defer { lock.unlock() }
        var activeLocal = 0
        var activeVsock = 0
        for sess in activeSessions.values {
            switch sess.channel {
            case .localProxy:
                activeLocal += 1
            case .vsock:
                activeVsock += 1
            }
        }
        return CageGatewayMetrics(
            cageID: binding.cageID,
            localProxyHost: "127.0.0.1",
            localProxyPort: localBoundPort,
            vsockPort: binding.vsockPort,
            vsockAttached: vsockAttachedFlag,
            upstreamProxy: binding.upstream.redactedDescription,
            killSwitchEngaged: killSwitchEngaged,
            activeSessions: activeSessions.count,
            activeLocalSessions: activeLocal,
            activeVsockSessions: activeVsock,
            totalAcceptedConnections: localAcceptedConnections + vsockAcceptedConnections,
            localAcceptedConnections: localAcceptedConnections,
            vsockAcceptedConnections: vsockAcceptedConnections,
            tcpConnectRequests: tcpConnectRequests,
            localSocks5Requests: localSocks5Requests,
            localHttpConnectRequests: localHttpConnectRequests,
            localHttpForwardRequests: localHttpForwardRequests,
            rejectedLocalUdpAssociateRequests: rejectedLocalUdpAssociateRequests,
            udpDnsTranslatedQueries: udpDnsTranslatedQueries,
            blockedNonDnsUdpFrames: blockedNonDnsUdpFrames,
            rejectedByKillSwitch: rejectedByKillSwitch,
            upstreamFailures: upstreamFailures
        )
    }

    // MARK: - Entrance 1: Host Local Loopback Proxy (`127.0.0.1:<ephemeral_port>`)

    private func localAcceptLoop(serverFD: Int32) {
        while true {
            var clientAddr = sockaddr_in()
            var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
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
            _ = Darwin.setsockopt(clientFD, IPPROTO_TCP, TCP_NODELAY, &yes, socklen_t(MemoryLayout<Int32>.size))

            lock.lock()
            let running = localListenerRunning
            let ksEngaged = killSwitchEngaged
            if !running {
                lock.unlock()
                Darwin.close(clientFD)
                break
            }
            if ksEngaged {
                rejectedByKillSwitch += 1
                lock.unlock()
                var rst = linger(l_onoff: 1, l_linger: 0)
                _ = Darwin.setsockopt(clientFD, SOL_SOCKET, SO_LINGER, &rst, socklen_t(MemoryLayout<linger>.size))
                _ = Darwin.shutdown(clientFD, SHUT_RDWR)
                Darwin.close(clientFD)
                continue
            }

            let sessionID = nextSessionID
            nextSessionID += 1
            localAcceptedConnections += 1
            activeSessions[sessionID] = TrackedSession(
                id: sessionID,
                channel: .localProxy,
                primaryClientFD: clientFD,
                fds: [clientFD],
                vsockBox: nil
            )
            lock.unlock()

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.serveLocalProxySession(sessionID: sessionID, clientFD: clientFD)
            }
        }
    }

    private func serveLocalProxySession(sessionID: UInt64, clientFD: Int32) {
        defer {
            finishSession(sessionID: sessionID, primaryFD: clientFD, vsockBox: nil)
        }

        // Guard handshake read with an 8-second timeout so idle half-opened clients don't leak FDs
        var handshakeTv = timeval(tv_sec: 8, tv_usec: 0)
        _ = Darwin.setsockopt(clientFD, SOL_SOCKET, SO_RCVTIMEO, &handshakeTv, socklen_t(MemoryLayout<timeval>.size))
        _ = Darwin.setsockopt(clientFD, SOL_SOCKET, SO_SNDTIMEO, &handshakeTv, socklen_t(MemoryLayout<timeval>.size))

        guard let firstByteArr = Self.readExact(fd: clientFD, count: 1) else {
            return
        }
        let firstByte = firstByteArr[0]

        guard !isKillSwitchEngaged() else {
            return
        }

        // Clear handshake read timeout on client socket before long-lived stream pumping
        var zeroTv = timeval(tv_sec: 0, tv_usec: 0)
        _ = Darwin.setsockopt(clientFD, SOL_SOCKET, SO_RCVTIMEO, &zeroTv, socklen_t(MemoryLayout<timeval>.size))
        _ = Darwin.setsockopt(clientFD, SOL_SOCKET, SO_SNDTIMEO, &zeroTv, socklen_t(MemoryLayout<timeval>.size))

        if firstByte == 0x05 {
            serveLocalSocks5Session(sessionID: sessionID, clientFD: clientFD)
        } else {
            serveLocalHTTPSession(sessionID: sessionID, clientFD: clientFD, firstByte: firstByte)
        }
    }

    private func serveLocalSocks5Session(sessionID: UInt64, clientFD: Int32) {
        // First byte 0x05 was already consumed during protocol auto-detection.
        guard let nMethodsArr = Self.readExact(fd: clientFD, count: 1) else {
            return
        }
        let nMethods = Int(nMethodsArr[0])
        guard nMethods > 0, let methods = Self.readExact(fd: clientFD, count: nMethods) else {
            return
        }
        guard methods.contains(0x00) else {
            _ = Self.writeAll(fd: clientFD, bytes: [0x05, 0xFF])
            return
        }
        guard Self.writeAll(fd: clientFD, bytes: [0x05, 0x00]) else {
            return
        }

        guard let reqHead = Self.readExact(fd: clientFD, count: 4), reqHead[0] == 0x05 else {
            return
        }
        let cmd = reqHead[1]
        let atyp = reqHead[3]
        guard let parsedTarget = Self.readSocks5Address(fd: clientFD, firstAtyp: atyp) else {
            return
        }

        guard !isKillSwitchEngaged() else {
            return
        }

        // Reject UDP ASSOCIATE (0x03) and any non-CONNECT command on Host local gateway port
        // to block non-proxied UDP / QUIC escape paths.
        guard cmd == 0x01 else {
            lock.lock()
            if cmd == 0x03 {
                rejectedLocalUdpAssociateRequests += 1
            }
            lock.unlock()
            _ = Self.writeAll(fd: clientFD, bytes: [0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            return
        }

        lock.lock()
        localSocks5Requests += 1
        tcpConnectRequests += 1
        let activeBinding = self.binding
        lock.unlock()

        var dstHost = parsedTarget.host
        var dstPort = parsedTarget.port
        if dstHost == activeBinding.gatewayDNSIPv4 && dstPort == 53 {
            dstHost = activeBinding.remoteDNSHost
            dstPort = activeBinding.remoteDNSPort
        }

        handleSocks5TCPConnect(
            sessionID: sessionID,
            clientFD: clientFD,
            targetHost: dstHost,
            targetPort: dstPort,
            upstream: activeBinding.upstream
        )
    }

    private func serveLocalHTTPSession(sessionID: UInt64, clientFD: Int32, firstByte: UInt8) {
        guard let parsed = Self.readHTTPProxyRequest(fd: clientFD, firstByte: firstByte) else {
            _ = Self.writeAll(
                fd: clientFD,
                bytes: Array("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".utf8)
            )
            return
        }

        guard !isKillSwitchEngaged() else {
            return
        }

        if parsed.method.uppercased() == "CONNECT" {
            lock.lock()
            localHttpConnectRequests += 1
            tcpConnectRequests += 1
            let activeUpstream = self.binding.upstream
            lock.unlock()

            let upstreamFD: Int32
            do {
                upstreamFD = try dialUpstreamTunnelForSession(
                    sessionID: sessionID,
                    targetHost: parsed.targetHost,
                    targetPort: parsed.targetPort,
                    upstream: activeUpstream,
                    clearReadTimeoutAfterHandshake: true
                )
            } catch {
                lock.lock()
                upstreamFailures += 1
                lock.unlock()
                if !isKillSwitchEngaged() {
                    _ = Self.writeAll(
                        fd: clientFD,
                        bytes: Array("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".utf8)
                    )
                }
                return
            }

            defer {
                unregisterUpstreamFD(upstreamFD, forSession: sessionID)
                Darwin.close(upstreamFD)
            }

            guard !isKillSwitchEngaged(),
                  Self.writeAll(fd: clientFD, bytes: Array("HTTP/1.1 200 Connection Established\r\n\r\n".utf8))
            else {
                return
            }

            if !parsed.leftoverBody.isEmpty {
                guard Self.writeAll(fd: upstreamFD, bytes: parsed.leftoverBody) else {
                    return
                }
            }

            Self.spliceFullDuplex(clientFD: clientFD, upstreamFD: upstreamFD)
        } else {
            // Plain HTTP proxy request (e.g. GET http://whoami.cage.test/json HTTP/1.1)
            lock.lock()
            localHttpForwardRequests += 1
            tcpConnectRequests += 1
            let activeUpstream = self.binding.upstream
            lock.unlock()

            let upstreamFD: Int32
            let outboundHeaderBytes: [UInt8]

            do {
                switch activeUpstream.scheme {
                case .socks5:
                    // Tunnel over SOCKS5 CONNECT (using ATYP=0x03 domain name — zero local DNS resolution!)
                    // and rewrite request line into origin-form for the target HTTP server.
                    upstreamFD = try dialUpstreamTunnelForSession(
                        sessionID: sessionID,
                        targetHost: parsed.targetHost,
                        targetPort: parsed.targetPort,
                        upstream: activeUpstream,
                        clearReadTimeoutAfterHandshake: true
                    )
                    outboundHeaderBytes = Self.serializeForwardedHTTPHeader(
                        parsed: parsed,
                        useAbsoluteProxyURI: false,
                        upstreamProxyAuth: nil
                    )

                case .http:
                    // Chain directly to upstream HTTP proxy in standard absolute-URI proxy form.
                    upstreamFD = try connectTCPForSession(
                        sessionID: sessionID,
                        host: activeUpstream.host,
                        port: activeUpstream.port,
                        clearReadTimeoutAfterConnect: true
                    )
                    let authValue: String?
                    if let user = activeUpstream.username, !user.isEmpty {
                        let creds = "\(user):\(activeUpstream.password ?? "")"
                        authValue = "Basic \(Data(creds.utf8).base64EncodedString())"
                    } else {
                        authValue = nil
                    }
                    outboundHeaderBytes = Self.serializeForwardedHTTPHeader(
                        parsed: parsed,
                        useAbsoluteProxyURI: true,
                        upstreamProxyAuth: authValue
                    )
                }
            } catch {
                lock.lock()
                upstreamFailures += 1
                lock.unlock()
                if !isKillSwitchEngaged() {
                    _ = Self.writeAll(
                        fd: clientFD,
                        bytes: Array("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".utf8)
                    )
                }
                return
            }

            defer {
                unregisterUpstreamFD(upstreamFD, forSession: sessionID)
                Darwin.close(upstreamFD)
            }

            guard !isKillSwitchEngaged(),
                  Self.writeAll(fd: upstreamFD, bytes: outboundHeaderBytes)
            else {
                return
            }

            if !parsed.leftoverBody.isEmpty {
                guard Self.writeAll(fd: upstreamFD, bytes: parsed.leftoverBody) else {
                    return
                }
            }

            Self.spliceFullDuplex(clientFD: clientFD, upstreamFD: upstreamFD)
        }
    }

    // MARK: - Entrance 2: Guest CLI `AF_VSOCK` Listener (`VZVirtioSocketListenerDelegate`)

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
            fputs("[CageUnifiedGateway] dup(fd=\(rawFD)) failed errno=\(err)\n", stderr)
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
        vsockAcceptedConnections += 1
        let box = ActiveVsockBox(connection)
        activeSessions[sessionID] = TrackedSession(
            id: sessionID,
            channel: .vsock,
            primaryClientFD: dupFD,
            fds: [dupFD],
            vsockBox: box
        )
        lock.unlock()

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.serveVsockSession(sessionID: sessionID, vsockFD: dupFD, box: box)
        }
        return true
    }

    private func serveVsockSession(
        sessionID: UInt64,
        vsockFD: Int32,
        box: ActiveVsockBox
    ) {
        defer {
            finishSession(sessionID: sessionID, primaryFD: vsockFD, vsockBox: box)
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
            let activeBinding = self.binding
            lock.unlock()

            var dstHost = parsedTarget.host
            var dstPort = parsedTarget.port
            if dstHost == activeBinding.gatewayDNSIPv4 && dstPort == 53 {
                dstHost = activeBinding.remoteDNSHost
                dstPort = activeBinding.remoteDNSPort
            }

            handleSocks5TCPConnect(
                sessionID: sessionID,
                clientFD: vsockFD,
                targetHost: dstHost,
                targetPort: dstPort,
                upstream: activeBinding.upstream
            )

        case 0x05:
            // hev-socks5-tunnel FWD_UDP (UDP-in-TCP): strictly translate port-53 DNS to remote TCP-53
            guard Self.writeAll(fd: vsockFD, bytes: [0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]) else {
                return
            }
            handleHevFwdUDP(sessionID: sessionID, vsockFD: vsockFD)

        default:
            _ = Self.writeAll(fd: vsockFD, bytes: [0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
        }
    }

    // MARK: - Shared Tunnel & Remote TCP-DNS Core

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

    private func finishSession(sessionID: UInt64, primaryFD: Int32, vsockBox: ActiveVsockBox?) {
        lock.lock()
        activeSessions.removeValue(forKey: sessionID)
        lock.unlock()
        if primaryFD >= 0 {
            Darwin.close(primaryFD)
        }
        vsockBox?.connection.close()
    }

    private func handleSocks5TCPConnect(
        sessionID: UInt64,
        clientFD: Int32,
        targetHost: String,
        targetPort: UInt16,
        upstream: UpstreamProxyEndpoint
    ) {
        let upstreamFD: Int32
        do {
            upstreamFD = try dialUpstreamTunnelForSession(
                sessionID: sessionID,
                targetHost: targetHost,
                targetPort: targetPort,
                upstream: upstream,
                clearReadTimeoutAfterHandshake: true
            )
        } catch {
            lock.lock()
            upstreamFailures += 1
            lock.unlock()
            if !isKillSwitchEngaged() {
                _ = Self.writeAll(fd: clientFD, bytes: [0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            }
            return
        }

        defer {
            unregisterUpstreamFD(upstreamFD, forSession: sessionID)
            Darwin.close(upstreamFD)
        }

        guard !isKillSwitchEngaged(),
              Self.writeAll(fd: clientFD, bytes: [0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
        else {
            return
        }

        Self.spliceFullDuplex(clientFD: clientFD, upstreamFD: upstreamFD)
    }

    private static func spliceFullDuplex(clientFD: Int32, upstreamFD: Int32) {
        let group = DispatchGroup()
        group.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            pumpBytes(from: clientFD, to: upstreamFD)
            _ = Darwin.shutdown(upstreamFD, SHUT_WR)
            group.leave()
        }

        pumpBytes(from: upstreamFD, to: clientFD)
        _ = Darwin.shutdown(clientFD, SHUT_WR)
        group.wait()
    }

    private final class VsockUDPFrameWriter: @unchecked Sendable {
        private let lock = NSLock()
        private let fd: Int32
        private var broken = false

        init(fd: Int32) {
            self.fd = fd
        }

        var isBroken: Bool {
            lock.lock()
            defer { lock.unlock() }
            return broken
        }

        func writeFrame(_ frame: [UInt8]) {
            lock.lock()
            defer { lock.unlock() }
            guard !broken else { return }
            if !CageUnifiedGateway.writeAll(fd: fd, bytes: frame) {
                broken = true
            }
        }
    }

    /// Translates `hev-socks5-tunnel` `FWD_UDP` (`cmd == 0x05`) port-53 DNS frames into
    /// concurrent RFC 1035 TCP-DNS queries sent strictly through the cage's bound upstream TCP proxy.
    /// Non-DNS UDP frames (port != 53) are blocked immediately.
    private func handleHevFwdUDP(sessionID: UInt64, vsockFD: Int32) {
        let frameWriter = VsockUDPFrameWriter(fd: vsockFD)
        let dnsGroup = DispatchGroup()
        let concurrencyGate = DispatchSemaphore(value: 32)

        while !isKillSwitchEngaged() && !frameWriter.isBroken {
            guard let prefix = Self.readExact(fd: vsockFD, count: 3) else {
                break
            }
            let datLen = (Int(prefix[0]) << 8) | Int(prefix[1])
            let hdrLen = Int(prefix[2])
            let addrLen = hdrLen - 3
            guard addrLen >= 4, datLen >= 0, datLen <= 65535,
                  let rawAddr = Self.readExact(fd: vsockFD, count: addrLen),
                  let udpPayload = Self.readExact(fd: vsockFD, count: datLen)
            else {
                break
            }

            guard let parsedAddr = Self.parseRawSocks5AddrBuffer(rawAddr) else {
                break
            }

            // Defense-in-depth: block any non-DNS UDP packet at the Host multiplexer boundary
            guard parsedAddr.port == 53 else {
                lock.lock()
                blockedNonDnsUdpFrames += 1
                lock.unlock()
                break
            }

            guard !isKillSwitchEngaged() else {
                break
            }

            lock.lock()
            udpDnsTranslatedQueries += 1
            let activeBinding = self.binding
            lock.unlock()

            let dnsHost = (parsedAddr.host == activeBinding.gatewayDNSIPv4)
                ? activeBinding.remoteDNSHost
                : parsedAddr.host
            let dnsPort = (parsedAddr.host == activeBinding.gatewayDNSIPv4)
                ? activeBinding.remoteDNSPort
                : parsedAddr.port

            concurrencyGate.wait()
            dnsGroup.enter()
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                defer {
                    concurrencyGate.signal()
                    dnsGroup.leave()
                }
                guard let self, !self.isKillSwitchEngaged(), !frameWriter.isBroken else { return }

                if let dnsReply = self.performRemoteTCPDNSQuery(
                    sessionID: sessionID,
                    dnsPayload: udpPayload,
                    remoteDNSHost: dnsHost,
                    remoteDNSPort: dnsPort,
                    upstream: activeBinding.upstream
                ) {
                    let frame = Self.encodeHevUDPFrame(rawAddr: rawAddr, payload: dnsReply)
                    frameWriter.writeFrame(frame)
                } else {
                    self.lock.lock()
                    self.upstreamFailures += 1
                    self.lock.unlock()
                    if !self.isKillSwitchEngaged(),
                       let servfail = Self.buildServfailDNSReply(for: udpPayload) {
                        let frame = Self.encodeHevUDPFrame(rawAddr: rawAddr, payload: servfail)
                        frameWriter.writeFrame(frame)
                    }
                }
            }
        }

        dnsGroup.wait()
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

        guard let upstreamFD = try? dialUpstreamTunnelForSession(
            sessionID: sessionID,
            targetHost: remoteDNSHost,
            targetPort: remoteDNSPort,
            upstream: upstream,
            clearReadTimeoutAfterHandshake: false
        ) else {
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

    // MARK: - Upstream Proxy Dialers (SOCKS5 & HTTP Proxy ONLY; ZERO Direct Fallback)

    private func dialUpstreamTunnelForSession(
        sessionID: UInt64,
        targetHost: String,
        targetPort: UInt16,
        upstream: UpstreamProxyEndpoint,
        clearReadTimeoutAfterHandshake: Bool
    ) throws -> Int32 {
        let fd = try connectTCPForSession(
            sessionID: sessionID,
            host: upstream.host,
            port: upstream.port,
            clearReadTimeoutAfterConnect: false
        )
        do {
            switch upstream.scheme {
            case .socks5:
                try Self.performUpstreamSocks5Handshake(
                    fd: fd,
                    targetHost: targetHost,
                    targetPort: targetPort,
                    username: upstream.username,
                    password: upstream.password
                )
            case .http:
                try Self.performUpstreamHTTPConnectHandshake(
                    fd: fd,
                    targetHost: targetHost,
                    targetPort: targetPort,
                    username: upstream.username,
                    password: upstream.password
                )
            }
            if isKillSwitchEngaged() {
                throw CageProxyError.upstreamConnectFailed("aborted by Kill Switch")
            }
            if clearReadTimeoutAfterHandshake {
                var zeroTv = timeval(tv_sec: 0, tv_usec: 0)
                _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &zeroTv, socklen_t(MemoryLayout<timeval>.size))
                _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &zeroTv, socklen_t(MemoryLayout<timeval>.size))
                var yes: Int32 = 1
                _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &yes, socklen_t(MemoryLayout<Int32>.size))
            }
            return fd
        } catch {
            unregisterUpstreamFD(fd, forSession: sessionID)
            Darwin.close(fd)
            throw error
        }
    }

    /// Connects strictly to the configured upstream proxy endpoint (`upstream.host:upstream.port`)
    /// and registers the socket FD under `sessionID` BEFORE `connect()` so an in-flight Kill Switch
    /// immediately aborts pending upstream dials as well.
    private func connectTCPForSession(
        sessionID: UInt64,
        host: String,
        port: UInt16,
        clearReadTimeoutAfterConnect: Bool
    ) throws -> Int32 {
        guard !isKillSwitchEngaged() else {
            throw CageProxyError.upstreamConnectFailed("Kill Switch engaged")
        }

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

                guard registerUpstreamFD(fd, forSession: sessionID) else {
                    Darwin.close(fd)
                    throw CageProxyError.upstreamConnectFailed("Kill Switch engaged")
                }

                if Darwin.connect(fd, info.pointee.ai_addr, info.pointee.ai_addrlen) == 0 {
                    if isKillSwitchEngaged() {
                        unregisterUpstreamFD(fd, forSession: sessionID)
                        Darwin.close(fd)
                        throw CageProxyError.upstreamConnectFailed("Kill Switch engaged")
                    }
                    if clearReadTimeoutAfterConnect {
                        var zeroTv = timeval(tv_sec: 0, tv_usec: 0)
                        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &zeroTv, socklen_t(MemoryLayout<timeval>.size))
                        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &zeroTv, socklen_t(MemoryLayout<timeval>.size))
                        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &yes, socklen_t(MemoryLayout<Int32>.size))
                    }
                    return fd
                }
                lastErrno = errno
                unregisterUpstreamFD(fd, forSession: sessionID)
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
            // ATYP = 0x03 DOMAINNAME -> remote DNS resolution on upstream proxy, zero macOS local DNS leak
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

    // MARK: - HTTP Proxy Parsing & Rewriting Helpers

    private static func readHTTPProxyRequest(fd: Int32, firstByte: UInt8) -> ParsedHTTPProxyRequest? {
        var raw = [firstByte]
        raw.reserveCapacity(1024)
        var chunk = [UInt8](repeating: 0, count: 4096)
        var headerEndIndex: Int?

        while raw.count < 65536 {
            if let idx = findHeaderDelimiterEnd(in: raw) {
                headerEndIndex = idx
                break
            }
            let n = chunk.withUnsafeMutableBytes { buf in
                Darwin.read(fd, buf.baseAddress!, buf.count)
            }
            if n < 0 {
                if errno == EINTR { continue }
                return nil
            }
            if n == 0 {
                break
            }
            raw.append(contentsOf: chunk[0..<n])
        }

        if headerEndIndex == nil {
            headerEndIndex = findHeaderDelimiterEnd(in: raw)
        }
        guard let endIdx = headerEndIndex else {
            return nil
        }

        let headerSlice = Array(raw[0..<endIdx])
        let leftover = endIdx < raw.count ? Array(raw[endIdx..<raw.count]) : []
        guard let headerString = String(bytes: headerSlice, encoding: .isoLatin1) else {
            return nil
        }

        let lines = headerString
            .components(separatedBy: "\r\n")
            .filter { !$0.isEmpty }
        guard let requestLine = lines.first else {
            return nil
        }

        let reqParts = requestLine.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
        guard reqParts.count == 3 else {
            return nil
        }

        let method = String(reqParts[0])
        let rawTarget = String(reqParts[1])
        let httpVersion = String(reqParts[2])
        guard httpVersion.uppercased().hasPrefix("HTTP/1.") else {
            return nil
        }

        let headerLines = Array(lines.dropFirst())
        let hostHeader = headerLines.first {
            $0.lowercased().hasPrefix("host:")
        }.map { line in
            String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
        }

        if method.uppercased() == "CONNECT" {
            guard let (host, port) = parseAuthorityHostPort(rawTarget, defaultPort: 443) else {
                return nil
            }
            return ParsedHTTPProxyRequest(
                method: method,
                rawTarget: rawTarget,
                httpVersion: httpVersion,
                targetHost: host,
                targetPort: port,
                originFormPath: "",
                headerLines: headerLines,
                leftoverBody: leftover
            )
        }

        let lowerTarget = rawTarget.lowercased()
        if lowerTarget.hasPrefix("http://") {
            let withoutScheme = String(rawTarget.dropFirst(7))
            let slashIdx = withoutScheme.firstIndex(of: "/")
            let authorityPart: String
            let pathPart: String
            if let slashIdx {
                authorityPart = String(withoutScheme[..<slashIdx])
                pathPart = String(withoutScheme[slashIdx...])
            } else {
                authorityPart = withoutScheme
                pathPart = "/"
            }
            guard let (host, port) = parseAuthorityHostPort(authorityPart, defaultPort: 80) else {
                return nil
            }
            return ParsedHTTPProxyRequest(
                method: method,
                rawTarget: rawTarget,
                httpVersion: httpVersion,
                targetHost: host,
                targetPort: port,
                originFormPath: pathPart.isEmpty ? "/" : pathPart,
                headerLines: headerLines,
                leftoverBody: leftover
            )
        } else if rawTarget.hasPrefix("/") || rawTarget == "*" {
            guard let hostHeader, !hostHeader.isEmpty,
                  let (host, port) = parseAuthorityHostPort(hostHeader, defaultPort: 80)
            else {
                return nil
            }
            return ParsedHTTPProxyRequest(
                method: method,
                rawTarget: rawTarget,
                httpVersion: httpVersion,
                targetHost: host,
                targetPort: port,
                originFormPath: rawTarget,
                headerLines: headerLines,
                leftoverBody: leftover
            )
        }

        return nil
    }

    private static func serializeForwardedHTTPHeader(
        parsed: ParsedHTTPProxyRequest,
        useAbsoluteProxyURI: Bool,
        upstreamProxyAuth: String?
    ) -> [UInt8] {
        let authority: String
        let isBracketedV6 = parsed.targetHost.contains(":")
        let formattedHost = isBracketedV6 ? "[\(parsed.targetHost)]" : parsed.targetHost
        if parsed.targetPort == 80 {
            authority = formattedHost
        } else {
            authority = "\(formattedHost):\(parsed.targetPort)"
        }

        let requestTarget = useAbsoluteProxyURI
            ? "http://\(authority)\(parsed.originFormPath)"
            : parsed.originFormPath

        var out = "\(parsed.method) \(requestTarget) HTTP/1.1\r\n"
        var sawHost = false

        for line in parsed.headerLines {
            let lower = line.lowercased()
            if lower.hasPrefix("proxy-connection:")
                || lower.hasPrefix("proxy-authorization:")
                || lower.hasPrefix("connection:")
                || lower.hasPrefix("keep-alive:") {
                continue
            }
            if lower.hasPrefix("host:") {
                sawHost = true
            }
            out += "\(line)\r\n"
        }

        if !sawHost {
            out += "Host: \(authority)\r\n"
        }
        if let upstreamProxyAuth {
            out += "Proxy-Authorization: \(upstreamProxyAuth)\r\n"
        }
        out += "Connection: close\r\n\r\n"
        return Array(out.utf8)
    }

    private static func findHeaderDelimiterEnd(in bytes: [UInt8]) -> Int? {
        guard bytes.count >= 4 else { return nil }
        for i in 3..<bytes.count {
            if bytes[i - 3] == 0x0D && bytes[i - 2] == 0x0A && bytes[i - 1] == 0x0D && bytes[i] == 0x0A {
                return i + 1
            }
        }
        return nil
    }

    private static func parseAuthorityHostPort(_ rawAuthority: String, defaultPort: UInt16) -> (String, UInt16)? {
        var authority = rawAuthority.trimmingCharacters(in: .whitespacesAndNewlines)
        if let atIdx = authority.lastIndex(of: "@") {
            authority = String(authority[authority.index(after: atIdx)...])
        }
        guard !authority.isEmpty else { return nil }

        if authority.hasPrefix("[") {
            guard let closeIdx = authority.firstIndex(of: "]") else { return nil }
            let host = String(authority[authority.index(after: authority.startIndex)..<closeIdx])
            guard !host.isEmpty else { return nil }
            let rest = authority[authority.index(after: closeIdx)...]
            if rest.isEmpty {
                return (host, defaultPort)
            }
            guard rest.first == ":",
                  let p = UInt16(rest.dropFirst()),
                  p > 0
            else {
                return nil
            }
            return (host, p)
        }

        if let colonIdx = authority.lastIndex(of: ":") {
            let host = String(authority[..<colonIdx])
            let portStr = String(authority[authority.index(after: colonIdx)...])
            guard !host.isEmpty, let p = UInt16(portStr), p > 0 else {
                return nil
            }
            return (host, p)
        }

        return (authority, defaultPort)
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

/// Host-side Web + CLI unified per-cage proxy gateway & synchronized physical Kill Switch controller.
///
/// For each active `cage_id`, `CageProxyMultiplexer` exposes:
/// 1. A loopback-only local proxy gateway `127.0.0.1:<ephemeral_port>` (auto-detecting SOCKS5 with
///    remote `ATYP=DOMAINNAME` DNS & `UDP ASSOCIATE` rejection + HTTP `CONNECT` / plain HTTP proxy)
///    for Electron `WebContentsView` (`session.setProxy()`);
/// 2. A dedicated `AF_VSOCK` listener (`5101`, `5102`, ...) for Guest Linux `netns` `hev-socks5-tunnel`
///    (including UDP-53 -> remote TCP-53 DNS translation).
///
/// Both entrances share 100% the same `UpstreamProxyEndpoint` and synchronized `<100ms` physical Kill Switch
/// with zero direct-connection fallback. Cages can be dynamically bound/unbound before or after VM startup.
@MainActor
public final class CageProxyMultiplexer: ObservableObject {
    public static let defaultCageAVsockPort: UInt32 = 5101
    public static let defaultCageBVsockPort: UInt32 = 5102

    private struct Entry {
        let slotIndex: Int
        let listener: VZVirtioSocketListener
        let gateway: CageUnifiedGateway
        var vsockMounted: Bool
    }

    private var entries: [String: Entry] = [:]
    private weak var attachedSocketDevice: VZVirtioSocketDevice?

    public init() {}

    /// Dynamically binds (or hot-updates) a cage's unified Web (`127.0.0.1:<port>`) + CLI (`vsock`) gateway.
    /// Does NOT require the VM to be running yet: if a VM is already attached, `vsock` is mounted immediately;
    /// otherwise `127.0.0.1:<port>` starts right away and `vsock` mounts automatically on `attachVirtualMachine(_:)`.
    @discardableResult
    public func bindGateway(
        cageID: String,
        upstream: UpstreamProxyEndpoint,
        netns: String? = nil,
        remoteDNSHost: String = "8.8.8.8",
        remoteDNSPort: UInt16 = 53,
        preferredLocalPort: UInt16 = 0,
        explicitVsockPort: UInt32? = nil,
        explicitGatewayDNSIPv4: String? = nil,
        killSwitchEngaged: Bool? = nil
    ) throws -> CageGatewayEndpointInfo {
        let trimmedID = cageID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedID.isEmpty else {
            throw CageProxyError.invalidCageID(cageID)
        }

        if var existing = entries[trimmedID] {
            if let explicitVsockPort, explicitVsockPort != existing.gateway.vsockPort {
                throw CageProxyError.vsockPortConflict(explicitVsockPort, existingCageID: trimmedID)
            }
            existing.gateway.updateBinding(
                upstream: upstream,
                remoteDNSHost: remoteDNSHost,
                remoteDNSPort: remoteDNSPort,
                netns: netns,
                severOnUpstreamChange: true
            )
            _ = try existing.gateway.startLocalListener(preferredPort: preferredLocalPort)
            if let killSwitchEngaged {
                _ = existing.gateway.setKillSwitch(engaged: killSwitchEngaged)
            }
            if let socketDevice = attachedSocketDevice, !existing.vsockMounted {
                socketDevice.setSocketListener(existing.listener, forPort: existing.gateway.vsockPort)
                existing.vsockMounted = true
                existing.gateway.setVsockAttached(true)
                entries[trimmedID] = existing
            }
            objectWillChange.send()
            return existing.gateway.endpointInfo()
        }

        let slotIndex = allocateNextSlotIndex(forCageID: trimmedID, explicitVsockPort: explicitVsockPort)
        let slot = CageNetworkSlot.make(
            cageID: trimmedID,
            slotIndex: slotIndex,
            explicitNetns: netns,
            explicitVsockPort: explicitVsockPort
        )

        if let conflictEntry = entries.first(where: { $0.value.gateway.vsockPort == slot.vsockPort }) {
            throw CageProxyError.vsockPortConflict(slot.vsockPort, existingCageID: conflictEntry.key)
        }

        let binding = CageProxyBinding(
            cageID: trimmedID,
            vsockPort: slot.vsockPort,
            gatewayDNSIPv4: explicitGatewayDNSIPv4 ?? slot.gatewayDNSIPv4,
            remoteDNSHost: remoteDNSHost,
            remoteDNSPort: remoteDNSPort,
            upstream: upstream,
            netns: slot.netns,
            tunIPv4: slot.tunIPv4,
            tunCIDR: slot.tunCIDR,
            bridgePort: slot.bridgePort,
            preferredLocalPort: preferredLocalPort
        )

        let gateway = CageUnifiedGateway(binding: binding)
        if let killSwitchEngaged, killSwitchEngaged {
            _ = gateway.setKillSwitch(engaged: true)
        }
        _ = try gateway.startLocalListener(preferredPort: preferredLocalPort)

        let listener = VZVirtioSocketListener()
        listener.delegate = gateway
        var mounted = false
        if let socketDevice = attachedSocketDevice {
            socketDevice.setSocketListener(listener, forPort: binding.vsockPort)
            mounted = true
            gateway.setVsockAttached(true)
        }

        entries[trimmedID] = Entry(
            slotIndex: slotIndex,
            listener: listener,
            gateway: gateway,
            vsockMounted: mounted
        )
        objectWillChange.send()
        return gateway.endpointInfo()
    }

    /// Unbinds a single cage gateway, severing all active Web + CLI connections and closing both listeners.
    public func unbindGateway(forCage cageID: String) throws {
        guard let entry = entries.removeValue(forKey: cageID) else {
            throw CageProxyError.unknownCage(cageID)
        }
        entry.gateway.shutdownGateway()
        if entry.vsockMounted {
            attachedSocketDevice?.removeSocketListener(forPort: entry.gateway.vsockPort)
            entry.gateway.setVsockAttached(false)
        }
        entry.listener.delegate = nil
        objectWillChange.send()
    }

    /// Attaches a running `VZVirtualMachine` so all currently bound (and subsequently bound) cages
    /// automatically mount their `AF_VSOCK` listeners onto the VM's `VZVirtioSocketDevice`.
    public func attachVirtualMachine(_ vm: VZVirtualMachine) throws {
        detachVirtualMachine()
        guard let socketDevice = vm.socketDevices.compactMap({ $0 as? VZVirtioSocketDevice }).first else {
            throw CageProxyError.missingSocketDevice
        }
        self.attachedSocketDevice = socketDevice

        for cageID in entries.keys.sorted() {
            guard var entry = entries[cageID] else { continue }
            socketDevice.setSocketListener(entry.listener, forPort: entry.gateway.vsockPort)
            entry.vsockMounted = true
            entry.gateway.setVsockAttached(true)
            entries[cageID] = entry
        }
        objectWillChange.send()
    }

    /// Detaches only the `VZVirtualMachine` `AF_VSOCK` listeners (e.g. when stopping the headless VM),
    /// while keeping all bound Host `127.0.0.1:<local_proxy_port>` gateways alive for Electron.
    public func detachVirtualMachine() {
        for cageID in entries.keys.sorted() {
            guard var entry = entries[cageID] else { continue }
            if entry.vsockMounted {
                attachedSocketDevice?.removeSocketListener(forPort: entry.gateway.vsockPort)
                entry.vsockMounted = false
                entry.gateway.setVsockAttached(false)
                entries[cageID] = entry
            }
        }
        attachedSocketDevice = nil
        objectWillChange.send()
    }

    /// Legacy batch attachment entrypoint used by Phase 0 Spike harnesses (`verify-0.2` / `verify-0.3`).
    public func attach(bindings: [CageProxyBinding], to vm: VZVirtualMachine) throws {
        unbindAll()
        try attachVirtualMachine(vm)
        for binding in bindings {
            _ = try bindGateway(
                cageID: binding.cageID,
                upstream: binding.upstream,
                netns: binding.netns,
                remoteDNSHost: binding.remoteDNSHost,
                remoteDNSPort: binding.remoteDNSPort,
                preferredLocalPort: binding.preferredLocalPort,
                explicitVsockPort: binding.vsockPort,
                explicitGatewayDNSIPv4: binding.gatewayDNSIPv4
            )
        }
    }

    @discardableResult
    public func setKillSwitch(engaged: Bool, forCage cageID: String) throws -> CageKillSwitchResult {
        guard let entry = entries[cageID] else {
            throw CageProxyError.unknownCage(cageID)
        }
        let result = entry.gateway.setKillSwitch(engaged: engaged)
        objectWillChange.send()
        return result
    }

    public func isKillSwitchEngaged(forCage cageID: String) -> Bool {
        entries[cageID]?.gateway.isKillSwitchEngaged() ?? false
    }

    public func updateUpstream(_ upstream: UpstreamProxyEndpoint, forCage cageID: String) throws {
        guard let entry = entries[cageID] else {
            throw CageProxyError.unknownCage(cageID)
        }
        entry.gateway.updateBinding(upstream: upstream, severOnUpstreamChange: true)
        objectWillChange.send()
    }

    public func endpointInfo(forCage cageID: String) -> CageGatewayEndpointInfo? {
        entries[cageID]?.gateway.endpointInfo()
    }

    public func allEndpoints() -> [CageGatewayEndpointInfo] {
        entries.keys.sorted().compactMap { entries[$0]?.gateway.endpointInfo() }
    }

    public func binding(forCage cageID: String) -> CageProxyBinding? {
        entries[cageID]?.gateway.currentBinding()
    }

    public func metrics(forCage cageID: String) -> CageGatewayMetrics? {
        entries[cageID]?.gateway.snapshotMetrics()
    }

    public func allMetrics() -> [CageGatewayMetrics] {
        entries.keys.sorted().compactMap { entries[$0]?.gateway.snapshotMetrics() }
    }

    public func unbindAll() {
        for (_, entry) in entries {
            entry.gateway.shutdownGateway()
            if entry.vsockMounted {
                attachedSocketDevice?.removeSocketListener(forPort: entry.gateway.vsockPort)
                entry.gateway.setVsockAttached(false)
            }
            entry.listener.delegate = nil
        }
        entries.removeAll()
        attachedSocketDevice = nil
        objectWillChange.send()
    }

    public func detachAll() {
        unbindAll()
    }

    private func allocateNextSlotIndex(forCageID cageID: String, explicitVsockPort: UInt32?) -> Int {
        let usedSlots = Set(entries.values.map(\.slotIndex))
        let usedVsockPorts = Set(entries.values.map { $0.gateway.vsockPort })

        if let explicitVsockPort, explicitVsockPort >= 5101 {
            let candidate = Int(explicitVsockPort - 5101)
            if !usedSlots.contains(candidate) && !usedVsockPorts.contains(explicitVsockPort) {
                return candidate
            }
        }

        if cageID == "cage-a" && !usedSlots.contains(0) && !usedVsockPorts.contains(5101) {
            return 0
        }
        if cageID == "cage-b" && !usedSlots.contains(1) && !usedVsockPorts.contains(5102) {
            return 1
        }

        var idx = 0
        while usedSlots.contains(idx) || usedVsockPorts.contains(UInt32(5101 + idx)) {
            idx += 1
        }
        return idx
    }
}
