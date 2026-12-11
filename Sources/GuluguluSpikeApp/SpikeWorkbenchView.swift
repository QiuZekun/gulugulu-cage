import AppKit
import Foundation
import GuluguluCore
import SwiftUI
@preconcurrency import Virtualization

@MainActor
final class RetinaAwareVirtualMachineView: VZVirtualMachineView {
    var onBackingScaleChange: ((Double) -> Void)?
    /// Fired when the view's pixel dimensions change so the guest Wayland compositor can also
    /// synchronously verify/apply the exact arbitrary aspect-ratio DRM mode (zero left/right black bars).
    var onViewportPixelSizeChange: ((Int, Int) -> Void)?
    private var lastReportedScale: Double = 0.0
    private var lastReportedPixelSize: (Int, Int) = (0, 0)

    /// Intercepts macOS AppKit `performKeyEquivalent` while this `VZVirtualMachineView` is the
    /// active first responder:
    /// - Blocks accidental `Cmd+Q` / `Cmd+H` / `Cmd+M` from terminating or hiding the entire host
    ///   Gulugulu Cage app while typing inside the guest Chromium browser;
    /// - Routes `Cmd+C/V/X/A/Z/Shift+Z/T/W/R/L/F/N/+/-/0` and `Cmd+Left/Right` / `Cmd+[/]` directly
    ///   into `VZVirtualMachineView` (`capturesSystemKeys = true`) -> USB HID `Super` -> Sway XKB
    ///   (`ctrl:swap_lwin_lctl,ctrl:swap_rwin_rctl`) -> Chromium standard browser shortcuts.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard window?.firstResponder === self, virtualMachine != nil else {
            return super.performKeyEquivalent(with: event)
        }
        let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if mods.contains(.command), let chars = event.charactersIgnoringModifiers?.lowercased() {
            // Swallow Cmd+Q / Cmd+W / Cmd+H / Cmd+M from macOS menu equivalents:
            // - For Cmd+Q / Cmd+H / Cmd+M, swallow completely so neither macOS host window nor
            //   guest Sway/Chromium exits unexpectedly.
            if chars == "q" || chars == "h" || chars == "m" {
                return true
            }
            // - Forward Cmd+W/T/R/L/C/V/X/A/Z/F/N/+/-/0/[ / ] directly to VZVirtualMachineView's
            //   keyDown handler rather than letting AppKit's File -> Close Window menu kill the host NSWindow!
            self.keyDown(with: event)
            return true
        }
        // Also support physical Option+Space (`Alt+space`) as an in-window IME toggle shortcut
        // without AppKit inserting a non-breaking space or menu equivalent.
        if mods.contains(.option), !mods.contains(.command), event.keyCode == 49 {
            self.keyDown(with: event)
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(
            self,
            name: NSWindow.didChangeScreenNotification,
            object: nil
        )
        if let win = window {
            NotificationCenter.default.addObserver(
                self,
                selector: #selector(handleWindowScreenChange(_:)),
                name: NSWindow.didChangeScreenNotification,
                object: win
            )
            reportCurrentScaleIfNeeded()
            reportViewportPixelSizeIfNeeded()
        }
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        reportViewportPixelSizeIfNeeded()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        reportCurrentScaleIfNeeded()
        reportViewportPixelSizeIfNeeded()
    }

    @objc private func handleWindowScreenChange(_ notification: Notification) {
        reportCurrentScaleIfNeeded()
        reportViewportPixelSizeIfNeeded()
    }

    private func currentBackingScale() -> Double {
        let rawScale = window?.screen?.backingScaleFactor
            ?? window?.backingScaleFactor
            ?? NSScreen.main?.backingScaleFactor
            ?? 2.0
        return Double(max(1.0, rawScale))
    }

    private func reportCurrentScaleIfNeeded() {
        let scale = currentBackingScale()
        if abs(scale - lastReportedScale) > 0.01 {
            lastReportedScale = scale
            onBackingScaleChange?(scale)
        }
    }

    private func reportViewportPixelSizeIfNeeded() {
        let scale = currentBackingScale()
        let pxW = Int(round(Double(bounds.width) * scale))
        let pxH = Int(round(Double(bounds.height) * scale))
        guard pxW >= 320, pxH >= 240 else { return }
        if pxW != lastReportedPixelSize.0 || pxH != lastReportedPixelSize.1 {
            lastReportedPixelSize = (pxW, pxH)
            onViewportPixelSizeChange?(pxW, pxH)
        }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }
}

@MainActor
public struct VirtualMachineContainerView: NSViewRepresentable {
    public let virtualMachine: VZVirtualMachine?
    public var onBackingScaleChange: ((Double) -> Void)?
    public var onViewportPixelSizeChange: ((Int, Int) -> Void)?

    public init(
        virtualMachine: VZVirtualMachine?,
        onBackingScaleChange: ((Double) -> Void)? = nil,
        onViewportPixelSizeChange: ((Int, Int) -> Void)? = nil
    ) {
        self.virtualMachine = virtualMachine
        self.onBackingScaleChange = onBackingScaleChange
        self.onViewportPixelSizeChange = onViewportPixelSizeChange
    }

    public func makeNSView(context: Context) -> VZVirtualMachineView {
        let view = RetinaAwareVirtualMachineView()
        view.capturesSystemKeys = true
        view.automaticallyReconfiguresDisplay = true
        view.onBackingScaleChange = onBackingScaleChange
        view.onViewportPixelSizeChange = onViewportPixelSizeChange
        view.virtualMachine = virtualMachine
        return view
    }

    public func updateNSView(_ nsView: VZVirtualMachineView, context: Context) {
        if let retinaView = nsView as? RetinaAwareVirtualMachineView {
            retinaView.onBackingScaleChange = onBackingScaleChange
            retinaView.onViewportPixelSizeChange = onViewportPixelSizeChange
        }
        if nsView.virtualMachine !== virtualMachine {
            nsView.virtualMachine = virtualMachine
            if virtualMachine != nil {
                nsView.window?.makeFirstResponder(nsView)
            }
        }
    }
}

