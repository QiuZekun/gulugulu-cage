import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Session } from 'electron';
import {
  DEFAULT_PASSKEY_SECURITY_SETTINGS_URL,
  isStrictHttpsUrl,
  resolveCleanPasskeyLaunchUrl,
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
const CDP_SYNC_TIMEOUT_MS = 5000;
const MAX_CDP_WS_BUFFER_BYTES = 16 * 1024 * 1024;
const RFC6455_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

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

export interface PasskeySyncInternalResult {
  ok: boolean;
  cageId: CageId;
  importedCount: number;
  googleCookieCount: number;
  closedChrome: boolean;
  errorCode?: PasskeyAssistantErrorCode;
  error?: string;
}

export interface ActivePasskeySessionDebugInfo {
  sessionId: string;
  cageId: CageId;
  pid: number;
  debugPort: number;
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

export interface RawCdpCookie {
  name?: unknown;
  value?: unknown;
  domain?: unknown;
  path?: unknown;
  expires?: unknown;
  httpOnly?: unknown;
  secure?: unknown;
  session?: unknown;
  sameSite?: unknown;
  sourceScheme?: unknown;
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

function allocateLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string' || addr.port <= 0) {
        srv.close(() => reject(new Error('无法分配本地回环 CDP 端口')));
        return;
      }
      const port = addr.port;
      srv.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
          return;
        }
        resolve(port);
      });
    });
  });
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

/**
 * Direct loopback HTTP GET `http://127.0.0.1:<debugPort>/json/version` (`agent: false`, zero proxy)
 * returning a validated loopback `ws://127.0.0.1:<debugPort>/...` browser debugger URL.
 */
function fetchLoopbackBrowserWsDebuggerUrl(
  debugPort: number,
  timeoutMs: number
): Promise<URL> {
  return new Promise<URL>((resolve, reject) => {
    let settled = false;
    const finishErr = (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    const finishOk = (wsUrl: URL) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(wsUrl);
    };

    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: debugPort,
        path: '/json/version',
        agent: false,
        headers: {
          Host: `127.0.0.1:${debugPort}`,
          Connection: 'close'
        }
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finishErr(
            new Error(`本地临时 Chrome CDP 端点返回 HTTP ${res.statusCode ?? 0}`)
          );
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > 256 * 1024) {
            req.destroy();
            finishErr(new Error('本地 CDP /json/version 响应超出大小上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            const parsedJson = JSON.parse(
              Buffer.concat(chunks).toString('utf8')
            ) as { webSocketDebuggerUrl?: unknown };
            const rawWs =
              typeof parsedJson?.webSocketDebuggerUrl === 'string'
                ? parsedJson.webSocketDebuggerUrl.trim()
                : '';
            if (!rawWs) {
              finishErr(new Error('本地临时 Chrome 未返回 webSocketDebuggerUrl'));
              return;
            }
            const wsUrl = new URL(rawWs);
            const wsHost = wsUrl.hostname.toLowerCase();
            const wsPort = wsUrl.port ? Number(wsUrl.port) : debugPort;
            if (
              wsUrl.protocol !== 'ws:' ||
              (wsHost !== '127.0.0.1' && wsHost !== 'localhost') ||
              wsPort !== debugPort
            ) {
              finishErr(
                new Error('安全校验拒绝：CDP webSocketDebuggerUrl 非本机预期回环端口')
              );
              return;
            }
            finishOk(wsUrl);
          } catch (err) {
            finishErr(
              err instanceof Error
                ? err
                : new Error('解析本地 CDP /json/version 失败')
            );
          }
        });
      }
    );

    const timer = setTimeout(() => {
      req.destroy();
      finishErr(new Error('连接本地临时 Chrome 调试端口超时（5s）'));
    }, Math.max(250, timeoutMs));
    timer.unref();

    req.on('error', (err) => {
      finishErr(new Error(`连接本地临时 Chrome 调试端口失败：${err.message}`));
    });
  });
}

