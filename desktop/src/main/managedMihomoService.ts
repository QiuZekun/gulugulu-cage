import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import YAML from 'yaml';
import type {
  CageId,
  EgressNicSnapshot,
  HostPhysicalNicInfo,
  MihomoEngineStatusSnapshot,
  ProxyLatencyTestInput,
  ProxyLatencyTestResult,
  ProxyNodeLatencyItem
} from '../shared/types';
import {
  isLoopbackOrUnspecifiedUpstreamServer,
  LOOPBACK_UPSTREAM_REJECT_REASON,
  type ProxyNodePoolService,
  type StoredProxyNodeRecord
} from './proxyNodePoolService';

const execFileAsync = promisify(execFile);

export const PINNED_MIHOMO_VERSION = 'v1.19.35';
export const PINNED_MIHOMO_DARWIN_ARM64_SHA256 =
  '059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05';

const MH_MAGIC_64_LE = 0xfeedfacf;
const FAT_MAGIC_BE = 0xcafebabe;
const CPU_TYPE_ARM64 = 0x0100000c;

const EXCLUDED_VIRTUAL_NIC_PREFIXES: readonly string[] = [
  'lo',
  'utun',
  'tun',
  'tap',
  'awdl',
  'llw',
  'bridge',
  'gif',
  'stf',
  'ap',
  'anpi',
  'vmenet',
  'feth',
  'ipsec',
  'ppp',
  'pktap',
  'vlan'
];

export interface ResolveMihomoBinaryOptions {
  isPackaged?: boolean;
  resourcesPath?: string;
  repoRoot?: string;
  verify?: boolean;
}

export interface MihomoBinaryVerificationResult {
  binaryPath: string;
  isPackaged: boolean;
  sizeBytes: number;
  sha256: string;
  machOArm64: boolean;
}

function inspectMachOArm64Header(filePath: string): boolean {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
    if (bytesRead < 8) {
      return false;
    }
    const magicLE = header.readUInt32LE(0);
    if (magicLE === MH_MAGIC_64_LE) {
      const cpuType = header.readUInt32LE(4);
      return cpuType === CPU_TYPE_ARM64;
    }
    const magicBE = header.readUInt32BE(0);
    if (magicBE === FAT_MAGIC_BE && bytesRead >= 16) {
      const nfat = Math.min(8, header.readUInt32BE(4));
      for (let i = 0; i < nfat; i++) {
        const off = 8 + i * 20;
        if (off + 4 <= bytesRead && header.readUInt32BE(off) === CPU_TYPE_ARM64) {
          return true;
        }
      }
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

function computeFileSha256Sync(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const chunk = Buffer.alloc(256 * 1024);
  try {
    while (true) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (n <= 0) {
        break;
      }
      hash.update(chunk.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex').toLowerCase();
}

export function verifyMihomoBinary(
  binaryPath: string,
  options: { isPackaged?: boolean; expectedDevSha256?: string } = {}
): MihomoBinaryVerificationResult {
  const resolved = path.resolve(binaryPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(
      `内置代理核心 mihomo 未找到（路径: ${resolved}）。开发态请先执行 make ensure-mihomo`
    );
  }
  const lst = fs.lstatSync(resolved);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new Error(`内置代理核心 mihomo 不是有效的独立常规二进制文件: ${resolved}`);
  }
  try {
    fs.accessSync(resolved, fs.constants.X_OK);
  } catch {
    throw new Error(`内置代理核心 mihomo 缺少可执行权限: ${resolved}`);
  }
  if (!inspectMachOArm64Header(resolved)) {
    throw new Error(`内置代理核心 mihomo 不是合法的 macOS Apple Silicon (arm64) Mach-O 可执行文件`);
  }

  const isPackaged = Boolean(options.isPackaged);
  const sha256 = computeFileSha256Sync(resolved);

  if (isPackaged) {
    // Packaged `.app` re-signs `Contents/Resources/bin/mihomo` (updating Mach-O __LINKEDIT signature);
    // enforce strict macOS codesign seal verification AND confirm zero virtualization entitlement.
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', resolved], {
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000
    });
  } else {
    const expectedSha = (
      options.expectedDevSha256 ?? PINNED_MIHOMO_DARWIN_ARM64_SHA256
    ).toLowerCase();
    if (sha256 !== expectedSha) {
      throw new Error(
        `内置代理核心 mihomo SHA-256 完整性校验失败（期望 ${expectedSha}，实际 ${sha256}）`
      );
    }
  }

  return {
    binaryPath: resolved,
    isPackaged,
    sizeBytes: lst.size,
    sha256,
    machOArm64: true
  };
}

/**
 * Resolves the bundled `mihomo` binary path deterministically:
 * - Packaged `.app`: strictly `<process.resourcesPath>/bin/mihomo`
 * - Development / verify mode: strictly `<repoRoot>/.build/mihomo/mihomo`
 * NEVER scans `$PATH`, Homebrew, `/usr/local/bin`, or external application bundles.
 */
export function resolveMihomoBinaryPath(options: ResolveMihomoBinaryOptions = {}): string {
  const isPackaged = options.isPackaged ?? false;
  let candidate: string;
  if (isPackaged) {
    const resPath = options.resourcesPath ?? process.resourcesPath;
    if (!resPath) {
      throw new Error('无法解析打包态 process.resourcesPath 以定位内嵌 mihomo');
    }
    candidate = path.join(resPath, 'bin', 'mihomo');
  } else {
    const repoRoot = options.repoRoot
      ? path.resolve(options.repoRoot)
      : path.resolve(__dirname, '../../..');
    candidate = path.join(repoRoot, '.build', 'mihomo', 'mihomo');
  }

  if (options.verify) {
    verifyMihomoBinary(candidate, { isPackaged });
  }
  return candidate;
}

export function isExcludedVirtualNicName(rawName: string): boolean {
  const lower = rawName.trim().toLowerCase();
  if (!lower) {
    return true;
  }
  for (const prefix of EXCLUDED_VIRTUAL_NIC_PREFIXES) {
    if (lower === prefix || lower.startsWith(prefix)) {
      // Ensure prefix matches virtual family (`lo0`, `utun4`, `tun0`, `bridge100`, `ap1`, `anpi0`, etc.)
      const tail = lower.slice(prefix.length);
      if (!tail || /^\d/.test(tail) || prefix.length >= 3) {
        return true;
      }
    }
  }
  return false;
}

function isUsablePhysicalIpv4(rawAddress: string): boolean {
  const ip = rawAddress.trim();
  if (net.isIP(ip) !== 4) {
    return false;
  }
  if (ip.startsWith('127.') || ip.startsWith('169.254.') || ip === '0.0.0.0') {
    return false;
  }
  return true;
}

export function filterPhysicalNicsFromOsInterfaces(
  interfacesMap: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
  defaultRouteIfaces: ReadonlySet<string> = new Set()
): HostPhysicalNicInfo[] {
  const out: HostPhysicalNicInfo[] = [];

  for (const [name, addrs] of Object.entries(interfacesMap)) {
    if (!name || isExcludedVirtualNicName(name) || !Array.isArray(addrs)) {
      continue;
    }
    const ipv4Entry = addrs.find(
      (a) =>
        a &&
        !a.internal &&
        (a.family === 'IPv4' || (a.family as unknown) === 4) &&
        isUsablePhysicalIpv4(a.address)
    );
    if (!ipv4Entry) {
      continue;
    }
    const isDefault = defaultRouteIfaces.has(name);
    const mac =
      typeof ipv4Entry.mac === 'string' &&
      ipv4Entry.mac &&
      ipv4Entry.mac !== '00:00:00:00:00:00'
        ? ipv4Entry.mac
        : undefined;
    out.push({
      name,
      ipv4: ipv4Entry.address,
      ...(mac ? { mac } : {}),
      isDefaultRoute: isDefault,
      displayName: `${name} (${ipv4Entry.address}${isDefault ? ' · 默认物理路由' : ''})`
    });
  }

  const enIndex = (n: string): number => {
    const m = /^en(\d+)$/i.exec(n);
    return m ? Number(m[1]) : 9999;
  };

  out.sort((a, b) => {
    if (a.isDefaultRoute !== b.isDefaultRoute) {
      return a.isDefaultRoute ? -1 : 1;
    }
    const ea = enIndex(a.name);
    const eb = enIndex(b.name);
    if (ea !== eb) {
      return ea - eb;
    }
    return a.name.localeCompare(b.name);
  });

  return out;
}

export function parseDefaultPhysicalRoutesFromNetstat(netstatStdout: string): Set<string> {
  const result = new Set<string>();
  const lines = netstatStdout.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('default ') && !line.startsWith('0.0.0.0 ')) {
      continue;
    }
    const cols = line.split(/\s+/);
    if (cols.length < 4) {
      continue;
    }
    const flags = cols[2];
    const netif = cols[3];
    // Non-IFSCOPE gateway route (`G` present, `I` absent) on a physical interface (e.g. `en0`/`en1`)
    if (flags.includes('G') && !flags.includes('I') && !isExcludedVirtualNicName(netif)) {
      result.add(netif);
    }
  }
  return result;
}