struct CageProbeSnapshot: Equatable, Sendable {
    let sequence: Int
    let timestamp: String
    let isSuccess: Bool
    let exitCode: Int
    let elapsedMs: Double
    let country: String?
    let ip: String?
    let dnsPop: String?
    let cageRoute: String?
    let rawOutput: String

    var hasStructuredFields: Bool {
        country != nil || ip != nil || dnsPop != nil || cageRoute != nil
    }

    var formattedFieldsSummary: String {
        if isSuccess, hasStructuredFields {
            var parts: [String] = []
            if let country { parts.append("country=\(country)") }
            if let ip { parts.append("ip=\(ip)") }
            if let dnsPop { parts.append("dns_pop=\(dnsPop)") }
            if let cageRoute { parts.append("route=\(cageRoute)") }
            return parts.joined(separator: "  ")
        }
        if isSuccess {
            return rawOutput.isEmpty ? "OK" : rawOutput
        }
        let detail = rawOutput.isEmpty ? "connection severed" : rawOutput
        return "rc=\(exitCode) · \(detail)"
    }

    var telemetrySummary: String {
        let state = isSuccess ? "OK" : "SEVERED"
        return String(format: "%@ %@ (%.1fms)", state, formattedFieldsSummary, elapsedMs)
    }

    static func from(sequence: Int, timestamp: String, response: GuestCageExecResponse) -> CageProbeSnapshot {
        let exitCode = response.exit_code ?? -1
        let elapsedMs = response.elapsed_ms ?? 0.0
        let stdoutText = (response.stdout ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let stderrText = (response.stderr ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let rawText = !stdoutText.isEmpty ? stdoutText : stderrText

        var country: String?
        var ip: String?
        var dnsPop: String?
        var cageRoute: String?

        if exitCode == 0,
           let data = stdoutText.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            country = json["country"] as? String
            ip = json["ip"] as? String
            dnsPop = json["dns_pop"] as? String
            cageRoute = json["cage_route"] as? String
        }

        return CageProbeSnapshot(
            sequence: sequence,
            timestamp: timestamp,
            isSuccess: exitCode == 0,
            exitCode: exitCode,
            elapsedMs: elapsedMs,
            country: country,
            ip: ip,
            dnsPop: dnsPop,
            cageRoute: cageRoute,
            rawOutput: rawText
        )
    }

    static func rpcFailure(sequence: Int, timestamp: String, message: String) -> CageProbeSnapshot {
        CageProbeSnapshot(
            sequence: sequence,
            timestamp: timestamp,
            isSuccess: false,
            exitCode: -1,
            elapsedMs: 0.0,
            country: nil,
            ip: nil,
            dnsPop: nil,
            cageRoute: nil,
            rawOutput: message
        )
    }
}

@MainActor
final class SpikeWorkbenchViewModel: ObservableObject {
    @Published var vmManager: EngineVMManager
    @Published var coldBootSeconds: Double?
    @Published var lastPingRttMs: Double?
    @Published var hostMemory: HostMemorySample?
    @Published var guestStatus: GuestStatusResponse?
    @Published var balloonSliderMB: Double
    @Published var cagesReady: Bool = false
    @Published var guiCagesReady: Bool = false
    @Published var isLaunchingGUI: Bool = false
    @Published var activeWorkspace: String = "cage-a"
    @Published var lastSwitchRttMs: Double? = nil
    @Published var lastGuestSwitchMs: Double? = nil
    @Published var switchCount: Int = 0
    @Published var backingScaleFactor: Double
    @Published var engineMode: Bool
    @Published var autoStartOnAppear: Bool
    @Published var liveMode: Bool
    @Published var showTelemetrySidebar: Bool = true
    @Published var killSwitchA: Bool = false
    @Published var killSwitchB: Bool = false
    @Published var isProbing: Bool = false
    @Published var probeSequence: Int = 0
    @Published var activeProbeSequence: Int? = nil
    @Published var cageAProbe: CageProbeSnapshot? = nil
    @Published var cageBProbe: CageProbeSnapshot? = nil
    @Published var guestIMEActive: Bool = false
    @Published var guestIMEName: String = "keyboard-us"
    @Published var hostInputSource: HostKeyboardInputSourceSnapshot
    @Published var statusBanner: String = "Idle"
    @Published var isBusy: Bool = false

    private let vsockClient = VsockControlClient()
    private let proxyMux = CageProxyMultiplexer()
    private let inputSourceMonitor = HostInputSourceMonitor()
    private let mockProxyA = LocalMockSocksServer(identity: .indiaProxyA)
    private let mockProxyB = LocalMockSocksServer(identity: .usProxyB)
    private let liveProxyAURL: String?
    private let liveProxyBURL: String?
    private let remoteDNSHost: String
    private var pollTask: Task<Void, Never>?
    private var resizeDebounceTask: Task<Void, Never>?
    private var didTriggerAutoStart: Bool = false
    private var pendingFollowupProbeReason: String?

    private static let timeFormatter: DateFormatter = {
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.dateFormat = "HH:mm:ss"
        return df
    }()