function encodeMaskedClientWsFrame(opcode: number, payload: Buffer): Buffer {
  const maskKey = crypto.randomBytes(4);
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) {
    headerLen = 4;
  } else if (len > 0xffff) {
    headerLen = 10;
  }

  const out = Buffer.allocUnsafe(headerLen + 4 + len);
  out[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    out[1] = 0x80 | len;
    maskKey.copy(out, 2);
  } else if (len <= 0xffff) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
    maskKey.copy(out, 4);
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    maskKey.copy(out, 10);
  }

  const payloadOffset = headerLen + 4;
  for (let i = 0; i < len; i++) {
    out[payloadOffset + i] = payload[i] ^ maskKey[i & 3];
  }
  return out;
}

/**
 * Minimal zero-dependency RFC6455 loopback WebSocket client that executes a single transient
 * `Storage.getCookies` browser-level CDP command and immediately closes & destroys the socket.
 * NEVER logs raw CDP payloads or Cookie values.
 */
function fetchCdpCookiesViaTransientLoopbackWs(
  wsUrl: URL,
  debugPort: number,
  timeoutMs: number
): Promise<RawCdpCookie[]> {
  return new Promise<RawCdpCookie[]>((resolve, reject) => {
    let settled = false;
    const sock = net.connect({ host: '127.0.0.1', port: debugPort });
    sock.setNoDelay(true);

    const finish = (err: Error | null, cookies?: RawCdpCookie[]) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        if (!sock.destroyed && sock.writable) {
          sock.write(encodeMaskedClientWsFrame(0x8, Buffer.alloc(0)));
        }
      } catch {
        // Ignore close frame error
      }
      try {
        sock.destroy();
      } catch {
        // Ignore socket destroy race
      }
      if (err) {
        reject(err);
      } else {
        resolve(cookies ?? []);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error('从临时 Chrome 拉取登录态 Cookie 超时（5s）'));
    }, Math.max(250, timeoutMs));
    timer.unref();

    const wsKey = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto
      .createHash('sha1')
      .update(wsKey + RFC6455_GUID, 'ascii')
      .digest('base64');

    let upgraded = false;
    let buf = Buffer.alloc(0);
    let fragmentChunks: Buffer[] = [];
    let fragmentOpcode = 0;

    sock.once('connect', () => {
      const targetPath = `${wsUrl.pathname || '/'}${wsUrl.search || ''}`;
      const handshake =
        `GET ${targetPath} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${debugPort}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`;
      sock.write(handshake);
    });

    sock.on('error', (err) => {
      finish(new Error(`本地 CDP WebSocket 通信失败：${err.message}`));
    });

    sock.on('close', () => {
      if (!settled) {
        finish(new Error('本地临时 Chrome CDP WebSocket 连接提前关闭'));
      }
    });

    sock.on('data', (chunk: Buffer) => {
      if (settled) {
        return;
      }
      if (buf.length + chunk.length > MAX_CDP_WS_BUFFER_BYTES) {
        finish(new Error('本地 CDP WebSocket 响应体积超出 16 MiB 安全上限'));
        return;
      }
      buf = Buffer.concat([buf, chunk]);

      if (!upgraded) {
        const hdrEnd = buf.indexOf('\r\n\r\n');
        if (hdrEnd === -1) {
          return;
        }
        const rawHdr = buf.subarray(0, hdrEnd).toString('latin1');
        buf = buf.subarray(hdrEnd + 4);

        const lines = rawHdr.split('\r\n');
        const statusLine = lines[0] ?? '';
        if (!/^HTTP\/1\.1\s+101\b/i.test(statusLine)) {
          finish(new Error(`本地 CDP WebSocket 握手被拒绝：${statusLine}`));
          return;
        }
        let acceptHeader = '';
        for (let i = 1; i < lines.length; i++) {
          const idx = lines[i].indexOf(':');
          if (idx > 0) {
            const k = lines[i].slice(0, idx).trim().toLowerCase();
            if (k === 'sec-websocket-accept') {
              acceptHeader = lines[i].slice(idx + 1).trim();
            }
          }
        }
        if (acceptHeader !== expectedAccept) {
          finish(new Error('本地 CDP WebSocket Sec-WebSocket-Accept 校验不匹配'));
          return;
        }

        upgraded = true;
        const cdpReq = Buffer.from(
          JSON.stringify({ id: 1, method: 'Storage.getCookies' }),
          'utf8'
        );
        sock.write(encodeMaskedClientWsFrame(0x1, cdpReq));
      }

      // Parse RFC6455 frames
      while (upgraded && !settled && buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buf.length < 4) {
            return;
          }
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buf.length < 10) {
            return;
          }
          const bigLen = buf.readBigUInt64BE(2);
          if (bigLen > BigInt(MAX_CDP_WS_BUFFER_BYTES)) {
            finish(new Error('本地 CDP WebSocket 单帧超出安全上限'));
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }

        const maskBytes = masked ? 4 : 0;
        if (buf.length < offset + maskBytes + payloadLen) {
          return;
        }

        let framePayload = Buffer.from(
          buf.subarray(offset + maskBytes, offset + maskBytes + payloadLen)
        );
        if (masked) {
          const mKey = buf.subarray(offset, offset + 4);
          for (let i = 0; i < framePayload.length; i++) {
            framePayload[i] ^= mKey[i & 3];
          }
        }
        buf = buf.subarray(offset + maskBytes + payloadLen);

        if (opcode === 0x8) {
          // Close frame
          finish(new Error('本地临时 Chrome 主动关闭了 CDP WebSocket'));
          return;
        }
        if (opcode === 0x9) {
          // Ping -> Pong
          if (!sock.destroyed && sock.writable) {
            sock.write(encodeMaskedClientWsFrame(0xa, framePayload));
          }
          continue;
        }
        if (opcode === 0xa) {
          // Pong -> ignore
          continue;
        }

        if (opcode === 0x1 || opcode === 0x2) {
          fragmentOpcode = opcode;
          fragmentChunks = [framePayload];
        } else if (opcode === 0x0) {
          fragmentChunks.push(framePayload);
        } else {
          continue;
        }

        if (!fin) {
          continue;
        }

        const completePayload =
          fragmentChunks.length === 1
            ? fragmentChunks[0]
            : Buffer.concat(fragmentChunks);
        fragmentChunks = [];

        if (fragmentOpcode !== 0x1) {
          continue;
        }

        let parsedMsg: {
          id?: number;
          result?: { cookies?: unknown };
          error?: { message?: string };
        };
        try {
          parsedMsg = JSON.parse(completePayload.toString('utf8')) as {
            id?: number;
            result?: { cookies?: unknown };
            error?: { message?: string };
          };
        } catch {
          finish(new Error('解析本地 CDP Storage.getCookies JSON 响应失败'));
          return;
        }

        if (parsedMsg.id !== 1) {
          continue;
        }
        if (parsedMsg.error) {
          finish(
            new Error(
              `CDP Storage.getCookies 失败：${parsedMsg.error.message || 'unknown'}`
            )
          );
          return;
        }
        const rawList = Array.isArray(parsedMsg.result?.cookies)
          ? (parsedMsg.result!.cookies as RawCdpCookie[])
          : [];
        finish(null, rawList);
        return;
      }
    });
  });
}

