import type { BrowserWindow } from 'electron';
import net from 'node:net';
import path from 'node:path';
import {
  AI_CLI_TOOLS_BY_ID,
  isAiCliToolId,
  type AiCliToolDefinition,
  type CageId,
  type CreatePtySessionInput,
  type PtyCliAction,
  type PtyDataEvent,
  type PtyExitEvent,
  type PtySessionSnapshot,
  type TerminalTabPreset
} from '../shared/types';
import {
  buildIdempotentCageCliPreludeSh,
  resolveConfiguredCliNpmRegistry
} from './cageCliToolService';
import type { EnsureCagePtyReadyRpcResult } from './engineHostClient';

export const PTY_FRAME_DATA = 0x01;
export const PTY_FRAME_RESIZE = 0x02;
export const PTY_FRAME_EXIT = 0x03;
export const PTY_FRAME_CLOSE = 0x04;
const PTY_MAX_FRAME_BYTES = 1024 * 1024;
const PTY_MAX_HANDSHAKE_BYTES = 65536;

interface RawGuestPtyHandshakeReply {
  ok: boolean;
  error?: string;
  session_id?: string;
  cage_id?: string;
  pid?: number;
  cwd?: string;
  cols?: number;
  rows?: number;
}

interface ManagedPtySession {
  sessionId: string;
  cageId: CageId;
  title: string;
  preset: TerminalTabPreset;
  cwd: string;
  guestPid: number;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
  createdAt: string;
  socket: net.Socket;
  rxBuffer: Buffer;
  closing: boolean;
  closePromise: Promise<void> | null;
  installDetectTail: string;
  reclaimedAfterInstall: boolean;
  cliInstalling: boolean;
}

export interface CagePtyManagerOptions {
  mainWindow: BrowserWindow;
  ensureCageReadyForPty: (cageId: CageId) => Promise<EnsureCagePtyReadyRpcResult>;
  getActiveCageId: () => CageId;
  onSessionsChanged: () => void;
  onCliInstallCompleted?: (cageId: CageId) => void;
  onPtyActivity?: (activityAtMs: number) => void;
}

export class CagePtyManager {
  private static readonly PTY_ACTIVITY_NOTIFY_THROTTLE_MS = 1000;

  private readonly mainWindow: BrowserWindow;
  private readonly ensureCageReadyForPty: (
    cageId: CageId
  ) => Promise<EnsureCagePtyReadyRpcResult>;
  private readonly getActiveCageId: () => CageId;
  private readonly onSessionsChanged: () => void;
  private readonly onCliInstallCompleted?: (cageId: CageId) => void;
  private readonly onPtyActivity?: (activityAtMs: number) => void;

  private readonly sessions = new Map<string, ManagedPtySession>();
  private readonly sessionsByCage = new Map<CageId, Set<string>>();
  private readonly pendingTitlesByCage = new Map<CageId, Set<string>>();
  private pendingHandshakes = 0;
  private pendingCliInstalls = 0;
  private lastPtyActivityAt = 0;
  private lastPtyActivityNotifiedAt = 0;
  private hiddenWindowPumpTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(options: CagePtyManagerOptions) {
    this.mainWindow = options.mainWindow;
    this.ensureCageReadyForPty = options.ensureCageReadyForPty;
    this.getActiveCageId = options.getActiveCageId;
    this.onSessionsChanged = options.onSessionsChanged;
    this.onCliInstallCompleted = options.onCliInstallCompleted;
    this.onPtyActivity = options.onPtyActivity;
  }

  public getLastPtyActivityAt(): number {
    return this.lastPtyActivityAt;
  }

  public isAnyCliInstalling(): boolean {
    if (this.pendingCliInstalls > 0) {
      return true;
    }
    for (const sess of this.sessions.values()) {
      if (!sess.exited && !sess.closing && sess.cliInstalling) {
        return true;
      }
    }
    return false;
  }

