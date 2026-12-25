import Darwin
import Foundation
@preconcurrency import Virtualization

public struct EngineVMConfiguration: Sendable {
    public static let canonicalKernelFilename: String = "vmlinuz"
    public static let canonicalInitrdFilename: String = "initrd.img"
    public static let canonicalRootfsFilename: String = "rootfs.ext4"

    public static let defaultEngineCPUCount: Int = 4
    public static let defaultEngineMemorySizeMB: UInt64 = 2048
    public static let defaultDataDiskSizeBytes: UInt64 = 8 * 1024 * 1024 * 1024 // 8 GiB APFS sparse file
    public static let defaultEngineKernelCommandLine: String =
        "init=/sbin/engine-init console=hvc0 root=/dev/vda rw noresume swiotlb=512 init_on_alloc=0 init_on_free=0 quiet loglevel=3 ipv6.disable_ipv6=1"

    public var kernelURL: URL
    public var initrdURL: URL
    public var rootfsURL: URL
    public var dataDiskURL: URL?
    public var cpuCount: Int
    public var memorySizeMB: UInt64
    public var enableGraphics: Bool
    public var kernelCommandLine: String

    public init(
        kernelURL: URL,
        initrdURL: URL,
        rootfsURL: URL,
        dataDiskURL: URL? = nil,
        cpuCount: Int = 2,
        memorySizeMB: UInt64 = 512,
        enableGraphics: Bool = true,
        kernelCommandLine: String = "init=/sbin/spike-init console=hvc0 root=/dev/vda rw noresume init_on_alloc=0 init_on_free=0 quiet loglevel=3 ipv6.disable_ipv6=1"
    ) {
        self.kernelURL = kernelURL
        self.initrdURL = initrdURL
        self.rootfsURL = rootfsURL
        self.dataDiskURL = dataDiskURL
        self.cpuCount = cpuCount
        self.memorySizeMB = memorySizeMB
        self.enableGraphics = enableGraphics
        self.kernelCommandLine = kernelCommandLine
    }

