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
    public let headless: Bool?
    public let image_version: String?
    public let built_image_version: String?
    public let built_image_version_error: String?
    public let boot_id: String?
    public let kernel: String
    public let arch: String
    public let uptime_s: Double
    public let vsock_ns_mode: String
    public let net_ifaces: [String]
    public let modules: [String]
    public let dev_vsock: Bool
    public let dev_dri: Bool
    public let user_procs: Int
    public let pty_vsock_port: Int?
    public let host_event_vsock_port: Int?
    public let oauth_callback_vsock_port: Int?
    public let active_pty_sessions: Int?
    public let data_disk_attached: Bool?
    public let data_disk_mounted: Bool?
    public let data_disk_unmounted_dirty: Bool?
    public let data_disk_device: String?
    public let data_disk_fstype: String?
    public let data_disk_formatted_on_boot: Bool?
    public let data_disk_fsck_rc: Int?
    public let data_disk_error: String?
    public let meminfo_kb: GuestMemInfoKB

    /// Strictly returns `true` ONLY when BOTH `data_disk_attached === true` and `data_disk_mounted === true`.
    /// Missing fields (e.g. legacy v0.2.0 Guest responses) unconditionally evaluate to `false`.
    public var hasMountedPersistentDataDisk: Bool {
        data_disk_attached == true && data_disk_mounted == true
    }
}

public struct GuestSyncDataDiskResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let synced: Bool?
    public let data_disk_attached: Bool?
    public let data_disk_mounted: Bool?
    public let data_disk_unmounted_dirty: Bool?
    public let device_fsync_attempted: Bool?
    public let device_fsync_count: Int?
    public let remounted_readonly: Bool?
    public let unmounted: Bool?
    public let elapsed_ms: Double?
    public let error: String?
}

public struct GuestMemoryActionResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let dropped: Bool?
    public let touched_mb: Int?
    public let held_mb: Int?
    public let released_mb: Int?
    public let reclaimed_cached_kb: Int?
    public let before_meminfo_kb: GuestMemInfoKB?
    public let meminfo_kb: GuestMemInfoKB
}

public struct GuestCageSetupSpec: Sendable, Codable, Equatable {
    public let cage_id: String
    public let netns: String
    public let temp_tun: String
    public let tun_ipv4: String
    public let tun_cidr: String
    public let gateway_ipv4: String
    public let bridge_port: Int
    public let vsock_port: Int

    public init(from binding: CageProxyBinding) {
        self.cage_id = binding.cageID
        self.netns = binding.netns
        self.temp_tun = Self.makeUniqueTempTunName(cageID: binding.cageID, vsockPort: binding.vsockPort)
        self.tun_ipv4 = binding.tunIPv4
        self.tun_cidr = binding.tunCIDR
        self.gateway_ipv4 = binding.gatewayDNSIPv4
        self.bridge_port = Int(binding.bridgePort)
        self.vsock_port = Int(binding.vsockPort)
    }

    public static func makeUniqueTempTunName(cageID: String, vsockPort: UInt32) -> String {
        if cageID == "cage-a" { return "tun-cage-a" }
        if cageID == "cage-b" { return "tun-cage-b" }
        let slot = max(0, Int(vsockPort) - 5101)
        var fnv: UInt32 = 2166136261
        for byte in cageID.utf8 {
            fnv ^= UInt32(byte)
            fnv &*= 16777619
        }
        let hex4 = String(format: "%04x", fnv & 0xFFFF)
        return String("tun-\(slot)-\(hex4)".prefix(15))
    }

    public func asDictionary() -> [String: Any] {
        [
            "cage_id": cage_id,
            "netns": netns,
            "temp_tun": temp_tun,
            "tun_ipv4": tun_ipv4,
            "tun_cidr": tun_cidr,
            "gateway_ipv4": gateway_ipv4,
            "bridge_port": bridge_port,
            "vsock_port": vsock_port
        ]
    }
}