  private recordPtyActivity(): void {
    const now = Date.now();
    this.lastPtyActivityAt = now;
    if (
      this.onPtyActivity &&
      now - this.lastPtyActivityNotifiedAt >= CagePtyManager.PTY_ACTIVITY_NOTIFY_THROTTLE_MS
    ) {
      this.lastPtyActivityNotifiedAt = now;
      this.onPtyActivity(now);
    }
  }

  public getActiveLiveSessionCount(): number {
    let count = 0;
    for (const sess of this.sessions.values()) {
      if (!sess.exited && !sess.closing) {
        count += 1;
      }
    }
    return count;
  }

  public hasActiveOrPendingSessions(): boolean {
    return this.pendingHandshakes > 0 || this.getActiveLiveSessionCount() > 0;
  }

  public listSessions(cageId?: CageId): PtySessionSnapshot[] {
    if (cageId !== undefined) {
      const ids = this.sessionsByCage.get(cageId);
      if (!ids) {
        return [];
      }
      const out: PtySessionSnapshot[] = [];
      for (const sid of ids) {
        const sess = this.sessions.get(sid);
        if (sess) {
          out.push(this.toSnapshot(sess));
        }
      }
      return out;
    }

    return Array.from(this.sessions.values()).map((s) => this.toSnapshot(s));
  }

  private toSnapshot(sess: ManagedPtySession): PtySessionSnapshot {
    return {
      sessionId: sess.sessionId,
      cageId: sess.cageId,
      title: sess.title,
      preset: sess.preset,
      cwd: sess.cwd,
      guestPid: sess.guestPid,
      cols: sess.cols,
      rows: sess.rows,
      exited: sess.exited,
      exitCode: sess.exitCode,
      createdAt: sess.createdAt
    };
  }

  private nextTabTitle(cageId: CageId, preset: TerminalTabPreset, argv: string[]): string {
    let baseTitle: string;
    if (isAiCliToolId(preset)) {
      baseTitle = AI_CLI_TOOLS_BY_ID[preset].tabTitle;
    } else if (preset === 'bash') {
      baseTitle = 'bash';
    } else {
      baseTitle = path.basename(argv[0] || 'shell') || 'shell';
    }

    const usedTitles = new Set<string>();
    const cageIds = this.sessionsByCage.get(cageId);
    if (cageIds) {
      for (const sid of cageIds) {
        const existing = this.sessions.get(sid);
        if (existing && !existing.closing) {
          usedTitles.add(existing.title);
        }
      }
    }
    const pendingSet = this.pendingTitlesByCage.get(cageId);
    if (pendingSet) {
      for (const reserved of pendingSet) {
        usedTitles.add(reserved);
      }
    }

    if (!usedTitles.has(baseTitle)) {
      return baseTitle;
    }
    let seq = 2;
    while (usedTitles.has(`${baseTitle} #${seq}`)) {
      seq += 1;
    }
    return `${baseTitle} #${seq}`;
  }