    /// Ensures the persistent user data disk file exists as an owner-only (`0600`) APFS sparse image (`8 GiB` default).
    /// Returns `true` ONLY when the file did NOT exist prior to this call and was newly created & `ftruncate`d here
    /// (sole trust source authorizing `gulu.data_disk_format_new=1` in Guest `engine-init`).
    @discardableResult
    public static func ensureSparseDataDiskFile(
        at url: URL,
        sizeBytes: UInt64 = defaultDataDiskSizeBytes
    ) throws -> Bool {
        let standardizedURL = url.standardizedFileURL
        let parentURL = standardizedURL.deletingLastPathComponent()
        if !FileManager.default.fileExists(atPath: parentURL.path) {
            try FileManager.default.createDirectory(
                at: parentURL,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        }

        var st = Darwin.stat()
        if Darwin.lstat(standardizedURL.path, &st) == 0 {
            let fileType = st.st_mode & S_IFMT
            guard fileType != S_IFLNK else {
                throw EngineVMError.invalidDataDisk(
                    "Refusing symbolic link for persistent data disk at \(standardizedURL.path)"
                )
            }
            guard fileType == S_IFREG else {
                throw EngineVMError.invalidDataDisk(
                    "Persistent data disk path is not a regular file: \(standardizedURL.path)"
                )
            }
            guard st.st_size > 0 else {
                throw EngineVMError.invalidDataDisk(
                    "DATA_DISK_CORRUPTED_EMPTY: Existing persistent data disk at \(standardizedURL.path) is 0 bytes; refusing automatic ftruncate/reformat"
                )
            }
            _ = Darwin.chmod(standardizedURL.path, mode_t(0o600))
            return false
        }

        guard errno == ENOENT else {
            throw EngineVMError.invalidDataDisk(
                "lstat failed on persistent data disk \(standardizedURL.path) (errno=\(errno))"
            )
        }

        let prevUmask = Darwin.umask(0o077)
        let fd = Darwin.open(standardizedURL.path, O_CREAT | O_EXCL | O_RDWR, mode_t(0o600))
        let openErr = errno
        _ = Darwin.umask(prevUmask)
        guard fd >= 0 else {
            throw EngineVMError.invalidDataDisk(
                "Failed creating sparse persistent data disk at \(standardizedURL.path) (errno=\(openErr))"
            )
        }
        defer { Darwin.close(fd) }

        guard Darwin.fchmod(fd, mode_t(0o600)) == 0 else {
            let err = errno
            _ = Darwin.unlink(standardizedURL.path)
            throw EngineVMError.invalidDataDisk(
                "fchmod(0600) failed on \(standardizedURL.path) (errno=\(err))"
            )
        }
        guard Darwin.ftruncate(fd, off_t(sizeBytes)) == 0 else {
            let err = errno
            _ = Darwin.unlink(standardizedURL.path)
            throw EngineVMError.invalidDataDisk(
                "ftruncate(\(sizeBytes)) failed on \(standardizedURL.path) (errno=\(err))"
            )
        }
        return true
    }

    /// Clamps requested vCPU count to the host's active logical core count and Virtualization.framework bounds.
    public static func clampedHostCPUCount(_ requested: Int = defaultEngineCPUCount) -> Int {
        let hostCores = max(1, ProcessInfo.processInfo.activeProcessorCount)
        let upperBound = min(hostCores, VZVirtualMachineConfiguration.maximumAllowedCPUCount)
        let lowerBound = VZVirtualMachineConfiguration.minimumAllowedCPUCount
        return max(lowerBound, min(requested, upperBound))
    }

    /// Formal v0.1+ (PRD v1.3) pure headless `gulugulu-engine` configuration (`.build/engine`,
    /// default 4 vCPUs clamped to host, 2048 MB physical ceiling paired with Virtio-Balloon dynamic
    /// reclamation, Zero-NAT `networkDevices = []`, `enableGraphics = false` -> ~200 MB idle footprint).
    public static func defaultEngine(
        baseDirectory: URL,
        engineDirectory: URL? = nil,
        dataDiskURL: URL? = nil,
        cpuCount: Int = defaultEngineCPUCount,
        memorySizeMB: UInt64 = defaultEngineMemorySizeMB,
        enableGraphics: Bool = false
    ) -> EngineVMConfiguration {
        let dir = (engineDirectory ?? baseDirectory.appendingPathComponent(".build/engine", isDirectory: true)).standardizedFileURL
        return EngineVMConfiguration(
            kernelURL: dir.appendingPathComponent(canonicalKernelFilename),
            initrdURL: dir.appendingPathComponent(canonicalInitrdFilename),
            rootfsURL: dir.appendingPathComponent(canonicalRootfsFilename),
            dataDiskURL: dataDiskURL,
            cpuCount: clampedHostCPUCount(cpuCount),
            memorySizeMB: memorySizeMB,
            enableGraphics: enableGraphics,
            kernelCommandLine: defaultEngineKernelCommandLine
        )
    }

    public static func defaultGuestArtifacts(
        baseDirectory: URL,
        memorySizeMB: UInt64 = 512,
        enableGraphics: Bool = true
    ) -> EngineVMConfiguration {
        let guestDir = baseDirectory.appendingPathComponent(".build/guest", isDirectory: true)
        return EngineVMConfiguration(
            kernelURL: guestDir.appendingPathComponent("vmlinuz"),
            initrdURL: guestDir.appendingPathComponent("initrd.img"),
            rootfsURL: guestDir.appendingPathComponent("rootfs.ext4"),
            memorySizeMB: memorySizeMB,
            enableGraphics: enableGraphics
        )
    }

    /// Default configuration for Step 0.3 / GUI dual-Chromium mode (2048 MB ceiling + Virtio-Balloon).
    public static func defaultGUIGuestArtifacts(
        baseDirectory: URL,
        memorySizeMB: UInt64 = 2048
    ) -> EngineVMConfiguration {
        defaultGuestArtifacts(
            baseDirectory: baseDirectory,
            memorySizeMB: memorySizeMB,
            enableGraphics: true
        )
    }
}

public enum EngineVMError: Error, LocalizedError {
    case virtualizationUnsupported
    case missingArtifact(String)
    case invalidDataDisk(String)
    case vmNotInitialized
    case stopFailed(String)
    case missingBalloonDevice
    case missingGraphicsDisplay
    case missingWorkspaceFileSystemDevice(String)

