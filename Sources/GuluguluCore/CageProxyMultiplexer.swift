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
    public var relay: UpstreamProxyEndpoint?
    public var upstream: UpstreamProxyEndpoint

    public init(
        cageID: String,
        vsockPort: UInt32,
        gatewayDNSIPv4: String,
        remoteDNSHost: String = "8.8.8.8",
        remoteDNSPort: UInt16 = 53,
        upstream: UpstreamProxyEndpoint,
        relay: UpstreamProxyEndpoint? = nil,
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
        self.relay = relay
        self.upstream = upstream
    }
}

/// Distinct physical Kill Switch lock sources.
/// - `.manual`: Explicitly toggled by the user; MUST NEVER be cleared by automatic wake/reconnect recovery!
/// - `.proxyDropped` / `.regionDrift` / `.sleepGuard`: System-enforced protective zero-leak locks.
public enum CageKillSwitchReason: String, Sendable, Codable, Equatable, Hashable, CaseIterable {
    case manual = "manual"
    case proxyDropped = "proxy_dropped"
    case regionDrift = "region_drift"
    case sleepGuard = "sleep_guard"

    public static let protectiveReasons: Set<CageKillSwitchReason> = [
        .proxyDropped,
        .regionDrift,
        .sleepGuard
    ]

    public var isProtectiveSystemLock: Bool {
        self != .manual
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
    public let relayProxy: String?
    public let upstreamProxy: String
    public let killSwitchEngaged: Bool
    public let manualKillSwitchEngaged: Bool
    public let killSwitchReasons: [String]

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
        case relayProxy = "relay_proxy"
        case upstreamProxy = "upstream_proxy"
        case killSwitchEngaged = "kill_switch_engaged"
        case manualKillSwitchEngaged = "manual_kill_switch_engaged"
        case killSwitchReasons = "kill_switch_reasons"
    }
}

public struct CageKillSwitchResult: Sendable, Codable, Equatable {
    public let cageID: String
    public let killSwitchEngaged: Bool
    public let manualKillSwitchEngaged: Bool
    public let killSwitchReasons: [String]
    public let severedLocalSessions: Int
    public let severedVsockSessions: Int
    public let severElapsedMs: Double

    enum CodingKeys: String, CodingKey {
        case cageID = "cage_id"
        case killSwitchEngaged = "kill_switch_engaged"
        case manualKillSwitchEngaged = "manual_kill_switch_engaged"
        case killSwitchReasons = "kill_switch_reasons"
        case severedLocalSessions = "severed_local_sessions"
        case severedVsockSessions = "severed_vsock_sessions"
        case severElapsedMs = "sever_elapsed_ms"
    }
}

public struct CageOAuthCallbackGrant: Sendable, Codable, Equatable {
    public let cageID: String
    public let port: UInt16
    public let ttlSeconds: Double
    public let remainingHits: Int
    public let expiresAt: String

    enum CodingKeys: String, CodingKey {
        case cageID = "cage_id"
        case port
        case ttlSeconds = "ttl_seconds"
        case remainingHits = "remaining_hits"
        case expiresAt = "expires_at"
    }
}

public struct CageGatewayMetrics: Sendable, Codable, Equatable {
    public let cageID: String
    public let localProxyHost: String
    public let localProxyPort: UInt16
    public let vsockPort: UInt32
    public let vsockAttached: Bool
    public let relayProxy: String?
    public let upstreamProxy: String
    public let killSwitchEngaged: Bool
    public let manualKillSwitchEngaged: Bool
    public let killSwitchReasons: [String]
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
    public let vsockDnsDomainUpgradedConnects: Int
    public let reverseDnsCacheEntries: Int
    public let blockedNonDnsUdpFrames: Int
    public let oauthLoopbackBridgedConnections: Int
    public let rejectedLoopbackRequests: Int
    public let rejectedByKillSwitch: Int
    public let upstreamFailures: Int
}

public enum CageProxyError: Error, LocalizedError {
    case invalidCageID(String)
    case invalidProxyURL(String)
    case unsupportedProxyScheme(String)
    case missingSocketDevice
    case unknownCage(String)
    case invalidOAuthCallbackPort(UInt16)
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
        case .invalidOAuthCallbackPort(let port):
            return "Invalid OAuth loopback callback port \(port) (must be in 1024...65535)"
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

// MARK: - Dedicated POSIX Thread Spawner (Zero DispatchQueue.global Dependency)

private final class PosixThreadBox: @unchecked Sendable {
    let name: String
    let onStart: (@Sendable (pthread_t) -> Void)?
    let body: @Sendable () -> Void

    init(
        name: String,
        onStart: (@Sendable (pthread_t) -> Void)? = nil,
        body: @escaping @Sendable () -> Void
    ) {
        self.name = name
        self.onStart = onStart
        self.body = body
    }
}

private func guluguluPosixThreadTrampoline(_ rawPtr: UnsafeMutableRawPointer) -> UnsafeMutableRawPointer? {
    let box = Unmanaged<PosixThreadBox>.fromOpaque(rawPtr).takeRetainedValue()
    if !box.name.isEmpty {
        _ = box.name.withCString { Darwin.pthread_setname_np($0) }
    }
    box.onStart?(Darwin.pthread_self())
    autoreleasepool {
        box.body()
    }
    return nil
}

internal func spawnDedicatedPosixThread(
    name: String,
    stackSize: Int = 512 * 1024,
    qos: qos_class_t = QOS_CLASS_USER_INITIATED,
    onStart: (@Sendable (pthread_t) -> Void)? = nil,
    _ body: @escaping @Sendable () -> Void
) {
    var attr = pthread_attr_t()
    Darwin.pthread_attr_init(&attr)
    defer { Darwin.pthread_attr_destroy(&attr) }

    _ = Darwin.pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED)
    // Apple Silicon requires 16KB page-aligned stack sizes for pthread_attr_setstacksize.
    let minStack = max(Int(PTHREAD_STACK_MIN), 65536)
    let alignedStack = max(minStack, (stackSize + 16383) & ~16383)
    _ = Darwin.pthread_attr_setstacksize(&attr, alignedStack)
    _ = Darwin.pthread_attr_set_qos_class_np(&attr, qos, 0)

    let box = PosixThreadBox(name: name, onStart: onStart, body: body)
    let opaque = Unmanaged.passRetained(box).toOpaque()
    var tid: pthread_t?
    let rc = Darwin.pthread_create(&tid, &attr, guluguluPosixThreadTrampoline, opaque)
    if rc != 0 {
        _ = Unmanaged<PosixThreadBox>.fromOpaque(opaque).takeRetainedValue()
        let fallback = Thread {
            if !name.isEmpty {
                _ = name.withCString { Darwin.pthread_setname_np($0) }
            }
            onStart?(Darwin.pthread_self())
            body()
        }
        fallback.qualityOfService = .userInitiated
        fallback.stackSize = alignedStack
        fallback.start()
    }
}

// MARK: - Low-Level Socket & ByteQueue Helpers

private enum CageChannelKind: Sendable {
    case localProxy
    case vsock
}

private final class ActiveVsockBox: @unchecked Sendable {
    let connection: VZVirtioSocketConnection
    init(_ connection: VZVirtioSocketConnection) {
        self.connection = connection
    }
}

private func configureNonBlockingSocket(_ fd: Int32, isTCP: Bool) {
    let flags = Darwin.fcntl(fd, F_GETFL, 0)
    if flags >= 0 && (flags & O_NONBLOCK) == 0 {
        _ = Darwin.fcntl(fd, F_SETFL, flags | O_NONBLOCK)
    }
    var yes: Int32 = 1
    _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
    if isTCP {
        _ = Darwin.setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &yes, socklen_t(MemoryLayout<Int32>.size))
    }
}

/// Compact amortized O(1) FIFO byte buffer that releases backing heap memory once drained,
/// ensuring idle HTTP/HTTPS Keep-Alive connections consume zero lingering buffer RAM.
private struct ByteQueue {
    private var storage: [UInt8] = []
    private var head: Int = 0

    var count: Int { storage.count - head }
    var isEmpty: Bool { head >= storage.count }

    var unreadSlice: ArraySlice<UInt8> {
        storage[head..<storage.count]
    }

    subscript(offset: Int) -> UInt8 {
        storage[head + offset]
    }

    mutating func append(_ bytes: [UInt8]) {
        guard !bytes.isEmpty else { return }
        compactIfNeeded()
        storage.append(contentsOf: bytes)
    }

    mutating func append(_ slice: ArraySlice<UInt8>) {
        guard !slice.isEmpty else { return }
        compactIfNeeded()
        storage.append(contentsOf: slice)
    }

    mutating func append(_ ptr: UnsafePointer<UInt8>, count: Int) {
        guard count > 0 else { return }
        compactIfNeeded()
        storage.append(contentsOf: UnsafeBufferPointer(start: ptr, count: count))
    }

    mutating func consume(_ n: Int) {
        guard n > 0 else { return }
        head = min(storage.count, head + n)
        if head >= storage.count {
            head = 0
            if storage.capacity > 16384 {
                storage = []
            } else {
                storage.removeAll(keepingCapacity: true)
            }
        }
    }

    mutating func takeAllBytes() -> [UInt8] {
        guard head < storage.count else {
            clearAndRelease()
            return []
        }
        let out = Array(storage[head..<storage.count])
        clearAndRelease()
        return out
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
        if head > 0 && (head >= 8192 || head * 2 >= storage.count) {
            storage.removeFirst(head)
            head = 0
        }
    }
}

// MARK: - Non-Blocking Upstream Proxy Endpoint Address Cache & Resolver

private struct ResolvedSockAddr: Sendable {
    let family: Int32
    let bytes: [UInt8]

    static func parseLiteral(host: String, port: UInt16) -> ResolvedSockAddr? {
        var addr4 = in_addr()
        if host.withCString({ inet_pton(AF_INET, $0, &addr4) }) == 1 {
            var sin = sockaddr_in()
            sin.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            sin.sin_family = sa_family_t(AF_INET)
            sin.sin_port = port.bigEndian
            sin.sin_addr = addr4
            let raw = withUnsafeBytes(of: &sin) { Array($0) }
            return ResolvedSockAddr(family: AF_INET, bytes: raw)
        }

        let cleanV6: String
        if host.hasPrefix("[") && host.hasSuffix("]") {
            cleanV6 = String(host.dropFirst().dropLast())
        } else {
            cleanV6 = host
        }
        var addr6 = in6_addr()
        if cleanV6.withCString({ inet_pton(AF_INET6, $0, &addr6) }) == 1 {
            var sin6 = sockaddr_in6()
            sin6.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
            sin6.sin6_family = sa_family_t(AF_INET6)
            sin6.sin6_port = port.bigEndian
            sin6.sin6_addr = addr6
            let raw = withUnsafeBytes(of: &sin6) { Array($0) }
            return ResolvedSockAddr(family: AF_INET6, bytes: raw)
        }

        return nil
    }

    func connectSocket(_ fd: Int32) -> Int32 {
        bytes.withUnsafeBytes { rawBuf in
            let saPtr = rawBuf.baseAddress!.assumingMemoryBound(to: sockaddr.self)
            return Darwin.connect(fd, saPtr, socklen_t(bytes.count))
        }
    }
}

/// Resolves ONLY the configured upstream proxy endpoint (`upstream.host:upstream.port`) — NEVER target domains.
/// IPv4/IPv6 literals and cached proxy hostnames resolve synchronously in ~50ns with zero blocking;
/// uncached proxy hostnames resolve asynchronously on dedicated POSIX threads without ever touching GCD global queues.
private final class UpstreamProxyAddressResolver: @unchecked Sendable {
    static let shared = UpstreamProxyAddressResolver()

    private struct HostPortKey: Hashable, Sendable {
        let host: String
        let port: UInt16
    }

    private struct CacheEntry {
        let addresses: [ResolvedSockAddr]
        let expiresAt: ContinuousClock.Instant
    }

    private let lock = NSLock()
    private let cond = NSCondition()
    private var cache: [HostPortKey: CacheEntry] = [:]
    private var inflightCallbacks: [HostPortKey: [@Sendable ([ResolvedSockAddr]) -> Void]] = [:]
    private var pendingJobs: [HostPortKey] = []
    private var workersStarted = false

    private init() {}

    func resolveImmediate(host: String, port: UInt16) -> [ResolvedSockAddr]? {
        if let literal = ResolvedSockAddr.parseLiteral(host: host, port: port) {
            return [literal]
        }
        let key = HostPortKey(host: host.lowercased(), port: port)
        let now = ContinuousClock.now
        lock.lock()
        defer { lock.unlock() }
        if let entry = cache[key], entry.expiresAt > now, !entry.addresses.isEmpty {
            return entry.addresses
        }
        return nil
    }

    func invalidate(host: String, port: UInt16) {
        let key = HostPortKey(host: host.lowercased(), port: port)
        lock.lock()
        cache.removeValue(forKey: key)
        lock.unlock()
    }

    func resolveAsync(
        host: String,
        port: UInt16,
        completion: @escaping @Sendable ([ResolvedSockAddr]) -> Void
    ) {
        if let immediate = resolveImmediate(host: host, port: port) {
            completion(immediate)
            return
        }

        let key = HostPortKey(host: host.lowercased(), port: port)
        var shouldEnqueueJob = false

        lock.lock()
        if var existing = inflightCallbacks[key] {
            existing.append(completion)
            inflightCallbacks[key] = existing
        } else {
            inflightCallbacks[key] = [completion]
            shouldEnqueueJob = true
        }
        let needStartWorkers = !workersStarted
        if needStartWorkers {
            workersStarted = true
        }
        lock.unlock()

        if needStartWorkers {
            for idx in 0..<2 {
                spawnDedicatedPosixThread(
                    name: "gulugulu.proxy-dns.\(idx)",
                    stackSize: 256 * 1024
                ) { [weak self] in
                    self?.workerLoop()
                }
            }
        }

        if shouldEnqueueJob {
            cond.lock()
            pendingJobs.append(key)
            cond.signal()
            cond.unlock()
        }
    }

    private func workerLoop() {
        while true {
            cond.lock()
            while pendingJobs.isEmpty {
                cond.wait()
            }
            let job = pendingJobs.removeFirst()
            cond.unlock()

            let resolved = Self.blockingGetAddrInfo(host: job.host, port: job.port)
            let expires = ContinuousClock.now.advanced(by: .seconds(30))

            lock.lock()
            if !resolved.isEmpty {
                cache[job] = CacheEntry(addresses: resolved, expiresAt: expires)
            }
            let callbacks = inflightCallbacks.removeValue(forKey: job) ?? []
            lock.unlock()

            for cb in callbacks {
                cb(resolved)
            }
        }
    }

    private static func blockingGetAddrInfo(host: String, port: UInt16) -> [ResolvedSockAddr] {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = SOCK_STREAM
        hints.ai_protocol = IPPROTO_TCP

        var resPtr: UnsafeMutablePointer<addrinfo>?
        let gai = Darwin.getaddrinfo(host, String(port), &hints, &resPtr)
        guard gai == 0, let first = resPtr else {
            return []
        }
        defer { Darwin.freeaddrinfo(first) }

        var out: [ResolvedSockAddr] = []
        var cur: UnsafeMutablePointer<addrinfo>? = first
        while let info = cur {
            if let sa = info.pointee.ai_addr, info.pointee.ai_addrlen > 0 {
                let raw = Array(
                    UnsafeBufferPointer(
                        start: UnsafeRawPointer(sa).assumingMemoryBound(to: UInt8.self),
                        count: Int(info.pointee.ai_addrlen)
                    )
                )
                out.append(ResolvedSockAddr(family: info.pointee.ai_family, bytes: raw))
            }
            cur = info.pointee.ai_next
        }
        return out
    }
}

// MARK: - Thread-Safe Session FD Handle (Race-Free <10ms Kill Switch Severing)

/// Coordinates mutual exclusion between cross-thread Kill Switch `SO_LINGER` + `shutdown(SHUT_RDWR)`
/// and `KqueueProxyShard` `Darwin.close(fd)`, guaranteeing zero FD recycling races and `< 10ms` instant severing.
private final class SharedSessionHandle: @unchecked Sendable {
    let sessionID: UInt64
    let shardIndex: Int
    let channel: CageChannelKind
    let vsockBox: ActiveVsockBox?

    private let fdLock = NSLock()
    private var clientFD: Int32
    private var upstreamFD: Int32 = -1
    private var upstreamVsockBox: ActiveVsockBox?
    private var dnsFDs: [UInt64: Int32] = [:]
    private var severedFlag: Bool = false

    init(
        sessionID: UInt64,
        shardIndex: Int,
        channel: CageChannelKind,
        clientFD: Int32,
        vsockBox: ActiveVsockBox?
    ) {
        self.sessionID = sessionID
        self.shardIndex = shardIndex
        self.channel = channel
        self.clientFD = clientFD
        self.vsockBox = vsockBox
    }

    var isSevered: Bool {
        fdLock.lock()
        defer { fdLock.unlock() }
        return severedFlag
    }

    var currentClientFD: Int32 {
        fdLock.lock()
        defer { fdLock.unlock() }
        return clientFD
    }

    var currentUpstreamFD: Int32 {
        fdLock.lock()
        defer { fdLock.unlock() }
        return upstreamFD
    }

    func attachUpstreamFD(_ fd: Int32, vsockBox: ActiveVsockBox? = nil) -> Bool {
        fdLock.lock()
        defer { fdLock.unlock() }
        if severedFlag || clientFD < 0 {
            return false
        }
        upstreamFD = fd
        upstreamVsockBox = vsockBox
        return true
    }

    func closeUpstreamFD(beforeClose: (Int32) -> Void) {
        fdLock.lock()
        let fd = upstreamFD
        upstreamFD = -1
        let upBox = upstreamVsockBox
        upstreamVsockBox = nil
        if fd >= 0 {
            beforeClose(fd)
            Darwin.close(fd)
        }
        fdLock.unlock()
        upBox?.connection.close()
    }

    func attachDNSFD(_ fd: Int32, queryID: UInt64) -> Bool {
        fdLock.lock()
        defer { fdLock.unlock() }
        if severedFlag || clientFD < 0 {
            return false
        }
        dnsFDs[queryID] = fd
        return true
    }

    func closeDNSFD(queryID: UInt64, beforeClose: (Int32) -> Void) {
        fdLock.lock()
        if let fd = dnsFDs.removeValue(forKey: queryID), fd >= 0 {
            beforeClose(fd)
            Darwin.close(fd)
        }
        fdLock.unlock()
    }

    func shutdownWriteClient() {
        fdLock.lock()
        if clientFD >= 0 {
            _ = Darwin.shutdown(clientFD, SHUT_WR)
        }
        fdLock.unlock()
    }

    func shutdownWriteUpstream() {
        fdLock.lock()
        if upstreamFD >= 0 {
            _ = Darwin.shutdown(upstreamFD, SHUT_WR)
        }
        fdLock.unlock()
    }

    /// Invoked synchronously by Kill Switch / unbind / upstream hot-swap to immediately
    /// emit TCP RST (`SO_LINGER={1,0}`) and `shutdown(SHUT_RDWR)` across all session sockets.
    func severImmediately() {
        fdLock.lock()
        severedFlag = true
        let cfd = clientFD
        let ufd = upstreamFD
        let dfds = Array(dnsFDs.values)

        if channel == .localProxy && cfd >= 0 {
            var rst = linger(l_onoff: 1, l_linger: 0)
            _ = Darwin.setsockopt(
                cfd,
                SOL_SOCKET,
                SO_LINGER,
                &rst,
                socklen_t(MemoryLayout<linger>.size)
            )
        }
        if cfd >= 0 {
            _ = Darwin.shutdown(cfd, SHUT_RDWR)
        }
        if ufd >= 0 {
            _ = Darwin.shutdown(ufd, SHUT_RDWR)
        }
        for dfd in dfds where dfd >= 0 {
            _ = Darwin.shutdown(dfd, SHUT_RDWR)
        }
        let upBox = upstreamVsockBox
        fdLock.unlock()

        vsockBox?.connection.close()
        upBox?.connection.close()
    }

