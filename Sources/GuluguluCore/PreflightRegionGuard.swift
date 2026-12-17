import Darwin
import Foundation

public enum PreflightResultCode: String, Sendable, Codable, Equatable {
    case ok = "OK"
    case countryMismatch = "COUNTRY_MISMATCH"
    case proxyUnreachable = "PROXY_UNREACHABLE"
    case proxyAuthFailed = "PROXY_AUTH_FAILED"
    case invalidProxyConfig = "INVALID_PROXY_CONFIG"
    case probeFailed = "PROBE_FAILED"
}

public struct PreflightProbeResult: Sendable, Codable, Equatable {
    public let cageID: String
    public let ok: Bool
    public let blocked: Bool
    public let isMock: Bool
    public let code: PreflightResultCode
    public let expectedCountry: String
    public let actualCountry: String?
    public let exitIP: String?
    public let city: String?
    public let timezone: String?
    public let asn: String?
    public let org: String?
    public let dnsPop: String?
    public let latencyMs: Double?
    public let probeSource: String?
    public let redactedProxy: String
    public let reason: String
    public let checkedAt: String

    public init(
        cageID: String,
        ok: Bool,
        blocked: Bool,
        isMock: Bool = false,
        code: PreflightResultCode,
        expectedCountry: String,
        actualCountry: String?,
        exitIP: String?,
        city: String?,
        timezone: String? = nil,
        asn: String?,
        org: String?,
        dnsPop: String?,
        latencyMs: Double?,
        probeSource: String?,
        redactedProxy: String,
        reason: String,
        checkedAt: String
    ) {
        self.cageID = cageID
        self.ok = ok
        self.blocked = blocked
        self.isMock = isMock
        self.code = code
        self.expectedCountry = expectedCountry
        self.actualCountry = actualCountry
        self.exitIP = exitIP
        self.city = city
        self.timezone = timezone
        self.asn = asn
        self.org = org
        self.dnsPop = dnsPop
        self.latencyMs = latencyMs
        self.probeSource = probeSource
        self.redactedProxy = redactedProxy
        self.reason = reason
        self.checkedAt = checkedAt
    }

    enum CodingKeys: String, CodingKey {
        case cageID = "cage_id"
        case ok
        case blocked
        case isMock = "is_mock"
        case code
        case expectedCountry = "expected_country"
        case actualCountry = "actual_country"
        case exitIP = "exit_ip"
        case city
        case timezone
        case asn
        case org
        case dnsPop = "dns_pop"
        case latencyMs = "latency_ms"
        case probeSource = "probe_source"
        case redactedProxy = "redacted_proxy"
        case reason
        case checkedAt = "checked_at"
    }
}

/// Pre-flight Region Guard (Gate-before-Mount):
/// Verifies upstream proxy reachability, authentication, exit IP, country ISO-2 code, ASN/org,
/// and RTT latency strictly through the cage's configured upstream proxy with ZERO direct fallback.
public enum PreflightRegionGuard {
    public static let offlineMockProbeURL = "http://whoami.cage.test/json"

    public static let defaultLiveGeoIPURLs: [String] = [
        "https://ipinfo.io/json",
        "https://ipwho.is/",
        "https://ipapi.co/json/",
        "https://www.cloudflare.com/cdn-cgi/trace"
    ]

    private enum UpstreamDialFailure: Error {
        case unreachable(String)
        case authFailed(String)
        case invalidProbeResponse(String)
    }

    private struct ParsedGeoIdentity {
        let ip: String
        let country: String
        let city: String?
        let timezone: String?
        let asn: String?
        let org: String?
        let dnsPop: String?
    }

    private struct ParsedTargetURL {
        let rawURL: String
        let isHTTPS: Bool
        let host: String
        let port: UInt16
        let pathAndQuery: String
    }

    public static func formatRedactedChain(
        rawRelayURL: String?,
        rawExitURL: String
    ) -> String {
        let exitRedacted = redactRawURL(rawExitURL)
        if let rawRelay = rawRelayURL?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawRelay.isEmpty {
            return "\(redactRawURL(rawRelay)) -> \(exitRedacted)"
        }
        return exitRedacted
    }

    public static func formatRedactedChain(
        relay: UpstreamProxyEndpoint?,
        exit: UpstreamProxyEndpoint
    ) -> String {
        if let relay {
            return "\(relay.redactedDescription) -> \(exit.redactedDescription)"
        }
        return exit.redactedDescription
    }

