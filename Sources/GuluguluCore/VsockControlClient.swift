import Darwin
import Foundation
@preconcurrency import Virtualization

public struct GuestMemInfoKB: Sendable, Codable, Equatable {
    public let MemTotal: Int
    public let MemFree: Int
    public let MemAvailable: Int
    public let MemUsed: Int
    public let Buffers: Int?
    public let Cached: Int?
    public let Slab: Int?
    public let AnonPages: Int?

    public var memTotalMB: Double { Double(MemTotal) / 1024.0 }
    public var memAvailableMB: Double { Double(MemAvailable) / 1024.0 }
    public var memUsedMB: Double { Double(MemUsed) / 1024.0 }
}

public struct GuestStatusResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let pong: Bool?
    public let kernel: String
    public let arch: String
    public let uptime_s: Double
    public let vsock_ns_mode: String
    public let net_ifaces: [String]
    public let modules: [String]
    public let dev_vsock: Bool
    public let dev_dri: Bool
    public let user_procs: Int
    public let meminfo_kb: GuestMemInfoKB
}

public struct GuestMemoryActionResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let touched_mb: Int?
    public let held_mb: Int?
    public let released_mb: Int?
    public let meminfo_kb: GuestMemInfoKB
}

public struct GuestCageNetStatus: Sendable, Codable, Equatable {
    public let cage_id: String
    public let netns: String
    public let tun_ipv4: String
    public let gateway_ipv4: String
    public let vsock_port: Int
    public let tunnel_pid: Int
    public let ifaces: [String]
    public let routes: [String]
    public let nft_loaded: Bool
}

public struct GuestSetupCagesResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let root_ifaces: [String]?
    public let root_routes: [String]?
    public let cages: [GuestCageNetStatus]?
}

public struct GuestSocketProbeItem: Sendable, Codable, Equatable {
    public let target: String
    public let proto: String
    public let unreachable: Bool
    public let errno_code: Int
    public let error: String
}

public struct GuestRootNetProbeResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let root_ifaces: [String]
    public let root_routes: [String]
    public let probes: [GuestSocketProbeItem]
}

public struct GuestCageExecResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let netns: String?
    public let exit_code: Int?
    public let stdout: String?
    public let stderr: String?
    public let elapsed_ms: Double?
}

public struct GuestLoopbackIsolationResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let port: Int?
    public let same_ns_reachable: Bool?
    public let cross_ns_refused: Bool?
    public let cross_ns_errno: Int?
    public let cross_ns_error: String?
    public let root_ns_refused: Bool?
}

public struct GuestCageSecurityProbeResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let netns: String?
    public let vsock_blocked: Bool?
    public let vsock_error: String?
    public let quic_udp_443_rejected_immediately: Bool?
    public let quic_udp_443_elapsed_ms: Double?
    public let quic_udp_443_error: String?
    public let stun_udp_rejected_immediately: Bool?
    public let ipv6_blocked: Bool?
}

public struct VsockTimedResult<Value: Sendable>: Sendable {
    public let value: Value
    public let rttMilliseconds: Double
}

public enum VsockControlError: Error, LocalizedError {
    case missingSocketDevice
    case closedConnection
    case ioFailure(String)
    case guestError(String)
    case timeout(String)

    public var errorDescription: String? {
        switch self {
        case .missingSocketDevice:
            return "VZVirtioSocketDevice is not attached to VZVirtualMachine"
        case .closedConnection:
            return "AF_VSOCK stream closed before receiving complete response"
        case .ioFailure(let msg):
            return "AF_VSOCK I/O failure: \(msg)"
        case .guestError(let msg):
            return "Guest spike-agent error: \(msg)"
        case .timeout(let msg):
            return "AF_VSOCK operation timed out: \(msg)"
        }
    }
}

private final class VsockConnectionBox: @unchecked Sendable {
    let connection: VZVirtioSocketConnection
    init(_ connection: VZVirtioSocketConnection) {
        self.connection = connection
    }
}