    /// Invoked on the owning `KqueueProxyShard` thread to atomically unregister and close all FDs.
    func closeAllFDs(beforeEachClose: (Int32) -> Void) {
        fdLock.lock()
        let cfd = clientFD
        clientFD = -1
        let ufd = upstreamFD
        upstreamFD = -1
        let upBox = upstreamVsockBox
        upstreamVsockBox = nil
        let dfds = Array(dnsFDs.values)
        dnsFDs.removeAll()

        if cfd >= 0 {
            beforeEachClose(cfd)
            Darwin.close(cfd)
        }
        if ufd >= 0 {
            beforeEachClose(ufd)
            Darwin.close(ufd)
        }
        for dfd in dfds where dfd >= 0 {
            beforeEachClose(dfd)
            Darwin.close(dfd)
        }
        fdLock.unlock()

        vsockBox?.connection.close()
        upBox?.connection.close()
    }
}

// MARK: - Wire Protocol Parsing & Serialization Helpers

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

private enum Socks5PacketParseResult {
    case needMore
    case invalid
    case parsed(code: UInt8, host: String, port: UInt16, consumed: Int)
}

private enum CageProxyWire {
    static let http400Response = Array(
        "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".utf8
    )
    static let http403Response = Array(
        "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".utf8
    )
    static let http502Response = Array(
        "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".utf8
    )
    static let http200ConnectResponse = Array(
        "HTTP/1.1 200 Connection Established\r\n\r\n".utf8
    )
    static let socks5NoAuthChosen: [UInt8] = [0x05, 0x00]
    static let socks5NoAcceptableAuth: [UInt8] = [0x05, 0xFF]
    static let socks5ReplySucceeded: [UInt8] = [0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]
    static let socks5ReplyGeneralFailure: [UInt8] = [0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]
    static let socks5ReplyConnectionNotAllowed: [UInt8] = [0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0]
    static let socks5ReplyConnectionRefused: [UInt8] = [0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]
    static let socks5ReplyCommandNotSupported: [UInt8] = [0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]

    private static func normalizeTargetHost(_ rawHost: String) -> String {
        var h = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if h.hasPrefix("[") && h.hasSuffix("]") && h.count >= 2 {
            h = String(h.dropFirst().dropLast())
        }
        while h.hasSuffix(".") {
            h = String(h.dropLast())
        }
        return h
    }

    /// Matches ANY loopback or unspecified destination (`localhost`, `*.localhost`, `127.0.0.0/8`,
    /// `0.0.0.0`, `::1`, `::`, `::ffff:127.0.0.0/104`) so loopback addresses are NEVER forwarded
    /// to an upstream proxy or resolved remotely.
    static func isLoopbackHost(_ rawHost: String) -> Bool {
        let h = normalizeTargetHost(rawHost)
        guard !h.isEmpty else { return false }
        if h == "localhost" || h.hasSuffix(".localhost") {
            return true
        }
        var addr4 = in_addr()
        if h.withCString({ inet_pton(AF_INET, $0, &addr4) }) == 1 {
            let ip = UInt32(bigEndian: addr4.s_addr)
            if ip == 0 || (ip >> 24) == 127 {
                return true
            }
            return false
        }
        var addr6 = in6_addr()
        if h.withCString({ inet_pton(AF_INET6, $0, &addr6) }) == 1 {
            let b = withUnsafeBytes(of: &addr6) { Array($0) }
            guard b.count == 16 else { return false }
            let first15Zero = b[0..<15].allSatisfy { $0 == 0 }
            if first15Zero && (b[15] == 0 || b[15] == 1) {
                return true
            }
            // IPv4-mapped IPv6 ::ffff:127.x.x.x or ::ffff:0.0.0.0
            let isV4Mapped = b[0..<10].allSatisfy({ $0 == 0 }) && b[10] == 0xFF && b[11] == 0xFF
            if isV4Mapped && (b[12] == 127 || b[12..<16].allSatisfy({ $0 == 0 })) {
                return true
            }
        }
        return false
    }

    /// Strict OAuth 2.0 loopback redirect target (`localhost`, `127.0.0.1`, or `::1`).
    static func isAllowedOAuthLoopbackHost(_ rawHost: String) -> Bool {
        let h = normalizeTargetHost(rawHost)
        if h == "localhost" || h == "127.0.0.1" || h == "::1" {
            return true
        }
        var addr6 = in6_addr()
        if h.withCString({ inet_pton(AF_INET6, $0, &addr6) }) == 1 {
            let b = withUnsafeBytes(of: &addr6) { Array($0) }
            if b.count == 16 && b[0..<15].allSatisfy({ $0 == 0 }) && b[15] == 1 {
                return true
            }
        }
        return false
    }

    /// Parses a SOCKS5 request (`VER CMD RSV ATYP ADDR PORT`) or reply (`VER REP RSV ATYP ADDR PORT`) from `buf`.
    static func parseSocks5Packet(_ buf: ByteQueue) -> Socks5PacketParseResult {
        let available = buf.count
        guard available >= 4 else { return .needMore }
        guard buf[0] == 0x05 else { return .invalid }
        let code = buf[1]
        let atyp = buf[3]

        switch atyp {
        case 0x01:
            guard available >= 10 else { return .needMore }
            let host = "\(buf[4]).\(buf[5]).\(buf[6]).\(buf[7])"
            let port = (UInt16(buf[8]) << 8) | UInt16(buf[9])
            return .parsed(code: code, host: host, port: port, consumed: 10)

        case 0x04:
            guard available >= 22 else { return .needMore }
            var ip6 = [UInt8](repeating: 0, count: 16)
            for i in 0..<16 {
                ip6[i] = buf[4 + i]
            }
            var strBuf = [UInt8](repeating: 0, count: Int(INET6_ADDRSTRLEN))
            let host = ip6.withUnsafeBytes { rawPtr -> String? in
                let cPtr = strBuf.withUnsafeMutableBytes { $0.baseAddress!.assumingMemoryBound(to: CChar.self) }
                guard inet_ntop(AF_INET6, rawPtr.baseAddress, cPtr, socklen_t(INET6_ADDRSTRLEN)) != nil else {
                    return nil
                }
                let nulIdx = strBuf.firstIndex(of: 0) ?? strBuf.count
                return String(decoding: strBuf[..<nulIdx], as: UTF8.self)
            }
            guard let host else { return .invalid }
            let port = (UInt16(buf[20]) << 8) | UInt16(buf[21])
            return .parsed(code: code, host: host, port: port, consumed: 22)

        case 0x03:
            guard available >= 5 else { return .needMore }
            let nameLen = Int(buf[4])
            let total = 4 + 1 + nameLen + 2
            guard available >= total else { return .needMore }
            var nameBytes = [UInt8](repeating: 0, count: nameLen)
            for i in 0..<nameLen {
                nameBytes[i] = buf[5 + i]
            }
            guard let host = String(bytes: nameBytes, encoding: .utf8) else {
                return .invalid
            }
            let port = (UInt16(buf[5 + nameLen]) << 8) | UInt16(buf[6 + nameLen])
            return .parsed(code: code, host: host, port: port, consumed: total)

        default:
            return .invalid
        }
    }

    static func buildUpstreamSocks5AuthPacket(username: String?, password: String?) -> [UInt8]? {
        guard let userBytes = username?.utf8, userBytes.count <= 255 else {
            return nil
        }
        let passBytes = Array((password ?? "").utf8)
        guard passBytes.count <= 255 else {
            return nil
        }
        var pkt: [UInt8] = [0x01, UInt8(userBytes.count)]
        pkt.append(contentsOf: userBytes)
        pkt.append(UInt8(passBytes.count))
        pkt.append(contentsOf: passBytes)
        return pkt
    }

    static func buildUpstreamSocks5ConnectRequest(targetHost: String, targetPort: UInt16) -> [UInt8]? {
        var req: [UInt8] = [0x05, 0x01, 0x00]
        let cleanHost: String
        if targetHost.hasPrefix("[") && targetHost.hasSuffix("]") && targetHost.count >= 2 {
            cleanHost = String(targetHost.dropFirst().dropLast())
        } else {
            cleanHost = targetHost
        }
        var ipv4 = in_addr()
        var ipv6 = in6_addr()
        if cleanHost.withCString({ inet_pton(AF_INET, $0, &ipv4) }) == 1 {
            req.append(0x01)
            withUnsafeBytes(of: &ipv4) { req.append(contentsOf: $0) }
        } else if cleanHost.withCString({ inet_pton(AF_INET6, $0, &ipv6) }) == 1 {
            req.append(0x04)
            withUnsafeBytes(of: &ipv6) { req.append(contentsOf: $0) }
        } else {
            // ATYP = 0x03 DOMAINNAME -> remote DNS resolution on upstream proxy, zero macOS local DNS leak
            let hostBytes = Array(cleanHost.utf8)
            guard hostBytes.count <= 255 else {
                return nil
            }
            req.append(0x03)
            req.append(UInt8(hostBytes.count))
            req.append(contentsOf: hostBytes)
        }
        req.append(UInt8((targetPort >> 8) & 0xFF))
        req.append(UInt8(targetPort & 0xFF))
        return req
    }

    static func buildUpstreamHTTPConnectRequest(
        targetHost: String,
        targetPort: UInt16,
        username: String?,
        password: String?
    ) -> [UInt8] {
        let authority = targetHost.contains(":") ? "[\(targetHost)]:\(targetPort)" : "\(targetHost):\(targetPort)"
        var req = "CONNECT \(authority) HTTP/1.1\r\nHost: \(authority)\r\nProxy-Connection: keep-alive\r\n"
        if let username, !username.isEmpty {
            let creds = "\(username):\(password ?? "")"
            let b64 = Data(creds.utf8).base64EncodedString()
            req += "Proxy-Authorization: Basic \(b64)\r\n"
        }
        req += "\r\n"
        return Array(req.utf8)
    }

    static func findHeaderDelimiterEnd(in buf: ByteQueue) -> Int? {
        let n = buf.count
        guard n >= 4 else { return nil }
        for i in 3..<n {
            if buf[i - 3] == 0x0D && buf[i - 2] == 0x0A && buf[i - 1] == 0x0D && buf[i] == 0x0A {
                return i + 1
            }
        }
        return nil
    }