    init(repoRoot: URL) {
        let parsed = HeadlessVerifyOptions.parse(arguments: CommandLine.arguments)
        let hasLiveEnv = !(parsed.cageAProxyURL ?? "").isEmpty && !(parsed.cageBProxyURL ?? "").isEmpty
        let useEngine = parsed.useFormalEngine
        self.engineMode = useEngine
        self.autoStartOnAppear = parsed.autoStartGUI
        self.liveMode = parsed.liveMode || hasLiveEnv
        self.liveProxyAURL = parsed.cageAProxyURL
        self.liveProxyBURL = parsed.cageBProxyURL
        self.remoteDNSHost = parsed.remoteDNSHost

        let cfg: EngineVMConfiguration
        if useEngine {
            let memMB: UInt64 = parsed.explicitMemoryFlag
                ? parsed.memoryMB
                : EngineVMConfiguration.defaultEngineMemorySizeMB
            cfg = EngineVMConfiguration.defaultEngine(
                baseDirectory: repoRoot,
                engineDirectory: parsed.engineDir,
                memorySizeMB: memMB,
                enableGraphics: true
            )
        } else {
            let guiMemoryMB: UInt64 = parsed.explicitMemoryFlag ? parsed.memoryMB : 2048
            cfg = EngineVMConfiguration.defaultGUIGuestArtifacts(
                baseDirectory: repoRoot,
                memorySizeMB: guiMemoryMB
            )
        }
        self.vmManager = EngineVMManager(config: cfg)
        self.balloonSliderMB = Double(cfg.memorySizeMB)
        self.backingScaleFactor = Double(NSScreen.main?.backingScaleFactor ?? 2.0)
        self.hostInputSource = HostInputSourceMonitor.currentSnapshot()

        self.inputSourceMonitor.onInputSourceChanged = { [weak self] snapshot in
            self?.handleHostInputSourceChange(snapshot)
        }
        _ = self.inputSourceMonitor.startMonitoring()
    }

    private func applyGuestIMESnapshot(_ resp: EngineIMEStatusResponse) {
        let isActive = resp.ime_active
            ?? (resp.remote_state == 2 || resp.active_im_name == "pinyin" || (resp.remote_state == 0 && (resp.desired_ime_active ?? false)))
        self.guestIMEActive = isActive
        if !resp.active_im_name.isEmpty {
            self.guestIMEName = resp.active_im_name
        } else {
            self.guestIMEName = isActive ? "pinyin" : "keyboard-us"
        }
    }

