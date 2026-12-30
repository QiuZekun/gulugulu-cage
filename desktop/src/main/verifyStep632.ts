import { app, session, type BrowserWindow, type WebContents } from 'electron';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_CLEAN_GOOGLE_SIGNIN_FALLBACK_URL,
  DEFAULT_PASSKEY_SECURITY_SETTINGS_URL,
  DEFAULT_POST_PASSKEY_SYNC_FALLBACK_URL,
  MOCK_INSPECT_URL,
  type ThemeMode
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import { isProcessAlive } from './passkeyChromeAssistant';

// Anti-Hang Hard Rule #2: Top-level uncaughtException / unhandledRejection & hard timeout exit
if (
  process.argv.includes('--verify-step-6.3.2') ||
  process.argv.includes('--verify-step-6.3.2-electron')
) {
  process.on('uncaughtException', (err) => {
    console.error('[verify-step-6.3.2] uncaughtException:', err);
    app.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[verify-step-6.3.2] unhandledRejection:', reason);
    app.exit(1);
  });
  const topLevelHardTimer = setTimeout(() => {
    console.error('[verify-step-6.3.2] HARD TIMEOUT reached; forcing exit(1).');
    app.exit(1);
  }, 150000);
  topLevelHardTimer.unref();
}

export interface Step632BannerGeometrySample {
  id: string;
  theme: ThemeMode;
  windowWidth: number;
  windowHeight: number;
  mode: 'prompt' | 'running' | 'synced';
  bannerFound: boolean;
  bannerHeightPx: number;
  singleRowHeightOk: boolean;
  labelNotTruncated: boolean;
  allButtonsVisibleAndUnclipped: boolean;
  noWindowHorizontalOverflow: boolean;
  webViewTopY: number;
  bannerBottomY: number;
  viewportDomTopY: number;
  zeroWebViewOcclusion: boolean;
}

export interface Step632VerificationReport {
  ok: boolean;
  timestamp: string;
  errors: string[];
  screenshots: string[];
  passkeyDegradationAndStealth: {
    isSecureContext: boolean;
    uvpaaFalse: boolean;
    conditionalMediationFalse: boolean;
    clientCapabilitiesAllFalse: boolean;
    clientCapabilitiesRaw: Record<string, unknown>;
    credentialsGetRejectedNotAllowed: boolean;
    credentialsGetElapsedMs: number;
    credentialsGetUnder500Ms: boolean;
    credentialsCreateRejectedNotAllowed: boolean;
    credentialsCreateElapsedMs: number;
    credentialsCreateUnder500Ms: boolean;
    nonPublicKeyPasswordUninterfered: boolean;
    nativeToStringAllCloaked: boolean;
    noConstructiblePrototypes: boolean;
    aboutBlankIframeConsistent: boolean;
    webdriverFalse: boolean;
    debuggerAttachedFalse: boolean;
    leakedWindowGlobals: string[];
  };
  uiTriggerAndBoundsSync: {
    hiddenInitially: boolean;
    baselineViewY: number;
    baselineViewHeight: number;
    appearedOnJsChallenge: boolean;
    jsChallengeViewY: number;
    jsChallengeBannerHeight: number;
    httpsCurrentBtnHiddenOnHttpUrl: boolean;
    shiftedDownWithoutOcclusion: boolean;
    dismissRestoredExactBounds: boolean;
    restoredViewY: number;
    appearedOnChallengePkRoute: boolean;
    httpsCurrentBtnShownOnHttpsUrl: boolean;
    autoCollapsedOnNonChallengeNavigation: boolean;
  };
  chromeAssistantGatesAndLifecycle: {
    missingChromeGracefulInlineError: boolean;
    missingChromeForbidsSafariFallback: boolean;
    rejectedWhenKillSwitchEngaged: boolean;
    rejectedWhenCageHibernated: boolean;
    rejectedWhenCageBlocked: boolean;
    rejectedFileProtocolUrl: boolean;
    rejectedHttpProtocolUrl: boolean;
    rejectedJavascriptProtocolUrl: boolean;
    rejectedChromeProtocolUrl: boolean;
    zeroSpawnsDuringRejectedGates: boolean;
    validLaunchSucceeded: boolean;
    proxyArgExactMatch: boolean;
    hostResolverRulesExactMatch: boolean;
    disableQuicArgPresent: boolean;
    disableAsyncDnsAndDohArgPresent: boolean;
    remoteDebuggingPortArgPresent: boolean;
    remoteDebuggingAddressLoopbackExact: boolean;
    zeroEnableAutomationFlag: boolean;
    noServiceAutorunArgPresent: boolean;
    zeroPasswordStoreOverrideFlag: boolean;
    userDataDirUnderTmpPrefix: boolean;
    userDataDirModeOctal: string;
    tzEnvExactMatch: boolean;
    langEnvExactMatch: boolean;
    cleanEntryRecordedBeforeRedirect: boolean;
    targetUrlStrippedStaleTlAndPart: boolean;
    targetUrlExactMatch: boolean;
    noHistoryFallbackToCleanServiceLogin: boolean;
    singleInstancePerCageEnforced: boolean;
    childExitAutoCleanedTempDir: boolean;
    uiCloseBtnKilledAndCleanedTempDir: boolean;
    hibernateCageKilledAndCleanedTempDir: boolean;
    deleteCageKilledAndCleanedTempDir: boolean;
  };
  cdpCookieSyncAndIsolation: {
    zeroCdpRequestsAfter500MsLoginIdle: boolean;
    cdpRequestsDuringLoginIdle: number;
    emptyCookieSyncProtectedWithoutClosing: boolean;
    emptyCookieBannerMessageMatched: boolean;
    chromeStayedAliveAfterEmptySync: boolean;
    syncButtonHoldWidthIdlePx: number;
    syncButtonHoldWidthLoadingPx: number;
    syncButtonZeroWidthJitter: boolean;
    validCookieSyncSucceeded: boolean;
    importedCookieCount: number;
    googleCookieCount: number;
    hostPrefixGapsStrictlyHostOnly: boolean;
    domainWildcardSidAnd1PsidExact: boolean;
    sessionCookieHostOnlyAndStrictExact: boolean;
    invalidNonHttpCookiesFilteredOut: boolean;
    otherCagesZeroCrossTalkCookies: boolean;
    tempChromeAutoExitedOnSync: boolean;
    tempDirAutoDeletedOnSync: boolean;
    postSyncReturnedToCleanEntryUrl: boolean;
    postSyncOAuthReceivedSyncedCookies: boolean;
    postSyncNoHistoryEscapedDeadConsentUrl: boolean;
    syncedSuccessBannerRenderedAndDismissible: boolean;
    zeroPlaintextCookieValueInLogs: boolean;
  };
  visualGeometrySamples: Step632BannerGeometrySample[];
  quitCleanupTarget: {
    pid: number;
    tempDir: string;
  } | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 8000,
  pollMs = 40
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) {
        return true;
      }
    } catch {
      // Retry until deadline
    }
    await sleep(pollMs);
  }
  try {
    return Boolean(await predicate());
  } catch {
    return false;
  }
}