async function detectMacDefaultPhysicalRouteInterfaces(): Promise<Set<string>> {
  try {
    const { stdout } = await execFileAsync('/usr/sbin/netstat', ['-rn', '-f', 'inet'], {
      env: { PATH: '/usr/sbin:/usr/bin:/bin', LC_ALL: 'C' },
      timeout: 1500
    });
    return parseDefaultPhysicalRoutesFromNetstat(stdout);
  } catch {
    return new Set<string>();
  }
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err || !port) {
          reject(err ?? new Error('无法分配本地回环空闲端口'));
          return;
        }
        resolve(port);
      });
    });
  });
}

function waitForTcpPortListening(host: string, port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise<void>((resolve, reject) => {
    const attempt = (): void => {
      const sock = net.createConnection({ host, port });
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`等待受控 mihomo 监听 ${host}:${port} 超时`));
          return;
        }
        setTimeout(attempt, 25);
      });
    };
    attempt();
  });
}

function unixSocketHttpRequest(params: {
  socketPath: string;
  method: 'GET' | 'PUT' | 'POST' | 'DELETE';
  requestPath: string;
  bodyJson?: unknown;
  timeoutMs?: number;
}): Promise<{ statusCode: number; bodyText: string }> {
  const timeoutMs = params.timeoutMs ?? 6000;
  const payload =
    params.bodyJson !== undefined ? Buffer.from(JSON.stringify(params.bodyJson), 'utf8') : null;

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath: params.socketPath,
        path: params.requestPath,
        method: params.method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': String(payload.byteLength)
            }
          : undefined
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            bodyText: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );

    const timer = setTimeout(() => {
      req.destroy(new Error(`mihomo Unix Socket 请求超时 (${params.method} ${params.requestPath})`));
    }, timeoutMs);

    req.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.once('close', () => {
      clearTimeout(timer);
    });

    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

export type MihomoHopSpec =
  | {
      source: 'pool';
      nodeId: string;
    }
  | {
      source: 'manual';
      protocol: 'socks5' | 'http';
      host: string;
      port: number;
      username?: string;
      password?: string | null;
    };

export interface MihomoRouteSpec {
  mode: 'single' | 'chain';
  exit: MihomoHopSpec;
  relay?: MihomoHopSpec;
}

interface ActiveRouteRegistration {
  routeKey: string;
  cageId?: CageId;
  ephemeral: boolean;
  username: string;
  password: string;
  specSignature: string;
  spec: MihomoRouteSpec;
}

interface PersistedMihomoSettings {
  schemaVersion: 1;
  egressInterface: string;
}

export interface ManagedMihomoServiceOptions {
  userDataDir: string;
  poolService: ProxyNodePoolService;
  isPackaged: boolean;
  resourcesPath?: string;
  repoRoot?: string;
}

export function routeSpecRequiresMihomo(spec: MihomoRouteSpec): boolean {
  if (spec.mode === 'chain') {
    return spec.exit.source === 'pool' || spec.relay?.source === 'pool';
  }
  return spec.exit.source === 'pool';
}

function computeRouteSpecSignature(spec: MihomoRouteSpec): string {
  // Hash spec in memory so comparison never holds plaintext passwords in readable keys
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(spec), 'utf8')
    .digest('hex');
}

