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

public struct EngineComponentsManifest: Sendable, Codable, Equatable {
    public let agy: String
    public let nodejs: String
    public let npm: String
    public let git: String
    public let ripgrep: String
    public let hevSocks5Tunnel: String
    public let nftables: String
    public let iproute2: String
    public let utilLinux: String
    public let tzdata: String
    public let caCertificates: String
    public let curl: String
    public let python3: String
    public let procps: String
    public let kmod: String
}

public struct EngineInstalledPackageSize: Sendable, Codable, Equatable {
    public let package: String
    public let version: String
    public let installedSizeKB: Int
}

/// Verification manifest (`manifest.json`) emitted by `guest-image/engine/build-engine-image.sh`
/// and consumed by `Makefile` (`ensure-engine`), Step 1.1 verification, and Step 4.1 Onboarding.
public struct EngineImageManifest: Sendable, Codable, Equatable {
    public let schemaVersion: Int
    public let name: String
    public let imageVersion: String
    public let headless: Bool
    public let architecture: String
    public let baseDistribution: String
    public let kernelVersion: String
    public let pageSizeBytes: Int
    public let sourceDigest: String
    public let builtAtUTC: String
    public let archive: EngineArtifactDigest
    public let artifacts: EngineBootArtifactsManifest
    public let components: EngineComponentsManifest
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

    /// Computes the canonical aggregate SHA-256 `sourceDigest` over all regular files inside
    /// `guest-image/engine/`, matching `build-engine-image.sh` byte-for-byte.
    public static func computeSourceDigest(in sourceDirectory: URL) throws -> String {
        let fm = FileManager.default
        let standardizedRoot = sourceDirectory.standardizedFileURL
        let rootPrefix = standardizedRoot.path.hasSuffix("/")
            ? standardizedRoot.path
            : standardizedRoot.path + "/"

        guard let enumerator = fm.enumerator(
            at: standardizedRoot,
            includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey],
            options: []
        ) else {
            throw EngineManifestVerificationError.missingFile(standardizedRoot.path)
        }

        var entries: [(relPath: String, sha256: String)] = []
        for case let itemURL as URL in enumerator {
            let name = itemURL.lastPathComponent
            if name == "__pycache__" || name == ".git" {
                enumerator.skipDescendants()
                continue
            }
            if name == ".DS_Store" || name.hasSuffix(".pyc") {
                continue
            }
            let values = try itemURL.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            if values.isSymbolicLink == true || values.isRegularFile != true {
                continue
            }
            let fullPath = itemURL.standardizedFileURL.path
            guard fullPath.hasPrefix(rootPrefix) else { continue }
            let relPath = String(fullPath.dropFirst(rootPrefix.count))
            let (_, sha) = try computeFileDigest(at: itemURL)
            entries.append((relPath: relPath, sha256: sha))
        }

        entries.sort { lhs, rhs in
            lhs.relPath.utf8.lexicographicallyPrecedes(rhs.relPath.utf8)
        }

        var canonical = String()
        for entry in entries {
            canonical.append("\(entry.sha256)  \(entry.relPath)\n")
        }
        let digest = SHA256.hash(data: Data(canonical.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    public func verifySourceDigest(in sourceDirectory: URL) throws {
        guard headless else {
            throw EngineManifestVerificationError.notHeadlessImage
        }
        let actual = try Self.computeSourceDigest(in: sourceDirectory)
        if actual.lowercased() != sourceDigest.lowercased() {
            throw EngineManifestVerificationError.sourceDigestMismatch(
                expected: sourceDigest,
                actual: actual
            )
        }
    }

    public func verifyAllArtifacts(in directory: URL, includeArchive: Bool = true) throws {
        guard headless else {
            throw EngineManifestVerificationError.notHeadlessImage
        }
        guard artifacts.vmlinuz.filename == EngineVMConfiguration.canonicalKernelFilename else {
            throw EngineManifestVerificationError.nonCanonicalArtifactFilename(
                component: "artifacts.vmlinuz",
                expected: EngineVMConfiguration.canonicalKernelFilename,
                actual: artifacts.vmlinuz.filename
            )
        }
        guard artifacts.initrd.filename == EngineVMConfiguration.canonicalInitrdFilename else {
            throw EngineManifestVerificationError.nonCanonicalArtifactFilename(
                component: "artifacts.initrd",
                expected: EngineVMConfiguration.canonicalInitrdFilename,
                actual: artifacts.initrd.filename
            )
        }
        guard artifacts.rootfs.filename == EngineVMConfiguration.canonicalRootfsFilename else {
            throw EngineManifestVerificationError.nonCanonicalArtifactFilename(
                component: "artifacts.rootfs",
                expected: EngineVMConfiguration.canonicalRootfsFilename,
                actual: artifacts.rootfs.filename
            )
        }

        let cleanDir = directory.standardizedFileURL
        var entries: [(canonicalName: String, expected: EngineArtifactDigest)] = [
            (EngineVMConfiguration.canonicalKernelFilename, artifacts.vmlinuz),
            (EngineVMConfiguration.canonicalInitrdFilename, artifacts.initrd),
            (EngineVMConfiguration.canonicalRootfsFilename, artifacts.rootfs)
        ]
        if includeArchive {
            entries.append((archive.filename, archive))
        }

        for (canonicalName, expected) in entries {
            let fileURL = cleanDir.appendingPathComponent(canonicalName)
            guard FileManager.default.fileExists(atPath: fileURL.path) else {
                throw EngineManifestVerificationError.missingFile(fileURL.path)
            }
            let actual = try Self.computeFileDigest(at: fileURL)
            if actual.sizeBytes != expected.sizeBytes {
                throw EngineManifestVerificationError.sizeMismatch(
                    filename: canonicalName,
                    expected: expected.sizeBytes,
                    actual: actual.sizeBytes
                )
            }
            if actual.sha256.lowercased() != expected.sha256.lowercased() {
                throw EngineManifestVerificationError.sha256Mismatch(
                    filename: canonicalName,
                    expected: expected.sha256,
                    actual: actual.sha256
                )
            }
        }
    }
}

public enum EngineManifestVerificationError: Error, LocalizedError {
    case notHeadlessImage
    case nonCanonicalArtifactFilename(component: String, expected: String, actual: String)
    case missingFile(String)
    case sourceDigestMismatch(expected: String, actual: String)
    case sizeMismatch(filename: String, expected: UInt64, actual: UInt64)
    case sha256Mismatch(filename: String, expected: String, actual: String)

    public var errorDescription: String? {
        switch self {
        case .notHeadlessImage:
            return "Engine manifest is not marked headless=true"
        case .nonCanonicalArtifactFilename(let component, let expected, let actual):
            return "ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: \(component).filename must strictly equal '\(expected)' (got '\(actual)')"
        case .missingFile(let path):
            return "Missing engine artifact at \(path)"
        case .sourceDigestMismatch(let expected, let actual):
            return "Engine sourceDigest mismatch: expected \(expected), got \(actual)"
        case .sizeMismatch(let filename, let expected, let actual):
            return "Size mismatch for \(filename): expected \(expected) bytes, got \(actual) bytes"
        case .sha256Mismatch(let filename, let expected, let actual):
            return "SHA-256 mismatch for \(filename): expected \(expected), got \(actual)"
        }
    }
}
