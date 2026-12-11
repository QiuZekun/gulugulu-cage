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

public struct GuestSwayOutputInfo: Sendable, Codable, Equatable {
    public let name: String
    public let active: Bool
    public let scale: Double
    public let logical_width: Int
    public let logical_height: Int
    public let pixel_width: Int
    public let pixel_height: Int
}

public struct GuestDisplayScaleResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let applied: Bool?
    public let scale: Double?
    public let outputs: [GuestSwayOutputInfo]?
}

public struct GuestGUICageSummary: Sendable, Codable, Equatable {
    public let cage_id: String
    public let netns: String
    public let workspace: String
    public let actual_workspace: String?
    public let app_id: String
    public let hostname: String
    public let timezone: String
    public let lang: String
    public let accept_lang: String
    public let machine_id: String
    public let launcher_pid: Int
    public let browser_pid: Int?
    public let window_mapped: Bool
    public let cdp_ready: Bool?
    public let wayland_security_context: Bool
    public let urls: [String]
}

public struct GuestLaunchGUICagesResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let launch_elapsed_ms: Double?
    public let active_workspace: String?
    public let display_scale: Double?
    public let seatd_pid: Int?
    public let sway_pid: Int?
    public let ipc_connect_count: Int?
    public let ipc_request_count: Int?
    public let outputs: [GuestSwayOutputInfo]?
    public let cages: [GuestGUICageSummary]?
}

public struct GuestSwitchWorkspaceResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let target: String?
    public let active_workspace: String?
    public let guest_switch_ms: Double?
    public let ipc_connect_count: Int?
    public let ipc_request_count: Int?
}

public struct GuestProcessSecurityInfo: Sendable, Codable, Equatable {
    public let uid: Int
    public let gid: Int
    public let no_new_privs: Int
    public let seccomp_mode: Int
    public let no_sandbox_flag_present: Bool
    public let wayland_flag_present: Bool
    public let disable_quic_flag_present: Bool
    public let sandboxed_child_count: Int
    public let userns_isolated_child_count: Int
}

public struct GuestManagedPolicyFile: Sendable, Codable, Equatable {
    public let DefaultGeolocationSetting: Int?
    public let WebRtcIPHandlingPolicy: String?
    public let DnsOverHttpsMode: String?
    public let QuicAllowed: Bool?
}

public struct GuestInsideNamespaceInfo: Sendable, Codable, Equatable {
    public let hostname: String
    public let machine_id: String
    public let etc_timezone: String
    public let localtime_sha256: String
    public let expected_localtime_sha256: String
    public let localtime_matches_zoneinfo: Bool
    public let dev_shm_size_mb: Double
    public let sibling_tmp_visible: Bool
    public let sibling_home_visible: Bool
    public let root_sway_sock_visible: Bool
    public let pidns_proc_count: Int
    public let root_spike_agent_visible: Bool
    public let sibling_chromium_visible: Bool
    public let managed_policy_file: GuestManagedPolicyFile
    public let wayland_globals: [String]
    public let leaked_privileged_wayland_globals: [String]
}

public struct GuestSwayWindowInfo: Sendable, Codable, Equatable {
    public let id: Int?
    public let name: String?
    public let app_id: String
    public let pid: Int?
    public let workspace: String?
    public let border: String?
    public let focused: Bool
    public let x: Int?
    public let y: Int?
    public let width: Int
    public let height: Int
    public let deco_height: Int?
}

public struct GuestCDPOpenPage: Sendable, Codable, Equatable {
    public let url: String
    public let title: String
}

public struct GuestCDPExitIdentity: Sendable, Codable, Equatable {
    public let cage_route: String?
    public let country: String?
    public let ip: String?
    public let dns_pop: String?
    public let error: String?
}

public struct GuestCDPPageProbe: Sendable, Codable, Equatable {
    public let href: String
    public let title: String
    public let timezone: String
    public let language: String
    public let languages: [String]
    public let geolocation_permission_state: String
    public let geolocation_error_code: Int
    public let webrtc_candidates: [String]
    public let next_hop_protocol: String?
    public let exit_identity: GuestCDPExitIdentity?
}