    static func parseHTTPProxyRequest(from buf: inout ByteQueue, headerEndIndex: Int) -> ParsedHTTPProxyRequest? {
        let raw = buf.takeAllBytes()
        guard headerEndIndex <= raw.count else { return nil }
        let headerSlice = Array(raw[0..<headerEndIndex])
        let leftover = headerEndIndex < raw.count ? Array(raw[headerEndIndex..<raw.count]) : []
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

    static func serializeForwardedHTTPHeader(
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

    static func parseAuthorityHostPort(_ rawAuthority: String, defaultPort: UInt16) -> (String, UInt16)? {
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

    static func parseRawSocks5AddrBuffer(_ buf: [UInt8]) -> (host: String, port: UInt16)? {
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

    static func encodeHevUDPFrame(rawAddr: [UInt8], payload: [UInt8]) -> [UInt8] {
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

    static func buildServfailDNSReply(for query: [UInt8]) -> [UInt8]? {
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
        reply[2] = 0x80 | (query[2] & 0x79)
        reply[3] = 0x82
        reply[4] = 0x00
        reply[5] = 0x01
        for i in 6..<12 {
            reply[i] = 0x00
        }
        return reply
    }

    struct DNSResolvedIPv4Mapping: Sendable {
        let ipv4: String
        let domain: String
        let ttlSeconds: Int
    }

    /// Bounds-safe, compression-loop-proof RFC 1035 DNS response parser extracting `(IPv4 -> QNAME, clampedTTL)`
    /// mappings from `TYPE=A (1)` / `CLASS=IN (1)` / `RDLENGTH=4` answers so subsequent Guest `tun0` IPv4
    /// connections can be upgraded back to `ATYP=0x03 DOMAINNAME` when dialing commercial residential proxies.
    static func extractResolvedIPv4DomainMappings(from packet: [UInt8]) -> [DNSResolvedIPv4Mapping] {
        guard packet.count >= 12 else { return [] }
        // Must be QR=1 (response) with RCODE=0 (NOERROR)
        guard (packet[2] & 0x80) != 0, (packet[3] & 0x0F) == 0 else {
            return []
        }

        let qdCount = (Int(packet[4]) << 8) | Int(packet[5])
        let anCount = (Int(packet[6]) << 8) | Int(packet[7])
        guard (1...16).contains(qdCount), (1...128).contains(anCount) else {
            return []
        }

        var offset = 12
        var primaryQuestionDomain: String?

        for qIdx in 0..<qdCount {
            guard let (qName, afterName) = decodeDNSName(in: packet, startOffset: offset),
                  afterName + 4 <= packet.count
            else {
                return []
            }
            if qIdx == 0, isValidCacheableDomain(qName) {
                primaryQuestionDomain = qName
            }
            offset = afterName + 4
        }

        var results: [DNSResolvedIPv4Mapping] = []
        for _ in 0..<anCount {
            guard let (rrName, afterName) = decodeDNSName(in: packet, startOffset: offset),
                  afterName + 10 <= packet.count
            else {
                break
            }

            let rtype = (UInt16(packet[afterName]) << 8) | UInt16(packet[afterName + 1])
            let rclass = ((UInt16(packet[afterName + 2]) << 8) | UInt16(packet[afterName + 3])) & 0x7FFF
            let rawTTL = (UInt32(packet[afterName + 4]) << 24)
                | (UInt32(packet[afterName + 5]) << 16)
                | (UInt32(packet[afterName + 6]) << 8)
                | UInt32(packet[afterName + 7])
            let rdLength = (Int(packet[afterName + 8]) << 8) | Int(packet[afterName + 9])
            let rdataStart = afterName + 10
            guard rdataStart + rdLength <= packet.count else {
                break
            }
            offset = rdataStart + rdLength

            if rtype == 1 && rclass == 1 && rdLength == 4 {
                let o0 = packet[rdataStart]
                let o1 = packet[rdataStart + 1]
                let o2 = packet[rdataStart + 2]
                let o3 = packet[rdataStart + 3]
                guard isCacheableRoutableIPv4(o0, o1, o2, o3) else {
                    continue
                }
                let domainCandidate = primaryQuestionDomain ?? (isValidCacheableDomain(rrName) ? rrName : nil)
                guard let validDomain = domainCandidate else {
                    continue
                }
                let clampedTTL = Int(min(600, max(60, rawTTL)))
                results.append(
                    DNSResolvedIPv4Mapping(
                        ipv4: "\(o0).\(o1).\(o2).\(o3)",
                        domain: validDomain,
                        ttlSeconds: clampedTTL
                    )
                )
            }
        }

        return results
    }

    private static func decodeDNSName(
        in packet: [UInt8],
        startOffset: Int
    ) -> (name: String, nextOffset: Int)? {
        guard startOffset >= 0, startOffset < packet.count else { return nil }
        var cur = startOffset
        var nextOffsetAfterName = -1
        var jumped = false
        var pointerJumps = 0
        let maxPointerJumps = 16
        var labelCount = 0
        let maxLabels = 128
        var asciiOut: [UInt8] = []
        asciiOut.reserveCapacity(64)

        while true {
            guard cur < packet.count else { return nil }
            let lenByte = packet[cur]

            if lenByte == 0 {
                if !jumped {
                    nextOffsetAfterName = cur + 1
                }
                break
            }

            let topBits = lenByte & 0xC0
            if topBits == 0xC0 {
                guard cur + 1 < packet.count, pointerJumps < maxPointerJumps else {
                    return nil
                }
                let ptr = (Int(lenByte & 0x3F) << 8) | Int(packet[cur + 1])
                guard ptr < packet.count, ptr != cur else {
                    return nil
                }
                if !jumped {
                    nextOffsetAfterName = cur + 2
                    jumped = true
                }
                pointerJumps += 1
                cur = ptr
                continue
            } else if topBits != 0 {
                // Reject reserved/extended DNS label encodings (0x40 / 0x80)
                return nil
            }

            let labelLen = Int(lenByte)
            guard (1...63).contains(labelLen),
                  cur + 1 + labelLen <= packet.count,
                  labelCount < maxLabels
            else {
                return nil
            }

            if !asciiOut.isEmpty {
                asciiOut.append(0x2E) // '.'
            }
            for i in 0..<labelLen {
                var ch = packet[cur + 1 + i]
                if ch >= 0x41 && ch <= 0x5A {
                    ch &+= 32 // ASCII lowercase
                }
                let isAllowed = (ch >= 0x61 && ch <= 0x7A)
                    || (ch >= 0x30 && ch <= 0x39)
                    || ch == 0x2D
                    || ch == 0x5F
                guard isAllowed else {
                    return nil
                }
                asciiOut.append(ch)
            }

            guard asciiOut.count <= 253 else {
                return nil
            }
            labelCount += 1
            cur += 1 + labelLen
        }

        guard nextOffsetAfterName >= 0,
              let decoded = String(bytes: asciiOut, encoding: .utf8)
        else {
            return nil
        }
        return (decoded, nextOffsetAfterName)
    }

    private static func isValidCacheableDomain(_ domain: String) -> Bool {
        guard !domain.isEmpty, domain.count <= 253, domain.contains(".") else {
            return false
        }
        if domain == "localhost" || domain.hasSuffix(".localhost") {
            return false
        }
        var addr4 = in_addr()
        if domain.withCString({ inet_pton(AF_INET, $0, &addr4) }) == 1 {
            return false
        }
        var addr6 = in6_addr()
        if domain.withCString({ inet_pton(AF_INET6, $0, &addr6) }) == 1 {
            return false
        }
        return true
    }

    private static func isCacheableRoutableIPv4(
        _ o0: UInt8,
        _ o1: UInt8,
        _ o2: UInt8,
        _ o3: UInt8
    ) -> Bool {
        _ = (o2, o3)
        if o0 == 0 || o0 == 127 || o0 == 10 || o0 >= 224 {
            return false
        }
        if o0 == 172 && (16...31).contains(o1) {
            return false
        }
        if o0 == 192 && o1 == 168 {
            return false
        }
        if o0 == 169 && o1 == 254 {
            return false
        }
        if o0 == 100 && (64...127).contains(o1) {
            return false
        }
        return true
    }
}

// MARK: - Native Non-Blocking Sharded `kqueue` Event Loop Engine

/// Global fixed-thread non-blocking `kqueue` reactor pool (4 dedicated POSIX `pthread` shards).
///
/// Drives:
/// - All `127.0.0.1:<port>` listener accepts (`O_NONBLOCK`),
/// - Client SOCKS5 & HTTP proxy handshakes,
/// - Non-blocking upstream proxy dials (`SOCKS5` & `HTTP CONNECT`),
/// - Full-duplex zero-thread-per-connection stream splicing (`64 KB` scratch buffer + `EVFILT_WRITE` backpressure + `SHUT_WR` half-close),
/// - Guest `AF_VSOCK` `hev-socks5-tunnel` `FWD_UDP` port-53 -> remote TCP-53 DNS multiplexing.
///
/// Completely detached from `DispatchQueue.global` (immune to macOS libdispatch's 64-thread cap even with 500+ active Keep-Alive connections).
private final class KqueueProxyEngine: @unchecked Sendable {
    static let shared = KqueueProxyEngine(shardCount: 4)

    let shardCount: Int
    private let shards: [KqueueProxyShard]
    private let idLock = NSLock()
    private var nextListenerID: UInt64 = 1
    private var nextSessionID: UInt64 = 1

    private init(shardCount: Int) {
        Self.raiseOpenFileLimitIfNeeded()
        let count = max(2, shardCount)
        self.shardCount = count
        var built: [KqueueProxyShard] = []
        built.reserveCapacity(count)
        for idx in 0..<count {
            built.append(KqueueProxyShard(shardIndex: idx))
        }
        self.shards = built
        for shard in built {
            shard.start(engine: self)
        }
    }

    /// Raises macOS `RLIMIT_NOFILE` soft cap (often 256 under GUI `launchd`) so 500+ simultaneous
    /// Keep-Alive tunnels (1000+ socket FDs) never fail with `EMFILE`.
    private static func raiseOpenFileLimitIfNeeded() {
        var rl = Darwin.rlimit()
        guard Darwin.getrlimit(RLIMIT_NOFILE, &rl) == 0 else { return }
        let desired: rlim_t = 32768
        guard rl.rlim_cur < desired else { return }
        for candidate in [desired, rlim_t(OPEN_MAX), rlim_t(8192)] {
            var attempt = rl
            let ceiling = min(candidate, rl.rlim_max)
            guard ceiling > rl.rlim_cur else { continue }
            attempt.rlim_cur = ceiling
            if Darwin.setrlimit(RLIMIT_NOFILE, &attempt) == 0 {
                break
            }
        }
    }

    func allocateListenerID() -> UInt64 {
        idLock.lock()
        defer { idLock.unlock() }
        let id = nextListenerID
        nextListenerID += 1
        return id
    }

    func allocateSessionID() -> UInt64 {
        idLock.lock()
        defer { idLock.unlock() }
        let id = nextSessionID
        nextSessionID += 1
        return id
    }

    func shardIndex(forSessionID sessionID: UInt64) -> Int {
        Int(sessionID % UInt64(shardCount))
    }

    func registerListener(listenerID: UInt64, serverFD: Int32, gateway: CageUnifiedGateway) {
        let idx = Int(listenerID % UInt64(shardCount))
        shards[idx].enqueue(.addListener(listenerID: listenerID, serverFD: serverFD, gateway: gateway))
    }

    func unregisterAndCloseListener(listenerID: UInt64) {
        let idx = Int(listenerID % UInt64(shardCount))
        shards[idx].unregisterAndCloseListenerSync(listenerID: listenerID)
    }

    func enqueueSession(handle: SharedSessionHandle, gateway: CageUnifiedGateway) {
        shards[handle.shardIndex].enqueue(.addSession(handle: handle, gateway: gateway))
    }

    func severSessions(_ handles: [SharedSessionHandle]) {
        guard !handles.isEmpty else { return }
        var byShard: [[UInt64]] = Array(repeating: [], count: shardCount)
        for h in handles {
            byShard[h.shardIndex].append(h.sessionID)
        }
        for idx in 0..<shardCount where !byShard[idx].isEmpty {
            shards[idx].enqueue(.severSessions(byShard[idx]))
        }
    }
}

private final class KqueueProxyShard: @unchecked Sendable {
    private static let wakeupIdent: UInt64 = 1
    private static let timerIdent: UInt64 = 2
    private static let scratchBufferBytes: Int = 65536
    private static let spliceHighWaterBytes: Int = 131072
    private static let maxReadsPerEventTurn: Int = 4
    private static let handshakeTimeoutSeconds: Int = 20
    private static let halfCloseTimeoutSeconds: Int = 30
    private static let maxConcurrentDNSPerSession: Int = 64

    enum Command: @unchecked Sendable {
        case addListener(listenerID: UInt64, serverFD: Int32, gateway: CageUnifiedGateway)
        case removeListener(listenerID: UInt64, done: DispatchSemaphore?)
        case addSession(handle: SharedSessionHandle, gateway: CageUnifiedGateway)
        case severSessions([UInt64])
        case upstreamDNSResolved(sessionID: UInt64, addresses: [ResolvedSockAddr])
        case subDNSUpstreamResolved(sessionID: UInt64, queryID: UInt64, addresses: [ResolvedSockAddr])
        case guestLoopbackConnected(
            sessionID: UInt64,
            vsockFD: Int32,
            box: ActiveVsockBox?,
            cageID: String,
            port: UInt16,
            failed: Bool
        )
    }

    private enum FDOwner {
        case listener(UInt64)
        case sessionClient(UInt64)
        case sessionUpstream(UInt64)
        case dnsSubUpstream(sessionID: UInt64, queryID: UInt64)
    }

    private struct FDFilterState {
        var readAdded = false
        var readEnabled = false
        var writeAdded = false
        var writeEnabled = false
    }

    private enum ClientReplyMode {
        case socks5Connect
        case httpConnect
        case noneHttpForward
    }

    private enum SessionPhase {
        case localAutoDetect
        case socks5Greeting
        case socks5Request
        case localHTTPHeaders
        case dialingGuestLoopback
        case guestLoopbackHandshake
        case resolvingUpstream
        case connectingUpstream
        case upstreamSocks5Greeting
        case upstreamSocks5Auth
        case upstreamSocks5Connect
        case upstreamHTTPConnect
        case splicing
        case hevFwdUDP
        case flushingClientErrorAndClose
        case closed
    }

    private struct PendingDNSJob {
        let rawAddr: [UInt8]
        let udpPayload: [UInt8]
        let remoteDNSHost: String
        let remoteDNSPort: UInt16
        let relay: UpstreamProxyEndpoint?
        let upstream: UpstreamProxyEndpoint
    }

    private enum DNSSubPhase {
        case resolving
        case connecting
        case socks5Greeting
        case socks5Auth
        case socks5Connect
        case httpConnect
        case exchangingDNS
    }

    private final class DNSSubQuery {
        let queryID: UInt64
        let rawAddr: [UInt8]
        let udpPayload: [UInt8]
        let targetHost: String
        let targetPort: UInt16
        let relay: UpstreamProxyEndpoint?
        let upstream: UpstreamProxyEndpoint
        let deadline: ContinuousClock.Instant

        var fd: Int32 = -1
        var isOnRelayHop: Bool
        var phase: DNSSubPhase = .resolving
        var candidateAddrs: [ResolvedSockAddr] = []
        var inBuf = ByteQueue()
        var outBuf = ByteQueue()

        init(
            queryID: UInt64,
            rawAddr: [UInt8],
            udpPayload: [UInt8],
            targetHost: String,
            targetPort: UInt16,
            relay: UpstreamProxyEndpoint?,
            upstream: UpstreamProxyEndpoint,
            deadline: ContinuousClock.Instant
        ) {
            self.queryID = queryID
            self.rawAddr = rawAddr
            self.udpPayload = udpPayload
            self.targetHost = targetHost
            self.targetPort = targetPort
            self.relay = relay
            self.upstream = upstream
            self.isOnRelayHop = (relay != nil)
            self.deadline = deadline
        }
    }

    private final class ListenerContext {
        let listenerID: UInt64
        var serverFD: Int32
        weak var gateway: CageUnifiedGateway?

        init(listenerID: UInt64, serverFD: Int32, gateway: CageUnifiedGateway) {
            self.listenerID = listenerID
            self.serverFD = serverFD
            self.gateway = gateway
        }
    }

    private final class SessionContext {
        let handle: SharedSessionHandle
        weak var gateway: CageUnifiedGateway?

        var phase: SessionPhase
        var deadline: ContinuousClock.Instant?

        // Dial parameters
        var targetHost: String = ""
        var targetPort: UInt16 = 0
        var relay: UpstreamProxyEndpoint?
        var upstream: UpstreamProxyEndpoint?
        var isOnRelayHop: Bool = false
        var replyMode: ClientReplyMode = .socks5Connect
        var needsTunnelHandshake: Bool = true
        var candidateAddrs: [ResolvedSockAddr] = []

        // Bidirectional I/O buffers:
        // - During client handshake: `clientInBuf` collects client request, `bToABuf` queues replies to client.
        // - During upstream handshake: `upstreamInBuf` collects upstream reply, `aToBBuf` queues packets to upstream.
        // - During splicing: `aToBBuf` = client -> upstream, `bToABuf` = upstream -> client.
        var clientInBuf = ByteQueue()
        var upstreamInBuf = ByteQueue()
        var initialUpstreamPayload: [UInt8] = []
        var aToBBuf = ByteQueue()
        var bToABuf = ByteQueue()

        // Half-close & EOF flags
        var aReadEOF = false
        var aReadReset = false
        var bReadEOF = false
        var bReadReset = false
        var aWriteShutdown = false
        var bWriteShutdown = false

        // Guest `hev-socks5-tunnel` FWD_UDP state
        var nextDNSQueryID: UInt64 = 1
        var activeDNSQueries: [UInt64: DNSSubQuery] = [:]
        var pendingDNSJobs: [PendingDNSJob] = []

        init(handle: SharedSessionHandle, gateway: CageUnifiedGateway) {
            self.handle = handle
            self.gateway = gateway
            self.phase = (handle.channel == .localProxy) ? .localAutoDetect : .socks5Greeting
            self.deadline = ContinuousClock.now.advanced(by: .seconds(KqueueProxyShard.handshakeTimeoutSeconds))
        }
    }

    let shardIndex: Int
    private let kq: Int32
    private weak var engine: KqueueProxyEngine?

    private let cmdLock = NSLock()
    private var pendingCommands: [Command] = []
    private var wakeupArmed: Bool = false
    private var shardPthread: pthread_t?

    // Reactor thread-exclusive state
    private var listeners: [UInt64: ListenerContext] = [:]
    private var sessions: [UInt64: SessionContext] = [:]
    private var fdOwners: [Int32: FDOwner] = [:]
    private var fdFilters: [Int32: FDFilterState] = [:]
    private var pendingChanges: [kevent64_s] = []
    private var scratchBuffer = [UInt8](repeating: 0, count: KqueueProxyShard.scratchBufferBytes)

    init(shardIndex: Int) {
        self.shardIndex = shardIndex
        let created = Darwin.kqueue()
        precondition(created >= 0, "kqueue() creation failed errno=\(errno)")
        self.kq = created

        var initEvents = [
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
                data: 1000,
                udata: 0,
                ext: (0, 0)
            )
        ]
        _ = initEvents.withUnsafeMutableBufferPointer { buf in
            Darwin.kevent64(created, buf.baseAddress, Int32(buf.count), nil, 0, 0, nil)
        }
    }

    func start(engine: KqueueProxyEngine) {
        self.engine = engine
        spawnDedicatedPosixThread(
            name: "gulugulu.kqueue.\(shardIndex)",
            stackSize: 512 * 1024,
            onStart: { [weak self] tid in
                guard let self else { return }
                self.cmdLock.lock()
                self.shardPthread = tid
                self.cmdLock.unlock()
            },
            { [weak self] in
                self?.eventLoop()
            }
        )
    }

    func enqueue(_ command: Command) {
        var shouldTrigger = false
        cmdLock.lock()
        pendingCommands.append(command)
        if !wakeupArmed {
            wakeupArmed = true
            shouldTrigger = true
        }
        cmdLock.unlock()

        if shouldTrigger {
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

    func unregisterAndCloseListenerSync(listenerID: UInt64) {
        cmdLock.lock()
        let isOnShard = (shardPthread != nil && Darwin.pthread_equal(Darwin.pthread_self(), shardPthread!) != 0)
        cmdLock.unlock()

        if isOnShard {
            removeListenerOnShard(listenerID: listenerID)
            return
        }

        let done = DispatchSemaphore(value: 0)
        enqueue(.removeListener(listenerID: listenerID, done: done))
        done.wait()
    }

    // MARK: - Core Non-Blocking `kevent64` Loop

    private func eventLoop() {
        var eventBuf = [kevent64_s](
            repeating: kevent64_s(ident: 0, filter: 0, flags: 0, fflags: 0, data: 0, udata: 0, ext: (0, 0)),
            count: 256
        )

        while true {
            drainPendingCommands()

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
                continue
            }
            if nEvents == 0 {
                continue
            }

            var sweepTimeouts = false
            for i in 0..<Int(nEvents) {
                let ev = eventBuf[i]
                if (Int32(ev.flags) & EV_ERROR) != 0 {
                    continue
                }
                if ev.filter == Int16(EVFILT_USER) {
                    continue
                }
                if ev.filter == Int16(EVFILT_TIMER) {
                    sweepTimeouts = true
                    continue
                }

                let fd = Int32(truncatingIfNeeded: ev.ident)
                guard let owner = fdOwners[fd] else {
                    continue
                }

                switch owner {
                case .listener(let listenerID):
                    if ev.filter == Int16(EVFILT_READ) {
                        handleListenerReadable(listenerID: listenerID)
                    }

                case .sessionClient(let sessionID):
                    guard let sess = sessions[sessionID] else { continue }
                    handleClientEvent(session: sess, ev: ev)

                case .sessionUpstream(let sessionID):
                    guard let sess = sessions[sessionID] else { continue }
                    handleUpstreamEvent(session: sess, ev: ev)

                case .dnsSubUpstream(let sessionID, let queryID):
                    guard let sess = sessions[sessionID],
                          let sub = sess.activeDNSQueries[queryID]
                    else { continue }
                    handleDNSSubEvent(session: sess, sub: sub, ev: ev)
                }
            }

            if sweepTimeouts {
                handlePeriodicTimeoutSweep()
            }
        }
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
                case .addListener(let listenerID, let serverFD, let gateway):
                    if let old = listeners.removeValue(forKey: listenerID), old.serverFD >= 0 {
                        unregisterFDFromShard(old.serverFD)
                        Darwin.close(old.serverFD)
                    }
                    let ctx = ListenerContext(listenerID: listenerID, serverFD: serverFD, gateway: gateway)
                    listeners[listenerID] = ctx
                    fdOwners[serverFD] = .listener(listenerID)
                    setFDFilter(fd: serverFD, isRead: true, enabled: true)

                case .removeListener(let listenerID, let done):
                    removeListenerOnShard(listenerID: listenerID)
                    done?.signal()

                case .addSession(let handle, let gateway):
                    addSessionOnShard(handle: handle, gateway: gateway)

                case .severSessions(let ids):
                    for sid in ids {
                        if let sess = sessions[sid] {
                            closeSession(sess)
                        }
                    }

                case .upstreamDNSResolved(let sessionID, let addresses):
                    guard let sess = sessions[sessionID], sess.phase == .resolvingUpstream else {
                        continue
                    }
                    if sess.handle.isSevered || (sess.gateway?.isKillSwitchEngaged() ?? true) {
                        closeSession(sess)
                        continue
                    }
                    sess.candidateAddrs = addresses
                    tryConnectNextUpstreamAddr(session: sess)

                case .subDNSUpstreamResolved(let sessionID, let queryID, let addresses):
                    guard let sess = sessions[sessionID],
                          sess.phase == .hevFwdUDP,
                          let sub = sess.activeDNSQueries[queryID],
                          sub.phase == .resolving
                    else {
                        continue
                    }
                    if sess.handle.isSevered || (sess.gateway?.isKillSwitchEngaged() ?? true) {
                        closeSession(sess)
                        continue
                    }
                    sub.candidateAddrs = addresses
                    tryConnectNextDNSSubAddr(session: sess, sub: sub)

                case .guestLoopbackConnected(let sessionID, let vsockFD, let box, let cageID, let port, let failed):
                    guard let sess = sessions[sessionID], sess.phase == .dialingGuestLoopback else {
                        if vsockFD >= 0 { Darwin.close(vsockFD) }
                        box?.connection.close()
                        continue
                    }
                    if sess.handle.isSevered || (sess.gateway?.isKillSwitchEngaged() ?? true) {
                        if vsockFD >= 0 { Darwin.close(vsockFD) }
                        box?.connection.close()
                        closeSession(sess)
                        continue
                    }
                    if failed || vsockFD < 0 || box == nil {
                        if vsockFD >= 0 { Darwin.close(vsockFD) }
                        box?.connection.close()
                        failGuestLoopbackDial(session: sess)
                        continue
                    }
                    onGuestLoopbackVsockConnected(
                        session: sess,
                        vsockFD: vsockFD,
                        box: box!,
                        cageID: cageID,
                        port: port
                    )
                }
            }
        }
    }

    private func removeListenerOnShard(listenerID: UInt64) {
        guard let ctx = listeners.removeValue(forKey: listenerID) else { return }
        if ctx.serverFD >= 0 {
            unregisterFDFromShard(ctx.serverFD)
            Darwin.close(ctx.serverFD)
            ctx.serverFD = -1
        }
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
        if pendingChanges.count >= 128 {
            _ = pendingChanges.withUnsafeBufferPointer { buf in
                Darwin.kevent64(kq, buf.baseAddress, Int32(buf.count), nil, 0, 0, nil)
            }
            pendingChanges.removeAll(keepingCapacity: true)
        }
    }

    private func unregisterFDFromShard(_ fd: Int32) {
        fdOwners.removeValue(forKey: fd)
        fdFilters.removeValue(forKey: fd)
        if !pendingChanges.isEmpty {
            let targetIdent = UInt64(fd)
            pendingChanges.removeAll { $0.ident == targetIdent }
        }
    }

    // MARK: - Non-Blocking Listener Accept

    private func handleListenerReadable(listenerID: UInt64) {
        guard let ctx = listeners[listenerID], ctx.serverFD >= 0 else { return }
        guard let gateway = ctx.gateway, let engine = self.engine else {
            removeListenerOnShard(listenerID: listenerID)
            return
        }

        for _ in 0..<64 {
            var clientAddr = sockaddr_in()
            var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFD = withUnsafeMutablePointer(to: &clientAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.accept(ctx.serverFD, saPtr, &clientLen)
                }
            }
            if clientFD < 0 {
                let err = errno
                if err == EINTR { continue }
                break
            }

            configureNonBlockingSocket(clientFD, isTCP: true)

            guard let handle = gateway.registerAcceptedLocalClient(
                clientFD: clientFD,
                listenerID: listenerID,
                engine: engine
            ) else {
                continue
            }

            if handle.shardIndex == self.shardIndex {
                addSessionOnShard(handle: handle, gateway: gateway)
            } else {
                engine.enqueueSession(handle: handle, gateway: gateway)
            }
        }
    }

    private func addSessionOnShard(handle: SharedSessionHandle, gateway: CageUnifiedGateway) {
        let cfd = handle.currentClientFD
        if handle.isSevered || cfd < 0 || gateway.isKillSwitchEngaged() {
            handle.closeAllFDs { unregisterFDFromShard($0) }
            gateway.notifySessionFinished(sessionID: handle.sessionID)
            return
        }

        let sess = SessionContext(handle: handle, gateway: gateway)
        sessions[handle.sessionID] = sess
        fdOwners[cfd] = .sessionClient(handle.sessionID)
        setFDFilter(fd: cfd, isRead: true, enabled: true)
    }

    private func closeSession(_ session: SessionContext) {
        guard session.phase != .closed else { return }
        session.phase = .closed
        session.activeDNSQueries.removeAll()
        session.pendingDNSJobs.removeAll()
        session.clientInBuf.clearAndRelease()
        session.upstreamInBuf.clearAndRelease()
        session.aToBBuf.clearAndRelease()
        session.bToABuf.clearAndRelease()
        session.initialUpstreamPayload = []

        let sid = session.handle.sessionID
        sessions.removeValue(forKey: sid)
        session.handle.closeAllFDs { fd in
            unregisterFDFromShard(fd)
        }
        session.gateway?.notifySessionFinished(sessionID: sid)
    }

    // MARK: - Client Socket Event Handling (Handshake + Splicing + FWD_UDP)

    private func handleClientEvent(session: SessionContext, ev: kevent64_s) {
        if session.handle.isSevered || (session.gateway?.isKillSwitchEngaged() ?? true) {
            closeSession(session)
            return
        }

        switch session.phase {
        case .localAutoDetect, .socks5Greeting, .socks5Request, .localHTTPHeaders:
            if ev.filter == Int16(EVFILT_WRITE) {
                if !flushWriteQueue(&session.bToABuf, to: session.handle.currentClientFD) {
                    closeSession(session)
                    return
                }
                setFDFilter(fd: session.handle.currentClientFD, isRead: false, enabled: !session.bToABuf.isEmpty)
            }
            if ev.filter == Int16(EVFILT_READ) {
                handleClientHandshakeRead(session: session)
            }

        case .flushingClientErrorAndClose:
            if ev.filter == Int16(EVFILT_WRITE) || ev.filter == Int16(EVFILT_READ) {
                if !flushWriteQueue(&session.bToABuf, to: session.handle.currentClientFD) || session.bToABuf.isEmpty {
                    closeSession(session)
                }
            }

        case .splicing:
            let cfd = session.handle.currentClientFD
            if ev.filter == Int16(EVFILT_WRITE) {
                if !flushWriteQueue(&session.bToABuf, to: cfd) {
                    handleSpliceWriteFailure(session: session, failedClientSide: true)
                    return
                }
            }
            if ev.filter == Int16(EVFILT_READ) {
                pumpNonBlockingSplice(session: session, fromClientToUpstream: true)
                if session.phase == .closed { return }
            }
            syncSpliceFiltersAndHalfClose(session: session)

        case .hevFwdUDP:
            let cfd = session.handle.currentClientFD
            if ev.filter == Int16(EVFILT_WRITE) {
                if !flushWriteQueue(&session.bToABuf, to: cfd) {
                    closeSession(session)
                    return
                }
                setFDFilter(fd: cfd, isRead: false, enabled: !session.bToABuf.isEmpty)
                if session.aReadEOF && session.activeDNSQueries.isEmpty && session.bToABuf.isEmpty {
                    closeSession(session)
                    return
                }
            }
            if ev.filter == Int16(EVFILT_READ) {
                handleHevFwdUDPReadable(session: session)
            }

        case .dialingGuestLoopback, .guestLoopbackHandshake,
             .resolvingUpstream, .connectingUpstream,
             .upstreamSocks5Greeting, .upstreamSocks5Auth, .upstreamSocks5Connect, .upstreamHTTPConnect:
            // Flush any pending SOCKS5 greeting reply (`[0x05, 0x00]`) while dialing upstream
            if ev.filter == Int16(EVFILT_WRITE) {
                if !flushWriteQueue(&session.bToABuf, to: session.handle.currentClientFD) {
                    closeSession(session)
                    return
                }
                setFDFilter(fd: session.handle.currentClientFD, isRead: false, enabled: !session.bToABuf.isEmpty)
            }

        case .closed:
            break
        }
    }

    private func handleClientHandshakeRead(session: SessionContext) {
        let cfd = session.handle.currentClientFD
        guard cfd >= 0 else {
            closeSession(session)
            return
        }

        var sawEOF = false
        while session.clientInBuf.count < 65536 {
            let maxToRead = min(scratchBuffer.count, 65536 - session.clientInBuf.count)
            let n = scratchBuffer.withUnsafeMutableBytes { rawBuf in
                Darwin.read(cfd, rawBuf.baseAddress!, maxToRead)
            }
            if n > 0 {
                scratchBuffer.withUnsafeBufferPointer { ptr in
                    session.clientInBuf.append(ptr.baseAddress!, count: n)
                }
            } else if n == 0 {
                sawEOF = true
                break
            } else {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK { break }
                closeSession(session)
                return
            }
        }

        advanceClientHandshakeStateMachine(session: session, sawEOF: sawEOF)
    }

    private func advanceClientHandshakeStateMachine(session: SessionContext, sawEOF: Bool) {
        guard let gateway = session.gateway, !gateway.isKillSwitchEngaged(), !session.handle.isSevered else {
            closeSession(session)
            return
        }

        let cfd = session.handle.currentClientFD
        guard cfd >= 0 else {
            closeSession(session)
            return
        }

        stateLoop: while true {
            switch session.phase {
            case .localAutoDetect:
                guard !session.clientInBuf.isEmpty else {
                    if sawEOF { closeSession(session) }
                    return
                }
                if session.clientInBuf[0] == 0x05 {
                    session.phase = .socks5Greeting
                    continue stateLoop
                } else {
                    session.phase = .localHTTPHeaders
                    continue stateLoop
                }

            case .socks5Greeting:
                guard session.clientInBuf.count >= 2 else {
                    if sawEOF { closeSession(session) }
                    return
                }
                guard session.clientInBuf[0] == 0x05 else {
                    closeSession(session)
                    return
                }
                let nMethods = Int(session.clientInBuf[1])
                guard nMethods > 0 else {
                    closeSession(session)
                    return
                }
                guard session.clientInBuf.count >= 2 + nMethods else {
                    if sawEOF { closeSession(session) }
                    return
                }
                var supportsNoAuth = false
                for i in 0..<nMethods where session.clientInBuf[2 + i] == 0x00 {
                    supportsNoAuth = true
                    break
                }
                session.clientInBuf.consume(2 + nMethods)
                guard supportsNoAuth else {
                    sendClientErrorAndClose(session: session, bytes: CageProxyWire.socks5NoAcceptableAuth)
                    return
                }
                queueAndFlushToClient(session: session, bytes: CageProxyWire.socks5NoAuthChosen)
                if session.phase == .closed { return }
                session.phase = .socks5Request
                continue stateLoop

            case .socks5Request:
                switch CageProxyWire.parseSocks5Packet(session.clientInBuf) {
                case .needMore:
                    if sawEOF { closeSession(session) }
                    return

                case .invalid:
                    closeSession(session)
                    return

                case .parsed(let cmd, let parsedHost, let parsedPort, let consumed):
                    session.clientInBuf.consume(consumed)
                    guard !gateway.isKillSwitchEngaged() else {
                        closeSession(session)
                        return
                    }

                    if session.handle.channel == .localProxy {
                        // Reject UDP ASSOCIATE (0x03) and any non-CONNECT command on Host local gateway port
                        // to block non-proxied UDP / QUIC escape paths.
                        guard cmd == 0x01 else {
                            gateway.recordRejectedLocalCommand(cmd: cmd)
                            sendClientErrorAndClose(session: session, bytes: CageProxyWire.socks5ReplyCommandNotSupported)
                            return
                        }

                        // Step 2.5 Security Redline: NEVER send loopback (`localhost` / `127.0.0.0/8` / `::1`)
                        // to the remote upstream proxy or to macOS host loopback. Only ports explicitly
                        // registered in THIS cage's short-TTL OAuth callback allowlist are bridged over
                        // `AF_VSOCK:5003` into THIS cage's own Linux `netns` `127.0.0.1:<port>`.
                        if CageProxyWire.isLoopbackHost(parsedHost) {
                            let leftover = session.clientInBuf.takeAllBytes()
                            if CageProxyWire.isAllowedOAuthLoopbackHost(parsedHost),
                               gateway.authorizeOAuthLoopbackCallback(port: parsedPort) {
                                beginGuestLoopbackDial(
                                    session: session,
                                    targetHost: parsedHost,
                                    targetPort: parsedPort,
                                    replyMode: .socks5Connect,
                                    initialUpstreamPayload: leftover
                                )
                            } else {
                                gateway.recordRejectedLoopbackRequest()
                                sendClientErrorAndClose(
                                    session: session,
                                    bytes: CageProxyWire.socks5ReplyConnectionNotAllowed
                                )
                            }
                            return
                        }

                        let activeBinding = gateway.recordLocalSocks5Connect()
                        var dstHost = parsedHost
                        var dstPort = parsedPort
                        if dstHost == activeBinding.gatewayDNSIPv4 && dstPort == 53 {
                            dstHost = activeBinding.remoteDNSHost
                            dstPort = activeBinding.remoteDNSPort
                        }
                        let leftover = session.clientInBuf.takeAllBytes()
                        beginUpstreamDial(
                            session: session,
                            targetHost: dstHost,
                            targetPort: dstPort,
                            relay: activeBinding.relay,
                            upstream: activeBinding.upstream,
                            replyMode: .socks5Connect,
                            needsTunnelHandshake: true,
                            initialUpstreamPayload: leftover
                        )
                        return
                    } else {
                        // Guest AF_VSOCK entrance
                        switch cmd {
                        case 0x01:
                            if CageProxyWire.isLoopbackHost(parsedHost) {
                                gateway.recordRejectedLoopbackRequest()
                                sendClientErrorAndClose(
                                    session: session,
                                    bytes: CageProxyWire.socks5ReplyConnectionNotAllowed
                                )
                                return
                            }
                            let (activeBinding, upgradedHost) = gateway.recordVsockTCPConnectAndResolveDomain(
                                requestedHost: parsedHost,
                                requestedPort: parsedPort
                            )
                            var dstHost = upgradedHost
                            var dstPort = parsedPort
                            if parsedHost == activeBinding.gatewayDNSIPv4 && dstPort == 53 {
                                dstHost = activeBinding.remoteDNSHost
                                dstPort = activeBinding.remoteDNSPort
                            }
                            let leftover = session.clientInBuf.takeAllBytes()
                            beginUpstreamDial(
                                session: session,
                                targetHost: dstHost,
                                targetPort: dstPort,
                                relay: activeBinding.relay,
                                upstream: activeBinding.upstream,
                                replyMode: .socks5Connect,
                                needsTunnelHandshake: true,
                                initialUpstreamPayload: leftover
                            )
                            return

                        case 0x05:
                            // hev-socks5-tunnel FWD_UDP (UDP-in-TCP): strictly translate port-53 DNS to remote TCP-53
                            session.deadline = nil
                            session.phase = .hevFwdUDP
                            queueAndFlushToClient(session: session, bytes: CageProxyWire.socks5ReplySucceeded)
                            if session.phase == .closed { return }
                            processBufferedHevUDPFrames(session: session)
                            return

                        default:
                            sendClientErrorAndClose(session: session, bytes: CageProxyWire.socks5ReplyCommandNotSupported)
                            return
                        }
                    }
                }

            case .localHTTPHeaders:
                if let endIdx = CageProxyWire.findHeaderDelimiterEnd(in: session.clientInBuf) {
                    guard let parsed = CageProxyWire.parseHTTPProxyRequest(
                        from: &session.clientInBuf,
                        headerEndIndex: endIdx
                    ) else {
                        sendClientErrorAndClose(session: session, bytes: CageProxyWire.http400Response)
                        return
                    }
                    guard !gateway.isKillSwitchEngaged() else {
                        closeSession(session)
                        return
                    }

                    if CageProxyWire.isLoopbackHost(parsed.targetHost) {
                        guard CageProxyWire.isAllowedOAuthLoopbackHost(parsed.targetHost),
                              gateway.authorizeOAuthLoopbackCallback(port: parsed.targetPort)
                        else {
                            gateway.recordRejectedLoopbackRequest()
                            sendClientErrorAndClose(session: session, bytes: CageProxyWire.http403Response)
                            return
                        }

                        if parsed.method.uppercased() == "CONNECT" {
                            beginGuestLoopbackDial(
                                session: session,
                                targetHost: parsed.targetHost,
                                targetPort: parsed.targetPort,
                                replyMode: .httpConnect,
                                initialUpstreamPayload: parsed.leftoverBody
                            )
                        } else {
                            var outbound = CageProxyWire.serializeForwardedHTTPHeader(
                                parsed: parsed,
                                useAbsoluteProxyURI: false,
                                upstreamProxyAuth: nil
                            )
                            outbound.append(contentsOf: parsed.leftoverBody)
                            beginGuestLoopbackDial(
                                session: session,
                                targetHost: parsed.targetHost,
                                targetPort: parsed.targetPort,
                                replyMode: .noneHttpForward,
                                initialUpstreamPayload: outbound
                            )
                        }
                        return
                    }

                    if parsed.method.uppercased() == "CONNECT" {
                        let activeBinding = gateway.recordLocalHTTPConnect()
                        beginUpstreamDial(
                            session: session,
                            targetHost: parsed.targetHost,
                            targetPort: parsed.targetPort,
                            relay: activeBinding.relay,
                            upstream: activeBinding.upstream,
                            replyMode: .httpConnect,
                            needsTunnelHandshake: true,
                            initialUpstreamPayload: parsed.leftoverBody
                        )
                        return
                    } else {
                        let activeBinding = gateway.recordLocalHTTPForward()
                        let activeUpstream = activeBinding.upstream
                        switch activeUpstream.scheme {
                        case .socks5:
                            var outbound = CageProxyWire.serializeForwardedHTTPHeader(
                                parsed: parsed,
                                useAbsoluteProxyURI: false,
                                upstreamProxyAuth: nil
                            )
                            outbound.append(contentsOf: parsed.leftoverBody)
                            beginUpstreamDial(
                                session: session,
                                targetHost: parsed.targetHost,
                                targetPort: parsed.targetPort,
                                relay: activeBinding.relay,
                                upstream: activeUpstream,
                                replyMode: .noneHttpForward,
                                needsTunnelHandshake: true,
                                initialUpstreamPayload: outbound
                            )
                            return

                        case .http:
                            let authValue: String?
                            if let user = activeUpstream.username, !user.isEmpty {
                                let creds = "\(user):\(activeUpstream.password ?? "")"
                                authValue = "Basic \(Data(creds.utf8).base64EncodedString())"
                            } else {
                                authValue = nil
                            }
                            var outbound = CageProxyWire.serializeForwardedHTTPHeader(
                                parsed: parsed,
                                useAbsoluteProxyURI: true,
                                upstreamProxyAuth: authValue
                            )
                            outbound.append(contentsOf: parsed.leftoverBody)
                            beginUpstreamDial(
                                session: session,
                                targetHost: parsed.targetHost,
                                targetPort: parsed.targetPort,
                                relay: activeBinding.relay,
                                upstream: activeUpstream,
                                replyMode: .noneHttpForward,
                                needsTunnelHandshake: false,
                                initialUpstreamPayload: outbound
                            )
                            return
                        }
                    }
                } else if sawEOF || session.clientInBuf.count >= 65536 {
                    sendClientErrorAndClose(session: session, bytes: CageProxyWire.http400Response)
                    return
                } else {
                    return
                }

            default:
                return
            }
        }
    }

    private func queueAndFlushToClient(session: SessionContext, bytes: [UInt8]) {
        let cfd = session.handle.currentClientFD
        guard cfd >= 0 else {
            closeSession(session)
            return
        }
        session.bToABuf.append(bytes)
        if !flushWriteQueue(&session.bToABuf, to: cfd) {
            closeSession(session)
            return
        }
        setFDFilter(fd: cfd, isRead: false, enabled: !session.bToABuf.isEmpty)
    }

    private func sendClientErrorAndClose(session: SessionContext, bytes: [UInt8]) {
        let cfd = session.handle.currentClientFD
        guard cfd >= 0, !session.handle.isSevered else {
            closeSession(session)
            return
        }
        session.handle.closeUpstreamFD { unregisterFDFromShard($0) }
        setFDFilter(fd: cfd, isRead: true, enabled: false)
        session.bToABuf.append(bytes)
        if !flushWriteQueue(&session.bToABuf, to: cfd) || session.bToABuf.isEmpty {
            closeSession(session)
            return
        }
        session.phase = .flushingClientErrorAndClose
        session.deadline = ContinuousClock.now.advanced(by: .seconds(3))
        setFDFilter(fd: cfd, isRead: false, enabled: true)
    }

    // MARK: - Step 2.5: Strictly Scoped Per-Cage Loopback OAuth Callback Bridge (`AF_VSOCK:5003`)

    private func beginGuestLoopbackDial(
        session: SessionContext,
        targetHost: String,
        targetPort: UInt16,
        replyMode: ClientReplyMode,
        initialUpstreamPayload: [UInt8]
    ) {
        guard let gateway = session.gateway else {
            closeSession(session)
            return
        }
        let cfd = session.handle.currentClientFD
        setFDFilter(fd: cfd, isRead: true, enabled: false)

        session.targetHost = targetHost
        session.targetPort = targetPort
        session.replyMode = replyMode
        session.initialUpstreamPayload = initialUpstreamPayload
        session.phase = .dialingGuestLoopback
        session.deadline = ContinuousClock.now.advanced(by: .seconds(Self.handshakeTimeoutSeconds))

        let sid = session.handle.sessionID
        let cageID = gateway.currentBinding().cageID
        gateway.dialGuestOAuthLoopback { [weak self] vsockFD, box in
            self?.enqueue(
                .guestLoopbackConnected(
                    sessionID: sid,
                    vsockFD: vsockFD,
                    box: box,
                    cageID: cageID,
                    port: targetPort,
                    failed: vsockFD < 0 || box == nil
                )
            )
        }
    }

    private func failGuestLoopbackDial(session: SessionContext) {
        session.handle.closeUpstreamFD { unregisterFDFromShard($0) }
        guard let gateway = session.gateway else {
            closeSession(session)
            return
        }
        if gateway.isKillSwitchEngaged() || session.handle.isSevered {
            closeSession(session)
            return
        }
        switch session.replyMode {
        case .socks5Connect:
            sendClientErrorAndClose(session: session, bytes: CageProxyWire.socks5ReplyConnectionRefused)
        case .httpConnect, .noneHttpForward:
            sendClientErrorAndClose(session: session, bytes: CageProxyWire.http502Response)
        }
    }

    private func onGuestLoopbackVsockConnected(
        session: SessionContext,
        vsockFD: Int32,
        box: ActiveVsockBox,
        cageID: String,
        port: UInt16
    ) {
        if session.handle.isSevered || (session.gateway?.isKillSwitchEngaged() ?? true) {
            Darwin.close(vsockFD)
            box.connection.close()
            closeSession(session)
            return
        }

        configureNonBlockingSocket(vsockFD, isTCP: false)
        guard session.handle.attachUpstreamFD(vsockFD, vsockBox: box) else {
            Darwin.close(vsockFD)
            box.connection.close()
            closeSession(session)
            return
        }

        session.upstreamInBuf.clearAndRelease()
        session.aToBBuf.clearAndRelease()
        session.phase = .guestLoopbackHandshake
        session.deadline = ContinuousClock.now.advanced(by: .seconds(Self.handshakeTimeoutSeconds))

        let handshakeObj: [String: Any] = [
            "cage_id": cageID,
            "port": Int(port)
        ]
        let reqData = (try? JSONSerialization.data(withJSONObject: handshakeObj, options: []))
            ?? Data("{\"cage_id\":\"\(cageID)\",\"port\":\(port)}".utf8)
        var lineBytes = Array(reqData)
        lineBytes.append(0x0A)

        fdOwners[vsockFD] = .sessionUpstream(session.handle.sessionID)
        session.aToBBuf.append(lineBytes)
        if !flushWriteQueue(&session.aToBBuf, to: vsockFD) {
            failGuestLoopbackDial(session: session)
            return
        }
        setFDFilter(fd: vsockFD, isRead: true, enabled: true)
        setFDFilter(fd: vsockFD, isRead: false, enabled: !session.aToBBuf.isEmpty)
    }

    private func handleGuestLoopbackHandshakeRead(session: SessionContext, vsockFD: Int32) {
        var sawEOF = false
        while session.upstreamInBuf.count < 16384 {
            let maxRead = min(scratchBuffer.count, 16384 - session.upstreamInBuf.count)
            let n = scratchBuffer.withUnsafeMutableBytes { rawBuf in
                Darwin.read(vsockFD, rawBuf.baseAddress!, maxRead)
            }
            if n > 0 {
                scratchBuffer.withUnsafeBufferPointer { ptr in
                    session.upstreamInBuf.append(ptr.baseAddress!, count: n)
                }
            } else if n == 0 {
                sawEOF = true
                break
            } else {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK { break }
                failGuestLoopbackDial(session: session)
                return
            }
        }

        var newlineOffset: Int?
        for idx in 0..<session.upstreamInBuf.count where session.upstreamInBuf[idx] == 0x0A {
            newlineOffset = idx
            break
        }

        if let nl = newlineOffset {
            let allBytes = session.upstreamInBuf.takeAllBytes()
            let lineData = Data(allBytes[0..<nl])
            let leftover = (nl + 1 < allBytes.count) ? Array(allBytes[(nl + 1)..<allBytes.count]) : []
            guard let obj = (try? JSONSerialization.jsonObject(with: lineData)) as? [String: Any],
                  (obj["ok"] as? Bool) == true
            else {
                failGuestLoopbackDial(session: session)
                return
            }
            session.gateway?.markOAuthLoopbackCallbackDelivered(port: session.targetPort)
            transitionToSplicing(session: session, earlyUpstreamBytes: leftover)
        } else if sawEOF || session.upstreamInBuf.count >= 16384 {
            failGuestLoopbackDial(session: session)
        }
    }

    // MARK: - Non-Blocking Single & 2-Hop Chain Upstream Proxy Dial & Handshake (Zero Direct Fallback)

    private func beginUpstreamDial(
        session: SessionContext,
        targetHost: String,
        targetPort: UInt16,
        relay: UpstreamProxyEndpoint?,
        upstream: UpstreamProxyEndpoint,
        replyMode: ClientReplyMode,
        needsTunnelHandshake: Bool,
        initialUpstreamPayload: [UInt8]
    ) {
        let cfd = session.handle.currentClientFD
        setFDFilter(fd: cfd, isRead: true, enabled: false)

        session.targetHost = targetHost
        session.targetPort = targetPort
        session.relay = relay
        session.upstream = upstream
        session.isOnRelayHop = (relay != nil)
        session.replyMode = replyMode
        session.needsTunnelHandshake = needsTunnelHandshake
        session.initialUpstreamPayload = initialUpstreamPayload
        session.deadline = ContinuousClock.now.advanced(by: .seconds(Self.handshakeTimeoutSeconds))

        let firstHop = relay ?? upstream
        if let immediateAddrs = UpstreamProxyAddressResolver.shared.resolveImmediate(
            host: firstHop.host,
            port: firstHop.port
        ) {
            session.candidateAddrs = immediateAddrs
            tryConnectNextUpstreamAddr(session: session)
        } else {
            session.phase = .resolvingUpstream
            let sid = session.handle.sessionID
            UpstreamProxyAddressResolver.shared.resolveAsync(
                host: firstHop.host,
                port: firstHop.port
            ) { [weak self] resolved in
                self?.enqueue(.upstreamDNSResolved(sessionID: sid, addresses: resolved))
            }
        }
    }

    private func failUpstreamDial(session: SessionContext) {
        session.handle.closeUpstreamFD { unregisterFDFromShard($0) }
        guard let gateway = session.gateway else {
            closeSession(session)
            return
        }
        gateway.recordUpstreamFailure()
        if gateway.isKillSwitchEngaged() || session.handle.isSevered {
            closeSession(session)
            return
        }
        switch session.replyMode {
        case .socks5Connect:
            sendClientErrorAndClose(session: session, bytes: CageProxyWire.socks5ReplyGeneralFailure)
        case .httpConnect, .noneHttpForward:
            sendClientErrorAndClose(session: session, bytes: CageProxyWire.http502Response)
        }
    }

    private func tryConnectNextUpstreamAddr(session: SessionContext) {
        if session.handle.isSevered || (session.gateway?.isKillSwitchEngaged() ?? true) {
            closeSession(session)
            return
        }

        session.handle.closeUpstreamFD { unregisterFDFromShard($0) }

        while !session.candidateAddrs.isEmpty {
            let addr = session.candidateAddrs.removeFirst()
            let fd = Darwin.socket(addr.family, SOCK_STREAM, IPPROTO_TCP)
            guard fd >= 0 else { continue }

            configureNonBlockingSocket(fd, isTCP: true)

            guard session.handle.attachUpstreamFD(fd) else {
                Darwin.close(fd)
                closeSession(session)
                return
            }

            let rc = addr.connectSocket(fd)
            if rc == 0 {
                fdOwners[fd] = .sessionUpstream(session.handle.sessionID)
                onUpstreamTCPConnected(session: session, upstreamFD: fd)
                return
            }

            let err = errno
            if err == EINPROGRESS || err == EINTR {
                session.phase = .connectingUpstream
                fdOwners[fd] = .sessionUpstream(session.handle.sessionID)
                setFDFilter(fd: fd, isRead: true, enabled: true)
                setFDFilter(fd: fd, isRead: false, enabled: true)
                return
            }

            session.handle.closeUpstreamFD { unregisterFDFromShard($0) }
        }

        if let firstHop = session.relay ?? session.upstream {
            UpstreamProxyAddressResolver.shared.invalidate(host: firstHop.host, port: firstHop.port)
        }
        failUpstreamDial(session: session)
    }

    private static func verifyNonBlockingConnectSucceeded(_ fd: Int32, ev: kevent64_s) -> Bool {
        var soErr: Int32 = 0
        var len = socklen_t(MemoryLayout<Int32>.size)
        guard Darwin.getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &len) == 0, soErr == 0 else {
            return false
        }
        if (Int32(ev.flags) & EV_EOF) != 0 && ev.fflags != 0 {
            return false
        }
        var peer = sockaddr_storage()
        var peerLen = socklen_t(MemoryLayout<sockaddr_storage>.size)
        let peerRC = withUnsafeMutablePointer(to: &peer) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.getpeername(fd, saPtr, &peerLen)
            }
        }
        return peerRC == 0
    }

    private func handleUpstreamEvent(session: SessionContext, ev: kevent64_s) {
        if session.handle.isSevered || (session.gateway?.isKillSwitchEngaged() ?? true) {
            closeSession(session)
            return
        }

        let ufd = session.handle.currentUpstreamFD
        guard ufd >= 0 else {
            closeSession(session)
            return
        }

        switch session.phase {
        case .guestLoopbackHandshake:
            if ev.filter == Int16(EVFILT_WRITE) {
                if !flushWriteQueue(&session.aToBBuf, to: ufd) {
                    failGuestLoopbackDial(session: session)
                    return
                }
                setFDFilter(fd: ufd, isRead: false, enabled: !session.aToBBuf.isEmpty)
            }
            if ev.filter == Int16(EVFILT_READ) {
                handleGuestLoopbackHandshakeRead(session: session, vsockFD: ufd)
            }

        case .connectingUpstream:
            if Self.verifyNonBlockingConnectSucceeded(ufd, ev: ev) {
                onUpstreamTCPConnected(session: session, upstreamFD: ufd)
            } else {
                tryConnectNextUpstreamAddr(session: session)
            }

        case .upstreamSocks5Greeting, .upstreamSocks5Auth, .upstreamSocks5Connect, .upstreamHTTPConnect:
            if ev.filter == Int16(EVFILT_WRITE) {
                if !flushWriteQueue(&session.aToBBuf, to: ufd) {
                    failUpstreamDial(session: session)
                    return
                }
                setFDFilter(fd: ufd, isRead: false, enabled: !session.aToBBuf.isEmpty)
            }
            if ev.filter == Int16(EVFILT_READ) {
                handleUpstreamHandshakeRead(session: session, upstreamFD: ufd)
            }

        case .splicing:
            if ev.filter == Int16(EVFILT_WRITE) {
                if !flushWriteQueue(&session.aToBBuf, to: ufd) {
                    handleSpliceWriteFailure(session: session, failedClientSide: false)
                    return
                }
            }
            if ev.filter == Int16(EVFILT_READ) {
                pumpNonBlockingSplice(session: session, fromClientToUpstream: false)
                if session.phase == .closed { return }
            }
            syncSpliceFiltersAndHalfClose(session: session)

        default:
            break
        }
    }

    private func queueActiveHopInitialHandshake(session: SessionContext) {
        guard let upstream = session.upstream else { return }
        let activeProxy: UpstreamProxyEndpoint
        let hopTargetHost: String
        let hopTargetPort: UInt16

        if session.isOnRelayHop, let relay = session.relay {
            activeProxy = relay
            hopTargetHost = upstream.host
            hopTargetPort = upstream.port
        } else {
            activeProxy = upstream
            hopTargetHost = session.targetHost
            hopTargetPort = session.targetPort
        }

        switch activeProxy.scheme {
        case .socks5:
            let hasAuth = (activeProxy.username != nil && !(activeProxy.username?.isEmpty ?? true))
            let greeting: [UInt8] = hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]
            session.phase = .upstreamSocks5Greeting
            session.aToBBuf.append(greeting)

        case .http:
            let req = CageProxyWire.buildUpstreamHTTPConnectRequest(
                targetHost: hopTargetHost,
                targetPort: hopTargetPort,
                username: activeProxy.username,
                password: activeProxy.password
            )
            session.phase = .upstreamHTTPConnect
            session.aToBBuf.append(req)
        }
    }

    private func onUpstreamTCPConnected(session: SessionContext, upstreamFD: Int32) {
        guard session.upstream != nil,
              !(session.gateway?.isKillSwitchEngaged() ?? true),
              !session.handle.isSevered
        else {
            closeSession(session)
            return
        }

        session.upstreamInBuf.clearAndRelease()
        session.aToBBuf.clearAndRelease()

        if !session.isOnRelayHop && !session.needsTunnelHandshake {
            transitionToSplicing(session: session, earlyUpstreamBytes: [])
            return
        }

        queueActiveHopInitialHandshake(session: session)

        if !flushWriteQueue(&session.aToBBuf, to: upstreamFD) {
            failUpstreamDial(session: session)
            return
        }
        setFDFilter(fd: upstreamFD, isRead: true, enabled: true)
        setFDFilter(fd: upstreamFD, isRead: false, enabled: !session.aToBBuf.isEmpty)
    }

    private func handleUpstreamHandshakeRead(session: SessionContext, upstreamFD: Int32) {
        var sawEOF = false
        while session.upstreamInBuf.count < 32768 {
            let maxRead = min(scratchBuffer.count, 32768 - session.upstreamInBuf.count)
            let n = scratchBuffer.withUnsafeMutableBytes { rawBuf in
                Darwin.read(upstreamFD, rawBuf.baseAddress!, maxRead)
            }
            if n > 0 {
                scratchBuffer.withUnsafeBufferPointer { ptr in
                    session.upstreamInBuf.append(ptr.baseAddress!, count: n)
                }
            } else if n == 0 {
                sawEOF = true
                break
            } else {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK { break }
                failUpstreamDial(session: session)
                return
            }
        }

        guard let exitProxy = session.upstream else {
            closeSession(session)
            return
        }

        handshakeLoop: while true {
            let activeProxy: UpstreamProxyEndpoint
            let hopTargetHost: String
            let hopTargetPort: UInt16
            if session.isOnRelayHop, let relay = session.relay {
                activeProxy = relay
                hopTargetHost = exitProxy.host
                hopTargetPort = exitProxy.port
            } else {
                activeProxy = exitProxy
                hopTargetHost = session.targetHost
                hopTargetPort = session.targetPort
            }

            switch session.phase {
            case .upstreamSocks5Greeting:
                guard session.upstreamInBuf.count >= 2 else {
                    if sawEOF { failUpstreamDial(session: session) }
                    return
                }
                let ver = session.upstreamInBuf[0]
                let chosen = session.upstreamInBuf[1]
                session.upstreamInBuf.consume(2)
                guard ver == 0x05 else {
                    failUpstreamDial(session: session)
                    return
                }
                if chosen == 0x02 {
                    guard let authPkt = CageProxyWire.buildUpstreamSocks5AuthPacket(
                        username: activeProxy.username,
                        password: activeProxy.password
                    ) else {
                        failUpstreamDial(session: session)
                        return
                    }
                    session.phase = .upstreamSocks5Auth
                    session.aToBBuf.append(authPkt)
                    if !flushWriteQueue(&session.aToBBuf, to: upstreamFD) {
                        failUpstreamDial(session: session)
                        return
                    }
                    setFDFilter(fd: upstreamFD, isRead: false, enabled: !session.aToBBuf.isEmpty)
                    continue handshakeLoop
                } else if chosen == 0x00 {
                    guard let connectReq = CageProxyWire.buildUpstreamSocks5ConnectRequest(
                        targetHost: hopTargetHost,
                        targetPort: hopTargetPort
                    ) else {
                        failUpstreamDial(session: session)
                        return
                    }
                    session.phase = .upstreamSocks5Connect
                    session.aToBBuf.append(connectReq)
                    if !flushWriteQueue(&session.aToBBuf, to: upstreamFD) {
                        failUpstreamDial(session: session)
                        return
                    }
                    setFDFilter(fd: upstreamFD, isRead: false, enabled: !session.aToBBuf.isEmpty)
                    continue handshakeLoop
                } else {
                    failUpstreamDial(session: session)
                    return
                }

            case .upstreamSocks5Auth:
                guard session.upstreamInBuf.count >= 2 else {
                    if sawEOF { failUpstreamDial(session: session) }
                    return
                }
                let status = session.upstreamInBuf[1]
                session.upstreamInBuf.consume(2)
                guard status == 0x00,
                      let connectReq = CageProxyWire.buildUpstreamSocks5ConnectRequest(
                          targetHost: hopTargetHost,
                          targetPort: hopTargetPort
                      )
                else {
                    failUpstreamDial(session: session)
                    return
                }
                session.phase = .upstreamSocks5Connect
                session.aToBBuf.append(connectReq)
                if !flushWriteQueue(&session.aToBBuf, to: upstreamFD) {
                    failUpstreamDial(session: session)
                    return
                }
                setFDFilter(fd: upstreamFD, isRead: false, enabled: !session.aToBBuf.isEmpty)
                continue handshakeLoop

            case .upstreamSocks5Connect:
                switch CageProxyWire.parseSocks5Packet(session.upstreamInBuf) {
                case .needMore:
                    if sawEOF { failUpstreamDial(session: session) }
                    return

                case .invalid:
                    failUpstreamDial(session: session)
                    return

                case .parsed(let rep, _, _, let consumed):
                    session.upstreamInBuf.consume(consumed)
                    guard rep == 0x00 else {
                        failUpstreamDial(session: session)
                        return
                    }
                    if session.isOnRelayHop {
                        session.isOnRelayHop = false
                        if !session.needsTunnelHandshake {
                            let earlyBytes = session.upstreamInBuf.takeAllBytes()
                            transitionToSplicing(session: session, earlyUpstreamBytes: earlyBytes)
                            return
                        }
                        queueActiveHopInitialHandshake(session: session)
                        if !flushWriteQueue(&session.aToBBuf, to: upstreamFD) {
                            failUpstreamDial(session: session)
                            return
                        }
                        setFDFilter(fd: upstreamFD, isRead: false, enabled: !session.aToBBuf.isEmpty)
                        continue handshakeLoop
                    }
                    let earlyBytes = session.upstreamInBuf.takeAllBytes()
                    transitionToSplicing(session: session, earlyUpstreamBytes: earlyBytes)
                    return
                }

            case .upstreamHTTPConnect:
                if let endIdx = CageProxyWire.findHeaderDelimiterEnd(in: session.upstreamInBuf) {
                    let allBytes = session.upstreamInBuf.takeAllBytes()
                    let headerBytes = Array(allBytes[0..<endIdx])
                    let leftover = endIdx < allBytes.count ? Array(allBytes[endIdx..<allBytes.count]) : []
                    guard let headerText = String(bytes: headerBytes, encoding: .isoLatin1),
                          let statusLine = headerText.split(whereSeparator: \.isNewline).first,
                          statusLine.contains(" 200 ") || statusLine.hasSuffix(" 200")
                    else {
                        failUpstreamDial(session: session)
                        return
                    }
                    if session.isOnRelayHop {
                        session.isOnRelayHop = false
                        if !session.needsTunnelHandshake {
                            transitionToSplicing(session: session, earlyUpstreamBytes: leftover)
                            return
                        }
                        if !leftover.isEmpty {
                            session.upstreamInBuf.append(leftover)
                        }
                        queueActiveHopInitialHandshake(session: session)
                        if !flushWriteQueue(&session.aToBBuf, to: upstreamFD) {
                            failUpstreamDial(session: session)
                            return
                        }
                        setFDFilter(fd: upstreamFD, isRead: false, enabled: !session.aToBBuf.isEmpty)
                        continue handshakeLoop
                    }
                    transitionToSplicing(session: session, earlyUpstreamBytes: leftover)
                    return
                } else if sawEOF || session.upstreamInBuf.count >= 16384 {
                    failUpstreamDial(session: session)
                    return
                } else {
                    return
                }

            default:
                return
            }
        }
    }

    // MARK: - Non-Blocking Zero-Thread-Per-Connection Full-Duplex Splicing

    private func transitionToSplicing(session: SessionContext, earlyUpstreamBytes: [UInt8]) {
        if session.handle.isSevered || (session.gateway?.isKillSwitchEngaged() ?? true) {
            closeSession(session)
            return
        }
        let cfd = session.handle.currentClientFD
        let ufd = session.handle.currentUpstreamFD
        guard cfd >= 0, ufd >= 0 else {
            closeSession(session)
            return
        }

        var yes: Int32 = 1
        _ = Darwin.setsockopt(ufd, SOL_SOCKET, SO_KEEPALIVE, &yes, socklen_t(MemoryLayout<Int32>.size))
        if session.handle.channel == .localProxy {
            _ = Darwin.setsockopt(cfd, SOL_SOCKET, SO_KEEPALIVE, &yes, socklen_t(MemoryLayout<Int32>.size))
        }

        session.deadline = nil
        session.phase = .splicing

        switch session.replyMode {
        case .socks5Connect:
            session.bToABuf.append(CageProxyWire.socks5ReplySucceeded)
        case .httpConnect:
            session.bToABuf.append(CageProxyWire.http200ConnectResponse)
        case .noneHttpForward:
            break
        }
        if !earlyUpstreamBytes.isEmpty {
            session.bToABuf.append(earlyUpstreamBytes)
        }

        if !session.initialUpstreamPayload.isEmpty {
            session.aToBBuf.append(session.initialUpstreamPayload)
            session.initialUpstreamPayload = []
        }

        if !session.bToABuf.isEmpty {
            if !flushWriteQueue(&session.bToABuf, to: cfd) {
                closeSession(session)
                return
            }
        }
        if !session.aToBBuf.isEmpty {
            if !flushWriteQueue(&session.aToBBuf, to: ufd) {
                closeSession(session)
                return
            }
        }

        syncSpliceFiltersAndHalfClose(session: session)
    }

    private func flushWriteQueue(_ queue: inout ByteQueue, to fd: Int32) -> Bool {
        guard fd >= 0 else { return false }
        while !queue.isEmpty {
            let result = queue.withUnreadUnsafeBytes { ptr, count -> Int in
                Darwin.write(fd, ptr, count)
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
                return false
            }
        }
        return true
    }

    private func pumpNonBlockingSplice(session: SessionContext, fromClientToUpstream: Bool) {
        let srcFD = fromClientToUpstream ? session.handle.currentClientFD : session.handle.currentUpstreamFD
        let dstFD = fromClientToUpstream ? session.handle.currentUpstreamFD : session.handle.currentClientFD
        guard srcFD >= 0, dstFD >= 0 else {
            closeSession(session)
            return
        }

        for _ in 0..<Self.maxReadsPerEventTurn {
            let currentBuffered = fromClientToUpstream ? session.aToBBuf.count : session.bToABuf.count
            if currentBuffered >= Self.spliceHighWaterBytes {
                break
            }

            let n = scratchBuffer.withUnsafeMutableBytes { rawBuf in
                Darwin.read(srcFD, rawBuf.baseAddress!, rawBuf.count)
            }

            if n > 0 {
                if fromClientToUpstream {
                    if !writeOrBufferSpliceChunk(
                        count: n,
                        dstFD: dstFD,
                        dstWriteShutdown: session.bWriteShutdown,
                        outQueue: &session.aToBBuf
                    ) {
                        handleSpliceWriteFailure(session: session, failedClientSide: false)
                        return
                    }
                    if !session.aToBBuf.isEmpty {
                        break
                    }
                } else {
                    if !writeOrBufferSpliceChunk(
                        count: n,
                        dstFD: dstFD,
                        dstWriteShutdown: session.aWriteShutdown,
                        outQueue: &session.bToABuf
                    ) {
                        handleSpliceWriteFailure(session: session, failedClientSide: true)
                        return
                    }
                    if !session.bToABuf.isEmpty {
                        break
                    }
                }
            } else if n == 0 {
                if fromClientToUpstream {
                    session.aReadEOF = true
                } else {
                    session.bReadEOF = true
                }
                break
            } else {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK {
                    break
                }
                if fromClientToUpstream {
                    session.aReadEOF = true
                    session.aReadReset = true
                } else {
                    session.bReadEOF = true
                    session.bReadReset = true
                }
                break
            }
        }
    }

    private func writeOrBufferSpliceChunk(
        count: Int,
        dstFD: Int32,
        dstWriteShutdown: Bool,
        outQueue: inout ByteQueue
    ) -> Bool {
        guard !dstWriteShutdown else { return true }

        if outQueue.isEmpty {
            // Fast path: write directly from thread-local 64KB scratch buffer with zero heap allocation!
            var offset = 0
            while offset < count {
                let w = scratchBuffer.withUnsafeBufferPointer { ptr in
                    Darwin.write(dstFD, ptr.baseAddress!.advanced(by: offset), count - offset)
                }
                if w > 0 {
                    offset += w
                } else if w < 0 {
                    let err = errno
                    if err == EINTR { continue }
                    if err == EAGAIN || err == EWOULDBLOCK {
                        scratchBuffer.withUnsafeBufferPointer { ptr in
                            outQueue.append(ptr.baseAddress!.advanced(by: offset), count: count - offset)
                        }
                        return true
                    }
                    return false
                } else {
                    return false
                }
            }
            return true
        } else {
            scratchBuffer.withUnsafeBufferPointer { ptr in
                outQueue.append(ptr.baseAddress!, count: count)
            }
            return flushWriteQueue(&outQueue, to: dstFD)
        }
    }

    private func handleSpliceWriteFailure(session: SessionContext, failedClientSide: Bool) {
        if failedClientSide {
            session.bToABuf.clearAndRelease()
            session.aWriteShutdown = true
            session.bReadEOF = true
            if session.aReadEOF && session.aToBBuf.isEmpty {
                closeSession(session)
                return
            }
        } else {
            session.aToBBuf.clearAndRelease()
            session.bWriteShutdown = true
            session.aReadEOF = true
            if session.bReadEOF && session.bToABuf.isEmpty {
                closeSession(session)
                return
            }
        }
        syncSpliceFiltersAndHalfClose(session: session)
    }

    private func syncSpliceFiltersAndHalfClose(session: SessionContext) {
        guard session.phase == .splicing else { return }

        if session.aReadEOF && session.aToBBuf.isEmpty && !session.bWriteShutdown {
            if session.aReadReset && session.bToABuf.isEmpty {
                closeSession(session)
                return
            }
            session.handle.shutdownWriteUpstream()
            session.bWriteShutdown = true
            if session.deadline == nil {
                session.deadline = ContinuousClock.now.advanced(by: .seconds(Self.halfCloseTimeoutSeconds))
            }
        }

        if session.bReadEOF && session.bToABuf.isEmpty && !session.aWriteShutdown {
            if session.bReadReset && session.aToBBuf.isEmpty {
                closeSession(session)
                return
            }
            session.handle.shutdownWriteClient()
            session.aWriteShutdown = true
            if session.deadline == nil {
                session.deadline = ContinuousClock.now.advanced(by: .seconds(Self.halfCloseTimeoutSeconds))
            }
        }

        if session.aWriteShutdown && session.bWriteShutdown {
            closeSession(session)
            return
        }

        let cfd = session.handle.currentClientFD
        let ufd = session.handle.currentUpstreamFD
        guard cfd >= 0, ufd >= 0 else {
            closeSession(session)
            return
        }

        let wantClientRead = !session.aReadEOF && !session.bWriteShutdown && (session.aToBBuf.count < Self.spliceHighWaterBytes)
        let wantClientWrite = !session.aWriteShutdown && !session.bToABuf.isEmpty
        let wantUpstreamRead = !session.bReadEOF && !session.aWriteShutdown && (session.bToABuf.count < Self.spliceHighWaterBytes)
        let wantUpstreamWrite = !session.bWriteShutdown && !session.aToBBuf.isEmpty

        setFDFilter(fd: cfd, isRead: true, enabled: wantClientRead)
        setFDFilter(fd: cfd, isRead: false, enabled: wantClientWrite)
        setFDFilter(fd: ufd, isRead: true, enabled: wantUpstreamRead)
        setFDFilter(fd: ufd, isRead: false, enabled: wantUpstreamWrite)
    }

    // MARK: - Non-Blocking `hev-socks5-tunnel` `FWD_UDP` Port-53 -> Remote TCP-53 DNS Multiplexing

    private func handleHevFwdUDPReadable(session: SessionContext) {
        let cfd = session.handle.currentClientFD
        guard cfd >= 0 else {
            closeSession(session)
            return
        }

        while session.clientInBuf.count < 262144 {
            let n = scratchBuffer.withUnsafeMutableBytes { rawBuf in
                Darwin.read(cfd, rawBuf.baseAddress!, rawBuf.count)
            }
            if n > 0 {
                scratchBuffer.withUnsafeBufferPointer { ptr in
                    session.clientInBuf.append(ptr.baseAddress!, count: n)
                }
            } else if n == 0 {
                session.aReadEOF = true
                setFDFilter(fd: cfd, isRead: true, enabled: false)
                break
            } else {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK { break }
                closeSession(session)
                return
            }
        }

        processBufferedHevUDPFrames(session: session)
        if session.phase == .closed { return }

        if session.aReadEOF && session.activeDNSQueries.isEmpty && session.bToABuf.isEmpty {
            closeSession(session)
        }
    }

    private func processBufferedHevUDPFrames(session: SessionContext) {
        guard let gateway = session.gateway else {
            closeSession(session)
            return
        }

        while session.clientInBuf.count >= 3 {
            let datLen = (Int(session.clientInBuf[0]) << 8) | Int(session.clientInBuf[1])
            let hdrLen = Int(session.clientInBuf[2])
            let addrLen = hdrLen - 3
            guard addrLen >= 4, datLen >= 0, datLen <= 65535 else {
                closeSession(session)
                return
            }
            let totalFrameLen = 3 + addrLen + datLen
            guard session.clientInBuf.count >= totalFrameLen else {
                break
            }

            var rawAddr = [UInt8](repeating: 0, count: addrLen)
            for i in 0..<addrLen {
                rawAddr[i] = session.clientInBuf[3 + i]
            }
            var udpPayload = [UInt8](repeating: 0, count: datLen)
            for i in 0..<datLen {
                udpPayload[i] = session.clientInBuf[3 + addrLen + i]
            }
            session.clientInBuf.consume(totalFrameLen)

            guard let parsedAddr = CageProxyWire.parseRawSocks5AddrBuffer(rawAddr) else {
                closeSession(session)
                return
            }

            // Defense-in-depth: block any non-DNS UDP packet at the Host multiplexer boundary
            guard parsedAddr.port == 53 else {
                gateway.recordBlockedNonDnsUdpFrame()
                closeSession(session)
                return
            }

            guard !gateway.isKillSwitchEngaged() && !session.handle.isSevered else {
                closeSession(session)
                return
            }

            let activeBinding = gateway.recordUdpDnsTranslatedQuery()
            guard udpPayload.count >= 12 else {
                gateway.recordUpstreamFailure()
                continue
            }

            let dnsHost = (parsedAddr.host == activeBinding.gatewayDNSIPv4)
                ? activeBinding.remoteDNSHost
                : parsedAddr.host
            let dnsPort = (parsedAddr.host == activeBinding.gatewayDNSIPv4)
                ? activeBinding.remoteDNSPort
                : parsedAddr.port

            let job = PendingDNSJob(
                rawAddr: rawAddr,
                udpPayload: udpPayload,
                remoteDNSHost: dnsHost,
                remoteDNSPort: dnsPort,
                relay: activeBinding.relay,
                upstream: activeBinding.upstream
            )
            if session.activeDNSQueries.count < Self.maxConcurrentDNSPerSession {
                startDNSSubQuery(session: session, job: job)
            } else if session.pendingDNSJobs.count < 256 {
                session.pendingDNSJobs.append(job)
            }
        }
    }

    private func startDNSSubQuery(session: SessionContext, job: PendingDNSJob) {
        let qid = session.nextDNSQueryID
        session.nextDNSQueryID += 1

        let sub = DNSSubQuery(
            queryID: qid,
            rawAddr: job.rawAddr,
            udpPayload: job.udpPayload,
            targetHost: job.remoteDNSHost,
            targetPort: job.remoteDNSPort,
            relay: job.relay,
            upstream: job.upstream,
            deadline: ContinuousClock.now.advanced(by: .seconds(Self.handshakeTimeoutSeconds))
        )
        session.activeDNSQueries[qid] = sub

        let firstHop = job.relay ?? job.upstream
        if let immediate = UpstreamProxyAddressResolver.shared.resolveImmediate(
            host: firstHop.host,
            port: firstHop.port
        ) {
            sub.candidateAddrs = immediate
            tryConnectNextDNSSubAddr(session: session, sub: sub)
        } else {
            sub.phase = .resolving
            let sid = session.handle.sessionID
            UpstreamProxyAddressResolver.shared.resolveAsync(
                host: firstHop.host,
                port: firstHop.port
            ) { [weak self] resolved in
                self?.enqueue(.subDNSUpstreamResolved(sessionID: sid, queryID: qid, addresses: resolved))
            }
        }
    }

    private func finishDNSSubQuery(session: SessionContext, sub: DNSSubQuery, dnsReply: [UInt8]?) {
        session.handle.closeDNSFD(queryID: sub.queryID) { unregisterFDFromShard($0) }
        sub.fd = -1
        session.activeDNSQueries.removeValue(forKey: sub.queryID)

        if let gateway = session.gateway, !gateway.isKillSwitchEngaged(), !session.handle.isSevered {
            if let dnsReply {
                gateway.recordDNSResolvedMappings(from: dnsReply)
                let frame = CageProxyWire.encodeHevUDPFrame(rawAddr: sub.rawAddr, payload: dnsReply)
                queueAndFlushToClient(session: session, bytes: frame)
            } else {
                gateway.recordUpstreamFailure()
                if let servfail = CageProxyWire.buildServfailDNSReply(for: sub.udpPayload) {
                    let frame = CageProxyWire.encodeHevUDPFrame(rawAddr: sub.rawAddr, payload: servfail)
                    queueAndFlushToClient(session: session, bytes: frame)
                }
            }
        } else if dnsReply == nil {
            session.gateway?.recordUpstreamFailure()
        }

        guard session.phase == .hevFwdUDP else { return }

        while session.activeDNSQueries.count < Self.maxConcurrentDNSPerSession && !session.pendingDNSJobs.isEmpty {
            let nextJob = session.pendingDNSJobs.removeFirst()
            startDNSSubQuery(session: session, job: nextJob)
        }

        if session.aReadEOF && session.activeDNSQueries.isEmpty && session.bToABuf.isEmpty {
            closeSession(session)
        }
    }

    private func tryConnectNextDNSSubAddr(session: SessionContext, sub: DNSSubQuery) {
        session.handle.closeDNSFD(queryID: sub.queryID) { unregisterFDFromShard($0) }
        sub.fd = -1

        while !sub.candidateAddrs.isEmpty {
            let addr = sub.candidateAddrs.removeFirst()
            let fd = Darwin.socket(addr.family, SOCK_STREAM, IPPROTO_TCP)
            guard fd >= 0 else { continue }
            configureNonBlockingSocket(fd, isTCP: true)

            guard session.handle.attachDNSFD(fd, queryID: sub.queryID) else {
                Darwin.close(fd)
                closeSession(session)
                return
            }
            sub.fd = fd

            let rc = addr.connectSocket(fd)
            if rc == 0 {
                fdOwners[fd] = .dnsSubUpstream(sessionID: session.handle.sessionID, queryID: sub.queryID)
                onDNSSubTCPConnected(session: session, sub: sub)
                return
            }
            let err = errno
            if err == EINPROGRESS || err == EINTR {
                sub.phase = .connecting
                fdOwners[fd] = .dnsSubUpstream(sessionID: session.handle.sessionID, queryID: sub.queryID)
                setFDFilter(fd: fd, isRead: true, enabled: true)
                setFDFilter(fd: fd, isRead: false, enabled: true)
                return
            }

            session.handle.closeDNSFD(queryID: sub.queryID) { unregisterFDFromShard($0) }
            sub.fd = -1
        }

        let firstHop = sub.relay ?? sub.upstream
        UpstreamProxyAddressResolver.shared.invalidate(host: firstHop.host, port: firstHop.port)
        finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
    }

    private func queueDNSSubActiveHopInitialHandshake(sub: DNSSubQuery) {
        let activeProxy: UpstreamProxyEndpoint
        let hopTargetHost: String
        let hopTargetPort: UInt16

        if sub.isOnRelayHop, let relay = sub.relay {
            activeProxy = relay
            hopTargetHost = sub.upstream.host
            hopTargetPort = sub.upstream.port
        } else {
            activeProxy = sub.upstream
            hopTargetHost = sub.targetHost
            hopTargetPort = sub.targetPort
        }

        switch activeProxy.scheme {
        case .socks5:
            let hasAuth = (activeProxy.username != nil && !(activeProxy.username?.isEmpty ?? true))
            sub.phase = .socks5Greeting
            sub.outBuf.append(hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00])
        case .http:
            sub.phase = .httpConnect
            sub.outBuf.append(
                CageProxyWire.buildUpstreamHTTPConnectRequest(
                    targetHost: hopTargetHost,
                    targetPort: hopTargetPort,
                    username: activeProxy.username,
                    password: activeProxy.password
                )
            )
        }
    }

    private func onDNSSubTCPConnected(session: SessionContext, sub: DNSSubQuery) {
        guard sub.fd >= 0 else {
            finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
            return
        }
        sub.inBuf.clearAndRelease()
        sub.outBuf.clearAndRelease()

        queueDNSSubActiveHopInitialHandshake(sub: sub)

        if !flushWriteQueue(&sub.outBuf, to: sub.fd) {
            finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
            return
        }
        setFDFilter(fd: sub.fd, isRead: true, enabled: true)
        setFDFilter(fd: sub.fd, isRead: false, enabled: !sub.outBuf.isEmpty)
    }

    private func sendTCPDNSRequestOverSubTunnel(session: SessionContext, sub: DNSSubQuery, earlyBytes: [UInt8]) {
        sub.phase = .exchangingDNS
        sub.inBuf.clearAndRelease()
        if !earlyBytes.isEmpty {
            sub.inBuf.append(earlyBytes)
        }

        var tcpDNSReq = [UInt8]()
        tcpDNSReq.reserveCapacity(2 + sub.udpPayload.count)
        tcpDNSReq.append(UInt8((sub.udpPayload.count >> 8) & 0xFF))
        tcpDNSReq.append(UInt8(sub.udpPayload.count & 0xFF))
        tcpDNSReq.append(contentsOf: sub.udpPayload)

        sub.outBuf.append(tcpDNSReq)
        if !flushWriteQueue(&sub.outBuf, to: sub.fd) {
            finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
            return
        }
        setFDFilter(fd: sub.fd, isRead: true, enabled: true)
        setFDFilter(fd: sub.fd, isRead: false, enabled: !sub.outBuf.isEmpty)
    }

    private func handleDNSSubEvent(session: SessionContext, sub: DNSSubQuery, ev: kevent64_s) {
        if session.handle.isSevered || (session.gateway?.isKillSwitchEngaged() ?? true) {
            closeSession(session)
            return
        }
        guard sub.fd >= 0 else {
            finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
            return
        }

        if sub.phase == .connecting {
            if Self.verifyNonBlockingConnectSucceeded(sub.fd, ev: ev) {
                onDNSSubTCPConnected(session: session, sub: sub)
            } else {
                tryConnectNextDNSSubAddr(session: session, sub: sub)
            }
            return
        }

        if ev.filter == Int16(EVFILT_WRITE) {
            if !flushWriteQueue(&sub.outBuf, to: sub.fd) {
                finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                return
            }
            setFDFilter(fd: sub.fd, isRead: false, enabled: !sub.outBuf.isEmpty)
        }

        guard ev.filter == Int16(EVFILT_READ) else { return }

        var sawEOF = false
        while sub.inBuf.count < 65540 {
            let maxRead = min(scratchBuffer.count, 65540 - sub.inBuf.count)
            let n = scratchBuffer.withUnsafeMutableBytes { rawBuf in
                Darwin.read(sub.fd, rawBuf.baseAddress!, maxRead)
            }
            if n > 0 {
                scratchBuffer.withUnsafeBufferPointer { ptr in
                    sub.inBuf.append(ptr.baseAddress!, count: n)
                }
            } else if n == 0 {
                sawEOF = true
                break
            } else {
                let err = errno
                if err == EINTR { continue }
                if err == EAGAIN || err == EWOULDBLOCK { break }
                finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                return
            }
        }

        subLoop: while true {
            let activeProxy: UpstreamProxyEndpoint
            let hopTargetHost: String
            let hopTargetPort: UInt16
            if sub.isOnRelayHop, let relay = sub.relay {
                activeProxy = relay
                hopTargetHost = sub.upstream.host
                hopTargetPort = sub.upstream.port
            } else {
                activeProxy = sub.upstream
                hopTargetHost = sub.targetHost
                hopTargetPort = sub.targetPort
            }

            switch sub.phase {
            case .socks5Greeting:
                guard sub.inBuf.count >= 2 else {
                    if sawEOF { finishDNSSubQuery(session: session, sub: sub, dnsReply: nil) }
                    return
                }
                let ver = sub.inBuf[0]
                let chosen = sub.inBuf[1]
                sub.inBuf.consume(2)
                guard ver == 0x05 else {
                    finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                    return
                }
                if chosen == 0x02 {
                    guard let authPkt = CageProxyWire.buildUpstreamSocks5AuthPacket(
                        username: activeProxy.username,
                        password: activeProxy.password
                    ) else {
                        finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                        return
                    }
                    sub.phase = .socks5Auth
                    sub.outBuf.append(authPkt)
                    if !flushWriteQueue(&sub.outBuf, to: sub.fd) {
                        finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                        return
                    }
                    setFDFilter(fd: sub.fd, isRead: false, enabled: !sub.outBuf.isEmpty)
                    continue subLoop
                } else if chosen == 0x00 {
                    guard let req = CageProxyWire.buildUpstreamSocks5ConnectRequest(
                        targetHost: hopTargetHost,
                        targetPort: hopTargetPort
                    ) else {
                        finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                        return
                    }
                    sub.phase = .socks5Connect
                    sub.outBuf.append(req)
                    if !flushWriteQueue(&sub.outBuf, to: sub.fd) {
                        finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                        return
                    }
                    setFDFilter(fd: sub.fd, isRead: false, enabled: !sub.outBuf.isEmpty)
                    continue subLoop
                } else {
                    finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                    return
                }

            case .socks5Auth:
                guard sub.inBuf.count >= 2 else {
                    if sawEOF { finishDNSSubQuery(session: session, sub: sub, dnsReply: nil) }
                    return
                }
                let status = sub.inBuf[1]
                sub.inBuf.consume(2)
                guard status == 0x00,
                      let req = CageProxyWire.buildUpstreamSocks5ConnectRequest(
                          targetHost: hopTargetHost,
                          targetPort: hopTargetPort
                      )
                else {
                    finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                    return
                }
                sub.phase = .socks5Connect
                sub.outBuf.append(req)
                if !flushWriteQueue(&sub.outBuf, to: sub.fd) {
                    finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                    return
                }
                setFDFilter(fd: sub.fd, isRead: false, enabled: !sub.outBuf.isEmpty)
                continue subLoop

            case .socks5Connect:
                switch CageProxyWire.parseSocks5Packet(sub.inBuf) {
                case .needMore:
                    if sawEOF { finishDNSSubQuery(session: session, sub: sub, dnsReply: nil) }
                    return
                case .invalid:
                    finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                    return
                case .parsed(let rep, _, _, let consumed):
                    sub.inBuf.consume(consumed)
                    guard rep == 0x00 else {
                        finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                        return
                    }
                    if sub.isOnRelayHop {
                        sub.isOnRelayHop = false
                        queueDNSSubActiveHopInitialHandshake(sub: sub)
                        if !flushWriteQueue(&sub.outBuf, to: sub.fd) {
                            finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                            return
                        }
                        setFDFilter(fd: sub.fd, isRead: false, enabled: !sub.outBuf.isEmpty)
                        continue subLoop
                    }
                    let early = sub.inBuf.takeAllBytes()
                    sendTCPDNSRequestOverSubTunnel(session: session, sub: sub, earlyBytes: early)
                    continue subLoop
                }

            case .httpConnect:
                if let endIdx = CageProxyWire.findHeaderDelimiterEnd(in: sub.inBuf) {
                    let allBytes = sub.inBuf.takeAllBytes()
                    let hdr = Array(allBytes[0..<endIdx])
                    let leftover = endIdx < allBytes.count ? Array(allBytes[endIdx..<allBytes.count]) : []
                    guard let txt = String(bytes: hdr, encoding: .isoLatin1),
                          let line = txt.split(whereSeparator: \.isNewline).first,
                          line.contains(" 200 ") || line.hasSuffix(" 200")
                    else {
                        finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                        return
                    }
                    if sub.isOnRelayHop {
                        sub.isOnRelayHop = false
                        if !leftover.isEmpty {
                            sub.inBuf.append(leftover)
                        }
                        queueDNSSubActiveHopInitialHandshake(sub: sub)
                        if !flushWriteQueue(&sub.outBuf, to: sub.fd) {
                            finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                            return
                        }
                        setFDFilter(fd: sub.fd, isRead: false, enabled: !sub.outBuf.isEmpty)
                        continue subLoop
                    }
                    sendTCPDNSRequestOverSubTunnel(session: session, sub: sub, earlyBytes: leftover)
                    continue subLoop
                } else if sawEOF || sub.inBuf.count >= 16384 {
                    finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                    return
                } else {
                    return
                }

            case .exchangingDNS:
                guard sub.inBuf.count >= 2 else {
                    if sawEOF { finishDNSSubQuery(session: session, sub: sub, dnsReply: nil) }
                    return
                }
                let respLen = (Int(sub.inBuf[0]) << 8) | Int(sub.inBuf[1])
                guard respLen >= 12, respLen <= 65535 else {
                    finishDNSSubQuery(session: session, sub: sub, dnsReply: nil)
                    return
                }
                guard sub.inBuf.count >= 2 + respLen else {
                    if sawEOF { finishDNSSubQuery(session: session, sub: sub, dnsReply: nil) }
                    return
                }
                sub.inBuf.consume(2)
                var reply = [UInt8](repeating: 0, count: respLen)
                for i in 0..<respLen {
                    reply[i] = sub.inBuf[i]
                }
                finishDNSSubQuery(session: session, sub: sub, dnsReply: reply)
                return

            default:
                return
            }
        }
    }

    // MARK: - Periodic Handshake / Half-Close Deadline Sweep

    private func handlePeriodicTimeoutSweep() {
        let now = ContinuousClock.now
        var timedOutSessions: [SessionContext] = []

        for sess in sessions.values {
            if let dl = sess.deadline, now >= dl {
                timedOutSessions.append(sess)
                continue
            }
            if sess.phase == .hevFwdUDP && !sess.activeDNSQueries.isEmpty {
                var expiredSubs: [DNSSubQuery] = []
                for sub in sess.activeDNSQueries.values where now >= sub.deadline {
                    expiredSubs.append(sub)
                }
                for sub in expiredSubs {
                    finishDNSSubQuery(session: sess, sub: sub, dnsReply: nil)
                }
            }
        }

        for sess in timedOutSessions {
            switch sess.phase {
            case .dialingGuestLoopback, .guestLoopbackHandshake:
                failGuestLoopbackDial(session: sess)
            case .resolvingUpstream, .connectingUpstream,
                 .upstreamSocks5Greeting, .upstreamSocks5Auth, .upstreamSocks5Connect, .upstreamHTTPConnect:
                failUpstreamDial(session: sess)
            default:
                closeSession(sess)
            }
        }
    }
}

