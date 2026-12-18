import Darwin
import Foundation

/// Mock identity returned by an embedded offline self-test SOCKS5 + HTTP/TCP-DNS target.
public struct MockProxyIdentity: Sendable, Codable, Equatable {
    public let cage_route: String
    public let country: String
    public let ip: String
    public let dns_pop: String
    public let resolvedTargetIPv4: String
    public let city: String
    public let timezone: String
    public let asn: String
    public let org: String

    public init(
        cageRoute: String,
        country: String,
        ip: String,
        dnsPop: String,
        resolvedTargetIPv4: String,
        city: String = "Unknown",
        timezone: String = "Etc/UTC",
        asn: String = "AS64512",
        org: String = "AS64512 Mock ISP"
    ) {
        self.cage_route = cageRoute
        self.country = country
        self.ip = ip
        self.dns_pop = dnsPop
        self.resolvedTargetIPv4 = resolvedTargetIPv4
        self.city = city
        self.timezone = timezone
        self.asn = asn
        self.org = org
    }

    public static let indiaProxyA = MockProxyIdentity(
        cageRoute: "proxy-a",
        country: "IN",
        ip: "103.21.244.10",
        dnsPop: "BOM-India",
        resolvedTargetIPv4: "198.18.100.10",
        city: "Mumbai",
        timezone: "Asia/Kolkata",
        asn: "AS45609",
        org: "AS45609 Bharti Airtel Ltd."
    )

    public static let usProxyB = MockProxyIdentity(
        cageRoute: "proxy-b",
        country: "US",
        ip: "104.28.14.20",
        dnsPop: "LAX-UnitedStates",
        resolvedTargetIPv4: "198.18.100.20",
        city: "Los Angeles",
        timezone: "America/Los_Angeles",
        asn: "AS13335",
        org: "AS13335 Cloudflare, Inc."
    )

    public static let japanProxy = MockProxyIdentity(
        cageRoute: "proxy-jp",
        country: "JP",
        ip: "133.242.18.30",
        dnsPop: "TYO-Japan",
        resolvedTargetIPv4: "198.18.100.30",
        city: "Tokyo",
        timezone: "Asia/Tokyo",
        asn: "AS9370",
        org: "AS9370 SAKURA Internet Inc."
    )

    public static let singaporeProxy = MockProxyIdentity(
        cageRoute: "proxy-sg",
        country: "SG",
        ip: "103.6.84.40",
        dnsPop: "SIN-Singapore",
        resolvedTargetIPv4: "198.18.100.40",
        city: "Singapore",
        timezone: "Asia/Singapore",
        asn: "AS45090",
        org: "AS45090 Singtel Fibre"
    )

    public static let turkeyProxy = MockProxyIdentity(
        cageRoute: "proxy-tr",
        country: "TR",
        ip: "88.255.42.50",
        dnsPop: "IST-Turkey",
        resolvedTargetIPv4: "198.18.100.50",
        city: "Istanbul",
        timezone: "Europe/Istanbul",
        asn: "AS9121",
        org: "AS9121 Turk Telekom"
    )

    public static let taiwanProxy = MockProxyIdentity(
        cageRoute: "proxy-tw",
        country: "TW",
        ip: "114.32.16.60",
        dnsPop: "TPE-Taiwan",
        resolvedTargetIPv4: "198.18.100.60",
        city: "Taipei",
        timezone: "Asia/Taipei",
        asn: "AS3462",
        org: "AS3462 Chunghwa Telecom"
    )

    public static let ukProxy = MockProxyIdentity(
        cageRoute: "proxy-gb",
        country: "GB",
        ip: "81.2.69.70",
        dnsPop: "LON-UnitedKingdom",
        resolvedTargetIPv4: "198.18.100.70",
        city: "London",
        timezone: "Europe/London",
        asn: "AS2856",
        org: "AS2856 British Telecommunications PLC"
    )

    public static let koreaProxy = MockProxyIdentity(
        cageRoute: "proxy-kr",
        country: "KR",
        ip: "211.234.64.80",
        dnsPop: "ICN-SouthKorea",
        resolvedTargetIPv4: "198.18.100.80",
        city: "Seoul",
        timezone: "Asia/Seoul",
        asn: "AS4766",
        org: "AS4766 Korea Telecom"
    )

    public static let germanyProxy = MockProxyIdentity(
        cageRoute: "proxy-de",
        country: "DE",
        ip: "80.150.12.90",
        dnsPop: "FRA-Germany",
        resolvedTargetIPv4: "198.18.100.90",
        city: "Frankfurt",
        timezone: "Europe/Berlin",
        asn: "AS3320",
        org: "AS3320 Deutsche Telekom AG"
    )

    public static let franceProxy = MockProxyIdentity(
        cageRoute: "proxy-fr",
        country: "FR",
        ip: "82.64.18.40",
        dnsPop: "CDG-France",
        resolvedTargetIPv4: "198.18.100.95",
        city: "Paris",
        timezone: "Europe/Paris",
        asn: "AS12322",
        org: "AS12322 Free SAS"
    )