    public var errorDescription: String? {
        switch self {
        case .virtualizationUnsupported:
            return "VZVirtualMachine.isSupported is false on this host"
        case .missingArtifact(let path):
            let hint = path.contains("/engine/") ? "make build-engine" : "make build-guest"
            return "Missing guest image artifact at \(path) (run `\(hint)` first)"
        case .invalidDataDisk(let reason):
            return reason
        case .vmNotInitialized:
            return "VZVirtualMachine has not been initialized"
        case .stopFailed(let reason):
            return reason
        case .missingBalloonDevice:
            return "VZVirtioTraditionalMemoryBalloonDevice is not attached"
        case .missingGraphicsDisplay:
            return "VZVirtioGraphicsDevice primary display scanout is not attached"
        case .missingWorkspaceFileSystemDevice(let tag):
            return "VZVirtioFileSystemDevice(tag: \"\(tag)\") is not attached"
        }
    }
}

/// Manages the shared Linux micro-VM lifecycle, strict zero-NAT hardware posture,
/// serial console log capture, and Virtio traditional memory balloon target control.
@MainActor
public final class EngineVMManager: NSObject, ObservableObject, VZVirtualMachineDelegate {
    public static let workspaceVirtioFSTag: String = WorkspacePathGuard.virtioFSTag

    @Published public private(set) var virtualMachine: VZVirtualMachine?
    @Published public private(set) var stateDescription: String = "stopped"
    @Published public private(set) var configuredCPUCount: Int = 0
    @Published public private(set) var configuredMemorySizeMB: UInt64 = 0
    @Published public private(set) var configuredNetworkDeviceCount: Int = 0
    @Published public private(set) var configuredGraphicsDeviceCount: Int = 0
    @Published public private(set) var configuredMemoryBalloonDeviceCount: Int = 0
    @Published public private(set) var configuredDirectorySharingDeviceCount: Int = 0
    @Published public private(set) var configuredStorageDeviceCount: Int = 0
    @Published public private(set) var configuredDataDiskURL: URL? = nil
    @Published public private(set) var createdNewDataDiskOnBuild: Bool = false
    @Published public private(set) var effectiveKernelCommandLine: String = ""
    @Published public private(set) var targetBalloonMemoryMB: UInt64 = 0
    @Published public private(set) var consoleLines: [String] = []

    public let config: EngineVMConfiguration
    public var simulatedStopErrorReasonForTesting: String? = nil

    private var sharedDirectoriesByKey: [String: VZSharedDirectory] = [:]
    private var consoleOutputReadPipe: Pipe?
    private var consoleInputWritePipe: Pipe?
    private var bootInstant: ContinuousClock.Instant?

    public init(config: EngineVMConfiguration) {
        self.config = config
        self.targetBalloonMemoryMB = config.memorySizeMB
        super.init()
    }

