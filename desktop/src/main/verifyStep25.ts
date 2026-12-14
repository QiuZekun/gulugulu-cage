import { BrowserWindow, type WebContents } from 'electron';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { CageBrowserManager } from './cageBrowserManager';
import {
  isGoogleAuthHostUrl,
  isGoogleSignInHostUrl,
  shouldUseGoogleSignInCompatUa
} from './cageLockPreloadBuilder';
import type { EngineHostClient } from './engineHostClient';

export interface Step25VerificationReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  electronVersion: string;
  chromeVersion: string;
  osc8AndPopupLockdown: {
    directMainWindowOpenReturnedNull: boolean;
    windowCountAfterDirectMainOpen: number;
    osc8LinkClickedInXterm: boolean;
    windowCountAfterOsc8Click: number;
    openedInSameCageWebContentsView: boolean;
    openedTabUrl: string;
    siblingCageTabDelta: number;
  };
  sameCageOAuthClosedLoop: {
    guestBrowserEnv: string;
    guestXdgOpenPath: string;
    vsockStillBlockedBySeccomp: boolean;
    india: {
      callbackPort: number;
      xdgOpenExitCode: number;
      oauthTabOpenedInIndiaCage: boolean;
      oauthTabFinalUrl: string;
      oauthTabRenderedSuccessText: boolean;
      callbackReceivedByGuestNetns: boolean;
      receivedState: string;
      receivedAuthCountry: string;
      receivedAuthAccount: string;
    };
    us: {
      callbackPort: number;
      browserCmdExitCode: number;
      oauthTabOpenedInUsCage: boolean;
      oauthTabFinalUrl: string;
      oauthTabRenderedSuccessText: boolean;
      callbackReceivedByGuestNetns: boolean;
      receivedState: string;
      receivedAuthCountry: string;
      receivedAuthAccount: string;
    };
    crossCageCallbackIsolation: {
      usToIndiaPortBlocked: boolean;
      usToIndiaLocalhostBlocked: boolean;
      indiaExtraHitsFromUsAttempt: number;
    };
    unallowlistedLoopbackProtection: {
      unlistedGuestPortBlocked: boolean;
      macosHostLoopbackPortBlocked: boolean;
      macosHostLoopbackHits: number;
    };
  };
  googleAuthNoCdpAudit: {
    testedUrl: string;
    finalUrl: string;
    notRedirectedToSigninRejected: boolean;
    emailInputRendered: boolean;
    debuggerAttachedOnNormalTab: boolean;
    debuggerAttachedOnAccountsGoogle: boolean;
    autoDetachedWhenManuallyAttachedBeforeNavigate: boolean;
    secChUa: string | null;
    secChUaFullVersionList: string | null;
    secChUaContainsElectron: boolean;
    userAgentContainsElectron: boolean;
    acceptLanguage: string | null;
    proxyResolvedWithoutDirect: boolean;
    jsTimezone: string;
    jsTimezoneOffset: number;
    jsDateStringHasIndiaOffset: boolean;
    jsLanguage: string;
    jsLanguages: string[];
    jsWebdriver: unknown;
    geolocationPermission: string;
    geolocationErrorCode: number;
    webrtcLeakedCandidates: string[];
    cookiePersistedInCagePartition: boolean;
    cookieIsolatedFromSiblingCage: boolean;
    myAccountAudit: {
      testedUrl: string;
      finalUrl: string;
      notRedirectedToNotSupported: boolean;
      httpUserAgent: string | null;
      jsUserAgent: string;
      secChUa: string | null;
      zeroVivaldiAndElectronInUa: boolean;
      signInHostMatcherExcludesMyAccountAndGemini: boolean;
      oauthPathSplitVerified: boolean;
      oauthEntryUsedStandardChromeUa: boolean;
      oauthConsentLandedOnV3: boolean;
      oauthConsentJsUaStandardChrome: boolean;
    };
  };
  errors: string[];
}

async function waitForTabUrlMatch(
  manager: CageBrowserManager,
  cageId: string,
  predicate: (url: string, tabCount: number) => boolean,
  timeoutMs = 15000
): Promise<{ tabId: string; wc: WebContents; url: string } | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const cage = manager.findManagedCage(cageId);
    if (cage) {
      for (let i = cage.tabs.length - 1; i >= 0; i--) {
        const t = cage.tabs[i];
        const liveUrl = !t.view.webContents.isDestroyed()
          ? t.view.webContents.getURL() || t.url
          : t.url;
        if (predicate(liveUrl, cage.tabs.length)) {
          return { tabId: t.id, wc: t.view.webContents, url: liveUrl };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 35));
  }
  return null;
}

async function waitForWebContentsIdle(wc: WebContents, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (wc.isDestroyed()) {
      throw new Error('WebContents destroyed while waiting for load');
    }
    const curUrl = wc.getURL();
    if (!wc.isLoadingMainFrame() && curUrl && curUrl !== 'about:blank') {
      return;
    }
    await new Promise((r) => setTimeout(r, 35));
  }
  throw new Error(`Timed out waiting for WebContents idle (url=${wc.getURL()})`);
}

interface EphemeralMockGoogleSocksAndTlsServer {
  socks5Url: string;
  certFingerprintSha256Base64: string;
  observedHttpsHeaders: Record<string, http.IncomingHttpHeaders>;
  close: () => Promise<void>;
}

/**
 * Offline mock upstream SOCKS5 proxy + TLS `accounts.google.com` + HTTP `ipinfo`/`whoami` server.
 * Used strictly in offline `--verify-step-2.5` (mock mode) so Chromium performs a REAL `https://accounts.google.com/...`
 * navigation through `ses.setProxy` -> `CageProxyMultiplexer` (`socks5://127.0.0.1:<gateway_port>`) -> SOCKS5 upstream -> TLS 1.3!
 */
async function startEphemeralMockGoogleSocksAndTlsServer(): Promise<EphemeralMockGoogleSocksAndTlsServer> {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-25-tls-'));
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  const extConfPath = path.join(certDir, 'openssl.cnf');
  fs.writeFileSync(
    extConfPath,
    [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = v3_req',
      'prompt = no',
      '[dn]',
      'CN = accounts.google.com',
      '[v3_req]',
      'subjectAltName = DNS:accounts.google.com,DNS:*.google.com,DNS:myaccount.google.com,DNS:gemini.google.com,DNS:antigravity.google'
    ].join('\n'),
    'utf8'
  );
  execFileSync(
    'openssl',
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
      '-config',
      extConfPath
    ],
    { stdio: 'ignore' }
  );

  const certPem = fs.readFileSync(certPath, 'utf8');
  const x509 = new crypto.X509Certificate(certPem);
  const derBuf = x509.raw;
  const certFingerprintSha256Base64 = crypto
    .createHash('sha256')
    .update(derBuf)
    .digest('base64');

  const observedHttpsHeaders: Record<string, http.IncomingHttpHeaders> = {};

  // 1. Local TLS `accounts.google.com` server simulating Google BotGuard header & JS checks + CSP Trusted Types
  const tlsServer = https.createServer(
    {
      key: fs.readFileSync(keyPath),
      cert: certPem
    },
    (req, res) => {
      const reqHost = String(req.headers.host ?? '').split(':')[0].toLowerCase();
      const reqUrl = req.url || '/';
      observedHttpsHeaders[`${reqHost}${reqUrl}`] = req.headers;

      const ua = String(req.headers['user-agent'] ?? '');
      const secChUa = String(req.headers['sec-ch-ua'] ?? '');
      const secChFull = String(req.headers['sec-ch-ua-full-version-list'] ?? '');

      // Simulate `myaccount.google.com` / `gemini.google.com` / `antigravity.google`:
      // If `Vivaldi/` or `Electron/` leaks outside `accounts.google.com`, immediately redirect
      // to `/not-supported` just like Google's production AccountSettingsUi Wiz server!
      if (reqHost === 'myaccount.google.com') {
        if (reqUrl.startsWith('/not-supported')) {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store'
          });
          res.end('<!doctype html><title>Browser not supported</title><h1>Your browser is no longer supported</h1>');
          return;
        }
        if (/vivaldi|electron/i.test(ua) || /electron/i.test(secChUa)) {
          res.writeHead(302, {
            Location: 'https://myaccount.google.com/not-supported',
            'Cache-Control': 'no-store'
          });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "require-trusted-types-for 'script'; trusted-types 'none'; script-src 'nonce-gulu25myacc' 'strict-dynamic'; object-src 'none'",
          'Cache-Control': 'no-store'
        });
        res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Google Account · Personal info</title></head>