    public static func probe(
        cageID: String,
        expectedCountry: String,
        rawProxyURL: String,
        rawRelayProxyURL: String? = nil,
        allowAutoDetect: Bool = false,
        mockMode: Bool,
        explicitProbeURL: String? = nil,
        timeoutMs: Int = 7000
    ) -> PreflightProbeResult {
        let nowISO = ISO8601DateFormatter().string(from: Date())
        let cleanExpected = expectedCountry.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let isAutoDetect = allowAutoDetect && (cleanExpected == "AUTO")
        let fallbackRedacted = Self.formatRedactedChain(
            rawRelayURL: rawRelayProxyURL,
            rawExitURL: rawProxyURL
        )

        let validExpectedCountry = isAutoDetect || (
            cleanExpected.count == 2 &&
            cleanExpected.unicodeScalars.allSatisfy({ $0.isASCII && ($0.value >= 65 && $0.value <= 90) })
        )
        guard validExpectedCountry else {
            return PreflightProbeResult(
                cageID: cageID,
                ok: false,
                blocked: true,
                isMock: mockMode,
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
                redactedProxy: fallbackRedacted,
                reason: "Invalid target ISO-2 country code '\(expectedCountry)'",
                checkedAt: nowISO
            )
        }

        let upstream: UpstreamProxyEndpoint
        let relay: UpstreamProxyEndpoint?
        do {
            upstream = try UpstreamProxyEndpoint.parse(rawProxyURL)
            if let rawRelay = rawRelayProxyURL?.trimmingCharacters(in: .whitespacesAndNewlines),
               !rawRelay.isEmpty {
                relay = try UpstreamProxyEndpoint.parse(rawRelay)
            } else {
                relay = nil
            }
        } catch {
            return PreflightProbeResult(
                cageID: cageID,
                ok: false,
                blocked: true,
                isMock: mockMode,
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
                redactedProxy: fallbackRedacted,
                reason: error.localizedDescription,
                checkedAt: nowISO
            )
        }

        let redactedChain = Self.formatRedactedChain(relay: relay, exit: upstream)

        let candidateURLs: [String]
        if let explicitProbeURL, !explicitProbeURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            candidateURLs = [explicitProbeURL.trimmingCharacters(in: .whitespacesAndNewlines)]
        } else if mockMode {
            candidateURLs = [offlineMockProbeURL]
        } else {
            candidateURLs = defaultLiveGeoIPURLs
        }

        let clampedTimeoutMs = max(800, min(timeoutMs, 20_000))
        let overallDeadline = ContinuousClock.now.advanced(by: .milliseconds(clampedTimeoutMs + 2500))
        let perSourceTimeoutMs = candidateURLs.count > 1
            ? max(1500, min(4000, clampedTimeoutMs / 2))
            : clampedTimeoutMs
        var lastProbeErrorDescription = "All GeoIP probe endpoints failed"

        for rawProbeURL in candidateURLs {
            if ContinuousClock.now >= overallDeadline {
                break
            }
            guard let target = parseTargetURL(rawProbeURL) else {
                lastProbeErrorDescription = "Malformed probe URL '\(rawProbeURL)'"
                continue
            }

            let t0 = ContinuousClock.now
            do {
                let bodyData: Data
                if target.isHTTPS {
                    bodyData = try fetchHTTPSViaProxyOnly(
                        target: target,
                        relay: relay,
                        upstream: upstream,
                        timeoutMs: perSourceTimeoutMs
                    )
                } else {
                    bodyData = try fetchHTTPViaProxyOnly(
                        target: target,
                        relay: relay,
                        upstream: upstream,
                        timeoutMs: perSourceTimeoutMs
                    )
                }

                let dur = t0.duration(to: ContinuousClock.now)
                let rttMs = Double(dur.components.seconds) * 1000.0
                    + Double(dur.components.attoseconds) / 1_000_000_000_000_000.0
                let roundedLatency = (rttMs * 100.0).rounded() / 100.0

                guard let geo = parseGeoIdentity(from: bodyData) else {
                    lastProbeErrorDescription = "Unparseable GeoIP response from \(target.host)"
                    continue
                }

                if !isAutoDetect && geo.country != cleanExpected {
                    return PreflightProbeResult(
                        cageID: cageID,
                        ok: false,
                        blocked: true,
                        isMock: mockMode,
                        code: .countryMismatch,
                        expectedCountry: cleanExpected,
                        actualCountry: geo.country,
                        exitIP: geo.ip,
                        city: geo.city,
                        timezone: geo.timezone,
                        asn: geo.asn,
                        org: geo.org,
                        dnsPop: geo.dnsPop,
                        latencyMs: roundedLatency,
                        probeSource: target.rawURL,
                        redactedProxy: redactedChain,
                        reason: "锁区国家不匹配：笼子要求目标国 [\(cleanExpected)]，但代理实测出口位于 [\(geo.country)]（IP: \(geo.ip)）",
                        checkedAt: ISO8601DateFormatter().string(from: Date())
                    )
                }

                let okReason: String
                if isAutoDetect {
                    let tzPart = geo.timezone.map { " · \($0)" } ?? ""
                    okReason = "节点自动探测通过（\(geo.country)\(tzPart) · \(geo.ip) · \(String(format: "%.1f", roundedLatency))ms）"
                } else {
                    okReason = "Pre-flight 锁区一致性校验通过（\(geo.country) · \(geo.ip) · \(String(format: "%.1f", roundedLatency))ms）"
                }

                return PreflightProbeResult(
                    cageID: cageID,
                    ok: true,
                    blocked: false,
                    isMock: mockMode,
                    code: .ok,
                    expectedCountry: cleanExpected,
                    actualCountry: geo.country,
                    exitIP: geo.ip,
                    city: geo.city,
                    timezone: geo.timezone,
                    asn: geo.asn,
                    org: geo.org,
                    dnsPop: geo.dnsPop,
                    latencyMs: roundedLatency,
                    probeSource: target.rawURL,
                    redactedProxy: redactedChain,
                    reason: okReason,
                    checkedAt: ISO8601DateFormatter().string(from: Date())
                )
            } catch UpstreamDialFailure.authFailed(let msg) {
                return PreflightProbeResult(
                    cageID: cageID,
                    ok: false,
                    blocked: true,
                    isMock: mockMode,
                    code: .proxyAuthFailed,
                    expectedCountry: cleanExpected,
                    actualCountry: nil,
                    exitIP: nil,
                    city: nil,
                    timezone: nil,
                    asn: nil,
                    org: nil,
                    dnsPop: nil,
                    latencyMs: nil,
                    probeSource: target.rawURL,
                    redactedProxy: redactedChain,
                    reason: "代理认证失败（PROXY_AUTH_FAILED）：\(msg)",
                    checkedAt: ISO8601DateFormatter().string(from: Date())
                )
            } catch UpstreamDialFailure.unreachable(let msg) {
                return PreflightProbeResult(
                    cageID: cageID,
                    ok: false,
                    blocked: true,
                    isMock: mockMode,
                    code: .proxyUnreachable,
                    expectedCountry: cleanExpected,
                    actualCountry: nil,
                    exitIP: nil,
                    city: nil,
                    timezone: nil,
                    asn: nil,
                    org: nil,
                    dnsPop: nil,
                    latencyMs: nil,
                    probeSource: target.rawURL,
                    redactedProxy: redactedChain,
                    reason: "代理不可达或连接超时（PROXY_UNREACHABLE）：\(msg)",
                    checkedAt: ISO8601DateFormatter().string(from: Date())
                )
            } catch UpstreamDialFailure.invalidProbeResponse(let msg) {
                lastProbeErrorDescription = msg
                continue
            } catch {
                lastProbeErrorDescription = error.localizedDescription
                continue
            }
        }