  private static buildOnDemandCliLaunchScript(
    tool: AiCliToolDefinition,
    cliAction: PtyCliAction
  ): string {
    const prelude = buildIdempotentCageCliPreludeSh();
    if (tool.preinstalled || !tool.npmPackage) {
      const targetBin = tool.preinstalledBinaryPath || `/usr/local/bin/${tool.binaryName}`;
      return `${prelude}\nexec ${JSON.stringify(targetBin)}`;
    }

    const cleanAction: PtyCliAction =
      cliAction === 'install' || cliAction === 'upgrade' ? cliAction : 'launch';

    return [
      prelude,
      `_gulu_bin="$HOME/.gulugulu-cli/bin/${tool.binaryName}"`,
      `_gulu_pkg=${JSON.stringify(tool.npmPackage)}`,
      `_gulu_name=${JSON.stringify(tool.name)}`,
      `_gulu_action=${JSON.stringify(cleanAction)}`,
      'if [ "$_gulu_action" = "launch" ] && [ -x "$_gulu_bin" ] && /usr/bin/timeout 15 "$_gulu_bin" --version >/dev/null 2>&1; then',
      '  exec "$_gulu_bin"',
      'fi',
      '_gulu_free_mb="$(df -Pm "$HOME" 2>/dev/null | awk \'NR==2 {print $4}\')"',
      'if [ -n "$_gulu_free_mb" ] && [ "$_gulu_free_mb" -lt 300 ] 2>/dev/null; then',
      '  printf "\\r\\n\\033[1;31m✗ 当前笼子磁盘剩余空间不足 (%s MB < 300 MB)，已中止安装 %s 以防爆盘。\\033[0m\\r\\n" "$_gulu_free_mb" "$_gulu_name"',
      '  printf "\\033[90m  请清理多余文件或在设置中升级无头引擎至 v0.2.1+ (8 GB 稀疏盘)。\\033[0m\\r\\n"',
      '  exec /bin/bash -l',
      'fi',
      '_gulu_cleanup_cli_cache() {',
      '  rm -rf "$HOME/.npm-cache" "$HOME/.gulugulu-cli/.tmp" 2>/dev/null || true',
      '}',
      'trap \'_gulu_cleanup_cli_cache; printf "\\r\\n\\033[1;33m⚠ 已中断安装并清理全部临时下载缓存。\\033[0m\\r\\n"; trap - EXIT INT TERM HUP; exec /bin/bash -l\' INT',
      'trap \'_gulu_cleanup_cli_cache\' EXIT TERM HUP',
      'mkdir -p "$HOME/.gulugulu-cli" "$HOME/.gulugulu-cli/.tmp" "$HOME/.npm-cache"',
      'export TMPDIR="$HOME/.gulugulu-cli/.tmp"',
      'if [ "$_gulu_action" = "upgrade" ] && [ -x "$_gulu_bin" ]; then',
      '  printf "\\033[1;36m✦ 正在升级 %s (%s)\\033[0m\\r\\n" "$_gulu_name" "$_gulu_pkg"',
      'else',
      '  printf "\\033[1;36m✦ 正在按需安装 %s (%s)\\033[0m\\r\\n" "$_gulu_name" "$_gulu_pkg"',
      'fi',
      'printf "\\033[90m  隔离路径: %s/.gulugulu-cli · 网络出口: 当前笼子锁区代理网关 (零宿主机直连)\\033[0m\\r\\n" "$HOME"',
      'printf "\\033[90m  正在通过本笼锁区代理拉取安装包；若当前住宅代理延迟较高，下载大包耗时较长属正常现象…\\033[0m\\r\\n\\r\\n"',
      'if [ -n "${GULUGULU_CLI_NPM_REGISTRY:-}" ]; then',
      '  /usr/local/bin/npm install -g --prefix "$HOME/.gulugulu-cli" --cache "$HOME/.npm-cache" --registry "$GULUGULU_CLI_NPM_REGISTRY" --include=optional --loglevel=http --no-audit --no-fund --fetch-retries=2 --fetch-timeout=180000 "$_gulu_pkg"',
      'else',
      '  /usr/local/bin/npm install -g --prefix "$HOME/.gulugulu-cli" --cache "$HOME/.npm-cache" --include=optional --loglevel=http --no-audit --no-fund --fetch-retries=2 --fetch-timeout=180000 "$_gulu_pkg"',
      'fi',
      '_gulu_rc=$?',
      '_gulu_cleanup_cli_cache',
      'trap - EXIT INT TERM HUP',
      '_gulu_smoke_rc=1',
      '_gulu_smoke_err=""',
      'if [ "$_gulu_rc" -eq 0 ] && [ -x "$_gulu_bin" ]; then',
      '  _gulu_smoke_err="$(/usr/bin/timeout 15 "$_gulu_bin" --version 2>&1)"',
      '  _gulu_smoke_rc=$?',
      'fi',
      'if [ "$_gulu_rc" -eq 0 ] && [ -x "$_gulu_bin" ] && [ "$_gulu_smoke_rc" -eq 0 ]; then',
      '  _gulu_pkg_json="$HOME/.gulugulu-cli/lib/node_modules/$_gulu_pkg/package.json"',
      '  _gulu_ver=""',
      '  if [ -f "$_gulu_pkg_json" ] && command -v jq >/dev/null 2>&1; then',
      '    _gulu_ver="$(jq -r \'.version // empty\' "$_gulu_pkg_json" 2>/dev/null | tr -d \'\\r\')"',
      '  fi',
      '  if [ -n "$_gulu_ver" ]; then',
      '    printf "\\r\\n\\033[1;32m✓ %s 已安装就绪 (v%s)，可执行验活通过并已清理临时缓存，正在启动…\\033[0m\\r\\n\\r\\n" "$_gulu_name" "$_gulu_ver"',
      '  else',
      '    printf "\\r\\n\\033[1;32m✓ %s 已安装就绪，可执行验活通过并已清理临时缓存，正在启动…\\033[0m\\r\\n\\r\\n" "$_gulu_name"',
      '  fi',
      '  exec "$_gulu_bin"',
      'elif [ "$_gulu_rc" -eq 0 ] && [ "$_gulu_smoke_rc" -ne 0 ]; then',
      '  /usr/local/bin/npm uninstall -g --prefix "$HOME/.gulugulu-cli" --cache "$HOME/.npm-cache" --no-audit --no-fund "$_gulu_pkg" >/dev/null 2>&1 || true',
      '  rm -f "$_gulu_bin" 2>/dev/null || true',
      '  _gulu_cleanup_cli_cache',
      '  if printf "%s" "$_gulu_smoke_err" | grep -qi "Missing optional dependency"; then',
      '    printf "\\r\\n\\033[1;31m✗ %s 安装未完整成功：原生平台二进制依赖在代理下载时超时被 npm 跳过，建议切换延迟较低的代理节点后重新点击安装。\\033[0m\\r\\n" "$_gulu_name"',
      '  else',
      '    printf "\\r\\n\\033[1;31m✗ %s 安装未完整成功：安装后可执行验活 (--version) 失败 (退出码 %s)，已自动清理残缺文件以防假启动。\\033[0m\\r\\n" "$_gulu_name" "$_gulu_smoke_rc"',
      '  fi',
      '  if [ -n "$_gulu_smoke_err" ]; then',
      '    printf "\\033[90m  验活错误详情: %s\\033[0m\\r\\n" "$(printf "%s" "$_gulu_smoke_err" | head -n 4 | tr \'\\n\' \' \')"',
      '  fi',
      '  exec /bin/bash -l',
      'else',
      '  printf "\\r\\n\\033[1;31m✗ %s 安装失败 (退出码 %s)，已清理临时缓存。请检查当前笼子锁区代理或包源连通性，已停留在交互终端供排查。\\033[0m\\r\\n" "$_gulu_name" "$_gulu_rc"',
      '  exec /bin/bash -l',
      'fi'
    ].join('\n');
  }

