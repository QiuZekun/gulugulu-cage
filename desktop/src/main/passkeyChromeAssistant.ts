import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PASSKEY_SECURITY_SETTINGS_URL,
  isStrictHttpsUrl,
  type CageId,
  type PasskeyAssistantErrorCode,
  type PasskeyChromeSessionSnapshot
} from '../shared/types';

export interface SupportedChromiumBinary {
  readonly name: string;
  readonly binPath: string;
}

export const SUPPORTED_MACOS_CHROMIUM_BINARIES: readonly SupportedChromiumBinary[] = [
  {
    name: 'Google Chrome',
    binPath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  },
  {
    name: 'Google Chrome Canary',
    binPath: '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary'
  },
  {
    name: 'Brave Browser',
    binPath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
  },
  {
    name: 'Microsoft Edge',
    binPath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  }
] as const;

const TEMP_DIR_PREFIX = 'gulu-passkey-';

export interface PasskeyGateCageContext {
  id: CageId;
  exists: boolean;
  preflightStatus: string;
  sessionLocked: boolean;
  hibernated: boolean;
  killSwitchEngaged: boolean;
  localProxyPort: number;
  timezone: string;
  locale: string;
}

export interface PasskeyLaunchInternalResult {
  ok: boolean;
  alreadyRunning?: boolean;
  session: PasskeyChromeSessionSnapshot | null;
  errorCode?: PasskeyAssistantErrorCode;
  error?: string;
}

export interface ActivePasskeySessionDebugInfo {
  sessionId: string;
  cageId: CageId;
  pid: number;
  browserName: string;
  binPath: string;
  tempDir: string;
  args: string[];
  timezone: string;
  langEnv: string;
  localProxyPort: number;
  targetUrl: string;
  startedAt: string;
}

interface ActivePasskeyChromeEntry extends ActivePasskeySessionDebugInfo {
  child: ChildProcess;
  locale: string;
  cleanedUp: boolean;
  closingPromise: Promise<void> | null;
}