    public func buildVirtualMachine() throws -> VZVirtualMachine {
        guard VZVirtualMachine.isSupported else {
            throw EngineVMError.virtualizationUnsupported
        }

        for url in [config.kernelURL, config.initrdURL, config.rootfsURL] {
            guard FileManager.default.fileExists(atPath: url.path) else {
                throw EngineVMError.missingArtifact(url.path)
            }
        }

        let vzConfig = VZVirtualMachineConfiguration()
        vzConfig.cpuCount = EngineVMConfiguration.clampedHostCPUCount(config.cpuCount)
        self.configuredCPUCount = vzConfig.cpuCount

        let requestedBytes = config.memorySizeMB * 1024 * 1024
        vzConfig.memorySize = max(
            VZVirtualMachineConfiguration.minimumAllowedMemorySize,
            min(requestedBytes, VZVirtualMachineConfiguration.maximumAllowedMemorySize)
        )
        self.configuredMemorySizeMB = vzConfig.memorySize / (1024 * 1024)

        // Virtio block rootfs (/dev/vda) + optional persistent user data disk (/dev/vdb).
        // P0-02 Host-Trusted Format Authorization: resolve/create `dataDiskURL` BEFORE setting kernel cmdline
        // so `gulu.data_disk_format_new=1` is passed ONLY when `dataDiskURL` did NOT exist prior to this boot.
        let diskAttachment = try VZDiskImageStorageDeviceAttachment(
            url: config.rootfsURL,
            readOnly: false
        )
        var storageDevices: [VZStorageDeviceConfiguration] = [
            VZVirtioBlockDeviceConfiguration(attachment: diskAttachment)
        ]
        var createdNewDataDisk = false
        if let rawDataDiskURL = config.dataDiskURL {
            let cleanDataDiskURL = rawDataDiskURL.standardizedFileURL
            createdNewDataDisk = try EngineVMConfiguration.ensureSparseDataDiskFile(at: cleanDataDiskURL)
            do {
                let dataDiskAttachment = try VZDiskImageStorageDeviceAttachment(
                    url: cleanDataDiskURL,
                    readOnly: false
                )
                storageDevices.append(VZVirtioBlockDeviceConfiguration(attachment: dataDiskAttachment))
                self.configuredDataDiskURL = cleanDataDiskURL
            } catch {
                if createdNewDataDisk {
                    _ = Darwin.unlink(cleanDataDiskURL.path)
                }
                throw error
            }
        } else {
            self.configuredDataDiskURL = nil
        }
        self.createdNewDataDiskOnBuild = createdNewDataDisk
        vzConfig.storageDevices = storageDevices
        self.configuredStorageDeviceCount = vzConfig.storageDevices.count

        var cmdlineTokens = config.kernelCommandLine
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
            .filter { !$0.hasPrefix("gulu.data_disk_format_new=") }
        if config.dataDiskURL != nil {
            cmdlineTokens.append(
                createdNewDataDisk ? "gulu.data_disk_format_new=1" : "gulu.data_disk_format_new=0"
            )
        }
        let resolvedCmdline = cmdlineTokens.joined(separator: " ")
        self.effectiveKernelCommandLine = resolvedCmdline

        let bootLoader = VZLinuxBootLoader(kernelURL: config.kernelURL)
        bootLoader.initialRamdiskURL = config.initrdURL
        bootLoader.commandLine = resolvedCmdline
        vzConfig.bootLoader = bootLoader

        // Core security baseline: ZERO network devices (no NAT, no bridged NIC)
        vzConfig.networkDevices = []
        self.configuredNetworkDeviceCount = vzConfig.networkDevices.count

        // Serial console capture pipe (hvc0)
        let outPipe = Pipe()
        let inPipe = Pipe()
        self.consoleOutputReadPipe = outPipe
        self.consoleInputWritePipe = inPipe

        let serialPort = VZVirtioConsoleDeviceSerialPortConfiguration()
        serialPort.attachment = VZFileHandleSerialPortAttachment(
            fileHandleForReading: inPipe.fileHandleForReading,
            fileHandleForWriting: outPipe.fileHandleForWriting
        )
        vzConfig.serialPorts = [serialPort]
        installConsoleReader(pipe: outPipe)

        // Virtio socket bus (sole host <-> guest communication channel)
        vzConfig.socketDevices = [VZVirtioSocketDeviceConfiguration()]

        // Virtio entropy for fast kernel & TLS RNG initialization
        vzConfig.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]

