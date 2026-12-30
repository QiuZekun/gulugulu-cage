import { app, type BrowserWindow, type WebContents } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PASSKEY_SECURITY_SETTINGS_URL,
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
  mode: 'prompt' | 'running';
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
    userDataDirUnderTmpPrefix: boolean;
    userDataDirModeOctal: string;
    tzEnvExactMatch: boolean;
    langEnvExactMatch: boolean;
    targetUrlExactMatch: boolean;
    singleInstancePerCageEnforced: boolean;
    childExitAutoCleanedTempDir: boolean;
    uiCloseBtnKilledAndCleanedTempDir: boolean;
    hibernateCageKilledAndCleanedTempDir: boolean;
    deleteCageKilledAndCleanedTempDir: boolean;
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
  pollMs = 45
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
        const isChallengePk = /\/challenge\/(?:pk|sk)/i.test(reqUrl);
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
    <span>${isChallengePk ? '/v3/signin/challenge/pk' : reqUrl}</span>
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
  userDataDir: string;
  userDataDirExistsAtBoot: boolean;
  userDataDirModeOctal: string;
  startedAt: string;
}

function createFakeChromeExecutableStub(workDir: string): {
  stubPath: string;
  logFilePath: string;
  readRecords: () => StubLaunchRecord[];
} {
  const stubPath = path.join(workDir, 'fake-google-chrome.py');
  const logFilePath = path.join(workDir, 'fake-chrome-launches.jsonl');

  const script = `#!/usr/bin/env python3
import json
import os
import signal
import sys
import time

log_path = ${JSON.stringify(logFilePath)}
args = sys.argv[1:]
user_data_dir = ""
for a in args:
    if a.startswith("--user-data-dir="):
        user_data_dir = a.split("=", 1)[1]
        break

exists_at_boot = os.path.isdir(user_data_dir) if user_data_dir else False
mode_octal = ""
if exists_at_boot:
    mode_octal = "0" + oct(os.stat(user_data_dir).st_mode & 0o777)[2:]
    marker = os.path.join(user_data_dir, "Default")
    os.makedirs(marker, exist_ok=True)
    with open(os.path.join(marker, "Cookies-ephemeral"), "w", encoding="utf-8") as cf:
        cf.write("ephemeral-locked-session")

rec = {
    "pid": os.getpid(),
    "argv": args,
    "tz": os.environ.get("TZ", ""),
    "lang": os.environ.get("LANG", ""),
    "userDataDir": user_data_dir,
    "userDataDirExistsAtBoot": exists_at_boot,
    "userDataDirModeOctal": mode_octal,
    "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
}

with open(log_path, "a", encoding="utf-8") as lf:
    lf.write(json.dumps(rec, ensure_ascii=False) + "\\n")
    lf.flush()

def _handle_term(signum, frame):
    sys.exit(0)

signal.signal(signal.SIGTERM, _handle_term)
signal.signal(signal.SIGINT, _handle_term)

while True:
    time.sleep(0.2)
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

  return { stubPath, logFilePath, readRecords };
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
  expectedMode: 'prompt' | 'running';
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
      userDataDirUnderTmpPrefix: false,
      userDataDirModeOctal: '',
      tzEnvExactMatch: false,
      langEnvExactMatch: false,
      targetUrlExactMatch: false,
      singleInstancePerCageEnforced: false,
      childExitAutoCleanedTempDir: false,
      uiCloseBtnKilledAndCleanedTempDir: false,
      hibernateCageKilledAndCleanedTempDir: false,
      deleteCageKilledAndCleanedTempDir: false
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
        cb(req.hostname === 'accounts.google.com' ? 0 : -2);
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
    const { stubPath, readRecords } = createFakeChromeExecutableStub(stubWorkDir);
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
      errors.push('Expected [data-testid="passkey-open-current-btn"] to be hidden on non-https:// URL');
    }

    // 5b. On HTTPS `https://accounts.google.com/v3/signin/challenge/pk`, banner shows WITH `在锁区 Chrome 打开当前页`
    const challengeHttpsUrl = 'https://accounts.google.com/v3/signin/challenge/pk';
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
    await manager.navigateActiveTab(
      'https://accounts.google.com/AccountHome',
      'cage-us-pk'
    );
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

    await manager.navigateActiveTab(challengeHttpsUrl, 'cage-us-pk');
    await waitForWebContentsLoaded(tabPk.view.webContents);
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="passkey-open-current-btn"]'))`,
          true
        ),
      5000
    );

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
    // 6. Online Launch, Zero-Leak Args/Env/0700 Verification & Running-State Visual QA
    // =========================================================================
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
          `document.querySelector('[data-testid="passkey-assistant-bar"]')?.getAttribute('data-passkey-mode') === 'running'`,
          true
        ),
      5000
    );
    await waitForCondition(() => readRecords().length >= 1, 4000);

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
      report.chromeAssistantGatesAndLifecycle.userDataDirUnderTmpPrefix =
        rec1.userDataDir.startsWith('/tmp/gulu-passkey-') &&
        rec1.argv.includes(`--user-data-dir=${rec1.userDataDir}`);
      report.chromeAssistantGatesAndLifecycle.userDataDirModeOctal = liveStatMode;
      report.chromeAssistantGatesAndLifecycle.tzEnvExactMatch =
        rec1.tz === 'America/Los_Angeles';
      report.chromeAssistantGatesAndLifecycle.langEnvExactMatch =
        rec1.lang === 'en_US.UTF-8' && rec1.argv.includes('--lang=en-US');
      report.chromeAssistantGatesAndLifecycle.targetUrlExactMatch =
        rec1.argv[rec1.argv.length - 1] === challengeHttpsUrl;

      // Single-instance check: calling launch again on same cage must NOT spawn a 2nd child
      const secondCall = await manager.launchPasskeyChrome({
        cageId: 'cage-us-pk',
        targetUrl: DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
      });
      await sleep(120);
      report.chromeAssistantGatesAndLifecycle.singleInstancePerCageEnforced =
        secondCall.ok === true &&
        secondCall.alreadyRunning === true &&
        secondCall.session?.pid === rec1.pid &&
        readRecords().length === 1;
    }

    // Capture 4 Running-State visual QA samples (Dark/Light x 1440x900 / 1080x680)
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

    // =========================================================================
    // 7. Full Lifecycle Auto-Incineration Audits (Self-Exit, UI Close, Hibernate, Delete, App Quit)
    // =========================================================================
    // 7a. Simulate user closing the Chrome window (child process exits on its own)
    if (rec1) {
      process.kill(rec1.pid, 'SIGTERM');
      const exitedAndCleaned = await waitForCondition(
        () =>
          !isProcessAlive(rec1.pid) &&
          !fs.existsSync(rec1.userDataDir) &&
          manager.getPasskeyDebugSessionInfo('cage-us-pk') === null,
        4000
      );
      report.chromeAssistantGatesAndLifecycle.childExitAutoCleanedTempDir =
        exitedAndCleaned;
    }

    // 7b. Active UI click on "关闭并清理" (`[data-testid="passkey-close-chrome-btn"]`)
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="passkey-open-security-btn"]')?.click();
        return true;
      })()`,
      true
    );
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

    const cag = report.chromeAssistantGatesAndLifecycle;
    if (
      !cag.validLaunchSucceeded ||
      !cag.proxyArgExactMatch ||
      !cag.hostResolverRulesExactMatch ||
      !cag.disableQuicArgPresent ||
      !cag.disableAsyncDnsAndDohArgPresent ||
      !cag.userDataDirUnderTmpPrefix ||
      cag.userDataDirModeOctal !== '0700' ||
      !cag.tzEnvExactMatch ||
      !cag.langEnvExactMatch ||
      !cag.targetUrlExactMatch ||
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
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
  } finally {
    if (prevChromeBinEnv === undefined) {
      delete process.env.GULUGULU_PASSKEY_CHROME_BIN;
    } else {
      process.env.GULUGULU_PASSKEY_CHROME_BIN = prevChromeBinEnv;
    }
    await httpsMockServer.stop().catch(() => {});
    // Note: Keep `stubWorkDir` ONLY if `quitCleanupTarget` is still running? No — Python already
    // loaded `fake-google-chrome.py` into memory so deleting `stubWorkDir` won't kill the running
    // Python process, allowing `shutdownAllAndExit` to genuinely test killing `quitCleanupTarget.pid`!
    fs.rmSync(stubWorkDir, { recursive: true, force: true });
  }

  report.ok = errors.length === 0;
  if (outputPath) {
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