function strictEncodeUserInfo(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export class ManagedMihomoService {
  public readonly userDataDir: string;
  public readonly runtimeDir: string;
  public readonly runtimeYamlPath: string;
  public readonly ctlSocketPath: string;
  public readonly settingsFilePath: string;

  private readonly poolService: ProxyNodePoolService;
  private readonly isPackaged: boolean;
  private readonly resourcesPath?: string;
  private readonly repoRoot?: string;

  private configuredEgressInterface = '';
  private cachedEffectiveInterface: string | null = null;
  private childProc: ChildProcess | null = null;
  private childPid: number | null = null;
  private mixedPort: number | null = null;
  private lastReloadedAt: string | null = null;
  private lastError: string | null = null;

  private readonly routes = new Map<string, ActiveRouteRegistration>();
  private readonly latencyExtraNodeIds = new Set<string>();
  private activeLatencySessions = 0;
  private lifecycleChain: Promise<void> = Promise.resolve();
  private disposed = false;
  private readonly processExitHook: () => void;

  constructor(options: ManagedMihomoServiceOptions) {
    this.userDataDir = path.resolve(options.userDataDir);
    this.poolService = options.poolService;
    this.isPackaged = options.isPackaged;
    this.resourcesPath = options.resourcesPath;
    this.repoRoot = options.repoRoot;

    this.runtimeDir = path.join(this.userDataDir, 'mihomo');
    this.runtimeYamlPath = path.join(this.runtimeDir, 'runtime.yaml');
    this.settingsFilePath = path.join(this.userDataDir, 'mihomo-settings.json');

    const candidateSock = path.join(this.runtimeDir, 'ctl.sock');
    if (Buffer.byteLength(candidateSock, 'utf8') < 100) {
      this.ctlSocketPath = candidateSock;
    } else {
      const shortHash = crypto
        .createHash('sha256')
        .update(this.runtimeDir)
        .digest('hex')
        .slice(0, 8);
      this.ctlSocketPath = path.join('/tmp', `gulu-mh-${process.pid}-${shortHash}`, 'ctl.sock');
    }

    this.loadSettingsFromDisk();

    this.processExitHook = () => {
      this.forceKillSyncOnProcessExit();
    };
    process.once('exit', this.processExitHook);
  }

  private loadSettingsFromDisk(): void {
    try {
      if (!fs.existsSync(this.settingsFilePath)) {
        return;
      }
      const parsed = JSON.parse(
        fs.readFileSync(this.settingsFilePath, 'utf8')
      ) as Partial<PersistedMihomoSettings>;
      if (typeof parsed.egressInterface === 'string') {
        const clean = parsed.egressInterface.trim();
        if (!clean || !isExcludedVirtualNicName(clean)) {
          this.configuredEgressInterface = clean;
        }
      }
    } catch {
      // Ignore corrupt settings file and default to auto physical NIC
    }
  }

  private persistSettingsToDisk(): void {
    fs.mkdirSync(this.userDataDir, { recursive: true, mode: 0o700 });
    const payload: PersistedMihomoSettings = {
      schemaVersion: 1,
      egressInterface: this.configuredEgressInterface
    };
    const tmpPath = `${this.settingsFilePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    const fd = fs.openSync(
      tmpPath,
      fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_WRONLY,
      0o600
    );
    try {
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, this.settingsFilePath);
    fs.chmodSync(this.settingsFilePath, 0o600);
  }

  public isNicBindDisabledForTest(): boolean {
    return process.env.GULUGULU_MIHOMO_DISABLE_NIC_BIND === '1';
  }

  private isTestLoopbackUpstreamAllowed(): boolean {
    return process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM === '1';
  }

  public resolveBinaryPath(verify = false): string {
    return resolveMihomoBinaryPath({
      isPackaged: this.isPackaged,
      resourcesPath: this.resourcesPath,
      repoRoot: this.repoRoot,
      verify
    });
  }

  public async listEgressNics(): Promise<EgressNicSnapshot> {
    const defaultRoutes = await detectMacDefaultPhysicalRouteInterfaces();
    const candidates = filterPhysicalNicsFromOsInterfaces(
      os.networkInterfaces(),
      defaultRoutes
    );
    const nicBindDisabled = this.isNicBindDisabledForTest();

    let effectiveInterface: string | null = null;
    if (!nicBindDisabled) {
      if (this.configuredEgressInterface) {
        effectiveInterface = this.configuredEgressInterface;
      } else if (candidates.length > 0) {
        effectiveInterface = candidates[0].name;
      }
    }
    this.cachedEffectiveInterface = effectiveInterface;

    return {
      configuredInterface: this.configuredEgressInterface,
      effectiveInterface,
      nicBindDisabledForTest: nicBindDisabled,
      candidates
    };
  }

  public async setEgressInterface(rawInterfaceName: string): Promise<{
    nics: EgressNicSnapshot;
    engine: MihomoEngineStatusSnapshot;
  }> {
    const clean = (rawInterfaceName ?? '').trim();
    if (clean) {
      if (!/^[a-zA-Z0-9._-]{1,32}$/.test(clean)) {
        throw new Error(`无效的网卡名称 '${clean}'`);
      }
      if (isExcludedVirtualNicName(clean)) {
        throw new Error(
          `安全防套娃限制：不能绑定虚拟或隧道接口 '${clean}'（如 utun/lo0/bridge），请选择物理网卡（如 en0）或设为自动`
        );
      }
    }

    this.configuredEgressInterface = clean;
    this.persistSettingsToDisk();
    const nics = await this.listEgressNics();

    if (this.isRunning()) {
      await this.enqueueLifecycleOp(async () => {
        if (this.shouldKeepRunning()) {
          await this.syncRuntimeAndReloadOrStart();
        }
      });
    }

    return {
      nics,
      engine: this.getEngineStatus()
    };
  }

  public isRunning(): boolean {
    return Boolean(
      this.childProc &&
        this.childPid !== null &&
        this.childProc.exitCode === null &&
        !this.childProc.killed
    );
  }

  public getEngineStatus(): MihomoEngineStatusSnapshot {
    let binPath = '';
    let binExists = false;
    try {
      binPath = this.resolveBinaryPath(false);
      binExists = fs.existsSync(binPath);
    } catch {
      binExists = false;
    }

    const activeCageIds: CageId[] = [];
    for (const r of this.routes.values()) {
      if (r.cageId && !activeCageIds.includes(r.cageId)) {
        activeCageIds.push(r.cageId);
      }
    }

    const running = this.isRunning();
    return {
      running,
      pid: running ? this.childPid : null,
      mixedPort: running ? this.mixedPort : null,
      binaryPath: binPath,
      binaryExists: binExists,
      version: PINNED_MIHOMO_VERSION,
      activeRouteCount: this.routes.size,
      activeCageIds,
      configuredEgressInterface: this.configuredEgressInterface,
      effectiveEgressInterface: this.isNicBindDisabledForTest()
        ? null
        : this.cachedEffectiveInterface,
      nicBindDisabledForTest: this.isNicBindDisabledForTest(),
      lastReloadedAt: this.lastReloadedAt,
      lastError: this.lastError
    };
  }

  private enqueueLifecycleOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lifecycleChain.then(fn, fn);
    this.lifecycleChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private shouldKeepRunning(): boolean {
    return !this.disposed && (this.routes.size > 0 || this.activeLatencySessions > 0);
  }

  /**
   * Registers or updates a persistent `IN-USER` isolated route for `cageId`, lazily launching
   * the single controlled `mihomo` process if not running yet, and returns the cage's dedicated
   * loopback SOCKS5 URL (`socks5://<randomUser>:<randomPass>@127.0.0.1:<mixedPort>`).
   */
  public async bindCageRoute(cageId: CageId, spec: MihomoRouteSpec): Promise<{
    socks5Url: string;
    redactedLabel: string;
  }> {
    if (this.disposed) {
      throw new Error('ManagedMihomoService 已关闭');
    }
    if (!routeSpecRequiresMihomo(spec)) {
      throw new Error('纯手动代理无需经过 ManagedMihomoService');
    }

    const routeKey = `cage:${cageId}`;
    const sig = computeRouteSpecSignature(spec);
    const redactedLabel = this.describeRedactedRoute(spec);

    return this.enqueueLifecycleOp(async () => {
      const existing = this.routes.get(routeKey);
      if (existing && existing.specSignature === sig && this.isRunning() && this.mixedPort) {
        return {
          socks5Url: this.formatLoopbackSocksUrl(existing.username, existing.password),
          redactedLabel
        };
      }

      // Validate that spec resolves cleanly BEFORE mutating active routes
      const nicSnap = await this.listEgressNics();
      this.validateAndBuildSingleRouteEntries('probe_check', spec, nicSnap.effectiveInterface);

      const username =
        existing?.username ?? `gulu_c_${crypto.randomBytes(10).toString('hex')}`;
      const password =
        existing?.password ?? crypto.randomBytes(20).toString('hex');

      const prevEntry = existing ? { ...existing } : null;
      this.routes.set(routeKey, {
        routeKey,
        cageId,
        ephemeral: false,
        username,
        password,
        specSignature: sig,
        spec
      });

      try {
        await this.syncRuntimeAndReloadOrStart();
      } catch (err) {
        if (prevEntry) {
          this.routes.set(routeKey, prevEntry);
        } else {
          this.routes.delete(routeKey);
        }
        if (!this.shouldKeepRunning()) {
          await this.stopMihomoInternal();
        }
        throw err;
      }

      return {
        socks5Url: this.formatLoopbackSocksUrl(username, password),
        redactedLabel
      };
    });
  }

  /**
   * Releases a persistent cage route (`cage:<cageId>`). If zero pool routes and zero latency
   * tests remain active, gracefully shuts down `mihomo` back to `0 MB` idle footprint.
   */
  public async releaseCageRoute(cageId: CageId): Promise<void> {
    const routeKey = `cage:${cageId}`;
    await this.enqueueLifecycleOp(async () => {
      if (!this.routes.delete(routeKey)) {
        return;
      }
      if (!this.shouldKeepRunning()) {
        await this.stopMihomoInternal();
      } else if (this.isRunning()) {
        await this.syncRuntimeAndReloadOrStart();
      }
    });
  }

  /**
   * Acquires an isolated ephemeral `IN-USER` route for draft Pre-flight probing (`profiles:test-proxy`).
   * Caller MUST invoke `release()` in a `finally` block.
   */
  public async acquireEphemeralRoute(spec: MihomoRouteSpec): Promise<{
    socks5Url: string;
    redactedLabel: string;
    release: () => Promise<void>;
  }> {
    if (this.disposed) {
      throw new Error('ManagedMihomoService 已关闭');
    }
    const tag = crypto.randomBytes(6).toString('hex');
    const routeKey = `draft:${tag}`;
    const username = `gulu_d_${crypto.randomBytes(10).toString('hex')}`;
    const password = crypto.randomBytes(20).toString('hex');
    const sig = computeRouteSpecSignature(spec);
    const redactedLabel = this.describeRedactedRoute(spec);

    await this.enqueueLifecycleOp(async () => {
      const nicSnap = await this.listEgressNics();
      this.validateAndBuildSingleRouteEntries('draft_check', spec, nicSnap.effectiveInterface);

      this.routes.set(routeKey, {
        routeKey,
        ephemeral: true,
        username,
        password,
        specSignature: sig,
        spec
      });

      try {
        await this.syncRuntimeAndReloadOrStart();
      } catch (err) {
        this.routes.delete(routeKey);
        if (!this.shouldKeepRunning()) {
          await this.stopMihomoInternal();
        }
        throw err;
      }
    });

    let released = false;
    return {
      socks5Url: this.formatLoopbackSocksUrl(username, password),
      redactedLabel,
      release: async () => {
        if (released) {
          return;
        }
        released = true;
        await this.enqueueLifecycleOp(async () => {
          if (!this.routes.delete(routeKey)) {
            return;
          }
          if (!this.shouldKeepRunning()) {
            await this.stopMihomoInternal();
          } else if (this.isRunning()) {
            await this.syncRuntimeAndReloadOrStart();
          }
        });
      }
    };
  }

  /**
   * Batch concurrent true-protocol delay test via `external-controller-unix`
   * (`GET /proxies/<name>/delay?url=...&timeout=...`).
   */
  public async testNodesLatency(
    input: ProxyLatencyTestInput = {}
  ): Promise<ProxyLatencyTestResult> {
    const snap = this.poolService.getSnapshot();
    let candidateSummaries = snap.nodes;
    if (input.sourceId) {
      candidateSummaries = candidateSummaries.filter((n) => n.sourceId === input.sourceId);
    }
    if (Array.isArray(input.nodeIds) && input.nodeIds.length > 0) {
      const wanted = new Set(input.nodeIds);
      candidateSummaries = candidateSummaries.filter((n) => wanted.has(n.id));
    }

    if (candidateSummaries.length === 0) {
      return {
        results: [],
        pool: snap
      };
    }

    const testUrl =
      (input.url ?? '').trim() ||
      process.env.GULUGULU_MIHOMO_DELAY_TEST_URL?.trim() ||
      'https://www.gstatic.com/generate_204';
    const timeoutMs = Math.max(800, Math.min(15000, Math.round(input.timeoutMs ?? 5000)));
    const concurrency = Math.max(1, Math.min(20, Math.round(input.concurrency ?? 8)));
    const targetIds = candidateSummaries.map((n) => n.id);

    await this.enqueueLifecycleOp(async () => {
      this.activeLatencySessions += 1;
      for (const id of targetIds) {
        this.latencyExtraNodeIds.add(id);
      }
      try {
        await this.syncRuntimeAndReloadOrStart();
      } catch (err) {
        this.activeLatencySessions = Math.max(0, this.activeLatencySessions - 1);
        if (this.activeLatencySessions === 0) {
          this.latencyExtraNodeIds.clear();
        }
        if (!this.shouldKeepRunning()) {
          await this.stopMihomoInternal();
        }
        throw err;
      }
    });

    const results: ProxyNodeLatencyItem[] = new Array(targetIds.length);
    let cursor = 0;

    try {
      const runWorker = async (): Promise<void> => {
        while (true) {
          const idx = cursor++;
          if (idx >= targetIds.length) {
            return;
          }
          const nodeId = targetIds[idx];
          const proxyName = `pool_${nodeId}`;
          const testedAt = new Date().toISOString();
          try {
            const query = `/proxies/${encodeURIComponent(proxyName)}/delay?url=${encodeURIComponent(
              testUrl
            )}&timeout=${timeoutMs}`;
            const resp = await unixSocketHttpRequest({
              socketPath: this.ctlSocketPath,
              method: 'GET',
              requestPath: query,
              timeoutMs: timeoutMs + 2000
            });
            const parsed = JSON.parse(resp.bodyText || '{}') as {
              delay?: number;
              message?: string;
            };
            if (
              resp.statusCode === 200 &&
              typeof parsed.delay === 'number' &&
              parsed.delay > 0
            ) {
              results[idx] = {
                nodeId,
                ok: true,
                latencyMs: Math.round(parsed.delay),
                testedAt
              };
            } else {
              results[idx] = {
                nodeId,
                ok: false,
                latencyMs: null,
                error: parsed.message || `HTTP ${resp.statusCode}`,
                testedAt
              };
            }
          } catch (err) {
            results[idx] = {
              nodeId,
              ok: false,
              latencyMs: null,
              error: err instanceof Error ? err.message : String(err),
              testedAt
            };
          }
        }
      };

      const workers = Array.from(
        { length: Math.min(concurrency, targetIds.length) },
        () => runWorker()
      );
      await Promise.all(workers);

      const updatedPool = this.poolService.updateNodeLatencies(
        results.map((r) => ({
          nodeId: r.nodeId,
          latencyMs: r.latencyMs,
          testedAt: r.testedAt
        }))
      );

      return {
        results,
        pool: updatedPool
      };
    } finally {
      await this.enqueueLifecycleOp(async () => {
        this.activeLatencySessions = Math.max(0, this.activeLatencySessions - 1);
        if (this.activeLatencySessions === 0) {
          this.latencyExtraNodeIds.clear();
        }
        if (!this.shouldKeepRunning()) {
          await this.stopMihomoInternal();
        } else if (this.isRunning()) {
          await this.syncRuntimeAndReloadOrStart();
        }
      });
    }
  }

  public describeRedactedRoute(spec: MihomoRouteSpec): string {
    const formatHop = (hop: MihomoHopSpec): string => {
      if (hop.source === 'pool') {
        const node = this.poolService.getNodeSummaryById(hop.nodeId);
        if (node) {
          return `[节点池] ${node.name} (${node.type.toUpperCase()})`;
        }
        return `[节点池] 已删除节点 (${hop.nodeId})`;
      }
      const hostFmt =
        hop.host.includes(':') && !hop.host.startsWith('[') ? `[${hop.host}]` : hop.host;
      if (hop.username) {
        const auth = hop.password ? `${hop.username}:***` : hop.username;
        return `${hop.protocol}://${auth}@${hostFmt}:${hop.port}`;
      }
      return `${hop.protocol}://${hostFmt}:${hop.port}`;
    };

    if (spec.mode === 'chain' && spec.relay) {
      return `${formatHop(spec.relay)} → ${formatHop(spec.exit)}`;
    }
    return formatHop(spec.exit);
  }

  private formatLoopbackSocksUrl(username: string, password: string): string {
    if (!this.mixedPort) {
      throw new Error('受控 mihomo 实例端口尚未就绪');
    }
    return `socks5://${strictEncodeUserInfo(username)}:${strictEncodeUserInfo(password)}@127.0.0.1:${this.mixedPort}`;
  }

  private applyEgressNicToFirstHop(
    proxyObj: Record<string, unknown>,
    effectiveInterface: string | null
  ): void {
    delete proxyObj['interface-name'];
    if (!effectiveInterface || this.isNicBindDisabledForTest()) {
      return;
    }
    const serverStr = String(proxyObj.server ?? '');
    if (this.isTestLoopbackUpstreamAllowed() && isLoopbackOrUnspecifiedUpstreamServer(serverStr)) {
      // Only when both test flags are active on a local loopback mock server, omit interface-name
      return;
    }
    proxyObj['interface-name'] = effectiveInterface;
  }

  private materializePoolChainProxies(
    orderedHops: StoredProxyNodeRecord[],
    effectiveInterface: string | null,
    sharedProxiesByName: Map<string, Record<string, unknown>>
  ): string {
    for (let i = 0; i < orderedHops.length; i++) {
      const hop = orderedHops[i];
      const proxyName = `pool_${hop.id}`;
      if (!sharedProxiesByName.has(proxyName)) {
        if (
          !this.isTestLoopbackUpstreamAllowed() &&
          isLoopbackOrUnspecifiedUpstreamServer(hop.server)
        ) {
          throw new Error(LOOPBACK_UPSTREAM_REJECT_REASON);
        }
        const cfg: Record<string, unknown> = {
          ...structuredClone(hop.mihomoConfig),
          name: proxyName
        };
        if (i === 0) {
          delete cfg['dialer-proxy'];
          this.applyEgressNicToFirstHop(cfg, effectiveInterface);
        } else {
          delete cfg['interface-name'];
          cfg['dialer-proxy'] = `pool_${orderedHops[i - 1].id}`;
        }
        sharedProxiesByName.set(proxyName, cfg);
      }
    }
    return `pool_${orderedHops[orderedHops.length - 1].id}`;
  }

  private validateAndBuildSingleRouteEntries(
    routeTag: string,
    spec: MihomoRouteSpec,
    effectiveInterface: string | null,
    sharedProxiesByName: Map<string, Record<string, unknown>> = new Map()
  ): {
    targetProxyName: string;
    proxiesByName: Map<string, Record<string, unknown>>;
  } {
    const safeTag = routeTag.replace(/[^a-zA-Z0-9_-]/g, '_');

    // 1. Single-hop Pool Node
    if (spec.mode === 'single') {
      if (spec.exit.source !== 'pool') {
        throw new Error('纯手动单节点不走 mihomo');
      }
      const chain = this.poolService.resolveNodeWithImportedChain(spec.exit.nodeId);
      const targetProxyName = this.materializePoolChainProxies(
        chain.orderedHops,
        effectiveInterface,
        sharedProxiesByName
      );
      return { targetProxyName, proxiesByName: sharedProxiesByName };
    }

    // 2. 2-Hop Chain Mode
    if (!spec.relay) {
      throw new Error('链式代理模式缺少前置中转跳 (relay) 配置');
    }

    // 2a. Pool Relay -> Manual Residential SOCKS5/HTTP Exit
    if (spec.relay.source === 'pool' && spec.exit.source === 'manual') {
      if (
        !this.isTestLoopbackUpstreamAllowed() &&
        isLoopbackOrUnspecifiedUpstreamServer(spec.exit.host)
      ) {
        throw new Error(LOOPBACK_UPSTREAM_REJECT_REASON);
      }
      const relayChain = this.poolService.resolveNodeWithImportedChain(spec.relay.nodeId);
      const relayTargetName = this.materializePoolChainProxies(
        relayChain.orderedHops,
        effectiveInterface,
        sharedProxiesByName
      );

      const exitProxyName = `__gulu_mexit_${safeTag}`;
      const manualExitCfg: Record<string, unknown> = {
        name: exitProxyName,
        type: spec.exit.protocol,
        server: spec.exit.host,
        port: spec.exit.port,
        ...(spec.exit.protocol === 'socks5' ? { udp: true } : {}),
        ...(spec.exit.username ? { username: spec.exit.username } : {}),
        ...(spec.exit.password ? { password: spec.exit.password } : {}),
        'dialer-proxy': relayTargetName
      };
      sharedProxiesByName.set(exitProxyName, manualExitCfg);
      return { targetProxyName: exitProxyName, proxiesByName: sharedProxiesByName };
    }

    // 2b. Pool Relay -> Pool Exit
    if (spec.relay.source === 'pool' && spec.exit.source === 'pool') {
      if (spec.relay.nodeId === spec.exit.nodeId) {
        throw new Error('链式代理的中转节点与出口节点不能选择同一个节点');
      }
      const relayChain = this.poolService.resolveNodeWithImportedChain(spec.relay.nodeId);
      const exitChain = this.poolService.resolveNodeWithImportedChain(spec.exit.nodeId);

      const relayIds = new Set(relayChain.orderedHops.map((h) => h.id));
      for (const eh of exitChain.orderedHops) {
        if (relayIds.has(eh.id)) {
          throw new Error(
            `链式代理检测到循环引用：出口节点链路已包含中转节点 "${eh.name}"`
          );
        }
      }

      const relayTargetName = this.materializePoolChainProxies(
        relayChain.orderedHops,
        effectiveInterface,
        sharedProxiesByName
      );

      let prevHopName = relayTargetName;
      for (let j = 0; j < exitChain.orderedHops.length; j++) {
        const eh = exitChain.orderedHops[j];
        if (
          !this.isTestLoopbackUpstreamAllowed() &&
          isLoopbackOrUnspecifiedUpstreamServer(eh.server)
        ) {
          throw new Error(LOOPBACK_UPSTREAM_REJECT_REASON);
        }
        const hopName = `__gulu_pexit_${safeTag}_${j}`;
        const cfg: Record<string, unknown> = {
          ...structuredClone(eh.mihomoConfig),
          name: hopName,
          'dialer-proxy': prevHopName
        };
        delete cfg['interface-name'];
        sharedProxiesByName.set(hopName, cfg);
        prevHopName = hopName;
      }

      return { targetProxyName: prevHopName, proxiesByName: sharedProxiesByName };
    }

    // 2c. Manual Relay -> Pool Exit
    if (spec.relay.source === 'manual' && spec.exit.source === 'pool') {
      if (
        !this.isTestLoopbackUpstreamAllowed() &&
        isLoopbackOrUnspecifiedUpstreamServer(spec.relay.host)
      ) {
        throw new Error(LOOPBACK_UPSTREAM_REJECT_REASON);
      }
      const manualRelayName = `__gulu_mrelay_${safeTag}`;
      const manualRelayCfg: Record<string, unknown> = {
        name: manualRelayName,
        type: spec.relay.protocol,
        server: spec.relay.host,
        port: spec.relay.port,
        ...(spec.relay.protocol === 'socks5' ? { udp: true } : {}),
        ...(spec.relay.username ? { username: spec.relay.username } : {}),
        ...(spec.relay.password ? { password: spec.relay.password } : {})
      };
      this.applyEgressNicToFirstHop(manualRelayCfg, effectiveInterface);
      sharedProxiesByName.set(manualRelayName, manualRelayCfg);

      const exitChain = this.poolService.resolveNodeWithImportedChain(spec.exit.nodeId);
      let prevHopName = manualRelayName;
      for (let j = 0; j < exitChain.orderedHops.length; j++) {
        const eh = exitChain.orderedHops[j];
        if (
          !this.isTestLoopbackUpstreamAllowed() &&
          isLoopbackOrUnspecifiedUpstreamServer(eh.server)
        ) {
          throw new Error(LOOPBACK_UPSTREAM_REJECT_REASON);
        }
        const hopName = `__gulu_pexit_${safeTag}_${j}`;
        const cfg: Record<string, unknown> = {
          ...structuredClone(eh.mihomoConfig),
          name: hopName,
          'dialer-proxy': prevHopName
        };
        delete cfg['interface-name'];
        sharedProxiesByName.set(hopName, cfg);
        prevHopName = hopName;
      }

      return { targetProxyName: prevHopName, proxiesByName: sharedProxiesByName };
    }

    throw new Error('纯手动链式代理不走 mihomo');
  }

  private async buildRuntimeYamlObject(mixedPort: number): Promise<Record<string, unknown>> {
    const nicSnap = await this.listEgressNics();
    const effectiveInterface = nicSnap.effectiveInterface;

    const sharedProxiesByName = new Map<string, Record<string, unknown>>();
    const authentication: string[] = [];
    const rules: string[] = [];

    // 1. Materialize all bound cage & ephemeral draft routes.
    // Note: newly bound routes are pre-validated before insertion; if a previously bound route's
    // pool node was later deleted by the user, prune it gracefully (failing closed via MATCH,REJECT)
    // without breaking healthy sibling cages!
    const staleRouteKeys: string[] = [];
    for (const reg of this.routes.values()) {
      try {
        const built = this.validateAndBuildSingleRouteEntries(
          reg.routeKey,
          reg.spec,
          effectiveInterface,
          sharedProxiesByName
        );
        authentication.push(`${reg.username}:${reg.password}`);
        rules.push(`IN-USER,${reg.username},${built.targetProxyName}`);
      } catch {
        staleRouteKeys.push(reg.routeKey);
      }
    }
    for (const staleKey of staleRouteKeys) {
      this.routes.delete(staleKey);
    }

    // 2. Materialize any extra nodes currently undergoing batch latency testing
    for (const nodeId of this.latencyExtraNodeIds) {
      try {
        const chain = this.poolService.resolveNodeWithImportedChain(nodeId);
        this.materializePoolChainProxies(
          chain.orderedHops,
          effectiveInterface,
          sharedProxiesByName
        );
      } catch {
        // Node may have been deleted concurrently; skip safely
      }
    }

    // If running purely for latency test with 0 active user routes, keep random dummy credential
    // so mixed-port NEVER permits unauthenticated local connections!
    if (authentication.length === 0) {
      authentication.push(
        `__gulu_lock_${crypto.randomBytes(8).toString('hex')}:${crypto.randomBytes(16).toString('hex')}`
      );
    }

    // 100% mandatory terminal rule: ZERO direct fallback under any circumstance!
    rules.push('MATCH,REJECT');

    return {
      'mixed-port': mixedPort,
      'bind-address': '127.0.0.1',
      'allow-lan': false,
      'skip-auth-prefixes': [],
      mode: 'rule',
      'log-level': 'warning',
      ipv6: false,
      'find-process-mode': 'off',
      'external-controller-unix': this.ctlSocketPath,
      'geo-auto-update': false,
      'unified-delay': true,
      profile: {
        'store-selected': false,
        'store-fake-ip': false
      },
      tun: {
        enable: false
      },
      dns: {
        enable: false
      },
      authentication,
      proxies: Array.from(sharedProxiesByName.values()),
      rules
    };
  }

  private writeRuntimeYamlAtomic(cfgObj: Record<string, unknown>): void {
    fs.mkdirSync(this.runtimeDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.runtimeDir, 0o700);
    const sockDir = path.dirname(this.ctlSocketPath);
    fs.mkdirSync(sockDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(sockDir, 0o700);

    const yamlText = YAML.stringify(cfgObj, { lineWidth: 0 });
    const tmpPath = `${this.runtimeYamlPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(
      tmpPath,
      fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_WRONLY,
      0o600
    );
    try {
      fs.writeFileSync(fd, yamlText, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, this.runtimeYamlPath);
    fs.chmodSync(this.runtimeYamlPath, 0o600);
  }

  /**
   * Reconciles active `mihomo` routes after a pool source is refreshed or deleted:
   * prunes any route referencing a deleted node and stops `mihomo` if zero active consumers remain.
   */
  public async reconcileAfterPoolMutation(): Promise<void> {
    await this.enqueueLifecycleOp(async () => {
      if (!this.isRunning() && this.routes.size === 0) {
        return;
      }
      const nicSnap = await this.listEgressNics();
      for (const [key, reg] of [...this.routes.entries()]) {
        try {
          this.validateAndBuildSingleRouteEntries(
            reg.routeKey,
            reg.spec,
            nicSnap.effectiveInterface
          );
        } catch {
          this.routes.delete(key);
        }
      }
      if (!this.shouldKeepRunning()) {
        await this.stopMihomoInternal(false);
      } else if (this.isRunning()) {
        await this.syncRuntimeAndReloadOrStart();
      }
    });
  }

  private async syncRuntimeAndReloadOrStart(): Promise<void> {
    const portWasAlreadyBound = this.isRunning() && this.mixedPort !== null;
    if (!this.mixedPort) {
      this.mixedPort = await allocateLoopbackPort();
    }

    const cfgObj = await this.buildRuntimeYamlObject(this.mixedPort);
    if (!this.shouldKeepRunning()) {
      await this.stopMihomoInternal(false);
      return;
    }
    this.writeRuntimeYamlAtomic(cfgObj);

    if (this.isRunning()) {
      try {
        // When `mixedPort` is unchanged (`portWasAlreadyBound`), use `/configs` (`force=false`)
        // first so mihomo updates `authentication` + `proxies` + `rules` in-memory with ZERO
        // TCP listener close/rebind window on `127.0.0.1:<mixedPort>`; fall back to `?force=true` if needed.
        const primaryPath = portWasAlreadyBound ? '/configs' : '/configs?force=true';
        let res = await unixSocketHttpRequest({
          socketPath: this.ctlSocketPath,
          method: 'PUT',
          requestPath: primaryPath,
          bodyJson: { path: this.runtimeYamlPath },
          timeoutMs: 5000
        });
        if ((res.statusCode < 200 || res.statusCode >= 300) && primaryPath === '/configs') {
          res = await unixSocketHttpRequest({
            socketPath: this.ctlSocketPath,
            method: 'PUT',
            requestPath: '/configs?force=true',
            bodyJson: { path: this.runtimeYamlPath },
            timeoutMs: 5000
          });
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          await waitForTcpPortListening('127.0.0.1', this.mixedPort, 2000);
          try {
            if (fs.existsSync(this.ctlSocketPath)) {
              fs.chmodSync(this.ctlSocketPath, 0o600);
            }
          } catch {
            // Ignore
          }
          this.lastReloadedAt = new Date().toISOString();
          this.lastError = null;
          return;
        }
      } catch {
        // Fall back to clean process restart below
      }
      await this.stopMihomoInternal(true);
    }

    await this.spawnMihomoProcess();
  }

  private async spawnMihomoProcess(): Promise<void> {
    const binaryPath = this.resolveBinaryPath(true);

    if (!this.mixedPort) {
      this.mixedPort = await allocateLoopbackPort();
      const cfgObj = await this.buildRuntimeYamlObject(this.mixedPort);
      this.writeRuntimeYamlAtomic(cfgObj);
    }

    try {
      if (fs.existsSync(this.ctlSocketPath)) {
        fs.rmSync(this.ctlSocketPath, { force: true });
      }
    } catch {
      // Ignore stale socket cleanup race
    }

    const child = spawn(binaryPath, ['-d', this.runtimeDir, '-f', this.runtimeYamlPath], {
      cwd: this.runtimeDir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: this.runtimeDir,
        LC_ALL: 'C'
      }
    });

    const pid = child.pid ?? null;
    if (!pid) {
      throw new Error('无法拉起受控 mihomo 子进程');
    }

    let recentDiagnostic = '';
    const appendDiagnostic = (chunk: Buffer | string): void => {
      const line = (Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk)
        .replace(/gulu_[cd]_[0-9a-f]+:[^\s"']+/gi, '[REDACTED_AUTH]')
        .trim();
      if (line) {
        recentDiagnostic = line.split(/\r?\n/).slice(-3).join(' | ').slice(0, 320);
      }
    };
    child.stdout?.on('data', appendDiagnostic);
    child.stderr?.on('data', appendDiagnostic);

    child.once('exit', (code, signal) => {
      if (this.childProc === child) {
        this.childProc = null;
        this.childPid = null;
        if (this.shouldKeepRunning() && code !== 0) {
          this.lastError = `受控 mihomo 进程退出 (code=${String(code)}, signal=${String(signal)})`;
        }
      }
    });

    this.childProc = child;
    this.childPid = pid;

    const deadline = Date.now() + 6000;
    try {
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(
            `mihomo 启动异常退出 (code=${child.exitCode})${
              recentDiagnostic ? `：${recentDiagnostic}` : ''
            }`
          );
        }
        if (fs.existsSync(this.ctlSocketPath)) {
          try {
            fs.chmodSync(this.ctlSocketPath, 0o600);
          } catch {
            // Ignore
          }
          const verResp = await unixSocketHttpRequest({
            socketPath: this.ctlSocketPath,
            method: 'GET',
            requestPath: '/version',
            timeoutMs: 1000
          }).catch(() => null);
          if (verResp && verResp.statusCode === 200) {
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      if (!fs.existsSync(this.ctlSocketPath)) {
        throw new Error(
          `等待 mihomo 控制套接字就绪超时${recentDiagnostic ? `：${recentDiagnostic}` : ''}`
        );
      }

      await waitForTcpPortListening('127.0.0.1', this.mixedPort, 3000);
      this.lastReloadedAt = new Date().toISOString();
      this.lastError = null;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      await this.stopMihomoInternal(false);
      throw err;
    }
  }

  private killProcessGroupSafe(pid: number, sig: NodeJS.Signals): void {
    try {
      process.kill(-pid, sig);
    } catch {
      try {
        process.kill(pid, sig);
      } catch {
        // Already exited
      }
    }
  }

  private async stopMihomoInternal(preservePortForRestart = false): Promise<void> {
    const proc = this.childProc;
    const pid = this.childPid;
    this.childProc = null;
    this.childPid = null;
    if (!preservePortForRestart) {
      this.mixedPort = null;
    }

    if (proc && pid !== null) {
      if (proc.exitCode === null) {
        const exitedPromise = new Promise<void>((resolve) => {
          proc.once('exit', () => resolve());
        });
        this.killProcessGroupSafe(pid, 'SIGTERM');

        const graceful = await Promise.race([
          exitedPromise.then(() => true),
          new Promise<boolean>((r) => setTimeout(() => r(false), 1200))
        ]);
        if (!graceful && proc.exitCode === null) {
          this.killProcessGroupSafe(pid, 'SIGKILL');
          await Promise.race([
            exitedPromise,
            new Promise<void>((r) => setTimeout(r, 500))
          ]);
        }
      }
    }

    this.cleanupRuntimeFilesSync();
  }

  private cleanupRuntimeFilesSync(): void {
    for (const p of [this.runtimeYamlPath, this.ctlSocketPath]) {
      try {
        if (fs.existsSync(p)) {
          fs.rmSync(p, { force: true });
        }
      } catch {
        // Ignore cleanup race
      }
    }
  }

  private forceKillSyncOnProcessExit(): void {
    const pid = this.childPid;
    this.childPid = null;
    this.childProc = null;
    if (pid !== null) {
      this.killProcessGroupSafe(pid, 'SIGKILL');
    }
    this.cleanupRuntimeFilesSync();
  }

  public async stop(): Promise<void> {
    await this.enqueueLifecycleOp(async () => {
      this.routes.clear();
      this.latencyExtraNodeIds.clear();
      this.activeLatencySessions = 0;
      await this.stopMihomoInternal(false);
    });
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    process.removeListener('exit', this.processExitHook);
    await this.stop();
  }
}