public struct GuestWorkspaceMountSpec: Sendable, Codable, Equatable {
    public let mount_name: String
    public let share_key: String
    public let read_only: Bool

    public init(mountName: String, shareKey: String, readOnly: Bool) {
        self.mount_name = mountName
        self.share_key = shareKey
        self.read_only = readOnly
    }

    public func asDictionary() -> [String: Any] {
        [
            "mount_name": mount_name,
            "share_key": share_key,
            "read_only": read_only
        ]
    }
}

public struct GuestCageWorkspaceItem: Sendable, Codable, Equatable {
    public let cage_id: String?
    public let mount_name: String
    public let share_key: String
    public let guest_path: String
    public let read_only: Bool
    public let mounted: Bool
}

public struct GuestCageMountWorkspaceResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let cage_id: String
    public let mount_name: String
    public let share_key: String
    public let guest_path: String
    public let read_only: Bool
    public let mounted: Bool
    public let container_running: Bool?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decode(Bool.self, forKey: .ok)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.cage_id = (try c.decodeIfPresent(String.self, forKey: .cage_id)) ?? ""
        self.mount_name = (try c.decodeIfPresent(String.self, forKey: .mount_name)) ?? ""
        self.share_key = (try c.decodeIfPresent(String.self, forKey: .share_key)) ?? ""
        self.guest_path = (try c.decodeIfPresent(String.self, forKey: .guest_path)) ?? ""
        self.read_only = (try c.decodeIfPresent(Bool.self, forKey: .read_only)) ?? false
        self.mounted = (try c.decodeIfPresent(Bool.self, forKey: .mounted)) ?? false
        self.container_running = try c.decodeIfPresent(Bool.self, forKey: .container_running)
    }
}

public struct GuestCageUnmountWorkspaceResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let cage_id: String
    public let mount_name: String
    public let guest_path: String
    public let unmounted: Bool

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decode(Bool.self, forKey: .ok)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.cage_id = (try c.decodeIfPresent(String.self, forKey: .cage_id)) ?? ""
        self.mount_name = (try c.decodeIfPresent(String.self, forKey: .mount_name)) ?? ""
        self.guest_path = (try c.decodeIfPresent(String.self, forKey: .guest_path)) ?? ""
        self.unmounted = (try c.decodeIfPresent(Bool.self, forKey: .unmounted)) ?? false
    }
}

public struct GuestCageListWorkspacesResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let cage_id: String
    public let workspaces: [GuestCageWorkspaceItem]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decode(Bool.self, forKey: .ok)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.cage_id = (try c.decodeIfPresent(String.self, forKey: .cage_id)) ?? ""
        self.workspaces = (try c.decodeIfPresent([GuestCageWorkspaceItem].self, forKey: .workspaces)) ?? []
    }
}

public struct GuestCageSkippedStateFile: Sendable, Codable, Equatable {
    public let path: String
    public let reason: String
}

public struct GuestCageExportStateResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let cage_id: String
    public let data_exists: Bool
    public let machine_id: String?
    public let home_tar_gz_b64: String
    public let archive_bytes: Int
    public let uncompressed_bytes: Int
    public let file_count: Int
    public let included_files: [String]
    public let skipped_files: [GuestCageSkippedStateFile]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decode(Bool.self, forKey: .ok)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.cage_id = (try c.decodeIfPresent(String.self, forKey: .cage_id)) ?? ""
        self.data_exists = (try c.decodeIfPresent(Bool.self, forKey: .data_exists)) ?? false
        self.machine_id = try c.decodeIfPresent(String.self, forKey: .machine_id)
        self.home_tar_gz_b64 = (try c.decodeIfPresent(String.self, forKey: .home_tar_gz_b64)) ?? ""
        self.archive_bytes = (try c.decodeIfPresent(Int.self, forKey: .archive_bytes)) ?? 0
        self.uncompressed_bytes = (try c.decodeIfPresent(Int.self, forKey: .uncompressed_bytes)) ?? 0
        self.file_count = (try c.decodeIfPresent(Int.self, forKey: .file_count)) ?? 0
        self.included_files = (try c.decodeIfPresent([String].self, forKey: .included_files)) ?? []
        self.skipped_files = (try c.decodeIfPresent([GuestCageSkippedStateFile].self, forKey: .skipped_files)) ?? []
    }
}