// MARK: - Unified Per-Cage Gateway (`127.0.0.1:<port>` + `AF_VSOCK:<vsockPort>`)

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
///    all active local TCP proxy sockets AND all active `vsock` + upstream sockets via `SO_LINGER` + `shutdown(SHUT_RDWR)`
///    and immediately removes them from the non-blocking `kqueue` shards in `< 10ms`.
private final class CageUnifiedGateway: NSObject, VZVirtioSocketListenerDelegate, @unchecked Sendable {
    private static let maxReverseDNSEntries: Int = 2048

    private struct InternalOAuthGrant {
        let port: UInt16
        var expiresAtMonotonic: ContinuousClock.Instant
        var expiresAtWall: Date
        let initialTTLSeconds: Double
        var remainingHits: Int
        var deliveredCount: Int
    }

    private struct ReverseDNSCacheEntry {
        var domain: String
        var expiresAt: ContinuousClock.Instant
        var lastTouchSeq: UInt64
    }

    private let lock = NSLock()
    private var binding: CageProxyBinding
    private var activeListenerID: UInt64 = 0
    private var localBoundPort: UInt16 = 0
    private var localListenerRunning: Bool = false
    private var vsockAttachedFlag: Bool = false
    private weak var socketDeviceRef: VZVirtioSocketDevice?
    private var killSwitchReasons: Set<CageKillSwitchReason> = []
    private var killSwitchEngaged: Bool {
        !killSwitchReasons.isEmpty
    }