/// Host <-> Guest JSON-RPC client over `VZVirtioSocketDevice` (default control port 5000).
@MainActor
public final class VsockControlClient {
    public static let defaultControlPort: UInt32 = 5000

    private let port: UInt32

    public init(port: UInt32 = VsockControlClient.defaultControlPort) {
        self.port = port
    }

    private func openConnection(on vm: VZVirtualMachine) async throws -> VsockConnectionBox {
        guard let socketDevice = vm.socketDevices.compactMap({ $0 as? VZVirtioSocketDevice }).first else {
            throw VsockControlError.missingSocketDevice
        }
        return try await withCheckedThrowingContinuation { continuation in
            socketDevice.connect(toPort: port) { result in
                switch result {
                case .success(let conn):
                    continuation.resume(returning: VsockConnectionBox(conn))
                case .failure(let err):
                    continuation.resume(throwing: err)
                }
            }
        }
    }

    /// Sends a single JSON-RPC request dictionary over a fresh or dedicated vsock connection and decodes response.
    public func request<Response: Decodable & Sendable>(
        _ payload: [String: Any],
        on vm: VZVirtualMachine,
        as responseType: Response.Type = Response.self
    ) async throws -> VsockTimedResult<Response> {
        let start = ContinuousClock.now
        let reqData = try JSONSerialization.data(withJSONObject: payload, options: [])
        var framed = reqData
        framed.append(0x0A) // '\n'

        let box = try await openConnection(on: vm)
        // Duplicate the underlying fd so blocking POSIX read/write on a background queue
        // retains a valid descriptor while `box.connection` stays alive until completion.
        let dupFD = Darwin.dup(box.connection.fileDescriptor)
        guard dupFD >= 0 else {
            box.connection.close()
            throw VsockControlError.ioFailure("dup() failed errno=\(errno)")
        }

        defer {
            Darwin.close(dupFD)
            box.connection.close()
        }

        let rawLine: Data = try await Task.detached(priority: .userInitiated) {
            try Self.writeAll(fd: dupFD, data: framed)
            return try Self.readLine(fd: dupFD)
        }.value

        let elapsed = start.duration(to: ContinuousClock.now)
        let rttMs = Double(elapsed.components.seconds) * 1000.0
            + Double(elapsed.components.attoseconds) / 1_000_000_000_000_000.0

        let decoded = try JSONDecoder().decode(Response.self, from: rawLine)
        return VsockTimedResult(value: decoded, rttMilliseconds: rttMs)
    }

    public func ping(on vm: VZVirtualMachine) async throws -> VsockTimedResult<GuestStatusResponse> {
        try await request(["cmd": "ping"], on: vm, as: GuestStatusResponse.self)
    }

    public func touchGuestMemory(mb: Int, on vm: VZVirtualMachine) async throws -> GuestMemoryActionResponse {
        try await request(["cmd": "mem_touch", "mb": mb], on: vm, as: GuestMemoryActionResponse.self).value
    }

    public func releaseGuestMemory(on vm: VZVirtualMachine) async throws -> GuestMemoryActionResponse {
        try await request(["cmd": "mem_release"], on: vm, as: GuestMemoryActionResponse.self).value
    }

    public func dropGuestCaches(on vm: VZVirtualMachine) async throws -> GuestMemoryActionResponse {
        try await request(["cmd": "drop_caches"], on: vm, as: GuestMemoryActionResponse.self).value
    }

    public func requestGuestShutdown(on vm: VZVirtualMachine) async {
        struct ShutdownAck: Decodable, Sendable { let ok: Bool }
        _ = try? await request(["cmd": "shutdown"], on: vm, as: ShutdownAck.self)
    }