    private func handleHostInputSourceChange(_ snapshot: HostKeyboardInputSourceSnapshot) {
        self.hostInputSource = snapshot
        guard engineMode,
              let vm = vmManager.virtualMachine,
              vmManager.stateDescription == "running"
        else {
            return
        }
        let shouldEnableChinese = snapshot.isChineseIME
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let resp = try await self.vsockClient.setIMEState(active: shouldEnableChinese, on: vm)
                self.applyGuestIMESnapshot(resp)
                let targetDesc = shouldEnableChinese ? "中 · fcitx5-pinyin" : "EN · keyboard-us"
                self.statusBanner = "IME synced with macOS (\(snapshot.localizedName)) -> \(targetDesc)"
                self.logTelemetry("[IME Sync] macOS input source '\(snapshot.inputSourceID)' (\(snapshot.localizedName)) -> Guest \(targetDesc)")
            } catch {
                self.logTelemetry("[IME Sync] Failed to sync IME: \(error.localizedDescription)")
            }
        }
    }

    func toggleGuestIMEFromHUD() {
        guard engineMode,
              let vm = vmManager.virtualMachine,
              vmManager.stateDescription == "running"
        else {
            return
        }
        let targetActive = !guestIMEActive
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let resp = try await self.vsockClient.setIMEState(active: targetActive, on: vm)
                self.applyGuestIMESnapshot(resp)
                let label = self.guestIMEActive ? "中 · fcitx5-pinyin" : "EN · keyboard-us"
                self.statusBanner = "Guest IME switched -> \(label)"
                self.logTelemetry("[IME] Manual HUD toggle -> \(label)")
            } catch {
                self.statusBanner = "IME toggle failed: \(error.localizedDescription)"
                self.logTelemetry("[IME] Toggle failed: \(error.localizedDescription)")
            }
        }
    }

    func handleAppear() {
        guard autoStartOnAppear, !didTriggerAutoStart else { return }
        didTriggerAutoStart = true
        startEngine(autoLaunchBrowsers: true)
    }

    func handleViewportResize(pixelWidth: Int, pixelHeight: Int) {
        guard vmManager.stateDescription == "running" else { return }
        resizeDebounceTask?.cancel()
        resizeDebounceTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(75))
            guard !Task.isCancelled,
                  let self,
                  let vm = self.vmManager.virtualMachine,
                  self.vmManager.stateDescription == "running"
            else {
                return
            }
            // Ensure Virtio-GPU scanout and Sway `--custom` CVT mode stay 100% locked to the
            // arbitrary window aspect ratio so dragging the window never leaves left/right black bars.
            // (DRM CVT horizontal active pixels align to 8-cell boundaries; aligning to 8px avoids 2-4px mismatch.)
            let alignedW = max(320, (pixelWidth / 8) * 8)
            let alignedH = max(240, (pixelHeight / 2) * 2)
            try? self.vmManager.reconfigurePrimaryDisplay(widthInPixels: alignedW, heightInPixels: alignedH)
            _ = try? await self.vsockClient.syncDisplayMode(on: vm)
        }
    }

    private func nowTimestamp() -> String {
        Self.timeFormatter.string(from: Date())
    }

    private func logTelemetry(_ message: String, timestamp: String? = nil) {
        let ts = timestamp ?? nowTimestamp()
        vmManager.appendConsoleLine("[\(ts)] \(message)")
    }

    func handleBackingScaleChange(_ newScale: Double) {
        let normalized = max(1.0, newScale)
        let changed = abs(normalized - backingScaleFactor) > 0.01
        backingScaleFactor = normalized
        guard changed, let vm = vmManager.virtualMachine, vmManager.stateDescription == "running" else {
            return
        }
        Task {
            do {
                let res = try await vsockClient.setDisplayScale(normalized, on: vm)
                if res.applied == true {
                    logTelemetry(String(format: "[Display] Synced NSScreen.backingScaleFactor -> Sway scale %.1fx", normalized))
                }
            } catch {
                logTelemetry("[Display] Scale sync error: \(error.localizedDescription)")
            }
        }
    }

    func startEngine(autoLaunchBrowsers: Bool = false) {
        guard !isBusy else { return }
        isBusy = true
        let imageLabel = engineMode ? "gulugulu-engine v0.1" : "spike-guest"
        statusBanner = "Cold-booting \(imageLabel) (\(vmManager.config.cpuCount) vCPUs, \(vmManager.config.memorySizeMB) MB max)..."
        Task {
            defer { isBusy = false }
            do {
                let endpointA: UpstreamProxyEndpoint
                let endpointB: UpstreamProxyEndpoint
                let modeSummary: String

                if liveMode {
                    guard let rawA = liveProxyAURL, !rawA.isEmpty,
                          let rawB = liveProxyBURL, !rawB.isEmpty
                    else {
                        throw CageProxyError.invalidProxyURL("LIVE mode requires CAGE_A_PROXY & CAGE_B_PROXY")
                    }
                    endpointA = try UpstreamProxyEndpoint.parse(rawA)
                    endpointB = try UpstreamProxyEndpoint.parse(rawB)
                    modeSummary = "LIVE (\(endpointA.redactedDescription) / \(endpointB.redactedDescription))"
                } else {
                    let portA = try mockProxyA.start()
                    let portB = try mockProxyB.start()
                    endpointA = try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portA)")
                    endpointB = try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portB)")
                    modeSummary = "MOCK (127.0.0.1:\(portA) IN / 127.0.0.1:\(portB) US)"
                }

                let vm = try vmManager.buildVirtualMachine()
                let t0 = try await vmManager.start()
                try proxyMux.attach(
                    bindings: [
                        CageProxyBinding(
                            cageID: "cage-a",
                            vsockPort: CageProxyMultiplexer.defaultCageAVsockPort,
                            gatewayDNSIPv4: "198.18.0.1",
                            remoteDNSHost: remoteDNSHost,
                            upstream: endpointA
                        ),
                        CageProxyBinding(
                            cageID: "cage-b",
                            vsockPort: CageProxyMultiplexer.defaultCageBVsockPort,
                            gatewayDNSIPv4: "198.18.0.5",
                            remoteDNSHost: remoteDNSHost,
                            upstream: endpointB
                        )
                    ],
                    to: vm
                )
                let ready = try await vsockClient.waitUntilReady(on: vm, bootStart: t0)
                _ = try? await vsockClient.setDisplayScale(backingScaleFactor, on: vm)
                self.coldBootSeconds = ready.coldBootSeconds
                self.lastPingRttMs = ready.handshakeRttMs
                self.guestStatus = ready.status
                self.hostMemory = try? MemoryFootprintProbe.sampleEngineFootprint(
                    rootfsURL: self.vmManager.config.rootfsURL
                )
                let readyMsg = String(
                    format: "Ready in %.3fs (kernel %@, NICs: %@)",
                    ready.coldBootSeconds,
                    ready.status.kernel,
                    ready.status.net_ifaces.joined(separator: ",")
                )
                self.statusBanner = readyMsg
                self.logTelemetry("[Engine] \(readyMsg); Proxies=\(modeSummary)")
                startTelemetryLoop()
                if autoLaunchBrowsers {
                    self.isBusy = false
                    self.launchDualChromium()
                }
            } catch {
                self.statusBanner = "Start failed: \(error.localizedDescription)"
                self.logTelemetry("[Engine] Start failed: \(error.localizedDescription)")
            }
        }
    }

    func setupDualCages() {
        guard let vm = vmManager.virtualMachine, !isBusy else { return }
        isBusy = true
        statusBanner = "Initializing dual netns (netns-a IN / netns-b US)..."
        Task {
            defer { isBusy = false }
            do {
                _ = try await vsockClient.setupCages(on: vm)
                cagesReady = true
                killSwitchA = false
                killSwitchB = false
                statusBanner = "Dual netns ready (netns-a -> vsock:5101 IN, netns-b -> vsock:5102 US)"
                logTelemetry("[NetNS] Dual netns initialized (netns-a -> vsock:5101 IN, netns-b -> vsock:5102 US)")
                probeBothCages(reason: "init")
            } catch {
                statusBanner = "Setup cages failed: \(error.localizedDescription)"
                logTelemetry("[NetNS] Setup cages failed: \(error.localizedDescription)")
            }
        }
    }

    func launchDualChromium() {
        guard let vm = vmManager.virtualMachine, !isBusy, !isLaunchingGUI else { return }
        isBusy = true
        isLaunchingGUI = true
        let modeDesc = liveMode ? "browserleaks.com + gemini.google.com" : "offline inspect.cage.test"
        statusBanner = "Launching seatd + Sway + 5-NS Dual Chromium (\(modeDesc))..."
        Task {
            defer {
                isBusy = false
                isLaunchingGUI = false
            }
            do {
                let res = try await vsockClient.launchGUICages(
                    scale: backingScaleFactor,
                    live: liveMode,
                    initialWorkspace: "cage-a",
                    timeoutSeconds: 30.0,
                    on: vm
                )
                cagesReady = true
                guiCagesReady = true
                activeWorkspace = res.active_workspace ?? "cage-a"
                killSwitchA = false
                killSwitchB = false
                let elapsed = res.launch_elapsed_ms ?? 0.0
                let msg = String(
                    format: "Dual Chromium ready in %.0fms (scale %.1fx, active=%@)",
                    elapsed,
                    res.display_scale ?? backingScaleFactor,
                    activeWorkspace
                )
                statusBanner = msg
                logTelemetry("[GUI] \(msg)")
                if let cages = res.cages {
                    for c in cages {
                        logTelemetry(
                            "[GUI] \(c.cage_id): ws=\(c.actual_workspace ?? c.workspace) host=\(c.hostname) tz=\(c.timezone) lang=\(c.lang) pid=\(c.browser_pid ?? -1) wl_secctx=\(c.wayland_security_context)"
                        )
                    }
                }
                refreshTelemetryOnce()
                if engineMode {
                    let currentHostIS = HostInputSourceMonitor.currentSnapshot()
                    self.hostInputSource = currentHostIS
                    if let imeResp = try? await vsockClient.setIMEState(active: currentHostIS.isChineseIME, on: vm) {
                        self.applyGuestIMESnapshot(imeResp)
                        let imeLabel = self.guestIMEActive ? "中 · fcitx5-pinyin" : "EN · keyboard-us"
                        self.logTelemetry("[IME Sync] Initial macOS '\(currentHostIS.localizedName)' -> Guest \(imeLabel)")
                    }
                }
                probeBothCages(reason: "gui-ready")
            } catch {
                statusBanner = "Launch Dual Chromium failed: \(error.localizedDescription)"
                logTelemetry("[GUI] Launch failed: \(error.localizedDescription)")
            }
        }
    }

    func switchToWorkspace(_ target: String) {
        guard let vm = vmManager.virtualMachine, guiCagesReady else { return }
        Task { @MainActor in
            do {
                let timed = try await vsockClient.switchWorkspace(to: target, on: vm)
                let guestMs = timed.value.guest_switch_ms ?? 0.0
                self.activeWorkspace = timed.value.active_workspace ?? target
                self.lastSwitchRttMs = timed.rttMilliseconds
                self.lastGuestSwitchMs = guestMs
                self.switchCount += 1
                let label = (target == "cage-a") ? "🇮🇳 Cage A (IN)" : "🇺🇸 Cage B (US)"
                let summary = String(
                    format: "Switched -> %@ in %.2f ms (Guest Sway IPC: %.2f ms)",
                    label,
                    timed.rttMilliseconds,
                    guestMs
                )
                self.statusBanner = summary
                self.logTelemetry("[Switch #\(self.switchCount)] \(summary)")
            } catch {
                self.statusBanner = "Switch failed: \(error.localizedDescription)"
                self.logTelemetry("[Switch] Failed to switch to \(target): \(error.localizedDescription)")
            }
        }
    }

    func toggleKillSwitchA() {
        let next = !killSwitchA
        do {
            try proxyMux.setKillSwitch(engaged: next, forCage: "cage-a")
            killSwitchA = next
            let msg = next
                ? "Kill Switch A ENGAGED (netns-a vsock:5101 physically severed)"
                : "Kill Switch A DISENGAGED (netns-a vsock:5101 proxy resumed)"
            statusBanner = msg
            logTelemetry("[KillSwitch] \(msg)")
            probeBothCages(reason: next ? "kill-switch-a-on" : "kill-switch-a-off")
        } catch {
            statusBanner = "Kill Switch A error: \(error.localizedDescription)"
            logTelemetry("[KillSwitch] Cage A error: \(error.localizedDescription)")
        }
    }

    func toggleKillSwitchB() {
        let next = !killSwitchB
        do {
            try proxyMux.setKillSwitch(engaged: next, forCage: "cage-b")
            killSwitchB = next
            let msg = next
                ? "Kill Switch B ENGAGED (netns-b vsock:5102 physically severed)"
                : "Kill Switch B DISENGAGED (netns-b vsock:5102 proxy resumed)"
            statusBanner = msg
            logTelemetry("[KillSwitch] \(msg)")
            probeBothCages(reason: next ? "kill-switch-b-on" : "kill-switch-b-off")
        } catch {
            statusBanner = "Kill Switch B error: \(error.localizedDescription)"
            logTelemetry("[KillSwitch] Cage B error: \(error.localizedDescription)")
        }
    }

    func probeBothCages(reason: String = "manual") {
        guard let vm = vmManager.virtualMachine, cagesReady else { return }
        if isProbing {
            if reason != "manual" {
                pendingFollowupProbeReason = reason
            }
            return
        }
        probeSequence += 1
        let seq = probeSequence
        let startTS = nowTimestamp()
        isProbing = true
        activeProbeSequence = seq
        statusBanner = "Probing #\(seq) across netns-a & netns-b (\(startTS))..."

        let probeURL = liveMode ? "https://ipinfo.io/json" : "http://whoami.cage.test/json"
        let maxTime = liveMode ? "8" : "2"
        let rpcTimeout = liveMode ? 10.0 : 3.0

        Task { @MainActor in
            defer {
                isProbing = false
                activeProbeSequence = nil
                if let followup = pendingFollowupProbeReason {
                    pendingFollowupProbeReason = nil
                    probeBothCages(reason: followup)
                }
            }
            let taskA = Task { @MainActor in
                try await vsockClient.execInCage(
                    netns: "netns-a",
                    argv: ["curl", "-fsS", "--max-time", maxTime, probeURL],
                    timeoutSeconds: rpcTimeout,
                    on: vm
                ).value
            }
            let taskB = Task { @MainActor in
                try await vsockClient.execInCage(
                    netns: "netns-b",
                    argv: ["curl", "-fsS", "--max-time", maxTime, probeURL],
                    timeoutSeconds: rpcTimeout,
                    on: vm
                ).value
            }

            let finishTS = nowTimestamp()
            let snapA: CageProbeSnapshot
            do {
                let respA = try await taskA.value
                snapA = CageProbeSnapshot.from(sequence: seq, timestamp: finishTS, response: respA)
            } catch {
                snapA = CageProbeSnapshot.rpcFailure(sequence: seq, timestamp: finishTS, message: error.localizedDescription)
            }

            let snapB: CageProbeSnapshot
            do {
                let respB = try await taskB.value
                snapB = CageProbeSnapshot.from(sequence: seq, timestamp: finishTS, response: respB)
            } catch {
                snapB = CageProbeSnapshot.rpcFailure(sequence: seq, timestamp: finishTS, message: error.localizedDescription)
            }

            self.cageAProbe = snapA
            self.cageBProbe = snapB

            let shortA = snapA.isSuccess ? (snapA.country ?? "OK") : "SEVERED"
            let shortB = snapB.isSuccess ? (snapB.country ?? "OK") : "SEVERED"
            self.statusBanner = String(
                format: "Probe #%d @ %@ [%@] — A: %@ (%.1fms) | B: %@ (%.1fms)",
                seq,
                finishTS,
                reason,
                shortA,
                snapA.elapsedMs,
                shortB,
                snapB.elapsedMs
            )

            self.logTelemetry("[Probe #\(seq)] Cage A (IN): \(snapA.telemetrySummary)", timestamp: finishTS)
            self.logTelemetry("[Probe #\(seq)] Cage B (US): \(snapB.telemetrySummary)", timestamp: finishTS)
        }
    }

    func copyToPasteboard(_ text: String) {
        guard !text.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    func applyBalloonTarget() {
        let target = UInt64(balloonSliderMB)
        do {
            try vmManager.setBalloonTargetMemory(megabytes: target)
            statusBanner = "Balloon target set to \(target) MB"
            logTelemetry("[Balloon] Target memory set to \(target) MB")
            refreshTelemetryOnce()
        } catch {
            statusBanner = "Balloon error: \(error.localizedDescription)"
        }
    }

    func touchGuestMemory(mb: Int) {
        guard let vm = vmManager.virtualMachine else { return }
        Task {
            do {
                _ = try await vsockClient.touchGuestMemory(mb: mb, on: vm)
                refreshTelemetryOnce()
                statusBanner = "Touched +\(mb) MB in Guest"
                logTelemetry("[Memory] Touched +\(mb) MB anonymous pages in Guest")
            } catch {
                statusBanner = "Touch failed: \(error.localizedDescription)"
            }
        }
    }

    func releaseGuestMemory() {
        guard let vm = vmManager.virtualMachine else { return }
        Task {
            do {
                _ = try await vsockClient.releaseGuestMemory(on: vm)
                refreshTelemetryOnce()
                statusBanner = "Released temporary Guest buffers"
                logTelemetry("[Memory] Released temporary Guest buffers & dropped caches")
            } catch {
                statusBanner = "Release failed: \(error.localizedDescription)"
            }
        }
    }

    func stopEngine() {
        pollTask?.cancel()
        pollTask = nil
        vsockClient.closePersistentConnections()
        proxyMux.detachAll()
        mockProxyA.stop()
        mockProxyB.stop()
        cagesReady = false
        guiCagesReady = false
        isLaunchingGUI = false
        lastSwitchRttMs = nil
        lastGuestSwitchMs = nil
        switchCount = 0
        isProbing = false
        activeProbeSequence = nil
        cageAProbe = nil
        cageBProbe = nil
        guestIMEActive = false
        guestIMEName = "keyboard-us"
        Task {
            if let vm = vmManager.virtualMachine {
                await vsockClient.requestGuestShutdown(on: vm)
                try? await Task.sleep(for: .milliseconds(150))
            }
            await vmManager.stop()
            statusBanner = "Stopped"
            logTelemetry("[Engine] Micro-VM stopped")
        }
    }

    private func refreshTelemetryOnce() {
        let rootfsURL = vmManager.config.rootfsURL
        hostMemory = try? MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: rootfsURL)
        guard let vm = vmManager.virtualMachine else { return }
        Task {
            if let ping = try? await vsockClient.ping(on: vm) {
                self.guestStatus = ping.value
                self.lastPingRttMs = ping.rttMilliseconds
            }
            self.hostMemory = try? MemoryFootprintProbe.sampleEngineFootprint(rootfsURL: rootfsURL)
        }
    }

    private func startTelemetryLoop() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self, let vm = self.vmManager.virtualMachine else { continue }
                if let ping = try? await self.vsockClient.ping(on: vm) {
                    self.guestStatus = ping.value
                    self.lastPingRttMs = ping.rttMilliseconds
                }
                if self.engineMode, self.guiCagesReady,
                   let ime = try? await self.vsockClient.getIMEStatus(ensureStarted: false, on: vm) {
                    if ime.remote_state == 1 || ime.remote_state == 2 {
                        self.applyGuestIMESnapshot(ime)
                    }
                }
                self.hostMemory = try? MemoryFootprintProbe.sampleEngineFootprint(
                    rootfsURL: self.vmManager.config.rootfsURL
                )
            }
        }
    }
}