async function settleFrames(win: BrowserWindow, waitMs = 150): Promise<void> {
  await sleep(waitMs);
  if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
    await win.webContents
      .executeJavaScript(
        `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
        true
      )
      .catch(() => {});
  }
}

async function waitForWebContentsLoaded(
  wc: WebContents,
  timeoutMs = 15000
): Promise<void> {
  const ok = await waitForCondition(async () => {
    if (wc.isDestroyed()) {
      return false;
    }
    const u = wc.getURL();
    if (wc.isLoadingMainFrame() || !u || u === 'about:blank') {
      return false;
    }
    const rs = await wc.executeJavaScript('document.readyState', true).catch(() => '');
    return rs === 'complete' || rs === 'interactive';
  }, timeoutMs);
  if (!ok) {
    throw new Error(`Timed out waiting for WebContents load (${wc.getURL()})`);
  }
}

/**
 * Offline loopback HTTPS + SOCKS5 mock server so an isolated US cage can navigate to
 * `https://accounts.google.com/v3/signin/challenge/pk` 100% offline with zero public network I/O.
 */
class LocalOfflineHttpsGoogleChallengeServer {
  private httpsServer: https.Server | null = null;
  private socksServer: net.Server | null = null;
  private readonly sockets = new Set<{ destroy: () => unknown }>();
  public httpsPort = 0;
  public socksPort = 0;
  public oauthAuthorizedWithSyncedCookie = false;
  private certDir = '';

  public async start(): Promise<number> {
    this.certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-632-tls-'));
    const keyPath = path.join(this.certDir, 'key.pem');
    const certPath = path.join(this.certDir, 'cert.pem');
    execFileSync(
      '/usr/bin/openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=accounts.google.com'
      ],
      { stdio: 'ignore' }
    );

    const keyPem = fs.readFileSync(keyPath, 'utf8');
    const certPem = fs.readFileSync(certPath, 'utf8');

    await new Promise<void>((resolve, reject) => {
      const srv = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
        const reqUrl = req.url || '/';
        const pathnameOnly = reqUrl.split('?')[0] || '/';
        const cookieHeader = String(req.headers.cookie || '');

        // Simulate real Google OAuth entry:
        // - When unauthenticated (no `__Host-GAPS`), HTTP 302 redirects to session-bound `/v3/signin/challenge/pk?TL=...&part=...`
        // - After Passkey Cookie sync (`__Host-GAPS` present), completes cleanly with 200 OK!
        if (pathnameOnly === '/o/oauth2/auth') {
          if (!cookieHeader.includes('__Host-GAPS=')) {
            res.writeHead(302, {
              Location:
                'https://accounts.google.com/v3/signin/challenge/pk?TL=stale-token&part=stale-part',
              'Cache-Control': 'no-store'
            });
            res.end();
            return;
          }
          this.oauthAuthorizedWithSyncedCookie = true;
        }

        const isChallengePk = /\/challenge\/(?:pk|sk)/i.test(pathnameOnly);
        const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${isChallengePk ? 'Sign in - Google Accounts (Passkey)' : 'Google Account'}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px 24px;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
      background: #f8f9fa;
      color: #1f1f1f;
    }
    .top-anchor-marker {
      display: flex;
      align-items: center;
      justify-content: space-between;
      max-width: 480px;
      margin: 0 auto 16px;
      padding: 8px 14px;
      border-radius: 8px;
      border: 1px solid #dadce0;
      background: #ffffff;
      font-size: 12px;
      color: #444746;
    }
    .g-card {
      max-width: 480px;
      margin: 0 auto;
      padding: 32px;
      border-radius: 16px;
      border: 1px solid #dadce0;
      background: #ffffff;
    }
    .g-title {
      margin: 0 0 8px;
      font-size: 22px;
      font-weight: 500;
    }
    .g-sub {
      margin: 0 0 20px;
      font-size: 14px;
      color: #444746;
      line-height: 1.5;
    }
    .g-pill {
      display: inline-block;
      padding: 4px 12px;
      border-radius: 999px;
      border: 1px solid #dadce0;
      font-size: 13px;
      color: #1f1f1f;
      margin-bottom: 20px;
    }
    .g-btn {
      display: inline-block;
      padding: 9px 20px;
      border-radius: 999px;
      background: #0b57d0;
      color: #ffffff;
      font-size: 14px;
      font-weight: 500;
    }
  </style>
</head>
<body>
  <div class="top-anchor-marker" id="webview-top-marker">
    <span>accounts.google.com</span>
    <span>${isChallengePk ? '/v3/signin/challenge/pk' : pathnameOnly}</span>
  </div>
  <div class="g-card">
    <h1 class="g-title">${isChallengePk ? 'Use your passkey to confirm it’s really you' : 'Google Account Home'}</h1>
    <div class="g-pill">us-nurture-account@gmail.com</div>
    <p class="g-sub">
      ${
        isChallengePk
          ? 'Your device will ask for your fingerprint, face, or screen lock to verify your identity.'
          : 'Signed-in normal page without passkey challenge.'
      }
    </p>
    <span class="g-btn">${isChallengePk ? 'Continue' : 'Manage account'}</span>
  </div>
</body>
</html>`;
        const buf = Buffer.from(html, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': String(buf.byteLength),
          'Cache-Control': 'no-store'
        });
        res.end(buf);
      });
      srv.on('connection', (sock) => {
        this.sockets.add(sock);
        sock.on('close', () => this.sockets.delete(sock));
      });
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed binding local HTTPS challenge server'));
          return;
        }
        this.httpsServer = srv;
        this.httpsPort = addr.port;
        resolve();
      });
    });

    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer((client) => {
        this.sockets.add(client);
        client.setNoDelay(true);
        client.on('close', () => this.sockets.delete(client));
        client.on('error', () => {});

        let stage: 'greet' | 'connect' | 'http' | 'tunnel' = 'greet';
        let buf = Buffer.alloc(0);

        client.on('data', (chunk: Buffer) => {
          if (stage === 'tunnel') {
            return;
          }
          buf = Buffer.concat([buf, chunk]);
          while (true) {
            if (stage === 'greet') {
              if (buf.length < 2) return;
              const nMethods = buf[1];
              if (buf.length < 2 + nMethods) return;
              buf = buf.subarray(2 + nMethods);
              client.write(Buffer.from([0x05, 0x00]));
              stage = 'connect';
              continue;
            }
            if (stage === 'connect') {
              if (buf.length < 4) return;
              const atyp = buf[3];
              let consumed = 0;
              let dstPort = 80;
              if (atyp === 0x01) {
                if (buf.length < 10) return;
                dstPort = (buf[8] << 8) | buf[9];
                consumed = 10;
              } else if (atyp === 0x03) {
                if (buf.length < 5) return;
                const dlen = buf[4];
                if (buf.length < 5 + dlen + 2) return;
                dstPort = (buf[5 + dlen] << 8) | buf[6 + dlen];
                consumed = 5 + dlen + 2;
              } else if (atyp === 0x04) {
                if (buf.length < 22) return;
                dstPort = (buf[20] << 8) | buf[21];
                consumed = 22;
              } else {
                client.destroy();
                return;
              }
              const leftover = buf.subarray(consumed);
              buf = Buffer.alloc(0);
              client.write(
                Buffer.from([
                  0x05,
                  0x00,
                  0x00,
                  0x01,
                  127,
                  0,
                  0,
                  1,
                  (dstPort >> 8) & 0xff,
                  dstPort & 0xff
                ])
              );

              if (dstPort === 443) {
                stage = 'tunnel';
                const upstream = net.connect(this.httpsPort, '127.0.0.1', () => {
                  if (leftover.length > 0) {
                    upstream.write(leftover);
                  }
                  client.pipe(upstream);
                  upstream.pipe(client);
                });
                this.sockets.add(upstream);
                upstream.on('close', () => {
                  this.sockets.delete(upstream);
                  client.destroy();
                });
                upstream.on('error', () => client.destroy());
                client.on('close', () => upstream.destroy());
                return;
              }

              buf = leftover;
              stage = 'http';
              continue;
            }
            if (stage === 'http') {
              const hdrEnd = buf.indexOf('\r\n\r\n');
              if (hdrEnd === -1) return;
              const rawReq = buf.subarray(0, hdrEnd).toString('latin1');
              buf = buf.subarray(hdrEnd + 4);
              const firstLine = rawReq.split('\r\n')[0] ?? 'GET /json HTTP/1.1';
              const rawPath = firstLine.split(' ')[1] ?? '/json';
              const cleanPath = rawPath.replace(/^https?:\/\/[^/]+/i, '').split('?')[0] || '/';
              const keepAlive = rawReq.toLowerCase().includes('connection: keep-alive');

              if (cleanPath === '/json') {
                const body = Buffer.from(
                  JSON.stringify({
                    ip: '104.28.14.88',
                    country: 'US',
                    city: 'Los Angeles',
                    timezone: 'America/Los_Angeles',
                    asn: 'AS13335',
                    org: 'Cloudflare US Residential Mock',
                    dns_pop: 'LAX-UnitedStates'
                  }),
                  'utf8'
                );
                client.write(
                  `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: ${
                    keepAlive ? 'keep-alive' : 'close'
                  }\r\nContent-Length: ${body.length}\r\n\r\n`
                );
                client.write(body);
              } else {
                const html = Buffer.from(
                  `<!doctype html><html><head><meta charset="utf-8"><title>US Mock Inspect</title></head><body><h1>US Mock Ready</h1></body></html>`,
                  'utf8'
                );
                client.write(
                  `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: ${
                    keepAlive ? 'keep-alive' : 'close'
                  }\r\nContent-Length: ${html.length}\r\n\r\n`
                );
                client.write(html);
              }
              if (!keepAlive) {
                client.end();
                return;
              }
            }
          }
        });
      });

      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed binding local SOCKS5 forwarder'));
          return;
        }
        this.socksServer = srv;
        this.socksPort = addr.port;
        resolve(this.socksPort);
      });
    });
  }

  public async stop(): Promise<void> {
    for (const sock of [...this.sockets]) {
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
    }
    this.sockets.clear();
    if (this.socksServer) {
      const s = this.socksServer;
      this.socksServer = null;
      await new Promise<void>((r) => s.close(() => r()));
    }
    if (this.httpsServer) {
      const h = this.httpsServer;
      this.httpsServer = null;
      await new Promise<void>((r) => h.close(() => r()));
    }
    if (this.certDir) {
      fs.rmSync(this.certDir, { recursive: true, force: true });
      this.certDir = '';
    }
  }
}

interface StubLaunchRecord {
  pid: number;
  argv: string[];
  tz: string;
  lang: string;
  debugPort: number;
  debugAddress: string;
  userDataDir: string;
  userDataDirExistsAtBoot: boolean;
  userDataDirModeOctal: string;
  startedAt: string;
}

interface StubCdpStats {
  totalRequests: number;
  httpVersionHits: number;
  wsHandshakes: number;
  storageGetCookiesCalls: number;
}

/**
 * Executable temporary Chrome stub that:
 * 1. Records all CLI args, `TZ`, `LANG`, and `0700` `--user-data-dir` permissions;
 * 2. Binds a real loopback HTTP (`/json/version`) + RFC6455 WebSocket server on
 *    `--remote-debugging-address` / `--remote-debugging-port`;
 * 3. Tracks exact incoming CDP request counts so `verifyStep632` can assert `0` CDP connections
 *    occurred during the login window prior to user clicking "同步登录态回笼子并关闭";
 * 4. Serves dynamic `Storage.getCookies` fixtures from `cookiesFixturePath` (with optional `delayMs`
 *    so `verifyStep632` can measure `.hold-width-btn` width during `同步中…` loading!).
 */
function createFakeChromeExecutableStub(workDir: string): {
  stubPath: string;
  logFilePath: string;
  cdpStatsPath: string;
  cookiesFixturePath: string;
  readRecords: () => StubLaunchRecord[];
  readCdpStats: () => StubCdpStats;
  writeCookiesFixture: (payload: {
    delayMs?: number;
    cookies: Array<Record<string, unknown>>;
  }) => void;
} {
  const stubPath = path.join(workDir, 'fake-google-chrome.py');
  const logFilePath = path.join(workDir, 'fake-chrome-launches.jsonl');
  const cdpStatsPath = path.join(workDir, 'fake-chrome-cdp-stats.json');
  const cookiesFixturePath = path.join(workDir, 'fake-chrome-cookies-fixture.json');

  fs.writeFileSync(
    cdpStatsPath,
    JSON.stringify({
      totalRequests: 0,
      httpVersionHits: 0,
      wsHandshakes: 0,
      storageGetCookiesCalls: 0
    }),
    'utf8'
  );
  fs.writeFileSync(
    cookiesFixturePath,
    JSON.stringify({ delayMs: 0, cookies: [] }),
    'utf8'
  );

  const script = `#!/usr/bin/env python3
import base64
import hashlib
import json
import os
import signal
import socket
import struct
import sys
import threading
import time

log_path = ${JSON.stringify(logFilePath)}
stats_path = ${JSON.stringify(cdpStatsPath)}
fixture_path = ${JSON.stringify(cookiesFixturePath)}
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

args = sys.argv[1:]
user_data_dir = ""
debug_port = 0
debug_addr = "127.0.0.1"
for a in args:
    if a.startswith("--user-data-dir="):
        user_data_dir = a.split("=", 1)[1]
    elif a.startswith("--remote-debugging-port="):
        try:
            debug_port = int(a.split("=", 1)[1])
        except ValueError:
            debug_port = 0
    elif a.startswith("--remote-debugging-address="):
        debug_addr = a.split("=", 1)[1]

exists_at_boot = os.path.isdir(user_data_dir) if user_data_dir else False
mode_octal = ""
if exists_at_boot:
    mode_octal = "0" + oct(os.stat(user_data_dir).st_mode & 0o777)[2:]
    marker = os.path.join(user_data_dir, "Default")
    os.makedirs(marker, exist_ok=True)
    with open(os.path.join(marker, "Cookies-ephemeral"), "w", encoding="utf-8") as cf:
        cf.write("ephemeral-locked-session")

stats_lock = threading.Lock()
stats = {
    "totalRequests": 0,
    "httpVersionHits": 0,
    "wsHandshakes": 0,
    "storageGetCookiesCalls": 0,
}

def bump_stat(key):
    with stats_lock:
        stats["totalRequests"] += 1
        stats[key] = stats.get(key, 0) + 1
        tmp = f"{stats_path}.{os.getpid()}.tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as sf:
                json.dump(stats, sf)
            os.replace(tmp, stats_path)
        except OSError:
            pass

def encode_ws_text_frame(text_str):
    data = text_str.encode("utf-8")
    n = len(data)
    if n < 126:
        hdr = bytes([0x81, n])
    elif n <= 0xFFFF:
        hdr = bytes([0x81, 126]) + struct.pack("!H", n)
    else:
        hdr = bytes([0x81, 127]) + struct.pack("!Q", n)
    return hdr + data

def read_ws_frame(conn, initial_buf):
    buf = initial_buf
    while len(buf) < 2:
        chunk = conn.recv(4096)
        if not chunk:
            return None, buf
        buf += chunk
    b0, b1 = buf[0], buf[1]
    opcode = b0 & 0x0F
    masked = (b1 & 0x80) != 0
    plen = b1 & 0x7F
    off = 2
    if plen == 126:
        while len(buf) < 4:
            chunk = conn.recv(4096)
            if not chunk:
                return None, buf
            buf += chunk
        plen = struct.unpack("!H", buf[2:4])[0]
        off = 4
    elif plen == 127:
        while len(buf) < 10:
            chunk = conn.recv(4096)
            if not chunk:
                return None, buf
            buf += chunk
        plen = struct.unpack("!Q", buf[2:10])[0]
        off = 10
    need = off + (4 if masked else 0) + plen
    while len(buf) < need:
        chunk = conn.recv(4096)
        if not chunk:
            return None, buf
        buf += chunk
    if masked:
        mkey = buf[off:off + 4]
        raw = bytearray(buf[off + 4:need])
        for i in range(len(raw)):
            raw[i] ^= mkey[i & 3]
        payload = bytes(raw)
    else:
        payload = buf[off:need]
    rest = buf[need:]
    return (opcode, payload), rest

def handle_conn(conn):
    try:
        conn.settimeout(5.0)
        buf = b""
        while b"\\r\\n\\r\\n" not in buf:
            chunk = conn.recv(4096)
            if not chunk:
                return
            buf += chunk
        hdr_bytes, rest = buf.split(b"\\r\\n\\r\\n", 1)
        lines = hdr_bytes.decode("latin1").split("\\r\\n")
        req_line = lines[0] if lines else ""
        parts = req_line.split(" ")
        path_str = parts[1] if len(parts) > 1 else "/"
        headers = {}
        for ln in lines[1:]:
            if ":" in ln:
                k, v = ln.split(":", 1)
                headers[k.strip().lower()] = v.strip()

        if headers.get("upgrade", "").lower() == "websocket":
            bump_stat("wsHandshakes")
            ws_key = headers.get("sec-websocket-key", "")
            accept = base64.b64encode(
                hashlib.sha1((ws_key + GUID).encode("ascii")).digest()
            ).decode("ascii")
            resp = (
                "HTTP/1.1 101 Switching Protocols\\r\\n"
                "Upgrade: websocket\\r\\n"
                "Connection: Upgrade\\r\\n"
                f"Sec-WebSocket-Accept: {accept}\\r\\n\\r\\n"
            )
            conn.sendall(resp.encode("ascii"))
            while True:
                frame, rest = read_ws_frame(conn, rest)
                if frame is None:
                    break
                opcode, payload = frame
                if opcode == 0x8:
                    break
                if opcode == 0x1:
                    msg = json.loads(payload.decode("utf-8"))
                    req_id = msg.get("id", 1)
                    method = msg.get("method", "")
                    if method == "Storage.getCookies":
                        bump_stat("storageGetCookiesCalls")
                        fixture = {"delayMs": 0, "cookies": []}
                        try:
                            with open(fixture_path, "r", encoding="utf-8") as ff:
                                fixture = json.load(ff)
                        except Exception:
                            pass
                        delay_ms = int(fixture.get("delayMs", 0) or 0)
                        if delay_ms > 0:
                            time.sleep(delay_ms / 1000.0)
                        out_json = json.dumps({
                            "id": req_id,
                            "result": {"cookies": fixture.get("cookies", [])}
                        }, ensure_ascii=False)
                        conn.sendall(encode_ws_text_frame(out_json))
                    else:
                        conn.sendall(encode_ws_text_frame(json.dumps({
                            "id": req_id,
                            "error": {"code": -32601, "message": "Unsupported method"}
                        })))
            return

        if path_str.startswith("/json/version"):
            bump_stat("httpVersionHits")
            body = json.dumps({
                "Browser": "Chrome/136.0.0.0",
                "Protocol-Version": "1.3",
                "webSocketDebuggerUrl": f"ws://127.0.0.1:{debug_port}/devtools/browser/gulu-stub-browser"
            }).encode("utf-8")
            hdr = (
                "HTTP/1.1 200 OK\\r\\n"
                "Content-Type: application/json\\r\\n"
                "Connection: close\\r\\n"
                f"Content-Length: {len(body)}\\r\\n\\r\\n"
            ).encode("ascii")
            conn.sendall(hdr + body)
        else:
            conn.sendall(b"HTTP/1.1 404 Not Found\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n")
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except Exception:
            pass

srv_sock = None
if debug_port > 0:
    srv_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv_sock.bind((debug_addr or "127.0.0.1", debug_port))
    srv_sock.listen(16)
    def accept_loop():
        while True:
            try:
                c, _ = srv_sock.accept()
                t = threading.Thread(target=handle_conn, args=(c,), daemon=True)
                t.start()
            except Exception:
                break
    threading.Thread(target=accept_loop, daemon=True).start()

rec = {
    "pid": os.getpid(),
    "argv": args,
    "tz": os.environ.get("TZ", ""),
    "lang": os.environ.get("LANG", ""),
    "debugPort": debug_port,
    "debugAddress": debug_addr,
    "userDataDir": user_data_dir,
    "userDataDirExistsAtBoot": exists_at_boot,
    "userDataDirModeOctal": mode_octal,
    "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
}

with open(log_path, "a", encoding="utf-8") as lf:
    lf.write(json.dumps(rec, ensure_ascii=False) + "\\n")
    lf.flush()

def _handle_term(signum, frame):
    if srv_sock is not None:
        try:
            srv_sock.close()
        except Exception:
            pass
    sys.exit(0)

signal.signal(signal.SIGTERM, _handle_term)
signal.signal(signal.SIGINT, _handle_term)

while True:
    time.sleep(0.15)
`;
  fs.writeFileSync(stubPath, script, { encoding: 'utf8', mode: 0o755 });
  fs.chmodSync(stubPath, 0o755);

  const readRecords = (): StubLaunchRecord[] => {
    if (!fs.existsSync(logFilePath)) {
      return [];
    }
    return fs
      .readFileSync(logFilePath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as StubLaunchRecord);
  };

  const readCdpStats = (): StubCdpStats => {
    try {
      if (fs.existsSync(cdpStatsPath)) {
        return JSON.parse(fs.readFileSync(cdpStatsPath, 'utf8')) as StubCdpStats;
      }
    } catch {
      // Fall back
    }
    return {
      totalRequests: 0,
      httpVersionHits: 0,
      wsHandshakes: 0,
      storageGetCookiesCalls: 0
    };
  };

  const writeCookiesFixture = (payload: {
    delayMs?: number;
    cookies: Array<Record<string, unknown>>;
  }) => {
    const tmp = `${cookiesFixturePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, cookiesFixturePath);
  };

  return {
    stubPath,
    logFilePath,
    cdpStatsPath,
    cookiesFixturePath,
    readRecords,
    readCdpStats,
    writeCookiesFixture
  };
}

async function setWindowSizeAndTheme(
  win: BrowserWindow,
  manager: CageBrowserManager,
  width: number,
  height: number,
  theme: ThemeMode
): Promise<void> {
  manager.setThemeBackground(theme);
  win.setSize(width, height, false);
  await win.webContents.executeJavaScript(
    `(() => {
      document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)});
      window.dispatchEvent(new Event('resize'));
      return true;
    })()`,
    true
  );
  await settleFrames(win, 220);
}

async function auditAndCapturePasskeyBanner(params: {
  win: BrowserWindow;
  manager: CageBrowserManager;
  id: string;
  theme: ThemeMode;
  width: number;
  height: number;
  expectedMode: 'prompt' | 'running' | 'synced';
  screenshotDir?: string;
  screenshots: string[];
}): Promise<Step632BannerGeometrySample> {
  const { win, manager, id, theme, width, height, expectedMode, screenshotDir, screenshots } =
    params;
  await setWindowSizeAndTheme(win, manager, width, height, theme);

  const domAudit = (await win.webContents.executeJavaScript(
    `(() => {
      const bar = document.querySelector('[data-testid="passkey-assistant-bar"]');
      const vp = document.querySelector('[data-testid="browser-viewport"]');
      if (!(bar instanceof HTMLElement) || !(vp instanceof HTMLElement)) {
        return {
          found: false,
          barHeight: 0,
          barBottom: 0,
          vpTop: 0,
          labelNotTruncated: false,
          allButtonsOk: false,
          noWindowOverflow: false
        };
      }
      const barRect = bar.getBoundingClientRect();
      const vpRect = vp.getBoundingClientRect();
      const label = bar.querySelector('.passkey-bar-label');
      const labelNotTruncated =
        label instanceof HTMLElement &&
        label.clientWidth > 0 &&
        label.scrollWidth <= label.clientWidth + 1;
      const btns = Array.from(bar.querySelectorAll('button'));
      const allButtonsOk =
        btns.length > 0 &&
        btns.every((b) => {
          const r = b.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            r.left >= barRect.left - 1 &&
            r.right <= barRect.right + 1 &&
            b.scrollWidth <= b.clientWidth + 1
          );
        });
      const noWindowOverflow =
        document.documentElement.scrollWidth <= window.innerWidth + 1;
      return {
        found: bar.getAttribute('data-passkey-mode') === ${JSON.stringify(expectedMode)},
        barHeight: Math.round(barRect.height),
        barBottom: Math.round(barRect.bottom),
        vpTop: Math.round(vpRect.top),
        labelNotTruncated,
        allButtonsOk,
        noWindowOverflow
      };
    })()`,
    true
  )) as {
    found: boolean;
    barHeight: number;
    barBottom: number;
    vpTop: number;
    labelNotTruncated: boolean;
    allButtonsOk: boolean;
    noWindowOverflow: boolean;
  };

  const mountedView = manager.getMountedView();
  const viewBounds = mountedView ? mountedView.getBounds() : manager.getViewportBounds();

  if (screenshotDir) {
    let img = await win.capturePage();
    if (img.isEmpty()) {
      img = await win.webContents.capturePage();
    }
    const filePath = path.join(screenshotDir, `${id}.png`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, img.toPNG());
    screenshots.push(filePath);
  }

  const singleRowHeightOk = domAudit.barHeight >= 28 && domAudit.barHeight <= 40;
  const zeroWebViewOcclusion =
    domAudit.found &&
    viewBounds.y >= domAudit.barBottom - 1 &&
    Math.abs(viewBounds.y - domAudit.vpTop) <= 2;

  return {
    id,
    theme,
    windowWidth: width,
    windowHeight: height,
    mode: expectedMode,
    bannerFound: domAudit.found,
    bannerHeightPx: domAudit.barHeight,
    singleRowHeightOk,
    labelNotTruncated: domAudit.labelNotTruncated,
    allButtonsVisibleAndUnclipped: domAudit.allButtonsOk,
    noWindowHorizontalOverflow: domAudit.noWindowOverflow,
    webViewTopY: viewBounds.y,
    bannerBottomY: domAudit.barBottom,
    viewportDomTopY: domAudit.vpTop,
    zeroWebViewOcclusion
  };
}

export async function runStep632Verification(params: {
  mainWindow: BrowserWindow;
  manager: CageBrowserManager;
  screenshotDir?: string;
  outputPath?: string;
}): Promise<Step632VerificationReport> {
  const { mainWindow, manager, screenshotDir, outputPath } = params;
  const errors: string[] = [];
  const screenshots: string[] = [];
  const visualGeometrySamples: Step632BannerGeometrySample[] = [];
  const stubWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-632-stub-'));
  const httpsMockServer = new LocalOfflineHttpsGoogleChallengeServer();
  const prevChromeBinEnv = process.env.GULUGULU_PASSKEY_CHROME_BIN;

  // High-entropy sentinel cookie secret tokens (NEVER stored in report; audited across stdout/stderr)
  const sentinelPrefix = 'GULU_COOKIE_SECRET_632_';
  const secretHostGaps = `${sentinelPrefix}HOST_GAPS_${crypto.randomBytes(8).toString('hex')}`;
  const secretSid = `${sentinelPrefix}SID_${crypto.randomBytes(8).toString('hex')}`;
  const secret1Psid = `${sentinelPrefix}1PSID_${crypto.randomBytes(8).toString('hex')}`;
  const secretSession = `${sentinelPrefix}SESS_${crypto.randomBytes(8).toString('hex')}`;
  const allSecretTokens = [secretHostGaps, secretSid, secret1Psid, secretSession];

  let observedPlaintextSecretInProcessOutput = false;
  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  const inspectChunkForSecret = (chunk: unknown) => {
    const str =
      typeof chunk === 'string'
        ? chunk
        : Buffer.isBuffer(chunk)
          ? chunk.toString('utf8')
          : String(chunk ?? '');
    if (
      str.includes(sentinelPrefix) ||
      allSecretTokens.some((tok) => str.includes(tok))
    ) {
      observedPlaintextSecretInProcessOutput = true;
    }
  };
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    inspectChunkForSecret(chunk);
    return (origStdoutWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    inspectChunkForSecret(chunk);
    return (origStderrWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;

  const onRendererConsoleMsg = (details: { message?: string }) => {
    inspectChunkForSecret(details?.message ?? '');
  };
  if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.on('console-message', onRendererConsoleMsg);
  }

  const report: Step632VerificationReport = {
    ok: false,
    timestamp: new Date().toISOString(),
    errors,
    screenshots,
    passkeyDegradationAndStealth: {
      isSecureContext: false,
      uvpaaFalse: false,
      conditionalMediationFalse: false,
      clientCapabilitiesAllFalse: false,
      clientCapabilitiesRaw: {},
      credentialsGetRejectedNotAllowed: false,
      credentialsGetElapsedMs: -1,
      credentialsGetUnder500Ms: false,
      credentialsCreateRejectedNotAllowed: false,
      credentialsCreateElapsedMs: -1,
      credentialsCreateUnder500Ms: false,
      nonPublicKeyPasswordUninterfered: false,
      nativeToStringAllCloaked: false,
      noConstructiblePrototypes: false,
      aboutBlankIframeConsistent: false,
      webdriverFalse: false,
      debuggerAttachedFalse: false,
      leakedWindowGlobals: []
    },
    uiTriggerAndBoundsSync: {
      hiddenInitially: false,
      baselineViewY: 0,
      baselineViewHeight: 0,
      appearedOnJsChallenge: false,
      jsChallengeViewY: 0,
      jsChallengeBannerHeight: 0,
      httpsCurrentBtnHiddenOnHttpUrl: false,
      shiftedDownWithoutOcclusion: false,
      dismissRestoredExactBounds: false,
      restoredViewY: 0,
      appearedOnChallengePkRoute: false,
      httpsCurrentBtnShownOnHttpsUrl: false,
      autoCollapsedOnNonChallengeNavigation: false
    },
    chromeAssistantGatesAndLifecycle: {
      missingChromeGracefulInlineError: false,
      missingChromeForbidsSafariFallback: false,
      rejectedWhenKillSwitchEngaged: false,
      rejectedWhenCageHibernated: false,
      rejectedWhenCageBlocked: false,
      rejectedFileProtocolUrl: false,
      rejectedHttpProtocolUrl: false,
      rejectedJavascriptProtocolUrl: false,
      rejectedChromeProtocolUrl: false,
      zeroSpawnsDuringRejectedGates: false,
      validLaunchSucceeded: false,
      proxyArgExactMatch: false,
      hostResolverRulesExactMatch: false,
      disableQuicArgPresent: false,
      disableAsyncDnsAndDohArgPresent: false,
      remoteDebuggingPortArgPresent: false,
      remoteDebuggingAddressLoopbackExact: false,
      zeroEnableAutomationFlag: false,
      noServiceAutorunArgPresent: false,
      zeroPasswordStoreOverrideFlag: false,
      userDataDirUnderTmpPrefix: false,
      userDataDirModeOctal: '',
      tzEnvExactMatch: false,
      langEnvExactMatch: false,
      cleanEntryRecordedBeforeRedirect: false,
      targetUrlStrippedStaleTlAndPart: false,
      targetUrlExactMatch: false,
      noHistoryFallbackToCleanServiceLogin: false,
      singleInstancePerCageEnforced: false,
      childExitAutoCleanedTempDir: false,
      uiCloseBtnKilledAndCleanedTempDir: false,
      hibernateCageKilledAndCleanedTempDir: false,
      deleteCageKilledAndCleanedTempDir: false
    },
    cdpCookieSyncAndIsolation: {
      zeroCdpRequestsAfter500MsLoginIdle: false,
      cdpRequestsDuringLoginIdle: -1,
      emptyCookieSyncProtectedWithoutClosing: false,
      emptyCookieBannerMessageMatched: false,
      chromeStayedAliveAfterEmptySync: false,
      syncButtonHoldWidthIdlePx: 0,
      syncButtonHoldWidthLoadingPx: 0,
      syncButtonZeroWidthJitter: false,
      validCookieSyncSucceeded: false,
      importedCookieCount: 0,
      googleCookieCount: 0,
      hostPrefixGapsStrictlyHostOnly: false,
      domainWildcardSidAnd1PsidExact: false,
      sessionCookieHostOnlyAndStrictExact: false,
      invalidNonHttpCookiesFilteredOut: false,
      otherCagesZeroCrossTalkCookies: false,
      tempChromeAutoExitedOnSync: false,
      tempDirAutoDeletedOnSync: false,
      postSyncReturnedToCleanEntryUrl: false,
      postSyncOAuthReceivedSyncedCookies: false,
      postSyncNoHistoryEscapedDeadConsentUrl: false,
      syncedSuccessBannerRenderedAndDismissible: false,
      zeroPlaintextCookieValueInLogs: false
    },
    visualGeometrySamples,
    quitCleanupTarget: null
  };

  try {
    if (!mainWindow.isVisible()) {
      mainWindow.showInactive();
    }
    await setWindowSizeAndTheme(mainWindow, manager, 1440, 900, 'dark');

    // Activate default mock cages (`cage-a` IN, `cage-b` US) on `MOCK_INSPECT_URL`,
    // plus `cage-us-pk` backed by our offline SOCKS5+TLS server serving `https://accounts.google.com/*`
    // (`window.isSecureContext === true`) and `http://whoami.cage.test/*` 100% offline.
    await manager.initializeAllCages(MOCK_INSPECT_URL);
    const socksPort = await httpsMockServer.start();
    await manager.createCageProfile({
      id: 'cage-us-pk',
      name: '🇺🇸 US Passkey Test',
      countryCode: 'US',
      countryName: 'United States',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      acceptLanguage: 'en-US,en;q=0.9',
      startUrl: MOCK_INSPECT_URL,
      proxy: {
        mode: 'single',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: socksPort
      }
    });
    await manager.activateCage('cage-us-pk', MOCK_INSPECT_URL);
    const managedHttpsCage = manager.getManagedCage('cage-us-pk');
    if (managedHttpsCage.session) {
      managedHttpsCage.session.setCertificateVerifyProc((req, cb) => {
        const trustedOfflineHost =
          req.hostname === 'accounts.google.com' ||
          req.hostname === 'myaccount.google.com';
        cb(trustedOfflineHost ? 0 : -2);
      });
    }
    manager.switchCage('cage-us-pk');
    await manager.navigateActiveTab('https://accounts.google.com/ServiceLogin', 'cage-us-pk');

    const tabPk = manager.getActiveTab('cage-us-pk');
    if (!tabPk) {
      throw new Error('Missing active tab on cage-us-pk');
    }
    const wcA = tabPk.view.webContents;
    await waitForWebContentsLoaded(wcA);
    await settleFrames(mainWindow, 220);

    // =========================================================================
    // 1. Baseline UI Hidden & Initial WebContentsView Bounds Check
    // =========================================================================
    const initialBannerPresent = (await mainWindow.webContents.executeJavaScript(
      `Boolean(document.querySelector('[data-testid="passkey-assistant-bar"]'))`,
      true
    )) as boolean;
    const baselineBounds = manager.getMountedView()?.getBounds() ?? manager.getViewportBounds();
    report.uiTriggerAndBoundsSync.hiddenInitially = !initialBannerPresent;
    report.uiTriggerAndBoundsSync.baselineViewY = baselineBounds.y;
    report.uiTriggerAndBoundsSync.baselineViewHeight = baselineBounds.height;

    if (initialBannerPresent) {
      errors.push('Passkey banner should be hidden initially on normal non-challenge page');
    }

    // =========================================================================
    // 2. Layer 1: Passkey Graceful Degradation & BotGuard Stealth Audit in Real WebContentsView
    // =========================================================================
    const inPageProbe = (await wcA.executeJavaScript(
      `(async () => {
        const isSecure = Boolean(window.isSecureContext);
        const hasPubKey = typeof window.PublicKeyCredential === 'function';
        const uvpaa = hasPubKey
          ? await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
          : null;
        const condMed =
          hasPubKey && typeof PublicKeyCredential.isConditionalMediationAvailable === 'function'
            ? await PublicKeyCredential.isConditionalMediationAvailable()
            : false;
        const caps =
          hasPubKey && typeof PublicKeyCredential.getClientCapabilities === 'function'
            ? await PublicKeyCredential.getClientCapabilities()
            : {
                userVerifyingPlatformAuthenticator: false,
                conditionalGet: false,
                conditionalCreate: false,
                hybridTransport: false,
                passkeyPlatformAuthenticator: false
              };

        // Non-publicKey credential request must NOT be rejected with our NotAllowedError
        let nonPublicKeyOk = true;
        try {
          const pwRes = await navigator.credentials.get({ password: true });
          nonPublicKeyOk = pwRes === null || typeof pwRes === 'object';
        } catch (err) {
          nonPublicKeyOk = Boolean(err && err.name !== 'NotAllowedError');
        }

        // PublicKey get() fast NotAllowedError rejection (< 500ms, never hangs)
        const tGet0 = performance.now();
        let getErrName = '';
        let getIsDomEx = false;
        try {
          await navigator.credentials.get({
            publicKey: {
              challenge: new Uint8Array(16),
              timeout: 60000
            }
          });
        } catch (err) {
          getErrName = err && err.name ? String(err.name) : '';
          getIsDomEx = err instanceof DOMException;
        }
        const getElapsedMs = Number((performance.now() - tGet0).toFixed(2));

        // PublicKey create() fast NotAllowedError rejection (< 500ms, never hangs)
        const tCreate0 = performance.now();
        let createErrName = '';
        let createIsDomEx = false;
        try {
          await navigator.credentials.create({
            publicKey: {
              challenge: new Uint8Array(16),
              rp: { name: 'Gulugulu Test RP' },
              user: {
                id: new Uint8Array(8),
                name: 'test@example.com',
                displayName: 'Test User'
              },
              pubKeyCredParams: [{ type: 'public-key', alg: -7 }]
            }
          });
        } catch (err) {
          createErrName = err && err.name ? String(err.name) : '';
          createIsDomEx = err instanceof DOMException;
        }
        const createElapsedMs = Number((performance.now() - tCreate0).toFixed(2));

        // Native signature masquerading & non-constructible prototype audit
        const fnsToCheck = [
          Function.prototype.toString,
          PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable,
          navigator.credentials.get,
          navigator.credentials.create
        ];
        if (typeof PublicKeyCredential.isConditionalMediationAvailable === 'function') {
          fnsToCheck.push(PublicKeyCredential.isConditionalMediationAvailable);
        }
        if (typeof PublicKeyCredential.getClientCapabilities === 'function') {
          fnsToCheck.push(PublicKeyCredential.getClientCapabilities);
        }
        const toStringResults = fnsToCheck.map((fn) =>
          Function.prototype.toString.call(fn)
        );
        const nativeToStringAllCloaked = toStringResults.every((s) =>
          s.includes('[native code]')
        );
        const noConstructiblePrototypes = fnsToCheck.every(
          (fn) => !('prototype' in fn)
        );

        // Cross-realm synchronous about:blank iframe consistency check
        let aboutBlankIframeConsistent = false;
        const ifr = document.createElement('iframe');
        ifr.style.display = 'none';
        (document.body || document.documentElement).appendChild(ifr);
        try {
          const subWin = ifr.contentWindow;
          const subUvpaa = await subWin.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
          const crossToString = subWin.Function.prototype.toString.call(
            navigator.credentials.get
          );
          aboutBlankIframeConsistent =
            subUvpaa === false && crossToString.includes('[native code]');
        } finally {
          ifr.remove();
        }

        const suspiciousRe = /^(?:__?gulu|__?cage|__?passkey|PASSKEY_|notifyPasskey|cloakedFn|applyCageWebLock|fingerprintSeed)/i;
        const leakedWindowGlobals = Object.getOwnPropertyNames(window).filter((k) =>
          suspiciousRe.test(k)
        );

        return {
          isSecure,
          uvpaa,
          condMed,
          caps,
          nonPublicKeyOk,
          getErrName,
          getIsDomEx,
          getElapsedMs,
          createErrName,
          createIsDomEx,
          createElapsedMs,
          nativeToStringAllCloaked,
          noConstructiblePrototypes,
          aboutBlankIframeConsistent,
          webdriver: navigator.webdriver,
          leakedWindowGlobals
        };
      })()`,
      true
    )) as {
      isSecure: boolean;
      uvpaa: unknown;
      condMed: unknown;
      caps: Record<string, unknown>;
      nonPublicKeyOk: boolean;
      getErrName: string;
      getIsDomEx: boolean;
      getElapsedMs: number;
      createErrName: string;
      createIsDomEx: boolean;
      createElapsedMs: number;
      nativeToStringAllCloaked: boolean;
      noConstructiblePrototypes: boolean;
      aboutBlankIframeConsistent: boolean;
      webdriver: unknown;
      leakedWindowGlobals: string[];
    };

    const caps = inPageProbe.caps || {};
    const capsAllFalse =
      caps.userVerifyingPlatformAuthenticator === false &&
      caps.conditionalGet === false &&
      caps.conditionalCreate === false &&
      caps.hybridTransport === false &&
      caps.passkeyPlatformAuthenticator === false;

    report.passkeyDegradationAndStealth = {
      isSecureContext: inPageProbe.isSecure,
      uvpaaFalse: inPageProbe.uvpaa === false,
      conditionalMediationFalse: inPageProbe.condMed === false,
      clientCapabilitiesAllFalse: capsAllFalse,
      clientCapabilitiesRaw: caps,
      credentialsGetRejectedNotAllowed:
        inPageProbe.getIsDomEx && inPageProbe.getErrName === 'NotAllowedError',
      credentialsGetElapsedMs: inPageProbe.getElapsedMs,
      credentialsGetUnder500Ms:
        inPageProbe.getElapsedMs >= 0 && inPageProbe.getElapsedMs < 500,
      credentialsCreateRejectedNotAllowed:
        inPageProbe.createIsDomEx && inPageProbe.createErrName === 'NotAllowedError',
      credentialsCreateElapsedMs: inPageProbe.createElapsedMs,
      credentialsCreateUnder500Ms:
        inPageProbe.createElapsedMs >= 0 && inPageProbe.createElapsedMs < 500,
      nonPublicKeyPasswordUninterfered: inPageProbe.nonPublicKeyOk,
      nativeToStringAllCloaked: inPageProbe.nativeToStringAllCloaked,
      noConstructiblePrototypes: inPageProbe.noConstructiblePrototypes,
      aboutBlankIframeConsistent: inPageProbe.aboutBlankIframeConsistent,
      webdriverFalse: inPageProbe.webdriver === false,
      debuggerAttachedFalse: !wcA.debugger.isAttached(),
      leakedWindowGlobals: inPageProbe.leakedWindowGlobals
    };

    const pds = report.passkeyDegradationAndStealth;
    if (
      !pds.isSecureContext ||
      !pds.uvpaaFalse ||
      !pds.conditionalMediationFalse ||
      !pds.clientCapabilitiesAllFalse ||
      !pds.credentialsGetRejectedNotAllowed ||
      !pds.credentialsGetUnder500Ms ||
      !pds.credentialsCreateRejectedNotAllowed ||
      !pds.credentialsCreateUnder500Ms ||
      !pds.nonPublicKeyPasswordUninterfered ||
      !pds.nativeToStringAllCloaked ||
      !pds.noConstructiblePrototypes ||
      !pds.aboutBlankIframeConsistent ||
      !pds.webdriverFalse ||
      !pds.debuggerAttachedFalse ||
      pds.leakedWindowGlobals.length > 0
    ) {
      errors.push(
        `Layer 1 Passkey degradation / stealth check failed: ${JSON.stringify(pds)}`
      );
    }

    // =========================================================================
    // 3. UI Banner Trigger on JS Challenge + Bounds Shift + Dismiss Restore
    // =========================================================================
    const bannerAppearedOnJs = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-assistant-bar"]'))`,
          true
        ),
      4000
    );
    await settleFrames(mainWindow, 160);

    const jsBannerDom = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const bar = document.querySelector('[data-testid="passkey-assistant-bar"]');
        const txt = (document.querySelector('[data-testid="passkey-banner-text"]')?.textContent || '').trim();
        const secBtn = Boolean(document.querySelector('[data-testid="passkey-open-security-btn"]'));
        const curBtn = Boolean(document.querySelector('[data-testid="passkey-open-current-btn"]'));
        const rect = bar ? bar.getBoundingClientRect() : null;
        return {
          text: txt,
          hasSecurityBtn: secBtn,
          hasCurrentBtn: curBtn,
          height: rect ? Math.round(rect.height) : 0,
          bottom: rect ? Math.round(rect.bottom) : 0
        };
      })()`,
      true
    )) as {
      text: string;
      hasSecurityBtn: boolean;
      hasCurrentBtn: boolean;
      height: number;
      bottom: number;
    };

    const shiftedBounds =
      manager.getMountedView()?.getBounds() ?? manager.getViewportBounds();
    report.uiTriggerAndBoundsSync.appearedOnJsChallenge =
      bannerAppearedOnJs &&
      jsBannerDom.text === '内置内核无法直接唤起系统通行密钥' &&
      jsBannerDom.hasSecurityBtn;
    report.uiTriggerAndBoundsSync.jsChallengeViewY = shiftedBounds.y;
    report.uiTriggerAndBoundsSync.jsChallengeBannerHeight = jsBannerDom.height;
    report.uiTriggerAndBoundsSync.shiftedDownWithoutOcclusion =
      jsBannerDom.height >= 28 &&
      Math.abs(shiftedBounds.y - (baselineBounds.y + jsBannerDom.height)) <= 2 &&
      shiftedBounds.y >= jsBannerDom.bottom - 1;

    if (
      !report.uiTriggerAndBoundsSync.appearedOnJsChallenge ||
      !report.uiTriggerAndBoundsSync.shiftedDownWithoutOcclusion
    ) {
      errors.push(
        `UI JS challenge banner or viewport shift assertion failed: ${JSON.stringify(
          report.uiTriggerAndBoundsSync
        )}`
      );
    }

    // Test missing Chrome inline error (0 modal dialog, explicit Safari fallback prohibition)
    process.env.GULUGULU_PASSKEY_CHROME_BIN = '__NONE__';
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="passkey-open-security-btn"]')?.click();
        return true;
      })()`,
      true
    );
    const inlineErrRendered = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-banner-error"]'))`,
          true
        ),
      4000
    );
    const inlineErrText = (await mainWindow.webContents.executeJavaScript(
      `(document.querySelector('[data-testid="passkey-banner-error"]')?.textContent || '').trim()`,
      true
    )) as string;
    report.chromeAssistantGatesAndLifecycle.missingChromeGracefulInlineError =
      inlineErrRendered && inlineErrText.includes('Google Chrome');
    report.chromeAssistantGatesAndLifecycle.missingChromeForbidsSafariFallback =
      inlineErrText.includes('Safari');
    if (
      !report.chromeAssistantGatesAndLifecycle.missingChromeGracefulInlineError ||
      !report.chromeAssistantGatesAndLifecycle.missingChromeForbidsSafariFallback
    ) {
      errors.push(
        `Missing Chrome inline error message check failed: '${inlineErrText}'`
      );
    }

    // Dismiss banner via `×` and verify exact restoration of WebContentsView bounds
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="passkey-dismiss-btn"]')?.click();
        return true;
      })()`,
      true
    );
    const bannerDismissed = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `!document.querySelector('[data-testid="passkey-assistant-bar"]')`,
          true
        ),
      4000
    );
    await settleFrames(mainWindow, 160);
    const restoredBounds =
      manager.getMountedView()?.getBounds() ?? manager.getViewportBounds();
    report.uiTriggerAndBoundsSync.restoredViewY = restoredBounds.y;
    report.uiTriggerAndBoundsSync.dismissRestoredExactBounds =
      bannerDismissed &&
      restoredBounds.y === baselineBounds.y &&
      restoredBounds.height === baselineBounds.height;

    if (!report.uiTriggerAndBoundsSync.dismissRestoredExactBounds) {
      errors.push(
        `Dismissing Passkey banner did not restore exact WebContentsView bounds: baseline=${JSON.stringify(
          baselineBounds
        )}, restored=${JSON.stringify(restoredBounds)}`
      );
    }

    // =========================================================================
    // 4. Layer 2: Fail-Closed Gates (Kill Switch / Hibernated / Circuit-Broken / Illegal URLs)
    // =========================================================================
    const {
      stubPath,
      readRecords,
      readCdpStats,
      writeCookiesFixture
    } = createFakeChromeExecutableStub(stubWorkDir);
    process.env.GULUGULU_PASSKEY_CHROME_BIN = stubPath;

    // 4a. Kill Switch engaged -> REJECT
    await manager.setKillSwitch('cage-a', true);
    const resKillSwitch = await manager.launchPasskeyChrome({
      cageId: 'cage-a',
      targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
    });
    report.chromeAssistantGatesAndLifecycle.rejectedWhenKillSwitchEngaged =
      resKillSwitch.ok === false && resKillSwitch.errorCode === 'KILL_SWITCH_ENGAGED';
    await manager.setKillSwitch('cage-a', false);

    // 4b. Hibernated cage -> REJECT
    await manager.hibernateCage('cage-a');
    const resHibernated = await manager.launchPasskeyChrome({
      cageId: 'cage-a',
      targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
    });
    report.chromeAssistantGatesAndLifecycle.rejectedWhenCageHibernated =
      resHibernated.ok === false && resHibernated.errorCode === 'CAGE_HIBERNATED';
    await manager.wakeCage('cage-a');

    // 4c. Circuit-breaker blocked cage (IN cage with mismatched US mock proxy) -> REJECT
    await manager.createCageProfile({
      id: 'cage-blocked-632',
      name: 'Blocked IN Cage',
      countryCode: 'IN',
      countryName: 'India',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      acceptLanguage: 'en-IN,en;q=0.9',
      proxy: {
        mode: 'single',
        protocol: 'mock',
        host: 'us',
        port: 0
      }
    });
    const blockedPf = await manager.activateCage('cage-blocked-632');
    const resBlocked = await manager.launchPasskeyChrome({
      cageId: 'cage-blocked-632',
      targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
    });
    report.chromeAssistantGatesAndLifecycle.rejectedWhenCageBlocked =
      blockedPf.blocked === true &&
      resBlocked.ok === false &&
      resBlocked.errorCode === 'CAGE_NOT_ACTIVATED';
    await manager.deleteCageProfile('cage-blocked-632', { autoActivateNext: false });

    // 4d. Illegal URL protocols (`file://`, `http://`, `javascript:`, `chrome://`) -> REJECT
    const resFileUrl = await manager.launchPasskeyChrome({
      cageId: 'cage-a',
      targetUrl: 'file:///etc/passwd'
    });
    const resHttpUrl = await manager.launchPasskeyChrome({
      cageId: 'cage-a',
      targetUrl: 'http://example.com/login'
    });
    const resJsUrl = await manager.launchPasskeyChrome({
      cageId: 'cage-a',
      targetUrl: 'javascript:alert(1)'
    });
    const resChromeUrl = await manager.launchPasskeyChrome({
      cageId: 'cage-a',
      targetUrl: 'chrome://settings'
    });

    report.chromeAssistantGatesAndLifecycle.rejectedFileProtocolUrl =
      resFileUrl.ok === false && resFileUrl.errorCode === 'INVALID_TARGET_URL';
    report.chromeAssistantGatesAndLifecycle.rejectedHttpProtocolUrl =
      resHttpUrl.ok === false && resHttpUrl.errorCode === 'INVALID_TARGET_URL';
    report.chromeAssistantGatesAndLifecycle.rejectedJavascriptProtocolUrl =
      resJsUrl.ok === false && resJsUrl.errorCode === 'INVALID_TARGET_URL';
    report.chromeAssistantGatesAndLifecycle.rejectedChromeProtocolUrl =
      resChromeUrl.ok === false && resChromeUrl.errorCode === 'INVALID_TARGET_URL';
    report.chromeAssistantGatesAndLifecycle.zeroSpawnsDuringRejectedGates =
      readRecords().length === 0;

    if (
      !report.chromeAssistantGatesAndLifecycle.rejectedWhenKillSwitchEngaged ||
      !report.chromeAssistantGatesAndLifecycle.rejectedWhenCageHibernated ||
      !report.chromeAssistantGatesAndLifecycle.rejectedWhenCageBlocked ||
      !report.chromeAssistantGatesAndLifecycle.rejectedFileProtocolUrl ||
      !report.chromeAssistantGatesAndLifecycle.rejectedHttpProtocolUrl ||
      !report.chromeAssistantGatesAndLifecycle.rejectedJavascriptProtocolUrl ||
      !report.chromeAssistantGatesAndLifecycle.rejectedChromeProtocolUrl ||
      !report.chromeAssistantGatesAndLifecycle.zeroSpawnsDuringRejectedGates
    ) {
      errors.push(
        `Fail-closed gate checks failed: ${JSON.stringify(
          report.chromeAssistantGatesAndLifecycle
        )}`
      );
    }

    // =========================================================================
    // 5. Offline HTTP vs HTTPS Challenge Route + Dual-Theme (Light/Dark) x (1440x900 & 1080x680) Visual QA
    // =========================================================================
    manager.switchCage('cage-us-pk');
    await settleFrames(mainWindow, 150);

    // 5a. On non-HTTPS `http://whoami.cage.test/challenge/pk`, banner shows WITHOUT `在锁区 Chrome 打开当前页`
    await manager.navigateActiveTab('http://whoami.cage.test/challenge/pk', 'cage-us-pk');
    await waitForWebContentsLoaded(tabPk.view.webContents);
    const httpChallengeAppeared = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-assistant-bar"]') && !document.querySelector('[data-testid="passkey-open-current-btn"]'))`,
          true
        ),
      4000
    );
    report.uiTriggerAndBoundsSync.httpsCurrentBtnHiddenOnHttpUrl = httpChallengeAppeared;
    if (!httpChallengeAppeared) {
      errors.push(
        'Expected [data-testid="passkey-open-current-btn"] to be hidden on non-https:// URL'
      );
    }

    // 5b. On HTTPS `https://accounts.google.com/v3/signin/challenge/pk?continue=...`, banner shows WITH `在锁区 Chrome 打开当前页`
    const challengeContinueTarget = 'https://accounts.google.com/AccountHome';
    const challengeHttpsUrl = `https://accounts.google.com/v3/signin/challenge/pk?continue=${encodeURIComponent(
      challengeContinueTarget
    )}`;
    await manager.navigateActiveTab(challengeHttpsUrl, 'cage-us-pk');
    await waitForWebContentsLoaded(tabPk.view.webContents);

    const routeBannerAppeared = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-assistant-bar"]') && document.querySelector('[data-testid="passkey-open-current-btn"]'))`,
          true
        ),
      5000
    );
    report.uiTriggerAndBoundsSync.appearedOnChallengePkRoute = routeBannerAppeared;
    report.uiTriggerAndBoundsSync.httpsCurrentBtnShownOnHttpsUrl = routeBannerAppeared;

    // Verify auto-collapse when navigating away to non-challenge URL, then return to `/v3/signin/challenge/pk`
    await manager.navigateActiveTab(challengeContinueTarget, 'cage-us-pk');
    await waitForWebContentsLoaded(tabPk.view.webContents);
    const autoCollapsed = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `!document.querySelector('[data-testid="passkey-assistant-bar"]')`,
          true
        ),
      4000
    );
    report.uiTriggerAndBoundsSync.autoCollapsedOnNonChallengeNavigation = autoCollapsed;
    if (!routeBannerAppeared || !autoCollapsed) {
      errors.push(
        `Challenge route trigger (${routeBannerAppeared}) or non-challenge auto-collapse (${autoCollapsed}) failed`
      );
    }

    // 5c. Simulate real OAuth entry `https://accounts.google.com/o/oauth2/auth?...` -> HTTP 302 redirect
    //     into dirty session-bound `https://accounts.google.com/v3/signin/challenge/pk?TL=stale-token&part=stale-part`
    const cleanOAuthEntryUrl =
      'https://accounts.google.com/o/oauth2/auth?client_id=demo&redirect_uri=https://antigravity.google/cb';
    const expectedDirtyChallengeUrl =
      'https://accounts.google.com/v3/signin/challenge/pk?TL=stale-token&part=stale-part';
    await manager.navigateActiveTab(cleanOAuthEntryUrl, 'cage-us-pk');
    await waitForWebContentsLoaded(tabPk.view.webContents);
    const landedOnDirtyChallenge = await waitForCondition(
      () => tabPk.view.webContents.getURL() === expectedDirtyChallengeUrl,
      5000
    );
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-open-current-btn"]'))`,
          true
        ),
      5000
    );
    const recordedCleanEntry =
      manager
        .getSnapshot()
        .cages['cage-us-pk']?.tabs.find((t) => t.id === tabPk.id)
        ?.lastCleanEntryUrl ?? null;
    report.chromeAssistantGatesAndLifecycle.cleanEntryRecordedBeforeRedirect =
      landedOnDirtyChallenge && recordedCleanEntry === cleanOAuthEntryUrl;
    if (!report.chromeAssistantGatesAndLifecycle.cleanEntryRecordedBeforeRedirect) {
      errors.push(
        `Expected lastCleanEntryUrl='${cleanOAuthEntryUrl}' after 302 redirect to '${tabPk.view.webContents.getURL()}', got '${String(
          recordedCleanEntry
        )}'`
      );
    }

    // Capture 4 Prompt-State visual QA samples (Dark/Light x 1440x900 / 1080x680)
    const promptMatrix: Array<{ id: string; theme: ThemeMode; w: number; h: number }> = [
      { id: '01-dark-1440x900-passkey-prompt', theme: 'dark', w: 1440, h: 900 },
      { id: '02-light-1440x900-passkey-prompt', theme: 'light', w: 1440, h: 900 },
      { id: '03-dark-1080x680-passkey-prompt', theme: 'dark', w: 1080, h: 680 },
      { id: '04-light-1080x680-passkey-prompt', theme: 'light', w: 1080, h: 680 }
    ];
    for (const item of promptMatrix) {
      const sample = await auditAndCapturePasskeyBanner({
        win: mainWindow,
        manager,
        id: item.id,
        theme: item.theme,
        width: item.w,
        height: item.h,
        expectedMode: 'prompt',
        screenshotDir,
        screenshots
      });
      visualGeometrySamples.push(sample);
      if (
        !sample.bannerFound ||
        !sample.singleRowHeightOk ||
        !sample.labelNotTruncated ||
        !sample.allButtonsVisibleAndUnclipped ||
        !sample.noWindowHorizontalOverflow ||
        !sample.zeroWebViewOcclusion
      ) {
        errors.push(`Visual geometry audit failed for ${item.id}: ${JSON.stringify(sample)}`);
      }
    }

    // =========================================================================
    // 6. Online Launch, Zero-BotGuard Idle CDP Audit, 0-Cookie Guard & Multi-Type Cookie Sync
    // =========================================================================
    writeCookiesFixture({ delayMs: 0, cookies: [] });

    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="passkey-open-current-btn"]')?.click();
        return true;
      })()`,
      true
    );

    const runningBannerReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="passkey-assistant-bar"]')?.getAttribute('data-passkey-mode') === 'running' && Boolean(document.querySelector('[data-testid="passkey-sync-cookies-btn"]'))`,
          true
        ),
      5000
    );
    await waitForCondition(() => readRecords().length >= 1, 4000);

    // Assertion 1: Wait >= 500ms while temporary Chrome is running and assert ZERO CDP requests were made!
    await sleep(550);
    const idleCdpStats = readCdpStats();
    report.cdpCookieSyncAndIsolation.cdpRequestsDuringLoginIdle =
      idleCdpStats.totalRequests;
    report.cdpCookieSyncAndIsolation.zeroCdpRequestsAfter500MsLoginIdle =
      idleCdpStats.totalRequests === 0 &&
      idleCdpStats.httpVersionHits === 0 &&
      idleCdpStats.wsHandshakes === 0 &&
      idleCdpStats.storageGetCookiesCalls === 0;

    const debugInfo1 = manager.getPasskeyDebugSessionInfo('cage-us-pk');
    const records1 = readRecords();
    const rec1 = records1[0];
    const expectedPort = managedHttpsCage.gateway?.local_proxy_port ?? 0;

    if (rec1 && debugInfo1) {
      const liveStatMode = fs.existsSync(debugInfo1.tempDir)
        ? `0${(fs.statSync(debugInfo1.tempDir).mode & 0o777).toString(8)}`
        : rec1.userDataDirModeOctal;
      report.chromeAssistantGatesAndLifecycle.validLaunchSucceeded = runningBannerReady;
      report.chromeAssistantGatesAndLifecycle.proxyArgExactMatch = rec1.argv.includes(
        `--proxy-server=socks5://127.0.0.1:${expectedPort}`
      );
      report.chromeAssistantGatesAndLifecycle.hostResolverRulesExactMatch =
        rec1.argv.includes('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1');
      report.chromeAssistantGatesAndLifecycle.disableQuicArgPresent =
        rec1.argv.includes('--disable-quic');
      report.chromeAssistantGatesAndLifecycle.disableAsyncDnsAndDohArgPresent =
        rec1.argv.includes('--disable-features=AsyncDns,DnsOverHttps');
      report.chromeAssistantGatesAndLifecycle.remoteDebuggingPortArgPresent =
        rec1.debugPort > 0 &&
        rec1.debugPort === debugInfo1.debugPort &&
        rec1.argv.includes(`--remote-debugging-port=${debugInfo1.debugPort}`);
      report.chromeAssistantGatesAndLifecycle.remoteDebuggingAddressLoopbackExact =
        rec1.debugAddress === '127.0.0.1' &&
        rec1.argv.includes('--remote-debugging-address=127.0.0.1');
      report.chromeAssistantGatesAndLifecycle.zeroEnableAutomationFlag = !rec1.argv.some(
        (arg) => arg.toLowerCase().includes('enable-automation')
      );
      report.chromeAssistantGatesAndLifecycle.noServiceAutorunArgPresent =
        rec1.argv.includes('--no-service-autorun');
      report.chromeAssistantGatesAndLifecycle.zeroPasswordStoreOverrideFlag =
        !rec1.argv.some((arg) => arg.toLowerCase().includes('password-store'));
      report.chromeAssistantGatesAndLifecycle.userDataDirUnderTmpPrefix =
        rec1.userDataDir.startsWith('/tmp/gulu-passkey-') &&
        rec1.argv.includes(`--user-data-dir=${rec1.userDataDir}`);
      report.chromeAssistantGatesAndLifecycle.userDataDirModeOctal = liveStatMode;
      report.chromeAssistantGatesAndLifecycle.tzEnvExactMatch =
        rec1.tz === 'America/Los_Angeles';
      report.chromeAssistantGatesAndLifecycle.langEnvExactMatch =
        rec1.lang === 'en_US.UTF-8' && rec1.argv.includes('--lang=en-US');
      const launchedTargetArg = rec1.argv[rec1.argv.length - 1] ?? '';
      report.chromeAssistantGatesAndLifecycle.targetUrlStrippedStaleTlAndPart =
        !launchedTargetArg.includes('TL=') &&
        !launchedTargetArg.includes('part=') &&
        !launchedTargetArg.includes('/challenge/pk');
      report.chromeAssistantGatesAndLifecycle.targetUrlExactMatch =
        launchedTargetArg === cleanOAuthEntryUrl;

      // Single-instance check: calling launch again on same cage must NOT spawn a 2nd child
      const secondCall = await manager.launchPasskeyChrome({
        cageId: 'cage-us-pk',
        targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
      });
      await sleep(100);
      report.chromeAssistantGatesAndLifecycle.singleInstancePerCageEnforced =
        secondCall.ok === true &&
        secondCall.alreadyRunning === true &&
        secondCall.session?.pid === rec1.pid &&
        readRecords().length === 1;
    }

    // Capture 4 Running-State visual QA samples (`同步登录态回笼子并关闭` + `仅关闭并清理`, Dark/Light x 1440x900 / 1080x680)
    const runningMatrix: Array<{ id: string; theme: ThemeMode; w: number; h: number }> = [
      { id: '05-dark-1440x900-passkey-running', theme: 'dark', w: 1440, h: 900 },
      { id: '06-light-1440x900-passkey-running', theme: 'light', w: 1440, h: 900 },
      { id: '07-dark-1080x680-passkey-running', theme: 'dark', w: 1080, h: 680 },
      { id: '08-light-1080x680-passkey-running', theme: 'light', w: 1080, h: 680 }
    ];
    for (const item of runningMatrix) {
      const sample = await auditAndCapturePasskeyBanner({
        win: mainWindow,
        manager,
        id: item.id,
        theme: item.theme,
        width: item.w,
        height: item.h,
        expectedMode: 'running',
        screenshotDir,
        screenshots
      });
      visualGeometrySamples.push(sample);
      if (
        !sample.bannerFound ||
        !sample.singleRowHeightOk ||
        !sample.labelNotTruncated ||
        !sample.allButtonsVisibleAndUnclipped ||
        !sample.noWindowHorizontalOverflow ||
        !sample.zeroWebViewOcclusion
      ) {
        errors.push(`Visual geometry audit failed for ${item.id}: ${JSON.stringify(sample)}`);
      }
    }

    await setWindowSizeAndTheme(mainWindow, manager, 1440, 900, 'dark');

    // Assertion 2: 0-Cookie Protection (empty Cookie list -> prompt shown, temporary Chrome STAYS RUNNING!)
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="passkey-sync-cookies-btn"]')?.click();
        return true;
      })()`,
      true
    );
    const emptySyncErrShown = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-banner-error"]'))`,
          true
        ),
      4000
    );
    const emptySyncErrText = (await mainWindow.webContents.executeJavaScript(
      `(document.querySelector('[data-testid="passkey-banner-error"]')?.textContent || '').trim()`,
      true
    )) as string;
    const chromeStillAliveAfterEmpty = Boolean(
      rec1 &&
        isProcessAlive(rec1.pid) &&
        fs.existsSync(rec1.userDataDir) &&
        manager.getPasskeyDebugSessionInfo('cage-us-pk')?.pid === rec1.pid
    );
    report.cdpCookieSyncAndIsolation.emptyCookieBannerMessageMatched =
      emptySyncErrShown && emptySyncErrText.includes('暂未检测到已登录的会话 Cookie');
    report.cdpCookieSyncAndIsolation.chromeStayedAliveAfterEmptySync =
      chromeStillAliveAfterEmpty;
    report.cdpCookieSyncAndIsolation.emptyCookieSyncProtectedWithoutClosing =
      report.cdpCookieSyncAndIsolation.emptyCookieBannerMessageMatched &&
      chromeStillAliveAfterEmpty;

    // Assertion 3: Multi-Type Cookie Sync + Zero Width Jitter + Zero Cross-Cage Talk + Auto-Incinerate
    const futureExpSec = Math.floor(Date.now() / 1000) + 86400 * 30;
    writeCookiesFixture({
      delayMs: 240,
      cookies: [
        {
          name: '__Host-GAPS',
          value: secretHostGaps,
          domain: 'accounts.google.com',
          path: '/',
          expires: futureExpSec,
          httpOnly: true,
          secure: true,
          session: false,
          sameSite: 'Lax',
          sourceScheme: 'Secure'
        },
        {
          name: 'SID',
          value: secretSid,
          domain: '.google.com',
          path: '/',
          expires: futureExpSec,
          httpOnly: false,
          secure: false,
          session: false,
          sameSite: 'Lax',
          sourceScheme: 'NonSecure'
        },
        {
          name: '__Secure-1PSID',
          value: secret1Psid,
          domain: '.google.com',
          path: '/',
          expires: futureExpSec,
          httpOnly: true,
          secure: true,
          session: false,
          sameSite: 'None',
          sourceScheme: 'Secure'
        },
        {
          name: 'GULU_PASSKEY_SESS',
          value: secretSession,
          domain: 'myaccount.google.com',
          path: '/security',
          expires: -1,
          httpOnly: true,
          secure: true,
          session: true,
          sameSite: 'Strict',
          sourceScheme: 'Secure'
        },
        // Non-HTTP / malformed entries that MUST be filtered out
        {
          name: 'EXT_PREF',
          value: 'non-http-ext',
          domain: 'abcdefghijklmnop',
          path: '/',
          expires: futureExpSec,
          httpOnly: false,
          secure: false,
          session: false,
          sourceScheme: 'ChromeExtension'
        },
        {
          name: 'EMPTY_DOMAIN_COOKIE',
          value: 'bad-empty-domain',
          domain: '',
          path: '/'
        },
        {
          name: 'FILE_PROTOCOL_COOKIE',
          value: 'bad-file-domain',
          domain: 'file:///etc/passwd',
          path: '/'
        }
      ]
    });

    // Measure `.hold-width-btn` idle width BEFORE clicking, then loading width DURING `同步中…`
    const idleBtnWidth = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="passkey-sync-cookies-btn"]');
        return btn ? Number(btn.getBoundingClientRect().width.toFixed(2)) : 0;
      })()`,
      true
    )) as number;

    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="passkey-sync-cookies-btn"]')?.click();
        return true;
      })()`,
      true
    );

    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-sync-cookies-btn"]')?.textContent?.includes('同步中…'))`,
          true
        ),
      1500,
      20
    );
    const loadingBtnWidth = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="passkey-sync-cookies-btn"]');
        return btn ? Number(btn.getBoundingClientRect().width.toFixed(2)) : 0;
      })()`,
      true
    )) as number;

    report.cdpCookieSyncAndIsolation.syncButtonHoldWidthIdlePx = idleBtnWidth;
    report.cdpCookieSyncAndIsolation.syncButtonHoldWidthLoadingPx = loadingBtnWidth;
    report.cdpCookieSyncAndIsolation.syncButtonZeroWidthJitter =
      idleBtnWidth > 0 &&
      loadingBtnWidth > 0 &&
      Math.abs(loadingBtnWidth - idleBtnWidth) <= 0.5;

    // Wait for synced success banner + temporary Chrome incineration
    const syncedBannerReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="passkey-assistant-bar"]')?.getAttribute('data-passkey-mode') === 'synced'`,
          true
        ),
      5000
    );
    const syncedText = (await mainWindow.webContents.executeJavaScript(
      `(document.querySelector('[data-testid="passkey-sync-success-text"]')?.textContent || '').trim()`,
      true
    )) as string;

    const autoExited = rec1
      ? await waitForCondition(
          () => !isProcessAlive(rec1.pid) && !fs.existsSync(rec1.userDataDir),
          4000
        )
      : false;
    report.cdpCookieSyncAndIsolation.tempChromeAutoExitedOnSync = Boolean(
      rec1 && !isProcessAlive(rec1.pid)
    );
    report.cdpCookieSyncAndIsolation.tempDirAutoDeletedOnSync = Boolean(
      rec1 && !fs.existsSync(rec1.userDataDir)
    );
    report.cdpCookieSyncAndIsolation.validCookieSyncSucceeded =
      syncedBannerReady && autoExited && syncedText.includes('已同步 4 条登录态');

    // Verify active tab automatically returned to `lastCleanEntryUrl` (`cleanOAuthEntryUrl`)
    // instead of reloading dead `/v3/signin/challenge/pk?TL=...&part=...`, and sent the synced `__Host-GAPS` cookie!
    await waitForWebContentsLoaded(tabPk.view.webContents);
    const postSyncRedirectOk = await waitForCondition(
      () =>
        tabPk.view.webContents.getURL() === cleanOAuthEntryUrl &&
        httpsMockServer.oauthAuthorizedWithSyncedCookie,
      4000
    );
    report.cdpCookieSyncAndIsolation.postSyncReturnedToCleanEntryUrl =
      tabPk.view.webContents.getURL() === cleanOAuthEntryUrl;
    report.cdpCookieSyncAndIsolation.postSyncOAuthReceivedSyncedCookies =
      postSyncRedirectOk && httpsMockServer.oauthAuthorizedWithSyncedCookie;

    // Capture 4 Synced-Success-State visual QA samples (Dark/Light x 1440x900 / 1080x680)
    const syncedMatrix: Array<{ id: string; theme: ThemeMode; w: number; h: number }> = [
      { id: '09-dark-1440x900-passkey-synced', theme: 'dark', w: 1440, h: 900 },
      { id: '10-light-1440x900-passkey-synced', theme: 'light', w: 1440, h: 900 },
      { id: '11-dark-1080x680-passkey-synced', theme: 'dark', w: 1080, h: 680 },
      { id: '12-light-1080x680-passkey-synced', theme: 'light', w: 1080, h: 680 }
    ];
    for (const item of syncedMatrix) {
      const sample = await auditAndCapturePasskeyBanner({
        win: mainWindow,
        manager,
        id: item.id,
        theme: item.theme,
        width: item.w,
        height: item.h,
        expectedMode: 'synced',
        screenshotDir,
        screenshots
      });
      visualGeometrySamples.push(sample);
      if (
        !sample.bannerFound ||
        !sample.singleRowHeightOk ||
        !sample.labelNotTruncated ||
        !sample.allButtonsVisibleAndUnclipped ||
        !sample.noWindowHorizontalOverflow ||
        !sample.zeroWebViewOcclusion
      ) {
        errors.push(`Visual geometry audit failed for ${item.id}: ${JSON.stringify(sample)}`);
      }
    }

    // Dismiss synced success banner via `×`
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="passkey-dismiss-btn"]')?.click();
        return true;
      })()`,
      true
    );
    const syncedBannerDismissed = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `!document.querySelector('[data-testid="passkey-assistant-bar"]')`,
          true
        ),
      3000
    );
    report.cdpCookieSyncAndIsolation.syncedSuccessBannerRenderedAndDismissible =
      syncedBannerReady && syncedBannerDismissed;

    // 6b. No-History Dirty Intermediate URL Fallback Audit:
    //     Open a brand-new tab directly on `https://accounts.google.com/signin/oauth/v3/consent?part=stale-part&TL=stale-tl`
    //     (zero prior `lastCleanEntryUrl`), verify launching Passkey Chrome degrades cleanly to
    //     `DEFAULT_CLEAN_GOOGLE_SIGNIN_FALLBACK_URL` (zero `TL=`/`part=`), and syncing escapes the dead consent URL
    //     to `DEFAULT_POST_PASSKEY_SYNC_FALLBACK_URL` (`https://myaccount.google.com/`).
    const dirtyConsentNoHistoryUrl =
      'https://accounts.google.com/signin/oauth/v3/consent?part=stale-consent-part&TL=stale-tl';
    const tabNoHistory = await manager.createTab(
      'cage-us-pk',
      dirtyConsentNoHistoryUrl,
      true
    );
    await waitForWebContentsLoaded(tabNoHistory.view.webContents);
    const noHistoryRecordedClean =
      manager
        .getSnapshot()
        .cages['cage-us-pk']?.tabs.find((t) => t.id === tabNoHistory.id)
        ?.lastCleanEntryUrl ?? null;
    const prevLaunchCount = readRecords().length;
    const noHistoryLaunch = await manager.launchPasskeyChrome({
      cageId: 'cage-us-pk',
      targetUrl: dirtyConsentNoHistoryUrl,
      tabId: tabNoHistory.id
    });
    await waitForCondition(() => readRecords().length > prevLaunchCount, 4000);
    const noHistoryRec = readRecords()[readRecords().length - 1];
    const noHistoryCliUrl = noHistoryRec?.argv[noHistoryRec.argv.length - 1] ?? '';
    report.chromeAssistantGatesAndLifecycle.noHistoryFallbackToCleanServiceLogin =
      noHistoryRecordedClean === null &&
      noHistoryLaunch.ok === true &&
      noHistoryLaunch.session?.targetUrl ===
        DEFAULT_CLEAN_GOOGLE_SIGNIN_FALLBACK_URL &&
      noHistoryCliUrl === DEFAULT_CLEAN_GOOGLE_SIGNIN_FALLBACK_URL &&
      !noHistoryCliUrl.includes('TL=') &&
      !noHistoryCliUrl.includes('part=');

    writeCookiesFixture({
      delayMs: 0,
      cookies: [
        {
          name: '__Host-GAPS',
          value: secretHostGaps,
          domain: 'accounts.google.com',
          path: '/',
          expires: futureExpSec,
          httpOnly: true,
          secure: true,
          session: false,
          sameSite: 'Lax',
          sourceScheme: 'Secure'
        },
        {
          name: 'SID',
          value: secretSid,
          domain: '.google.com',
          path: '/',
          expires: futureExpSec,
          httpOnly: false,
          secure: false,
          session: false,
          sameSite: 'Lax',
          sourceScheme: 'NonSecure'
        },
        {
          name: '__Secure-1PSID',
          value: secret1Psid,
          domain: '.google.com',
          path: '/',
          expires: futureExpSec,
          httpOnly: true,
          secure: true,
          session: false,
          sameSite: 'None',
          sourceScheme: 'Secure'
        },
        {
          name: 'GULU_PASSKEY_SESS',
          value: secretSession,
          domain: 'myaccount.google.com',
          path: '/security',
          expires: -1,
          httpOnly: true,
          secure: true,
          session: true,
          sameSite: 'Strict',
          sourceScheme: 'Secure'
        }
      ]
    });
    const noHistorySync = await manager.syncPasskeyChromeToCage('cage-us-pk');
    await waitForWebContentsLoaded(tabNoHistory.view.webContents);
    const escapedDeadConsent = await waitForCondition(
      () =>
        tabNoHistory.view.webContents.getURL() ===
        DEFAULT_POST_PASSKEY_SYNC_FALLBACK_URL,
      4000
    );
    report.cdpCookieSyncAndIsolation.postSyncNoHistoryEscapedDeadConsentUrl =
      noHistorySync.ok === true && escapedDeadConsent;

    // Audit imported cookies inside target cage `persist:cage-cage-us-pk` vs other cages `cage-a` & `cage-b`
    const targetCookies = await managedHttpsCage.session!.cookies.get({});
    const cHostGaps = targetCookies.find((c) => c.name === '__Host-GAPS');
    const cSid = targetCookies.find((c) => c.name === 'SID');
    const c1Psid = targetCookies.find((c) => c.name === '__Secure-1PSID');
    const cSess = targetCookies.find((c) => c.name === 'GULU_PASSKEY_SESS');
    const cIllegal = targetCookies.filter((c) =>
      ['EXT_PREF', 'EMPTY_DOMAIN_COOKIE', 'FILE_PROTOCOL_COOKIE'].includes(c.name)
    );

    report.cdpCookieSyncAndIsolation.importedCookieCount = [
      cHostGaps,
      cSid,
      c1Psid,
      cSess
    ].filter(Boolean).length;
    report.cdpCookieSyncAndIsolation.googleCookieCount =
      report.cdpCookieSyncAndIsolation.importedCookieCount;

    report.cdpCookieSyncAndIsolation.hostPrefixGapsStrictlyHostOnly = Boolean(
      cHostGaps &&
        cHostGaps.value === secretHostGaps &&
        cHostGaps.hostOnly === true &&
        cHostGaps.domain === 'accounts.google.com' &&
        cHostGaps.secure === true &&
        cHostGaps.httpOnly === true &&
        cHostGaps.path === '/'
    );
    report.cdpCookieSyncAndIsolation.domainWildcardSidAnd1PsidExact = Boolean(
      cSid &&
        cSid.value === secretSid &&
        cSid.hostOnly === false &&
        cSid.domain === '.google.com' &&
        c1Psid &&
        c1Psid.value === secret1Psid &&
        c1Psid.hostOnly === false &&
        c1Psid.domain === '.google.com' &&
        c1Psid.secure === true &&
        c1Psid.httpOnly === true &&
        c1Psid.sameSite === 'no_restriction'
    );
    report.cdpCookieSyncAndIsolation.sessionCookieHostOnlyAndStrictExact = Boolean(
      cSess &&
        cSess.value === secretSession &&
        cSess.hostOnly === true &&
        cSess.domain === 'myaccount.google.com' &&
        cSess.session === true &&
        cSess.secure === true &&
        cSess.httpOnly === true &&
        cSess.sameSite === 'strict'
    );
    report.cdpCookieSyncAndIsolation.invalidNonHttpCookiesFilteredOut =
      cIllegal.length === 0;

    // Cross-cage isolation redline: `persist:cage-cage-a` and `persist:cage-cage-b` MUST have 0 synced cookies
    const cageACookies = await session
      .fromPartition('persist:cage-cage-a')
      .cookies.get({});
    const cageBCookies = await session
      .fromPartition('persist:cage-cage-b')
      .cookies.get({});
    const syncedNames = new Set([
      '__Host-GAPS',
      'SID',
      '__Secure-1PSID',
      'GULU_PASSKEY_SESS'
    ]);
    report.cdpCookieSyncAndIsolation.otherCagesZeroCrossTalkCookies =
      !cageACookies.some((c) => syncedNames.has(c.name)) &&
      !cageBCookies.some((c) => syncedNames.has(c.name));

    // =========================================================================
    // 7. Remaining Lifecycle Auto-Incineration Audits (Self-Exit, UI Close-Only, Hibernate, Delete, App Quit)
    // =========================================================================
    // 7a. Simulate user closing the Chrome window directly (child process exits on its own)
    const launchForSelfExit = await manager.launchPasskeyChrome({
      cageId: 'cage-us-pk',
      targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
    });
    const debugSelfExit = manager.getPasskeyDebugSessionInfo('cage-us-pk');
    if (launchForSelfExit.ok && debugSelfExit) {
      process.kill(debugSelfExit.pid, 'SIGTERM');
      const exitedAndCleaned = await waitForCondition(
        () =>
          !isProcessAlive(debugSelfExit.pid) &&
          !fs.existsSync(debugSelfExit.tempDir) &&
          manager.getPasskeyDebugSessionInfo('cage-us-pk') === null,
        4000
      );
      report.chromeAssistantGatesAndLifecycle.childExitAutoCleanedTempDir =
        exitedAndCleaned;
    }

    // 7b. Active UI click on "仅关闭并清理" (`[data-testid="passkey-close-chrome-btn"]`)
    await manager.launchPasskeyChrome({
      cageId: 'cage-us-pk',
      targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
    });
    await waitForCondition(
      () => manager.getPasskeyDebugSessionInfo('cage-us-pk') !== null,
      4000
    );
    const debugInfo2 = manager.getPasskeyDebugSessionInfo('cage-us-pk')!;
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-close-chrome-btn"]'))`,
          true
        ),
      4000
    );
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="passkey-close-chrome-btn"]')?.click();
        return true;
      })()`,
      true
    );
    const uiClosedOk = await waitForCondition(
      () =>
        !isProcessAlive(debugInfo2.pid) &&
        !fs.existsSync(debugInfo2.tempDir) &&
        manager.getPasskeyDebugSessionInfo('cage-us-pk') === null,
      4000
    );
    report.chromeAssistantGatesAndLifecycle.uiCloseBtnKilledAndCleanedTempDir = uiClosedOk;

    // 7c. Deleting a cage while temporary Chrome is running -> auto-kills & cleans tempDir
    const launchBeforeDelete = await manager.launchPasskeyChrome({
      cageId: 'cage-us-pk',
      targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
    });
    const debugBeforeDelete = manager.getPasskeyDebugSessionInfo('cage-us-pk');
    if (!launchBeforeDelete.ok || !debugBeforeDelete) {
      throw new Error('Failed launching passkey chrome before deleteCageProfile test');
    }
    await manager.deleteCageProfile('cage-us-pk');
    report.chromeAssistantGatesAndLifecycle.deleteCageKilledAndCleanedTempDir =
      !isProcessAlive(debugBeforeDelete.pid) && !fs.existsSync(debugBeforeDelete.tempDir);

    // 7d. Hibernating an active cage (`cage-a`, IN `Asia/Kolkata`) while temporary Chrome is running -> auto-kills & cleans tempDir
    manager.switchCage('cage-a');
    const launchBeforeHibernate = await manager.launchPasskeyChrome({
      cageId: 'cage-a',
      targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
    });
    const debugBeforeHibernate = manager.getPasskeyDebugSessionInfo('cage-a');
    if (
      !launchBeforeHibernate.ok ||
      !debugBeforeHibernate ||
      debugBeforeHibernate.timezone !== 'Asia/Kolkata'
    ) {
      throw new Error('Failed launching passkey chrome on cage-a before hibernate test');
    }
    await manager.hibernateCage('cage-a');
    report.chromeAssistantGatesAndLifecycle.hibernateCageKilledAndCleanedTempDir =
      !isProcessAlive(debugBeforeHibernate.pid) &&
      !fs.existsSync(debugBeforeHibernate.tempDir);
    await manager.wakeCage('cage-a');

    // 7e. Spawn one live session on `cage-b` and intentionally leave it running when returning,
    // so `scripts/verify-step-6.3.2.sh` verifies that App exit (`shutdownAllAndExit` / `dispose`)
    // automatically kills the child process and 100% incinerates `/tmp/gulu-passkey-*`!
    const launchForQuitTest = await manager.launchPasskeyChrome({
      cageId: 'cage-b',
      targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
    });
    const debugForQuit = manager.getPasskeyDebugSessionInfo('cage-b');
    if (!launchForQuitTest.ok || !debugForQuit) {
      errors.push('Failed launching final passkey chrome session for App-quit cleanup audit');
    } else {
      report.quitCleanupTarget = {
        pid: debugForQuit.pid,
        tempDir: debugForQuit.tempDir
      };
    }

    report.cdpCookieSyncAndIsolation.zeroPlaintextCookieValueInLogs =
      !observedPlaintextSecretInProcessOutput;

    const cag = report.chromeAssistantGatesAndLifecycle;
    if (
      !cag.validLaunchSucceeded ||
      !cag.proxyArgExactMatch ||
      !cag.hostResolverRulesExactMatch ||
      !cag.disableQuicArgPresent ||
      !cag.disableAsyncDnsAndDohArgPresent ||
      !cag.remoteDebuggingPortArgPresent ||
      !cag.remoteDebuggingAddressLoopbackExact ||
      !cag.zeroEnableAutomationFlag ||
      !cag.noServiceAutorunArgPresent ||
      !cag.zeroPasswordStoreOverrideFlag ||
      !cag.userDataDirUnderTmpPrefix ||
      cag.userDataDirModeOctal !== '0700' ||
      !cag.tzEnvExactMatch ||
      !cag.langEnvExactMatch ||
      !cag.cleanEntryRecordedBeforeRedirect ||
      !cag.targetUrlStrippedStaleTlAndPart ||
      !cag.targetUrlExactMatch ||
      !cag.noHistoryFallbackToCleanServiceLogin ||
      !cag.singleInstancePerCageEnforced ||
      !cag.childExitAutoCleanedTempDir ||
      !cag.uiCloseBtnKilledAndCleanedTempDir ||
      !cag.hibernateCageKilledAndCleanedTempDir ||
      !cag.deleteCageKilledAndCleanedTempDir
    ) {
      errors.push(
        `Layer 2 Chrome assistant launch / lifecycle audit failed: ${JSON.stringify(cag)}`
      );
    }

    const cdp = report.cdpCookieSyncAndIsolation;
    if (
      !cdp.zeroCdpRequestsAfter500MsLoginIdle ||
      !cdp.emptyCookieSyncProtectedWithoutClosing ||
      !cdp.syncButtonZeroWidthJitter ||
      !cdp.validCookieSyncSucceeded ||
      cdp.importedCookieCount !== 4 ||
      cdp.googleCookieCount !== 4 ||
      !cdp.hostPrefixGapsStrictlyHostOnly ||
      !cdp.domainWildcardSidAnd1PsidExact ||
      !cdp.sessionCookieHostOnlyAndStrictExact ||
      !cdp.invalidNonHttpCookiesFilteredOut ||
      !cdp.otherCagesZeroCrossTalkCookies ||
      !cdp.tempChromeAutoExitedOnSync ||
      !cdp.tempDirAutoDeletedOnSync ||
      !cdp.postSyncReturnedToCleanEntryUrl ||
      !cdp.postSyncOAuthReceivedSyncedCookies ||
      !cdp.postSyncNoHistoryEscapedDeadConsentUrl ||
      !cdp.syncedSuccessBannerRenderedAndDismissible ||
      !cdp.zeroPlaintextCookieValueInLogs
    ) {
      errors.push(
        `CDP Cookie sync & isolation audit failed: ${JSON.stringify(cdp)}`
      );
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
  } finally {
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.removeListener('console-message', onRendererConsoleMsg);
    }
    if (prevChromeBinEnv === undefined) {
      delete process.env.GULUGULU_PASSKEY_CHROME_BIN;
    } else {
      process.env.GULUGULU_PASSKEY_CHROME_BIN = prevChromeBinEnv;
    }
    await httpsMockServer.stop().catch(() => {});
    fs.rmSync(stubWorkDir, { recursive: true, force: true });
  }

  report.ok = errors.length === 0;
  if (outputPath) {
    const serializedReport = JSON.stringify(report, null, 2) + '\n';
    if (serializedReport.includes(sentinelPrefix)) {
      report.ok = false;
      report.errors.push('Plaintext cookie secret leaked into verification report JSON');
    }
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), {
      recursive: true,
      mode: 0o700
    });
    fs.writeFileSync(
      path.resolve(outputPath),
      JSON.stringify(report, null, 2) + '\n',
      'utf8'
    );
  }
  return report;
}