  public async createSession(input: CreatePtySessionInput = {}): Promise<PtySessionSnapshot> {
    if (this.disposed) {
      throw new Error('CagePtyManager has been disposed');
    }

    const cageId = (input.cageId?.trim() || this.getActiveCageId()).trim();
    if (!cageId) {
      throw new Error('No active account cage selected for PTY session');
    }

    const cliAction: PtyCliAction = input.cliAction ?? input.action ?? 'launch';
    const prelude = buildIdempotentCageCliPreludeSh();

    let preset: TerminalTabPreset;
    let argv: string[];
    if (Array.isArray(input.argv) && input.argv.length > 0) {
      preset = input.preset ?? 'custom';
      argv = input.argv.map((x) => String(x));
    } else if (isAiCliToolId(input.preset)) {
      preset = input.preset;
      const tool = AI_CLI_TOOLS_BY_ID[preset];
      argv = [
        '/bin/bash',
        '-lc',
        CagePtyManager.buildOnDemandCliLaunchScript(tool, cliAction)
      ];
    } else {
      preset = 'bash';
      argv = ['/bin/bash', '-lc', `${prelude}\nexec /bin/bash -l`];
    }

    const isExplicitCliInstall =
      isAiCliToolId(preset) &&
      !AI_CLI_TOOLS_BY_ID[preset].preinstalled &&
      (cliAction === 'install' || cliAction === 'upgrade');
    let pendingInstallCounted = false;
    if (isExplicitCliInstall) {
      this.pendingCliInstalls += 1;
      pendingInstallCounted = true;
    }
    const releasePendingInstall = () => {
      if (pendingInstallCounted) {
        pendingInstallCounted = false;
        this.pendingCliInstalls = Math.max(0, this.pendingCliInstalls - 1);
      }
    };

    const title = input.title?.trim() || this.nextTabTitle(cageId, preset, argv);
    let pendingTitleSet = this.pendingTitlesByCage.get(cageId);
    if (!pendingTitleSet) {
      pendingTitleSet = new Set<string>();
      this.pendingTitlesByCage.set(cageId, pendingTitleSet);
    }
    pendingTitleSet.add(title);

    this.pendingHandshakes += 1;
    this.syncHiddenWindowPump();
    this.onSessionsChanged();

    const releaseReservedTitle = () => {
      const set = this.pendingTitlesByCage.get(cageId);
      if (set) {
        set.delete(title);
        if (set.size === 0) {
          this.pendingTitlesByCage.delete(cageId);
        }
      }
    };

    try {
      const ready = await this.ensureCageReadyForPty(cageId);
      if (!ready.pty_socket_path) {
        throw new Error(`gulugulu-engine-host did not return pty_socket_path for cage '${cageId}'`);
      }

      const cols = Math.max(2, Math.min(1000, Math.round(input.cols ?? 100)));
      const rows = Math.max(1, Math.min(500, Math.round(input.rows ?? 30)));
      const guestHome = (ready.home_dir || `/data/cages/${cageId}/home`).trim();
      const cliPrefix = `${guestHome}/.gulugulu-cli`;
      const configuredRegistry = resolveConfiguredCliNpmRegistry(input.env);
      const mergedEnv: Record<string, string> = {
        GULUGULU_CLI_PREFIX: cliPrefix,
        NPM_CONFIG_PREFIX: cliPrefix,
        npm_config_prefix: cliPrefix,
        npm_config_cache: `${guestHome}/.npm-cache`,
        PATH: `${cliPrefix}/bin:/usr/local/bin:/usr/bin:/bin`,
        ...(configuredRegistry
          ? {
              GULUGULU_CLI_NPM_REGISTRY: configuredRegistry,
              npm_config_registry: configuredRegistry,
              NPM_CONFIG_REGISTRY: configuredRegistry
            }
          : {}),
        ...(input.env ?? {})
      };
      const handshakePayload =
        JSON.stringify({
          cage_id: cageId,
          cols,
          rows,
          ...(input.cwd?.trim() ? { cwd: input.cwd.trim() } : {}),
          argv,
          term: 'xterm-256color',
          env: mergedEnv
        }) + '\n';

      return await new Promise<PtySessionSnapshot>((resolve, reject) => {
        const sock = net.createConnection({ path: ready.pty_socket_path });
        let handshakeDone = false;
        let handshakeBuf: Buffer = Buffer.alloc(0);
        let managedSession: ManagedPtySession | null = null;

        const handshakeTimer = setTimeout(() => {
          if (!handshakeDone) {
            sock.destroy();
            reject(new Error(`PTY handshake timed out after 12s for cage '${cageId}'`));
          }
        }, 12000);

        const failBeforeHandshake = (err: Error) => {
          if (handshakeDone) {
            return;
          }
          handshakeDone = true;
          clearTimeout(handshakeTimer);
          try {
            sock.destroy();
          } catch {
            // Ignore
          }
          reject(err);
        };

        sock.once('connect', () => {
          sock.write(handshakePayload, 'utf8', (writeErr) => {
            if (writeErr) {
              failBeforeHandshake(
                new Error(`Failed sending PTY handshake for '${cageId}': ${writeErr.message}`)
              );
            }
          });
        });

        sock.on('data', (chunk: Buffer | string) => {
          const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');

          if (!handshakeDone) {
            handshakeBuf =
              handshakeBuf.length === 0 ? bufChunk : Buffer.concat([handshakeBuf, bufChunk]);
            if (handshakeBuf.length > PTY_MAX_HANDSHAKE_BYTES) {
              failBeforeHandshake(new Error('Guest PTY handshake response exceeded 64KB'));
              return;
            }
            const nlIdx = handshakeBuf.indexOf(0x0a);
            if (nlIdx === -1) {
              return;
            }

            handshakeDone = true;
            clearTimeout(handshakeTimer);
            const rawLine = handshakeBuf.subarray(0, nlIdx).toString('utf8').trim();
            const tailBytes = Buffer.from(handshakeBuf.subarray(nlIdx + 1));
            handshakeBuf = Buffer.alloc(0);

            let parsed: RawGuestPtyHandshakeReply;
            try {
              parsed = JSON.parse(rawLine) as RawGuestPtyHandshakeReply;
            } catch (err) {
              try {
                sock.destroy();
              } catch {
                // Ignore
              }
              reject(
                new Error(
                  `Invalid Guest PTY handshake JSON '${rawLine.slice(0, 120)}': ${
                    err instanceof Error ? err.message : String(err)
                  }`
                )
              );
              return;
            }

            if (!parsed.ok || !parsed.session_id) {
              try {
                sock.destroy();
              } catch {
                // Ignore
              }
              reject(
                new Error(
                  `Guest PTY handshake failed for '${cageId}': ${parsed.error || 'unknown_error'}`
                )
              );
              return;
            }

            const session: ManagedPtySession = {
              sessionId: parsed.session_id,
              cageId,
              title,
              preset,
              cwd: parsed.cwd || ready.default_cwd || `/data/cages/${cageId}/home`,
              guestPid: Number(parsed.pid ?? 0),
              cols: Number(parsed.cols ?? cols),
              rows: Number(parsed.rows ?? rows),
              exited: false,
              exitCode: null,
              createdAt: new Date().toISOString(),
              socket: sock,
              rxBuffer: Buffer.alloc(0),
              closing: false,
              closePromise: null,
              installDetectTail: '',
              reclaimedAfterInstall: false,
              cliInstalling: isExplicitCliInstall
            };
            managedSession = session;
            releasePendingInstall();
            this.sessions.set(session.sessionId, session);
            let cageSet = this.sessionsByCage.get(cageId);
            if (!cageSet) {
              cageSet = new Set<string>();
              this.sessionsByCage.set(cageId, cageSet);
            }
            cageSet.add(session.sessionId);
            releaseReservedTitle();
            this.recordPtyActivity();
            this.syncHiddenWindowPump();
            this.onSessionsChanged();

            resolve(this.toSnapshot(session));

            if (tailBytes.length > 0) {
              setImmediate(() => {
                if (!session.closing) {
                  session.rxBuffer =
                    session.rxBuffer.length === 0
                      ? tailBytes
                      : Buffer.concat([session.rxBuffer, tailBytes]);
                  this.consumeIncomingFrames(session);
                }
              });
            }
            return;
          }

          if (managedSession && !managedSession.closing) {
            managedSession.rxBuffer =
              managedSession.rxBuffer.length === 0
                ? bufChunk
                : Buffer.concat([managedSession.rxBuffer, bufChunk]);
            this.consumeIncomingFrames(managedSession);
          }
        });

        sock.on('error', (err: Error) => {
          if (!handshakeDone) {
            failBeforeHandshake(
              new Error(`PTY Unix socket error for '${cageId}': ${err.message}`)
            );
            return;
          }
          if (managedSession && !managedSession.closing && !managedSession.exited) {
            this.handleRemoteSessionClosed(managedSession, 1);
          }
        });

        sock.on('close', () => {
          if (!handshakeDone) {
            failBeforeHandshake(
              new Error(`PTY Unix socket closed before handshake completed for '${cageId}'`)
            );
            return;
          }
          if (managedSession && !managedSession.closing && !managedSession.exited) {
            this.handleRemoteSessionClosed(managedSession, managedSession.exitCode ?? 0);
          }
        });
      });
    } finally {
      releasePendingInstall();
      releaseReservedTitle();
      this.pendingHandshakes = Math.max(0, this.pendingHandshakes - 1);
      this.syncHiddenWindowPump();
      this.onSessionsChanged();
    }
  }