    private var activeSessions: [UInt64: SharedSessionHandle] = [:]
    private var oauthCallbackGrants: [UInt16: InternalOAuthGrant] = [:]
    private var reverseDNSCache: [String: ReverseDNSCacheEntry] = [:]
    private var reverseDNSTouchSeq: UInt64 = 1

    private var localAcceptedConnections: Int = 0
    private var vsockAcceptedConnections: Int = 0
    private var tcpConnectRequests: Int = 0
    private var localSocks5Requests: Int = 0
    private var localHttpConnectRequests: Int = 0
    private var localHttpForwardRequests: Int = 0
    private var rejectedLocalUdpAssociateRequests: Int = 0
    private var udpDnsTranslatedQueries: Int = 0
    private var vsockDnsDomainUpgradedConnects: Int = 0
    private var blockedNonDnsUdpFrames: Int = 0
    private var oauthLoopbackBridgedConnections: Int = 0
    private var rejectedLoopbackRequests: Int = 0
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

    func setVsockAttached(_ attached: Bool, socketDevice: VZVirtioSocketDevice? = nil) {
        var vsockToSever: [SharedSessionHandle] = []
        lock.lock()
        vsockAttachedFlag = attached
        socketDeviceRef = attached ? socketDevice : nil
        if !attached {
            oauthCallbackGrants.removeAll()
            reverseDNSCache.removeAll()
            for (sid, handle) in activeSessions where handle.channel == .vsock {
                vsockToSever.append(handle)
                activeSessions.removeValue(forKey: sid)
            }
        }
        lock.unlock()

        Self.severHandles(vsockToSever)
    }

