import Darwin
import Foundation
@preconcurrency import Virtualization

public enum WorkspacePathGuardError: Error, LocalizedError, Equatable {
    case invalidCageID(String)
    case invalidMountName(String)
    case emptyHostPath
    case relativeHostPath(String)
    case pathDoesNotExist(String)
    case pathIsNotDirectory(String)
    case forbiddenHostPath(requestedPath: String, canonicalPath: String, reason: String)
    case invalidShareKey(String)

    public var errorDescription: String? {
        switch self {
        case .invalidCageID(let cid):
            return "Invalid cage_id '\(cid)' (must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$)"
        case .invalidMountName(let name):
            return "Invalid workspace mount_name '\(name)' (must be a single safe directory name matching ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ without '/' or '..')"
        case .emptyHostPath:
            return "Workspace host_path must not be empty"
        case .relativeHostPath(let raw):
            return "Workspace host_path '\(raw)' must be an absolute path"
        case .pathDoesNotExist(let path):
            return "Workspace host_path does not exist: \(path)"
        case .pathIsNotDirectory(let path):
            return "Workspace host_path is not a directory: \(path)"
        case .forbiddenHostPath(let requested, let canonical, let reason):
            return "Security guardrail blocked workspace mount '\(requested)' (canonical '\(canonical)'): \(reason)"
        case .invalidShareKey(let key):
            return "Generated VirtioFS share key '\(key)' failed VZMultipleDirectoryShare.validateName"
        }
    }
}

public struct CageWorkspaceMountEntry: Sendable, Codable, Equatable {
    public let cage_id: String
    public let mount_name: String
    public let share_key: String
    public let host_path: String
    public let guest_path: String
    public let read_only: Bool
    public var guest_mounted: Bool

    public init(
        cageID: String,
        mountName: String,
        shareKey: String,
        hostPath: String,
        guestPath: String,
        readOnly: Bool,
        guestMounted: Bool = false
    ) {
        self.cage_id = cageID
        self.mount_name = mountName
        self.share_key = shareKey
        self.host_path = hostPath
        self.guest_path = guestPath
        self.read_only = readOnly
        self.guest_mounted = guestMounted
    }
}

/// Validates and canonicalizes macOS host workspace paths before admitting them into
/// `Virtualization.framework` (`VZVirtioFileSystemDevice` / `VZMultipleDirectoryShare`).
///
/// Strict security invariant:
/// - Never allows `/` or `/Users` or any user's `$HOME` root directory;
/// - Never allows sensitive macOS system trees (`/System`, `/etc`, `/private`, `/var`, `/Library`, `/Applications`, `/Volumes`, `/dev`, `/cores`, `/bin`, `/sbin`, `/usr`, `/opt`);
/// - Never allows sensitive `$HOME` credential/privacy subtrees (`~/.ssh`, `~/Library`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.config/gcloud`, `~/.gemini`, `~/.docker`, `~/.netrc`, `~/.npmrc`).
/// - Allows explicitly authorized project directories inside `$HOME` (e.g. `~/Projects/my-app`) or safe temporary project workspaces (`/tmp/...` -> `/private/tmp/...`, `$TMPDIR/...`).
public enum WorkspacePathGuard {
    public static let virtioFSTag = "gulugulu-ws"

    private static let identifierRegex = try! NSRegularExpression(
        pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"
    )

    public static func validateCageID(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
        guard !trimmed.isEmpty,
              identifierRegex.firstMatch(in: trimmed, options: [], range: range) != nil
        else {
            throw WorkspacePathGuardError.invalidCageID(raw)
        }
        return trimmed
    }

    public static func validateMountName(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
        guard !trimmed.isEmpty,
              trimmed != ".",
              trimmed != "..",
              !trimmed.contains("/"),
              !trimmed.contains("\\"),
              identifierRegex.firstMatch(in: trimmed, options: [], range: range) != nil
        else {
            throw WorkspacePathGuardError.invalidMountName(raw)
        }
        return trimmed
    }

