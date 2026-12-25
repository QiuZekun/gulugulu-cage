import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  EnginePowerEventKind,
  GuestClockSyncSnapshot,
  HostMemoryFootprintSnapshot,
  KillSwitchLockReason,
  PreflightFailureCode,
  PreflightResult
} from '../shared/types';
import {
  CANONICAL_ENGINE_ARTIFACT_FILENAMES,
  MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION,
  TRUSTED_ENGINE_IDENTITIES_FILENAME,
  TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION,
  captureRegularFileStatWitness,
  isEnginePersistentDataDiskVersionSupported,
  parseEngineManifest,
  readTrustedEngineIdentities,
  resolveVerifiedEngineArtifactDigests,
  writeTrustedEngineIdentity,
  type EngineDirStatWitness
} from './engineOnboardingService';

export interface PreflightProbeRpcParams {
  cage_id: string;
  expected_country: string;
  upstream_proxy?: string;
  relay_proxy?: string;
  probe_url?: string;
  timeout_ms?: number;
  enforce_kill_switch?: boolean;
}

interface RawPreflightProbeRpcResponse {
  cage_id: string;
  ok: boolean;
  blocked: boolean;
  is_mock?: boolean;
  code: 'OK' | PreflightFailureCode;
  expected_country: string;
  actual_country: string | null;
  exit_ip: string | null;
  city: string | null;
  timezone?: string | null;
  asn: string | null;
  org: string | null;
  dns_pop: string | null;
  latency_ms: number | null;
  probe_source: string | null;
  redacted_proxy: string;
  reason: string;
  checked_at: string;
}

export interface LocalMockProxyMetricsSnapshot {
  boundPort: number;
  isRunning: boolean;
  acceptedConnections: number;
  httpIdentityResponses: number;
  preflightJsonRequests: number;
  targetPageRequests: number;
  tcpDnsQueries: number;
  rejectedNonTcpCommands: number;
  oauthAuthorizeRedirects?: number;
  oauthRejectedRequests?: number;
}

export interface CageOpenUrlNotification {
  seq?: number;
  cage_id: string;
  url: string;
  callback_port?: number | null;
  callback_allowlisted?: boolean;
  peer_pid?: number;
  received_at?: string;
}

export interface CageOAuthCallbackGrantInfo {
  cage_id: string;
  port: number;
  ttl_seconds: number;
  remaining_hits: number;
  expires_at: string;
}

export interface CageOAuthStatusResult {
  active_grants_by_cage: Record<string, CageOAuthCallbackGrantInfo[]>;
  recent_open_url_events: CageOpenUrlNotification[];
}

export interface BindGatewayParams {
  cage_id: string;
  upstream_proxy?: string;
  relay_proxy?: string;
  mock_region?: 'IN' | 'US';
  netns?: string;
  remote_dns_host?: string;
  remote_dns_port?: number;
  preferred_local_port?: number;
  kill_switch_engaged?: boolean;
}

export interface CageGatewayEndpointInfo {
  cage_id: string;
  netns: string;
  local_proxy_host: string;
  local_proxy_port: number;
  socks5_proxy_url: string;
  socks5h_proxy_url: string;
  http_proxy_url: string;
  vsock_port: number;
  vsock_attached: boolean;
  gateway_dns_ipv4: string;
  tun_ipv4: string;
  tun_cidr: string;
  bridge_port: number;
  remote_dns_host: string;
  remote_dns_port: number;
  relay_proxy?: string | null;
  upstream_proxy: string;
  kill_switch_engaged: boolean;
  manual_kill_switch_engaged?: boolean;
  kill_switch_reasons?: KillSwitchLockReason[];
}

export interface CageKillSwitchResult {
  cage_id: string;
  kill_switch_engaged: boolean;
  manual_kill_switch_engaged?: boolean;
  kill_switch_reasons?: KillSwitchLockReason[];
  severed_local_sessions: number;
  severed_vsock_sessions: number;
  sever_elapsed_ms: number;
  metrics?: Record<string, unknown>;
}

export interface ReconnectGatewayRpcParams {
  cage_id: string;
  expected_country: string;
  upstream_proxy: string;
  relay_proxy?: string;
  timeout_ms?: number;
  probe_url?: string;
  keep_sleep_guard_on_unreachable?: boolean;
}

export interface ReconnectGatewayRpcResult {
  ok: boolean;
  reconnected: boolean;
  cage_id: string;
  protective_lock_reason: KillSwitchLockReason | null;
  manual_kill_switch_preserved: boolean;
  preflight: PreflightResult;
  gateway: CageGatewayEndpointInfo | null;
  elapsed_ms: number;
}

export interface RawClockSyncRpcPayload {
  ok?: boolean;
  synced?: boolean;
  elapsed_ms?: number;
  vsock_rtt_ms?: number | null;
  drift_ms?: number;
  abs_drift_ms?: number;
  unix_seconds?: number;
  unix_nanos?: number;
  before_unix_seconds?: number;
  before_unix_nanos?: number;
  utc_iso?: string | null;
  error?: string | null;
}

export interface EnginePowerStateNotification {
  ok?: boolean;
  seq: number;
  event: EnginePowerEventKind;
  source: string;
  suspended: boolean;
  vm_running: boolean;
  locked_cages: string[];
  severed_local_sessions: number;
  severed_vsock_sessions: number;
  requires_preflight_revalidation: boolean;
  clock_sync: GuestClockSyncSnapshot | null;
  timestamp: string;
}

export interface StartCageContainerRpcParams {
  cage_id: string;
  timezone?: string;
  locale?: string;
  hostname?: string;
  upstream_proxy?: string;
  relay_proxy?: string;
  mock_region?: string;
}

export interface CageContainerCpuStat {
  usage_usec: number;
  user_usec: number;
  system_usec: number;
}

export interface CageContainerStatusInfo {
  ok?: boolean;
  cage_id: string;
  running: boolean;
  data_persisted?: boolean;
  anchor_pid: number | null;
  cgroup_path: string | null;
  frozen: number;
  is_frozen: boolean;
  populated?: number;
  namespaces?: Record<string, string>;
  namespace_inodes?: Record<string, number>;
  root_namespaces?: Record<string, string>;
  root_namespace_inodes?: Record<string, number>;
  cpu_stat?: CageContainerCpuStat;
  usage_usec?: number;
  process_count?: number;
  cgroup_pids?: number[];
  machine_id?: string | null;
  timezone?: string | null;
  locale?: string | null;
  hostname?: string | null;
  home_dir?: string | null;
  netns?: string | null;
  tun_ipv4?: string | null;
  gateway_ipv4?: string | null;
  vsock_port?: number | null;
  tunnel_pid?: number | null;
  start_elapsed_ms?: number;
  freeze_elapsed_ms?: number;
  thaw_elapsed_ms?: number;
  gateway?: CageGatewayEndpointInfo;
}

export interface DestroyCageContainerResult {
  ok?: boolean;
  cage_id: string;
  destroyed: boolean;
  was_frozen?: boolean;
  purged_data: boolean;
  home_deleted_verified?: boolean;
  data_preserved: boolean;
  cgroup_removed?: boolean;
  netns_removed?: boolean;
  gateway_unbound?: boolean;
  workspaces_cleared?: boolean;
}

export interface MountCageWorkspaceRpcParams {
  cage_id: string;
  mount_name: string;
  host_path: string;
  read_only?: boolean;
}

export interface CageWorkspaceMountRpcInfo {
  cage_id: string;
  mount_name: string;
  share_key: string;
  host_path: string;
  guest_path: string;
  read_only: boolean;
  guest_mounted: boolean;
  container_running?: boolean;
}

export interface UnmountCageWorkspaceRpcResult {
  cage_id: string;
  mount_name: string;
  share_key: string;
  guest_path: string;
  unmounted: boolean;
  guest_unmounted: boolean;
}

export interface ListCageWorkspacesRpcResult {
  cage_id: string;
  workspaces: CageWorkspaceMountRpcInfo[];
}

export const MAX_ENGINE_RPC_LINE_BYTES = 16 * 1024 * 1024;

export interface CageExportStateSkippedFile {
  path: string;
  reason: string;
}

export interface CageExportStateRpcResult {
  ok: boolean;
  cage_id: string;
  vm_running?: boolean;
  data_disk_attached?: boolean | null;
  data_disk_mounted?: boolean | null;
  data_exists: boolean;
  machine_id: string | null;
  home_tar_gz_b64: string;
  archive_bytes: number;
  uncompressed_bytes: number;
  file_count: number;
  included_files: string[];
  skipped_files: CageExportStateSkippedFile[];
}

export interface CageImportStateRpcParams {
  cage_id: string;
  machine_id?: string | null;
  home_tar_gz_b64?: string | null;
  stop_if_running?: boolean;
  auto_boot_vm?: boolean;
  ephemeral_rootfs?: boolean;
  data_disk_path?: string;
}