    func registerOAuthLoopbackCallback(
        port: UInt16,
        ttlSeconds: Double = 180.0,
        maxHits: Int = 16
    ) throws -> CageOAuthCallbackGrant {
        guard (1024...65535).contains(port) else {
            throw CageProxyError.invalidOAuthCallbackPort(port)
        }
        let clampedTTL = min(600.0, max(5.0, ttlSeconds))
        let clampedHits = min(64, max(1, maxHits))
        let nowMono = ContinuousClock.now
        let expiresMono = nowMono.advanced(by: .milliseconds(Int64(clampedTTL * 1000.0)))
        let expiresWall = Date().addingTimeInterval(clampedTTL)
        let iso = ISO8601DateFormatter().string(from: expiresWall)

        lock.lock()
        let cageID = binding.cageID
        oauthCallbackGrants[port] = InternalOAuthGrant(
            port: port,
            expiresAtMonotonic: expiresMono,
            expiresAtWall: expiresWall,
            initialTTLSeconds: clampedTTL,
            remainingHits: clampedHits,
            deliveredCount: 0
        )
        lock.unlock()

        return CageOAuthCallbackGrant(
            cageID: cageID,
            port: port,
            ttlSeconds: clampedTTL,
            remainingHits: clampedHits,
            expiresAt: iso
        )
    }