        // Virtio traditional memory balloon for dynamic host RAM reclamation
        vzConfig.memoryBalloonDevices = [VZVirtioTraditionalMemoryBalloonDeviceConfiguration()]
        self.configuredMemoryBalloonDeviceCount = vzConfig.memoryBalloonDevices.count

        // Single VirtioFS workspace sharing device (`tag: "gulugulu-ws"`) backed by `VZMultipleDirectoryShare`
        // so per-cage authorized host directories can be dynamically added/removed at runtime without rebooting the VM.
        try VZVirtioFileSystemDeviceConfiguration.validateTag(Self.workspaceVirtioFSTag)
        let workspaceFSConfig = VZVirtioFileSystemDeviceConfiguration(tag: Self.workspaceVirtioFSTag)
        workspaceFSConfig.share = VZMultipleDirectoryShare(directories: self.sharedDirectoriesByKey)
        vzConfig.directorySharingDevices = [workspaceFSConfig]
        self.configuredDirectorySharingDeviceCount = vzConfig.directorySharingDevices.count

        // Headless by default in v1.3 (`enableGraphics = false`); optional Virtio-GPU + input peripherals
        // are attached only for legacy Step 0.3 Spike GUI regression tests.
        if config.enableGraphics {
            let gpu = VZVirtioGraphicsDeviceConfiguration()
            gpu.scanouts = [
                VZVirtioGraphicsScanoutConfiguration(widthInPixels: 1920, heightInPixels: 1200)
            ]
            vzConfig.graphicsDevices = [gpu]
            vzConfig.keyboards = [VZUSBKeyboardConfiguration()]
            vzConfig.pointingDevices = [VZUSBScreenCoordinatePointingDeviceConfiguration()]
        } else {
            vzConfig.graphicsDevices = []
            vzConfig.keyboards = []
            vzConfig.pointingDevices = []
        }
        self.configuredGraphicsDeviceCount = vzConfig.graphicsDevices.count

        try vzConfig.validate()

        let vm = VZVirtualMachine(configuration: vzConfig, queue: .main)
        vm.delegate = self
        self.virtualMachine = vm
        self.targetBalloonMemoryMB = vzConfig.memorySize / (1024 * 1024)
        self.stateDescription = "ready"
        return vm
    }

    @discardableResult
    public func start() async throws -> ContinuousClock.Instant {
        let vm: VZVirtualMachine
        if let existing = self.virtualMachine {
            vm = existing
        } else {
            vm = try buildVirtualMachine()
        }

        let startInstant = ContinuousClock.now
        self.bootInstant = startInstant
        self.stateDescription = "starting"

        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            vm.start { result in
                continuation.resume(with: result)
            }
        }