export interface CageImportStateRpcResult {
  ok: boolean;
  cage_id: string;
  vm_running?: boolean;
  data_disk_attached?: boolean | null;
  data_disk_mounted?: boolean | null;
  machine_id: string | null;
  container_stopped: boolean;
  restored_file_count: number;
  restored_files: string[];
  restored_bytes: number;
}

export interface EnsureCagePtyReadyWorkspaceItem {
  mount_name: string;
  host_path: string;
  read_only?: boolean;
}

export interface EnsureCagePtyReadyRpcParams {
  cage_id: string;
  upstream_proxy?: string;
  relay_proxy?: string;
  mock_region?: string;
  timezone?: string;
  locale?: string;
  hostname?: string;
  workspace_mounts?: EnsureCagePtyReadyWorkspaceItem[];
  ephemeral_rootfs?: boolean;
  data_disk_path?: string;
  balloon_target_mb?: number;
}

/**
 * Low-water Virtio-Balloon ceiling when 0 PTY sessions are active (pure browser mode).
 * Keeps idle headless micro-VM host `phys_footprint` around ~225 MB (strictly <= 250 MB).
 */
export const HEADLESS_IDLE_BALLOON_TARGET_MB = 448;

/**
 * High-water Virtio-Balloon ceiling while >= 1 PTY terminal session is active or launching.
 * Gives `agy` (Antigravity CLI) / Node.js / developer toolchains > 1.4 GB `MemAvailable`
 * on Apple Unified Memory, then automatically reclaims back to `HEADLESS_IDLE_BALLOON_TARGET_MB`
 * once all PTY sessions close.
 */
export const HEADLESS_ACTIVE_PTY_BALLOON_TARGET_MB = 1792;

export interface EnsureCagePtyReadyRpcResult {
  ok: boolean;
  cage_id: string;
  pty_socket_path: string;
  pty_vsock_port: number;
  balloon_target_mb?: number;
  vm_cold_booted: boolean;
  cold_boot_seconds?: number | null;
  container_cold_started: boolean;
  container_thawed: boolean;
  data_disk_attached?: boolean | null;
  data_disk_mounted?: boolean | null;
  default_cwd: string;
  home_dir: string;
  container: CageContainerStatusInfo;
  workspace_mounts: CageWorkspaceMountRpcInfo[];
}

export interface CageExecRpcParams {
  cage_id: string;
  argv: string[];
  netns?: string;
  env?: Record<string, string>;
  cwd?: string;
  user?: string;
  timeout_s?: number;
}

export interface CageExecRpcResult {
  ok: boolean;
  error?: string;
  cage_id?: string | null;
  netns?: string | null;
  entered_anchor_pid?: number | null;
  cgroup_path?: string | null;
  in_five_namespaces?: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
  elapsed_ms: number;
  vsock_rtt_ms?: number;
}

export interface EngineStatusSnapshot {
  daemon_pid: number;
  socket_path: string;
  pty_socket_path?: string;
  pty_vsock_port?: number;
  active_pty_sessions?: number;
  total_pty_sessions?: number;
  balloon_target_mb?: number;
  configured_memory_mb?: number;
  configured_storage_devices?: number;
  phys_footprint?: {
    vm_service_pid?: number | null;
    [key: string]: unknown;
  } | null;
  guest_status?: {
    ok?: boolean;
    image_version?: string | null;
    built_image_version?: string | null;
    built_image_version_error?: string | null;
    boot_id?: string | null;
    kernel?: string;
    active_pty_sessions?: number;
    user_procs?: number;
    data_disk_attached?: boolean;
    data_disk_mounted?: boolean;
    data_disk_device?: string | null;
    data_disk_fstype?: string | null;
    data_disk_formatted_on_boot?: boolean;
    data_disk_fsck_rc?: number | null;
    data_disk_error?: string | null;
    meminfo_kb?: Record<string, number>;
    [key: string]: unknown;
  } | null;
  engine_dir: string;
  data_disk_path?: string | null;
  diskless_preflight?: boolean;
  total_vm_boots?: number;
  diskless_vm_boots?: number;
  data_disk_attached_vm_boots?: number;
  ephemeral_rootfs_path?: string | null;
  already_running?: boolean;
  boot_instance_id?: string | null;
  manifest_image_version?: string | null;
  created_new_data_disk?: boolean;
  effective_kernel_cmdline?: string | null;
  vm_state: string;
  vm_running: boolean;
  cold_boot_seconds?: number | null;
  vsock_ping_rtt_ms?: number | null;
  cages: Array<Record<string, unknown>>;
  mock_proxies: {
    enabled: boolean;
    cage_a_proxy_url?: string;
    cage_b_proxy_url?: string;
    proxy_a_metrics?: LocalMockProxyMetricsSnapshot;
    proxy_b_metrics?: LocalMockProxyMetricsSnapshot;
  };
}

interface RawMemoryFootprintRpcResponse {
  electron_pids: number[];
  electron_process_count: number;
  electron_phys_footprint_bytes: number;
  electron_phys_footprint_mb: number;
  electron_resident_bytes: number;
  electron_resident_mb: number;
  daemon_pid: number;
  daemon_phys_footprint_bytes: number;
  daemon_phys_footprint_mb: number;
  vm_service_pid: number | null;
  vm_service_phys_footprint_bytes: number;
  vm_service_phys_footprint_mb: number;
  vm_running: boolean;
  vm_state: string;
  total_phys_footprint_bytes: number;
  total_phys_footprint_mb: number;
  total_resident_bytes: number;
  total_resident_mb: number;
  sampled_at: string;
}

export interface EngineHostClientOptions {
  binaryPath: string;
  engineDir: string;
  liveMode: boolean;
  socketPath?: string;
  dataDiskPath?: string;
  userDataDir?: string;
  trustedIdentitiesPath?: string;
}

export interface EngineIdentityPreflightResult {
  identityKey: string;
  builtImageVersion: string;
  trustedFromCache: boolean;
  preflightBooted: boolean;
}

interface PendingRpc {
  method: string;
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * P0-01 Invariant:
 * Whenever `dataDiskPath` is configured on the host (100% of production/workbench paths),
 * Guest MUST explicitly return boolean `data_disk_attached` AND boolean `data_disk_mounted`.
 * - Missing/undefined/null on EITHER field, OR `attached !== true`, strictly classifies as
 *   incompatible Guest protocol (`ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED`) guiding upgrade to v0.2.2+.
 * - ONLY when `attached === true` AND explicitly `mounted === false` is it classified as a
 *   persistent data disk mount / corruption fault (`DATA_DISK_NOT_MOUNTED`).
 */
export function assertGuestPersistentDataDiskMounted(
  guestDisk: {
    attached?: boolean | null;
    mounted?: boolean | null;
    error?: string | null;
  } | null | undefined,
  dataDiskPath: string | null | undefined,
  contextLabel = 'engine'
): void {
  if (!dataDiskPath || !dataDiskPath.trim()) {
    return;
  }
  if (
    !guestDisk ||
    typeof guestDisk.attached !== 'boolean' ||
    typeof guestDisk.mounted !== 'boolean'
  ) {
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 检测到无头引擎协议缺失 /dev/vdb 持久化数据盘状态字段（${contextLabel}: attached=${String(
        guestDisk?.attached
      )}, mounted=${String(
        guestDisk?.mounted
      )}），为防止笼内 HOME 与登录凭证落入临时 rootfs 丢失，请一键升级引擎至 v0.2.2+`
    );
  }
  if (guestDisk.attached !== true) {
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 检测到无头引擎未返回 /dev/vdb 持久化数据盘挂载支持（${contextLabel}: attached=${String(
        guestDisk.attached
      )}, mounted=${String(
        guestDisk.mounted
      )}），为防止笼内 HOME 与登录凭证落入临时 rootfs 丢失，请一键升级引擎至 v0.2.2+`
    );
  }
  if (guestDisk.mounted === false) {
    throw new Error(
      `DATA_DISK_NOT_MOUNTED: 持久化用户数据盘 (/dev/vdb) 挂载失败（${contextLabel}: ${String(
        guestDisk.error ?? '未知错误'
      )}），已阻断静默降级至临时盘`
    );
  }
}