    func revokeOAuthLoopbackCallbacks(port: UInt16? = nil) {
        lock.lock()
        if let port {
            oauthCallbackGrants.removeValue(forKey: port)
        } else {
            oauthCallbackGrants.removeAll()
        }
        lock.unlock()
    }

    func activeOAuthLoopbackCallbacks() -> [CageOAuthCallbackGrant] {
        let nowMono = ContinuousClock.now
        let fmt = ISO8601DateFormatter()
        lock.lock()
        defer { lock.unlock() }
        var valid: [CageOAuthCallbackGrant] = []
        var expiredPorts: [UInt16] = []
        for (port, grant) in oauthCallbackGrants {
            if grant.expiresAtMonotonic <= nowMono || grant.remainingHits <= 0 {
                expiredPorts.append(port)
                continue
            }
            valid.append(
                CageOAuthCallbackGrant(
                    cageID: binding.cageID,
                    port: port,
                    ttlSeconds: grant.initialTTLSeconds,
                    remainingHits: grant.remainingHits,
                    expiresAt: fmt.string(from: grant.expiresAtWall)
                )
            )
        }
        for p in expiredPorts {
            oauthCallbackGrants.removeValue(forKey: p)
        }
        return valid.sorted { $0.port < $1.port }
    }

    fileprivate func authorizeOAuthLoopbackCallback(port: UInt16) -> Bool {
        guard (1024...65535).contains(port) else { return false }
        let nowMono = ContinuousClock.now
        lock.lock()
        defer { lock.unlock() }
        guard !killSwitchEngaged, vsockAttachedFlag, socketDeviceRef != nil else {
            return false
        }
        guard var grant = oauthCallbackGrants[port] else {
            return false
        }
        if grant.expiresAtMonotonic <= nowMono || grant.remainingHits <= 0 {
            oauthCallbackGrants.removeValue(forKey: port)
            return false
        }
        grant.remainingHits -= 1
        oauthLoopbackBridgedConnections += 1
        if grant.remainingHits <= 0 {
            oauthCallbackGrants.removeValue(forKey: port)
        } else {
            oauthCallbackGrants[port] = grant
        }
        return true
    }

    fileprivate func markOAuthLoopbackCallbackDelivered(port: UInt16) {
        let graceMono = ContinuousClock.now.advanced(by: .seconds(15))
        let graceWall = Date().addingTimeInterval(15.0)
        lock.lock()
        if var grant = oauthCallbackGrants[port] {
            grant.deliveredCount += 1
            if grant.expiresAtMonotonic > graceMono {
                grant.expiresAtMonotonic = graceMono
                grant.expiresAtWall = graceWall
            }
            oauthCallbackGrants[port] = grant
        }
        lock.unlock()
    }

    fileprivate func dialGuestOAuthLoopback(
        completion: @escaping @Sendable (Int32, ActiveVsockBox?) -> Void
    ) {
        DispatchQueue.main.async { [weak self] in
            guard let self else {
                completion(-1, nil)
                return
            }
            self.lock.lock()
            let device = self.socketDeviceRef
            let ks = self.killSwitchEngaged
            self.lock.unlock()

            guard !ks, let device else {
                completion(-1, nil)
                return
            }

            device.connect(toPort: VsockControlClient.defaultOAuthLoopbackPort) { result in
                switch result {
                case .success(let conn):
                    let dupFD = Darwin.dup(conn.fileDescriptor)
                    guard dupFD >= 0 else {
                        conn.close()
                        completion(-1, nil)
                        return
                    }
                    completion(dupFD, ActiveVsockBox(conn))
                case .failure:
                    completion(-1, nil)
                }
            }
        }
    }

    @discardableResult
    func startLocalListener(preferredPort: UInt16 = 0) throws -> UInt16 {
        lock.lock()
        if localListenerRunning, activeListenerID != 0,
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
        configureNonBlockingSocket(fd, isTCP: false)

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

        guard Darwin.listen(fd, 1024) == 0 else {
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
        let listenerID = KqueueProxyEngine.shared.allocateListenerID()

        lock.lock()
        self.activeListenerID = listenerID
        self.localBoundPort = assignedPort
        self.localListenerRunning = true
        lock.unlock()

        KqueueProxyEngine.shared.registerListener(listenerID: listenerID, serverFD: fd, gateway: self)
        return assignedPort
    }

    func stopLocalListener() {
        var localToSever: [SharedSessionHandle] = []
        lock.lock()
        let listenerID = activeListenerID
        activeListenerID = 0
        localBoundPort = 0
        localListenerRunning = false
        for (sid, handle) in activeSessions where handle.channel == .localProxy {
            localToSever.append(handle)
            activeSessions.removeValue(forKey: sid)
        }
        lock.unlock()

        if listenerID != 0 {
            KqueueProxyEngine.shared.unregisterAndCloseListener(listenerID: listenerID)
        }
        Self.severHandles(localToSever)
    }

    func shutdownGateway() {
        _ = setKillSwitch(engaged: true, reason: .proxyDropped)
        stopLocalListener()
        lock.lock()
        reverseDNSCache.removeAll()
        lock.unlock()
    }

    func updateBinding(
        upstream: UpstreamProxyEndpoint,
        relay: UpstreamProxyEndpoint? = nil,
        remoteDNSHost: String? = nil,
        remoteDNSPort: UInt16? = nil,
        netns: String? = nil,
        severOnUpstreamChange: Bool = true
    ) {
        var sessionsToSever: [SharedSessionHandle] = []
        lock.lock()
        let changed = (binding.upstream != upstream) || (binding.relay != relay)
        binding.upstream = upstream
        binding.relay = relay
        if let remoteDNSHost, !remoteDNSHost.isEmpty {
            binding.remoteDNSHost = remoteDNSHost
        }
        if let remoteDNSPort, remoteDNSPort > 0 {
            binding.remoteDNSPort = remoteDNSPort
        }
        if let netns, !netns.isEmpty {
            binding.netns = netns
        }
        if changed {
            reverseDNSCache.removeAll()
            if severOnUpstreamChange {
                sessionsToSever = Array(activeSessions.values)
                activeSessions.removeAll()
            }
        }
        lock.unlock()

        Self.severHandles(sessionsToSever)
    }

    /// Atomically updates upstream (and optional relay) proxy endpoint after Pre-flight Region Guard passes,
    /// unconditionally flushing per-cage reverse-DNS domain mappings and clearing ONLY protective system locks
    /// (`proxy_dropped`, `region_drift`, `sleep_guard`) while strictly preserving any user `manual` lock
    /// and keeping identical `localBoundPort` + `vsockPort`.
    func hotReconnectUpstream(
        _ upstream: UpstreamProxyEndpoint,
        relay: UpstreamProxyEndpoint? = nil,
        remoteDNSHost: String? = nil,
        remoteDNSPort: UInt16? = nil
    ) -> CageGatewayEndpointInfo {
        UpstreamProxyAddressResolver.shared.invalidate(host: upstream.host, port: upstream.port)
        if let relay {
            UpstreamProxyAddressResolver.shared.invalidate(host: relay.host, port: relay.port)
        }

        var sessionsToSever: [SharedSessionHandle] = []
        lock.lock()
        let oldUpstream = binding.upstream
        let oldRelay = binding.relay
        binding.upstream = upstream
        binding.relay = relay
        if let remoteDNSHost, !remoteDNSHost.isEmpty {
            binding.remoteDNSHost = remoteDNSHost
        }
        if let remoteDNSPort, remoteDNSPort > 0 {
            binding.remoteDNSPort = remoteDNSPort
        }
        reverseDNSCache.removeAll()
        sessionsToSever = Array(activeSessions.values)
        activeSessions.removeAll()
        killSwitchReasons.subtract(CageKillSwitchReason.protectiveReasons)
        lock.unlock()

        if oldUpstream != upstream {
            UpstreamProxyAddressResolver.shared.invalidate(host: oldUpstream.host, port: oldUpstream.port)
        }
        if let oldRelay, oldRelay != relay {
            UpstreamProxyAddressResolver.shared.invalidate(host: oldRelay.host, port: oldRelay.port)
        }
        Self.severHandles(sessionsToSever)
        return endpointInfo()
    }

    @discardableResult
    func setKillSwitch(
        engaged: Bool,
        reason: CageKillSwitchReason = .manual,
        clearProtectiveLocks: Bool = false
    ) -> CageKillSwitchResult {
        let t0 = ContinuousClock.now
        var sessionsToSever: [SharedSessionHandle] = []
        var cageIDCopy = ""
        var effectiveEngaged = false
        var manualEngaged = false
        var sortedReasons: [String] = []

        lock.lock()
        cageIDCopy = binding.cageID
        if engaged {
            killSwitchReasons.insert(reason)
        } else {
            killSwitchReasons.remove(reason)
            if clearProtectiveLocks {
                killSwitchReasons.subtract(CageKillSwitchReason.protectiveReasons)
            }
        }
        effectiveEngaged = !killSwitchReasons.isEmpty
        manualEngaged = killSwitchReasons.contains(.manual)
        sortedReasons = killSwitchReasons.map(\.rawValue).sorted()
        if engaged || effectiveEngaged {
            oauthCallbackGrants.removeAll()
            sessionsToSever = Array(activeSessions.values)
            activeSessions.removeAll()
        }
        lock.unlock()

        var severedLocal = 0
        var severedVsock = 0
        for handle in sessionsToSever {
            switch handle.channel {
            case .localProxy:
                severedLocal += 1
            case .vsock:
                severedVsock += 1
            }
        }

        Self.severHandles(sessionsToSever)

        let dur = t0.duration(to: ContinuousClock.now)
        let elapsedMs = Double(dur.components.seconds) * 1000.0
            + Double(dur.components.attoseconds) / 1_000_000_000_000_000.0

        return CageKillSwitchResult(
            cageID: cageIDCopy,
            killSwitchEngaged: effectiveEngaged,
            manualKillSwitchEngaged: manualEngaged,
            killSwitchReasons: sortedReasons,
            severedLocalSessions: severedLocal,
            severedVsockSessions: severedVsock,
            severElapsedMs: elapsedMs
        )
    }

    /// Atomically replaces any active protective lock reason with `protectiveReason` under `lock`
    /// (0-nanosecond unlock window, strictly preserving `.manual` if set).
    @discardableResult
    func transitionProtectiveLock(to protectiveReason: CageKillSwitchReason) -> CageKillSwitchResult {
        precondition(protectiveReason.isProtectiveSystemLock)
        let t0 = ContinuousClock.now
        var sessionsToSever: [SharedSessionHandle] = []
        var cageIDCopy = ""
        var manualEngaged = false
        var sortedReasons: [String] = []

        lock.lock()
        cageIDCopy = binding.cageID
        killSwitchReasons.subtract(CageKillSwitchReason.protectiveReasons)
        killSwitchReasons.insert(protectiveReason)
        manualEngaged = killSwitchReasons.contains(.manual)
        sortedReasons = killSwitchReasons.map(\.rawValue).sorted()
        oauthCallbackGrants.removeAll()
        sessionsToSever = Array(activeSessions.values)
        activeSessions.removeAll()
        lock.unlock()

        var severedLocal = 0
        var severedVsock = 0
        for handle in sessionsToSever {
            switch handle.channel {
            case .localProxy:
                severedLocal += 1
            case .vsock:
                severedVsock += 1
            }
        }

        Self.severHandles(sessionsToSever)

        let dur = t0.duration(to: ContinuousClock.now)
        let elapsedMs = Double(dur.components.seconds) * 1000.0
            + Double(dur.components.attoseconds) / 1_000_000_000_000_000.0

        return CageKillSwitchResult(
            cageID: cageIDCopy,
            killSwitchEngaged: true,
            manualKillSwitchEngaged: manualEngaged,
            killSwitchReasons: sortedReasons,
            severedLocalSessions: severedLocal,
            severedVsockSessions: severedVsock,
            severElapsedMs: elapsedMs
        )
    }

    @discardableResult
    func clearProtectiveLocks() -> CageKillSwitchResult {
        let t0 = ContinuousClock.now
        var cageIDCopy = ""
        var effectiveEngaged = false
        var manualEngaged = false
        var sortedReasons: [String] = []

        lock.lock()
        cageIDCopy = binding.cageID
        killSwitchReasons.subtract(CageKillSwitchReason.protectiveReasons)
        effectiveEngaged = !killSwitchReasons.isEmpty
        manualEngaged = killSwitchReasons.contains(.manual)
        sortedReasons = killSwitchReasons.map(\.rawValue).sorted()
        lock.unlock()

        let dur = t0.duration(to: ContinuousClock.now)
        let elapsedMs = Double(dur.components.seconds) * 1000.0
            + Double(dur.components.attoseconds) / 1_000_000_000_000_000.0

        return CageKillSwitchResult(
            cageID: cageIDCopy,
            killSwitchEngaged: effectiveEngaged,
            manualKillSwitchEngaged: manualEngaged,
            killSwitchReasons: sortedReasons,
            severedLocalSessions: 0,
            severedVsockSessions: 0,
            severElapsedMs: elapsedMs
        )
    }

    private static func severHandles(_ handles: [SharedSessionHandle]) {
        guard !handles.isEmpty else { return }
        for handle in handles {
            handle.severImmediately()
        }
        KqueueProxyEngine.shared.severSessions(handles)
    }

    func isKillSwitchEngaged() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return killSwitchEngaged
    }