  private consumeIncomingFrames(session: ManagedPtySession): void {
    while (session.rxBuffer.length >= 5) {
      const frameType = session.rxBuffer.readUInt8(0);
      const frameLen = session.rxBuffer.readUInt32BE(1);
      if (frameLen > PTY_MAX_FRAME_BYTES) {
        this.closeSession(session.sessionId);
        return;
      }
      if (session.rxBuffer.length < 5 + frameLen) {
        return;
      }

      const payload = session.rxBuffer.subarray(5, 5 + frameLen);
      session.rxBuffer =
        session.rxBuffer.length === 5 + frameLen
          ? Buffer.alloc(0)
          : session.rxBuffer.subarray(5 + frameLen);

      if (frameType === PTY_FRAME_DATA) {
        if (payload.length > 0) {
          this.recordPtyActivity();
          if (
            (!session.reclaimedAfterInstall || session.cliInstalling) &&
            isAiCliToolId(session.preset) &&
            !AI_CLI_TOOLS_BY_ID[session.preset].preinstalled &&
            payload.length <= 32768
          ) {
            const textChunk = payload.toString('utf8');
            const combined = session.installDetectTail + textChunk;
            if (
              !session.cliInstalling &&
              !session.reclaimedAfterInstall &&
              (combined.includes('正在按需安装') || combined.includes('正在升级'))
            ) {
              session.cliInstalling = true;
            }
            if (combined.includes('已安装就绪')) {
              session.cliInstalling = false;
              session.installDetectTail = '';
              if (!session.reclaimedAfterInstall) {
                session.reclaimedAfterInstall = true;
                this.onCliInstallCompleted?.(session.cageId);
              }
            } else if (
              session.cliInstalling &&
              (combined.includes('已中止安装') ||
                combined.includes('已中断安装') ||
                combined.includes('安装未完整成功') ||
                combined.includes('安装失败'))
            ) {
              session.cliInstalling = false;
              session.installDetectTail = '';
            } else {
              session.installDetectTail = combined.slice(-96);
            }
          }
          if (!this.mainWindow.isDestroyed()) {
            const event: PtyDataEvent = {
              sessionId: session.sessionId,
              cageId: session.cageId,
              data: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength).slice()
            };
            this.mainWindow.webContents.send('pty:data', event);
          }
        }
      } else if (frameType === PTY_FRAME_EXIT) {
        const code = payload.length >= 4 ? payload.readInt32BE(0) : 0;
        this.handleRemoteSessionClosed(session, code);
        return;
      }
    }
  }

  private handleRemoteSessionClosed(session: ManagedPtySession, exitCode: number): void {
    if (session.exited) {
      return;
    }
    session.exited = true;
    session.cliInstalling = false;
    session.exitCode = exitCode;
    try {
      session.socket.destroy();
    } catch {
      // Ignore
    }
    if (!this.mainWindow.isDestroyed()) {
      const exitEvt: PtyExitEvent = {
        sessionId: session.sessionId,
        cageId: session.cageId,
        exitCode
      };
      this.mainWindow.webContents.send('pty:exit', exitEvt);
    }
    this.syncHiddenWindowPump();
    this.onSessionsChanged();
  }

  public write(sessionId: string, data: string | Uint8Array): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.exited || session.closing || session.socket.destroyed) {
      return;
    }
    const payload =
      typeof data === 'string'
        ? Buffer.from(data, 'utf8')
        : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (payload.length === 0) {
      return;
    }

    this.recordPtyActivity();

    const maxChunk = PTY_MAX_FRAME_BYTES;
    for (let offset = 0; offset < payload.length; offset += maxChunk) {
      const slice = payload.subarray(offset, Math.min(payload.length, offset + maxChunk));
      const frame = Buffer.allocUnsafe(5 + slice.length);
      frame.writeUInt8(PTY_FRAME_DATA, 0);
      frame.writeUInt32BE(slice.length, 1);
      slice.copy(frame, 5);
      session.socket.write(frame);
    }
  }

  public resize(sessionId: string, cols: number, rows: number): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.exited || session.closing || session.socket.destroyed) {
      return;
    }
    const cleanCols = Math.max(2, Math.min(1000, Math.round(cols)));
    const cleanRows = Math.max(1, Math.min(500, Math.round(rows)));
    if (
      !Number.isFinite(cleanCols) ||
      !Number.isFinite(cleanRows) ||
      (session.cols === cleanCols && session.rows === cleanRows)
    ) {
      return;
    }
    session.cols = cleanCols;
    session.rows = cleanRows;

    const frame = Buffer.allocUnsafe(9);
    frame.writeUInt8(PTY_FRAME_RESIZE, 0);
    frame.writeUInt32BE(4, 1);
    frame.writeUInt16BE(cleanCols, 5);
    frame.writeUInt16BE(cleanRows, 7);
    session.socket.write(frame);
  }

  private initiateSessionClose(session: ManagedPtySession): Promise<void> {
    if (session.closePromise) {
      return session.closePromise;
    }
    session.closing = true;
    session.cliInstalling = false;
    this.sessions.delete(session.sessionId);
    const cageSet = this.sessionsByCage.get(session.cageId);
    if (cageSet) {
      cageSet.delete(session.sessionId);
      if (cageSet.size === 0) {
        this.sessionsByCage.delete(session.cageId);
      }
    }

    session.closePromise = new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        resolve();
      };

      if (session.exited || session.socket.destroyed) {
        try {
          session.socket.destroy();
        } catch {
          // Ignore
        }
        finish();
        return;
      }

      const forceDestroyTimer = setTimeout(() => {
        try {
          if (!session.socket.destroyed) {
            session.socket.destroy();
          }
        } catch {
          // Ignore
        }
        finish();
      }, 350);
      forceDestroyTimer.unref();

      session.socket.once('close', () => {
        clearTimeout(forceDestroyTimer);
        finish();
      });

      try {
        const closeFrame = Buffer.alloc(5);
        closeFrame.writeUInt8(PTY_FRAME_CLOSE, 0);
        closeFrame.writeUInt32BE(0, 1);
        session.socket.end(closeFrame);
      } catch {
        clearTimeout(forceDestroyTimer);
        try {
          session.socket.destroy();
        } catch {
          // Ignore
        }
        finish();
      }
    });

    this.syncHiddenWindowPump();
    this.onSessionsChanged();
    return session.closePromise;
  }

  public closeSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    void this.initiateSessionClose(session);
    return true;
  }

  public async closeSessionAsync(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    await this.initiateSessionClose(session);
    return true;
  }

  public closeAllForCage(cageId: CageId): number {
    const ids = this.sessionsByCage.get(cageId);
    if (!ids || ids.size === 0) {
      return 0;
    }
    const copy = [...ids];
    for (const sid of copy) {
      this.closeSession(sid);
    }
    return copy.length;
  }

  public async closeAllSessionsAsync(): Promise<void> {
    const all = [...this.sessions.values()];
    await Promise.all(all.map((sess) => this.initiateSessionClose(sess)));
  }

  private syncHiddenWindowPump(): void {
    const activeOpen = Array.from(this.sessions.values()).some((s) => !s.exited && !s.closing);
    const windowHidden =
      !this.mainWindow.isDestroyed() && !this.mainWindow.isVisible();
    const shouldPump = !this.disposed && windowHidden && (activeOpen || this.pendingHandshakes > 0);

    if (shouldPump) {
      if (!this.hiddenWindowPumpTimer) {
        this.hiddenWindowPumpTimer = setInterval(() => {
          if (this.disposed) {
            this.syncHiddenWindowPump();
          }
        }, 20);
        this.hiddenWindowPumpTimer.unref();
      }
    } else if (this.hiddenWindowPumpTimer) {
      clearInterval(this.hiddenWindowPumpTimer);
      this.hiddenWindowPumpTimer = null;
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const sid of [...this.sessions.keys()]) {
      this.closeSession(sid);
    }
    if (this.hiddenWindowPumpTimer) {
      clearInterval(this.hiddenWindowPumpTimer);
      this.hiddenWindowPumpTimer = null;
    }
  }
}