public struct GuestCageImportStateResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let cage_id: String
    public let machine_id: String?
    public let container_stopped: Bool
    public let restored_file_count: Int
    public let restored_files: [String]
    public let restored_bytes: Int

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decode(Bool.self, forKey: .ok)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.cage_id = (try c.decodeIfPresent(String.self, forKey: .cage_id)) ?? ""
        self.machine_id = try c.decodeIfPresent(String.self, forKey: .machine_id)
        self.container_stopped = (try c.decodeIfPresent(Bool.self, forKey: .container_stopped)) ?? false
        self.restored_file_count = (try c.decodeIfPresent(Int.self, forKey: .restored_file_count)) ?? 0
        self.restored_files = (try c.decodeIfPresent([String].self, forKey: .restored_files)) ?? []
        self.restored_bytes = (try c.decodeIfPresent(Int.self, forKey: .restored_bytes)) ?? 0
    }
}

public struct GuestCageStartContainerSpec: Sendable, Codable, Equatable {
    public let cage_id: String
    public let netns: String
    public let temp_tun: String
    public let tun_ipv4: String
    public let tun_cidr: String
    public let gateway_ipv4: String
    public let bridge_port: Int
    public let vsock_port: Int
    public let timezone: String
    public let locale: String
    public let hostname: String?
    public let workspaces: [GuestWorkspaceMountSpec]?

    public init(
        from binding: CageProxyBinding,
        timezone: String = "Etc/UTC",
        locale: String = "en_US.UTF-8",
        hostname: String? = nil,
        workspaces: [GuestWorkspaceMountSpec]? = nil
    ) {
        self.cage_id = binding.cageID
        self.netns = binding.netns
        self.temp_tun = GuestCageSetupSpec.makeUniqueTempTunName(
            cageID: binding.cageID,
            vsockPort: binding.vsockPort
        )
        self.tun_ipv4 = binding.tunIPv4
        self.tun_cidr = binding.tunCIDR
        self.gateway_ipv4 = binding.gatewayDNSIPv4
        self.bridge_port = Int(binding.bridgePort)
        self.vsock_port = Int(binding.vsockPort)
        self.timezone = timezone
        self.locale = locale
        self.hostname = hostname
        self.workspaces = workspaces
    }

    public func asDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "cage_id": cage_id,
            "netns": netns,
            "temp_tun": temp_tun,
            "tun_ipv4": tun_ipv4,
            "tun_cidr": tun_cidr,
            "gateway_ipv4": gateway_ipv4,
            "bridge_port": bridge_port,
            "vsock_port": vsock_port,
            "timezone": timezone,
            "locale": locale
        ]
        if let hostname, !hostname.isEmpty {
            dict["hostname"] = hostname
        }
        if let workspaces, !workspaces.isEmpty {
            dict["workspaces"] = workspaces.map { $0.asDictionary() }
        }
        return dict
    }
}

public struct GuestCageCPUStat: Sendable, Codable, Equatable {
    public let usage_usec: Int64
    public let user_usec: Int64
    public let system_usec: Int64
}