    func isManualKillSwitchEngaged() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return killSwitchReasons.contains(.manual)
    }

    func currentKillSwitchReasons() -> Set<CageKillSwitchReason> {
        lock.lock()
        defer { lock.unlock() }
        return killSwitchReasons
    }

    func endpointInfo() -> CageGatewayEndpointInfo {
        lock.lock()
        defer { lock.unlock() }
        let host = "127.0.0.1"
        let port = localBoundPort
        let sortedReasons = killSwitchReasons.map(\.rawValue).sorted()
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
            relayProxy: binding.relay?.redactedDescription,
            upstreamProxy: binding.upstream.redactedDescription,
            killSwitchEngaged: killSwitchEngaged,
            manualKillSwitchEngaged: killSwitchReasons.contains(.manual),
            killSwitchReasons: sortedReasons
        )
    }

    func snapshotMetrics() -> CageGatewayMetrics {
        lock.lock()
        defer { lock.unlock() }
        var activeLocal = 0
        var activeVsock = 0
        for handle in activeSessions.values {
            switch handle.channel {
            case .localProxy:
                activeLocal += 1
            case .vsock:
                activeVsock += 1
            }
        }
        let sortedReasons = killSwitchReasons.map(\.rawValue).sorted()
        return CageGatewayMetrics(
            cageID: binding.cageID,
            localProxyHost: "127.0.0.1",
            localProxyPort: localBoundPort,
            vsockPort: binding.vsockPort,
            vsockAttached: vsockAttachedFlag,
            relayProxy: binding.relay?.redactedDescription,
            upstreamProxy: binding.upstream.redactedDescription,
            killSwitchEngaged: killSwitchEngaged,
            manualKillSwitchEngaged: killSwitchReasons.contains(.manual),
            killSwitchReasons: sortedReasons,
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
            vsockDnsDomainUpgradedConnects: vsockDnsDomainUpgradedConnects,
            reverseDnsCacheEntries: reverseDNSCache.count,
            blockedNonDnsUdpFrames: blockedNonDnsUdpFrames,
            oauthLoopbackBridgedConnections: oauthLoopbackBridgedConnections,
            rejectedLoopbackRequests: rejectedLoopbackRequests,
            rejectedByKillSwitch: rejectedByKillSwitch,
            upstreamFailures: upstreamFailures
        )
    }

    // MARK: - Entrance 1 & 2 Registration Callbacks for `KqueueProxyEngine`

    fileprivate func registerAcceptedLocalClient(
        clientFD: Int32,
        listenerID: UInt64,
        engine: KqueueProxyEngine
    ) -> SharedSessionHandle? {
        lock.lock()
        if !localListenerRunning || activeListenerID != listenerID {
            lock.unlock()
            Darwin.close(clientFD)
            return nil
        }
        if killSwitchEngaged {
            rejectedByKillSwitch += 1
            lock.unlock()
            var rst = linger(l_onoff: 1, l_linger: 0)
            _ = Darwin.setsockopt(clientFD, SOL_SOCKET, SO_LINGER, &rst, socklen_t(MemoryLayout<linger>.size))
            _ = Darwin.shutdown(clientFD, SHUT_RDWR)
            Darwin.close(clientFD)
            return nil
        }

        let sessionID = engine.allocateSessionID()
        localAcceptedConnections += 1
        let shardIdx = engine.shardIndex(forSessionID: sessionID)
        let handle = SharedSessionHandle(
            sessionID: sessionID,
            shardIndex: shardIdx,
            channel: .localProxy,
            clientFD: clientFD,
            vsockBox: nil
        )
        activeSessions[sessionID] = handle
        lock.unlock()
        return handle
    }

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

        configureNonBlockingSocket(dupFD, isTCP: false)

        let sessionID = KqueueProxyEngine.shared.allocateSessionID()
        vsockAcceptedConnections += 1
        let box = ActiveVsockBox(connection)
        let shardIdx = KqueueProxyEngine.shared.shardIndex(forSessionID: sessionID)
        let handle = SharedSessionHandle(
            sessionID: sessionID,
            shardIndex: shardIdx,
            channel: .vsock,
            clientFD: dupFD,
            vsockBox: box
        )
        activeSessions[sessionID] = handle
        lock.unlock()

        KqueueProxyEngine.shared.enqueueSession(handle: handle, gateway: self)
        return true
    }

    fileprivate func notifySessionFinished(sessionID: UInt64) {
        lock.lock()
        activeSessions.removeValue(forKey: sessionID)
        lock.unlock()
    }

    // MARK: - Thread-Safe Metric & Binding Accessors for `KqueueProxyShard`

    fileprivate func recordRejectedLocalCommand(cmd: UInt8) {
        lock.lock()
        if cmd == 0x03 {
            rejectedLocalUdpAssociateRequests += 1
        }
        lock.unlock()
    }

    fileprivate func recordLocalSocks5Connect() -> CageProxyBinding {
        lock.lock()
        defer { lock.unlock() }
        localSocks5Requests += 1
        tcpConnectRequests += 1
        return binding
    }

    fileprivate func recordLocalHTTPConnect() -> CageProxyBinding {
        lock.lock()
        defer { lock.unlock() }
        localHttpConnectRequests += 1
        tcpConnectRequests += 1
        return binding
    }

    fileprivate func recordLocalHTTPForward() -> CageProxyBinding {
        lock.lock()
        defer { lock.unlock() }
        localHttpForwardRequests += 1
        tcpConnectRequests += 1
        return binding
    }

    fileprivate func recordVsockTCPConnectAndResolveDomain(
        requestedHost: String,
        requestedPort: UInt16
    ) -> (binding: CageProxyBinding, resolvedHost: String) {
        let now = ContinuousClock.now
        lock.lock()
        defer { lock.unlock() }
        tcpConnectRequests += 1

        if !(requestedHost == binding.gatewayDNSIPv4 && requestedPort == 53),
           var cached = reverseDNSCache[requestedHost] {
            if cached.expiresAt > now {
                reverseDNSTouchSeq &+= 1
                cached.lastTouchSeq = reverseDNSTouchSeq
                reverseDNSCache[requestedHost] = cached
                vsockDnsDomainUpgradedConnects += 1
                return (binding, cached.domain)
            } else {
                reverseDNSCache.removeValue(forKey: requestedHost)
            }
        }
        return (binding, requestedHost)
    }

    fileprivate func recordDNSResolvedMappings(from dnsPacket: [UInt8]) {
        let mappings = CageProxyWire.extractResolvedIPv4DomainMappings(from: dnsPacket)
        guard !mappings.isEmpty else { return }
        let now = ContinuousClock.now

        lock.lock()
        defer { lock.unlock() }
        let gwIP = binding.gatewayDNSIPv4
        let tunIP = binding.tunIPv4

        for item in mappings where item.ipv4 != gwIP && item.ipv4 != tunIP {
            reverseDNSTouchSeq &+= 1
            reverseDNSCache[item.ipv4] = ReverseDNSCacheEntry(
                domain: item.domain,
                expiresAt: now.advanced(by: .seconds(item.ttlSeconds)),
                lastTouchSeq: reverseDNSTouchSeq
            )
        }

        if reverseDNSCache.count > Self.maxReverseDNSEntries {
            // 1. Purge any expired entries first
            for (ipKey, entry) in reverseDNSCache where entry.expiresAt <= now {
                reverseDNSCache.removeValue(forKey: ipKey)
            }
            // 2. If still above capacity, evict oldest LRU entries down to maxReverseDNSEntries
            if reverseDNSCache.count > Self.maxReverseDNSEntries {
                let overflow = reverseDNSCache.count - Self.maxReverseDNSEntries
                let sortedByLRU = reverseDNSCache.sorted { $0.value.lastTouchSeq < $1.value.lastTouchSeq }
                for idx in 0..<overflow {
                    reverseDNSCache.removeValue(forKey: sortedByLRU[idx].key)
                }
            }
        }
    }

    fileprivate func recordUdpDnsTranslatedQuery() -> CageProxyBinding {
        lock.lock()
        defer { lock.unlock() }
        udpDnsTranslatedQueries += 1
        return binding
    }

    fileprivate func recordBlockedNonDnsUdpFrame() {
        lock.lock()
        blockedNonDnsUdpFrames += 1
        lock.unlock()
    }

    fileprivate func recordRejectedLoopbackRequest() {
        lock.lock()
        rejectedLoopbackRequests += 1
        lock.unlock()
    }

    fileprivate func recordUpstreamFailure() {
        lock.lock()
        upstreamFailures += 1
        lock.unlock()
    }
}

// MARK: - Public `@MainActor` `CageProxyMultiplexer`

/// Host-side Web + CLI unified per-cage proxy gateway & synchronized physical Kill Switch controller.
///
/// For each active `cage_id`, `CageProxyMultiplexer` exposes:
/// 1. A loopback-only local proxy gateway `127.0.0.1:<ephemeral_port>` (auto-detecting SOCKS5 with
///    remote `ATYP=DOMAINNAME` DNS & `UDP ASSOCIATE` rejection + HTTP `CONNECT` / plain HTTP proxy)
///    for Electron `WebContentsView` (`session.setProxy()`);
/// 2. A dedicated `AF_VSOCK` listener (`5101`, `5102`, ...) for Guest Linux `netns` `hev-socks5-tunnel`
///    (including UDP-53 -> remote TCP-53 DNS translation).
///
/// All tunnel I/O is driven by a shared sharded non-blocking `kqueue` event loop (4 fixed POSIX threads),
/// completely eliminating per-connection GCD thread exhaustion even with 500+ active Keep-Alive HTTPS connections.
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
        relay: UpstreamProxyEndpoint? = nil,
        netns: String? = nil,
        remoteDNSHost: String = "8.8.8.8",
        remoteDNSPort: UInt16 = 53,
        preferredLocalPort: UInt16 = 0,
        explicitVsockPort: UInt32? = nil,
        explicitGatewayDNSIPv4: String? = nil,
        killSwitchEngaged: Bool? = nil,
        killSwitchReason: CageKillSwitchReason = .proxyDropped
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
                relay: relay,
                remoteDNSHost: remoteDNSHost,
                remoteDNSPort: remoteDNSPort,
                netns: netns,
                severOnUpstreamChange: true
            )
            _ = try existing.gateway.startLocalListener(preferredPort: preferredLocalPort)
            if let killSwitchEngaged {
                if killSwitchEngaged {
                    _ = existing.gateway.setKillSwitch(engaged: true, reason: killSwitchReason)
                } else {
                    // Never clear user `.manual` lock automatically on gateway rebind!
                    _ = existing.gateway.clearProtectiveLocks()
                }
            }
            if let socketDevice = attachedSocketDevice, !existing.vsockMounted {
                socketDevice.setSocketListener(existing.listener, forPort: existing.gateway.vsockPort)
                existing.vsockMounted = true
                existing.gateway.setVsockAttached(true, socketDevice: socketDevice)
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
            relay: relay,
            netns: slot.netns,
            tunIPv4: slot.tunIPv4,
            tunCIDR: slot.tunCIDR,
            bridgePort: slot.bridgePort,
            preferredLocalPort: preferredLocalPort
        )

        let gateway = CageUnifiedGateway(binding: binding)
        if let killSwitchEngaged, killSwitchEngaged {
            _ = gateway.setKillSwitch(engaged: true, reason: killSwitchReason)
        }
        _ = try gateway.startLocalListener(preferredPort: preferredLocalPort)

        let listener = VZVirtioSocketListener()
        listener.delegate = gateway
        var mounted = false
        if let socketDevice = attachedSocketDevice {
            socketDevice.setSocketListener(listener, forPort: binding.vsockPort)
            mounted = true
            gateway.setVsockAttached(true, socketDevice: socketDevice)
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
            entry.gateway.setVsockAttached(true, socketDevice: socketDevice)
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
                relay: binding.relay,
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
    public func setKillSwitch(
        engaged: Bool,
        reason: CageKillSwitchReason = .manual,
        clearProtectiveLocks: Bool = false,
        forCage cageID: String
    ) throws -> CageKillSwitchResult {
        guard let entry = entries[cageID] else {
            throw CageProxyError.unknownCage(cageID)
        }
        let result = entry.gateway.setKillSwitch(
            engaged: engaged,
            reason: reason,
            clearProtectiveLocks: clearProtectiveLocks
        )
        objectWillChange.send()
        return result
    }

    @discardableResult
    public func transitionProtectiveLock(
        to protectiveReason: CageKillSwitchReason,
        forCage cageID: String
    ) throws -> CageKillSwitchResult {
        guard let entry = entries[cageID] else {
            throw CageProxyError.unknownCage(cageID)
        }
        let result = entry.gateway.transitionProtectiveLock(to: protectiveReason)
        objectWillChange.send()
        return result
    }

    @discardableResult
    public func engageProtectiveLockForAllCages(_ reason: CageKillSwitchReason) -> [CageKillSwitchResult] {
        precondition(reason.isProtectiveSystemLock)
        var results: [CageKillSwitchResult] = []
        for cageID in entries.keys.sorted() {
            if let entry = entries[cageID] {
                results.append(entry.gateway.setKillSwitch(engaged: true, reason: reason))
            }
        }
        if !results.isEmpty {
            objectWillChange.send()
        }
        return results
    }

    @discardableResult
    public func hotReconnectGateway(
        forCage cageID: String,
        upstream: UpstreamProxyEndpoint,
        relay: UpstreamProxyEndpoint? = nil,
        remoteDNSHost: String? = nil,
        remoteDNSPort: UInt16? = nil
    ) throws -> CageGatewayEndpointInfo {
        if let entry = entries[cageID] {
            let info = entry.gateway.hotReconnectUpstream(
                upstream,
                relay: relay,
                remoteDNSHost: remoteDNSHost,
                remoteDNSPort: remoteDNSPort
            )
            objectWillChange.send()
            return info
        }
        return try bindGateway(
            cageID: cageID,
            upstream: upstream,
            relay: relay,
            remoteDNSHost: remoteDNSHost ?? "8.8.8.8",
            remoteDNSPort: remoteDNSPort ?? 53,
            killSwitchEngaged: false
        )
    }

    public func isKillSwitchEngaged(forCage cageID: String) -> Bool {
        entries[cageID]?.gateway.isKillSwitchEngaged() ?? false
    }

    public func isManualKillSwitchEngaged(forCage cageID: String) -> Bool {
        entries[cageID]?.gateway.isManualKillSwitchEngaged() ?? false
    }

    public func killSwitchReasons(forCage cageID: String) -> Set<CageKillSwitchReason> {
        entries[cageID]?.gateway.currentKillSwitchReasons() ?? []
    }

    @discardableResult
    public func registerOAuthLoopbackCallback(
        port: UInt16,
        forCage cageID: String,
        ttlSeconds: Double = 180.0,
        maxHits: Int = 16
    ) throws -> CageOAuthCallbackGrant {
        guard let entry = entries[cageID] else {
            throw CageProxyError.unknownCage(cageID)
        }
        return try entry.gateway.registerOAuthLoopbackCallback(
            port: port,
            ttlSeconds: ttlSeconds,
            maxHits: maxHits
        )
    }

    public func revokeOAuthLoopbackCallbacks(forCage cageID: String, port: UInt16? = nil) {
        entries[cageID]?.gateway.revokeOAuthLoopbackCallbacks(port: port)
    }

    public func activeOAuthLoopbackCallbacks(forCage cageID: String) -> [CageOAuthCallbackGrant] {
        entries[cageID]?.gateway.activeOAuthLoopbackCallbacks() ?? []
    }

    public func updateUpstream(
        _ upstream: UpstreamProxyEndpoint,
        relay: UpstreamProxyEndpoint? = nil,
        forCage cageID: String
    ) throws {
        guard let entry = entries[cageID] else {
            throw CageProxyError.unknownCage(cageID)
        }
        entry.gateway.updateBinding(upstream: upstream, relay: relay, severOnUpstreamChange: true)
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