    /// Encodes `(cage_id, mount_name)` into a unique, non-reused single-level VirtioFS share key
    /// accepted by `VZMultipleDirectoryShare.validateName(_:)`.
    /// Appends a fresh 8-hex generation tag (`genID`) so removing and later re-mounting the same
    /// `(cage_id, mount_name)` never hits a stale negative/unlinked FUSE dentry cache in Linux `virtiofs`.
    public static func makeShareKey(
        cageID: String,
        mountName: String,
        generationTag: String? = nil
    ) throws -> String {
        let validCageID = try validateCageID(cageID)
        let validMountName = try validateMountName(mountName)
        let escapedCage = validCageID.replacingOccurrences(of: "_", with: "_u")
        let escapedMount = validMountName.replacingOccurrences(of: "_", with: "_u")
        let gen = generationTag ?? String(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(8))
        let candidate = "cage__\(escapedCage)__\(escapedMount)__\(gen)"
        do {
            try VZMultipleDirectoryShare.validateName(candidate)
        } catch {
            throw WorkspacePathGuardError.invalidShareKey("\(candidate) (\(error.localizedDescription))")
        }
        return candidate
    }

    public static func guestWorkspacePath(mountName: String) throws -> String {
        let validMountName = try validateMountName(mountName)
        return "/workspace/\(validMountName)"
    }

    /// Resolves symlinks (`resolvingSymlinksInPath`), verifies directory existence,
    /// and enforces host privacy & system root guardrails.
    public static func validateAndCanonicalizeHostDirectory(
        _ rawHostPath: String,
        homeDirectoryOverride: String? = nil
    ) throws -> URL {
        let trimmed = rawHostPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw WorkspacePathGuardError.emptyHostPath
        }

        let expanded: String
        if trimmed == "~" || trimmed.hasPrefix("~/") {
            let baseHome = homeDirectoryOverride ?? Self.currentUserHomePath()
            if trimmed == "~" {
                expanded = baseHome
            } else {
                expanded = (baseHome as NSString).appendingPathComponent(String(trimmed.dropFirst(2)))
            }
        } else {
            expanded = trimmed
        }

        guard expanded.hasPrefix("/") else {
            throw WorkspacePathGuardError.relativeHostPath(rawHostPath)
        }

        var isDirObj: ObjCBool = false
        guard FileManager.default.fileExists(atPath: expanded, isDirectory: &isDirObj) else {
            throw WorkspacePathGuardError.pathDoesNotExist(expanded)
        }

        let canonicalURL = URL(fileURLWithPath: expanded).resolvingSymlinksInPath().standardizedFileURL
        let canonicalPath = Self.normalizeCleanPath(canonicalURL.path)