public struct GuestChromePolicyLoaded: Sendable, Codable, Equatable {
    public let DefaultGeolocationSetting: Bool
    public let WebRtcIPHandlingPolicy: Bool
    public let DnsOverHttpsMode: Bool
    public let QuicAllowed: Bool
}

public struct GuestCDPProbeInfo: Sendable, Codable, Equatable {
    public let open_pages: [GuestCDPOpenPage]
    public let page_probe: GuestCDPPageProbe
    public let chrome_policy_loaded: GuestChromePolicyLoaded
}

public struct GuestGUICageProbeReport: Sendable, Codable, Equatable {
    public let cage_id: String
    public let netns: String
    public let expected_workspace: String
    public let expected_hostname: String
    public let expected_timezone: String
    public let expected_lang: String
    public let browser_pid: Int
    public let namespaces: [String: String]
    public let process_security: GuestProcessSecurityInfo
    public let inside_namespace: GuestInsideNamespaceInfo
    public let sway_window: GuestSwayWindowInfo?
    public let cdp: GuestCDPProbeInfo
}

public struct GuestGUIProbeResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let active_workspace: String?
    public let ipc_connect_count: Int?
    public let ipc_request_count: Int?
    public let root_namespaces: [String: String]?
    public let root_privileged_wayland_globals: [String]?
    public let sway_outputs: [GuestSwayOutputInfo]?
    public let cages: [GuestGUICageProbeReport]?
}

public struct EngineWaylandReadyResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let wayland_ready: Bool
    public let error: String?
    public let sway_version: String?
    public let wayland_socket: String?
    public let sway_ipc_socket: String?
    public let wp_security_context_v1: Bool?
    public let seatd_pid: Int?
    public let sway_pid: Int?
    public let fcitx5_pid: Int?
    public let wayland_ready_uptime_s: Double?
    public let outputs: [GuestSwayOutputInfo]?
}

public struct EngineIMEStatusResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let fcitx5_running: Bool
    public let dbus_running: Bool
    public let fcitx5_pid: Int?
    public let dbus_pid: Int?
    public let remote_check_ok: Bool
    public let remote_state: Int
    public let active_im_name: String
    public let waylandim_loaded: Bool
    public let classicui_wayland_loaded: Bool
    public let pinyin_configured: Bool
    public let ctrl_space_trigger_configured: Bool
    public let alt_space_trigger_configured: Bool?
    public let shift_l_trigger_configured: Bool?
    public let share_input_state_isolated: Bool
    public let cjk_font_configured: Bool
    public let desired_ime_active: Bool?
    public let applied_flag: String?
    public let ime_active: Bool?
}

public struct Step12ManagedBookmarkEntry: Sendable, Codable, Equatable {
    public let toplevel_name: String?
    public let name: String?
    public let url: String?
}

public struct Step12PolicyFileAudit: Sendable, Codable, Equatable {
    public let DefaultGeolocationSetting: Int?
    public let WebRtcIPHandling: String?
    public let WebRtcIPHandlingPolicy: String?
    public let DnsOverHttpsMode: String?
    public let QuicAllowed: Bool?
    public let BookmarkBarEnabled: Bool?
    public let ShowAppsShortcutInBookmarkBar: Bool?
    public let ManagedBookmarks: [Step12ManagedBookmarkEntry]?
    public let DefaultBrowserSettingEnabled: Bool?
    public let MetricsReportingEnabled: Bool?
    public let UrlKeyedAnonymizedDataCollectionEnabled: Bool?
    public let PromotionsEnabled: Bool?
    public let SyncDisabled: Bool?
}

public struct Step12InsideCageAudit: Sendable, Codable, Equatable {
    public let policy_file: Step12PolicyFileAudit
    public let wayland_globals: [String]
    public let leaked_privileged_wayland_globals: [String]
    public let has_text_input_v3: Bool
    public let fcitx_dbus_hidden: Bool
    public let root_sway_hidden: Bool
}

public struct Step12ChromePolicyActiveAudit: Sendable, Codable, Equatable {
    public let DefaultGeolocationSetting: Bool
    public let WebRtcDisableNonProxiedUdp: Bool
    public let DnsOverHttpsModeOff: Bool
    public let QuicAllowedFalse: Bool
    public let BookmarkBarEnabledTrue: Bool
    public let ManagedBookmarksLoaded: Bool
    public let DefaultBrowserSettingDisabled: Bool
    public let MetricsReportingDisabled: Bool
    public let Bookmarks: [String: Bool]
    public let StructuredChromePoliciesAvailable: Bool
}

