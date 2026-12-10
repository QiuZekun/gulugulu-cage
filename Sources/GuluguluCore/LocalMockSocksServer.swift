import Darwin
import Foundation

/// Mock identity returned by an embedded offline self-test SOCKS5 + HTTP/TCP-DNS target.
public struct MockProxyIdentity: Sendable, Codable, Equatable {
    public let cage_route: String
    public let country: String
    public let ip: String
    public let dns_pop: String
    public let resolvedTargetIPv4: String

    public init(
        cageRoute: String,
        country: String,
        ip: String,
        dnsPop: String,
        resolvedTargetIPv4: String
    ) {
        self.cage_route = cageRoute
        self.country = country
        self.ip = ip
        self.dns_pop = dnsPop
        self.resolvedTargetIPv4 = resolvedTargetIPv4
    }

    public static let indiaProxyA = MockProxyIdentity(
        cageRoute: "proxy-a",
        country: "IN",
        ip: "103.21.244.10",
        dnsPop: "BOM-India",
        resolvedTargetIPv4: "198.18.100.10"
    )

    public static let usProxyB = MockProxyIdentity(
        cageRoute: "proxy-b",
        country: "US",
        ip: "104.28.14.20",
        dnsPop: "LAX-UnitedStates",
        resolvedTargetIPv4: "198.18.100.20"
    )
}

public struct LocalMockProxyMetrics: Sendable, Codable, Equatable {
    public let boundPort: UInt16
    public let isRunning: Bool
    public let acceptedConnections: Int
    public let httpIdentityResponses: Int
    public let tcpDnsQueries: Int
    public let rejectedNonTcpCommands: Int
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
    private var tcpDnsQueries: Int = 0
    private var rejectedNonTcpCommands: Int = 0

    private struct HTTPIdentityPayload: Codable {
        let cage_route: String
        let country: String
        let ip: String
        let dns_pop: String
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
            tcpDnsQueries: tcpDnsQueries,
            rejectedNonTcpCommands: rejectedNonTcpCommands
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

        guard Darwin.listen(fd, 128) == 0 else {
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

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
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

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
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

        guard let targetPort = Self.skipAddressAndReadPort(fd: fd, atyp: atyp) else {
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
            serveHTTPIdentity(fd: fd)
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

    private func serveHTTPIdentity(fd: Int32) {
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
                break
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

        lock.lock()
        httpIdentityResponses += 1
        lock.unlock()

        let payload = HTTPIdentityPayload(
            cage_route: identity.cage_route,
            country: identity.country,
            ip: identity.ip,
            dns_pop: identity.dns_pop
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let bodyData = (try? encoder.encode(payload)) ?? Data("{}".utf8)
        let header =
            "HTTP/1.1 200 OK\r\n" +
            "Content-Type: application/json\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n" +
            "Content-Length: \(bodyData.count)\r\n\r\n"

        var out = Array(header.utf8)
        out.append(contentsOf: bodyData)
        _ = Self.writeAll(fd: fd, bytes: out)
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

    private static func skipAddressAndReadPort(fd: Int32, atyp: UInt8) -> UInt16? {
        let addrBytesCount: Int
        switch atyp {
        case 0x01: // IPv4
            addrBytesCount = 4
        case 0x04: // IPv6
            addrBytesCount = 16
        case 0x03: // Domain
            guard let lenByte = readExact(fd: fd, count: 1) else { return nil }
            addrBytesCount = Int(lenByte[0])
        default:
            return nil
        }
        guard readExact(fd: fd, count: addrBytesCount) != nil,
              let portBytes = readExact(fd: fd, count: 2)
        else {
            return nil
        }
        return (UInt16(portBytes[0]) << 8) | UInt16(portBytes[1])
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