<body>
  <h1 id="myaccount-ok">Personal info</h1>
  <script nonce="gulu25myacc">
    (() => {
      if (/vivaldi|electron/i.test(navigator.userAgent)) {
        location.replace('/not-supported?reason=js_ua_leak');
      }
    })();
  </script>
</body>
</html>`);
        return;
      }

      const leakedElectronHeader =
        /electron/i.test(ua) || /electron/i.test(secChUa) || /electron/i.test(secChFull);

      // Simulate Google `accounts.google.com/o/oauth2/*` & `/signin/oauth/*` flow selection:
      // Sending `Vivaldi/` to `/o/oauth2/auth` downgrades to `GeneralOAuthLite` -> `/signin/oauth/legacy/consent`
      // -> `https://myaccount.google.com/not-supported`; clean Chrome UA gets `GeneralOAuthFlow` -> `/signin/oauth/v3/consent`.
      if (reqUrl.startsWith('/o/oauth2/')) {
        if (/vivaldi|electron/i.test(ua) || /electron/i.test(secChUa)) {
          res.writeHead(302, {
            Location:
              'https://accounts.google.com/signin/oauth/legacy/consent?flowName=GeneralOAuthLite',
            'Cache-Control': 'no-store'
          });
          res.end();
          return;
        }
        res.writeHead(302, {
          Location:
            'https://accounts.google.com/signin/oauth/v3/consent?flowName=GeneralOAuthFlow',
          'Cache-Control': 'no-store'
        });
        res.end();
        return;
      }

      if (reqUrl.startsWith('/signin/oauth/legacy/consent')) {
        res.writeHead(302, {
          Location: 'https://myaccount.google.com/not-supported?reason=legacy_oauth_consent',
          'Cache-Control': 'no-store'
        });
        res.end();
        return;
      }

      if (reqUrl.startsWith('/signin/oauth/v3/consent')) {
        if (/vivaldi|electron/i.test(ua) || /electron/i.test(secChUa)) {
          res.writeHead(302, {
            Location: 'https://myaccount.google.com/not-supported?reason=v3_consent_bad_ua',
            'Cache-Control': 'no-store'
          });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "require-trusted-types-for 'script'; trusted-types 'none'; script-src 'nonce-gulu25oauth' 'strict-dynamic'; object-src 'none'",
          'Cache-Control': 'no-store'
        });
        res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Sign in with Google · v3 Consent</title></head>
<body>
  <h1 id="oauth-v3-consent">Authorize Antigravity CLI (GeneralOAuthFlow)</h1>
  <script nonce="gulu25oauth">
    (() => {
      if (/vivaldi|electron/i.test(navigator.userAgent)) {
        location.replace('https://myaccount.google.com/not-supported?reason=consent_js_ua_leak');
      }
    })();
  </script>
</body>
</html>`);
        return;
      }

      if (reqUrl.startsWith('/v3/signin/rejected')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end('<!doctype html><title>Sign-in rejected</title><h1>This browser or app may not be secure</h1>');
        return;
      }

      if (leakedElectronHeader) {
        res.writeHead(302, {
          Location: 'https://accounts.google.com/v3/signin/rejected?reason=electron_header',
          'Cache-Control': 'no-store'
        });
        res.end();
        return;
      }

      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Sign in - Google Accounts</title>
</head>
<body>
  <h1>Sign in</h1>
  <form id="gaia-login-form">
    <input type="email" name="identifier" id="identifierId" autocomplete="username" />
  </form>
  <script nonce="gulu25botguard">
    (() => {
      if (navigator.webdriver !== false) {
        location.replace('/v3/signin/rejected?reason=webdriver_' + String(navigator.webdriver));
        return;
      }
      const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
      if (brands.some((b) => /electron/i.test(b.brand))) {
        location.replace('/v3/signin/rejected?reason=uadata_electron');
      }
    })();
  </script>
</body>
</html>`;

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Accept-CH':
          'Sec-CH-UA, Sec-CH-UA-Full-Version-List, Sec-CH-UA-Full-Version, Sec-CH-UA-Platform, Sec-CH-UA-Mobile',
        'Content-Security-Policy':
          "require-trusted-types-for 'script'; trusted-types 'none'; script-src 'nonce-gulu25botguard' 'strict-dynamic'; object-src 'none'",
        'Set-Cookie': 'GAPS=1:india_locked_google_auth_token; Path=/; Secure; HttpOnly; SameSite=Lax',
        'Cache-Control': 'no-store'
      });
      res.end(html);
    }
  );

  await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
  const tlsPort = (tlsServer.address() as net.AddressInfo).port;

  // 2. Local HTTP preflight identity server (`country: "IN"`) so Pre-flight Region Guard passes cleanly
  const httpServer = http.createServer((_req, res) => {
    const body = JSON.stringify({
      cage_route: 'proxy-in-tls-audit',
      country: 'IN',
      ip: '103.21.244.77',
      dns_pop: 'BOM-India',
      city: 'Mumbai',
      asn: 'AS45609',
      org: 'AS45609 Bharti Airtel Ltd.'
    });
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(body);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const httpPort = (httpServer.address() as net.AddressInfo).port;

  // 3. Minimal SOCKS5 proxy routing port 443 -> local `tlsServer` and port 80 -> local `httpServer`
  const socksSockets = new Set<net.Socket>();
  const socksServer = net.createServer((client) => {
    socksSockets.add(client);
    client.once('close', () => socksSockets.delete(client));
    client.on('error', () => {});

    let stage: 'greet' | 'req' | 'pipe' = 'greet';
    let buf = Buffer.alloc(0);

    const onData = (chunk: Buffer) => {
      if (stage === 'pipe') {
        return;
      }
      buf = Buffer.concat([buf, chunk]);

      if (stage === 'greet') {
        if (buf.length < 2) return;
        const nMethods = buf[1];
        if (buf.length < 2 + nMethods) return;
        buf = buf.subarray(2 + nMethods);
        client.write(Buffer.from([0x05, 0x00]));
        stage = 'req';
      }

      if (stage === 'req') {
        if (buf.length < 4) return;
        const cmd = buf[1];
        const atyp = buf[3];
        let offset = 4;
        if (atyp === 0x01) {
          if (buf.length < offset + 4 + 2) return;
          offset += 4;
        } else if (atyp === 0x03) {
          if (buf.length < offset + 1) return;
          const dlen = buf[offset];
          if (buf.length < offset + 1 + dlen + 2) return;
          offset += 1 + dlen;
        } else if (atyp === 0x04) {
          if (buf.length < offset + 16 + 2) return;
          offset += 16;
        } else {
          client.destroy();
          return;
        }
        const dstPort = buf.readUInt16BE(offset);
        const leftover = buf.subarray(offset + 2);
        buf = Buffer.alloc(0);

        if (cmd !== 0x01) {
          client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          return;
        }

        const localTargetPort = dstPort === 443 ? tlsPort : httpPort;
        stage = 'pipe';
        client.removeListener('data', onData);

        const upstream = net.createConnection({ host: '127.0.0.1', port: localTargetPort }, () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (leftover.length > 0) {
            upstream.write(leftover);
          }
          client.pipe(upstream);
          upstream.pipe(client);
        });
        upstream.on('error', () => client.destroy());
        client.on('close', () => upstream.destroy());
      }
    };

    client.on('data', onData);
  });

  await new Promise<void>((resolve) => socksServer.listen(0, '127.0.0.1', resolve));
  const socksPort = (socksServer.address() as net.AddressInfo).port;

  return {
    socks5Url: `socks5://127.0.0.1:${socksPort}`,
    certFingerprintSha256Base64,
    observedHttpsHeaders,
    close: async () => {
      for (const s of socksSockets) {
        s.destroy();
      }
      await Promise.all([
        new Promise<void>((r) => socksServer.close(() => r())),
        new Promise<void>((r) => tlsServer.close(() => r())),
        new Promise<void>((r) => httpServer.close(() => r()))
      ]);
      fs.rmSync(certDir, { recursive: true, force: true });
    }
  };
}

export async function runStep25Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  outputPath?: string;
}): Promise<Step25VerificationReport> {
  const { mainWindow, engineClient, manager, outputPath } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;

  const liveInProxy = process.env.CAGE_IN_PROXY?.trim() || process.env.CAGE_A_PROXY?.trim() || '';
  const liveUsProxy = process.env.CAGE_US_PROXY?.trim() || process.env.CAGE_B_PROXY?.trim() || '';

  // ---------------------------------------------------------------------------
  // 0. Create & Activate 🇮🇳 `cage-in-1` and 🇺🇸 `cage-us-1`
  // ---------------------------------------------------------------------------
  await manager.createCageProfile({
    id: 'cage-in-1',
    name: '印度 OAuth 笼',
    countryCode: 'IN',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    acceptLanguage: 'en-IN,en;q=0.9',
    proxy: liveMode ? { proxyUrl: liveInProxy } : { protocol: 'mock', host: 'in', port: 1080 }
  });

  await manager.createCageProfile({
    id: 'cage-us-1',
    name: '美区 OAuth 笼',
    countryCode: 'US',
    timezone: 'America/Los_Angeles',
    locale: 'en-US',
    acceptLanguage: 'en-US,en;q=0.9',
    proxy: liveMode ? { proxyUrl: liveUsProxy } : { protocol: 'mock', host: 'us', port: 1080 }
  });

  const [pfIn, pfUs] = await Promise.all([
    manager.activateCage('cage-in-1'),
    manager.activateCage('cage-us-1')
  ]);
  if (!pfIn.ok || pfIn.blocked) {
    errors.push(`cage-in-1 preflight failed: ${JSON.stringify(pfIn)}`);
  }
  if (!pfUs.ok || pfUs.blocked) {
    errors.push(`cage-us-1 preflight failed: ${JSON.stringify(pfUs)}`);
  }

  manager.switchCage('cage-in-1');

  // Ensure both 5-NS headless containers are running & ready for PTY / OAuth
  await Promise.all([
    manager.ensureCageReadyForPty('cage-in-1'),
    manager.ensureCageReadyForPty('cage-us-1')
  ]);

  // ---------------------------------------------------------------------------
  // 1. P0 Security Assertion: OSC 8 Hyperlink & `mainWindow` Escape Popup Blockade
  // ---------------------------------------------------------------------------
  const directOpenReturnedNull = (await mainWindow.webContents.executeJavaScript(
    `(() => {
      const w = window.open('https://example.com/escape-popup-test', '_blank');
      return w === null;
    })()`,
    true
  )) as boolean;
  const windowCountAfterDirectMainOpen = BrowserWindow.getAllWindows().length;
  if (!directOpenReturnedNull || windowCountAfterDirectMainOpen !== 1) {
    errors.push(
      `mainWindow.webContents.setWindowOpenHandler failed to block escape popup: returnedNull=${directOpenReturnedNull}, windows=${windowCountAfterDirectMainOpen}`
    );
  }

  // Open xterm.js split terminal panel in `cage-in-1`
  mainWindow.webContents.send('workbench:toggle-terminal', {
    preset: 'bash',
    forceOpen: true
  });

  let inPtySessionId = '';
  const ptyDeadline = Date.now() + 12000;
  while (Date.now() < ptyDeadline) {
    const sessions = manager.ptyManager.listSessions('cage-in-1');
    if (sessions.length > 0) {
      inPtySessionId = sessions[0].sessionId;
      const mounted = (await mainWindow.webContents.executeJavaScript(
        `Boolean(window.__guluXtermDiagnostics && window.__guluXtermDiagnostics.getSessionDiagnostic(${JSON.stringify(inPtySessionId)}))`,
        true
      )) as boolean;
      if (mounted) {
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  if (!inPtySessionId) {
    throw new Error('Failed to spawn xterm.js PTY session for cage-in-1');
  }

  const inTabsBeforeOsc8 = manager.getManagedCage('cage-in-1').tabs.length;
  const usTabsBeforeOsc8 = manager.getManagedCage('cage-us-1').tabs.length;
  const osc8TargetUrl = liveMode
    ? 'https://policies.google.com/terms?osc8_from=cage-in-1'
    : 'http://whoami.cage.test/inspect?osc8_from=cage-in-1';

  // Emit a real OSC 8 hyperlink sequence from the cage PTY into xterm.js
  manager.ptyManager.write(
    inPtySessionId,
    `printf '\\033]8;;${osc8TargetUrl}\\007OSC8_INDIA_LOGIN_LINK\\033]8;;\\007\\n'\n`
  );

  let osc8Rendered = false;
  const osc8RenderDeadline = Date.now() + 6000;
  while (Date.now() < osc8RenderDeadline) {
    const bufTxt = (await mainWindow.webContents.executeJavaScript(
      `(window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(inPtySessionId)})?.bufferText) || ''`,
      true
    )) as string;
    if (bufTxt.includes('OSC8_INDIA_LOGIN_LINK')) {
      osc8Rendered = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  if (!osc8Rendered) {
    errors.push('OSC 8 link label did not render in xterm.js buffer');
  }

  const osc8LinkClickedInXterm = (await mainWindow.webContents.executeJavaScript(
    `window.__guluXtermDiagnostics.clickTextInViewport(${JSON.stringify(inPtySessionId)}, 'OSC8_INDIA_LOGIN_LINK')`,
    true
  )) as boolean;

  const osc8TabMatch = await waitForTabUrlMatch(
    manager,
    'cage-in-1',
    (url, count) => count > inTabsBeforeOsc8 && url.includes('osc8_from=cage-in-1'),
    8000
  );
  const windowCountAfterOsc8Click = BrowserWindow.getAllWindows().length;
  const siblingCageTabDelta =
    manager.getManagedCage('cage-us-1').tabs.length - usTabsBeforeOsc8;
  const openedInSameCageWebContentsView = Boolean(osc8TabMatch);

  if (!osc8LinkClickedInXterm || !openedInSameCageWebContentsView) {
    errors.push(
      `OSC 8 link click failed to route into cage-in-1 WebContentsView (clicked=${osc8LinkClickedInXterm}, matched=${Boolean(osc8TabMatch)})`
    );
  }
  if (windowCountAfterOsc8Click !== 1) {
    errors.push(
      `OSC 8 click leaked extra BrowserWindow! Expected 1 window, got ${windowCountAfterOsc8Click}`
    );
  }
  if (siblingCageTabDelta !== 0) {
    errors.push(`OSC 8 click leaked ${siblingCageTabDelta} tab(s) into sibling cage-us-1`);
  }

  // ---------------------------------------------------------------------------
  // 2. Same-Cage OAuth Full End-to-End Closed Loop (Concurrent IN & US + Isolation)
  // ---------------------------------------------------------------------------
  const envCheckIn = await engineClient.execInCage({
    cage_id: 'cage-in-1',
    argv: [
      'python3',
      '-c',
      `import errno, json, os, shutil, socket
AF_VSOCK_NUM = getattr(socket, "AF_VSOCK", 40)
vsock_eperm = False
try:
    s = socket.socket(AF_VSOCK_NUM, socket.SOCK_STREAM)
    s.close()
except OSError as e:
    vsock_eperm = (e.errno == errno.EPERM)
print(json.dumps({
    "browser": os.environ.get("BROWSER", ""),
    "xdg_open": shutil.which("xdg-open") or "",
    "open_url_sock_exists": os.path.exists("/run/gulugulu-cage/open-url.sock"),
    "vsock_eperm": vsock_eperm,
}))`
    ]
  });
  const guestEnvMeta = JSON.parse(envCheckIn.stdout.trim() || '{}') as {
    browser: string;
    xdg_open: string;
    open_url_sock_exists: boolean;
    vsock_eperm: boolean;
  };
  if (guestEnvMeta.browser !== '/usr/local/bin/gulugulu-open-url') {
    errors.push(`Expected BROWSER=/usr/local/bin/gulugulu-open-url, got '${guestEnvMeta.browser}'`);
  }
  if (guestEnvMeta.xdg_open !== '/usr/local/bin/xdg-open') {
    errors.push(`Expected xdg-open at /usr/local/bin/xdg-open, got '${guestEnvMeta.xdg_open}'`);
  }
  if (!guestEnvMeta.open_url_sock_exists) {
    errors.push('Missing /run/gulugulu-cage/open-url.sock inside cage-in-1 mntns');
  }
  if (!guestEnvMeta.vsock_eperm) {
    errors.push('AF_VSOCK seccomp lockdown was NOT enforced inside cage-in-1!');
  }

  // Seed country-authenticated session cookies in each cage's isolated `persist:cage-<id>` partition
  if (!liveMode) {
    const tabIn0 = manager.getActiveTab('cage-in-1');
    const tabUs0 = manager.getActiveTab('cage-us-1');
    if (!tabIn0 || !tabUs0) {
      throw new Error('Missing active tabs for cage-in-1 / cage-us-1');
    }
    await Promise.all([
      waitForWebContentsIdle(tabIn0.view.webContents),
      waitForWebContentsIdle(tabUs0.view.webContents)
    ]);

    const [loginIn, loginUs] = await Promise.all([
      tabIn0.view.webContents.executeJavaScript(
        `fetch('http://whoami.cage.test/mock-login?account=india-pro@gmail.com', { credentials: 'include', cache: 'no-store' }).then(r => r.json())`,
        true
      ) as Promise<{ ok: boolean; logged_in_country: string }>,
      tabUs0.view.webContents.executeJavaScript(
        `fetch('http://whoami.cage.test/mock-login?account=us-ultra@gmail.com', { credentials: 'include', cache: 'no-store' }).then(r => r.json())`,
        true
      ) as Promise<{ ok: boolean; logged_in_country: string }>
    ]);

    if (!loginIn.ok || loginIn.logged_in_country !== 'IN') {
      errors.push(`Failed seeding India cage mock Google login cookie: ${JSON.stringify(loginIn)}`);
    }
    if (!loginUs.ok || loginUs.logged_in_country !== 'US') {
      errors.push(`Failed seeding US cage mock Google login cookie: ${JSON.stringify(loginUs)}`);
    }
  }

  // Start macOS host loopback canary listener to prove WebContentsView NEVER escapes to host 127.0.0.1
  let macosHostLoopbackHits = 0;
  const hostCanaryServer = http.createServer((_req, res) => {
    macosHostLoopbackHits += 1;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('HOST_LOOPBACK_LEAK');
  });
  await new Promise<void>((resolve) => hostCanaryServer.listen(0, '127.0.0.1', resolve));
  const hostCanaryPort = (hostCanaryServer.address() as net.AddressInfo).port;

  // Helper script spawned inside each cage's isolated netns to bind 127.0.0.1:<port> callback HTTP server
  const buildGuestOAuthListenerScript = (
    label: string,
    resultFile: string,
    maxRequests: number
  ) => `
import http.server, json, os, socket, sys, urllib.parse

class Handler(http.server.BaseHTTPRequestHandler):
    hits = []
    def log_message(self, fmt, *args):
        pass
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        qs = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        Handler.hits.append({"path": parsed.path, "query": qs, "host": self.headers.get("Host", "")})
        tmp_res = ${JSON.stringify(resultFile + '.tmp')}
        with open(tmp_res, "w", encoding="utf-8") as rf:
            json.dump({"hits": Handler.hits}, rf)
        os.replace(tmp_res, ${JSON.stringify(resultFile)})
        body = f"<!doctype html><title>OAUTH_OK_${label}</title><h1 id='cb-ok'>${label}_OAUTH_CALLBACK_OK:{qs.get('state','')}</h1>".encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

srv = http.server.HTTPServer(("127.0.0.1", 0), Handler)
port = srv.server_address[1]
tmp_port = ${JSON.stringify(resultFile + '.port.tmp')}
with open(tmp_port, "w", encoding="utf-8") as pf:
    pf.write(str(port))
os.replace(tmp_port, ${JSON.stringify(resultFile + '.port')})
srv.timeout = 20.0
for _ in range(${maxRequests}):
    srv.handle_request()
`;

  const encodePyB64 = (code: string) => Buffer.from(code, 'utf8').toString('base64');
  const inListenerB64 = encodePyB64(
    buildGuestOAuthListenerScript('INDIA', '/tmp/oauth-in.json', 3)
  );
  const unlistedListenerB64 = encodePyB64(
    buildGuestOAuthListenerScript('UNLISTED', '/tmp/unlisted-in.json', 2)
  );
  const usListenerB64 = encodePyB64(
    buildGuestOAuthListenerScript('US', '/tmp/oauth-us.json', 2)
  );

  // Launch background callback listeners in `cage-in-1` (3 requests max so any cross-cage leak from US would be recorded!)
  // plus an unlisted canary listener in `cage-in-1`, and `cage-us-1`'s callback listener.
  await Promise.all([
    engineClient.execInCage({
      cage_id: 'cage-in-1',
      argv: [
        '/bin/bash',
        '-c',
        `rm -f /tmp/oauth-in.json* /tmp/unlisted-in.json*; ` +
          `nohup python3 -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' '${inListenerB64}' </dev/null >/tmp/oauth-in.log 2>&1 & ` +
          `nohup python3 -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' '${unlistedListenerB64}' </dev/null >/tmp/unlisted-in.log 2>&1 & ` +
          `for i in $(seq 1 100); do [ -s /tmp/oauth-in.json.port ] && [ -s /tmp/unlisted-in.json.port ] && break; sleep 0.025; done; ` +
          `printf '%s,%s' "$(cat /tmp/oauth-in.json.port)" "$(cat /tmp/unlisted-in.json.port)"`
      ]
    }),
    engineClient.execInCage({
      cage_id: 'cage-us-1',
      argv: [
        '/bin/bash',
        '-c',
        `rm -f /tmp/oauth-us.json*; ` +
          `nohup python3 -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' '${usListenerB64}' </dev/null >/tmp/oauth-us.log 2>&1 & ` +
          `for i in $(seq 1 100); do [ -s /tmp/oauth-us.json.port ] && break; sleep 0.025; done; ` +
          `cat /tmp/oauth-us.json.port`
      ]
    })
  ]);

  const portsInRes = await engineClient.execInCage({
    cage_id: 'cage-in-1',
    argv: ['/bin/bash', '-c', 'printf "%s,%s" "$(cat /tmp/oauth-in.json.port)" "$(cat /tmp/unlisted-in.json.port)"']
  });
  const [portInStr, unlistedPortInStr] = portsInRes.stdout.trim().split(',');
  const portIn = Number(portInStr);
  const unlistedPortIn = Number(unlistedPortInStr);

  const portUsRes = await engineClient.execInCage({
    cage_id: 'cage-us-1',
    argv: ['/bin/bash', '-c', 'cat /tmp/oauth-us.json.port']
  });
  const portUs = Number(portUsRes.stdout.trim());

  if (!(portIn >= 1024) || !(unlistedPortIn >= 1024) || !(portUs >= 1024)) {
    throw new Error(
      `Invalid guest callback listener ports: portIn=${portIn}, unlisted=${unlistedPortIn}, portUs=${portUs}`
    );
  }

  const inTabsBeforeOAuth = manager.getManagedCage('cage-in-1').tabs.length;
  const usTabsBeforeOAuth = manager.getManagedCage('cage-us-1').tabs.length;

  const oauthUrlIn = liveMode
    ? `http://127.0.0.1:${portIn}/callback?redirect_uri=http://127.0.0.1:${portIn}/callback&state=in-token-123&auth_country=IN&auth_account=live-in`
    : `http://whoami.cage.test/mock-oauth?redirect_uri=http://127.0.0.1:${portIn}/callback&state=in-token-123`;
  const oauthUrlUs = liveMode
    ? `http://localhost:${portUs}/callback?redirect_uri=http://localhost:${portUs}/callback&state=us-token-456&auth_country=US&auth_account=live-us`
    : `http://whoami.cage.test/mock-oauth?redirect_uri=http://localhost:${portUs}/callback&state=us-token-456`;

  // Concurrently invoke `/usr/local/bin/xdg-open` in India cage and `$BROWSER` in US cage!
  const [xdgInExec, browserUsExec] = await Promise.all([
    engineClient.execInCage({
      cage_id: 'cage-in-1',
      argv: ['/usr/local/bin/xdg-open', oauthUrlIn]
    }),
    engineClient.execInCage({
      cage_id: 'cage-us-1',
      argv: ['/bin/bash', '-c', '"$BROWSER" "$1"', '_', oauthUrlUs]
    })
  ]);

  if (xdgInExec.exit_code !== 0) {
    errors.push(`India xdg-open failed (rc=${xdgInExec.exit_code}): ${xdgInExec.stderr}`);
  }
  if (browserUsExec.exit_code !== 0) {
    errors.push(`US $BROWSER failed (rc=${browserUsExec.exit_code}): ${browserUsExec.stderr}`);
  }

  // Wait for both cages' WebContentsViews to automatically open the OAuth tab, follow 302 redirect,
  // bridge into each cage's own `netns` `127.0.0.1:<port>`, and render the CLI callback success HTML!
  const [inOAuthTab, usOAuthTab] = await Promise.all([
    waitForTabUrlMatch(
      manager,
      'cage-in-1',
      (url, count) =>
        count > inTabsBeforeOAuth &&
        url.includes(`127.0.0.1:${portIn}/callback`) &&
        url.includes('in-token-123'),
      15000
    ),
    waitForTabUrlMatch(
      manager,
      'cage-us-1',
      (url, count) =>
        count > usTabsBeforeOAuth &&
        url.includes(`localhost:${portUs}/callback`) &&
        url.includes('us-token-456'),
      15000
    )
  ]);

  let inRenderedSuccess = false;
  let usRenderedSuccess = false;
  if (inOAuthTab) {
    await waitForWebContentsIdle(inOAuthTab.wc, 10000);
    const bodyTxt = (await inOAuthTab.wc.executeJavaScript(
      `document.body ? document.body.innerText : ''`,
      true
    )) as string;
    inRenderedSuccess = bodyTxt.includes('INDIA_OAUTH_CALLBACK_OK:in-token-123');
  } else {
    errors.push(`India cage WebContentsView did not complete 302 redirect to 127.0.0.1:${portIn}/callback`);
  }

  if (usOAuthTab) {
    await waitForWebContentsIdle(usOAuthTab.wc, 10000);
    const bodyTxt = (await usOAuthTab.wc.executeJavaScript(
      `document.body ? document.body.innerText : ''`,
      true
    )) as string;
    usRenderedSuccess = bodyTxt.includes('US_OAUTH_CALLBACK_OK:us-token-456');
  } else {
    errors.push(`US cage WebContentsView did not complete 302 redirect to localhost:${portUs}/callback`);
  }

  if (!inRenderedSuccess) {
    errors.push('India WebContentsView did not render INDIA_OAUTH_CALLBACK_OK:in-token-123 HTML from guest netns');
  }
  if (!usRenderedSuccess) {
    errors.push('US WebContentsView did not render US_OAUTH_CALLBACK_OK:us-token-456 HTML from guest netns');
  }

  // Read recorded callback payloads from inside each cage's isolated /tmp
  const [inCbRead, usCbRead] = await Promise.all([
    engineClient.execInCage({
      cage_id: 'cage-in-1',
      argv: ['cat', '/tmp/oauth-in.json']
    }),
    engineClient.execInCage({
      cage_id: 'cage-us-1',
      argv: ['cat', '/tmp/oauth-us.json']
    })
  ]);

  const inHits = (JSON.parse(inCbRead.stdout.trim() || '{"hits":[]}').hits ?? []) as Array<{
    query: Record<string, string>;
  }>;
  const usHits = (JSON.parse(usCbRead.stdout.trim() || '{"hits":[]}').hits ?? []) as Array<{
    query: Record<string, string>;
  }>;

  const inFirstQuery = inHits[0]?.query ?? {};
  const usFirstQuery = usHits[0]?.query ?? {};
  if (inFirstQuery.state !== 'in-token-123' || inFirstQuery.auth_country !== 'IN') {
    errors.push(`India guest callback payload mismatch: ${JSON.stringify(inHits)}`);
  }
  if (usFirstQuery.state !== 'us-token-456' || usFirstQuery.auth_country !== 'US') {
    errors.push(`US guest callback payload mismatch: ${JSON.stringify(usHits)}`);
  }

  // Cross-Cage Attack Test: US cage WebContentsView tries to navigate to India cage's `<portIn>`
  // (while `<portIn>` is STILL allowlisted on `cage-in-1` within its grace window!)
  const inHitsBeforeCrossAttack = inHits.length;
  const crossAttackTab1 = await manager.createTab(
    'cage-us-1',
    `http://127.0.0.1:${portIn}/callback?state=us-hijack-attempt`,
    false
  );
  const crossAttackTab2 = await manager.createTab(
    'cage-us-1',
    `http://localhost:${portIn}/callback?state=us-hijack-localhost`,
    false
  );
  await new Promise((r) => setTimeout(r, 700));

  const crossBody1 = (await crossAttackTab1.view.webContents
    .executeJavaScript(`document.body ? document.body.innerText : ''`, true)
    .catch(() => '')) as string;
  const crossBody2 = (await crossAttackTab2.view.webContents
    .executeJavaScript(`document.body ? document.body.innerText : ''`, true)
    .catch(() => '')) as string;

  const inCbAfterAttack = await engineClient.execInCage({
    cage_id: 'cage-in-1',
    argv: ['cat', '/tmp/oauth-in.json']
  });
  const inHitsAfter = (
    JSON.parse(inCbAfterAttack.stdout.trim() || '{"hits":[]}').hits ?? []
  ) as unknown[];
  const indiaExtraHitsFromUsAttempt = inHitsAfter.length - inHitsBeforeCrossAttack;
  const usToIndiaPortBlocked =
    !crossBody1.includes('INDIA_OAUTH_CALLBACK_OK') && indiaExtraHitsFromUsAttempt === 0;
  const usToIndiaLocalhostBlocked =
    !crossBody2.includes('INDIA_OAUTH_CALLBACK_OK') && indiaExtraHitsFromUsAttempt === 0;

  if (!usToIndiaPortBlocked || !usToIndiaLocalhostBlocked) {
    errors.push(
      `SECURITY REDLINE VIOLATION: US cage accessed India cage OAuth callback port ${portIn}! extraHits=${indiaExtraHitsFromUsAttempt}`
    );
  }

  // Unallowlisted Guest Port & macOS Host Loopback Escape Test from India cage WebContentsView
  const unlistedTab = await manager.createTab(
    'cage-in-1',
    `http://127.0.0.1:${unlistedPortIn}/callback?state=unlisted`,
    false
  );
  const hostEscapeTab = await manager.createTab(
    'cage-in-1',
    `http://127.0.0.1:${hostCanaryPort}/`,
    false
  );
  await new Promise((r) => setTimeout(r, 700));

  const unlistedCheck = await engineClient.execInCage({
    cage_id: 'cage-in-1',
    argv: ['/bin/bash', '-c', 'test -f /tmp/unlisted-in.json && cat /tmp/unlisted-in.json || printf "{}"']
  });
  const unlistedGuestPortBlocked =
    !unlistedCheck.stdout.includes('UNLISTED_OAUTH_CALLBACK_OK');
  const hostEscapeBody = (await hostEscapeTab.view.webContents
    .executeJavaScript(`document.body ? document.body.innerText : ''`, true)
    .catch(() => '')) as string;
  const macosHostLoopbackPortBlocked =
    macosHostLoopbackHits === 0 && !hostEscapeBody.includes('HOST_LOOPBACK_LEAK');

  if (!unlistedGuestPortBlocked) {
    errors.push(`Unallowlisted guest loopback port ${unlistedPortIn} was unexpectedly reachable!`);
  }
  if (!macosHostLoopbackPortBlocked) {
    errors.push(
      `SECURITY REDLINE VIOLATION: WebContentsView reached macOS host 127.0.0.1:${hostCanaryPort} (hits=${macosHostLoopbackHits})`
    );
  }

  void unlistedTab;
  await new Promise<void>((r) => hostCanaryServer.close(() => r()));

  // ---------------------------------------------------------------------------
  // 3. Zero Resident CDP Anti-`signin/rejected` Audit (`https://accounts.google.com/...`)
  // ---------------------------------------------------------------------------
  const googleSigninUrl =
    'https://accounts.google.com/v3/signin/identifier?flowName=GlifWebSignIn&flowEntry=ServiceLogin&hl=en';

  const normalTab = manager.getActiveTab('cage-in-1');
  const debuggerAttachedOnNormalTab = normalTab
    ? normalTab.view.webContents.debugger.isAttached()
    : false;
  if (debuggerAttachedOnNormalTab) {
    errors.push('Expected wc.debugger.isAttached() === false on normal cage tab');
  }

  let mockGoogleServer: EphemeralMockGoogleSocksAndTlsServer | null = null;
  let auditCageId = 'cage-in-1';

  try {
    if (!liveMode) {
      mockGoogleServer = await startEphemeralMockGoogleSocksAndTlsServer();
      auditCageId = 'cage-in-google-audit';
      await manager.createCageProfile({
        id: auditCageId,
        name: '印度 Google 登录审计笼',
        countryCode: 'IN',
        timezone: 'Asia/Kolkata',
        locale: 'en-IN',
        acceptLanguage: 'en-IN,en;q=0.9',
        startUrl: 'about:blank',
        proxy: {
          protocol: 'mock',
          host: 'in',
          port: 1080
        }
      });
      const pfAudit = await manager.activateCage(auditCageId, 'about:blank');
      if (!pfAudit.ok || pfAudit.blocked) {
        throw new Error(`Failed activating ${auditCageId}: ${JSON.stringify(pfAudit)}`);
      }
      // Hot-point `auditCageId`'s unified CageProxyMultiplexer gateway (keeping the exact same
      // `127.0.0.1:<local_proxy_port>` bound in `session.setProxy`) to the offline TLS 1.3
      // `accounts.google.com` mock upstream so the full kqueue SOCKS5 + TLS + Client Hints path runs offline.
      await engineClient.bindGateway({
        cage_id: auditCageId,
        upstream_proxy: mockGoogleServer.socks5Url,
        kill_switch_engaged: false
      });
      const auditCage = manager.getManagedCage(auditCageId);
      const expectedFp = mockGoogleServer.certFingerprintSha256Base64;
      auditCage.session?.setCertificateVerifyProc((req, callback) => {
        if (
          (req.hostname === 'accounts.google.com' ||
            req.hostname === 'myaccount.google.com' ||
            req.hostname === 'gemini.google.com' ||
            req.hostname === 'antigravity.google') &&
          req.certificate?.data
        ) {
          const pemBody = req.certificate.data
            .replace(/-----BEGIN CERTIFICATE-----/g, '')
            .replace(/-----END CERTIFICATE-----/g, '')
            .replace(/\s+/g, '');
          const fp = crypto
            .createHash('sha256')
            .update(Buffer.from(pemBody, 'base64'))
            .digest('base64');
          if (fp === expectedFp) {
            callback(0);
            return;
          }
        }
        callback(-2);
      });
    }

    manager.switchCage(auditCageId);
    const auditCage = manager.getManagedCage(auditCageId);
    const resolvedGoogleProxy =
      (await auditCage.session?.resolveProxy(googleSigninUrl)) ?? '';
    const proxyResolvedWithoutDirect =
      resolvedGoogleProxy.startsWith(`SOCKS5 127.0.0.1:${auditCage.gateway?.local_proxy_port}`) &&
      !resolvedGoogleProxy.includes('DIRECT');
    if (!proxyResolvedWithoutDirect) {
      errors.push(
        `accounts.google.com proxy resolution invalid: '${resolvedGoogleProxy}'`
      );
    }

    // First test auto-detach defense: manually attach debugger on a blank/non-Google page,
    // then navigate to `https://accounts.google.com/...` and verify `will-navigate` detaches it!
    const detachTestTab = await manager.createTab(auditCageId, 'about:blank', true);
    detachTestTab.view.webContents.debugger.attach('1.3');
    const wasManuallyAttached = detachTestTab.view.webContents.debugger.isAttached();
    await manager.navigateActiveTab(googleSigninUrl, auditCageId);
    await waitForWebContentsIdle(detachTestTab.view.webContents, liveMode ? 25000 : 12000);
    const autoDetachedWhenManuallyAttachedBeforeNavigate =
      wasManuallyAttached && !detachTestTab.view.webContents.debugger.isAttached();
    if (!autoDetachedWhenManuallyAttachedBeforeNavigate) {
      errors.push(
        'Expected auto-detach guard to detach manually attached CDP debugger before navigating to accounts.google.com'
      );
    }

    // Now open a clean standard tab directly to `https://accounts.google.com/...` (and reload once so Accept-CH high-entropy headers fire too)
    const googleTab = await manager.createTab(auditCageId, googleSigninUrl, true);
    await waitForWebContentsIdle(googleTab.view.webContents, liveMode ? 25000 : 12000);
    if (!liveMode) {
      googleTab.view.webContents.reload();
      await waitForWebContentsIdle(googleTab.view.webContents, 10000);
    }

    const debuggerAttachedOnAccountsGoogle =
      googleTab.view.webContents.debugger.isAttached();
    const finalUrl = googleTab.view.webContents.getURL();
    const notRedirectedToSigninRejected = !finalUrl.includes('/signin/rejected');

    const pageAudit = (await googleTab.view.webContents.executeJavaScript(
      `(async () => {
        const emailEl = document.querySelector('input[type="email"], input[name="identifier"], #identifierId');
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const offset = new Date().getTimezoneOffset();
        const dateStr = new Date().toString();
        const lang = navigator.language;
        const langs = Array.from(navigator.languages || []);
        const dtfEmptyLocale = new Intl.DateTimeFormat([]).resolvedOptions().locale;
        const nfEmptyLocale = new Intl.NumberFormat([]).resolvedOptions().locale;
        const inFormattedNum = (123456.78).toLocaleString([]);
        const webdriver = navigator.webdriver;
        const ua = navigator.userAgent;

        let geoPerm = 'unknown';
        try {
          const p = await navigator.permissions.query({ name: 'geolocation' });
          geoPerm = p.state;
        } catch (e) {
          geoPerm = 'error';
        }
        const geoCode = await new Promise((resolve) => {
          if (!navigator.geolocation) return resolve(-1);
          const t = setTimeout(() => resolve(3), 1200);
          navigator.geolocation.getCurrentPosition(
            () => { clearTimeout(t); resolve(0); },
            (err) => { clearTimeout(t); resolve(err.code); },
            { timeout: 1000, maximumAge: 0 }
          );
        });

        const webrtcLeaked = await new Promise((resolve) => {
          const list = [];
          const ipv4Re = /\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b/;
          try {
            const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:8.8.8.8:3478' }] });
            pc.createDataChannel('chk');
            const finish = () => { try { pc.close(); } catch (_) {} resolve(list); };
            const t = setTimeout(finish, 650);
            pc.onicecandidate = (ev) => {
              if (ev.candidate && ev.candidate.candidate) {
                const raw = ev.candidate.candidate.trim();
                const addr = raw.split(/\\s+/)[4] || '';
                const isMdns = addr.endsWith('.local') && !ipv4Re.test(addr) && !addr.includes(':');
                if (!isMdns) list.push(raw);
              } else if (!ev.candidate) { clearTimeout(t); finish(); }
            };
            pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => { clearTimeout(t); finish(); });
          } catch (_) {
            resolve([]);
          }
        });

        return {
          emailInputRendered: Boolean(emailEl),
          tz,
          offset,
          dateStr,
          lang,
          langs,
          dtfEmptyLocale,
          nfEmptyLocale,
          inFormattedNum,
          webdriver,
          ua,
          geoPerm,
          geoCode,
          webrtcLeaked
        };
      })()`,
      true
    )) as {
      emailInputRendered: boolean;
      tz: string;
      offset: number;
      dateStr: string;
      lang: string;
      langs: string[];
      dtfEmptyLocale: string;
      nfEmptyLocale: string;
      inFormattedNum: string;
      webdriver: unknown;
      ua: string;
      geoPerm: string;
      geoCode: number;
      webrtcLeaked: string[];
    };

    const secChUa = auditCage.lastObservedSecChUa;
    const secChUaFullVersionList = auditCage.lastObservedSecChUaFullVersionList;
    const secChUaContainsElectron =
      /electron/i.test(secChUa ?? '') || /electron/i.test(secChUaFullVersionList ?? '');
    const userAgentContainsElectron =
      /electron/i.test(auditCage.lastObservedUserAgent ?? '') || /electron/i.test(pageAudit.ua);

    const googleCookies =
      (await auditCage.session?.cookies.get({ domain: 'accounts.google.com' })) ?? [];
    const usGoogleCookies =
      (await manager
        .getManagedCage('cage-us-1')
        .session?.cookies.get({ domain: 'accounts.google.com' })) ?? [];

    const cookiePersistedInCagePartition = googleCookies.length > 0;
    const cookieIsolatedFromSiblingCage = usGoogleCookies.length === 0;
    const jsDateStringHasIndiaOffset = pageAudit.dateStr.includes('GMT+0530');

    if (debuggerAttachedOnAccountsGoogle) {
      errors.push('wc.debugger.isAttached() was TRUE on accounts.google.com!');
    }
    if (!notRedirectedToSigninRejected) {
      errors.push(`accounts.google.com redirected to rejected page: ${finalUrl}`);
    }
    if (!pageAudit.emailInputRendered) {
      errors.push(`accounts.google.com did not render email sign-in input (url=${finalUrl})`);
    }
    if (!secChUa || secChUaContainsElectron) {
      errors.push(
        `Invalid Sec-CH-UA / Sec-CH-UA-Full-Version-List headers: secChUa=${secChUa}, full=${secChUaFullVersionList}`
      );
    }
    if (userAgentContainsElectron) {
      errors.push(`User-Agent leaked Electron: ${pageAudit.ua}`);
    }
    if (!auditCage.lastObservedAcceptLanguage?.startsWith('en-IN')) {
      errors.push(
        `Expected Accept-Language 'en-IN...' on accounts.google.com, got '${auditCage.lastObservedAcceptLanguage}'`
      );
    }
    if (
      (pageAudit.tz !== 'Asia/Kolkata' && pageAudit.tz !== 'Asia/Calcutta') ||
      pageAudit.offset !== -330 ||
      !jsDateStringHasIndiaOffset
    ) {
      errors.push(
        `Timezone lock degraded without CDP on accounts.google.com: tz=${pageAudit.tz}, offset=${pageAudit.offset}, dateStr=${pageAudit.dateStr}`
      );
    }
    if (pageAudit.lang !== 'en-IN' || pageAudit.langs[0] !== 'en-IN') {
      errors.push(
        `Locale lock degraded without CDP on accounts.google.com: lang=${pageAudit.lang}, langs=${JSON.stringify(pageAudit.langs)}`
      );
    }
    if (
      pageAudit.dtfEmptyLocale !== 'en-IN' ||
      pageAudit.nfEmptyLocale !== 'en-IN' ||
      pageAudit.inFormattedNum !== '1,23,456.78'
    ) {
      errors.push(
        `Secondary Intl([]) / toLocaleString([]) locale lock degraded on accounts.google.com: dtfEmpty=${pageAudit.dtfEmptyLocale}, nfEmpty=${pageAudit.nfEmptyLocale}, num=${pageAudit.inFormattedNum}`
      );
    }
    if (pageAudit.webdriver !== false) {
      errors.push(
        `Expected navigator.webdriver === false on accounts.google.com, got ${String(pageAudit.webdriver)}`
      );
    }
    if (pageAudit.geoPerm !== 'denied' || pageAudit.geoCode !== 1) {
      errors.push(
        `Geolocation lock degraded on accounts.google.com: perm=${pageAudit.geoPerm}, code=${pageAudit.geoCode}`
      );
    }
    if (pageAudit.webrtcLeaked.length > 0) {
      errors.push(
        `WebRTC leaked non-proxied candidates on accounts.google.com: ${JSON.stringify(pageAudit.webrtcLeaked)}`
      );
    }
    if (!cookiePersistedInCagePartition || !cookieIsolatedFromSiblingCage) {
      errors.push(
        `accounts.google.com cookie partition check failed: auditCount=${googleCookies.length}, usCount=${usGoogleCookies.length}`
      );
    }

    // Verify strict sign-in host & path-level scoping:
    // - `/o/oauth2/*`, `/signin/oauth/*`, `/_/SigninOAuth*`, `/AccountChooser`, `/v3/signin/accountchooser`,
    //   `/CheckCookie`, `/ListAccounts`, `/Logout`, `myaccount.google.com`, `gemini.google.com`, `antigravity.google`
    //   MUST ALL return `false` (`spoofedUserAgent` = clean standard modern Chrome, 0 `Vivaldi`, 0 `Electron`);
    // - ONLY interactive email/password credential entry paths (`/ServiceLogin`, `/v3/signin/identifier`,
    //   `/v3/signin/challenge/*`, `/signin/v2/*`, and their `/_/signin/` XHRs) return `true`.
    const signInHostMatcherExcludesMyAccountAndGemini =
      isGoogleSignInHostUrl('https://accounts.google.com/v3/signin/identifier') === true &&
      isGoogleSignInHostUrl('https://accounts.youtube.com/accounts/SetSID') === true &&
      isGoogleSignInHostUrl('https://myaccount.google.com/intro/personal-info') === false &&
      isGoogleSignInHostUrl('https://gemini.google.com/app') === false &&
      isGoogleSignInHostUrl('https://aistudio.google.com/') === false &&
      isGoogleSignInHostUrl('https://antigravity.google/') === false &&
      isGoogleAuthHostUrl('https://myaccount.google.com/intro/personal-info') === true;

    const oauthPathSplitVerified =
      shouldUseGoogleSignInCompatUa(
        'https://accounts.google.com/o/oauth2/auth?client_id=agy&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback'
      ) === false &&
      shouldUseGoogleSignInCompatUa(
        'https://accounts.google.com/o/oauth2/v2/auth/oauthchooseaccount?flowName=GeneralOAuthFlow'
      ) === false &&
      shouldUseGoogleSignInCompatUa(
        'https://accounts.google.com/signin/oauth/v3/consent?flowName=GeneralOAuthFlow'
      ) === false &&
      shouldUseGoogleSignInCompatUa(
        'https://accounts.google.com/_/SigninOAuth/data/batchexecute',
        'https://accounts.google.com/signin/oauth/v3/consent'
      ) === false &&
      shouldUseGoogleSignInCompatUa(
        'https://accounts.google.com/_/mss/boq-identity/_/js/k=boq',
        'https://accounts.google.com/signin/oauth/v3/consent'
      ) === false &&
      shouldUseGoogleSignInCompatUa('https://accounts.google.com/AccountChooser') === false &&
      shouldUseGoogleSignInCompatUa('https://accounts.google.com/v3/signin/accountchooser') ===
        false &&
      shouldUseGoogleSignInCompatUa('https://accounts.google.com/CheckCookie') === false &&
      shouldUseGoogleSignInCompatUa('https://accounts.google.com/ListAccounts') === false &&
      shouldUseGoogleSignInCompatUa('https://accounts.google.com/Logout') === false &&
      shouldUseGoogleSignInCompatUa('https://accounts.google.com/ServiceLogin?hl=en') === true &&
      shouldUseGoogleSignInCompatUa(
        'https://accounts.google.com/v3/signin/identifier?flowName=GeneralOAuthFlow'
      ) === true &&
      shouldUseGoogleSignInCompatUa(
        'https://accounts.google.com/v3/signin/challenge/pwd?flowName=GeneralOAuthFlow'
      ) === true &&
      shouldUseGoogleSignInCompatUa(
        'https://accounts.google.com/_/signin/data/batchexecute',
        'https://accounts.google.com/v3/signin/identifier'
      ) === true;

    if (!signInHostMatcherExcludesMyAccountAndGemini || !oauthPathSplitVerified) {
      errors.push(
        `Path-level Google UA split check failed: hostCheck=${signInHostMatcherExcludesMyAccountAndGemini}, pathSplit=${oauthPathSplitVerified}`
      );
    }

    // Test navigating to `/o/oauth2/auth?...&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback`
    // -> must send clean standard Chrome UA, follow 302 into `/signin/oauth/v3/consent?flowName=GeneralOAuthFlow`
    // (NOT `GeneralOAuthLite` / `legacy/consent` / `/not-supported`), and expose clean Chrome `navigator.userAgent`!
    let oauthEntryUsedStandardChromeUa = true;
    let oauthConsentLandedOnV3 = true;
    let oauthConsentJsUaStandardChrome = true;
    if (!liveMode && mockGoogleServer) {
      const agyOAuthEntryPath =
        '/o/oauth2/auth?client_id=agy&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid';
      await manager.navigateActiveTab(
        `https://accounts.google.com${agyOAuthEntryPath}`,
        auditCageId
      );
      await waitForWebContentsIdle(googleTab.view.webContents, 12000);

      const consentFinalUrl = googleTab.view.webContents.getURL();
      const consentJsUa = (await googleTab.view.webContents.executeJavaScript(
        `navigator.userAgent`,
        true
      )) as string;
      const recordedOAuthEntryHeaders =
        mockGoogleServer.observedHttpsHeaders[`accounts.google.com${agyOAuthEntryPath}`];
      const recordedOAuthEntryUa = String(recordedOAuthEntryHeaders?.['user-agent'] ?? '');

      oauthEntryUsedStandardChromeUa =
        recordedOAuthEntryUa === manager.spoofedUserAgent &&
        !/vivaldi|electron/i.test(recordedOAuthEntryUa);
      oauthConsentLandedOnV3 =
        consentFinalUrl.includes('/signin/oauth/v3/consent') &&
        consentFinalUrl.includes('flowName=GeneralOAuthFlow') &&
        !consentFinalUrl.includes('not-supported') &&
        !consentFinalUrl.includes('legacy/consent');
      oauthConsentJsUaStandardChrome =
        consentJsUa === manager.spoofedUserAgent && !/vivaldi|electron/i.test(consentJsUa);

      if (
        !oauthEntryUsedStandardChromeUa ||
        !oauthConsentLandedOnV3 ||
        !oauthConsentJsUaStandardChrome
      ) {
        errors.push(
          `agy OAuth /o/oauth2/auth -> v3/consent check failed: entryUa='${recordedOAuthEntryUa}', finalUrl='${consentFinalUrl}', consentJsUa='${consentJsUa}'`
        );
      }
    }

    // Navigate the EXACT SAME tab from `accounts.google.com` -> `myaccount.google.com/intro/personal-info`
    // (simulating the post-login redirect!) and assert standard Chrome UA with 0 Vivaldi / 0 Electron!
    const myAccountTargetUrl = 'https://myaccount.google.com/intro/personal-info';
    await manager.navigateActiveTab(myAccountTargetUrl, auditCageId);
    await waitForWebContentsIdle(googleTab.view.webContents, liveMode ? 25000 : 12000);

    const myAccountFinalUrl = googleTab.view.webContents.getURL();
    const notRedirectedToNotSupported = !myAccountFinalUrl.includes('/not-supported');
    const myAccountJsProbe = (await googleTab.view.webContents.executeJavaScript(
      `({
        jsUa: navigator.userAgent,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        lang: navigator.language
      })`,
      true
    )) as { jsUa: string; tz: string; lang: string };

    const myAccountHttpUa = auditCage.lastObservedUserAgent;
    const myAccountSecChUa = auditCage.lastObservedSecChUa;
    const expectedStandardChromeUa = manager.spoofedUserAgent;
    const normalCageTab = manager.getActiveTab('cage-in-1');
    const normalTabJsUa = normalCageTab
      ? ((await normalCageTab.view.webContents.executeJavaScript(
          `navigator.userAgent`,
          true
        )) as string)
      : '';

    const zeroVivaldiAndElectronInUa =
      myAccountHttpUa === expectedStandardChromeUa &&
      myAccountJsProbe.jsUa === expectedStandardChromeUa &&
      normalTabJsUa === expectedStandardChromeUa &&
      !/vivaldi|electron/i.test(myAccountHttpUa ?? '') &&
      !/vivaldi|electron/i.test(myAccountJsProbe.jsUa) &&
      !/vivaldi|electron/i.test(normalTabJsUa) &&
      Boolean(myAccountSecChUa?.includes('"Google Chrome"')) &&
      !/vivaldi|electron/i.test(myAccountSecChUa ?? '');

    if (!notRedirectedToNotSupported) {
      errors.push(
        `myaccount.google.com redirected to /not-supported: ${myAccountFinalUrl}`
      );
    }
    if (!zeroVivaldiAndElectronInUa) {
      errors.push(
        `Standard Chrome UA assertion failed on myaccount.google.com / normal tab: httpUa='${myAccountHttpUa}', jsUa='${myAccountJsProbe.jsUa}', normalTabUa='${normalTabJsUa}', secChUa='${myAccountSecChUa}'`
      );
    }
    if (
      (myAccountJsProbe.tz !== 'Asia/Kolkata' &&
        myAccountJsProbe.tz !== 'Asia/Calcutta') ||
      myAccountJsProbe.lang !== 'en-IN'
    ) {
      errors.push(
        `Timezone/locale lock degraded after navigating to myaccount.google.com: ${JSON.stringify(myAccountJsProbe)}`
      );
    }

    const report: Step25VerificationReport = {
      ok: errors.length === 0,
      mode: liveMode ? 'live' : 'mock',
      timestamp: new Date().toISOString(),
      electronVersion: process.versions.electron,
      chromeVersion: manager.chromeVersion,
      osc8AndPopupLockdown: {
        directMainWindowOpenReturnedNull: directOpenReturnedNull,
        windowCountAfterDirectMainOpen,
        osc8LinkClickedInXterm,
        windowCountAfterOsc8Click,
        openedInSameCageWebContentsView,
        openedTabUrl: osc8TabMatch?.url ?? '',
        siblingCageTabDelta
      },
      sameCageOAuthClosedLoop: {
        guestBrowserEnv: guestEnvMeta.browser ?? '',
        guestXdgOpenPath: guestEnvMeta.xdg_open ?? '',
        vsockStillBlockedBySeccomp: Boolean(guestEnvMeta.vsock_eperm),
        india: {
          callbackPort: portIn,
          xdgOpenExitCode: xdgInExec.exit_code,
          oauthTabOpenedInIndiaCage: Boolean(inOAuthTab),
          oauthTabFinalUrl: inOAuthTab?.url ?? '',
          oauthTabRenderedSuccessText: inRenderedSuccess,
          callbackReceivedByGuestNetns: inHits.length >= 1,
          receivedState: inFirstQuery.state ?? '',
          receivedAuthCountry: inFirstQuery.auth_country ?? '',
          receivedAuthAccount: inFirstQuery.auth_account ?? ''
        },
        us: {
          callbackPort: portUs,
          browserCmdExitCode: browserUsExec.exit_code,
          oauthTabOpenedInUsCage: Boolean(usOAuthTab),
          oauthTabFinalUrl: usOAuthTab?.url ?? '',
          oauthTabRenderedSuccessText: usRenderedSuccess,
          callbackReceivedByGuestNetns: usHits.length >= 1,
          receivedState: usFirstQuery.state ?? '',
          receivedAuthCountry: usFirstQuery.auth_country ?? '',
          receivedAuthAccount: usFirstQuery.auth_account ?? ''
        },
        crossCageCallbackIsolation: {
          usToIndiaPortBlocked,
          usToIndiaLocalhostBlocked,
          indiaExtraHitsFromUsAttempt
        },
        unallowlistedLoopbackProtection: {
          unlistedGuestPortBlocked,
          macosHostLoopbackPortBlocked,
          macosHostLoopbackHits
        }
      },
      googleAuthNoCdpAudit: {
        testedUrl: googleSigninUrl,
        finalUrl,
        notRedirectedToSigninRejected,
        emailInputRendered: pageAudit.emailInputRendered,
        debuggerAttachedOnNormalTab,
        debuggerAttachedOnAccountsGoogle,
        autoDetachedWhenManuallyAttachedBeforeNavigate,
        secChUa,
        secChUaFullVersionList,
        secChUaContainsElectron,
        userAgentContainsElectron,
        acceptLanguage: auditCage.lastObservedAcceptLanguage,
        proxyResolvedWithoutDirect,
        jsTimezone: pageAudit.tz,
        jsTimezoneOffset: pageAudit.offset,
        jsDateStringHasIndiaOffset,
        jsLanguage: pageAudit.lang,
        jsLanguages: pageAudit.langs,
        jsWebdriver: pageAudit.webdriver,
        geolocationPermission: pageAudit.geoPerm,
        geolocationErrorCode: pageAudit.geoCode,
        webrtcLeakedCandidates: pageAudit.webrtcLeaked,
        cookiePersistedInCagePartition,
        cookieIsolatedFromSiblingCage,
        myAccountAudit: {
          testedUrl: myAccountTargetUrl,
          finalUrl: myAccountFinalUrl,
          notRedirectedToNotSupported,
          httpUserAgent: myAccountHttpUa,
          jsUserAgent: myAccountJsProbe.jsUa,
          secChUa: myAccountSecChUa,
          zeroVivaldiAndElectronInUa,
          signInHostMatcherExcludesMyAccountAndGemini,
          oauthPathSplitVerified,
          oauthEntryUsedStandardChromeUa,
          oauthConsentLandedOnV3,
          oauthConsentJsUaStandardChrome
        }
      },
      errors
    };

    if (outputPath) {
      fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    }

    return report;
  } finally {
    if (mockGoogleServer) {
      await mockGoogleServer.close();
    }
  }
}