function isValidHttpCookieHostname(cleanHost: string): boolean {
  if (!cleanHost || cleanHost.length > 253) {
    return false;
  }
  if (/[\s/:?#@\\]/.test(cleanHost) || cleanHost.includes('..')) {
    return false;
  }
  if (!/^[a-z0-9.-]+$/i.test(cleanHost)) {
    return false;
  }
  const labels = cleanHost.split('.');
  if (labels.length < 1) {
    return false;
  }
  // Require either localhost/IPv4 or at least a 2-label domain (rejects extension IDs / bare schemes)
  const isIpv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(cleanHost);
  if (!isIpv4 && cleanHost !== 'localhost' && labels.length < 2) {
    return false;
  }
  return labels.every(
    (lbl) => lbl.length > 0 && !lbl.startsWith('-') && !lbl.endsWith('-')
  );
}

function isGoogleRelatedCookieHost(cleanHost: string): boolean {
  const lower = cleanHost.toLowerCase();
  return (
    lower === 'google.com' ||
    lower.endsWith('.google.com') ||
    lower === 'youtube.com' ||
    lower.endsWith('.youtube.com')
  );
}

/**
 * Converts a raw Chromium CDP `Storage.getCookies` entry into an exact Electron
 * `CookiesSetDetails` payload preserving `__Host-` invariants, host-only vs `.domain` wildcard
 * semantics, `SameSite` mapping, `HttpOnly`, `Secure`, `path`, and session vs persistent expiry.
 *
 * Returns `null` for non-HTTP/non-HTTPS, malformed, or already-expired entries.
 */
export function cdpCookieToElectronSetDetails(
  raw: RawCdpCookie,
  nowUnixSeconds: number
): { details: Electron.CookiesSetDetails; cleanHost: string } | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    return null;
  }
  if (typeof raw.value !== 'string') {
    return null;
  }

  // Reject non-HTTP(S) cookie source schemes (e.g. chrome-extension://, file://)
  if (typeof raw.sourceScheme === 'string' && raw.sourceScheme.trim()) {
    const schemeTag = raw.sourceScheme.trim().toLowerCase();
    if (
      schemeTag !== 'secure' &&
      schemeTag !== 'nonsecure' &&
      schemeTag !== 'unset' &&
      schemeTag !== 'http' &&
      schemeTag !== 'https'
    ) {
      return null;
    }
  }

  const name = raw.name;
  const rawDomain = typeof raw.domain === 'string' ? raw.domain.trim() : '';
  if (!rawDomain || rawDomain.includes('://')) {
    return null;
  }
  const cleanHost = rawDomain.replace(/^\.+/, '').toLowerCase();
  if (!isValidHttpCookieHostname(cleanHost)) {
    return null;
  }

  const isHostPrefix = name.startsWith('__Host-');
  // RFC 6265bis: `__Host-` cookies MUST NOT carry a wildcard leading-dot Domain attribute
  if (isHostPrefix && rawDomain.startsWith('.')) {
    return null;
  }
  const isSecurePrefix = isHostPrefix || name.startsWith('__Secure-');

  let sameSite: 'strict' | 'lax' | 'no_restriction' | 'unspecified' = 'unspecified';
  const rawSameSite = typeof raw.sameSite === 'string' ? raw.sameSite.trim() : '';
  if (rawSameSite === 'Strict' || rawSameSite === 'strict') {
    sameSite = 'strict';
  } else if (rawSameSite === 'Lax' || rawSameSite === 'lax') {
    sameSite = 'lax';
  } else if (
    rawSameSite === 'None' ||
    rawSameSite === 'none' ||
    rawSameSite === 'no_restriction'
  ) {
    sameSite = 'no_restriction';
  }

  const secure = Boolean(
    isHostPrefix ||
      isSecurePrefix ||
      sameSite === 'no_restriction' ||
      raw.secure === true ||
      (typeof raw.sourceScheme === 'string' &&
        raw.sourceScheme.trim().toLowerCase() === 'secure')
  );

  const cookiePath = isHostPrefix
    ? '/'
    : typeof raw.path === 'string' && raw.path.startsWith('/')
      ? raw.path
      : '/';

  const expiresNum =
    typeof raw.expires === 'number' && Number.isFinite(raw.expires) ? raw.expires : -1;
  const isSessionCookie = Boolean(raw.session) || expiresNum <= 0;
  if (!isSessionCookie && expiresNum <= nowUnixSeconds + 1) {
    return null;
  }

  // Host-only invariant:
  // - `__Host-*`: url='https://<cleanHost>/', secure=true, path='/', NO `domain` field!
  // - `!rawDomain.startsWith('.')`: host-only cookie, NO `domain` field!
  // - `rawDomain.startsWith('.')`: wildcard domain cookie, pass `domain: rawDomain.toLowerCase()`!
  const isWildcardDomainCookie = !isHostPrefix && rawDomain.startsWith('.');
  const scheme = secure ? 'https' : 'http';
  const url = isHostPrefix
    ? `https://${cleanHost}/`
    : `${scheme}://${cleanHost}${cookiePath}`;

  const details: Electron.CookiesSetDetails = {
    url,
    name,
    value: raw.value,
    path: cookiePath,
    secure,
    httpOnly: Boolean(raw.httpOnly),
    sameSite,
    ...(isWildcardDomainCookie ? { domain: rawDomain.toLowerCase() } : {}),
    ...(!isSessionCookie ? { expirationDate: expiresNum } : {})
  };

  return { details, cleanHost };
}