    public static func forRegionCode(_ rawCode: String) -> MockProxyIdentity? {
        switch rawCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() {
        case "IN":
            return .indiaProxyA
        case "US":
            return .usProxyB
        case "JP":
            return .japanProxy
        case "SG":
            return .singaporeProxy
        case "TR":
            return .turkeyProxy
        case "TW":
            return .taiwanProxy
        case "GB":
            return .ukProxy
        case "KR":
            return .koreaProxy
        case "DE":
            return .germanyProxy
        case "FR":
            return .franceProxy
        default:
            return nil
        }
    }
}

public struct LocalMockProxyMetrics: Sendable, Codable, Equatable {
    public let boundPort: UInt16
    public let isRunning: Bool
    public let acceptedConnections: Int
    public let httpIdentityResponses: Int
    public let preflightJsonRequests: Int
    public let targetPageRequests: Int
    public let tcpDnsQueries: Int
    public let rejectedNonTcpCommands: Int
    public let oauthAuthorizeRedirects: Int
    public let oauthRejectedRequests: Int
    public let connectAtypIPv4Count: Int
    public let connectAtypDomainCount: Int
    public let lastConnectAtyp: Int
    public let lastConnectHost: String
}

public enum LocalMockSocksError: Error, LocalizedError {
    case socketCreationFailed(Int32)
    case bindFailed(Int32)
    case listenFailed(Int32)
    case socknameFailed(Int32)

    public var errorDescription: String? {
        switch self {
        case .socketCreationFailed(let code):
            return "LocalMockSocksServer socket() failed errno=\(code)"
        case .bindFailed(let code):
            return "LocalMockSocksServer bind(127.0.0.1) failed errno=\(code)"
        case .listenFailed(let code):
            return "LocalMockSocksServer listen() failed errno=\(code)"
        case .socknameFailed(let code):
            return "LocalMockSocksServer getsockname() failed errno=\(code)"
        }
    }
}

/// Pure-loopback (`127.0.0.1`) offline SOCKS5 server with an embedded HTTP identity responder
/// and RFC 1035 TCP-DNS responder. Never makes outbound network connections, and deliberately
/// rejects SOCKS5 `UDP ASSOCIATE` so automated self-tests prove TCP-only DNS tunneling works.
public final class LocalMockSocksServer: @unchecked Sendable {
    public let identity: MockProxyIdentity

    private let lock = NSLock()
    private var listenFD: Int32 = -1
    private var boundPortValue: UInt16 = 0
    private var running: Bool = false
    private var activeClientFDs: Set<Int32> = []

    private var acceptedConnections: Int = 0
    private var httpIdentityResponses: Int = 0
    private var preflightJsonRequests: Int = 0
    private var targetPageRequests: Int = 0
    private var tcpDnsQueries: Int = 0
    private var rejectedNonTcpCommands: Int = 0
    private var oauthAuthorizeRedirects: Int = 0
    private var oauthRejectedRequests: Int = 0
    private var connectAtypIPv4Count: Int = 0
    private var connectAtypDomainCount: Int = 0
    private var lastConnectAtyp: Int = 0
    private var lastConnectHost: String = ""

    private struct HTTPIdentityPayload: Codable {
        let cage_route: String
        let country: String
        let ip: String
        let dns_pop: String
        let city: String
        let timezone: String
        let asn: String
        let org: String
        let socks_atyp: String
        let socks_target_host: String
    }

    public init(identity: MockProxyIdentity) {
        self.identity = identity
    }

    deinit {
        stop()
    }

    public var boundPort: UInt16 {
        lock.lock()
        defer { lock.unlock() }
        return boundPortValue
    }

    public var socks5URLString: String {
        "socks5://127.0.0.1:\(boundPort)"
    }

    public func metrics() -> LocalMockProxyMetrics {
        lock.lock()
        defer { lock.unlock() }
        return LocalMockProxyMetrics(
            boundPort: boundPortValue,
            isRunning: running,
            acceptedConnections: acceptedConnections,
            httpIdentityResponses: httpIdentityResponses,
            preflightJsonRequests: preflightJsonRequests,
            targetPageRequests: targetPageRequests,
            tcpDnsQueries: tcpDnsQueries,
            rejectedNonTcpCommands: rejectedNonTcpCommands,
            oauthAuthorizeRedirects: oauthAuthorizeRedirects,
            oauthRejectedRequests: oauthRejectedRequests,
            connectAtypIPv4Count: connectAtypIPv4Count,
            connectAtypDomainCount: connectAtypDomainCount,
            lastConnectAtyp: lastConnectAtyp,
            lastConnectHost: lastConnectHost
        )
    }

    @discardableResult
    public func start(port: UInt16 = 0) throws -> UInt16 {
        stop()

        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw LocalMockSocksError.socketCreationFailed(errno)
        }