public struct Step12ChromiumFlagsAudit: Sendable, Codable, Equatable {
    public let ozone_wayland: Bool
    public let enable_wayland_ime: Bool
    public let wayland_text_input_v3: Bool
    public let disable_gpu_swrast: Bool
    public let enable_zero_copy: Bool
    public let enable_smooth_scrolling: Bool
    public let no_sandbox_absent: Bool
}

public struct Step12IMEEndToEndAudit: Sendable, Codable, Equatable {
    public let focused_textarea: Bool
    public let chinese_committed_text: String
    public let contains_nihao_hanzi: Bool
    public let after_ctrl_space_english_toggle: String
    public let english_appended_cleanly: Bool
    public let composition_events: [String]
    public let rpc_set_ime_on_active: Bool?
    public let rpc_chinese_committed_text: String?
    public let rpc_contains_zhongwen_hanzi: Bool?
    public let rpc_set_ime_off_inactive: Bool?
    public let rpc_after_off_text: String?
    public let rpc_english_appended_cleanly: Bool?
    public let rpc_toggle_cycle_ok: Bool?
    public let alt_space_fallback_ok: Bool?
}

public struct Step12SwayKeyboardInfo: Sendable, Codable, Equatable {
    public let identifier: String?
    public let name: String?
    public let xkb_active_layout_name: String?
}

public struct Step12MacShortcutsAudit: Sendable, Codable, Equatable {
    public let xkb_swap_configured: Bool
    public let cmd_q_nop_configured: Bool
    public let cmd_nav_configured: Bool
    public let sway_keyboards: [Step12SwayKeyboardInfo]
    public let after_cmd_a_cmd_x: String
    public let after_double_cmd_v: String
    public let after_cmd_z: String
    public let copy_cut_paste_ok: Bool
    public let undo_ok: Bool
    public let ctrl_modifier_received_from_super: Bool
    public let baseline_tabs: Int
    public let tabs_after_cmd_t: Int
    public let tabs_after_cmd_w: Int
    public let cmd_t_opened_tab: Bool
    public let cmd_w_closed_tab: Bool
    public let sway_alive_after_cmd_q: Bool
    public let chromium_alive_after_cmd_q: Bool
}

public struct Step12RenderPerfInfo: Sendable, Codable, Equatable {
    public let cjk_canvas_nonzero_pixels: Int
    public let frames_sampled: Int
    public let avg_frame_ms: Double
    public let estimated_fps: Double
    public let scroll_top_end: Double
    public let inner_width: Int
    public let inner_height: Int
    public let device_pixel_ratio: Double
}

public struct Step12ViewportFluencyAudit: Sendable, Codable, Equatable {
    public let output: GuestSwayOutputInfo
    public let window: GuestSwayWindowInfo
    public let zero_black_bars: Bool
    public let render_perf: Step12RenderPerfInfo
    public let root_wayland_socket: String
}

public struct EngineStep12VerifyResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let browser_pid: Int?
    public let chromium_flags: Step12ChromiumFlagsAudit?
    public let inside_cage: Step12InsideCageAudit?
    public let chrome_policy_active: Step12ChromePolicyActiveAudit?
    public let ime_before: EngineIMEStatusResponse?
    public let ime_during_pinyin: EngineIMEStatusResponse?
    public let ime_after_toggle_back: EngineIMEStatusResponse?
    public let ime_e2e: Step12IMEEndToEndAudit?
    public let mac_shortcuts_e2e: Step12MacShortcutsAudit?
    public let viewport_and_fluency: Step12ViewportFluencyAudit?
}

public struct EngineDisplayOutputsResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let preferred: String?
    public let mode_cmd: String?
    public let outputs: [GuestSwayOutputInfo]?
}

