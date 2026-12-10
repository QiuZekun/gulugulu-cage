import AppKit
import Foundation
import GuluguluCore
import SwiftUI
@preconcurrency import Virtualization

@MainActor
public struct VirtualMachineContainerView: NSViewRepresentable {
    public let virtualMachine: VZVirtualMachine?

    public init(virtualMachine: VZVirtualMachine?) {
        self.virtualMachine = virtualMachine
    }

    public func makeNSView(context: Context) -> VZVirtualMachineView {
        let view = VZVirtualMachineView()
        view.capturesSystemKeys = true
        view.automaticallyReconfiguresDisplay = true
        view.virtualMachine = virtualMachine
        return view
    }

    public func updateNSView(_ nsView: VZVirtualMachineView, context: Context) {
        if nsView.virtualMachine !== virtualMachine {
            nsView.virtualMachine = virtualMachine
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
    @Published var killSwitchA: Bool = false
    @Published var killSwitchB: Bool = false
    @Published var isProbing: Bool = false
    @Published var probeSequence: Int = 0
    @Published var activeProbeSequence: Int? = nil
    @Published var cageAProbe: CageProbeSnapshot? = nil
    @Published var cageBProbe: CageProbeSnapshot? = nil
    @Published var statusBanner: String = "Idle"
    @Published var isBusy: Bool = false

    private let vsockClient = VsockControlClient()
    private let proxyMux = CageProxyMultiplexer()
    private let mockProxyA = LocalMockSocksServer(identity: .indiaProxyA)
    private let mockProxyB = LocalMockSocksServer(identity: .usProxyB)
    private var pollTask: Task<Void, Never>?
    private var pendingFollowupProbeReason: String?

    private static let timeFormatter: DateFormatter = {
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.dateFormat = "HH:mm:ss"
        return df
    }()

    init(repoRoot: URL) {
        let cfg = EngineVMConfiguration.defaultGuestArtifacts(baseDirectory: repoRoot)
        self.vmManager = EngineVMManager(config: cfg)
        self.balloonSliderMB = Double(cfg.memorySizeMB)
    }

    private func nowTimestamp() -> String {
        Self.timeFormatter.string(from: Date())
    }

    private func logTelemetry(_ message: String, timestamp: String? = nil) {
        let ts = timestamp ?? nowTimestamp()
        vmManager.appendConsoleLine("[\(ts)] \(message)")
    }

    func startEngine() {
        guard !isBusy else { return }
        isBusy = true
        statusBanner = "Cold-booting Linux 6.12 arm64 micro-VM..."
        Task {
            defer { isBusy = false }
            do {
                let portA = try mockProxyA.start()
                let portB = try mockProxyB.start()

                let vm = try vmManager.buildVirtualMachine()
                let t0 = try await vmManager.start()
                try proxyMux.attach(
                    bindings: [
                        CageProxyBinding(
                            cageID: "cage-a",
                            vsockPort: CageProxyMultiplexer.defaultCageAVsockPort,
                            gatewayDNSIPv4: "198.18.0.1",
                            upstream: try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portA)")
                        ),
                        CageProxyBinding(
                            cageID: "cage-b",
                            vsockPort: CageProxyMultiplexer.defaultCageBVsockPort,
                            gatewayDNSIPv4: "198.18.0.5",
                            upstream: try UpstreamProxyEndpoint.parse("socks5://127.0.0.1:\(portB)")
                        )
                    ],
                    to: vm
                )
                let ready = try await vsockClient.waitUntilReady(on: vm, bootStart: t0)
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
                self.logTelemetry("[Engine] \(readyMsg); MockProxy-A=127.0.0.1:\(portA), MockProxy-B=127.0.0.1:\(portB)")
                startTelemetryLoop()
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
                    argv: ["curl", "-fsS", "--max-time", "2", "http://whoami.cage.test/json"],
                    timeoutSeconds: 3.0,
                    on: vm
                ).value
            }
            let taskB = Task { @MainActor in
                try await vsockClient.execInCage(
                    netns: "netns-b",
                    argv: ["curl", "-fsS", "--max-time", "2", "http://whoami.cage.test/json"],
                    timeoutSeconds: 3.0,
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
        proxyMux.detachAll()
        mockProxyA.stop()
        mockProxyB.stop()
        cagesReady = false
        isProbing = false
        activeProbeSequence = nil
        cageAProbe = nil
        cageBProbe = nil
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
                VirtualMachineContainerView(virtualMachine: viewModel.vmManager.virtualMachine)
                    .frame(minWidth: 640, minHeight: 420)
                consolePanel
                    .frame(minWidth: 320, idealWidth: 380, maxWidth: 520)
            }
        }
        .frame(minWidth: 1060, minHeight: 680)
    }

    private var hudBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Text("Gulugulu Spike 0.2")
                    .font(.headline)

                Text("NICs: \(viewModel.vmManager.configuredNetworkDeviceCount) (Zero-NAT)")
                    .font(.caption.monospaced())
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.green.opacity(0.18))
                    .clipShape(Capsule())

                if let boot = viewModel.coldBootSeconds {
                    Text(String(format: "Cold Boot: %.2fs", boot))
                        .font(.caption.monospaced())
                }

                if let mem = viewModel.hostMemory {
                    Text(String(format: "Host phys_footprint: %.1f MB", mem.totalPhysFootprintMB))
                        .font(.caption.monospaced())
                        .foregroundStyle(.primary)
                }

                if let guest = viewModel.guestStatus {
                    Text(
                        String(
                            format: "Guest Used: %.1f / %.0f MB",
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

                Button("Stop") { viewModel.stopEngine() }
                    .disabled(viewModel.vmManager.stateDescription != "running")
            }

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
                    .frame(width: 125, alignment: .leading)

                Slider(
                    value: $viewModel.balloonSliderMB,
                    in: 160...Double(viewModel.vmManager.config.memorySizeMB),
                    step: 10
                )
                .frame(maxWidth: 180)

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
                    title: "Cage A (IN · netns-a · vsock:5101)",
                    cagesReady: viewModel.cagesReady,
                    isProbing: viewModel.isProbing,
                    killSwitchEngaged: viewModel.killSwitchA,
                    snapshot: viewModel.cageAProbe,
                    onCopy: { viewModel.copyToPasteboard($0) }
                )
                CageProbeCardView(
                    title: "Cage B (US · netns-b · vsock:5102)",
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
                .stroke(badgeColor.opacity(0.35), lineWidth: 1)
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

            Text(title)
                .font(.caption.weight(.semibold))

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
                ? "Ready — click Probe A & B to inspect exit identity"
                : "Waiting for Init Dual netns..."
            Text(placeholder)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}