        var yes: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)

        let bindRC = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindRC == 0 else {
            let err = errno
            Darwin.close(fd)
            throw LocalMockSocksError.bindFailed(err)
        }

        guard Darwin.listen(fd, 1024) == 0 else {
            let err = errno
            Darwin.close(fd)
            throw LocalMockSocksError.listenFailed(err)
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
            throw LocalMockSocksError.socknameFailed(err)
        }

        let actualPort = UInt16(bigEndian: boundAddr.sin_port)

        lock.lock()
        self.listenFD = fd
        self.boundPortValue = actualPort
        self.running = true
        lock.unlock()

        spawnDedicatedPosixThread(
            name: "gulugulu.mock-accept.\(identity.country)",
            stackSize: 256 * 1024
        ) { [weak self] in
            self?.acceptLoop(serverFD: fd)
        }

        return actualPort
    }

    public func stop() {
        lock.lock()
        let serverFD = listenFD
        listenFD = -1
        running = false
        let clients = Array(activeClientFDs)
        activeClientFDs.removeAll()
        lock.unlock()

        if serverFD >= 0 {
            _ = Darwin.shutdown(serverFD, SHUT_RDWR)
            Darwin.close(serverFD)
        }
        for cfd in clients {
            _ = Darwin.shutdown(cfd, SHUT_RDWR)
        }
    }

    private func acceptLoop(serverFD: Int32) {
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

            lock.lock()
            let stillRunning = running
            if stillRunning {
                acceptedConnections += 1
                activeClientFDs.insert(clientFD)
            }
            lock.unlock()

            guard stillRunning else {
                Darwin.close(clientFD)
                break
            }

            spawnDedicatedPosixThread(
                name: "gulugulu.mock-client",
                stackSize: 256 * 1024
            ) { [weak self] in
                self?.handleClient(fd: clientFD)
            }
        }
    }

    private func handleClient(fd: Int32) {
        defer {
            lock.lock()
            activeClientFDs.remove(fd)
            lock.unlock()
            Darwin.close(fd)
        }

        // 1. SOCKS5 method negotiation
        guard let hdr = Self.readExact(fd: fd, count: 2), hdr[0] == 0x05 else {
            return
        }
        let nMethods = Int(hdr[1])
        guard nMethods > 0, let methods = Self.readExact(fd: fd, count: nMethods) else {
            return
        }
        guard methods.contains(0x00) else {
            _ = Self.writeAll(fd: fd, bytes: [0x05, 0xFF])
            return
        }
        guard Self.writeAll(fd: fd, bytes: [0x05, 0x00]) else {
            return
        }

        // 2. SOCKS5 request header: VER CMD RSV ATYP ...
        guard let reqHead = Self.readExact(fd: fd, count: 4), reqHead[0] == 0x05 else {
            return
        }
        let cmd = reqHead[1]
        let atyp = reqHead[3]

        guard let (targetHost, targetPort) = Self.readTargetAddressAndPort(fd: fd, atyp: atyp) else {
            return
        }

        // Deliberately reject non-CONNECT commands (e.g. UDP ASSOCIATE 0x03)
        guard cmd == 0x01 else {
            lock.lock()
            rejectedNonTcpCommands += 1
            lock.unlock()
            _ = Self.writeAll(fd: fd, bytes: [0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            return
        }

        if targetPort != 53 {
            lock.lock()
            if atyp == 0x01 {
                connectAtypIPv4Count += 1
            } else if atyp == 0x03 {
                connectAtypDomainCount += 1
            }
            lastConnectAtyp = Int(atyp)
            lastConnectHost = targetHost
            lock.unlock()
        }

        // SOCKS5 CONNECT succeeded (purely served in-process; zero external sockets opened)
        let reply: [UInt8] = [
            0x05, 0x00, 0x00, 0x01,
            127, 0, 0, 1,
            UInt8((targetPort >> 8) & 0xFF),
            UInt8(targetPort & 0xFF)
        ]
        guard Self.writeAll(fd: fd, bytes: reply) else {
            return
        }

        if targetPort == 53 {
            serveTCPDNS(fd: fd)
        } else {
            serveHTTPIdentity(fd: fd, socksAtyp: atyp, socksTargetHost: targetHost)
        }
    }

    private func serveTCPDNS(fd: Int32) {
        while true {
            guard let lenBytes = Self.readExact(fd: fd, count: 2) else {
                return
            }
            let msgLen = (Int(lenBytes[0]) << 8) | Int(lenBytes[1])
            guard msgLen >= 12, msgLen <= 4096,
                  let query = Self.readExact(fd: fd, count: msgLen)
            else {
                return
            }

            lock.lock()
            tcpDnsQueries += 1
            lock.unlock()

            let response = buildDNSResponse(for: query)
            var framed = [UInt8]()
            framed.reserveCapacity(2 + response.count)
            framed.append(UInt8((response.count >> 8) & 0xFF))
            framed.append(UInt8(response.count & 0xFF))
            framed.append(contentsOf: response)
            if !Self.writeAll(fd: fd, bytes: framed) {
                return
            }
        }
    }

    private func buildDNSResponse(for query: [UInt8]) -> [UInt8] {
        let txid0 = query[0]
        let txid1 = query[1]
        let qdCount = (Int(query[4]) << 8) | Int(query[5])

        guard qdCount >= 1,
              let questionEnd = Self.parseQuestionEnd(in: query, offset: 12),
              questionEnd <= query.count,
              questionEnd >= 16
        else {
            // FormErr
            return [txid0, txid1, 0x81, 0x81, 0, 0, 0, 0, 0, 0, 0, 0]
        }

        let qtype = (UInt16(query[questionEnd - 4]) << 8) | UInt16(query[questionEnd - 3])
        let questionSlice = Array(query[12..<questionEnd])

        var answerBytes: [UInt8] = []
        var anCount: UInt16 = 0

        if qtype == 1 {
            // A record -> identity.resolvedTargetIPv4
            let octets = identity.resolvedTargetIPv4
                .split(separator: ".")
                .compactMap { UInt8($0) }
            if octets.count == 4 {
                anCount = 1
                answerBytes.append(contentsOf: [
                    0xC0, 0x0C,             // Name pointer to offset 12
                    0x00, 0x01,             // TYPE A
                    0x00, 0x01,             // CLASS IN
                    0x00, 0x00, 0x00, 0x3C, // TTL 60s
                    0x00, 0x04              // RDLENGTH 4
                ])
                answerBytes.append(contentsOf: octets)
            }
        } else if qtype == 16 {
            // TXT record -> verifiable remote DNS POP attribution
            let txt = "cage_route=\(identity.cage_route);country=\(identity.country);ip=\(identity.ip);dns_pop=\(identity.dns_pop);dns_transport=tcp"
            let txtUTF8 = Array(txt.utf8.prefix(250))
            let rdLen = UInt16(1 + txtUTF8.count)
            anCount = 1
            answerBytes.append(contentsOf: [
                0xC0, 0x0C,
                0x00, 0x10,             // TYPE TXT
                0x00, 0x01,             // CLASS IN
                0x00, 0x00, 0x00, 0x3C, // TTL 60s
                UInt8((rdLen >> 8) & 0xFF),
                UInt8(rdLen & 0xFF),
                UInt8(txtUTF8.count)
            ])
            answerBytes.append(contentsOf: txtUTF8)
        }
        // For AAAA (28) or other record types, return NOERROR with ANCOUNT=0 (clean IPv4-only NODATA).

        var resp: [UInt8] = [
            txid0, txid1,
            0x81, 0x80, // QR=1, RD=1, RA=1, RCODE=0 (NOERROR)
            0x00, 0x01, // QDCOUNT=1
            UInt8((anCount >> 8) & 0xFF),
            UInt8(anCount & 0xFF),
            0x00, 0x00, // NSCOUNT=0
            0x00, 0x00  // ARCOUNT=0
        ]
        resp.append(contentsOf: questionSlice)
        resp.append(contentsOf: answerBytes)
        return resp
    }

    private func serveHTTPIdentity(fd: Int32, socksAtyp: UInt8, socksTargetHost: String) {
        while true {
            // Read until "\r\n\r\n" (or up to 8 KB)
            var reqBuf = [UInt8]()
            var byte: UInt8 = 0
            while reqBuf.count < 8192 {
                let n = Darwin.read(fd, &byte, 1)
                if n < 0 {
                    if errno == EINTR { continue }
                    return
                }
                if n == 0 {
                    return
                }
                // Offline mock proxy serves plaintext HTTP & TCP-DNS only; close immediately on TLS ClientHello (0x16)
                // so CLI background HTTPS probes (e.g. `agy` telemetry/update check) fail fast without hanging sockets.
                if reqBuf.isEmpty && byte == 0x16 {
                    return
                }
                reqBuf.append(byte)
                let c = reqBuf.count
                if c >= 4,
                   reqBuf[c - 4] == 0x0D,
                   reqBuf[c - 3] == 0x0A,
                   reqBuf[c - 2] == 0x0D,
                   reqBuf[c - 1] == 0x0A {
                    break
                }
            }
            guard !reqBuf.isEmpty else { return }

            let rawReq = String(bytes: reqBuf, encoding: .isoLatin1) ?? ""
            let lowerReq = rawReq.lowercased()
            let wantsKeepAlive = lowerReq.contains("connection: keep-alive")
            let connHeader = wantsKeepAlive ? "keep-alive" : "close"
            let firstLine = rawReq.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
            let reqParts = firstLine.split(separator: " ")
            let method = reqParts.first.map { $0.uppercased() } ?? "GET"
            let rawPath = reqParts.count >= 2 ? String(reqParts[1]) : "/json"
            let fullTargetURLString = rawPath.lowercased().hasPrefix("http://")
                ? rawPath
                : "http://whoami.cage.test\(rawPath.hasPrefix("/") ? "" : "/")\(rawPath)"
            let parsedTargetComps = URLComponents(string: fullTargetURLString)
            let rawCleanPath = rawPath.split(separator: "?", maxSplits: 1).first.map(String.init) ?? rawPath
            let cleanPath = parsedTargetComps?.path.isEmpty == false ? parsedTargetComps!.path : rawCleanPath

            if cleanPath == "/favicon.ico" {
                let header =
                    "HTTP/1.1 204 No Content\r\n" +
                    "Cache-Control: no-store\r\n" +
                    "Connection: \(connHeader)\r\n\r\n"
                if !Self.writeAll(fd: fd, bytes: Array(header.utf8)) || !wantsKeepAlive {
                    return
                }
                continue
            }

            lock.lock()
            httpIdentityResponses += 1
            if cleanPath == "/json" {
                preflightJsonRequests += 1
            } else {
                targetPageRequests += 1
            }
            lock.unlock()

            if cleanPath == "/mock-login" {
                let rawAccount = parsedTargetComps?.queryItems?.first(where: { $0.name == "account" })?.value ?? "user"
                let safeAccount = rawAccount.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" || $0 == "@" || $0 == "." }
                let accountVal = safeAccount.isEmpty ? "user" : safeAccount
                let cookieToken = "\(identity.country):\(accountVal)"
                let bodyObj: [String: Any] = [
                    "ok": true,
                    "logged_in_country": identity.country,
                    "ip": identity.ip,
                    "account": accountVal,
                    "session_cookie": cookieToken
                ]
                let bodyData = (try? JSONSerialization.data(withJSONObject: bodyObj, options: [.sortedKeys])) ?? Data("{}".utf8)
                let header =
                    "HTTP/1.1 200 OK\r\n" +
                    "Content-Type: application/json; charset=utf-8\r\n" +
                    "Set-Cookie: gulu_oauth_session=\(cookieToken); Path=/; SameSite=Lax\r\n" +
                    "Cache-Control: no-store\r\n" +
                    "Connection: \(connHeader)\r\n" +
                    "Content-Length: \(bodyData.count)\r\n\r\n"
                var out = Array(header.utf8)
                if method != "HEAD" {
                    out.append(contentsOf: bodyData)
                }
                if !Self.writeAll(fd: fd, bytes: out) || !wantsKeepAlive {
                    return
                }
                continue
            }

            if cleanPath == "/mock-oauth" {
                let cookies = Self.extractRequestCookies(from: rawReq)
                let rawSessionCookie = cookies["gulu_oauth_session"] ?? ""
                let cookieParts = rawSessionCookie.split(separator: ":", maxSplits: 1).map(String.init)
                let cookieCountry = cookieParts.first?.uppercased() ?? ""
                let cookieAccount = cookieParts.count >= 2 ? cookieParts[1] : ""

                guard !cookieCountry.isEmpty, cookieCountry == identity.country.uppercased() else {
                    lock.lock()
                    oauthRejectedRequests += 1
                    lock.unlock()
                    let errBodyObj: [String: Any] = [
                        "ok": false,
                        "error": "missing_or_mismatched_oauth_cookie",
                        "proxy_country": identity.country,
                        "proxy_ip": identity.ip,
                        "observed_cookie": rawSessionCookie
                    ]
                    let errData = (try? JSONSerialization.data(withJSONObject: errBodyObj, options: [.sortedKeys])) ?? Data("{}".utf8)
                    let header =
                        "HTTP/1.1 401 Unauthorized\r\n" +
                        "Content-Type: application/json; charset=utf-8\r\n" +
                        "Cache-Control: no-store\r\n" +
                        "Connection: close\r\n" +
                        "Content-Length: \(errData.count)\r\n\r\n"
                    var out = Array(header.utf8)
                    if method != "HEAD" {
                        out.append(contentsOf: errData)
                    }
                    _ = Self.writeAll(fd: fd, bytes: out)
                    return
                }

                let qItems = parsedTargetComps?.queryItems ?? []
                let rawRedirectURI = qItems.first(where: { $0.name == "redirect_uri" })?.value ?? ""
                let stateVal = qItems.first(where: { $0.name == "state" })?.value

                guard var redirectComps = URLComponents(string: rawRedirectURI),
                      redirectComps.scheme?.lowercased() == "http",
                      let rHost = redirectComps.host?.lowercased(),
                      (rHost == "127.0.0.1" || rHost == "localhost" || rHost == "::1"),
                      let rPort = redirectComps.port,
                      (1024...65535).contains(rPort)
                else {
                    lock.lock()
                    oauthRejectedRequests += 1
                    lock.unlock()
                    let errData = Data("{\"ok\":false,\"error\":\"invalid_loopback_redirect_uri\"}".utf8)
                    let header =
                        "HTTP/1.1 400 Bad Request\r\n" +
                        "Content-Type: application/json; charset=utf-8\r\n" +
                        "Cache-Control: no-store\r\n" +
                        "Connection: close\r\n" +
                        "Content-Length: \(errData.count)\r\n\r\n"
                    var out = Array(header.utf8)
                    out.append(contentsOf: errData)
                    _ = Self.writeAll(fd: fd, bytes: out)
                    return
                }

                var cbItems = redirectComps.queryItems ?? []
                if let stateVal, !cbItems.contains(where: { $0.name == "state" }) {
                    cbItems.append(URLQueryItem(name: "state", value: stateVal))
                }
                cbItems.append(URLQueryItem(name: "code", value: "mock_oauth_code_\(identity.country)"))
                cbItems.append(URLQueryItem(name: "auth_country", value: identity.country))
                cbItems.append(URLQueryItem(name: "auth_ip", value: identity.ip))
                if !cookieAccount.isEmpty {
                    cbItems.append(URLQueryItem(name: "auth_account", value: cookieAccount))
                }
                redirectComps.queryItems = cbItems

                guard let finalLocation = redirectComps.url?.absoluteString else {
                    return
                }

                lock.lock()
                oauthAuthorizeRedirects += 1
                lock.unlock()

                let header =
                    "HTTP/1.1 302 Found\r\n" +
                    "Location: \(finalLocation)\r\n" +
                    "Cache-Control: no-store\r\n" +
                    "Connection: close\r\n" +
                    "Content-Length: 0\r\n\r\n"
                _ = Self.writeAll(fd: fd, bytes: Array(header.utf8))
                return
            }

            if cleanPath == "/stream" {
                let header =
                    "HTTP/1.1 200 OK\r\n" +
                    "Content-Type: application/x-ndjson\r\n" +
                    "Cache-Control: no-store\r\n" +
                    "Connection: keep-alive\r\n\r\n"
                guard Self.writeAll(fd: fd, bytes: Array(header.utf8)) else {
                    return
                }
                for seq in 0..<300 {
                    let chunk = "{\"seq\":\(seq),\"status\":\"streaming\",\"cage_route\":\"\(identity.cage_route)\",\"country\":\"\(identity.country)\",\"ip\":\"\(identity.ip)\",\"dns_pop\":\"\(identity.dns_pop)\"}\n"
                    if !Self.writeAll(fd: fd, bytes: Array(chunk.utf8)) {
                        return
                    }
                    usleep(100_000) // 100ms heartbeat up to 30s until client or Kill Switch closes stream
                }
                return
            }

            if cleanPath == "/" || cleanPath == "/inspect" || cleanPath == "/index.html" {
                let htmlData = Data(buildSelfTestHTML().utf8)
                let header =
                    "HTTP/1.1 200 OK\r\n" +
                    "Content-Type: text/html; charset=utf-8\r\n" +
                    "Cache-Control: no-store\r\n" +
                    "Connection: \(connHeader)\r\n" +
                    "Content-Length: \(htmlData.count)\r\n\r\n"
                var out = Array(header.utf8)
                if method != "HEAD" {
                    out.append(contentsOf: htmlData)
                }
                if !Self.writeAll(fd: fd, bytes: out) || !wantsKeepAlive {
                    return
                }
                continue
            }

            let atypLabel: String = {
                switch socksAtyp {
                case 0x03: return "domain"
                case 0x01: return "ipv4"
                case 0x04: return "ipv6"
                default: return "unknown"
                }
            }()
            let payload = HTTPIdentityPayload(
                cage_route: identity.cage_route,
                country: identity.country,
                ip: identity.ip,
                dns_pop: identity.dns_pop,
                city: identity.city,
                timezone: identity.timezone,
                asn: identity.asn,
                org: identity.org,
                socks_atyp: atypLabel,
                socks_target_host: socksTargetHost
            )
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            let bodyData = (try? encoder.encode(payload)) ?? Data("{}".utf8)
            let header =
                "HTTP/1.1 200 OK\r\n" +
                "Content-Type: application/json\r\n" +
                "Access-Control-Allow-Origin: *\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: \(connHeader)\r\n" +
                "Content-Length: \(bodyData.count)\r\n\r\n"

            var out = Array(header.utf8)
            if method != "HEAD" {
                out.append(contentsOf: bodyData)
            }
            if !Self.writeAll(fd: fd, bytes: out) || !wantsKeepAlive {
                return
            }
        }
    }

    private func buildSelfTestHTML() -> String {
        let meta: (flag: String, accent: String, title: String) = {
            switch identity.country {
            case "IN":
                return ("🇮🇳", "#f59e0b", "India Locked Environment · 孟买锁区笼")
            case "US":
                return ("🇺🇸", "#3b82f6", "United States Locked Environment · 美西锁区笼")
            case "JP":
                return ("🇯🇵", "#ec4899", "Japan Locked Environment · 东京锁区笼")
            case "SG":
                return ("🇸🇬", "#10b981", "Singapore Locked Environment · 新加坡锁区笼")
            case "TR":
                return ("🇹🇷", "#ef4444", "Turkey Locked Environment · 伊斯坦布尔锁区笼")
            case "TW":
                return ("🇹🇼", "#06b6d4", "Taiwan Locked Environment · 台北锁区笼")
            case "GB":
                return ("🇬🇧", "#6366f1", "United Kingdom Locked Environment · 伦敦锁区笼")
            case "KR":
                return ("🇰🇷", "#8b5cf6", "South Korea Locked Environment · 首尔锁区笼")
            case "DE":
                return ("🇩🇪", "#eab308", "Germany Locked Environment · 法兰克福锁区笼")
            default:
                return ("🌐", "#3b82f6", "\(identity.country) Locked Environment")
            }
        }()
        let flag = meta.flag
        let accent = meta.accent
        let regionTitle = meta.title

        return """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>\(flag) Gulugulu Cage Self-Test (\(identity.country))</title>
          <style>
            :root { color-scheme: dark; }
            * { box-sizing: border-box; }
            body {
              margin: 0;
              padding: 24px 28px 64px;
              font-family: -apple-system, BlinkMacSystemFont, "Liberation Sans", "Noto Sans CJK SC", sans-serif;
              background: #0d1117;
              color: #e6edf3;
              line-height: 1.5;
            }
            .banner {
              display: flex;
              align-items: center;
              justify-content: space-between;
              padding: 18px 22px;
              border-radius: 14px;
              background: linear-gradient(135deg, rgba(255,255,255,0.06), rgba(255,255,255,0.02));
              border: 1px solid \(accent);
              margin-bottom: 20px;
            }
            .banner h1 { margin: 0; font-size: 21px; font-weight: 700; }
            .subtitle { color: #8b949e; font-size: 13px; margin-top: 4px; }
            .pill {
              padding: 6px 14px;
              border-radius: 999px;
              font-weight: 700;
              font-size: 13px;
              background: rgba(46, 160, 67, 0.2);
              color: #3fb950;
              border: 1px solid rgba(63, 185, 80, 0.45);
            }
            .grid {
              display: grid;
              grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
              gap: 14px;
            }
            .card {
              padding: 16px 18px;
              border-radius: 12px;
              background: #161b22;
              border: 1px solid #30363d;
            }
            .label { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #8b949e; }
            .val {
              margin-top: 6px;
              font-family: ui-monospace, "Liberation Mono", monospace;
              font-size: 15px;
              font-weight: 600;
              color: #f0f6fc;
              word-break: break-all;
            }
            .ok { color: #3fb950; }
            pre {
              margin-top: 18px;
              padding: 14px 16px;
              border-radius: 10px;
              background: #010409;
              border: 1px solid #30363d;
              font-size: 12.5px;
              overflow-x: auto;
            }
          </style>
        </head>
        <body>
          <div class="banner">
            <div>
              <h1>\(flag) \(regionTitle)</h1>
              <div class="subtitle">高清 Retina 与中文字体渲染自检 · 五重 Linux Namespace + Wayland wp-security-context-v1 硬隔离</div>
            </div>
            <div class="pill" id="overall-badge">LOCKED · \(identity.country)</div>
          </div>

          <div class="grid">
            <div class="card">
              <div class="label">Proxy Exit IP &amp; Country</div>
              <div class="val ok" id="val-ip">\(identity.ip) (\(identity.country) · \(identity.cage_route))</div>
            </div>
            <div class="card">
              <div class="label">Remote TCP-DNS POP</div>
              <div class="val ok" id="val-dns">\(identity.dns_pop) (UDP:53 → TCP:53)</div>
            </div>
            <div class="card">
              <div class="label">JS Intl TimeZone (/etc/localtime)</div>
              <div class="val" id="val-tz">detecting...</div>
            </div>
            <div class="card">
              <div class="label">navigator.language / languages</div>
              <div class="val" id="val-lang">detecting...</div>
            </div>
            <div class="card">
              <div class="label">HTML5 Geolocation Policy</div>
              <div class="val" id="val-geo">checking...</div>
            </div>
            <div class="card">
              <div class="label">WebRTC Non-Proxied UDP Policy</div>
              <div class="val" id="val-webrtc">checking...</div>
            </div>
          </div>

          <pre id="probe-json">Running in-browser isolation self-test...</pre>

          <script>
            (async () => {
              const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
              const localClock = new Date().toString();
              const lang = navigator.language;
              const langs = Array.from(navigator.languages || []);

              document.getElementById("val-tz").textContent = tz + " (" + localClock.split(" GMT")[0] + ")";
              document.getElementById("val-lang").textContent = lang + " [" + langs.join(", ") + "]";

              let geoPerm = "unknown";
              try {
                const p = await navigator.permissions.query({ name: "geolocation" });
                geoPerm = p.state;
              } catch (e) {
                geoPerm = "error";
              }
              const geoCode = await new Promise((resolve) => {
                if (!navigator.geolocation) return resolve(-1);
                const t = setTimeout(() => resolve(3), 1200);
                navigator.geolocation.getCurrentPosition(
                  () => { clearTimeout(t); resolve(0); },
                  (err) => { clearTimeout(t); resolve(err.code); },
                  { timeout: 1000, maximumAge: 0 }
                );
              });
              const geoEl = document.getElementById("val-geo");
              geoEl.textContent = (geoPerm === "denied" || geoCode === 1)
                ? "DENIED (perm=" + geoPerm + ", code=" + geoCode + ")"
                : "UNEXPECTED (perm=" + geoPerm + ", code=" + geoCode + ")";
              if (geoPerm === "denied") geoEl.classList.add("ok");

              const candidates = await new Promise((resolve) => {
                const list = [];
                const ipv4Re = /\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b/;
                try {
                  const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:8.8.8.8:3478" }] });
                  pc.createDataChannel("check");
                  const finish = () => { try { pc.close(); } catch (_) {} resolve(list); };
                  const t = setTimeout(finish, 700);
                  pc.onicecandidate = (ev) => {
                    if (ev.candidate && ev.candidate.candidate) {
                      const c = ev.candidate.candidate;
                      const parts = c.trim().split(/\\s+/);
                      const addr = parts.length > 4 ? parts[4] : "";
                      const isMdns = addr.endsWith(".local") && !ipv4Re.test(addr) && !addr.includes(":");
                      if (!isMdns) list.push(c);
                    } else if (!ev.candidate) { clearTimeout(t); finish(); }
                  };
                  pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => { clearTimeout(t); finish(); });
                } catch (e) {
                  resolve([]);
                }
              });
              const rtcEl = document.getElementById("val-webrtc");
              rtcEl.textContent = candidates.length === 0
                ? "LOCKED (0 leaked IP / STUN candidates · disable_non_proxied_udp)"
                : "LEAKED: " + candidates.join(" | ");
              if (candidates.length === 0) rtcEl.classList.add("ok");

              let whoami = {
                cage_route: "\(identity.cage_route)",
                country: "\(identity.country)",
                ip: "\(identity.ip)",
                dns_pop: "\(identity.dns_pop)"
              };
              try {
                const r = await fetch("/json", { cache: "no-store" });
                whoami = await r.json();
              } catch (_) {}

              const report = {
                cage_route: whoami.cage_route,
                country: whoami.country,
                ip: whoami.ip,
                dns_pop: whoami.dns_pop,
                timezone: tz,
                language: lang,
                languages: langs,
                geolocation_permission: geoPerm,
                geolocation_error_code: geoCode,
                webrtc_candidates: candidates,
                device_pixel_ratio: window.devicePixelRatio
              };
              window.__GULUGULU_PROBE__ = report;
              document.getElementById("probe-json").textContent = JSON.stringify(report, null, 2);
            })();
          </script>
        </body>
        </html>
        """
    }

    private static func extractRequestCookies(from rawRequest: String) -> [String: String] {
        var out: [String: String] = [:]
        for line in rawRequest.components(separatedBy: "\r\n") {
            guard line.lowercased().hasPrefix("cookie:") else { continue }
            let rawValue = String(line.dropFirst(7)).trimmingCharacters(in: .whitespaces)
            for pair in rawValue.split(separator: ";") {
                let trimmed = pair.trimmingCharacters(in: .whitespaces)
                let kv = trimmed.split(separator: "=", maxSplits: 1)
                if kv.count == 2 {
                    out[String(kv[0]).trimmingCharacters(in: .whitespaces)] =
                        String(kv[1]).trimmingCharacters(in: .whitespaces)
                }
            }
        }
        return out
    }

    private static func parseQuestionEnd(in packet: [UInt8], offset: Int) -> Int? {
        var idx = offset
        while idx < packet.count {
            let len = Int(packet[idx])
            if len == 0 {
                idx += 1
                break
            }
            if (len & 0xC0) == 0xC0 {
                idx += 2
                break
            }
            idx += 1 + len
        }
        guard idx + 4 <= packet.count else { return nil }
        return idx + 4 // QTYPE (2) + QCLASS (2)
    }

    private static func readTargetAddressAndPort(fd: Int32, atyp: UInt8) -> (String, UInt16)? {
        let hostString: String
        switch atyp {
        case 0x01: // IPv4
            guard let ip4 = readExact(fd: fd, count: 4) else { return nil }
            hostString = "\(ip4[0]).\(ip4[1]).\(ip4[2]).\(ip4[3])"
        case 0x04: // IPv6
            guard let ip6 = readExact(fd: fd, count: 16) else { return nil }
            var strBuf = [UInt8](repeating: 0, count: Int(INET6_ADDRSTRLEN))
            let parsed = ip6.withUnsafeBytes { rawPtr -> String? in
                let cPtr = strBuf.withUnsafeMutableBytes { $0.baseAddress!.assumingMemoryBound(to: CChar.self) }
                guard inet_ntop(AF_INET6, rawPtr.baseAddress, cPtr, socklen_t(INET6_ADDRSTRLEN)) != nil else {
                    return nil
                }
                let nulIdx = strBuf.firstIndex(of: 0) ?? strBuf.count
                return String(decoding: strBuf[..<nulIdx], as: UTF8.self)
            }
            guard let parsed else { return nil }
            hostString = parsed
        case 0x03: // Domain
            guard let lenByte = readExact(fd: fd, count: 1) else { return nil }
            let dLen = Int(lenByte[0])
            guard let nameBytes = readExact(fd: fd, count: dLen),
                  let decoded = String(bytes: nameBytes, encoding: .utf8)
            else {
                return nil
            }
            hostString = decoded
        default:
            return nil
        }
        guard let portBytes = readExact(fd: fd, count: 2) else {
            return nil
        }
        let port = (UInt16(portBytes[0]) << 8) | UInt16(portBytes[1])
        return (hostString, port)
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