public struct SpikeWorkbenchView: View {
    @StateObject private var viewModel: SpikeWorkbenchViewModel

    public init(repoRoot: URL) {
        _viewModel = StateObject(wrappedValue: SpikeWorkbenchViewModel(repoRoot: repoRoot))
    }

    public var body: some View {
        VStack(spacing: 0) {
            hudBar
            Divider()
            HSplitView {
                VirtualMachineContainerView(
                    virtualMachine: viewModel.vmManager.virtualMachine,
                    onBackingScaleChange: { scale in
                        viewModel.handleBackingScaleChange(scale)
                    },
                    onViewportPixelSizeChange: { pxW, pxH in
                        viewModel.handleViewportResize(pixelWidth: pxW, pixelHeight: pxH)
                    }
                )
                .frame(minWidth: 720, minHeight: 460)

                if viewModel.showTelemetrySidebar {
                    consolePanel
                        .frame(minWidth: 300, idealWidth: 360, maxWidth: 500)
                }
            }
        }
        .frame(minWidth: 1120, minHeight: 740)
        .onAppear {
            viewModel.handleAppear()
        }
    }

    private var hudBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Row 1: Engine status, memory footprint & lifecycle controls
            HStack(spacing: 10) {
                Text(viewModel.engineMode ? "Gulugulu Engine v0.1 (Step 1.2)" : "Gulugulu Spike 0.3")
                    .font(.headline)

                Text("NICs: \(viewModel.vmManager.configuredNetworkDeviceCount) (Zero-NAT)")
                    .font(.caption.monospaced())
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.green.opacity(0.18))
                    .clipShape(Capsule())