public struct GuestCageContainerStatusResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let cage_id: String
    public let running: Bool
    public let data_persisted: Bool?
    public let anchor_pid: Int?
    public let cgroup_path: String?
    public let frozen: Int
    public let is_frozen: Bool
    public let populated: Int?
    public let namespaces: [String: String]?
    public let namespace_inodes: [String: UInt64]?
    public let root_namespaces: [String: String]?
    public let root_namespace_inodes: [String: UInt64]?
    public let cpu_stat: GuestCageCPUStat?
    public let usage_usec: Int64?
    public let process_count: Int?
    public let cgroup_pids: [Int]?
    public let machine_id: String?
    public let timezone: String?
    public let locale: String?
    public let hostname: String?
    public let home_dir: String?
    public let netns: String?
    public let tun_ipv4: String?
    public let gateway_ipv4: String?
    public let vsock_port: Int?
    public let tunnel_pid: Int?
    public let ifaces: [String]?
    public let routes: [String]?
    public let nft_loaded: Bool?
    public let start_elapsed_ms: Double?
    public let freeze_elapsed_ms: Double?
    public let thaw_elapsed_ms: Double?
    public let workspaces: [GuestCageWorkspaceItem]?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decode(Bool.self, forKey: .ok)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.cage_id = (try c.decodeIfPresent(String.self, forKey: .cage_id)) ?? ""
        self.running = (try c.decodeIfPresent(Bool.self, forKey: .running)) ?? false
        self.data_persisted = try c.decodeIfPresent(Bool.self, forKey: .data_persisted)
        self.anchor_pid = try c.decodeIfPresent(Int.self, forKey: .anchor_pid)
        self.cgroup_path = try c.decodeIfPresent(String.self, forKey: .cgroup_path)
        self.frozen = (try c.decodeIfPresent(Int.self, forKey: .frozen)) ?? 0
        self.is_frozen = (try c.decodeIfPresent(Bool.self, forKey: .is_frozen)) ?? false
        self.populated = try c.decodeIfPresent(Int.self, forKey: .populated)
        self.namespaces = try c.decodeIfPresent([String: String].self, forKey: .namespaces)
        self.namespace_inodes = try c.decodeIfPresent([String: UInt64].self, forKey: .namespace_inodes)
        self.root_namespaces = try c.decodeIfPresent([String: String].self, forKey: .root_namespaces)
        self.root_namespace_inodes = try c.decodeIfPresent([String: UInt64].self, forKey: .root_namespace_inodes)
        self.cpu_stat = try c.decodeIfPresent(GuestCageCPUStat.self, forKey: .cpu_stat)
        self.usage_usec = try c.decodeIfPresent(Int64.self, forKey: .usage_usec)
        self.process_count = try c.decodeIfPresent(Int.self, forKey: .process_count)
        self.cgroup_pids = try c.decodeIfPresent([Int].self, forKey: .cgroup_pids)
        self.machine_id = try c.decodeIfPresent(String.self, forKey: .machine_id)
        self.timezone = try c.decodeIfPresent(String.self, forKey: .timezone)
        self.locale = try c.decodeIfPresent(String.self, forKey: .locale)
        self.hostname = try c.decodeIfPresent(String.self, forKey: .hostname)
        self.home_dir = try c.decodeIfPresent(String.self, forKey: .home_dir)
        self.netns = try c.decodeIfPresent(String.self, forKey: .netns)
        self.tun_ipv4 = try c.decodeIfPresent(String.self, forKey: .tun_ipv4)
        self.gateway_ipv4 = try c.decodeIfPresent(String.self, forKey: .gateway_ipv4)
        self.vsock_port = try c.decodeIfPresent(Int.self, forKey: .vsock_port)
        self.tunnel_pid = try c.decodeIfPresent(Int.self, forKey: .tunnel_pid)
        self.ifaces = try c.decodeIfPresent([String].self, forKey: .ifaces)
        self.routes = try c.decodeIfPresent([String].self, forKey: .routes)
        self.nft_loaded = try c.decodeIfPresent(Bool.self, forKey: .nft_loaded)
        self.start_elapsed_ms = try c.decodeIfPresent(Double.self, forKey: .start_elapsed_ms)
        self.freeze_elapsed_ms = try c.decodeIfPresent(Double.self, forKey: .freeze_elapsed_ms)
        self.thaw_elapsed_ms = try c.decodeIfPresent(Double.self, forKey: .thaw_elapsed_ms)
        self.workspaces = try c.decodeIfPresent([GuestCageWorkspaceItem].self, forKey: .workspaces)
    }
}

public struct GuestCageDestroyContainerResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let cage_id: String
    public let destroyed: Bool
    public let was_frozen: Bool?
    public let purged_data: Bool
    public let home_deleted_verified: Bool?
    public let data_preserved: Bool
    public let cgroup_removed: Bool?
    public let netns_removed: Bool?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decode(Bool.self, forKey: .ok)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.cage_id = (try c.decodeIfPresent(String.self, forKey: .cage_id)) ?? ""
        self.destroyed = (try c.decodeIfPresent(Bool.self, forKey: .destroyed)) ?? false
        self.was_frozen = try c.decodeIfPresent(Bool.self, forKey: .was_frozen)
        self.purged_data = (try c.decodeIfPresent(Bool.self, forKey: .purged_data)) ?? false
        self.home_deleted_verified = try c.decodeIfPresent(Bool.self, forKey: .home_deleted_verified)
        self.data_preserved = (try c.decodeIfPresent(Bool.self, forKey: .data_preserved)) ?? false
        self.cgroup_removed = try c.decodeIfPresent(Bool.self, forKey: .cgroup_removed)
        self.netns_removed = try c.decodeIfPresent(Bool.self, forKey: .netns_removed)
    }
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
    public let home_dir: String?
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
    public let cage_id: String?
    public let netns: String?
    public let entered_anchor_pid: Int?
    public let cgroup_path: String?
    public let in_five_namespaces: Bool?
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
    public let width: Int
    public let height: Int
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

public struct EngineComponentAuditResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let headless: Bool
    public let kernel_release: String
    public let page_size_bytes: Int
    public let pid1_comm: String
    public let systemd_absent_as_pid1: Bool
    public let compiler_toolchain_absent: Bool
    public let forbidden_absent: [String: Bool]
    public let all_forbidden_absent: Bool
    public let executables: [String: Bool]
    public let binary_paths: [String: String]
    public let elf_aarch64: [String: Bool]
    public let all_elf_aarch64: Bool
    public let agy_version: String
    public let node_version: String
    public let npm_version: String
    public let python3_version: String
    public let git_version: String
    public let rg_version: String
    public let jq_version: String?
    public let agy_shared_readonly_ok: Bool
    public let profile_path_has_usr_local_bin: Bool
    public let nft_version: String
    public let hev_version: String
    public let curl_version: String
    public let python_version: String
    public let tzdata_ready: Bool
    public let ca_certificates_ready: Bool
    public let cage_user_ready: Bool
    public let cage_unprivileged_userns_ok: Bool
    public let bind_mount_targets_regular: Bool
    public let mandatory_modules_checked: Int
    public let missing_modules: [String]
}

public struct GuestClockSyncResponse: Sendable, Codable, Equatable {
    public let ok: Bool
    public let error: String?
    public let before_unix_seconds: Int64?
    public let before_unix_nanos: Int64?
    public let unix_seconds: Int64
    public let unix_nanos: Int64
    public let before_epoch_ms: Double?
    public let after_epoch_ms: Double?
    public let drift_ms: Double
    public let abs_drift_ms: Double?
    public let utc_iso: String?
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
    public nonisolated static let defaultControlPort: UInt32 = 5000
    public nonisolated static let defaultPtyPort: UInt32 = 5001
    public nonisolated static let defaultGuestEventPort: UInt32 = 5002
    public nonisolated static let defaultOAuthLoopbackPort: UInt32 = 5003
    public nonisolated static let maxControlLineBytes: Int = 16 * 1024 * 1024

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

    public func reclaimGuestMemory(on vm: VZVirtualMachine) async throws -> GuestMemoryActionResponse {
        try await dropGuestCaches(on: vm)
    }