function isExecutableFile(candidatePath: string): boolean {
  if (!candidatePath) {
    return false;
  }
  try {
    const stat = fs.statSync(candidatePath);
    if (!stat.isFile()) {
      return false;
    }
    fs.accessSync(candidatePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function inferBrowserNameFromPath(binPath: string): string {
  const lower = binPath.toLowerCase();
  if (lower.includes('canary')) {
    return 'Google Chrome Canary';
  }
  if (lower.includes('brave')) {
    return 'Brave Browser';
  }
  if (lower.includes('edge')) {
    return 'Microsoft Edge';
  }
  return 'Google Chrome';
}

/**
 * Resolves a local Chromium-family executable that supports isolated `--user-data-dir` and
 * `--proxy-server=socks5://...` + `--host-resolver-rules` flags.
 *
 * Security Invariant:
 * - If `GULUGULU_PASSKEY_CHROME_BIN` is explicitly set in the environment, ONLY that path is
 *   evaluated (allowing automated tests to inject an executable stub or `__NONE__` without
 *   falling back to host `/Applications/Google Chrome.app`).
 * - NEVER falls back to Safari (`open -a Safari`) or system default browser (`shell.openExternal`).
 */
export function resolveSupportedChromiumBinary(): SupportedChromiumBinary | null {
  const envOverrideRaw = process.env.GULUGULU_PASSKEY_CHROME_BIN;
  if (typeof envOverrideRaw === 'string' && envOverrideRaw.trim().length > 0) {
    const envBin = envOverrideRaw.trim();
    if (envBin === '__NONE__') {
      return null;
    }
    const resolvedEnvPath = path.resolve(envBin);
    if (!isExecutableFile(resolvedEnvPath)) {
      return null;
    }
    return {
      name: inferBrowserNameFromPath(resolvedEnvPath),
      binPath: resolvedEnvPath
    };
  }

  for (const candidate of SUPPORTED_MACOS_CHROMIUM_BINARIES) {
    if (isExecutableFile(candidate.binPath)) {
      return candidate;
    }
  }
  return null;
}

function resolvePasskeyTempRootDir(): string {
  try {
    if (fs.existsSync('/tmp') && fs.statSync('/tmp').isDirectory()) {
      return '/tmp';
    }
  } catch {
    // Fall back to os.tmpdir()
  }
  return os.tmpdir();
}

function safeDestroyPasskeyTempDir(tempDir: string): void {
  if (!tempDir) {
    return;
  }
  const baseName = path.basename(tempDir);
  if (!baseName.startsWith(TEMP_DIR_PREFIX)) {
    return;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (!fs.existsSync(tempDir)) {
        return;
      }
    } catch {
      // Retry briefly if child Chromium helper is releasing lockfiles
    }
  }
}

function sendSignalToDetachedChild(pid: number, sig: NodeJS.Signals): void {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  try {
    process.kill(-pid, sig);
  } catch {
    // Process group may have already exited
  }
  try {
    process.kill(pid, sig);
  } catch {
    // Direct PID may have already exited
  }
}

function toPosixLangUtf8(locale: string): string {
  const cleaned = (locale || 'en-US').trim() || 'en-US';
  return `${cleaned.replace(/-/g, '_')}.UTF-8`;
}

export class PasskeyChromeAssistant {
  private readonly onSessionsChanged: () => void;
  private readonly sessions = new Map<CageId, ActivePasskeyChromeEntry>();
  private readonly launchLocks = new Map<CageId, Promise<PasskeyLaunchInternalResult>>();
  private readonly onProcessExitHook: () => void;
  private disposed = false;

  constructor(options: { onSessionsChanged: () => void }) {
    this.onSessionsChanged = options.onSessionsChanged;
    this.onProcessExitHook = () => {
      this.disposeSync();
    };
    process.on('exit', this.onProcessExitHook);
  }

  private toPublicSnapshot(entry: ActivePasskeyChromeEntry): PasskeyChromeSessionSnapshot {
    return {
      sessionId: entry.sessionId,
      cageId: entry.cageId,
      pid: entry.pid,
      browserName: entry.browserName,
      localProxyPort: entry.localProxyPort,
      timezone: entry.timezone,
      locale: entry.locale,
      targetUrl: entry.targetUrl,
      startedAt: entry.startedAt
    };
  }

  private reapStaleEntryIfDead(cageId: CageId): ActivePasskeyChromeEntry | null {
    const existing = this.sessions.get(cageId);
    if (!existing) {
      return null;
    }
    if (existing.cleanedUp || !isProcessAlive(existing.pid)) {
      this.finalizeEntryCleanupSync(existing, false);
      return null;
    }
    return existing;
  }

  public getSessionSnapshot(cageId: CageId): PasskeyChromeSessionSnapshot | null {
    const live = this.reapStaleEntryIfDead(cageId);
    return live ? this.toPublicSnapshot(live) : null;
  }

  public getDebugSessionInfo(cageId: CageId): ActivePasskeySessionDebugInfo | null {
    const live = this.reapStaleEntryIfDead(cageId);
    if (!live) {
      return null;
    }
    return {
      sessionId: live.sessionId,
      cageId: live.cageId,
      pid: live.pid,
      browserName: live.browserName,
      binPath: live.binPath,
      tempDir: live.tempDir,
      args: [...live.args],
      timezone: live.timezone,
      langEnv: live.langEnv,
      localProxyPort: live.localProxyPort,
      targetUrl: live.targetUrl,
      startedAt: live.startedAt
    };
  }

  public async launchForCage(params: {
    cage: PasskeyGateCageContext | null;
    isSystemSuspendedOrRevalidating?: boolean;
    targetUrl?: string;
    replaceExisting?: boolean;
  }): Promise<PasskeyLaunchInternalResult> {
    if (this.disposed) {
      return {
        ok: false,
        session: null,
        errorCode: 'SPAWN_FAILED',
        error: '应用正在退出，已拒绝启动锁区临时 Chrome'
      };
    }

    const { cage } = params;
    if (!cage || !cage.exists) {
      return {
        ok: false,
        session: null,
        errorCode: 'CAGE_NOT_FOUND',
        error: '未找到目标谷歌笼子，已拒绝启动锁区临时 Chrome'
      };
    }

    const inFlight = this.launchLocks.get(cage.id);
    if (inFlight) {
      return inFlight;
    }

    const job = this.launchForCageInternal(params, cage);
    this.launchLocks.set(cage.id, job);
    try {
      return await job;
    } finally {
      if (this.launchLocks.get(cage.id) === job) {
        this.launchLocks.delete(cage.id);
      }
    }
  }

  private async launchForCageInternal(
    params: {
      isSystemSuspendedOrRevalidating?: boolean;
      targetUrl?: string;
      replaceExisting?: boolean;
    },
    cage: PasskeyGateCageContext
  ): Promise<PasskeyLaunchInternalResult> {
    // 1. Fail-Closed Security Gate Checks (zero direct leak under any circumstances)
    if (cage.hibernated) {
      return {
        ok: false,
        session: null,
        errorCode: 'CAGE_HIBERNATED',
        error: '当前笼子处于冷冻休眠态，请先唤醒并完成锁区预检后再启动锁区 Chrome'
      };
    }

    if (cage.preflightStatus !== 'passed' || !cage.sessionLocked) {
      return {
        ok: false,
        session: null,
        errorCode: 'CAGE_NOT_ACTIVATED',
        error: '当前笼子尚未通过锁区一致性预检或已处于熔断拦截态，已拒绝启动锁区 Chrome'
      };
    }

    if (cage.killSwitchEngaged || params.isSystemSuspendedOrRevalidating) {
      return {
        ok: false,
        session: null,
        errorCode: 'KILL_SWITCH_ENGAGED',
        error: '当前笼子已开启物理断网（Kill Switch），为防流量泄漏已拒绝启动锁区 Chrome'
      };
    }

    const localProxyPort = cage.localProxyPort;
    if (
      !Number.isInteger(localProxyPort) ||
      localProxyPort <= 0 ||
      localProxyPort > 65535
    ) {
      return {
        ok: false,
        session: null,
        errorCode: 'PROXY_GATEWAY_UNAVAILABLE',
        error: '当前笼子缺少有效的本地 SOCKS5 代理端口，已拒绝启动锁区 Chrome'
      };
    }

    // 2. Strict URL Protocol Whitelist (`https://` ONLY)
    const candidateUrl =
      typeof params.targetUrl === 'string' && params.targetUrl.trim().length > 0
        ? params.targetUrl.trim()
        : DEFAULT_PASSKEY_SECURITY_SETTINGS_URL;

    if (!isStrictHttpsUrl(candidateUrl)) {
      return {
        ok: false,
        session: null,
        errorCode: 'INVALID_TARGET_URL',
        error: '安全策略拦截：锁区临时 Chrome 仅允许打开 https:// 加密网址'
      };
    }
    const validatedUrl = new URL(candidateUrl).toString();

    // 3. Single-Instance Per Cage Management
    const existing = this.reapStaleEntryIfDead(cage.id);
    if (existing) {
      if (params.replaceExisting) {
        await this.closeForCage(cage.id);
      } else {
        return {
          ok: true,
          alreadyRunning: true,
          session: this.toPublicSnapshot(existing)
        };
      }
    }

    // 4. Probe Supported Local Chromium-family Binary (NEVER fall back to Safari!)
    const resolvedBrowser = resolveSupportedChromiumBinary();
    if (!resolvedBrowser) {
      return {
        ok: false,
        session: null,
        errorCode: 'CHROME_NOT_FOUND',
        error:
          '未检测到 Google Chrome（或 Brave / Edge），请先安装 Google Chrome；为防直连泄漏，严禁回退 Safari'
      };
    }

    // 5. Create Owner-Only `0700` Ephemeral User-Data-Dir
    let tempDir = '';
    try {
      tempDir = fs.mkdtempSync(path.join(resolvePasskeyTempRootDir(), TEMP_DIR_PREFIX));
      fs.chmodSync(tempDir, 0o700);
    } catch (err) {
      if (tempDir) {
        safeDestroyPasskeyTempDir(tempDir);
      }
      return {
        ok: false,
        session: null,
        errorCode: 'SPAWN_FAILED',
        error: `创建锁区临时数据目录失败：${err instanceof Error ? err.message : String(err)}`
      };
    }

    const locale = cage.locale?.trim() || 'en-US';
    const timezone = cage.timezone?.trim() || 'UTC';
    const langEnv = toPosixLangUtf8(locale);
    const args: string[] = [
      `--user-data-dir=${tempDir}`,
      `--proxy-server=socks5://127.0.0.1:${localProxyPort}`,
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      '--disable-quic',
      '--disable-features=AsyncDns,DnsOverHttps',
      `--lang=${locale}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--new-window',
      validatedUrl
    ];

    // 6. Direct `child_process.spawn` with exact PID tracking (NEVER `open -na`)
    let child: ChildProcess;
    try {
      child = spawn(resolvedBrowser.binPath, args, {
        env: {
          ...process.env,
          TZ: timezone,
          LANG: langEnv
        },
        detached: true,
        stdio: 'ignore'
      });
    } catch (err) {
      safeDestroyPasskeyTempDir(tempDir);
      return {
        ok: false,
        session: null,
        errorCode: 'SPAWN_FAILED',
        error: `启动 ${resolvedBrowser.name} 失败：${
          err instanceof Error ? err.message : String(err)
        }`
      };
    }

    const spawnOutcome = await new Promise<
      { spawned: true; pid: number } | { spawned: false; error: string }
    >((resolve) => {
      let settled = false;
      const finish = (
        res: { spawned: true; pid: number } | { spawned: false; error: string }
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        child.removeListener('spawn', onSpawn);
        child.removeListener('error', onError);
        resolve(res);
      };
      const onSpawn = () => {
        if (typeof child.pid === 'number' && child.pid > 0) {
          finish({ spawned: true, pid: child.pid });
        } else {
          finish({ spawned: false, error: '未能获取子进程 PID' });
        }
      };
      const onError = (err: Error) => {
        finish({ spawned: false, error: err.message || String(err) });
      };
      child.once('spawn', onSpawn);
      child.once('error', onError);
    });

    if (!spawnOutcome.spawned) {
      safeDestroyPasskeyTempDir(tempDir);
      return {
        ok: false,
        session: null,
        errorCode: 'SPAWN_FAILED',
        error: `启动 ${resolvedBrowser.name} 失败：${spawnOutcome.error}`
      };
    }

    // Prevent unhandled 'error' events later in child lifecycle
    child.on('error', () => {});

    const entry: ActivePasskeyChromeEntry = {
      sessionId: `pk-${cage.id}-${crypto.randomBytes(4).toString('hex')}`,
      cageId: cage.id,
      pid: spawnOutcome.pid,
      child,
      browserName: resolvedBrowser.name,
      binPath: resolvedBrowser.binPath,
      tempDir,
      args,
      timezone,
      locale,
      langEnv,
      localProxyPort,
      targetUrl: validatedUrl,
      startedAt: new Date().toISOString(),
      cleanedUp: false,
      closingPromise: null
    };

    this.sessions.set(cage.id, entry);

    const onTerminated = () => {
      this.finalizeEntryCleanupSync(entry, true);
    };
    child.once('exit', onTerminated);
    child.once('close', onTerminated);

    // Handle sub-millisecond exit race where child exited right between 'spawn' and listener registration
    if (child.exitCode !== null || child.signalCode !== null) {
      this.finalizeEntryCleanupSync(entry, false);
    } else {
      this.onSessionsChanged();
    }

    return {
      ok: true,
      alreadyRunning: false,
      session: this.toPublicSnapshot(entry)
    };
  }

  private finalizeEntryCleanupSync(
    entry: ActivePasskeyChromeEntry,
    notifyChange: boolean
  ): void {
    if (entry.cleanedUp) {
      return;
    }
    entry.cleanedUp = true;
    const current = this.sessions.get(entry.cageId);
    if (current === entry) {
      this.sessions.delete(entry.cageId);
    }
    safeDestroyPasskeyTempDir(entry.tempDir);
    if (notifyChange && !this.disposed) {
      this.onSessionsChanged();
    }
  }

  public async closeForCage(cageId: CageId, timeoutMs = 1500): Promise<boolean> {
    const entry = this.sessions.get(cageId);
    if (!entry) {
      return false;
    }
    if (entry.closingPromise) {
      await entry.closingPromise;
      return true;
    }

    const closeJob = (async () => {
      if (this.sessions.get(cageId) === entry) {
        this.sessions.delete(cageId);
      }

      if (isProcessAlive(entry.pid)) {
        sendSignalToDetachedChild(entry.pid, 'SIGTERM');
        const softDeadline = Date.now() + Math.max(150, timeoutMs);
        while (Date.now() < softDeadline && isProcessAlive(entry.pid)) {
          await new Promise((r) => setTimeout(r, 25));
        }
        if (isProcessAlive(entry.pid)) {
          sendSignalToDetachedChild(entry.pid, 'SIGKILL');
          const hardDeadline = Date.now() + 350;
          while (Date.now() < hardDeadline && isProcessAlive(entry.pid)) {
            await new Promise((r) => setTimeout(r, 20));
          }
        }
      }

      entry.cleanedUp = true;
      safeDestroyPasskeyTempDir(entry.tempDir);
      if (fs.existsSync(entry.tempDir)) {
        await new Promise((r) => setTimeout(r, 40));
        safeDestroyPasskeyTempDir(entry.tempDir);
      }
      if (!this.disposed) {
        this.onSessionsChanged();
      }
    })();

    entry.closingPromise = closeJob;
    await closeJob;
    return true;
  }

  public async closeAll(timeoutMs = 1200): Promise<void> {
    const activeCageIds = [...this.sessions.keys()];
    if (activeCageIds.length === 0) {
      return;
    }
    await Promise.all(
      activeCageIds.map((cageId) => this.closeForCage(cageId, timeoutMs).catch(() => false))
    );
  }

  public disposeSync(): void {
    this.disposed = true;
    process.removeListener('exit', this.onProcessExitHook);
    for (const entry of [...this.sessions.values()]) {
      if (isProcessAlive(entry.pid)) {
        sendSignalToDetachedChild(entry.pid, 'SIGTERM');
        sendSignalToDetachedChild(entry.pid, 'SIGKILL');
      }
      entry.cleanedUp = true;
      safeDestroyPasskeyTempDir(entry.tempDir);
    }
    this.sessions.clear();
  }
}