                Text(String(format: "Scale: %.0fx", viewModel.backingScaleFactor))
                    .font(.caption.monospaced())
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.blue.opacity(0.15))
                    .clipShape(Capsule())

                if let boot = viewModel.coldBootSeconds {
                    Text(String(format: "Boot: %.2fs", boot))
                        .font(.caption.monospaced())
                }

                if let mem = viewModel.hostMemory {
                    Text(String(format: "Host phys_footprint: %.1f MB", mem.totalPhysFootprintMB))
                        .font(.caption.monospaced())
                }

                if let guest = viewModel.guestStatus {
                    Text(
                        String(
                            format: "Guest: %.0f / %.0f MB",
                            guest.meminfo_kb.memUsedMB,
                            guest.meminfo_kb.memTotalMB
                        )
                    )
                    .font(.caption.monospaced())
                }

                Spacer()

                Button("Start VM") { viewModel.startEngine() }
                    .disabled(viewModel.isBusy || viewModel.vmManager.stateDescription == "running")

                Button("Touch +128MB") { viewModel.touchGuestMemory(mb: 128) }
                    .disabled(viewModel.vmManager.stateDescription != "running")

                Button("Release RAM") { viewModel.releaseGuestMemory() }
                    .disabled(viewModel.vmManager.stateDescription != "running")

                Button(viewModel.showTelemetrySidebar ? "Hide Log" : "Show Log") {
                    viewModel.showTelemetrySidebar.toggle()
                }

                Button("Stop") { viewModel.stopEngine() }
                    .disabled(viewModel.vmManager.stateDescription != "running")
            }

            // Row 2: Step 0.3 Dual Chromium Launch & <100ms Workspace Instant-Switch Bar
            HStack(spacing: 10) {
                Button {
                    viewModel.launchDualChromium()
                } label: {
                    HStack(spacing: 6) {
                        if viewModel.isLaunchingGUI {
                            ProgressView()
                                .controlSize(.small)
                            Text("Launching Chromium...")
                        } else {
                            Text("Launch Dual Chromium")
                        }
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(viewModel.isBusy || viewModel.vmManager.stateDescription != "running")

                workspaceButton(
                    title: "🇮🇳 Cage A (IN)",
                    workspace: "cage-a",
                    accentColor: .orange
                )

                workspaceButton(
                    title: "🇺🇸 Cage B (US)",
                    workspace: "cage-b",
                    accentColor: .blue
                )

                if viewModel.engineMode {
                    Button {
                        viewModel.toggleGuestIMEFromHUD()
                    } label: {
                        HStack(spacing: 5) {
                            Text(viewModel.guestIMEActive ? "IME: 中 · 拼音" : "IME: EN")
                                .font(.caption.monospaced().weight(.bold))
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background((viewModel.guestIMEActive ? Color.purple : Color.secondary).opacity(0.18))
                        .foregroundStyle(viewModel.guestIMEActive ? Color.purple : Color.primary)
                        .clipShape(Capsule())
                        .overlay(
                            Capsule()
                                .stroke(viewModel.guestIMEActive ? Color.purple : Color.secondary.opacity(0.4), lineWidth: 1)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(viewModel.vmManager.stateDescription != "running")
                    .help("自动同步 macOS 顶栏输入法 (\(viewModel.hostInputSource.localizedName))，也可点击直接切换笼内 fcitx5 中/英 (备用热键: Option+Space / 左 Shift)")
                }

                if viewModel.guiCagesReady {
                    let activeLabel = viewModel.activeWorkspace == "cage-a" ? "🇮🇳 cage-a (Asia/Kolkata)" : "🇺🇸 cage-b (America/LA)"
                    Text("Active: \(activeLabel)")
                        .font(.caption.monospaced().weight(.semibold))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(Color.primary.opacity(0.08))
                        .clipShape(Capsule())
                }

                if let rtt = viewModel.lastSwitchRttMs {
                    let guestPart = viewModel.lastGuestSwitchMs.map { String(format: " · Sway %.2f ms", $0) } ?? ""
                    let ok = rtt < 100.0
                    Text(String(format: "Switch RTT: %.2f ms%@", rtt, guestPart))
                        .font(.caption.monospaced().weight(.bold))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background((ok ? Color.green : Color.red).opacity(0.18))
                        .foregroundStyle(ok ? Color.green : Color.red)
                        .clipShape(Capsule())
                }

                Spacer()

                Text(viewModel.liveMode ? "LIVE PROXY MODE" : "OFFLINE SELF-TEST MODE")
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .foregroundStyle(.secondary)
            }

            // Row 3: Step 0.2 NetNS Probes, Physical Kill Switches & Virtio-Balloon Slider
            HStack(spacing: 12) {
                Button("Init Dual netns") { viewModel.setupDualCages() }
                    .disabled(viewModel.isBusy || viewModel.vmManager.stateDescription != "running")

                Button {
                    viewModel.probeBothCages(reason: "manual")
                } label: {
                    HStack(spacing: 6) {
                        if viewModel.isProbing {
                            ProgressView()
                                .controlSize(.small)
                            Text("Probing #\(viewModel.activeProbeSequence ?? viewModel.probeSequence)...")
                        } else if viewModel.probeSequence > 0 {
                            Text("Probe A & B (#\(viewModel.probeSequence + 1))")
                        } else {
                            Text("Probe A & B")
                        }
                    }
                }
                .disabled(!viewModel.cagesReady || viewModel.isProbing)

                Button(viewModel.killSwitchA ? "Resume Proxy A (IN)" : "Kill Switch A (IN)") {
                    viewModel.toggleKillSwitchA()
                }
                .disabled(!viewModel.cagesReady)

                Button(viewModel.killSwitchB ? "Resume Proxy B (US)" : "Kill Switch B (US)") {
                    viewModel.toggleKillSwitchB()
                }
                .disabled(!viewModel.cagesReady)

                Divider().frame(height: 16)

                Text("Balloon: \(Int(viewModel.balloonSliderMB)) MB")
                    .font(.caption.monospaced())
                    .frame(width: 130, alignment: .leading)

                Slider(
                    value: $viewModel.balloonSliderMB,
                    in: 200...Double(viewModel.vmManager.config.memorySizeMB),
                    step: 32
                )
                .frame(maxWidth: 170)

                Button("Apply") { viewModel.applyBalloonTarget() }
                    .disabled(viewModel.vmManager.stateDescription != "running")

                Spacer()

                Text(viewModel.statusBanner)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .help(viewModel.statusBanner)
            }

            HStack(alignment: .top, spacing: 12) {
                CageProbeCardView(
                    title: "Cage A (IN · netns-a · Asia/Kolkata · en-IN · vsock:5101)",
                    isActiveWorkspace: viewModel.guiCagesReady && viewModel.activeWorkspace == "cage-a",
                    cagesReady: viewModel.cagesReady,
                    isProbing: viewModel.isProbing,
                    killSwitchEngaged: viewModel.killSwitchA,
                    snapshot: viewModel.cageAProbe,
                    onCopy: { viewModel.copyToPasteboard($0) }
                )
                CageProbeCardView(
                    title: "Cage B (US · netns-b · America/Los_Angeles · en-US · vsock:5102)",
                    isActiveWorkspace: viewModel.guiCagesReady && viewModel.activeWorkspace == "cage-b",
                    cagesReady: viewModel.cagesReady,
                    isProbing: viewModel.isProbing,
                    killSwitchEngaged: viewModel.killSwitchB,
                    snapshot: viewModel.cageBProbe,
                    onCopy: { viewModel.copyToPasteboard($0) }
                )
            }
        }
        .padding(12)
        .background(Color(NSColor.windowBackgroundColor))
    }

    @ViewBuilder
    private func workspaceButton(
        title: String,
        workspace: String,
        accentColor: Color
    ) -> some View {
        let isSelected = viewModel.guiCagesReady && viewModel.activeWorkspace == workspace
        Button {
            viewModel.switchToWorkspace(workspace)
        } label: {
            Text(title)
                .fontWeight(isSelected ? .bold : .regular)
        }
        .tint(isSelected ? accentColor : nil)
        .buttonStyle(.bordered)
        .overlay(
            RoundedRectangle(cornerRadius: 6)
                .stroke(isSelected ? accentColor : Color.clear, lineWidth: 1.5)
        )
        .disabled(!viewModel.guiCagesReady)
    }

    private var consolePanel: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Serial Console (hvc0) & Telemetry")
                .font(.subheadline.bold())
                .padding(.horizontal, 10)
                .padding(.top, 8)

            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(viewModel.vmManager.consoleLines.enumerated()), id: \.offset) { offset, line in
                            Text(line)
                                .font(.system(size: 11, design: .monospaced))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .id(offset)
                        }
                    }
                    .padding(10)
                }
                .onChange(of: viewModel.vmManager.consoleLines.count) { _, newCount in
                    if newCount > 0 {
                        proxy.scrollTo(newCount - 1, anchor: .bottom)
                    }
                }
            }
            .background(Color.black.opacity(0.9))
            .foregroundStyle(Color.green)
        }
    }
}