public struct EngineComponentAuditResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let kernel_release: String
    public let page_size_bytes: Int
    public let pid1_comm: String
    public let systemd_absent_as_pid1: Bool
    public let compiler_toolchain_absent: Bool
    public let chromium_version: String
    public let fcitx5_version: String
    public let fcitx5_pinyin_ready: Bool
    public let ime_env_configured: Bool
    public let pinyin_profile_seeded: Bool
    public let zh_font_count: Int
    public let zh_font_families: [String]
    public let liberation_fonts_present: Bool
    public let noto_serif_cjk_pruned: Bool
    public let executables: [String: Bool]
    public let nft_version: String
    public let hev_version: String
    public let sway_version: String
    public let xwayland_disabled: Bool
    public let cage_user_ready: Bool
    public let cage_unprivileged_userns_ok: Bool
    public let bind_mount_targets_regular: Bool
    public let mandatory_modules_checked: Int
    public let missing_modules: [String]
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
    private var persistentVMID: ObjectIdentifier?
    private var persistentBox: VsockConnectionBox?
    private var persistentFD: Int32 = -1

    public init(port: UInt32 = VsockControlClient.defaultControlPort) {
        self.port = port
    }

    public func closePersistentConnections() {
        if persistentFD >= 0 {
            Darwin.close(persistentFD)
            persistentFD = -1
        }
        persistentBox?.connection.close()
        persistentBox = nil
        persistentVMID = nil
    }

    private func ensurePersistentFD(on vm: VZVirtualMachine) async throws -> Int32 {
        let vmID = ObjectIdentifier(vm)
        if persistentFD >= 0, persistentVMID == vmID, persistentBox != nil {
            return persistentFD
        }
        closePersistentConnections()
        let box = try await openConnection(on: vm)
        let dupFD = Darwin.dup(box.connection.fileDescriptor)
        guard dupFD >= 0 else {
            box.connection.close()
            throw VsockControlError.ioFailure("dup() failed errno=\(errno)")
        }
        let flags = Darwin.fcntl(dupFD, F_GETFL, 0)
        if flags >= 0 && (flags & O_NONBLOCK) != 0 {
            _ = Darwin.fcntl(dupFD, F_SETFL, flags & ~O_NONBLOCK)
        }
        var yes: Int32 = 1
        _ = Darwin.setsockopt(dupFD, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

        self.persistentVMID = vmID
        self.persistentBox = box
        self.persistentFD = dupFD
        return dupFD
    }

    /// Pre-establishes the persistent AF_VSOCK control stream so subsequent `switchWorkspace`
    /// calls execute with zero connection-setup overhead.
    public func warmFastControlChannel(on vm: VZVirtualMachine) async throws {
        _ = try await ensurePersistentFD(on: vm)
    }

    /// Sends a JSON-RPC request over the persistent AF_VSOCK stream (reconnecting once if needed).
    public func persistentRequest<Response: Decodable & Sendable>(
        _ payload: [String: Any],
        on vm: VZVirtualMachine,
        as responseType: Response.Type = Response.self
    ) async throws -> VsockTimedResult<Response> {
        let start = ContinuousClock.now
        let reqData = try JSONSerialization.data(withJSONObject: payload, options: [])
        var framed = reqData
        framed.append(0x0A)

        var lastError: (any Error)?
        for _ in 0..<2 {
            do {
                let fd = try await ensurePersistentFD(on: vm)
                let rawLine: Data = try await Task.detached(priority: .high) {
                    try Self.writeAll(fd: fd, data: framed)
                    return try Self.readLine(fd: fd)
                }.value

                let elapsed = start.duration(to: ContinuousClock.now)
                let rttMs = Double(elapsed.components.seconds) * 1000.0
                    + Double(elapsed.components.attoseconds) / 1_000_000_000_000_000.0
                let decoded = try JSONDecoder().decode(Response.self, from: rawLine)
                return VsockTimedResult(value: decoded, rttMilliseconds: rttMs)
            } catch {
                lastError = error
                closePersistentConnections()
            }
        }
        throw lastError ?? VsockControlError.closedConnection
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
        closePersistentConnections()
        struct ShutdownAck: Decodable, Sendable { let ok: Bool }
        _ = try? await request(["cmd": "shutdown"], on: vm, as: ShutdownAck.self)
    }

    public func setDisplayScale(
        _ scale: Double,
        on vm: VZVirtualMachine
    ) async throws -> GuestDisplayScaleResponse {
        let res = try await request(
            ["cmd": "set_display_scale", "scale": scale],
            on: vm,
            as: GuestDisplayScaleResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "set_display_scale failed")
        }
        return res
    }

    public func launchGUICages(
        scale: Double? = nil,
        live: Bool = false,
        urls: [String]? = nil,
        initialWorkspace: String = "cage-a",
        timeoutSeconds: Double = 30.0,
        on vm: VZVirtualMachine
    ) async throws -> GuestLaunchGUICagesResponse {
        var payload: [String: Any] = [
            "cmd": "launch_gui_cages",
            "live": live,
            "initial_workspace": initialWorkspace,
            "timeout_s": timeoutSeconds
        ]
        if let scale {
            payload["scale"] = scale
        }
        if let urls, !urls.isEmpty {
            payload["urls"] = urls
        }
        let res = try await request(payload, on: vm, as: GuestLaunchGUICagesResponse.self).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "launch_gui_cages failed")
        }
        try? await warmFastControlChannel(on: vm)
        return res
    }

    public func switchWorkspace(
        to target: String,
        on vm: VZVirtualMachine
    ) async throws -> VsockTimedResult<GuestSwitchWorkspaceResponse> {
        let timed = try await persistentRequest(
            ["cmd": "switch_workspace", "target": target],
            on: vm,
            as: GuestSwitchWorkspaceResponse.self
        )
        if !timed.value.ok {
            throw VsockControlError.guestError(timed.value.error ?? "switch_workspace failed")
        }
        return timed
    }

    public func probeGUICages(
        live: Bool = false,
        on vm: VZVirtualMachine
    ) async throws -> GuestGUIProbeResponse {
        let res = try await request(
            ["cmd": "probe_gui_cages", "live": live],
            on: vm,
            as: GuestGUIProbeResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "probe_gui_cages failed")
        }
        return res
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

    public func waitWaylandReady(
        timeoutSeconds: Double = 6.0,
        on vm: VZVirtualMachine
    ) async throws -> EngineWaylandReadyResponse {
        let res = try await request(
            ["cmd": "wait_wayland_ready", "timeout_s": timeoutSeconds],
            on: vm,
            as: EngineWaylandReadyResponse.self
        ).value
        if !res.ok || !res.wayland_ready {
            throw VsockControlError.guestError(res.error ?? "wait_wayland_ready failed")
        }
        return res
    }

    public func getDisplayOutputs(on vm: VZVirtualMachine) async throws -> EngineDisplayOutputsResponse {
        let res = try await request(
            ["cmd": "get_display_outputs"],
            on: vm,
            as: EngineDisplayOutputsResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "get_display_outputs failed")
        }
        return res
    }

    public func syncDisplayMode(on vm: VZVirtualMachine) async throws -> EngineDisplayOutputsResponse {
        let res = try await request(
            ["cmd": "sync_display_mode"],
            on: vm,
            as: EngineDisplayOutputsResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "sync_display_mode failed")
        }
        return res
    }

    public func auditEngineComponents(on vm: VZVirtualMachine) async throws -> EngineComponentAuditResponse {
        let res = try await request(
            ["cmd": "audit_engine_components"],
            on: vm,
            as: EngineComponentAuditResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "audit_engine_components failed")
        }
        return res
    }

    public func getIMEStatus(
        ensureStarted: Bool = true,
        on vm: VZVirtualMachine
    ) async throws -> EngineIMEStatusResponse {
        let res = try await request(
            ["cmd": "get_ime_status", "ensure_started": ensureStarted],
            on: vm,
            as: EngineIMEStatusResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "get_ime_status failed")
        }
        return res
    }

    public func setIMEState(
        active: Bool? = nil,
        action: String? = nil,
        on vm: VZVirtualMachine
    ) async throws -> EngineIMEStatusResponse {
        var payload: [String: Any] = ["cmd": "set_ime_state"]
        if let active {
            payload["active"] = active
        }
        if let action {
            payload["action"] = action
        }
        let res = try await request(
            payload,
            on: vm,
            as: EngineIMEStatusResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "set_ime_state failed")
        }
        return res
    }

    public func verifyStep12Runtime(
        live: Bool = false,
        on vm: VZVirtualMachine
    ) async throws -> EngineStep12VerifyResponse {
        let res = try await request(
            ["cmd": "verify_step12_runtime", "live": live],
            on: vm,
            as: EngineStep12VerifyResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "verify_step12_runtime failed")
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