        self.stateDescription = "running"
        return startInstant
    }

    public func setBalloonTargetMemory(megabytes: UInt64) throws {
        guard let vm = self.virtualMachine else {
            throw EngineVMError.vmNotInitialized
        }
        guard let balloon = vm.memoryBalloonDevices
            .compactMap({ $0 as? VZVirtioTraditionalMemoryBalloonDevice })
            .first
        else {
            throw EngineVMError.missingBalloonDevice
        }

        let clampedMB = max(128, min(megabytes, configuredMemorySizeMB > 0 ? configuredMemorySizeMB : config.memorySizeMB))
        balloon.targetVirtualMachineMemorySize = clampedMB * 1024 * 1024
        self.targetBalloonMemoryMB = clampedMB
    }

    public func reconfigurePrimaryDisplay(widthInPixels: Int, heightInPixels: Int) throws {
        guard let vm = self.virtualMachine else {
            throw EngineVMError.vmNotInitialized
        }
        guard let display = vm.graphicsDevices.first?.displays.first else {
            throw EngineVMError.missingGraphicsDisplay
        }
        try display.reconfigure(sizeInPixels: CGSize(width: widthInPixels, height: heightInPixels))
    }

    public func currentBalloonTargetMemoryMB() -> UInt64? {
        guard let vm = self.virtualMachine,
              let balloon = vm.memoryBalloonDevices
                .compactMap({ $0 as? VZVirtioTraditionalMemoryBalloonDevice })
                .first
        else {
            return nil
        }
        return balloon.targetVirtualMachineMemorySize / (1024 * 1024)
    }

    // MARK: - Dynamic VirtioFS (`gulugulu-ws`) Share Management

    public func setInitialSharedDirectories(_ entries: [String: (url: URL, readOnly: Bool)]) throws {
        var next: [String: VZSharedDirectory] = [:]
        for (key, spec) in entries {
            try VZMultipleDirectoryShare.validateName(key)
            next[key] = VZSharedDirectory(url: spec.url, readOnly: spec.readOnly)
        }
        self.sharedDirectoriesByKey = next
        if self.virtualMachine != nil {
            try syncVirtioFileSystemShare()
        }
    }

    public func upsertSharedDirectory(shareKey: String, directoryURL: URL, readOnly: Bool) throws {
        try VZMultipleDirectoryShare.validateName(shareKey)
        self.sharedDirectoriesByKey[shareKey] = VZSharedDirectory(url: directoryURL, readOnly: readOnly)
        if self.virtualMachine != nil {
            try syncVirtioFileSystemShare()
        }
    }

    public func removeSharedDirectory(shareKey: String) throws {
        guard self.sharedDirectoriesByKey.removeValue(forKey: shareKey) != nil else {
            return
        }
        if self.virtualMachine != nil {
            try syncVirtioFileSystemShare()
        }
    }

    public func removeSharedDirectories(matching keys: Set<String>) throws {
        var changed = false
        for k in keys {
            if self.sharedDirectoriesByKey.removeValue(forKey: k) != nil {
                changed = true
            }
        }
        if changed && self.virtualMachine != nil {
            try syncVirtioFileSystemShare()
        }
    }

    public func activeSharedDirectoryKeys() -> [String] {
        self.sharedDirectoriesByKey.keys.sorted()
    }

    private func syncVirtioFileSystemShare() throws {
        guard let vm = self.virtualMachine else {
            throw EngineVMError.vmNotInitialized
        }
        guard let fsDevice = vm.directorySharingDevices
            .compactMap({ $0 as? VZVirtioFileSystemDevice })
            .first(where: { $0.tag == Self.workspaceVirtioFSTag })
        else {
            throw EngineVMError.missingWorkspaceFileSystemDevice(Self.workspaceVirtioFSTag)
        }
        fsDevice.share = VZMultipleDirectoryShare(directories: self.sharedDirectoriesByKey)
    }

    public func appendConsoleLine(_ line: String) {
        consoleLines.append(line)
        if consoleLines.count > 500 {
            consoleLines.removeFirst(consoleLines.count - 500)
        }
    }

    private static func describeVZState(_ state: VZVirtualMachine.State) -> String {
        switch state {
        case .stopped:
            return "stopped"
        case .running:
            return "running"
        case .paused:
            return "paused"
        case .error:
            return "error"
        case .starting:
            return "starting"
        case .pausing:
            return "pausing"
        case .resuming:
            return "resuming"
        case .stopping:
            return "stopping"
        case .saving:
            return "saving"
        case .restoring:
            return "restoring"
        @unknown default:
            return "state(\(state.rawValue))"
        }
    }

    public func stop(timeoutSeconds: Double = 10.0) async throws {
        if let injectedStopErr = simulatedStopErrorReasonForTesting,
           !injectedStopErr.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if let vm = self.virtualMachine {
                self.stateDescription = Self.describeVZState(vm.state)
            }
            throw EngineVMError.stopFailed("ENGINE_VM_STOP_FAILED: \(injectedStopErr)")
        }

        guard let vm = self.virtualMachine else {
            self.stateDescription = "stopped"
            return
        }

        if vm.state != .stopped {
            if vm.canRequestStop {
                _ = try? vm.requestStop()
            }

            let waitMs = Int64(max(100.0, timeoutSeconds * 1000.0))
            let waitDeadline = ContinuousClock.now + .milliseconds(waitMs)
            while vm.state != .stopped && !vm.canStop && ContinuousClock.now < waitDeadline {
                try? await Task.sleep(for: .milliseconds(25))
            }

            if vm.state != .stopped {
                guard vm.canStop else {
                    let realState = Self.describeVZState(vm.state)
                    self.stateDescription = realState
                    throw EngineVMError.stopFailed(
                        "ENGINE_VM_STOP_FAILED: VZVirtualMachine cannot be stopped while in state '\(realState)'"
                    )
                }

                final class StopContinuationGate: @unchecked Sendable {
                    private let lock = NSLock()
                    private var claimed = false
                    func tryClaim() -> Bool {
                        lock.lock()
                        defer { lock.unlock() }
                        if claimed { return false }
                        claimed = true
                        return true
                    }
                }
                let gate = StopContinuationGate()

                do {
                    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                        let timeoutTask = Task {
                            try? await Task.sleep(for: .milliseconds(waitMs))
                            if gate.tryClaim() {
                                continuation.resume(
                                    throwing: EngineVMError.stopFailed(
                                        "ENGINE_VM_STOP_TIMEOUT: VZVirtualMachine.stop timed out after \(timeoutSeconds)s"
                                    )
                                )
                            }
                        }
                        vm.stop { error in
                            timeoutTask.cancel()
                            guard gate.tryClaim() else { return }
                            if let error {
                                continuation.resume(
                                    throwing: EngineVMError.stopFailed(
                                        "ENGINE_VM_STOP_FAILED: \(error.localizedDescription)"
                                    )
                                )
                            } else {
                                continuation.resume(returning: ())
                            }
                        }
                    }
                } catch {
                    self.stateDescription = Self.describeVZState(vm.state)
                    throw error
                }
            }
        }

        guard vm.state == .stopped else {
            let realState = Self.describeVZState(vm.state)
            self.stateDescription = realState
            throw EngineVMError.stopFailed(
                "ENGINE_VM_STOP_FAILED: VZVirtualMachine remained in state '\(realState)' after stop()"
            )
        }

        cleanupPipes()
        self.virtualMachine = nil
        self.stateDescription = "stopped"
    }

    private func cleanupPipes() {
        consoleOutputReadPipe?.fileHandleForReading.readabilityHandler = nil
        consoleOutputReadPipe = nil
        consoleInputWritePipe = nil
    }

    private func installConsoleReader(pipe: Pipe) {
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let chunk = String(data: data, encoding: .utf8) else {
                return
            }
            let lines = chunk
                .split(whereSeparator: \.isNewline)
                .map { String($0) }
                .filter { !$0.isEmpty }
            guard !lines.isEmpty else { return }
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.consoleLines.append(contentsOf: lines)
                if self.consoleLines.count > 500 {
                    self.consoleLines.removeFirst(self.consoleLines.count - 500)
                }
            }
        }
    }

    // MARK: - VZVirtualMachineDelegate

    nonisolated public func guestDidStop(_ virtualMachine: VZVirtualMachine) {
        Task { @MainActor [weak self] in
            self?.cleanupPipes()
            self?.stateDescription = "stopped"
        }
    }

    nonisolated public func virtualMachine(_ virtualMachine: VZVirtualMachine, didStopWithError error: any Error) {
        Task { @MainActor [weak self] in
            self?.cleanupPipes()
            self?.stateDescription = "error: \(error.localizedDescription)"
        }
    }
}