private struct CageProbeCardView: View {
    let title: String
    let isActiveWorkspace: Bool
    let cagesReady: Bool
    let isProbing: Bool
    let killSwitchEngaged: Bool
    let snapshot: CageProbeSnapshot?
    let onCopy: (String) -> Void

    private var badgeText: String {
        if isProbing { return "PROBING" }
        if let snapshot { return snapshot.isSuccess ? "ONLINE" : "SEVERED" }
        if killSwitchEngaged { return "KILL SWITCH" }
        return "NOT PROBED"
    }

    private var badgeColor: Color {
        if isProbing { return .orange }
        if let snapshot { return snapshot.isSuccess ? .green : .red }
        if killSwitchEngaged { return .red }
        return .secondary
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            headerRow
            detailContent
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(NSColor.controlBackgroundColor))
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8)
                .stroke(
                    isActiveWorkspace ? Color.accentColor : badgeColor.opacity(0.35),
                    lineWidth: isActiveWorkspace ? 1.8 : 1
                )
        )
        .help(snapshot?.rawOutput ?? title)
    }

    private var headerRow: some View {
        HStack(spacing: 8) {
            Text(badgeText)
                .font(.system(size: 10, weight: .bold, design: .monospaced))
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(badgeColor.opacity(0.18))
                .foregroundStyle(badgeColor)
                .clipShape(Capsule())

            if isActiveWorkspace {
                Text("ACTIVE VIEW")
                    .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.accentColor.opacity(0.18))
                    .foregroundStyle(Color.accentColor)
                    .clipShape(Capsule())
            }

            Text(title)
                .font(.caption.weight(.semibold))
                .lineLimit(1)

            Spacer()

            if let snapshot {
                let meta = String(format: "#%d · %.1fms · %@", snapshot.sequence, snapshot.elapsedMs, snapshot.timestamp)
                Text(meta)
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)

                if !snapshot.rawOutput.isEmpty {
                    Button("Copy") {
                        onCopy(snapshot.rawOutput)
                    }
                    .buttonStyle(.borderless)
                    .font(.caption2)
                    .help("Copy raw probe output")
                }
            }
        }
    }

    @ViewBuilder
    private var detailContent: some View {
        if let snapshot {
            Text(snapshot.formattedFieldsSummary)
                .font(.caption.monospaced())
                .foregroundStyle(snapshot.isSuccess ? Color.primary : Color.red)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)

            if snapshot.hasStructuredFields && !snapshot.rawOutput.isEmpty {
                Text("raw: \(snapshot.rawOutput)")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            let placeholder = cagesReady
                ? "Ready — click Probe A & B or Launch Dual Chromium"
                : "Waiting for Launch Dual Chromium or Init Dual netns..."
            Text(placeholder)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}