export function assertEngineDirManifestSupportsPersistentDataDisk(
  engineDir: string | null | undefined,
  dataDiskPath: string | null | undefined,
  contextLabel = 'startHeadlessVM'
): void {
  if (!dataDiskPath || !dataDiskPath.trim()) {
    return;
  }
  const resolvedDir = typeof engineDir === 'string' ? engineDir.trim() : '';
  if (!resolvedDir) {
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 挂载持久化数据盘前未提供有效引擎目录 (${contextLabel})`
    );
  }
  const manifestPath = path.join(resolvedDir, 'manifest.json');
  let rawImageVersion = '';
  let parsedManifestObj: Record<string, unknown> | null = null;
  try {
    if (
      !fs.existsSync(manifestPath) ||
      !fs.lstatSync(manifestPath).isFile() ||
      fs.lstatSync(manifestPath).isSymbolicLink()
    ) {
      throw new Error('missing manifest.json');
    }
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<
      string,
      unknown
    >;
    if (parsed && typeof parsed === 'object') {
      parsedManifestObj = parsed;
      if (typeof parsed.imageVersion === 'string') {
        rawImageVersion = parsed.imageVersion.trim();
      }
    }
  } catch {
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 挂载真实用户数据盘前未读取到有效 manifest.json (${manifestPath})，已拒绝启动 VM，请升级引擎至 v0.2.2+`
    );
  }

  const cleaned = rawImageVersion.replace(/^[vV]/, '');
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(cleaned);
  const major = m ? Number(m[1]) : -1;
  const minor = m ? Number(m[2]) : -1;
  const patch = m ? Number(m[3]) : -1;
  const supported =
    Boolean(m) &&
    (major > 0 || (major === 0 && (minor > 2 || (minor === 2 && patch >= 2))));
  if (!supported) {
    const label = rawImageVersion ? `v${rawImageVersion}` : '缺失 imageVersion';
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 引擎清单版本 (${label}) 低于最低持久化数据盘安全版本 v0.2.2 (${contextLabel})，已在启动 VM 挂载真实数据盘前拦截`
    );
  }

  // Strictly enforce canonical boot artifact names ('vmlinuz', 'initrd.img', 'rootfs.ext4')
  // before any trust-cache lookup or VM start (`ENGINE_MANIFEST_NONCANONICAL_ARTIFACT`).
  parseEngineManifest(parsedManifestObj);
}

export class EngineHostClient {
  private readonly options: EngineHostClientOptions;
  private readonly runtimeDir: string;
  public readonly socketPath: string;
  public ptySocketPath: string;
  public readonly trustedIdentitiesPath: string;
  private activeEngineDir: string;

  private daemonProc: ChildProcess | null = null;
  private daemonStderrLog: string[] = [];
  private rpcSocket: net.Socket | null = null;
  private readBuffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private readonly openUrlListeners = new Set<(event: CageOpenUrlNotification) => void>();
  private readonly powerStateListeners = new Set<(event: EnginePowerStateNotification) => void>();
  private ioPumpInterval: NodeJS.Timeout | null = null;
  private stopping = false;
  private identityPreflightMutex: Promise<void> = Promise.resolve();
  private identityPreflightActiveCount = 0;
  public readonly preflightMetrics = {
    trustCacheHits: 0,
    disklessPreflightBoots: 0,
    disklessPreflightRejections: 0,
    dataDiskStartRpcCalls: 0
  };
  public daemonPid: number | null = null;
  public socketModeOctal: string | null = null;
  public ptySocketModeOctal: string | null = null;

  constructor(options: EngineHostClientOptions) {
    this.options = options;
    this.activeEngineDir = path.resolve(options.engineDir);
    const shortTag = crypto.randomBytes(3).toString('hex');
    if (options.socketPath) {
      this.socketPath = options.socketPath;
      this.runtimeDir = path.dirname(options.socketPath);
      const base = path.basename(options.socketPath);
      this.ptySocketPath =
        base === 'engine.sock'
          ? path.join(this.runtimeDir, 'pty.sock')
          : path.join(this.runtimeDir, `${path.parse(base).name}-pty.sock`);
    } else {
      // Keep Unix Domain Socket path well under macOS 104-byte sun_path limit.
      this.runtimeDir = path.join('/tmp', `gulu-${process.pid}-${shortTag}`);
      this.socketPath = path.join(this.runtimeDir, 'engine.sock');
      this.ptySocketPath = path.join(this.runtimeDir, 'pty.sock');
    }
    const baseTrustDir = options.userDataDir
      ? path.resolve(options.userDataDir)
      : options.dataDiskPath
        ? path.dirname(path.resolve(options.dataDiskPath))
        : this.runtimeDir;
    this.trustedIdentitiesPath = options.trustedIdentitiesPath
      ? path.resolve(options.trustedIdentitiesPath)
      : path.join(baseTrustDir, TRUSTED_ENGINE_IDENTITIES_FILENAME);
  }

  public async start(): Promise<EngineStatusSnapshot> {
    if (!fs.existsSync(this.options.binaryPath)) {
      throw new Error(
        `gulugulu-engine-host binary not found at ${this.options.binaryPath}. Run 'make build-engine-host' first.`
      );
    }

    fs.mkdirSync(this.runtimeDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.runtimeDir, 0o700);
    if (fs.existsSync(this.socketPath)) {
      fs.rmSync(this.socketPath, { force: true });
    }
    if (fs.existsSync(this.ptySocketPath)) {
      fs.rmSync(this.ptySocketPath, { force: true });
    }

    const args = [
      '--socket',
      this.socketPath,
      '--engine-dir',
      this.options.engineDir,
      '--trusted-identities',
      this.trustedIdentitiesPath
    ];
    if (this.options.dataDiskPath) {
      args.push('--data-disk', this.options.dataDiskPath);
    }
    if (!this.options.liveMode) {
      args.push('--mock-proxies');
    }

    this.stopping = false;
    this.daemonStderrLog = [];
    const child = spawn(this.options.binaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.daemonProc = child;
    this.daemonPid = child.pid ?? null;

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      this.appendLog(chunk);
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      this.appendLog(chunk);
    });

    let earlyExitError: Error | null = null;
    child.once('exit', (code, signal) => {
      if (!this.stopping) {
        earlyExitError = new Error(
          `gulugulu-engine-host exited unexpectedly (code=${code}, signal=${signal}):\n${this.getRecentLogs()}`
        );
      }
    });

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (earlyExitError) {
        throw earlyExitError;
      }
      if (fs.existsSync(this.socketPath)) {
        const st = fs.lstatSync(this.socketPath);
        if (st.isSocket()) {
          const perm = st.mode & 0o777;
          this.socketModeOctal = `0${perm.toString(8)}`;
          if (perm !== 0o600) {
            throw new Error(
              `Security violation: expected ${this.socketPath} permissions 0600, got ${this.socketModeOctal}`
            );
          }
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 30));
    }

    if (!this.socketModeOctal) {
      throw new Error(
        `Timed out waiting for gulugulu-engine-host Unix Domain Socket at ${this.socketPath}:\n${this.getRecentLogs()}`
      );
    }

    await this.connectSocket();
    const status = await this.getStatus(false);
    this.daemonPid = status.daemon_pid ?? this.daemonPid;
    if (status.pty_socket_path) {
      this.ptySocketPath = status.pty_socket_path;
    }
    if (fs.existsSync(this.ptySocketPath)) {
      const ptySt = fs.lstatSync(this.ptySocketPath);
      if (!ptySt.isSocket()) {
        throw new Error(`Expected PTY Unix Domain Socket at ${this.ptySocketPath}`);
      }
      const ptyPerm = ptySt.mode & 0o777;
      this.ptySocketModeOctal = `0${ptyPerm.toString(8)}`;
      if (ptyPerm !== 0o600) {
        throw new Error(
          `Security violation: expected ${this.ptySocketPath} permissions 0600, got ${this.ptySocketModeOctal}`
        );
      }
    } else {
      throw new Error(`Missing PTY Unix Domain Socket at ${this.ptySocketPath}`);
    }
    return status;
  }

  private appendLog(chunk: string): void {
    for (const line of chunk.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) {
        this.daemonStderrLog.push(trimmed);
        if (this.daemonStderrLog.length > 80) {
          this.daemonStderrLog.shift();
        }
      }
    }
  }

  public getRecentLogs(): string {
    return this.daemonStderrLog.join('\n');
  }

  private async connectSocket(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const sock = net.createConnection({ path: this.socketPath });
      sock.setEncoding('utf8');

      const onConnectError = (err: Error) => {
        sock.destroy();
        reject(new Error(`Failed connecting to ${this.socketPath}: ${err.message}`));
      };

      sock.once('error', onConnectError);
      sock.once('connect', () => {
        sock.removeListener('error', onConnectError);
        this.rpcSocket = sock;
        this.installSocketHandlers(sock);
        resolve();
      });
    });
  }

  private installSocketHandlers(sock: net.Socket): void {
    sock.on('data', (chunk: string) => {
      this.readBuffer += chunk;
      let newlineIdx: number;
      while ((newlineIdx = this.readBuffer.indexOf('\n')) !== -1) {
        if (newlineIdx > MAX_ENGINE_RPC_LINE_BYTES) {
          this.readBuffer = '';
          this.rejectAllPending(
            new Error(`Unix socket RPC response exceeded ${MAX_ENGINE_RPC_LINE_BYTES} bytes`)
          );
          sock.destroy();
          return;
        }
        const rawLine = this.readBuffer.slice(0, newlineIdx).trim();
        this.readBuffer = this.readBuffer.slice(newlineIdx + 1);
        if (!rawLine) {
          continue;
        }
        this.handleResponseLine(rawLine);
      }
      if (this.readBuffer.length > MAX_ENGINE_RPC_LINE_BYTES) {
        this.readBuffer = '';
        this.rejectAllPending(
          new Error(`Unix socket RPC read buffer exceeded ${MAX_ENGINE_RPC_LINE_BYTES} bytes`)
        );
        sock.destroy();
      }
    });

    sock.on('error', (err: Error) => {
      if (!this.stopping) {
        this.rejectAllPending(new Error(`Unix socket error: ${err.message}`));
      }
    });

    sock.on('close', () => {
      if (!this.stopping) {
        this.rejectAllPending(new Error('gulugulu-engine-host Unix socket closed unexpectedly'));
      }
    });
  }

  private handleResponseLine(rawLine: string): void {
    let parsed: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      ok?: boolean;
      result?: unknown;
      error?: { code?: number; message?: string };
    };
    try {
      parsed = JSON.parse(rawLine);
    } catch (err) {
      return;
    }

    if (parsed.id === undefined && typeof parsed.method === 'string') {
      if (parsed.method === 'cage.open_url' && parsed.params) {
        const cageId = String(parsed.params.cage_id ?? '').trim();
        const url = String(parsed.params.url ?? '').trim();
        if (cageId && url) {
          const evt: CageOpenUrlNotification = {
            seq: typeof parsed.params.seq === 'number' ? parsed.params.seq : undefined,
            cage_id: cageId,
            url,
            callback_port:
              typeof parsed.params.callback_port === 'number'
                ? parsed.params.callback_port
                : null,
            callback_allowlisted: Boolean(parsed.params.callback_allowlisted),
            peer_pid:
              typeof parsed.params.peer_pid === 'number' ? parsed.params.peer_pid : undefined,
            received_at:
              typeof parsed.params.received_at === 'string'
                ? parsed.params.received_at
                : undefined
          };
          for (const listener of [...this.openUrlListeners]) {
            try {
              listener(evt);
            } catch {
              // Isolate listener errors
            }
          }
        }
      } else if (parsed.method === 'engine.power_state' && parsed.params) {
        const evt = EngineHostClient.normalizePowerStatePayload(parsed.params);
        for (const listener of [...this.powerStateListeners]) {
          try {
            listener(evt);
          } catch {
            // Isolate listener errors
          }
        }
      }
      return;
    }

    if (typeof parsed.id !== 'number') {
      return;
    }
    const entry = this.pending.get(parsed.id);
    if (!entry) {
      return;
    }
    this.pending.delete(parsed.id);
    clearTimeout(entry.timer);
    this.syncIoPumpInterval();

    if (parsed.ok) {
      entry.resolve(parsed.result);
    } else {
      const code = parsed.error?.code ?? -32000;
      const msg = parsed.error?.message ?? 'Unknown JSON-RPC error';
      entry.reject(new Error(`RPC '${entry.method}' failed (${code}): ${msg}`));
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
    this.syncIoPumpInterval();
  }

  /**
   * Electron's macOS NSApplication <-> libuv NodeBindingsMac kqueue integration can occasionally
   * miss an edge-triggered AF_UNIX socket wakeup when BrowserWindow is hidden and another loopback
   * socket closes in the same tick. Keeping a lightweight 20ms pump active ONLY while >=1 RPC is
   * in-flight guarantees deterministic libuv I/O polling with zero idle CPU overhead.
   */
  private syncIoPumpInterval(): void {
    if (this.pending.size > 0 && !this.stopping) {
      if (!this.ioPumpInterval) {
        this.ioPumpInterval = setInterval(() => {
          if (this.pending.size === 0 || this.stopping) {
            this.syncIoPumpInterval();
          }
        }, 20);
      }
    } else if (this.ioPumpInterval) {
      clearInterval(this.ioPumpInterval);
      this.ioPumpInterval = null;
    }
  }

  public async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15000
  ): Promise<T> {
    const sock = this.rpcSocket;
    if (!sock || sock.destroyed) {
      throw new Error(`EngineHostClient socket is not connected (calling '${method}')`);
    }

    const reqId = this.nextId++;
    const payload =
      JSON.stringify({
        jsonrpc: '2.0',
        id: reqId,
        method,
        params
      }) + '\n';

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        this.syncIoPumpInterval();
        reject(new Error(`RPC '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(reqId, {
        method,
        resolve: (val) => resolve(val as T),
        reject,
        timer
      });
      this.syncIoPumpInterval();

      sock.write(payload, 'utf8', (writeErr) => {
        if (writeErr) {
          clearTimeout(timer);
          this.pending.delete(reqId);
          this.syncIoPumpInterval();
          reject(new Error(`Failed writing RPC '${method}': ${writeErr.message}`));
        }
      });
    });
  }

  public async getStatus(includeGuestPing = false): Promise<EngineStatusSnapshot> {
    return this.call<EngineStatusSnapshot>('engine.status', {
      include_guest_ping: includeGuestPing
    });
  }

  public getDataDiskPath(): string | undefined {
    return this.options.dataDiskPath;
  }

  public isIdentityPreflightInProgress(): boolean {
    return this.identityPreflightActiveCount > 0;
  }

  private static isSameEngineDirStatWitness(
    a: EngineDirStatWitness | undefined,
    b: EngineDirStatWitness
  ): boolean {
    if (!a || path.resolve(a.engineDir) !== path.resolve(b.engineDir)) {
      return false;
    }
    const eq = (
      x: EngineDirStatWitness['vmlinuz'] | undefined,
      y: EngineDirStatWitness['vmlinuz']
    ): boolean =>
      Boolean(
        x &&
          x.dev === y.dev &&
          x.ino === y.ino &&
          x.size === y.size &&
          x.mtimeNs === y.mtimeNs &&
          x.ctimeNs === y.ctimeNs
      );
    return eq(a.vmlinuz, b.vmlinuz) && eq(a.initrd, b.initrd) && eq(a.rootfs, b.rootfs);
  }

  /**
   * P0-02 Mandatory Pre-Mount Diskless Identity Preflight & Digest Trust Binding:
   * Before ANY VM is allowed to boot with a real user persistent data disk (`cages-data.ext4`),
   * computes/verifies the actual on-disk (`vmlinuz`, `initrd.img`, `rootfs.ext4`) SHA-256 triplet
   * and looks up `<userData>/trusted-engine-identities.json`.
   * - On trust HIT: verifies `builtImageVersion >= 0.2.2` and `=== manifest.imageVersion` with 0 extra VM boots.
   * - On trust MISS: boots a one-shot DISKLESS preflight VM (`data_disk_path: null`, `diskless_preflight: true`),
   *   queries Guest `built_image_version` over vsock, immediately stops & destroys the preflight VM,
   *   and records the digest binding ONLY if `built_image_version` is non-empty, `>= 0.2.2`, and `=== manifest.imageVersion`.
   */
  public async ensureEngineIdentityPreflighted(
    rawEngineDir?: string,
    options?: {
      expectedManifestVersion?: string;
      dataDiskPath?: string | null;
      contextLabel?: string;
    }
  ): Promise<EngineIdentityPreflightResult> {
    const runLocked = async (): Promise<EngineIdentityPreflightResult> => {
      const targetEngineDir = path.resolve(rawEngineDir ?? this.activeEngineDir);
      const effectiveDataDisk =
        options?.dataDiskPath === null
          ? undefined
          : (options?.dataDiskPath ?? this.options.dataDiskPath ?? 'cages-data.ext4');
      assertEngineDirManifestSupportsPersistentDataDisk(
        targetEngineDir,
        effectiveDataDisk,
        options?.contextLabel ?? 'ensureEngineIdentityPreflighted'
      );

      const resolved = await resolveVerifiedEngineArtifactDigests(targetEngineDir);
      if (
        resolved.manifest.artifacts.vmlinuz.filename !==
          CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz ||
        resolved.manifest.artifacts.initrd.filename !==
          CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd ||
        resolved.manifest.artifacts.rootfs.filename !==
          CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs
      ) {
        throw new Error(
          `ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: 目标引擎目录 (${targetEngineDir}) 清单包含非规范组件文件名`
        );
      }
      const expectedVersion = (
        options?.expectedManifestVersion ?? resolved.manifest.imageVersion
      ).trim();
      if (!isEnginePersistentDataDiskVersionSupported(expectedVersion)) {
        throw new Error(
          `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 目标引擎清单版本 (v${
            expectedVersion || 'missing'
          }) 低于最低持久化数据盘安全版本 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}`
        );
      }
      if (expectedVersion !== resolved.manifest.imageVersion) {
        throw new Error(
          `ENGINE_VERSION_MISMATCH: 目标引擎目录清单版本 (${resolved.manifest.imageVersion}) 与期望版本 (${expectedVersion}) 不一致`
        );
      }

      const canonicalWitness: EngineDirStatWitness = {
        engineDir: targetEngineDir,
        vmlinuz: captureRegularFileStatWitness(
          path.join(targetEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz)
        ).witness,
        initrd: captureRegularFileStatWitness(
          path.join(targetEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd)
        ).witness,
        rootfs: captureRegularFileStatWitness(
          path.join(targetEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs)
        ).witness
      };
      if (
        !EngineHostClient.isSameEngineDirStatWitness(
          resolved.statWitness,
          canonicalWitness
        )
      ) {
        throw new Error(
          `ARTIFACT_SHA256_MISMATCH: 引擎组件规范路径文件见证与校验快照不一致 (${targetEngineDir})`
        );
      }

      const store = readTrustedEngineIdentities(this.trustedIdentitiesPath);
      const existing =
        store.schemaVersion === TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION
          ? store.entries[resolved.identityKey]
          : undefined;
      if (existing) {
        const cachedVer = existing.builtImageVersion.trim();
        if (!isEnginePersistentDataDiskVersionSupported(cachedVer)) {
          this.preflightMetrics.disklessPreflightRejections += 1;
          throw new Error(
            `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 本地受信记录中 Guest 固化版本 (${
              cachedVer || 'missing'
            }) 低于最低安全要求 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}，已拒绝挂载真实用户数据盘`
          );
        }
        if (cachedVer !== expectedVersion) {
          this.preflightMetrics.disklessPreflightRejections += 1;
          throw new Error(
            `ENGINE_VERSION_MISMATCH: 实测 Guest 镜像固化版本 built_image_version (${cachedVer}) 与目标清单版本 (${expectedVersion}) 不一致，已在挂载真实用户数据盘前拦截`
          );
        }
        if (
          !EngineHostClient.isSameEngineDirStatWitness(
            existing.lastStatWitness,
            canonicalWitness
          )
        ) {
          writeTrustedEngineIdentity(this.trustedIdentitiesPath, {
            ...existing,
            lastStatWitness: canonicalWitness
          });
        }
        this.preflightMetrics.trustCacheHits += 1;
        return {
          identityKey: resolved.identityKey,
          builtImageVersion: cachedVer,
          trustedFromCache: true,
          preflightBooted: false
        };
      }

      // Trust MISS -> Must run one-shot DISKLESS identity preflight (`data_disk_path: null`)!
      const curSt = await this.getStatus(false);
      if (curSt.vm_running) {
        await this.stopHeadlessVM({ abortOnSyncFailure: true });
      }

      this.preflightMetrics.disklessPreflightBoots += 1;
      const preflightSnap = await this.call<EngineStatusSnapshot>(
        'engine.start',
        {
          engine_dir: targetEngineDir,
          ephemeral_rootfs: true,
          data_disk_path: null,
          diskless_preflight: true,
          balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
        },
        20000
      );

      let measuredBuiltVer = '';
      let measuredBuiltVerErr = '';
      let preflightInspectErr: Error | null = null;
      try {
        if (!preflightSnap.vm_running || preflightSnap.already_running === true) {
          throw new Error(
            `无盘身份预检 VM 未能正常全新拉起 (vm_running=${String(
              preflightSnap.vm_running
            )}, already_running=${String(preflightSnap.already_running)})`
          );
        }
        if (
          preflightSnap.data_disk_path !== null &&
          preflightSnap.data_disk_path !== undefined
        ) {
          throw new Error(
            `SECURITY_VIOLATION: 无盘身份预检异常携带了 data_disk_path=${String(
              preflightSnap.data_disk_path
            )}`
          );
        }
        if (
          typeof preflightSnap.configured_storage_devices === 'number' &&
          preflightSnap.configured_storage_devices !== 1
        ) {
          throw new Error(
            `SECURITY_VIOLATION: 无盘身份预检存储设备数异常 (${preflightSnap.configured_storage_devices} !== 1)`
          );
        }

        const livePreflight = preflightSnap.guest_status
          ? preflightSnap
          : await this.getStatus(true);
        const gs = livePreflight.guest_status;
        if (!livePreflight.vm_running || !gs || gs.ok === false) {
          throw new Error('无盘身份预检 VM vsock 状态探针失败');
        }
        if (gs.data_disk_attached === true) {
          throw new Error(
            'SECURITY_VIOLATION: 无盘身份预检 Guest 意外检测到 data_disk_attached=true'
          );
        }
        measuredBuiltVer =
          typeof gs.built_image_version === 'string'
            ? gs.built_image_version.trim()
            : '';
        measuredBuiltVerErr =
          typeof gs.built_image_version_error === 'string'
            ? gs.built_image_version_error.trim()
            : '';
      } catch (err) {
        preflightInspectErr = err instanceof Error ? err : new Error(String(err));
      }

      // P1-02 Strict Stop Invariant: ALWAYS tear down the diskless preflight VM immediately,
      // and NEVER swallow stop failures!
      try {
        await this.stopHeadlessVM({ forceWithoutSyncError: true });
        const afterPreflightStop = await this.getStatus(false);
        if (afterPreflightStop.vm_running || afterPreflightStop.vm_state !== 'stopped') {
          throw new Error(
            `vm_running=${String(afterPreflightStop.vm_running)}, vm_state=${String(
              afterPreflightStop.vm_state
            )}`
          );
        }
      } catch (stopErr) {
        const sMsg = stopErr instanceof Error ? stopErr.message : String(stopErr);
        const iMsg = preflightInspectErr ? `（预检异常：${preflightInspectErr.message}）` : '';
        throw new Error(
          `ENGINE_STOP_BEFORE_ROLLBACK_FAILED: 无盘身份预检 VM 停机销毁失败（${sMsg}）${iMsg}`
        );
      }

      if (preflightInspectErr) {
        throw preflightInspectErr;
      }

      if (!measuredBuiltVer) {
        this.preflightMetrics.disklessPreflightRejections += 1;
        throw new Error(
          `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 无盘身份预检拒绝启动：Guest 镜像未返回有效固化版本 built_image_version (${
            measuredBuiltVerErr || 'missing built_image_version'
          })，真实用户数据盘挂载次数为 0`
        );
      }
      if (!isEnginePersistentDataDiskVersionSupported(measuredBuiltVer)) {
        this.preflightMetrics.disklessPreflightRejections += 1;
        throw new Error(
          `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 无盘身份预检拦截旧版镜像：Guest 实测固化版本 built_image_version (${measuredBuiltVer}) 低于最低持久化数据盘安全版本 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}（外部 manifest 声明为 v${expectedVersion}），真实用户数据盘挂载次数为 0`
        );
      }
      if (measuredBuiltVer !== expectedVersion) {
        this.preflightMetrics.disklessPreflightRejections += 1;
        throw new Error(
          `ENGINE_VERSION_MISMATCH: 无盘身份预检拦截错配镜像：Guest 实测固化版本 built_image_version (${measuredBuiltVer}) 与目标清单版本 (${expectedVersion}) 不一致，真实用户数据盘挂载次数为 0`
        );
      }

      // TOCTOU verification: ensure none of the 3 canonical on-disk files mutated while the ~0.6s preflight VM ran!
      const postV = captureRegularFileStatWitness(
        path.join(targetEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz)
      );
      const postI = captureRegularFileStatWitness(
        path.join(targetEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd)
      );
      const postR = captureRegularFileStatWitness(
        path.join(targetEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs)
      );
      const postWitness: EngineDirStatWitness = {
        engineDir: targetEngineDir,
        vmlinuz: postV.witness,
        initrd: postI.witness,
        rootfs: postR.witness
      };
      if (
        !EngineHostClient.isSameEngineDirStatWitness(resolved.statWitness, postWitness)
      ) {
        throw new Error(
          'ARTIFACT_SHA256_MISMATCH: 无盘身份预检期间检测到引擎镜像组件发生并发变更，已拒绝写入受信记录'
        );
      }

      writeTrustedEngineIdentity(this.trustedIdentitiesPath, {
        identityKey: resolved.identityKey,
        vmlinuzSha256: resolved.vmlinuz.sha256,
        vmlinuzSizeBytes: resolved.vmlinuz.sizeBytes,
        initrdSha256: resolved.initrd.sha256,
        initrdSizeBytes: resolved.initrd.sizeBytes,
        rootfsSha256: resolved.rootfs.sha256,
        rootfsSizeBytes: resolved.rootfs.sizeBytes,
        builtImageVersion: measuredBuiltVer,
        verifiedAt: new Date().toISOString(),
        lastStatWitness: postWitness
      });

      return {
        identityKey: resolved.identityKey,
        builtImageVersion: measuredBuiltVer,
        trustedFromCache: false,
        preflightBooted: true
      };
    };

    this.identityPreflightActiveCount += 1;
    const next = this.identityPreflightMutex.then(runLocked, runLocked);
    this.identityPreflightMutex = next.then(
      () => {},
      () => {}
    );
    try {
      return await next;
    } finally {
      this.identityPreflightActiveCount = Math.max(
        0,
        this.identityPreflightActiveCount - 1
      );
    }
  }

  public async startHeadlessVM(params: {
    engine_dir?: string;
    ephemeral_rootfs?: boolean;
    data_disk_path?: string | null;
    diskless_preflight?: boolean;
    balloon_target_mb?: number;
    memory_mb?: number;
  } = { ephemeral_rootfs: true, balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB }): Promise<EngineStatusSnapshot> {
    const isExplicitDiskless =
      params.diskless_preflight === true || params.data_disk_path === null;
    const effectiveDataDisk = isExplicitDiskless
      ? undefined
      : (params.data_disk_path ?? this.options.dataDiskPath);
    const effectiveEngineDir = path.resolve(params.engine_dir ?? this.activeEngineDir);
    let trustedIdentityKey: string | undefined;
    if (effectiveDataDisk) {
      const trust = await this.ensureEngineIdentityPreflighted(effectiveEngineDir, {
        dataDiskPath: effectiveDataDisk,
        contextLabel: 'EngineHostClient.startHeadlessVM'
      });
      trustedIdentityKey = trust.identityKey;
      this.preflightMetrics.dataDiskStartRpcCalls += 1;
    }
    const rpcParams: Record<string, unknown> = {
      ...params,
      engine_dir: effectiveEngineDir,
      ...(isExplicitDiskless
        ? { data_disk_path: null, diskless_preflight: true }
        : effectiveDataDisk
          ? {
              data_disk_path: effectiveDataDisk,
              ...(trustedIdentityKey ? { trusted_identity_key: trustedIdentityKey } : {})
            }
          : {})
    };
    const snap = await this.call<EngineStatusSnapshot>('engine.start', rpcParams, 20000);
    if (snap.vm_running && !isExplicitDiskless) {
      this.activeEngineDir = effectiveEngineDir;
    }
    return snap;
  }

  public async syncDataDisk(
    prepareShutdown = false,
    options?: { strict?: boolean }
  ): Promise<{
    ok: boolean;
    synced?: boolean;
    data_disk_attached?: boolean;
    data_disk_mounted?: boolean;
    data_disk_unmounted_dirty?: boolean;
    device_fsync_attempted?: boolean;
    device_fsync_count?: number;
    remounted_readonly?: boolean;
    unmounted?: boolean;
    elapsed_ms?: number;
    error?: string | null;
  }> {
    return this.call(
      'engine.sync_data_disk',
      {
        prepare_shutdown: Boolean(prepareShutdown),
        ...(options?.strict !== undefined ? { strict: Boolean(options.strict) } : {})
      },
      10000
    );
  }

  public async configureSyncFaultForTesting(params: {
    error?: string | null;
    deviceFsyncError?: string | null;
    vmStopError?: string | null;
    holdBusyFd?: boolean;
  }): Promise<{
    ok: boolean;
    fault_reason: string | null;
    device_fsync_error?: string | null;
    vm_stop_error?: string | null;
    holding_busy_fd: boolean;
  }> {
    return this.call(
      'engine.test_configure_sync_fault',
      {
        error: params.error ?? null,
        device_fsync_error: params.deviceFsyncError ?? null,
        ...(params.vmStopError !== undefined ? { vm_stop_error: params.vmStopError } : {}),
        hold_busy_fd: Boolean(params.holdBusyFd)
      },
      8000
    );
  }

  public async setBalloonTarget(targetMemoryMb: number): Promise<{
    balloon_target_mb: number;
    configured_memory_mb: number;
  }> {
    return this.call(
      'engine.set_balloon',
      { target_memory_mb: Math.round(targetMemoryMb) },
      10000
    );
  }

  public async reclaimMemory(params?: {
    reclaim_balloon?: boolean;
    pulse_hold_ms?: number;
  }): Promise<{
    ok: boolean;
    vm_running: boolean;
    reclaimed: boolean;
    reclaimed_cached_kb?: number;
    balloon_pulsed?: boolean;
    balloon_previous_target_mb?: number;
    balloon_pulse_target_mb?: number;
    balloon_restored_target_mb?: number;
    before_phys_footprint_mb?: number;
    after_phys_footprint_mb?: number;
    before_meminfo_kb?: Record<string, number>;
    guest_meminfo_kb?: Record<string, number>;
    before_phys_footprint?: Record<string, unknown>;
    phys_footprint?: Record<string, unknown>;
  }> {
    return this.call(
      'engine.reclaim_memory',
      (params ?? {}) as Record<string, unknown>,
      15000
    );
  }

  public async stopHeadlessVM(options?: {
    forceWithoutSyncError?: boolean;
    abortOnSyncFailure?: boolean;
  }): Promise<{
    vm_state: string;
    vm_running: boolean;
    bound_cages_preserved: string[];
  }> {
    return this.call(
      'engine.stop',
      {
        ...(options?.forceWithoutSyncError !== undefined
          ? { force_without_sync_error: Boolean(options.forceWithoutSyncError) }
          : {}),
        ...(options?.abortOnSyncFailure !== undefined
          ? { abort_on_sync_failure: Boolean(options.abortOnSyncFailure) }
          : {})
      },
      15000
    );
  }

  public async sampleMemoryFootprint(params: {
    electronPids: number[];
    fallbackRssBytesByPid?: Record<string, number>;
    budgetLimitMB?: number;
  }): Promise<HostMemoryFootprintSnapshot> {
    const budgetLimitMB = params.budgetLimitMB ?? 2560;
    const raw = await this.call<RawMemoryFootprintRpcResponse>(
      'engine.memory_footprint',
      {
        electron_pids: params.electronPids,
        fallback_rss_bytes_by_pid: params.fallbackRssBytesByPid ?? {}
      },
      5000
    );
    const totalMB = Number(raw.total_phys_footprint_mb ?? 0);
    return {
      electronPids: Array.isArray(raw.electron_pids) ? raw.electron_pids : [],
      electronProcessCount: Number(raw.electron_process_count ?? 0),
      electronPhysFootprintBytes: Number(raw.electron_phys_footprint_bytes ?? 0),
      electronPhysFootprintMB: Number(Number(raw.electron_phys_footprint_mb ?? 0).toFixed(2)),
      electronResidentBytes: Number(raw.electron_resident_bytes ?? 0),
      electronResidentMB: Number(Number(raw.electron_resident_mb ?? 0).toFixed(2)),
      daemonPid: Number(raw.daemon_pid ?? this.daemonPid ?? 0),
      daemonPhysFootprintBytes: Number(raw.daemon_phys_footprint_bytes ?? 0),
      daemonPhysFootprintMB: Number(Number(raw.daemon_phys_footprint_mb ?? 0).toFixed(2)),
      vmServicePid: typeof raw.vm_service_pid === 'number' ? raw.vm_service_pid : null,
      vmServicePhysFootprintBytes: Number(raw.vm_service_phys_footprint_bytes ?? 0),
      vmServicePhysFootprintMB: Number(Number(raw.vm_service_phys_footprint_mb ?? 0).toFixed(2)),
      vmRunning: Boolean(raw.vm_running),
      vmState: raw.vm_state || 'stopped',
      totalPhysFootprintBytes: Number(raw.total_phys_footprint_bytes ?? 0),
      totalPhysFootprintMB: Number(totalMB.toFixed(2)),
      totalPhysFootprintGB: Number((totalMB / 1024).toFixed(3)),
      totalResidentBytes: Number(raw.total_resident_bytes ?? 0),
      totalResidentMB: Number(Number(raw.total_resident_mb ?? 0).toFixed(2)),
      budgetLimitMB,
      withinBudget: totalMB <= budgetLimitMB,
      sampledAt: raw.sampled_at || new Date().toISOString()
    };
  }

  private static normalizePreflightResponse(raw: RawPreflightProbeRpcResponse): PreflightResult {
    return {
      cageId: raw.cage_id,
      ok: Boolean(raw.ok),
      blocked: Boolean(raw.blocked),
      isMock: Boolean(raw.is_mock),
      code: raw.code,
      expectedCountry: raw.expected_country,
      actualCountry: raw.actual_country ?? null,
      exitIp: raw.exit_ip ?? null,
      city: raw.city ?? null,
      timezone: raw.timezone ?? null,
      asn: raw.asn ?? null,
      org: raw.org ?? null,
      dnsPop: raw.dns_pop ?? null,
      latencyMs: typeof raw.latency_ms === 'number' ? raw.latency_ms : null,
      probeSource: raw.probe_source ?? null,
      redactedProxy: raw.redacted_proxy ?? '',
      reason: raw.reason ?? '',
      checkedAt: raw.checked_at ?? new Date().toISOString()
    };
  }

  public static normalizeClockSyncPayload(
    raw: RawClockSyncRpcPayload | null | undefined
  ): GuestClockSyncSnapshot | null {
    if (!raw || typeof raw !== 'object') {
      return null;
    }
    const driftMs = Number(raw.drift_ms ?? 0);
    const absDriftMs =
      typeof raw.abs_drift_ms === 'number' ? raw.abs_drift_ms : Math.abs(driftMs);
    return {
      ok: Boolean(raw.ok),
      synced: raw.synced !== undefined ? Boolean(raw.synced) : Boolean(raw.ok),
      elapsedMs: Number(Number(raw.elapsed_ms ?? 0).toFixed(3)),
      vsockRttMs: typeof raw.vsock_rtt_ms === 'number' ? Number(raw.vsock_rtt_ms.toFixed(3)) : null,
      driftMs: Number(driftMs.toFixed(3)),
      absDriftMs: Number(absDriftMs.toFixed(3)),
      unixSeconds: Number(raw.unix_seconds ?? 0),
      unixNanos: Number(raw.unix_nanos ?? 0),
      utcIso: typeof raw.utc_iso === 'string' ? raw.utc_iso : null,
      error: typeof raw.error === 'string' && raw.error.length > 0 ? raw.error : null
    };
  }

  private static normalizePowerStatePayload(
    raw: Record<string, unknown>
  ): EnginePowerStateNotification {
    const rawEvent = String(raw.event ?? 'resume')
      .trim()
      .toLowerCase()
      .replace(/-/g, '_');
    const event: EnginePowerEventKind =
      rawEvent === 'suspend' || rawEvent === 'network_change' ? rawEvent : 'resume';
    return {
      ok: raw.ok !== undefined ? Boolean(raw.ok) : true,
      seq: typeof raw.seq === 'number' ? raw.seq : 0,
      event,
      source: typeof raw.source === 'string' ? raw.source : 'rpc',
      suspended: Boolean(raw.suspended),
      vm_running: Boolean(raw.vm_running),
      locked_cages: Array.isArray(raw.locked_cages)
        ? raw.locked_cages.map((x) => String(x))
        : [],
      severed_local_sessions: Number(raw.severed_local_sessions ?? 0),
      severed_vsock_sessions: Number(raw.severed_vsock_sessions ?? 0),
      requires_preflight_revalidation: Boolean(raw.requires_preflight_revalidation),
      clock_sync: EngineHostClient.normalizeClockSyncPayload(
        raw.clock_sync as RawClockSyncRpcPayload | null | undefined
      ),
      timestamp:
        typeof raw.timestamp === 'string' ? raw.timestamp : new Date().toISOString()
    };
  }

  public async preflightProbe(params: PreflightProbeRpcParams): Promise<PreflightResult> {
    const timeoutMs = (params.timeout_ms ?? 7000) + 8000;
    const raw = await this.call<RawPreflightProbeRpcResponse>(
      'cage.preflight_probe',
      params as unknown as Record<string, unknown>,
      timeoutMs
    );
    return EngineHostClient.normalizePreflightResponse(raw);
  }

  public async bindGateway(params: BindGatewayParams): Promise<CageGatewayEndpointInfo> {
    return this.call<CageGatewayEndpointInfo>(
      'cage.bind_gateway',
      params as unknown as Record<string, unknown>
    );
  }

  public async unbindGateway(cageId: string): Promise<{ cage_id: string; unbound: boolean }> {
    return this.call('cage.unbind_gateway', { cage_id: cageId });
  }

  public async setKillSwitch(
    cageId: string,
    engaged: boolean,
    options?: {
      reason?: KillSwitchLockReason;
      clearProtectiveLocks?: boolean;
    }
  ): Promise<CageKillSwitchResult> {
    return this.call<CageKillSwitchResult>('cage.set_kill_switch', {
      cage_id: cageId,
      engaged,
      ...(options?.reason ? { reason: options.reason } : {}),
      ...(options?.clearProtectiveLocks !== undefined
        ? { clear_protective_locks: Boolean(options.clearProtectiveLocks) }
        : {})
    });
  }

  public async reconnectGateway(
    params: ReconnectGatewayRpcParams
  ): Promise<ReconnectGatewayRpcResult> {
    const timeoutMs = (params.timeout_ms ?? 7000) + 8000;
    const raw = await this.call<{
      ok: boolean;
      reconnected: boolean;
      cage_id: string;
      protective_lock_reason?: KillSwitchLockReason | null;
      manual_kill_switch_preserved?: boolean;
      preflight: RawPreflightProbeRpcResponse;
      gateway?: CageGatewayEndpointInfo | null;
      elapsed_ms?: number;
    }>('cage.reconnect_gateway', params as unknown as Record<string, unknown>, timeoutMs);

    return {
      ok: Boolean(raw.ok),
      reconnected: Boolean(raw.reconnected),
      cage_id: raw.cage_id,
      protective_lock_reason: raw.protective_lock_reason ?? null,
      manual_kill_switch_preserved: Boolean(raw.manual_kill_switch_preserved),
      preflight: EngineHostClient.normalizePreflightResponse(raw.preflight),
      gateway: raw.gateway ?? null,
      elapsed_ms: Number(raw.elapsed_ms ?? 0)
    };
  }

  public async powerEvent(
    event: EnginePowerEventKind
  ): Promise<EnginePowerStateNotification> {
    const raw = await this.call<Record<string, unknown>>(
      'engine.power_event',
      { event },
      15000
    );
    return EngineHostClient.normalizePowerStatePayload(raw);
  }

  public async syncGuestClock(params?: {
    unix_seconds?: number;
    unix_nanos?: number;
  }): Promise<GuestClockSyncSnapshot> {
    const raw = await this.call<RawClockSyncRpcPayload>(
      'engine.sync_clock',
      (params ?? {}) as Record<string, unknown>,
      10000
    );
    return (
      EngineHostClient.normalizeClockSyncPayload(raw) ?? {
        ok: false,
        synced: false,
        elapsedMs: 0,
        driftMs: 0,
        absDriftMs: 0,
        unixSeconds: 0,
        unixNanos: 0,
        utcIso: null,
        error: 'empty_clock_sync_response'
      }
    );
  }

  public onPowerState(
    listener: (event: EnginePowerStateNotification) => void
  ): () => void {
    this.powerStateListeners.add(listener);
    return () => {
      this.powerStateListeners.delete(listener);
    };
  }

  public async spawnDynamicMockProxy(params: {
    region: string;
    port?: number;
    ip?: string;
    city?: string;
    timezone?: string;
  }): Promise<{
    ok: boolean;
    id: string;
    region: string;
    city?: string;
    timezone?: string;
    host: string;
    port: number;
    proxy_url: string;
    exit_ip: string;
  }> {
    return this.call('mock_proxy.control', {
      action: 'spawn',
      region: params.region,
      ...(params.port !== undefined ? { port: params.port } : {}),
      ...(params.ip ? { ip: params.ip } : {}),
      ...(params.city ? { city: params.city } : {}),
      ...(params.timezone ? { timezone: params.timezone } : {})
    });
  }

  public async stopDynamicMockProxy(id: string): Promise<{
    ok: boolean;
    id: string;
    stopped: boolean;
  }> {
    return this.call('mock_proxy.control', {
      action: 'stop',
      id
    });
  }

  public async startContainer(
    params: StartCageContainerRpcParams
  ): Promise<CageContainerStatusInfo> {
    return this.call<CageContainerStatusInfo>(
      'cage.start_container',
      params as unknown as Record<string, unknown>,
      20000
    );
  }

  public async freezeContainer(
    cageId: string,
    timeoutSeconds = 5.0
  ): Promise<CageContainerStatusInfo> {
    return this.call<CageContainerStatusInfo>(
      'cage.freeze',
      { cage_id: cageId, timeout_s: timeoutSeconds },
      Math.max(10000, Math.round(timeoutSeconds * 1000) + 5000)
    );
  }

  public async thawContainer(
    cageId: string,
    timeoutSeconds = 5.0
  ): Promise<CageContainerStatusInfo> {
    return this.call<CageContainerStatusInfo>(
      'cage.thaw',
      { cage_id: cageId, timeout_s: timeoutSeconds },
      Math.max(10000, Math.round(timeoutSeconds * 1000) + 5000)
    );
  }

  public async getContainerStatus(cageId: string): Promise<CageContainerStatusInfo> {
    return this.call<CageContainerStatusInfo>(
      'cage.container_status',
      { cage_id: cageId },
      8000
    );
  }

  /**
   * Queries container status when the headless micro-VM is running, or returns `null`
   * gracefully without throwing if the headless VM is stopped / unavailable.
   */
  public async tryGetContainerStatus(cageId: string): Promise<CageContainerStatusInfo | null> {
    if (!this.rpcSocket || this.rpcSocket.destroyed || this.stopping) {
      return null;
    }
    try {
      return await this.getContainerStatus(cageId);
    } catch {
      return null;
    }
  }

  public async destroyContainer(
    cageId: string,
    options: {
      purgeData?: boolean;
      unbindGateway?: boolean;
      clearWorkspaces?: boolean;
      autoBootVmForPurge?: boolean;
      dataDiskPath?: string;
    } = {}
  ): Promise<DestroyCageContainerResult> {
    const effectiveDataDisk = options.dataDiskPath ?? this.options.dataDiskPath;
    let trustedIdentityKey: string | undefined;
    if (effectiveDataDisk && options.purgeData && options.autoBootVmForPurge !== false) {
      const trust = await this.ensureEngineIdentityPreflighted(this.activeEngineDir, {
        dataDiskPath: effectiveDataDisk,
        contextLabel: 'EngineHostClient.destroyContainer'
      });
      trustedIdentityKey = trust.identityKey;
    }
    return this.call<DestroyCageContainerResult>(
      'cage.destroy_container',
      {
        cage_id: cageId,
        purge_data: Boolean(options.purgeData),
        unbind_gateway: Boolean(options.unbindGateway),
        ...(options.clearWorkspaces !== undefined
          ? { clear_workspaces: Boolean(options.clearWorkspaces) }
          : {}),
        ...(options.autoBootVmForPurge !== undefined
          ? { auto_boot_vm_for_purge: Boolean(options.autoBootVmForPurge) }
          : {}),
        ...(effectiveDataDisk ? { data_disk_path: effectiveDataDisk } : {}),
        ...(trustedIdentityKey ? { trusted_identity_key: trustedIdentityKey } : {})
      },
      25000
    );
  }

  public async mountWorkspace(
    params: MountCageWorkspaceRpcParams
  ): Promise<CageWorkspaceMountRpcInfo> {
    return this.call<CageWorkspaceMountRpcInfo>(
      'cage.mount_workspace',
      {
        cage_id: params.cage_id,
        mount_name: params.mount_name,
        host_path: params.host_path,
        read_only: Boolean(params.read_only)
      },
      15000
    );
  }

  public async unmountWorkspace(
    cageId: string,
    mountName: string
  ): Promise<UnmountCageWorkspaceRpcResult> {
    return this.call<UnmountCageWorkspaceRpcResult>(
      'cage.unmount_workspace',
      {
        cage_id: cageId,
        mount_name: mountName
      },
      15000
    );
  }

  public async listWorkspaces(cageId: string): Promise<ListCageWorkspacesRpcResult> {
    return this.call<ListCageWorkspacesRpcResult>(
      'cage.list_workspaces',
      { cage_id: cageId },
      10000
    );
  }

  public async exportCageState(
    cageId: string,
    options?: { autoBootVm?: boolean; ephemeralRootfs?: boolean; dataDiskPath?: string }
  ): Promise<CageExportStateRpcResult> {
    const effectiveDataDisk = options?.dataDiskPath ?? this.options.dataDiskPath;
    let trustedIdentityKey: string | undefined;
    if (effectiveDataDisk && options?.autoBootVm) {
      const trust = await this.ensureEngineIdentityPreflighted(this.activeEngineDir, {
        dataDiskPath: effectiveDataDisk,
        contextLabel: 'EngineHostClient.exportCageState'
      });
      trustedIdentityKey = trust.identityKey;
    }
    const res = await this.call<CageExportStateRpcResult>(
      'cage.export_state',
      {
        cage_id: cageId,
        ephemeral_rootfs: options?.ephemeralRootfs ?? true,
        ...(effectiveDataDisk ? { data_disk_path: effectiveDataDisk } : {}),
        ...(trustedIdentityKey ? { trusted_identity_key: trustedIdentityKey } : {}),
        ...(options?.autoBootVm !== undefined
          ? { auto_boot_vm: Boolean(options.autoBootVm) }
          : {})
      },
      30000
    );
    if (effectiveDataDisk && res.vm_running !== false) {
      assertGuestPersistentDataDiskMounted(
        {
          attached: res.data_disk_attached,
          mounted: res.data_disk_mounted
        },
        effectiveDataDisk,
        'exportCageState'
      );
    }
    return res;
  }

  public async importCageState(
    params: CageImportStateRpcParams
  ): Promise<CageImportStateRpcResult> {
    const effectiveDataDisk = params.data_disk_path ?? this.options.dataDiskPath;
    let trustedIdentityKey: string | undefined;
    if (effectiveDataDisk && params.auto_boot_vm !== false) {
      const trust = await this.ensureEngineIdentityPreflighted(this.activeEngineDir, {
        dataDiskPath: effectiveDataDisk,
        contextLabel: 'EngineHostClient.importCageState'
      });
      trustedIdentityKey = trust.identityKey;
    }
    const res = await this.call<CageImportStateRpcResult>(
      'cage.import_state',
      {
        cage_id: params.cage_id,
        ephemeral_rootfs: params.ephemeral_rootfs ?? true,
        ...(effectiveDataDisk ? { data_disk_path: effectiveDataDisk } : {}),
        ...(trustedIdentityKey ? { trusted_identity_key: trustedIdentityKey } : {}),
        ...(params.machine_id !== undefined ? { machine_id: params.machine_id } : {}),
        ...(params.home_tar_gz_b64 !== undefined
          ? { home_tar_gz_b64: params.home_tar_gz_b64 }
          : {}),
        ...(params.stop_if_running !== undefined
          ? { stop_if_running: Boolean(params.stop_if_running) }
          : {}),
        ...(params.auto_boot_vm !== undefined
          ? { auto_boot_vm: Boolean(params.auto_boot_vm) }
          : {})
      },
      30000
    );
    if (effectiveDataDisk) {
      assertGuestPersistentDataDiskMounted(
        {
          attached: res.data_disk_attached,
          mounted: res.data_disk_mounted
        },
        effectiveDataDisk,
        'importCageState'
      );
    }
    return res;
  }

  public async ensurePtyReady(
    params: EnsureCagePtyReadyRpcParams
  ): Promise<EnsureCagePtyReadyRpcResult> {
    const effectiveDataDisk = params.data_disk_path ?? this.options.dataDiskPath;
    let trustedIdentityKey: string | undefined;
    if (effectiveDataDisk) {
      const trust = await this.ensureEngineIdentityPreflighted(this.activeEngineDir, {
        dataDiskPath: effectiveDataDisk,
        contextLabel: 'EngineHostClient.ensurePtyReady'
      });
      trustedIdentityKey = trust.identityKey;
    }
    const rpcParams: Record<string, unknown> = {
      ...(params as unknown as Record<string, unknown>),
      ...(effectiveDataDisk ? { data_disk_path: effectiveDataDisk } : {}),
      ...(trustedIdentityKey ? { trusted_identity_key: trustedIdentityKey } : {})
    };
    const res = await this.call<EnsureCagePtyReadyRpcResult>(
      'cage.ensure_pty_ready',
      rpcParams,
      30000
    );
    if (effectiveDataDisk) {
      assertGuestPersistentDataDiskMounted(
        {
          attached: res.data_disk_attached,
          mounted: res.data_disk_mounted
        },
        effectiveDataDisk,
        'ensurePtyReady'
      );
    }
    if (res.pty_socket_path) {
      this.ptySocketPath = res.pty_socket_path;
    }
    return res;
  }

  public onCageOpenUrl(listener: (event: CageOpenUrlNotification) => void): () => void {
    this.openUrlListeners.add(listener);
    return () => {
      this.openUrlListeners.delete(listener);
    };
  }

  public async registerOAuthCallback(params: {
    cage_id: string;
    port?: number;
    oauth_url?: string;
    ttl_s?: number;
    max_hits?: number;
  }): Promise<CageOAuthCallbackGrantInfo> {
    return this.call<CageOAuthCallbackGrantInfo>(
      'cage.register_oauth_callback',
      params as unknown as Record<string, unknown>,
      8000
    );
  }

  public async revokeOAuthCallback(
    cageId: string,
    port?: number
  ): Promise<{ ok: boolean; cage_id: string; revoked_port: number | null }> {
    return this.call(
      'cage.revoke_oauth_callback',
      port !== undefined ? { cage_id: cageId, port } : { cage_id: cageId },
      8000
    );
  }

  public async getOAuthStatus(cageId?: string): Promise<CageOAuthStatusResult> {
    return this.call<CageOAuthStatusResult>(
      'cage.oauth_status',
      cageId ? { cage_id: cageId } : {},
      8000
    );
  }

  public async execInCage(params: CageExecRpcParams): Promise<CageExecRpcResult> {
    const timeoutMs = Math.max(10000, Math.round((params.timeout_s ?? 8) * 1000) + 5000);
    return this.call<CageExecRpcResult>(
      'cage.exec',
      params as unknown as Record<string, unknown>,
      timeoutMs
    );
  }

  public async stop(): Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }> {
    this.stopping = true;
    this.rejectAllPending(new Error('EngineHostClient shutting down'));

    if (this.rpcSocket) {
      try {
        this.rpcSocket.end();
        this.rpcSocket.destroy();
      } catch {
        // Ignore socket teardown errors
      }
      this.rpcSocket = null;
    }

    const child = this.daemonProc;
    this.daemonProc = null;

    let result: { exitCode: number | null; signal: NodeJS.Signals | null } = {
      exitCode: 0,
      signal: null
    };

    if (child && child.exitCode === null && child.signalCode === null) {
      result = await new Promise((resolve) => {
        const forceKillTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore
          }
        }, 6000);

        child.once('exit', (code, signal) => {
          clearTimeout(forceKillTimer);
          resolve({ exitCode: code, signal });
        });

        try {
          child.kill('SIGTERM');
        } catch {
          clearTimeout(forceKillTimer);
          resolve({ exitCode: child.exitCode, signal: child.signalCode });
        }
      });
    } else if (child) {
      result = { exitCode: child.exitCode, signal: child.signalCode };
    }

    try {
      if (!this.options.socketPath && fs.existsSync(this.runtimeDir)) {
        fs.rmSync(this.runtimeDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore temp dir cleanup errors
    }

    return result;
  }
}