    public func setupCages(on vm: VZVirtualMachine) async throws -> GuestSetupCagesResponse {
        let res = try await request(["cmd": "setup_cages"], on: vm, as: GuestSetupCagesResponse.self).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "setup_cages failed")
        }
        return res
    }

    public func probeRootZeroNetwork(
        targets: [String] = ["1.1.1.1:80", "8.8.8.8:53", "198.18.100.10:80"],
        on vm: VZVirtualMachine
    ) async throws -> GuestRootNetProbeResponse {
        try await request(
            ["cmd": "root_net_probe", "targets": targets],
            on: vm,
            as: GuestRootNetProbeResponse.self
        ).value
    }

    public func execInCage(
        netns: String,
        argv: [String],
        timeoutSeconds: Double = 8.0,
        on vm: VZVirtualMachine
    ) async throws -> VsockTimedResult<GuestCageExecResponse> {
        let res = try await request(
            [
                "cmd": "cage_exec",
                "netns": netns,
                "argv": argv,
                "timeout_s": timeoutSeconds
            ],
            on: vm,
            as: GuestCageExecResponse.self
        )
        if !res.value.ok, let err = res.value.error {
            throw VsockControlError.guestError(err)
        }
        return res
    }

    public func probeLoopbackIsolation(
        listenNetns: String = "netns-a",
        probeNetns: String = "netns-b",
        port: Int = 8910,
        on vm: VZVirtualMachine
    ) async throws -> GuestLoopbackIsolationResponse {
        let res = try await request(
            [
                "cmd": "loopback_isolation_probe",
                "listen_netns": listenNetns,
                "probe_netns": probeNetns,
                "port": port
            ],
            on: vm,
            as: GuestLoopbackIsolationResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "loopback_isolation_probe failed")
        }
        return res
    }

    public func probeCageSecurityBoundaries(
        netns: String,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageSecurityProbeResponse {
        let res = try await request(
            ["cmd": "cage_security_probe", "netns": netns],
            on: vm,
            as: GuestCageSecurityProbeResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_security_probe failed")
        }
        return res
    }

    /// Polls `vsock:5000` right after VM cold start until `spike-agent` answers `ping`.
    public func waitUntilReady(
        on vm: VZVirtualMachine,
        bootStart: ContinuousClock.Instant,
        timeoutSeconds: Double = 10.0
    ) async throws -> (status: GuestStatusResponse, coldBootSeconds: Double, handshakeRttMs: Double) {
        let deadline = ContinuousClock.now.advanced(by: .milliseconds(Int64(timeoutSeconds * 1000.0)))
        var lastError: (any Error)?

        while ContinuousClock.now < deadline {
            do {
                let res = try await ping(on: vm)
                if res.value.ok {
                    let bootDur = bootStart.duration(to: ContinuousClock.now)
                    let bootSec = Double(bootDur.components.seconds)
                        + Double(bootDur.components.attoseconds) / 1_000_000_000_000_000_000.0
                    return (res.value, bootSec, res.rttMilliseconds)
                }
            } catch {
                lastError = error
            }
            try await Task.sleep(for: .milliseconds(25))
        }

        throw VsockControlError.timeout(
            "vsock:\(port) did not become ready within \(timeoutSeconds)s (lastError=\(String(describing: lastError)))"
        )
    }

    private nonisolated static func writeAll(fd: Int32, data: Data) throws {
        try data.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var offset = 0
            while offset < rawBuf.count {
                let written = Darwin.write(fd, base.advanced(by: offset), rawBuf.count - offset)
                if written < 0 {
                    if errno == EINTR { continue }
                    throw VsockControlError.ioFailure("write() errno=\(errno)")
                }
                if written == 0 {
                    throw VsockControlError.closedConnection
                }
                offset += written
            }
        }
    }

    private nonisolated static func readLine(fd: Int32, maxBytes: Int = 256 * 1024) throws -> Data {
        var buffer = Data()
        var byte: UInt8 = 0
        while buffer.count < maxBytes {
            let n = Darwin.read(fd, &byte, 1)
            if n < 0 {
                if errno == EINTR { continue }
                throw VsockControlError.ioFailure("read() errno=\(errno)")
            }
            if n == 0 {
                if !buffer.isEmpty {
                    return buffer
                }
                throw VsockControlError.closedConnection
            }
            if byte == 0x0A {
                return buffer
            }
            buffer.append(byte)
        }
        throw VsockControlError.ioFailure("response exceeded \(maxBytes) bytes")
    }
}