        return PreflightProbeResult(
            cageID: cageID,
            ok: false,
            blocked: true,
            isMock: mockMode,
            code: .probeFailed,
            expectedCountry: cleanExpected,
            actualCountry: nil,
            exitIP: nil,
            city: nil,
            timezone: nil,
            asn: nil,
            org: nil,
            dnsPop: nil,
            latencyMs: nil,
            probeSource: candidateURLs.last,
            redactedProxy: redactedChain,
            reason: "无法解析代理出口国家信息（PROBE_FAILED）：\(lastProbeErrorDescription)",
            checkedAt: ISO8601DateFormatter().string(from: Date())
        )
    }

    // MARK: - Zero-Direct-Fallback Single & 2-Hop Chain Proxy Transports

    /// Opens a TCP socket connected to `upstream` (either directly when `relay == nil`,
    /// or tunneled via `relay` when `relay != nil` with zero direct fallback).
    private static func dialExitEndpointSocket(
        relay: UpstreamProxyEndpoint?,
        upstream: UpstreamProxyEndpoint,
        timeoutMs: Int
    ) throws -> Int32 {
        guard let relay else {
            return try connectUpstreamTCP(
                host: upstream.host,
                port: upstream.port,
                timeoutMs: timeoutMs
            )
        }

        let fd = try connectUpstreamTCP(
            host: relay.host,
            port: relay.port,
            timeoutMs: timeoutMs
        )
        do {
            switch relay.scheme {
            case .socks5:
                try negotiateSocks5Tunnel(
                    fd: fd,
                    targetHost: upstream.host,
                    targetPort: upstream.port,
                    username: relay.username,
                    password: relay.password
                )
            case .http:
                try negotiateHTTPConnectTunnel(
                    fd: fd,
                    targetHost: upstream.host,
                    targetPort: upstream.port,
                    username: relay.username,
                    password: relay.password
                )
            }
            return fd
        } catch {
            Darwin.close(fd)
            throw error
        }
    }

    /// Establishes a complete 1-hop or 2-hop TCP tunnel (`[Relay ->] Exit -> dstHost:dstPort`).
    private static func dialTargetTunnelViaProxyChain(
        relay: UpstreamProxyEndpoint?,
        upstream: UpstreamProxyEndpoint,
        targetHost: String,
        targetPort: UInt16,
        timeoutMs: Int
    ) throws -> Int32 {
        let fd = try dialExitEndpointSocket(
            relay: relay,
            upstream: upstream,
            timeoutMs: timeoutMs
        )
        do {
            switch upstream.scheme {
            case .socks5:
                try negotiateSocks5Tunnel(
                    fd: fd,
                    targetHost: targetHost,
                    targetPort: targetPort,
                    username: upstream.username,
                    password: upstream.password
                )
            case .http:
                try negotiateHTTPConnectTunnel(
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

    private static func fetchHTTPViaProxyOnly(
        target: ParsedTargetURL,
        relay: UpstreamProxyEndpoint?,
        upstream: UpstreamProxyEndpoint,
        timeoutMs: Int
    ) throws -> Data {
        let redactedChain = formatRedactedChain(relay: relay, exit: upstream)
        let fd = try dialExitEndpointSocket(
            relay: relay,
            upstream: upstream,
            timeoutMs: timeoutMs
        )
        defer { Darwin.close(fd) }

        let requestText: String
        switch upstream.scheme {
        case .socks5:
            try negotiateSocks5Tunnel(
                fd: fd,
                targetHost: target.host,
                targetPort: target.port,
                username: upstream.username,
                password: upstream.password
            )
            let hostHeader = target.port == 80 ? target.host : "\(target.host):\(target.port)"
            requestText =
                "GET \(target.pathAndQuery) HTTP/1.1\r\n" +
                "Host: \(hostHeader)\r\n" +
                "User-Agent: GuluguluCage-Preflight/1.0\r\n" +
                "Accept: application/json, text/plain;q=0.9\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n"

        case .http:
            let hostHeader = target.port == 80 ? target.host : "\(target.host):\(target.port)"
            var req =
                "GET http://\(hostHeader)\(target.pathAndQuery) HTTP/1.1\r\n" +
                "Host: \(hostHeader)\r\n" +
                "User-Agent: GuluguluCage-Preflight/1.0\r\n" +
                "Accept: application/json, text/plain;q=0.9\r\n" +
                "Cache-Control: no-store\r\n"
            if let user = upstream.username, !user.isEmpty {
                let creds = "\(user):\(upstream.password ?? "")"
                req += "Proxy-Authorization: Basic \(Data(creds.utf8).base64EncodedString())\r\n"
            }
            req += "Connection: close\r\n\r\n"
            requestText = req
        }

        guard writeAll(fd: fd, bytes: Array(requestText.utf8)) else {
            throw UpstreamDialFailure.unreachable("Failed sending HTTP probe over \(redactedChain)")
        }

        var rawResp = [UInt8]()
        var buf = [UInt8](repeating: 0, count: 4096)
        while rawResp.count < 131_072 {
            let n = buf.withUnsafeMutableBytes { rawBuf in
                Darwin.read(fd, rawBuf.baseAddress!, rawBuf.count)
            }
            if n < 0 {
                if errno == EINTR { continue }
                throw UpstreamDialFailure.unreachable("Read timeout/error from \(redactedChain) (errno=\(errno))")
            }
            if n == 0 {
                break
            }
            rawResp.append(contentsOf: buf[0..<n])
        }

        guard !rawResp.isEmpty,
              let splitIdx = findHeaderEnd(in: rawResp),
              let headerText = String(bytes: rawResp[0..<splitIdx], encoding: .isoLatin1),
              let statusLine = headerText.split(whereSeparator: \.isNewline).first
        else {
            throw UpstreamDialFailure.unreachable("Empty or malformed HTTP response via \(redactedChain)")
        }

        let statusCode = parseHTTPStatusCode(String(statusLine))
        if statusCode == 407 {
            throw UpstreamDialFailure.authFailed("Upstream HTTP proxy returned 407 Proxy Authentication Required")
        }
        if statusCode == 502 || statusCode == 504 {
            throw UpstreamDialFailure.unreachable("Upstream proxy returned HTTP \(statusCode)")
        }
        guard (200...299).contains(statusCode) else {
            throw UpstreamDialFailure.invalidProbeResponse("Probe endpoint \(target.host) returned HTTP \(statusCode)")
        }

        let rawBody = Array(rawResp[splitIdx..<rawResp.count])
        if headerText.lowercased().contains("transfer-encoding: chunked") {
            return Data(decodeChunkedBody(rawBody))
        }
        return Data(rawBody)
    }

    private static func fetchHTTPSViaProxyOnly(
        target: ParsedTargetURL,
        relay: UpstreamProxyEndpoint?,
        upstream: UpstreamProxyEndpoint,
        timeoutMs: Int
    ) throws -> Data {
        // Step 1: Strictly verify upstream (and optional relay) TCP reachability, credentials, and tunnel establishment first
        // so PROXY_UNREACHABLE vs PROXY_AUTH_FAILED is classified deterministically with zero ambiguity.
        do {
            let verifyFD = try dialTargetTunnelViaProxyChain(
                relay: relay,
                upstream: upstream,
                targetHost: target.host,
                targetPort: target.port,
                timeoutMs: timeoutMs
            )
            Darwin.close(verifyFD)
        }

        // Step 2: Spin up a dedicated single-shot loopback HTTP CONNECT forwarder (`127.0.0.1:<ephemeral>`)
        // backed exclusively by `[relay ->] upstream` (zero direct-connection paths, zero credentials exposed to curl).
        let localRelay = try EphemeralLoopbackConnectRelay(
            relay: relay,
            upstream: upstream,
            timeoutMs: timeoutMs
        )
        defer { localRelay.stop() }

        let timeoutSec = max(2, min(5, (timeoutMs + 999) / 1000))
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
        proc.environment = ["PATH": "/usr/bin:/bin"]
        proc.arguments = [
            "--silent",
            "--show-error",
            "--fail",
            "--location",
            "--max-redirs", "2",
            "--connect-timeout", "\(timeoutSec)",
            "--max-time", "\(timeoutSec + 1)",
            "--noproxy", "",
            "--proxy", "http://127.0.0.1:\(localRelay.boundPort)",
            "--user-agent", "curl/8.7.1",
            "--header", "Accept: application/json, text/plain;q=0.9",
            target.rawURL
        ]

        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        try proc.run()
        let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
        let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()

        if let relayError = localRelay.lastFailure {
            throw relayError
        }

        guard proc.terminationStatus == 0, !outData.isEmpty else {
            let errText = (String(data: errData, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            throw UpstreamDialFailure.invalidProbeResponse(
                "HTTPS GeoIP fetch failed on \(target.host) (curl exit=\(proc.terminationStatus)): \(errText)"
            )
        }

        return outData
    }

    // MARK: - Ephemeral Loopback HTTP CONNECT Relay for TLS GeoIP Probing

    private final class EphemeralLoopbackConnectRelay: @unchecked Sendable {
        let relay: UpstreamProxyEndpoint?
        let upstream: UpstreamProxyEndpoint
        let timeoutMs: Int
        let boundPort: UInt16

        private let lock = NSLock()
        private var listenFD: Int32 = -1
        private var stopped = false
        private var recordedFailure: UpstreamDialFailure?

        var lastFailure: UpstreamDialFailure? {
            lock.lock()
            defer { lock.unlock() }
            return recordedFailure
        }

        init(relay: UpstreamProxyEndpoint?, upstream: UpstreamProxyEndpoint, timeoutMs: Int) throws {
            self.relay = relay
            self.upstream = upstream
            self.timeoutMs = timeoutMs

            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else {
                throw UpstreamDialFailure.unreachable("Failed creating local preflight relay socket")
            }
            var yes: Int32 = 1
            _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
            _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = 0
            addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)

            let bindRC = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bindRC == 0, Darwin.listen(fd, 16) == 0 else {
                Darwin.close(fd)
                throw UpstreamDialFailure.unreachable("Failed binding local preflight relay socket")
            }

            var bound = sockaddr_in()
            var len = socklen_t(MemoryLayout<sockaddr_in>.size)
            let nameRC = withUnsafeMutablePointer(to: &bound) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.getsockname(fd, saPtr, &len)
                }
            }
            guard nameRC == 0 else {
                Darwin.close(fd)
                throw UpstreamDialFailure.unreachable("getsockname() failed on preflight relay")
            }

            self.listenFD = fd
            self.boundPort = UInt16(bigEndian: bound.sin_port)

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.acceptLoop(serverFD: fd)
            }
        }

        func stop() {
            lock.lock()
            if stopped {
                lock.unlock()
                return
            }
            stopped = true
            let fd = listenFD
            listenFD = -1
            lock.unlock()

            if fd >= 0 {
                _ = Darwin.shutdown(fd, SHUT_RDWR)
                Darwin.close(fd)
            }
        }

        private func acceptLoop(serverFD: Int32) {
            while true {
                var caddr = sockaddr_in()
                var clen = socklen_t(MemoryLayout<sockaddr_in>.size)
                let clientFD = withUnsafeMutablePointer(to: &caddr) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                        Darwin.accept(serverFD, saPtr, &clen)
                    }
                }
                if clientFD < 0 {
                    if errno == EINTR { continue }
                    break
                }
                DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                    self?.handleClient(clientFD: clientFD)
                }
            }
        }

        private func handleClient(clientFD: Int32) {
            defer { Darwin.close(clientFD) }
            var yes: Int32 = 1
            _ = Darwin.setsockopt(clientFD, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
            applySocketIOTimeout(fd: clientFD, timeoutMs: timeoutMs)

            var headerBuf = [UInt8]()
            var byte: UInt8 = 0
            while headerBuf.count < 8192 {
                let n = Darwin.read(clientFD, &byte, 1)
                if n <= 0 { return }
                headerBuf.append(byte)
                if PreflightRegionGuard.findHeaderEnd(in: headerBuf) != nil {
                    break
                }
            }

            guard let headerStr = String(bytes: headerBuf, encoding: .isoLatin1),
                  let firstLine = headerStr.split(whereSeparator: \.isNewline).first
            else {
                return
            }
            let parts = firstLine.split(separator: " ")
            guard parts.count >= 2, parts[0].uppercased() == "CONNECT" else {
                _ = PreflightRegionGuard.writeAll(
                    fd: clientFD,
                    bytes: Array("HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n".utf8)
                )
                return
            }

            let authority = String(parts[1])
            let colonIdx = authority.lastIndex(of: ":")
            let dstHost = colonIdx.map { String(authority[..<$0]) } ?? authority
            let dstPort = colonIdx.flatMap { UInt16(authority[authority.index(after: $0)...]) } ?? 443

            do {
                let upstreamFD = try PreflightRegionGuard.dialTargetTunnelViaProxyChain(
                    relay: relay,
                    upstream: upstream,
                    targetHost: dstHost,
                    targetPort: dstPort,
                    timeoutMs: timeoutMs
                )
                defer { Darwin.close(upstreamFD) }

                guard PreflightRegionGuard.writeAll(
                    fd: clientFD,
                    bytes: Array("HTTP/1.1 200 Connection Established\r\n\r\n".utf8)
                ) else {
                    return
                }

                let group = DispatchGroup()
                group.enter()
                DispatchQueue.global(qos: .userInitiated).async {
                    PreflightRegionGuard.pump(src: clientFD, dst: upstreamFD)
                    _ = Darwin.shutdown(upstreamFD, SHUT_WR)
                    group.leave()
                }
                PreflightRegionGuard.pump(src: upstreamFD, dst: clientFD)
                _ = Darwin.shutdown(clientFD, SHUT_WR)
                group.wait()
            } catch let failure as UpstreamDialFailure {
                lock.lock()
                if recordedFailure == nil {
                    recordedFailure = failure
                }
                lock.unlock()
                _ = PreflightRegionGuard.writeAll(
                    fd: clientFD,
                    bytes: Array("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n".utf8)
                )
            } catch {
                _ = PreflightRegionGuard.writeAll(
                    fd: clientFD,
                    bytes: Array("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n".utf8)
                )
            }
        }
    }

    // MARK: - Low-level Non-Blocking Upstream Dial & Handshakes

    private static func connectUpstreamTCP(
        host: String,
        port: UInt16,
        timeoutMs: Int
    ) throws -> Int32 {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = SOCK_STREAM
        hints.ai_protocol = IPPROTO_TCP

        var resPtr: UnsafeMutablePointer<addrinfo>?
        let gai = getaddrinfo(host, String(port), &hints, &resPtr)
        guard gai == 0, let first = resPtr else {
            throw UpstreamDialFailure.unreachable("Cannot resolve proxy host '\(host):\(port)' (gai=\(gai))")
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

                let origFlags = Darwin.fcntl(fd, F_GETFL, 0)
                _ = Darwin.fcntl(fd, F_SETFL, origFlags | O_NONBLOCK)

                let rc = Darwin.connect(fd, info.pointee.ai_addr, info.pointee.ai_addrlen)
                if rc == 0 {
                    _ = Darwin.fcntl(fd, F_SETFL, origFlags & ~O_NONBLOCK)
                    applySocketIOTimeout(fd: fd, timeoutMs: timeoutMs)
                    return fd
                }

                let connectErr = errno
                if connectErr == EINPROGRESS {
                    var pfd = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
                    let pollRC = Darwin.poll(&pfd, 1, Int32(timeoutMs))
                    if pollRC > 0 {
                        var soErr: Int32 = 0
                        var soLen = socklen_t(MemoryLayout<Int32>.size)
                        if Darwin.getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &soLen) == 0 && soErr == 0 {
                            _ = Darwin.fcntl(fd, F_SETFL, origFlags & ~O_NONBLOCK)
                            applySocketIOTimeout(fd: fd, timeoutMs: timeoutMs)
                            return fd
                        }
                        lastErrno = soErr != 0 ? soErr : ECONNREFUSED
                    } else if pollRC == 0 {
                        lastErrno = ETIMEDOUT
                    } else {
                        lastErrno = errno
                    }
                } else {
                    lastErrno = connectErr
                }

                Darwin.close(fd)
            }
            cur = info.pointee.ai_next
        }

        let errText = String(cString: strerror(lastErrno))
        throw UpstreamDialFailure.unreachable("\(host):\(port) (\(errText), errno=\(lastErrno))")
    }

    private static func applySocketIOTimeout(fd: Int32, timeoutMs: Int) {
        let sec = max(1, timeoutMs / 1000)
        let usec = Int32((timeoutMs % 1000) * 1000)
        var tv = timeval(tv_sec: sec, tv_usec: usec)
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    }

    private static func negotiateSocks5Tunnel(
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
            throw UpstreamDialFailure.unreachable("SOCKS5 greeting handshake failed")
        }

        if chosen[1] == 0xFF {
            throw UpstreamDialFailure.authFailed("SOCKS5 server rejected offered authentication methods (0xFF)")
        }

        if chosen[1] == 0x02 {
            guard let user = username, !user.isEmpty else {
                throw UpstreamDialFailure.authFailed("SOCKS5 server requires username/password authentication")
            }
            let userBytes = Array(user.utf8)
            let passBytes = Array((password ?? "").utf8)
            guard userBytes.count <= 255, passBytes.count <= 255 else {
                throw UpstreamDialFailure.authFailed("SOCKS5 credentials exceed 255-byte RFC1929 limit")
            }

            var authReq: [UInt8] = [0x01, UInt8(userBytes.count)]
            authReq.append(contentsOf: userBytes)
            authReq.append(UInt8(passBytes.count))
            authReq.append(contentsOf: passBytes)

            guard writeAll(fd: fd, bytes: authReq),
                  let authRep = readExact(fd: fd, count: 2)
            else {
                throw UpstreamDialFailure.unreachable("SOCKS5 RFC1929 auth read failed")
            }
            guard authRep[1] == 0x00 else {
                throw UpstreamDialFailure.authFailed("SOCKS5 username/password rejected by proxy")
            }
        } else if chosen[1] != 0x00 {
            throw UpstreamDialFailure.authFailed("Unsupported SOCKS5 auth method 0x\(String(chosen[1], radix: 16))")
        }

        // Always send ATYP=0x03 DOMAINNAME for domain targets so DNS resolves strictly on the remote proxy.
        var req: [UInt8] = [0x05, 0x01, 0x00]
        let cleanHost: String
        if targetHost.hasPrefix("[") && targetHost.hasSuffix("]") && targetHost.count >= 2 {
            cleanHost = String(targetHost.dropFirst().dropLast())
        } else {
            cleanHost = targetHost
        }
        var v4 = in_addr()
        var v6 = in6_addr()
        if cleanHost.withCString({ inet_pton(AF_INET, $0, &v4) }) == 1 {
            req.append(0x01)
            withUnsafeBytes(of: &v4) { req.append(contentsOf: $0) }
        } else if cleanHost.withCString({ inet_pton(AF_INET6, $0, &v6) }) == 1 {
            req.append(0x04)
            withUnsafeBytes(of: &v6) { req.append(contentsOf: $0) }
        } else {
            let hostBytes = Array(cleanHost.utf8)
            guard hostBytes.count <= 255 else {
                throw UpstreamDialFailure.unreachable("Target domain too long")
            }
            req.append(0x03)
            req.append(UInt8(hostBytes.count))
            req.append(contentsOf: hostBytes)
        }
        req.append(UInt8((targetPort >> 8) & 0xFF))
        req.append(UInt8(targetPort & 0xFF))

        guard writeAll(fd: fd, bytes: req),
              let repHead = readExact(fd: fd, count: 4),
              repHead[0] == 0x05
        else {
            throw UpstreamDialFailure.unreachable("SOCKS5 CONNECT handshake failed")
        }

        guard repHead[1] == 0x00 else {
            throw UpstreamDialFailure.unreachable(
                "SOCKS5 CONNECT to \(targetHost):\(targetPort) rejected (rep=0x\(String(repHead[1], radix: 16)))"
            )
        }

        // Consume BND.ADDR + BND.PORT
        let addrLen: Int
        switch repHead[3] {
        case 0x01:
            addrLen = 4
        case 0x04:
            addrLen = 16
        case 0x03:
            guard let ln = readExact(fd: fd, count: 1) else {
                throw UpstreamDialFailure.unreachable("SOCKS5 truncated domain reply")
            }
            addrLen = Int(ln[0])
        default:
            throw UpstreamDialFailure.unreachable("SOCKS5 invalid ATYP in CONNECT reply")
        }
        guard readExact(fd: fd, count: addrLen + 2) != nil else {
            throw UpstreamDialFailure.unreachable("SOCKS5 truncated CONNECT reply")
        }
    }

    private static func negotiateHTTPConnectTunnel(
        fd: Int32,
        targetHost: String,
        targetPort: UInt16,
        username: String?,
        password: String?
    ) throws {
        let formattedHost = (targetHost.contains(":") && !targetHost.hasPrefix("["))
            ? "[\(targetHost)]"
            : targetHost
        let authority = "\(formattedHost):\(targetPort)"
        var req =
            "CONNECT \(authority) HTTP/1.1\r\n" +
            "Host: \(authority)\r\n" +
            "Proxy-Connection: keep-alive\r\n"
        if let user = username, !user.isEmpty {
            let creds = "\(user):\(password ?? "")"
            req += "Proxy-Authorization: Basic \(Data(creds.utf8).base64EncodedString())\r\n"
        }
        req += "\r\n"

        guard writeAll(fd: fd, bytes: Array(req.utf8)) else {
            throw UpstreamDialFailure.unreachable("HTTP CONNECT write failed")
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
            if findHeaderEnd(in: respBuf) != nil {
                foundEnd = true
                break
            }
        }

        guard foundEnd,
              let headerText = String(bytes: respBuf, encoding: .isoLatin1),
              let statusLine = headerText.split(whereSeparator: \.isNewline).first
        else {
            throw UpstreamDialFailure.unreachable("HTTP CONNECT tunnel did not return valid HTTP header")
        }

        let code = parseHTTPStatusCode(String(statusLine))
        if code == 407 {
            throw UpstreamDialFailure.authFailed("HTTP proxy returned 407 Proxy Authentication Required")
        }
        guard code == 200 else {
            throw UpstreamDialFailure.unreachable("HTTP CONNECT rejected by proxy (HTTP \(code))")
        }
    }

    // MARK: - GeoIP Payload Parsing (JSON & Cloudflare Trace)

    private static func parseGeoIdentity(from data: Data) -> ParsedGeoIdentity? {
        if let obj = try? JSONSerialization.jsonObject(with: data, options: []),
           let dict = obj as? [String: Any] {
            if let success = dict["success"] as? Bool, !success {
                return nil
            }

            let rawIP = (dict["ip"] as? String)
                ?? (dict["query"] as? String)
                ?? ""
            let ip = rawIP.trimmingCharacters(in: .whitespacesAndNewlines)

            let candidates: [String?] = [
                dict["country_code"] as? String,
                dict["countryCode"] as? String,
                dict["country"] as? String,
                dict["loc"] as? String
            ]
            var resolvedCountry: String?
            for candidate in candidates {
                if let c = candidate?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
                   c.count == 2,
                   c.unicodeScalars.allSatisfy({ $0.isASCII && $0.value >= 65 && $0.value <= 90 }) {
                    resolvedCountry = c
                    break
                }
            }

            guard !ip.isEmpty, let country = resolvedCountry else {
                return nil
            }

            let city = (dict["city"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let dnsPop = (dict["dns_pop"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)

            var timezoneString: String?
            if let tzRaw = (dict["timezone"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               !tzRaw.isEmpty {
                timezoneString = tzRaw
            } else if let tzDict = dict["timezone"] as? [String: Any],
                      let tzID = ((tzDict["id"] as? String) ?? (tzDict["name"] as? String))?
                          .trimmingCharacters(in: .whitespacesAndNewlines),
                      !tzID.isEmpty {
                timezoneString = tzID
            } else if let tzAlt = (dict["time_zone"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !tzAlt.isEmpty {
                timezoneString = tzAlt
            } else if let tzAltDict = dict["time_zone"] as? [String: Any],
                      let tzAltName = ((tzAltDict["name"] as? String) ?? (tzAltDict["id"] as? String))?
                          .trimmingCharacters(in: .whitespacesAndNewlines),
                      !tzAltName.isEmpty {
                timezoneString = tzAltName
            }
            if let tzCheck = timezoneString, TimeZone(identifier: tzCheck) == nil {
                timezoneString = nil
            }

            let connDict = dict["connection"] as? [String: Any]
            var asnString: String?
            if let asnRaw = dict["asn"] as? String, !asnRaw.isEmpty {
                asnString = asnRaw.uppercased().hasPrefix("AS") ? asnRaw : "AS\(asnRaw)"
            } else if let asnNum = dict["asn"] as? Int {
                asnString = "AS\(asnNum)"
            } else if let connAsn = connDict?["asn"] as? Int {
                asnString = "AS\(connAsn)"
            } else if let connAsnStr = connDict?["asn"] as? String, !connAsnStr.isEmpty {
                asnString = connAsnStr.uppercased().hasPrefix("AS") ? connAsnStr : "AS\(connAsnStr)"
            }

            var orgString: String? = (dict["org"] as? String)
                ?? (dict["organization"] as? String)
                ?? (connDict?["org"] as? String)
                ?? (connDict?["isp"] as? String)
                ?? (dict["isp"] as? String)
            orgString = orgString?.trimmingCharacters(in: .whitespacesAndNewlines)

            if asnString == nil, let org = orgString {
                let firstToken = org.split(separator: " ").first.map(String.init) ?? ""
                if firstToken.uppercased().hasPrefix("AS"),
                   firstToken.dropFirst(2).allSatisfy(\.isNumber),
                   firstToken.count > 2 {
                    asnString = firstToken.uppercased()
                }
            }

            return ParsedGeoIdentity(
                ip: ip,
                country: country,
                city: (city?.isEmpty == true) ? nil : city,
                timezone: timezoneString,
                asn: (asnString?.isEmpty == true) ? nil : asnString,
                org: (orgString?.isEmpty == true) ? nil : orgString,
                dnsPop: (dnsPop?.isEmpty == true) ? nil : dnsPop
            )
        }

        // Fallback parser for key=value trace output (e.g. cloudflare.com/cdn-cgi/trace)
        if let text = String(data: data, encoding: .utf8) {
            var kv: [String: String] = [:]
            for line in text.split(whereSeparator: \.isNewline) {
                if let eq = line.firstIndex(of: "=") {
                    let k = String(line[..<eq]).trimmingCharacters(in: .whitespaces)
                    let v = String(line[line.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
                    kv[k] = v
                }
            }
            if let ip = kv["ip"], !ip.isEmpty,
               let loc = kv["loc"]?.uppercased(),
               loc.count == 2,
               loc.unicodeScalars.allSatisfy({ $0.isASCII && $0.value >= 65 && $0.value <= 90 }) {
                let colo = kv["colo"]
                return ParsedGeoIdentity(
                    ip: ip,
                    country: loc,
                    city: colo,
                    timezone: nil,
                    asn: nil,
                    org: colo.map { "Cloudflare Edge (\($0))" },
                    dnsPop: colo
                )
            }
        }

        return nil
    }

    // MARK: - Wire & URL Utilities

    private static func parseTargetURL(_ raw: String) -> ParsedTargetURL? {
        guard let comps = URLComponents(string: raw),
              let scheme = comps.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = comps.host,
              !host.isEmpty
        else {
            return nil
        }
        let isHTTPS = (scheme == "https")
        let port = UInt16(comps.port ?? (isHTTPS ? 443 : 80))
        let path = comps.percentEncodedPath.isEmpty ? "/" : comps.percentEncodedPath
        let pathAndQuery: String
        if let q = comps.percentEncodedQuery, !q.isEmpty {
            pathAndQuery = "\(path)?\(q)"
        } else {
            pathAndQuery = path
        }
        return ParsedTargetURL(
            rawURL: raw,
            isHTTPS: isHTTPS,
            host: host,
            port: port,
            pathAndQuery: pathAndQuery
        )
    }

    public static func redactRawURL(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let atIdx = trimmed.lastIndex(of: "@"),
           let schemeRange = trimmed.range(of: "://") {
            return "\(trimmed[..<schemeRange.upperBound])***@\(trimmed[trimmed.index(after: atIdx)...])"
        }
        return trimmed
    }

    private static func parseHTTPStatusCode(_ statusLine: String) -> Int {
        let parts = statusLine.split(separator: " ")
        guard parts.count >= 2, let code = Int(parts[1]) else {
            return 0
        }
        return code
    }

    private static func findHeaderEnd(in bytes: [UInt8]) -> Int? {
        guard bytes.count >= 4 else { return nil }
        for i in 3..<bytes.count {
            if bytes[i - 3] == 0x0D && bytes[i - 2] == 0x0A && bytes[i - 1] == 0x0D && bytes[i] == 0x0A {
                return i + 1
            }
        }
        return nil
    }

    private static func decodeChunkedBody(_ raw: [UInt8]) -> [UInt8] {
        var out = [UInt8]()
        var idx = 0
        while idx < raw.count {
            var lineEnd: Int?
            if idx + 1 < raw.count {
                for j in idx..<(raw.count - 1) where raw[j] == 0x0D && raw[j + 1] == 0x0A {
                    lineEnd = j
                    break
                }
            }
            guard let end = lineEnd,
                  let hexLine = String(bytes: raw[idx..<end], encoding: .ascii)
            else {
                break
            }
            let sizeToken = hexLine.split(separator: ";").first.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
            guard let chunkLen = Int(sizeToken, radix: 16) else {
                break
            }
            idx = end + 2
            if chunkLen == 0 {
                break
            }
            let copyEnd = min(raw.count, idx + chunkLen)
            out.append(contentsOf: raw[idx..<copyEnd])
            idx = copyEnd + 2
        }
        return out.isEmpty ? raw : out
    }

    private static func pump(src: Int32, dst: Int32) {
        var buf = [UInt8](repeating: 0, count: 16384)
        while true {
            let n = buf.withUnsafeMutableBytes { rawBuf in
                Darwin.read(src, rawBuf.baseAddress!, rawBuf.count)
            }
            if n < 0 {
                if errno == EINTR { continue }
                break
            }
            if n == 0 {
                break
            }
            if !writeAll(fd: dst, bytes: Array(buf[0..<n])) {
                break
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
