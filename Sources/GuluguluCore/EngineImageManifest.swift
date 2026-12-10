import CryptoKit
import Darwin
import Foundation

public struct EngineArtifactDigest: Sendable, Codable, Equatable {
    public let filename: String
    public let sizeBytes: UInt64
    public let sha256: String
    public let compression: String?

    public init(filename: String, sizeBytes: UInt64, sha256: String, compression: String? = nil) {
        self.filename = filename
        self.sizeBytes = sizeBytes
        self.sha256 = sha256
        self.compression = compression
    }
}

public struct EngineBootArtifactsManifest: Sendable, Codable, Equatable {
    public let vmlinuz: EngineArtifactDigest
    public let initrd: EngineArtifactDigest
    public let rootfs: EngineArtifactDigest
}

public struct EngineInstalledPackageSize: Sendable, Codable, Equatable {
    public let package: String
    public let version: String
    public let installedSizeKB: Int
}

/// Verification manifest (`manifest.json`) emitted by `guest-image/engine/build-engine-image.sh`
/// and consumed by both Step 1.1 verification and the Step 4.1 Onboarding downloader.
public struct EngineImageManifest: Sendable, Codable, Equatable {
    public let schemaVersion: Int
    public let name: String
    public let imageVersion: String
    public let architecture: String
    public let baseDistribution: String
    public let kernelVersion: String
    public let pageSizeBytes: Int
    public let builtAtUTC: String
    public let archive: EngineArtifactDigest
    public let artifacts: EngineBootArtifactsManifest
    public let components: [String: String]
    public let topPackages: [EngineInstalledPackageSize]?

    public static func load(from manifestURL: URL) throws -> EngineImageManifest {
        let data = try Data(contentsOf: manifestURL)
        return try JSONDecoder().decode(EngineImageManifest.self, from: data)
    }

    public static func computeFileDigest(at fileURL: URL) throws -> (sizeBytes: UInt64, sha256: String) {
        let fd = Darwin.open(fileURL.path, O_RDONLY)
        guard fd >= 0 else {
            throw NSError(
                domain: NSPOSIXErrorDomain,
                code: Int(errno),
                userInfo: [NSLocalizedDescriptionKey: "open(\(fileURL.path)) failed errno=\(errno)"]
            )
        }
        defer { Darwin.close(fd) }

        let bufSize = 1024 * 1024
        let rawBuf = UnsafeMutableRawBufferPointer.allocate(byteCount: bufSize, alignment: 16384)
        defer { rawBuf.deallocate() }

        var hasher = SHA256()
        var totalBytes: UInt64 = 0
        while true {
            let n = Darwin.read(fd, rawBuf.baseAddress!, bufSize)
            if n < 0 {
                if errno == EINTR { continue }
                throw NSError(
                    domain: NSPOSIXErrorDomain,
                    code: Int(errno),
                    userInfo: [NSLocalizedDescriptionKey: "read(\(fileURL.path)) failed errno=\(errno)"]
                )
            }
            if n == 0 {
                break
            }
            totalBytes += UInt64(n)
            hasher.update(bufferPointer: UnsafeRawBufferPointer(start: rawBuf.baseAddress, count: n))
        }
        let digestHex = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return (totalBytes, digestHex)
    }

    public func verifyAllArtifacts(in directory: URL, includeArchive: Bool = true) throws {
        var entries: [EngineArtifactDigest] = [
            artifacts.vmlinuz,
            artifacts.initrd,
            artifacts.rootfs
        ]
        if includeArchive {
            entries.append(archive)
        }

        for expected in entries {
            let fileURL = directory.appendingPathComponent(expected.filename)
            guard FileManager.default.fileExists(atPath: fileURL.path) else {
                throw EngineManifestVerificationError.missingFile(fileURL.path)
            }
            let actual = try Self.computeFileDigest(at: fileURL)
            if actual.sizeBytes != expected.sizeBytes {
                throw EngineManifestVerificationError.sizeMismatch(
                    filename: expected.filename,
                    expected: expected.sizeBytes,
                    actual: actual.sizeBytes
                )
            }
            if actual.sha256.lowercased() != expected.sha256.lowercased() {
                throw EngineManifestVerificationError.sha256Mismatch(
                    filename: expected.filename,
                    expected: expected.sha256,
                    actual: actual.sha256
                )
            }
        }
    }
}

public enum EngineManifestVerificationError: Error, LocalizedError {
    case missingFile(String)
    case sizeMismatch(filename: String, expected: UInt64, actual: UInt64)
    case sha256Mismatch(filename: String, expected: String, actual: String)

    public var errorDescription: String? {
        switch self {
        case .missingFile(let path):
            return "Missing engine artifact at \(path)"
        case .sizeMismatch(let filename, let expected, let actual):
            return "Size mismatch for \(filename): expected \(expected) bytes, got \(actual) bytes"
        case .sha256Mismatch(let filename, let expected, let actual):
            return "SHA-256 mismatch for \(filename): expected \(expected), got \(actual)"
        }
    }
}
