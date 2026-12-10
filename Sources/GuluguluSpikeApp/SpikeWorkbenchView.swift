import AppKit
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

@MainActor
final class SpikeWorkbenchViewModel: ObservableObject {
    @Published var vmManager: EngineVMManager
    @Published var coldBootSeconds: Double?
    @Published var lastPingRttMs: Double?
    @Published var hostMemory: HostMemorySample?
    @Published var guestStatus: GuestStatusResponse?
    @Published var balloonSliderMB: Double
    @Published var statusBanner: String = "Idle"
    @Published var isBusy: Bool = false

    private let vsockClient = VsockControlClient()
    private var pollTask: Task<Void, Never>?

    init(repoRoot: URL) {
        let cfg = EngineVMConfiguration.defaultGuestArtifacts(baseDirectory: repoRoot)
        self.vmManager = EngineVMManager(config: cfg)
        self.balloonSliderMB = Double(cfg.memorySizeMB)
    }

    func startEngine() {
        guard !isBusy else { return }
        isBusy = true
        statusBanner = "Cold-booting Linux 6.12 arm64 micro-VM..."
        Task {
            defer { isBusy = false }
            do {
                let t0 = try await vmManager.start()
                guard let vm = vmManager.virtualMachine else { return }
                let ready = try await vsockClient.waitUntilReady(on: vm, bootStart: t0)
                self.coldBootSeconds = ready.coldBootSeconds
                self.lastPingRttMs = ready.handshakeRttMs
                self.guestStatus = ready.status
                self.hostMemory = try? MemoryFootprintProbe.sampleEngineFootprint(
                    rootfsURL: self.vmManager.config.rootfsURL
                )
                self.statusBanner = String(
                    format: "Ready in %.3fs (kernel %@, NICs: %@)",
                    ready.coldBootSeconds,
                    ready.status.kernel,
                    ready.status.net_ifaces.joined(separator: ",")
                )
                startTelemetryLoop()
            } catch {
                self.statusBanner = "Start failed: \(error.localizedDescription)"
            }
        }
    }

    func applyBalloonTarget() {
        let target = UInt64(balloonSliderMB)
        do {
            try vmManager.setBalloonTargetMemory(megabytes: target)
            statusBanner = "Balloon target set to \(target) MB"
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
            } catch {
                statusBanner = "Release failed: \(error.localizedDescription)"
            }
        }
    }

    func stopEngine() {
        pollTask?.cancel()
        pollTask = nil
        Task {
            if let vm = vmManager.virtualMachine {
                await vsockClient.requestGuestShutdown(on: vm)
                try? await Task.sleep(for: .milliseconds(150))
            }
            await vmManager.stop()
            statusBanner = "Stopped"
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
                    .frame(minWidth: 300, idealWidth: 360, maxWidth: 480)
            }
        }
        .frame(minWidth: 980, minHeight: 600)
    }

    private var hudBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Text("Gulugulu Spike 0.1")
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
                Text("Balloon Target: \(Int(viewModel.balloonSliderMB)) MB")
                    .font(.caption.monospaced())
                    .frame(width: 170, alignment: .leading)

                Slider(
                    value: $viewModel.balloonSliderMB,
                    in: 160...Double(viewModel.vmManager.config.memorySizeMB),
                    step: 10
                )
                .frame(maxWidth: 260)

                Button("Apply Balloon") { viewModel.applyBalloonTarget() }
                    .disabled(viewModel.vmManager.stateDescription != "running")

                Text(viewModel.statusBanner)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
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

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(viewModel.vmManager.consoleLines.enumerated()), id: \.offset) { _, line in
                        Text(line)
                            .font(.system(size: 11, design: .monospaced))
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(10)
            }
            .background(Color.black.opacity(0.9))
            .foregroundStyle(Color.green)
        }
    }
}