export class PasskeyChromeAssistant {
  private readonly onSessionsChanged: () => void;
  private readonly sessions = new Map<CageId, ActivePasskeyChromeEntry>();
  private readonly launchLocks = new Map<CageId, Promise<PasskeyLaunchInternalResult>>();
  private readonly syncLocks = new Map<CageId, Promise<PasskeySyncInternalResult>>();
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
      debugPort: live.debugPort,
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
    fallbackCleanEntryUrl?: string | null;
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
      fallbackCleanEntryUrl?: string | null;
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
    const validatedUrl = resolveCleanPasskeyLaunchUrl(
      candidateUrl,
      params.fallbackCleanEntryUrl
    );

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

    // 5. Allocate Free Loopback Debug Port (ZERO CDP connection made during login!)
    //    & Create Owner-Only `0700` Ephemeral User-Data-Dir
    let debugPort = 0;
    try {
      debugPort = await allocateLoopbackPort();
    } catch (err) {
      return {
        ok: false,
        session: null,
        errorCode: 'SPAWN_FAILED',
        error: `分配本地受控同步端口失败：${err instanceof Error ? err.message : String(err)}`
      };
    }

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
    // Security & Anti-BotGuard Invariant:
    // Include `--remote-debugging-port` & `--remote-debugging-address=127.0.0.1` ONLY,
    // NEVER `--enable-automation`, NEVER `--password-store` (preserve native macOS Touch ID / Passkey),
    // and NEVER connect to `debugPort` until explicit user click!
    const args: string[] = [
      `--user-data-dir=${tempDir}`,
      `--proxy-server=socks5://127.0.0.1:${localProxyPort}`,
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      '--disable-quic',
      '--disable-features=AsyncDns,DnsOverHttps',
      `--lang=${locale}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--no-service-autorun',
      '--disable-sync',
      `--remote-debugging-port=${debugPort}`,
      '--remote-debugging-address=127.0.0.1',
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
      debugPort,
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

  /**
   * One-shot transient Cookie synchronization from the cage's running temporary Chrome instance
   * back into THAT exact cage's isolated Electron `persist:cage-<id>` session, followed by
   * immediate graceful termination & tempDir incineration.
   *
   * Zero-Leakage & Safety Invariants:
   * - Fail-closed if cage is missing, offline, hibernated, Kill Switch engaged, or has no live Chrome;
   * - Connects ONLY to `127.0.0.1:<entry.debugPort>` via raw loopback TCP (5s hard timeout) and disconnects immediately;
   * - If 0 valid syncable cookies are found, returns a clear prompt and KEEPS temporary Chrome open;
   * - NEVER logs or returns any plaintext Cookie `value`.
   */
  public async syncCookiesToCageAndClose(params: {
    cage: PasskeyGateCageContext | null;
    targetSession: Session | null;
    isSystemSuspendedOrRevalidating?: boolean;
  }): Promise<PasskeySyncInternalResult> {
    const { cage, targetSession } = params;
    const reqCageId = cage?.id ?? '';

    if (this.disposed) {
      return {
        ok: false,
        cageId: reqCageId,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'COOKIE_IMPORT_FAILED',
        error: '应用正在退出，已中止 Cookie 同步'
      };
    }

    if (!cage || !cage.exists) {
      return {
        ok: false,
        cageId: reqCageId,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'CAGE_NOT_FOUND',
        error: '未找到目标谷歌笼子，已拒绝同步 Cookie'
      };
    }

    const inFlight = this.syncLocks.get(cage.id);
    if (inFlight) {
      return inFlight;
    }

    const job = this.syncCookiesToCageInternal(params, cage, targetSession);
    this.syncLocks.set(cage.id, job);
    try {
      return await job;
    } finally {
      if (this.syncLocks.get(cage.id) === job) {
        this.syncLocks.delete(cage.id);
      }
    }
  }

  private async syncCookiesToCageInternal(
    params: {
      isSystemSuspendedOrRevalidating?: boolean;
    },
    cage: PasskeyGateCageContext,
    targetSession: Session | null
  ): Promise<PasskeySyncInternalResult> {
    // 1. Strict Pre-flight Gate Checks
    if (cage.hibernated) {
      return {
        ok: false,
        cageId: cage.id,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'CAGE_HIBERNATED',
        error: '当前笼子处于冷冻休眠态，无法写入登录态 Cookie'
      };
    }

    if (cage.preflightStatus !== 'passed' || !cage.sessionLocked || !targetSession) {
      return {
        ok: false,
        cageId: cage.id,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'CAGE_NOT_ACTIVATED',
        error: '当前笼子未处于在线锁区态，已拒绝写入登录态 Cookie'
      };
    }

    if (cage.killSwitchEngaged || params.isSystemSuspendedOrRevalidating) {
      return {
        ok: false,
        cageId: cage.id,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'KILL_SWITCH_ENGAGED',
        error: '当前笼子已开启物理断网（Kill Switch），请恢复联网后再同步登录态'
      };
    }

    const liveEntry = this.reapStaleEntryIfDead(cage.id);
    if (
      !liveEntry ||
      liveEntry.cageId !== cage.id ||
      !Number.isInteger(liveEntry.pid) ||
      liveEntry.pid <= 0 ||
      !Number.isInteger(liveEntry.debugPort) ||
      liveEntry.debugPort <= 0
    ) {
      return {
        ok: false,
        cageId: cage.id,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'NO_RUNNING_SESSION',
        error: '当前笼子没有正在运行的锁区临时 Chrome 会话'
      };
    }

    // 2. Transient One-Shot Loopback CDP Pull (`5s` total deadline, immediate disconnect)
    const startedMs = Date.now();
    let rawCookies: RawCdpCookie[];
    try {
      const wsUrl = await fetchLoopbackBrowserWsDebuggerUrl(
        liveEntry.debugPort,
        CDP_SYNC_TIMEOUT_MS
      );
      const remainingMs = Math.max(400, CDP_SYNC_TIMEOUT_MS - (Date.now() - startedMs));
      rawCookies = await fetchCdpCookiesViaTransientLoopbackWs(
        wsUrl,
        liveEntry.debugPort,
        remainingMs
      );
    } catch (err) {
      return {
        ok: false,
        cageId: cage.id,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'CDP_CONNECT_FAILED',
        error: err instanceof Error ? err.message : '读取临时 Chrome 会话 Cookie 失败'
      };
    }

    // Re-verify the exact same Chrome session & cage are still valid after async CDP fetch
    const postFetchEntry = this.reapStaleEntryIfDead(cage.id);
    if (!postFetchEntry || postFetchEntry.sessionId !== liveEntry.sessionId) {
      return {
        ok: false,
        cageId: cage.id,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'NO_RUNNING_SESSION',
        error: '临时 Chrome 会话在同步完成前已退出，请重新打开后重试'
      };
    }

    // 3. Filter & Map Valid HTTP/HTTPS Cookies
    const nowUnixSeconds = Date.now() / 1000;
    const prepared: Array<{ details: Electron.CookiesSetDetails; cleanHost: string }> = [];
    for (const rawItem of rawCookies) {
      const converted = cdpCookieToElectronSetDetails(rawItem, nowUnixSeconds);
      if (converted) {
        prepared.push(converted);
      }
    }

    // 0-Cookie Mis-click Guard: Keep temporary Chrome open so user can finish signing in!
    if (prepared.length === 0) {
      return {
        ok: false,
        cageId: cage.id,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'NO_COOKIES_TO_SYNC',
        error: '暂未检测到已登录的会话 Cookie，请先在临时 Chrome 完成登录后再点同步'
      };
    }

    // 4. Write Losslessly Into Target Cage's `persist:cage-<id>` Partition (NEVER print cookie values!)
    let importedCount = 0;
    let googleCookieCount = 0;
    for (const item of prepared) {
      try {
        await targetSession.cookies.set(item.details);
        importedCount += 1;
        if (isGoogleRelatedCookieHost(item.cleanHost)) {
          googleCookieCount += 1;
        }
      } catch {
        // Skip individual rejected cookie without ever logging sensitive `value`
      }
    }

    if (importedCount === 0) {
      return {
        ok: false,
        cageId: cage.id,
        importedCount: 0,
        googleCookieCount: 0,
        closedChrome: false,
        errorCode: 'NO_COOKIES_TO_SYNC',
        error: '暂未检测到已登录的会话 Cookie，请先在临时 Chrome 完成登录后再点同步'
      };
    }

    try {
      await targetSession.cookies.flushStore();
    } catch {
      // Ignore transient flush warning after successful cookie writes
    }

    // 5. Auto-Incinerate Temporary Chrome Process Group & `0700` Temp Directory
    const closedChrome = await this.closeForCage(cage.id);

    return {
      ok: true,
      cageId: cage.id,
      importedCount,
      googleCookieCount,
      closedChrome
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