    public func querySyncGuestDataDisk(
        prepareForShutdown: Bool = false,
        on vm: VZVirtualMachine
    ) async throws -> GuestSyncDataDiskResponse {
        try await request(
            [
                "cmd": "sync_data_disk",
                "prepare_shutdown": prepareForShutdown
            ],
            on: vm,
            as: GuestSyncDataDiskResponse.self
        ).value
    }

    public func syncGuestDataDisk(
        prepareForShutdown: Bool = false,
        on vm: VZVirtualMachine
    ) async throws -> GuestSyncDataDiskResponse {
        let res = try await querySyncGuestDataDisk(
            prepareForShutdown: prepareForShutdown,
            on: vm
        )
        if !res.ok || res.synced != true {
            let reason = res.error ?? "sync_data_disk returned synced=false"
            throw VsockControlError.guestError("DATA_DISK_SYNC_FAILED: \(reason)")
        }
        return res
    }

    public func configureGuestSyncFaultForTesting(
        errorReason: String?,
        deviceFsyncError: String? = nil,
        holdBusyFD: Bool = false,
        on vm: VZVirtualMachine
    ) async throws -> [String: Any] {
        struct SyncFaultAck: Decodable, Sendable {
            let ok: Bool
            let fault_reason: String?
            let device_fsync_error: String?
            let holding_busy_fd: Bool?
            let error: String?
        }
        var payload: [String: Any] = [
            "cmd": "test_configure_sync_fault",
            "hold_busy_fd": holdBusyFD
        ]
        if let errorReason, !errorReason.isEmpty {
            payload["error"] = errorReason
        } else {
            payload["error"] = NSNull()
        }
        if let deviceFsyncError, !deviceFsyncError.isEmpty {
            payload["device_fsync_error"] = deviceFsyncError
        } else {
            payload["device_fsync_error"] = NSNull()
        }
        let res = try await request(payload, on: vm, as: SyncFaultAck.self).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "test_configure_sync_fault failed")
        }
        return [
            "ok": res.ok,
            "fault_reason": res.fault_reason ?? NSNull(),
            "device_fsync_error": res.device_fsync_error ?? NSNull(),
            "holding_busy_fd": res.holding_busy_fd ?? false
        ]
    }

    public func requestGuestShutdownChecked(on vm: VZVirtualMachine) async throws -> GuestSyncDataDiskResponse {
        closePersistentConnections()
        let syncRes = try await syncGuestDataDisk(prepareForShutdown: true, on: vm)
        struct ShutdownAck: Decodable, Sendable { let ok: Bool }
        _ = try? await request(["cmd": "shutdown"], on: vm, as: ShutdownAck.self)
        return syncRes
    }

    @discardableResult
    public func requestGuestShutdownBestEffort(on vm: VZVirtualMachine) async -> Error? {
        closePersistentConnections()
        var syncError: Error? = nil
        do {
            _ = try await syncGuestDataDisk(prepareForShutdown: true, on: vm)
        } catch {
            syncError = error
            fputs("[VsockControlClient] syncGuestDataDisk warning on shutdown: \(error.localizedDescription)\n", stderr)
        }
        struct ShutdownAck: Decodable, Sendable { let ok: Bool }
        _ = try? await request(["cmd": "shutdown"], on: vm, as: ShutdownAck.self)
        return syncError
    }

    @discardableResult
    public func requestGuestShutdown(on vm: VZVirtualMachine) async -> Error? {
        await requestGuestShutdownBestEffort(on: vm)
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

    public func startCageContainer(
        spec: GuestCageStartContainerSpec,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageContainerStatusResponse {
        var payload = spec.asDictionary()
        payload["cmd"] = "cage_start_container"
        let res = try await request(
            payload,
            on: vm,
            as: GuestCageContainerStatusResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_start_container failed")
        }
        return res
    }

    public func freezeCage(
        cageID: String,
        timeoutSeconds: Double = 5.0,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageContainerStatusResponse {
        let res = try await request(
            [
                "cmd": "cage_freeze",
                "cage_id": cageID,
                "timeout_s": timeoutSeconds
            ],
            on: vm,
            as: GuestCageContainerStatusResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_freeze failed")
        }
        return res
    }

    public func thawCage(
        cageID: String,
        timeoutSeconds: Double = 5.0,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageContainerStatusResponse {
        let res = try await request(
            [
                "cmd": "cage_thaw",
                "cage_id": cageID,
                "timeout_s": timeoutSeconds
            ],
            on: vm,
            as: GuestCageContainerStatusResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_thaw failed")
        }
        return res
    }

    public func cageContainerStatus(
        cageID: String,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageContainerStatusResponse {
        let res = try await request(
            [
                "cmd": "cage_container_status",
                "cage_id": cageID
            ],
            on: vm,
            as: GuestCageContainerStatusResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_container_status failed")
        }
        return res
    }

    public func destroyCageContainer(
        cageID: String,
        purgeData: Bool = false,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageDestroyContainerResponse {
        let res = try await request(
            [
                "cmd": "cage_destroy",
                "cage_id": cageID,
                "purge_data": purgeData
            ],
            on: vm,
            as: GuestCageDestroyContainerResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_destroy failed")
        }
        return res
    }

    public func mountCageWorkspace(
        cageID: String,
        mountName: String,
        shareKey: String,
        readOnly: Bool,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageMountWorkspaceResponse {
        let res = try await request(
            [
                "cmd": "cage_mount_workspace",
                "cage_id": cageID,
                "mount_name": mountName,
                "share_key": shareKey,
                "read_only": readOnly
            ],
            on: vm,
            as: GuestCageMountWorkspaceResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_mount_workspace failed")
        }
        return res
    }

    public func unmountCageWorkspace(
        cageID: String,
        mountName: String,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageUnmountWorkspaceResponse {
        let res = try await request(
            [
                "cmd": "cage_unmount_workspace",
                "cage_id": cageID,
                "mount_name": mountName
            ],
            on: vm,
            as: GuestCageUnmountWorkspaceResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_unmount_workspace failed")
        }
        return res
    }

    public func listCageWorkspaces(
        cageID: String,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageListWorkspacesResponse {
        let res = try await request(
            [
                "cmd": "cage_list_workspaces",
                "cage_id": cageID
            ],
            on: vm,
            as: GuestCageListWorkspacesResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "cage_list_workspaces failed")
        }
        return res
    }

    public func exportCageState(
        cageID: String,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageExportStateResponse {
        let res = try await request(
            [
                "cmd": "export_cage_state",
                "cage_id": cageID
            ],
            on: vm,
            as: GuestCageExportStateResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "export_cage_state failed")
        }
        return res
    }

    public func importCageState(
        cageID: String,
        machineID: String? = nil,
        homeTarGzBase64: String? = nil,
        stopIfRunning: Bool = false,
        on vm: VZVirtualMachine
    ) async throws -> GuestCageImportStateResponse {
        var payload: [String: Any] = [
            "cmd": "import_cage_state",
            "cage_id": cageID,
            "stop_if_running": stopIfRunning
        ]
        if let machineID {
            payload["machine_id"] = machineID
        }
        if let homeTarGzBase64 {
            payload["home_tar_gz_b64"] = homeTarGzBase64
        }
        let res = try await request(
            payload,
            on: vm,
            as: GuestCageImportStateResponse.self
        ).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "import_cage_state failed")
        }
        return res
    }

    public func setupCages(
        specs: [GuestCageSetupSpec]? = nil,
        on vm: VZVirtualMachine
    ) async throws -> GuestSetupCagesResponse {
        var payload: [String: Any] = ["cmd": "setup_cages"]
        if let specs, !specs.isEmpty {
            payload["cages"] = specs.map { $0.asDictionary() }
        }
        let res = try await request(payload, on: vm, as: GuestSetupCagesResponse.self).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "setup_cages failed")
        }
        return res
    }

    public func teardownCages(on vm: VZVirtualMachine) async throws {
        struct SimpleAck: Decodable, Sendable { let ok: Bool; let error: String? }
        let res = try await request(["cmd": "teardown_cages"], on: vm, as: SimpleAck.self).value
        if !res.ok {
            throw VsockControlError.guestError(res.error ?? "teardown_cages failed")
        }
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
        cageID: String? = nil,
        argv: [String],
        environment: [String: String]? = nil,
        workingDirectory: String? = nil,
        user: String? = nil,
        timeoutSeconds: Double = 8.0,
        on vm: VZVirtualMachine
    ) async throws -> VsockTimedResult<GuestCageExecResponse> {
        var payload: [String: Any] = [
            "cmd": "cage_exec",
            "netns": netns,
            "argv": argv,
            "timeout_s": timeoutSeconds
        ]
        if let cageID, !cageID.isEmpty {
            payload["cage_id"] = cageID
        }
        if let environment, !environment.isEmpty {
            payload["env"] = environment
        }
        if let workingDirectory, !workingDirectory.isEmpty {
            payload["cwd"] = workingDirectory
        }
        if let user, !user.isEmpty {
            payload["user"] = user
        }
        let res = try await request(
            payload,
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

    /// Calibrates Guest Linux `CLOCK_REALTIME` in-place over `AF_VSOCK:5000` (zero external NTP / zero network sockets).
    public func syncGuestClock(
        on vm: VZVirtualMachine,
        overrideUnixSeconds: Int64? = nil,
        overrideUnixNanos: Int64? = nil
    ) async throws -> VsockTimedResult<GuestClockSyncResponse> {
        let targetSec: Int64
        let targetNsec: Int64
        if let overrideUnixSeconds {
            targetSec = overrideUnixSeconds
            targetNsec = overrideUnixNanos ?? 0
        } else {
            var ts = Darwin.timespec()
            if Darwin.clock_gettime(CLOCK_REALTIME, &ts) == 0 {
                targetSec = Int64(ts.tv_sec)
                targetNsec = Int64(ts.tv_nsec)
            } else {
                let now = Date().timeIntervalSince1970
                let secPart = floor(now)
                targetSec = Int64(secPart)
                targetNsec = Int64((now - secPart) * 1_000_000_000.0)
            }
        }
        let timed = try await request(
            [
                "cmd": "sync_clock",
                "unix_seconds": targetSec,
                "unix_nanos": targetNsec
            ],
            on: vm,
            as: GuestClockSyncResponse.self
        )
        if !timed.value.ok {
            throw VsockControlError.guestError(timed.value.error ?? "sync_clock failed")
        }
        return timed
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

    private nonisolated static func readLine(
        fd: Int32,
        maxBytes: Int = VsockControlClient.maxControlLineBytes
    ) throws -> Data {
        var buffer = Data()
        buffer.reserveCapacity(4096)
        var chunk = [UInt8](repeating: 0, count: 65536)
        while buffer.count <= maxBytes {
            let n = chunk.withUnsafeMutableBytes { rawBuf in
                Darwin.read(fd, rawBuf.baseAddress!, rawBuf.count)
            }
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
            if let relNewline = chunk[0..<n].firstIndex(of: 0x0A) {
                if buffer.count + relNewline > maxBytes {
                    throw VsockControlError.ioFailure("response exceeded \(maxBytes) bytes")
                }
                if relNewline > 0 {
                    buffer.append(contentsOf: chunk[0..<relNewline])
                }
                return buffer
            }
            if buffer.count + n > maxBytes {
                throw VsockControlError.ioFailure("response exceeded \(maxBytes) bytes")
            }
            buffer.append(contentsOf: chunk[0..<n])
        }
        throw VsockControlError.ioFailure("response exceeded \(maxBytes) bytes")
    }
}