        var canonicalIsDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: canonicalPath, isDirectory: &canonicalIsDir) else {
            throw WorkspacePathGuardError.pathDoesNotExist(canonicalPath)
        }
        guard canonicalIsDir.boolValue else {
            throw WorkspacePathGuardError.pathIsNotDirectory(canonicalPath)
        }

        try enforceForbiddenPathRules(
            requestedPath: rawHostPath,
            canonicalPath: canonicalPath,
            homeDirectoryOverride: homeDirectoryOverride
        )

        return URL(fileURLWithPath: canonicalPath, isDirectory: true)
    }

    private static func currentUserHomePath() -> String {
        if let pw = getpwuid(getuid()), let dirPtr = pw.pointee.pw_dir {
            let s = String(cString: dirPtr)
            if !s.isEmpty {
                return s
            }
        }
        return FileManager.default.homeDirectoryForCurrentUser.path
    }

    private static func normalizeCleanPath(_ path: String) -> String {
        if path == "/" {
            return "/"
        }
        var cleaned = (path as NSString).standardizingPath
        while cleaned.count > 1 && cleaned.hasSuffix("/") {
            cleaned.removeLast()
        }
        return cleaned.isEmpty ? "/" : cleaned
    }

    private static func isSameOrSubpath(_ candidate: String, of root: String) -> Bool {
        if root == "/" {
            return true
        }
        return candidate == root || candidate.hasPrefix(root + "/")
    }

    private static func enforceForbiddenPathRules(
        requestedPath: String,
        canonicalPath: String,
        homeDirectoryOverride: String?
    ) throws {
        // 1. Exact root / top-level container directories that must NEVER be shared wholesale
        let exactForbiddenRoots: [(path: String, reason: String)] = [
            ("/", "mounting filesystem root '/' is strictly forbidden"),
            ("/Users", "mounting '/Users' parent directory is strictly forbidden"),
            ("/private", "mounting '/private' root directory is strictly forbidden"),
            ("/private/tmp", "mounting entire '/tmp' ('/private/tmp') root directory is strictly forbidden (mount a specific project subdirectory instead)"),
            ("/tmp", "mounting entire '/tmp' root directory is strictly forbidden"),
            ("/var", "mounting '/var' root directory is strictly forbidden"),
            ("/private/var", "mounting '/private/var' root directory is strictly forbidden"),
            ("/private/var/folders", "mounting '/private/var/folders' parent directory is strictly forbidden")
        ]
        for rule in exactForbiddenRoots where canonicalPath == rule.path {
            throw WorkspacePathGuardError.forbiddenHostPath(
                requestedPath: requestedPath,
                canonicalPath: canonicalPath,
                reason: rule.reason
            )
        }

        // Also forbid mounting the exact root of $TMPDIR itself (subdirectories inside $TMPDIR are allowed)
        let rawTmpDir = NSTemporaryDirectory()
        if !rawTmpDir.isEmpty {
            let canonicalTmpRoot = normalizeCleanPath(
                URL(fileURLWithPath: rawTmpDir).resolvingSymlinksInPath().standardizedFileURL.path
            )
            if canonicalPath == canonicalTmpRoot {
                throw WorkspacePathGuardError.forbiddenHostPath(
                    requestedPath: requestedPath,
                    canonicalPath: canonicalPath,
                    reason: "mounting entire temporary root '\(canonicalTmpRoot)' is strictly forbidden (mount a specific project subdirectory instead)"
                )
            }
        }

        // 2. macOS system & credential trees forbidden both as exact paths AND any subpath
        let forbiddenSystemSubtrees: [(prefix: String, reason: String)] = [
            ("/System", "macOS '/System' hierarchy is strictly forbidden"),
            ("/etc", "system configuration '/etc' is strictly forbidden"),
            ("/private/etc", "system configuration '/private/etc' is strictly forbidden"),
            ("/Library", "system '/Library' hierarchy is strictly forbidden"),
            ("/Applications", "'/Applications' bundle directory is strictly forbidden"),
            ("/Volumes", "'/Volumes' mount hierarchy is strictly forbidden"),
            ("/Network", "'/Network' hierarchy is strictly forbidden"),
            ("/dev", "device nodes '/dev' are strictly forbidden"),
            ("/cores", "'/cores' dump directory is strictly forbidden"),
            ("/bin", "system binaries '/bin' are strictly forbidden"),
            ("/sbin", "system binaries '/sbin' are strictly forbidden"),
            ("/usr", "system '/usr' hierarchy is strictly forbidden"),
            ("/opt", "host '/opt' hierarchy is strictly forbidden"),
            ("/private/var/db", "macOS system database '/private/var/db' is strictly forbidden"),
            ("/private/var/root", "root home '/private/var/root' is strictly forbidden"),
            ("/private/var/run", "host runtime sockets '/private/var/run' are strictly forbidden"),
            ("/private/var/vm", "macOS swap/VM directory '/private/var/vm' is strictly forbidden")
        ]
        for rule in forbiddenSystemSubtrees where isSameOrSubpath(canonicalPath, of: rule.prefix) {
            throw WorkspacePathGuardError.forbiddenHostPath(
                requestedPath: requestedPath,
                canonicalPath: canonicalPath,
                reason: rule.reason
            )
        }

        // Forbid `/private/var` except explicitly safe ephemeral project subdirectories under `/private/var/folders/...`
        if isSameOrSubpath(canonicalPath, of: "/private/var") {
            let isSafeVarFoldersSubdir =
                canonicalPath.hasPrefix("/private/var/folders/")
                && canonicalPath.split(separator: "/").count >= 6
            if !isSafeVarFoldersSubdir {
                throw WorkspacePathGuardError.forbiddenHostPath(
                    requestedPath: requestedPath,
                    canonicalPath: canonicalPath,
                    reason: "mounting macOS '/private/var' system state is strictly forbidden"
                )
            }
        }

        // 3. User home directory & sensitive dotfile / Keychain / Library subtrees
        var candidateHomes: Set<String> = []
        let rawHome = homeDirectoryOverride ?? currentUserHomePath()
        if !rawHome.isEmpty {
            candidateHomes.insert(normalizeCleanPath(rawHome))
            let resolvedHome = URL(fileURLWithPath: rawHome).resolvingSymlinksInPath().standardizedFileURL.path
            candidateHomes.insert(normalizeCleanPath(resolvedHome))
        }
        if let envHome = ProcessInfo.processInfo.environment["HOME"], !envHome.isEmpty {
            candidateHomes.insert(normalizeCleanPath(envHome))
            let resolvedEnvHome = URL(fileURLWithPath: envHome).resolvingSymlinksInPath().standardizedFileURL.path
            candidateHomes.insert(normalizeCleanPath(resolvedEnvHome))
        }
        // Also protect any `/Users/<username>` top-level home directory even if invoked for another user path
        let pathComponents = canonicalPath.split(separator: "/").map(String.init)
        if pathComponents.count >= 2 && pathComponents[0] == "Users" {
            let userRoot = "/Users/\(pathComponents[1])"
            if pathComponents[1] == "Shared" && pathComponents.count == 2 {
                throw WorkspacePathGuardError.forbiddenHostPath(
                    requestedPath: requestedPath,
                    canonicalPath: canonicalPath,
                    reason: "mounting '/Users/Shared' root directory is strictly forbidden"
                )
            }
            if pathComponents[1] != "Shared" {
                candidateHomes.insert(userRoot)
            }
        }

        let sensitiveHomeSubdirs: [(rel: String, label: String)] = [
            (".ssh", "$HOME/.ssh SSH private keys & config"),
            ("Library", "$HOME/Library macOS Keychain, Cookies & Application Support"),
            (".gnupg", "$HOME/.gnupg GPG keys"),
            (".aws", "$HOME/.aws cloud credentials"),
            (".kube", "$HOME/.kube cluster credentials"),
            (".config/gcloud", "$HOME/.config/gcloud Google Cloud credentials"),
            (".gemini", "$HOME/.gemini host AI CLI credentials"),
            (".claude", "$HOME/.claude host AI CLI credentials"),
            (".docker", "$HOME/.docker credentials"),
            (".Trash", "$HOME/.Trash")
        ]

        for homeRoot in candidateHomes where homeRoot != "/" {
            if canonicalPath == homeRoot {
                throw WorkspacePathGuardError.forbiddenHostPath(
                    requestedPath: requestedPath,
                    canonicalPath: canonicalPath,
                    reason: "mounting user home directory '\(homeRoot)' ($HOME) is strictly forbidden; authorize a specific project subfolder instead"
                )
            }
            for item in sensitiveHomeSubdirs {
                let forbiddenSub = normalizeCleanPath((homeRoot as NSString).appendingPathComponent(item.rel))
                if isSameOrSubpath(canonicalPath, of: forbiddenSub) {
                    throw WorkspacePathGuardError.forbiddenHostPath(
                        requestedPath: requestedPath,
                        canonicalPath: canonicalPath,
                        reason: "mounting sensitive privacy/credential directory '\(item.label)' is strictly forbidden"
                    )
                }
            }
        }
    }
}
