import type { BrowserWindow, WebContents } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  isValidIanaTimezone,
  REGION_PRESETS
} from '../shared/regionPresets';
import {
  MOCK_INSPECT_URL,
  MOCK_JSON_URL,
  type PreflightResult
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import type { KeychainSecretStore } from './keychainSecretStore';

export interface Step14VerificationReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  electronVersion: string;
  chromeVersion: string;
  arch: string;
  daemonPid: number | null;
  socketPath: string;
  socketMode: string | null;
  userDataDir: string;
  keychainService: string;
  presetsAudit: {
    presetCodes: string[];
    allRequiredCountriesPresent: boolean;
    usFineTunedTimezoneSupported: boolean;
  };
  crudAndKeychain: {
    profilesFilePath: string;
    createdCount: number;
    dtoRedactedVerified: boolean;
    reloadedFromDiskVerified: boolean;
    specialPasswordRoundtripMatch: boolean;
    deletedProfileRemovedFromDisk: boolean;
    deletedProfileRemovedFromKeychain: boolean;
    plaintextOccurrencesInUserData: number;
    plaintextOccurrencesInDaemonLogs: number;
    scannedFileCount: number;
  };
  countryMismatchBreaker: {
    preflight: PreflightResult;
    blocked: boolean;
    code: string;
    expectedCountry: string;
    actualCountry: string | null;
    exitIp: string | null;
    asn: string | null;
    mountedViewIsNull: boolean;
    windowChildViewCount: number;
    cageTabCount: number;
    rendererCircuitBreakerVisible: boolean;
    rendererDomCode: string | null;
    targetBusinessRequestsDelta: number;
    preflightProbeRequestsDelta: number;
  };
  unreachableBreaker: {
    preflight: PreflightResult;
    blocked: boolean;
    code: string;
    rendererDomCode: string | null;
    mountedViewIsNull: boolean;
    directEscapeHits: number;
  };
  authFailedBreaker: {
    preflight: PreflightResult;
    blocked: boolean;
    code: string;
  };
  externalProxyUnderMockDaemon: {
    isMockFlag: boolean | undefined;
    rfc1929KeychainAuthVerified: boolean;
    observedConnectTargets: string[];
    neverProbedWhoamiMock: boolean;
    resolvedDefaultHomeUrl: string;
    rendererModeBadgeForRealCage: string | null;
    rendererModeBadgeForMockCage: string | null;
  };
  greenLightRecovery: {
    indiaPreflight: PreflightResult;
    indiaMountedViewOk: boolean;
    indiaCircuitBreakerCleared: boolean;
    indiaTelemetry: {
      ip: string | null;
      country: string | null;
      timezone: string;
      timezoneOffsetMinutes: number;
      language: string;
      geolocationErrorCode: number;
      webrtcLeakCount: number;
    };
    usEastPreflight: PreflightResult;
    usEastTelemetry: {
      ip: string | null;
      country: string | null;
      timezone: string;
      language: string;
    };
  };
  errors: string[];
}

function scanDirectoryForSecret(
  rootDir: string,
  needles: string[]
): { scannedFileCount: number; occurrences: number; matchedFiles: string[] } {
  let scannedFileCount = 0;
  let occurrences = 0;
  const matchedFiles: string[] = [];
  const validNeedles = needles.filter((n) => n.length > 0).map((n) => Buffer.from(n, 'utf8'));

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) {
      return;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        scannedFileCount += 1;
        let buf: Buffer;
        try {
          buf = fs.readFileSync(fullPath);
        } catch {
          continue;
        }
        let fileMatches = 0;
        for (const needle of validNeedles) {
          let offset = 0;
          while (offset <= buf.length - needle.length) {
            const idx = buf.indexOf(needle, offset);
            if (idx === -1) {
              break;
            }
            fileMatches += 1;
            offset = idx + needle.length;
          }
        }
        if (fileMatches > 0) {
          occurrences += fileMatches;
          matchedFiles.push(fullPath);
        }
      }
    }
  };

  walk(rootDir);
  return { scannedFileCount, occurrences, matchedFiles };
}

async function allocateClosedPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed obtaining ephemeral TCP port'));
        return;
      }
      const port = addr.port;
      srv.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve(port);
        }
      });
    });
  });
}

async function waitForJsonFile<T>(filePath: string, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      try {
        const txt = fs.readFileSync(filePath, 'utf8').trim();
        if (txt) {
          return JSON.parse(txt) as T;
        }
      } catch {
        // Retry if file write is mid-flush
      }
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for worker state file ${filePath}`);
}

async function startRejectingAuthSocksServer(): Promise<{
  port: number;
  close: () => Promise<void>;
}> {
  const readyFile = path.join(
    os.tmpdir(),
    `gulu-auth-ready-${process.pid}-${crypto.randomBytes(4).toString('hex')}.json`
  );
  const pyCode = `
import json, socket, sys, threading
ready_file = sys.argv[1]
srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", 0))
srv.listen(16)
with open(ready_file + ".tmp", "w") as f:
    json.dump({"port": srv.getsockname()[1]}, f)
import os
os.replace(ready_file + ".tmp", ready_file)

def handle(conn):
    try:
        data = conn.recv(256)
        if len(data) >= 2 and data[0] == 0x05:
            conn.sendall(b"\\x05\\x02")
            _ = conn.recv(512)
            conn.sendall(b"\\x01\\x01")
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except Exception:
            pass

while True:
    c, _ = srv.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
`;
  const child = spawn('/usr/bin/python3', ['-u', '-c', pyCode, readyFile], {
    stdio: 'ignore'
  });
  const { port } = await waitForJsonFile<{ port: number }>(readyFile);
  return {
    port,
    close: async () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      try {
        fs.rmSync(readyFile, { force: true });
      } catch {
        // Ignore
      }
    }
  };
}

async function startExternalProxySpySocksServer(
  expectedUser: string,
  expectedPass: string
): Promise<{
  port: number;
  didVerifyCredentials: () => boolean;
  getObservedTargets: () => string[];
  close: () => Promise<void>;
}> {
  const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const readyFile = path.join(os.tmpdir(), `gulu-spy-ready-${tag}.json`);
  const stateFile = path.join(os.tmpdir(), `gulu-spy-state-${tag}.json`);
  fs.writeFileSync(
    stateFile,
    JSON.stringify({ verifiedCreds: false, observedTargets: [] }),
    { mode: 0o600 }
  );

  // Note: Pass expected password via hex on stdin (never via argv or disk!) so `ps` and files remain 0-plaintext.
  const pyCode = `
import json, os, socket, struct, sys, threading

ready_file = sys.argv[1]
state_file = sys.argv[2]
expected_user = sys.argv[3]
expected_pass = bytes.fromhex(sys.stdin.readline().strip()).decode("utf-8")

lock = threading.Lock()
verified_creds = False
observed_targets = []

def flush_state():
    tmp = state_file + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"verifiedCreds": verified_creds, "observedTargets": observed_targets}, f)
    os.replace(tmp, state_file)

def recv_exact(conn, n):
    buf = b""
    while len(buf) < n:
        chunk = conn.recv(n - len(buf))
        if not chunk:
            raise EOFError()
        buf += chunk
    return buf

def handle(conn):
    global verified_creds
    try:
        hdr = recv_exact(conn, 2)
        if hdr[0] != 0x05:
            return
        _ = recv_exact(conn, hdr[1])
        conn.sendall(b"\\x05\\x02")

        ah = recv_exact(conn, 2)
        ulen = ah[1]
        user = recv_exact(conn, ulen).decode("utf-8", "replace")
        plen = recv_exact(conn, 1)[0]
        pw = recv_exact(conn, plen).decode("utf-8", "replace")
        if user != expected_user or pw != expected_pass:
            conn.sendall(b"\\x01\\x01")
            return
        with lock:
            verified_creds = True
            flush_state()
        conn.sendall(b"\\x01\\x00")

        ch = recv_exact(conn, 4)
        atyp = ch[3]
        if atyp == 0x03:
            dlen = recv_exact(conn, 1)[0]
            host = recv_exact(conn, dlen).decode("utf-8", "replace")
            port = struct.unpack("!H", recv_exact(conn, 2))[0]
        elif atyp == 0x01:
            ipb = recv_exact(conn, 4)
            host = ".".join(str(b) for b in ipb)
            port = struct.unpack("!H", recv_exact(conn, 2))[0]
        else:
            return
        with lock:
            observed_targets.append(f"{host}:{port}")
            flush_state()
        conn.sendall(b"\\x05\\x05\\x00\\x01\\x00\\x00\\x00\\x00\\x00\\x00")
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except Exception:
            pass

srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", 0))
srv.listen(16)
with open(ready_file + ".tmp", "w") as f:
    json.dump({"port": srv.getsockname()[1]}, f)
os.replace(ready_file + ".tmp", ready_file)

while True:
    c, _ = srv.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
`;

  const child = spawn('/usr/bin/python3', ['-u', '-c', pyCode, readyFile, stateFile, expectedUser], {
    stdio: ['pipe', 'ignore', 'ignore']
  });
  child.stdin.write(Buffer.from(expectedPass, 'utf8').toString('hex') + '\n');
  child.stdin.end();

  const { port } = await waitForJsonFile<{ port: number }>(readyFile);

  const readCurrentState = (): { verifiedCreds: boolean; observedTargets: string[] } => {
    try {
      return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    } catch {
      return { verifiedCreds: false, observedTargets: [] };
    }
  };

  return {
    port,
    didVerifyCredentials: () => readCurrentState().verifiedCreds,
    getObservedTargets: () => readCurrentState().observedTargets,
    close: async () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      try {
        fs.rmSync(readyFile, { force: true });
        fs.rmSync(stateFile, { force: true });
      } catch {
        // Ignore
      }
    }
  };
}

async function startSentinelHttpServer(): Promise<{
  port: number;
  getHits: () => number;
  close: () => Promise<void>;
}> {
  let hits = 0;
  const srv = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('LEAKED_DIRECT_TARGET_HIT');
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed binding sentinel HTTP server'));
        return;
      }
      resolve({
        port: addr.port,
        getHits: () => hits,
        close: () =>
          new Promise<void>((res) => {
            srv.close(() => res());
          })
      });
    });
  });
}

async function waitForTabLoaded(wc: WebContents, timeoutMs = 15000): Promise<void> {
  if (!wc.isLoadingMainFrame() && wc.getURL() && wc.getURL() !== 'about:blank') {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for WebContents load (${wc.getURL()})`));
    }, timeoutMs);

    const onStop = () => {
      cleanup();
      resolve();
    };
    const onFail = (
      _ev: Electron.Event,
      code: number,
      desc: string,
      url: string,
      isMainFrame: boolean
    ) => {
      if (!isMainFrame || code === -3) {
        return;
      }
      cleanup();
      reject(new Error(`Navigation failed for ${url}: ${desc} (${code})`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      wc.removeListener('did-stop-loading', onStop);
      wc.removeListener('did-fail-load', onFail);
    };

    wc.on('did-stop-loading', onStop);
    wc.on('did-fail-load', onFail);
    if (!wc.isLoadingMainFrame() && wc.getURL() && wc.getURL() !== 'about:blank') {
      cleanup();
      resolve();
    }
  });
}

async function probeLoadedWebContents(
  wc: WebContents,
  probeJsonUrl: string
): Promise<{
  ip: string | null;
  country: string | null;
  timezone: string;
  timezoneOffsetMinutes: number;
  language: string;
  geolocationErrorCode: number;
  webrtcLeakCount: number;
}> {
  const script = `(async () => {
    let ip = null;
    let country = null;
    try {
      const r = await fetch(${JSON.stringify(probeJsonUrl)}, { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        ip = d.ip || null;
        country = d.country || d.country_code || null;
      }
    } catch (_) {}

    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timezoneOffsetMinutes = new Date().getTimezoneOffset();
    const language = navigator.language;

    const geolocationErrorCode = await new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(-1);
      const t = setTimeout(() => resolve(3), 1200);
      navigator.geolocation.getCurrentPosition(
        () => { clearTimeout(t); resolve(0); },
        (err) => { clearTimeout(t); resolve(err.code); },
        { timeout: 1000, maximumAge: 0 }
      );
    });

    const webrtcLeakCount = await new Promise((resolve) => {
      const leaked = [];
      const ipv4Re = /\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b/;
      try {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:8.8.8.8:3478' }] });
        pc.createDataChannel('check');
        const finish = () => { try { pc.close(); } catch (_) {} resolve(leaked.length); };
        const t = setTimeout(finish, 650);
        pc.onicecandidate = (ev) => {
          if (ev.candidate && ev.candidate.candidate) {
            const parts = ev.candidate.candidate.trim().split(/\\s+/);
            const addr = parts.length > 4 ? parts[4] : '';
            const isMdns = addr.endsWith('.local') && !ipv4Re.test(addr) && !addr.includes(':');
            if (!isMdns) leaked.push(ev.candidate.candidate);
          } else if (!ev.candidate) {
            clearTimeout(t);
            finish();
          }
        };
        pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => { clearTimeout(t); finish(); });
      } catch (_) {
        resolve(0);
      }
    });

    return {
      ip,
      country,
      timezone,
      timezoneOffsetMinutes,
      language,
      geolocationErrorCode,
      webrtcLeakCount
    };
  })()`;

  return wc.executeJavaScript(script, true);
}

async function inspectRendererCircuitBreakerDom(mainWindow: BrowserWindow): Promise<{
  visible: boolean;
  code: string | null;
  expectedText: string | null;
  actualText: string | null;
  ipText: string | null;
  hasEditBtn: boolean;
  hasRetryBtn: boolean;
  hudText: string | null;
  modeBadgeText: string | null;
}> {
  // Allow React state broadcast + render frame to settle
  await new Promise((r) => setTimeout(r, 80));
  return mainWindow.webContents.executeJavaScript(
    `(() => {
      const cb = document.querySelector('[data-testid="preflight-circuit-breaker"]');
      const codeEl = document.querySelector('[data-testid="cb-error-code"]');
      const expEl = document.querySelector('[data-testid="cb-expected-country"]');
      const actEl = document.querySelector('[data-testid="cb-actual-country"]');
      const ipEl = document.querySelector('[data-testid="cb-exit-ip"]');
      const editBtn = document.querySelector('[data-testid="circuit-breaker-edit-btn"]');
      const retryBtn = document.querySelector('[data-testid="circuit-breaker-retry-btn"]');
      const hudEl = document.querySelector('[data-testid="region-lock-hud"]');
      const badgeEl = document.querySelector('[data-testid="active-cage-mode-badge"]');
      return {
        visible: Boolean(cb),
        code: codeEl ? codeEl.textContent : null,
        expectedText: expEl ? expEl.textContent : null,
        actualText: actEl ? actEl.textContent : null,
        ipText: ipEl ? ipEl.textContent : null,
        hasEditBtn: Boolean(editBtn),
        hasRetryBtn: Boolean(retryBtn),
        hudText: hudEl ? hudEl.textContent : null,
        modeBadgeText: badgeEl ? badgeEl.textContent : null
      };
    })()`,
    true
  );
}

export async function runStep14Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  keychainStore: KeychainSecretStore;
  userDataDir: string;
  outputPath?: string;
}): Promise<Step14VerificationReport> {
  const {
    mainWindow,
    engineClient,
    manager,
    profileStore,
    keychainStore,
    userDataDir,
    outputPath
  } = params;

  const errors: string[] = [];
  const liveMode = manager.liveMode;
  const specialSecret = `Gulu!P@ss#2026$%^&*()_+-='"\\/<>?|~🇮🇳`;
  const secretNeedles = [
    specialSecret,
    encodeURIComponent(specialSecret),
    Buffer.from(specialSecret, 'utf8').toString('hex')
  ];

  const sentinel = await startSentinelHttpServer();
  const authRejectServer = await startRejectingAuthSocksServer();
  const externalSpyServer = await startExternalProxySpySocksServer(
    'sg_live_user',
    specialSecret
  );

  try {
    // =========================================================================
    // 1. Region Presets Audit (IN, US, JP, SG, TR, TW, GB + Timezone Fine-tune)
    // =========================================================================
    const requiredCountries = ['IN', 'US', 'JP', 'SG', 'TR', 'TW', 'GB'];
    const presetCodes = REGION_PRESETS.map((p) => p.countryCode);
    const allRequiredCountriesPresent = requiredCountries.every((c) => presetCodes.includes(c));
    if (!allRequiredCountriesPresent) {
      errors.push(
        `Missing required region presets: expected ${requiredCountries.join(',')}, got ${presetCodes.join(',')}`
      );
    }
    const usPreset = REGION_PRESETS.find((p) => p.countryCode === 'US');
    const usFineTunedTimezoneSupported =
      Boolean(usPreset?.timezoneOptions.includes('America/New_York')) &&
      isValidIanaTimezone('America/New_York');
    if (!usFineTunedTimezoneSupported) {
      errors.push('US preset failed to support fine-tuned timezone America/New_York');
    }

    // =========================================================================
    // 2. CageProfileStore CRUD + Keychain 0-Plaintext Persistence & Delete Audit
    // =========================================================================
    const initialStatus = await engineClient.getStatus(false);
    const mockInUrl = initialStatus.mock_proxies.cage_a_proxy_url ?? 'socks5://127.0.0.1:1080';
    const mockUsUrl = initialStatus.mock_proxies.cage_b_proxy_url ?? 'socks5://127.0.0.1:1081';
    const inMockPort = Number(new URL(mockInUrl).port);
    const usMockPort = Number(new URL(mockUsUrl).port);

    // Clear initial seeded cages first so we test full lifecycle cleanly
    for (const seededId of [...manager.getCageOrder()]) {
      await manager.deleteCageProfile(seededId, { autoActivateNext: false });
    }

    const indiaMisconfiguredProxyInput = liveMode
      ? { proxyUrl: process.env.CAGE_B_PROXY!.trim() }
      : {
          protocol: 'socks5' as const,
          host: '127.0.0.1',
          port: usMockPort
        };

    const usValidProxyInput = liveMode
      ? { proxyUrl: process.env.CAGE_B_PROXY!.trim() }
      : {
          protocol: 'socks5' as const,
          host: '127.0.0.1',
          port: usMockPort
        };

    const sgExternalLiveProxyInput = {
      protocol: 'socks5' as const,
      host: '127.0.0.1',
      port: externalSpyServer.port,
      username: 'sg_live_user',
      password: specialSecret
    };

    const jpTempProxyInput = {
      protocol: 'socks5' as const,
      host: '127.0.0.1',
      port: externalSpyServer.port,
      username: 'jp_temp_user',
      password: specialSecret
    };

    const createdIn = await manager.createCageProfile({
      id: 'cage-in-verify',
      name: '🇮🇳 印度笼子',
      countryCode: 'IN',
      proxy: indiaMisconfiguredProxyInput
    });
    const createdUs = await manager.createCageProfile({
      id: 'cage-us-verify',
      name: '🇺🇸 美区笼子',
      countryCode: 'US',
      timezone: 'America/New_York',
      proxy: usValidProxyInput
    });
    const createdSg = await manager.createCageProfile({
      id: 'cage-sg-live-proxy',
      name: '🇸🇬 新加坡真实代理笼',
      countryCode: 'SG',
      // Deliberately pass whoami.cage.test to verify real-proxy cages auto-upgrade home URL to gemini.google.com!
      startUrl: MOCK_INSPECT_URL,
      proxy: sgExternalLiveProxyInput
    });
    const createdJp = await manager.createCageProfile({
      id: 'cage-jp-delete-me',
      name: '🇯🇵 日本测试笼',
      countryCode: 'JP',
      proxy: jpTempProxyInput
    });

    const listedAfterCreate = profileStore.listProfiles();
    const dtoSerialized = JSON.stringify([
      createdIn,
      createdUs,
      createdSg,
      createdJp,
      listedAfterCreate
    ]);
    const dtoRedactedVerified =
      createdSg.hasProxyPassword === true &&
      createdJp.hasProxyPassword === true &&
      createdSg.redactedProxyUrl.includes('***') &&
      !dtoSerialized.includes(specialSecret);
    if (!dtoRedactedVerified) {
      errors.push('CageProfileDTO failed password redaction or leaked secret in DTO');
    }

    if (
      createdIn.timezone !== 'Asia/Kolkata' ||
      createdIn.locale !== 'en-IN' ||
      createdUs.timezone !== 'America/New_York' ||
      createdSg.timezone !== 'Asia/Singapore' ||
      createdJp.timezone !== 'Asia/Tokyo' ||
      createdJp.locale !== 'ja-JP'
    ) {
      errors.push(
        `Preset auto-fill / timezone fine-tuning mismatch: IN=${createdIn.timezone}, US=${createdUs.timezone}, SG=${createdSg.timezone}, JP=${createdJp.timezone}`
      );
    }

    // Restart a fresh CageProfileStore instance against the same userDataDir + Keychain
    const restartedStore = new CageProfileStore({
      userDataDir,
      keychainStore
    });
    const reloadedProfiles = await restartedStore.initialize({ liveMode });
    const reloadedIn = reloadedProfiles.find((p) => p.id === 'cage-in-verify');
    const reloadedUs = reloadedProfiles.find((p) => p.id === 'cage-us-verify');
    const reloadedSg = reloadedProfiles.find((p) => p.id === 'cage-sg-live-proxy');
    const reloadedFromDiskVerified =
      reloadedProfiles.length === 4 &&
      reloadedIn?.countryCode === 'IN' &&
      reloadedSg?.hasProxyPassword === true &&
      reloadedUs?.timezone === 'America/New_York';
    if (!reloadedFromDiskVerified) {
      errors.push('Restarted CageProfileStore failed to recover persisted profiles from profiles.json');
    }

    const recoveredPassword = await keychainStore.getProxyPassword('cage-sg-live-proxy');
    const specialPasswordRoundtripMatch = recoveredPassword === specialSecret;
    if (!specialPasswordRoundtripMatch) {
      errors.push('macOS Keychain special-character password roundtrip did not match original secret');
    }

    // Delete temporary cage and verify both disk and Keychain entries are purged
    await manager.deleteCageProfile('cage-jp-delete-me');
    const diskRawAfterDelete = fs.readFileSync(profileStore.profilesFilePath, 'utf8');
    const deletedProfileRemovedFromDisk = !diskRawAfterDelete.includes('cage-jp-delete-me');
    const deletedProfileRemovedFromKeychain =
      !(await keychainStore.hasProxyPassword('cage-jp-delete-me')) &&
      (await keychainStore.getProxyPassword('cage-jp-delete-me')) === null;

    if (!deletedProfileRemovedFromDisk) {
      errors.push('Deleted profile still present in profiles.json');
    }
    if (!deletedProfileRemovedFromKeychain) {
      errors.push('Deleted profile Keychain generic-password entry was NOT removed');
    }

    // =========================================================================
    // 2.5 Regression Assertion: External Non-Mock Proxy under `--mock-proxies`
    //     MUST use `isMock = false` (live GeoIP, real start URL, LIVE PROXY UI badge)
    // =========================================================================
    manager.switchCage('cage-sg-live-proxy');
    const sgDomBeforeProbe = await inspectRendererCircuitBreakerDom(mainWindow);
    const rendererModeBadgeForRealCage = sgDomBeforeProbe.modeBadgeText;
    if (!rendererModeBadgeForRealCage?.startsWith('LIVE PROXY')) {
      errors.push(
        `Expected topbar mode badge 'LIVE PROXY...' for real external proxy cage, got '${rendererModeBadgeForRealCage}'`
      );
    }

    const extPreflight = await manager.testDraftProxyPreflight({
      cageId: 'cage-sg-live-proxy',
      expectedCountry: 'SG',
      proxy: {
        protocol: 'socks5',
        host: '127.0.0.1',
        port: externalSpyServer.port,
        username: 'sg_live_user'
      }
    });
    const observedConnectTargets = externalSpyServer.getObservedTargets();
    const rfc1929KeychainAuthVerified = externalSpyServer.didVerifyCredentials();
    const neverProbedWhoamiMock =
      observedConnectTargets.length > 0 &&
      observedConnectTargets[0] === 'ipinfo.io:443' &&
      observedConnectTargets.every((t) => !t.toLowerCase().includes('whoami.cage.test'));

    if (extPreflight.isMock !== false) {
      errors.push(
        `Expected external non-mock proxy under --mock-proxies daemon to return isMock=false, got ${String(extPreflight.isMock)}`
      );
    }
    if (!rfc1929KeychainAuthVerified) {
      errors.push('External proxy spy server did not receive Keychain password via SOCKS5 RFC1929');
    }
    if (!neverProbedWhoamiMock) {
      errors.push(
        `External proxy under --mock-proxies probed unexpected targets (expected ipinfo.io:443, 0 whoami.cage.test): ${JSON.stringify(observedConnectTargets)}`
      );
    }

    const resolvedDefaultHomeUrl = manager.getDefaultHomeUrl('cage-sg-live-proxy');
    if (resolvedDefaultHomeUrl !== 'https://gemini.google.com/app') {
      errors.push(
        `Expected real-proxy cage defaultHomeUrl to resolve to 'https://gemini.google.com/app' instead of offline mock page, got '${resolvedDefaultHomeUrl}'`
      );
    }

    // =========================================================================
    // 3. Cross-Region Mismatch Red-Light Circuit Breaker + 0 Target Requests
    //    (🇮🇳 India Cage deliberately bound to 🇺🇸 US Proxy 104.28.14.20)
    // =========================================================================
    const statusBeforeMismatch = await engineClient.getStatus(false);
    const targetReqsABefore =
      statusBeforeMismatch.mock_proxies.proxy_a_metrics?.targetPageRequests ?? 0;
    const targetReqsBBefore =
      statusBeforeMismatch.mock_proxies.proxy_b_metrics?.targetPageRequests ?? 0;
    const preflightReqsBBefore =
      statusBeforeMismatch.mock_proxies.proxy_b_metrics?.preflightJsonRequests ?? 0;

    manager.switchCage('cage-in-verify');
    const mismatchPreflight = await manager.activateCage(
      'cage-in-verify',
      liveMode ? 'https://gemini.google.com/app' : MOCK_INSPECT_URL
    );

    const statusAfterMismatch = await engineClient.getStatus(false);
    const targetReqsAAfter =
      statusAfterMismatch.mock_proxies.proxy_a_metrics?.targetPageRequests ?? 0;
    const targetReqsBAfter =
      statusAfterMismatch.mock_proxies.proxy_b_metrics?.targetPageRequests ?? 0;
    const preflightReqsBAfter =
      statusAfterMismatch.mock_proxies.proxy_b_metrics?.preflightJsonRequests ?? 0;

    const targetBusinessRequestsDelta =
      targetReqsAAfter - targetReqsABefore + (targetReqsBAfter - targetReqsBBefore);
    const preflightProbeRequestsDelta = preflightReqsBAfter - preflightReqsBBefore;

    const mismatchDom = await inspectRendererCircuitBreakerDom(mainWindow);
    const inCageDuringMismatch = manager.getManagedCage('cage-in-verify');
    const mountedViewDuringMismatch = manager.getMountedView();
    const windowChildrenDuringMismatch = mainWindow.contentView.children.length;
    const cageTabsDuringMismatch = inCageDuringMismatch.tabs.length;

    if (!mismatchPreflight.blocked || mismatchPreflight.code !== 'COUNTRY_MISMATCH') {
      errors.push(
        `Expected COUNTRY_MISMATCH blocked=true on India cage with US proxy, got ${JSON.stringify(mismatchPreflight)}`
      );
    }
    if (
      mismatchPreflight.expectedCountry !== 'IN' ||
      mismatchPreflight.actualCountry !== 'US'
    ) {
      errors.push(
        `Expected COUNTRY_MISMATCH IN vs US, got expected=${mismatchPreflight.expectedCountry}, actual=${mismatchPreflight.actualCountry}`
      );
    }
    if (!liveMode && mismatchPreflight.exitIp !== '104.28.14.20') {
      errors.push(`Expected US mock exit IP 104.28.14.20, got ${mismatchPreflight.exitIp}`);
    }
    if (!liveMode && mismatchPreflight.asn !== 'AS13335') {
      errors.push(`Expected US mock ASN AS13335, got ${mismatchPreflight.asn}`);
    }
    if (
      mountedViewDuringMismatch !== null ||
      windowChildrenDuringMismatch !== 0 ||
      cageTabsDuringMismatch !== 0
    ) {
      errors.push(
        `Gate-before-Mount violated during COUNTRY_MISMATCH: mountedView=${Boolean(mountedViewDuringMismatch)}, windowChildViews=${windowChildrenDuringMismatch}, tabs=${cageTabsDuringMismatch}`
      );
    }
    if (
      !mismatchDom.visible ||
      mismatchDom.code !== 'COUNTRY_MISMATCH' ||
      !mismatchDom.hasEditBtn ||
      !mismatchDom.hasRetryBtn
    ) {
      errors.push(
        `Renderer Red Circuit-Breaker UI did not render expected elements: ${JSON.stringify(mismatchDom)}`
      );
    }
    if (targetBusinessRequestsDelta !== 0) {
      errors.push(
        `CRITICAL RED LINE VIOLATION: target business page received ${targetBusinessRequestsDelta} requests during COUNTRY_MISMATCH (expected strictly 0)!`
      );
    }
    if (!liveMode && preflightProbeRequestsDelta !== 1) {
      errors.push(
        `Expected exactly 1 preflight /json probe request via US proxy, got ${preflightProbeRequestsDelta}`
      );
    }

    // =========================================================================
    // 4. Proxy Unreachable & Auth Failed Circuit Breakers + 0 Direct Escape
    // =========================================================================
    const closedPort = await allocateClosedPort();
    await manager.updateCageProfile(
      {
        id: 'cage-in-verify',
        proxy: {
          protocol: 'socks5',
          host: '127.0.0.1',
          port: closedPort,
          username: 'india_account_user'
        }
      },
      { reactivateIfActive: false }
    );

    const sentinelTargetUrl = `http://127.0.0.1:${sentinel.port}/gemini-target-should-never-hit`;
    const unreachablePreflight = await manager.activateCage(
      'cage-in-verify',
      sentinelTargetUrl
    );
    const unreachableDom = await inspectRendererCircuitBreakerDom(mainWindow);
    const directEscapeHits = sentinel.getHits();
    const unreachableMountedIsNull =
      manager.getMountedView() === null && mainWindow.contentView.children.length === 0;

    if (!unreachablePreflight.blocked || unreachablePreflight.code !== 'PROXY_UNREACHABLE') {
      errors.push(
        `Expected PROXY_UNREACHABLE blocked=true on closed port ${closedPort}, got ${JSON.stringify(unreachablePreflight)}`
      );
    }
    if (!unreachableDom.visible || unreachableDom.code !== 'PROXY_UNREACHABLE') {
      errors.push(
        `Renderer Red Circuit-Breaker UI did not display PROXY_UNREACHABLE: ${JSON.stringify(unreachableDom)}`
      );
    }
    if (!unreachableMountedIsNull) {
      errors.push('WebContentsView was mounted despite PROXY_UNREACHABLE');
    }
    if (directEscapeHits !== 0) {
      errors.push(
        `CRITICAL DIRECT ESCAPE: Sentinel HTTP server received ${directEscapeHits} direct requests when proxy was unreachable!`
      );
    }

    // Verify PROXY_AUTH_FAILED classification against auth-rejecting SOCKS5 server
    const authFailedPreflight = await manager.testDraftProxyPreflight({
      expectedCountry: 'IN',
      proxy: {
        protocol: 'socks5',
        host: '127.0.0.1',
        port: authRejectServer.port,
        username: 'wrong_user',
        password: 'wrong_password'
      }
    });
    if (!authFailedPreflight.blocked || authFailedPreflight.code !== 'PROXY_AUTH_FAILED') {
      errors.push(
        `Expected PROXY_AUTH_FAILED on rejected SOCKS5 credentials, got ${JSON.stringify(authFailedPreflight)}`
      );
    }

    // =========================================================================
    // 5. Fix Proxy to India (IN / 103.21.244.10) -> Green-Light Pass & Mount!
    // =========================================================================
    const validIndiaProxyInput = liveMode
      ? { proxyUrl: process.env.CAGE_A_PROXY!.trim() }
      : {
          proxyUrl: 'mock://in'
        };

    await manager.updateCageProfile(
      {
        id: 'cage-in-verify',
        proxy: validIndiaProxyInput
      },
      { reactivateIfActive: false }
    );

    const targetVerifyPage = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
    const probeJsonUrl = liveMode ? 'https://ipinfo.io/json' : MOCK_JSON_URL;

    const indiaRecoveryPreflight = await manager.activateCage(
      'cage-in-verify',
      targetVerifyPage
    );

    if (
      indiaRecoveryPreflight.blocked ||
      !indiaRecoveryPreflight.ok ||
      indiaRecoveryPreflight.code !== 'OK' ||
      indiaRecoveryPreflight.actualCountry !== 'IN'
    ) {
      errors.push(
        `Expected green-light OK after fixing India cage proxy, got ${JSON.stringify(indiaRecoveryPreflight)}`
      );
    }
    if (!liveMode && indiaRecoveryPreflight.exitIp !== '103.21.244.10') {
      errors.push(
        `Expected India mock exit IP 103.21.244.10, got ${indiaRecoveryPreflight.exitIp}`
      );
    }

    const recoveryDom = await inspectRendererCircuitBreakerDom(mainWindow);
    const rendererModeBadgeForMockCage = recoveryDom.modeBadgeText;
    if (!liveMode && rendererModeBadgeForMockCage !== 'OFFLINE MOCK') {
      errors.push(
        `Expected topbar mode badge 'OFFLINE MOCK' for mock://in cage, got '${rendererModeBadgeForMockCage}'`
      );
    }
    const indiaCircuitBreakerCleared = !recoveryDom.visible;
    if (!indiaCircuitBreakerCleared) {
      errors.push('Red Circuit-Breaker UI remained visible after Pre-flight passed');
    }

    const indiaTab = manager.getActiveTab('cage-in-verify');
    const indiaMountedViewOk =
      Boolean(indiaTab) &&
      manager.getMountedView() === indiaTab?.view &&
      mainWindow.contentView.children.includes(indiaTab!.view);
    if (!indiaMountedViewOk || !indiaTab) {
      errors.push('India WebContentsView failed to mount after Pre-flight green-light pass');
    }

    let indiaTelemetry = {
      ip: null as string | null,
      country: null as string | null,
      timezone: '',
      timezoneOffsetMinutes: 0,
      language: '',
      geolocationErrorCode: -1,
      webrtcLeakCount: -1
    };

    if (indiaTab) {
      await waitForTabLoaded(indiaTab.view.webContents, liveMode ? 25000 : 10000);
      indiaTelemetry = await probeLoadedWebContents(
        indiaTab.view.webContents,
        `${probeJsonUrl}?t=${Date.now()}-in`
      );

      if (!liveMode && (indiaTelemetry.ip !== '103.21.244.10' || indiaTelemetry.country !== 'IN')) {
        errors.push(`India mounted WebContentsView exit mismatch: ${JSON.stringify(indiaTelemetry)}`);
      }
      if (
        (indiaTelemetry.timezone !== 'Asia/Kolkata' &&
          indiaTelemetry.timezone !== 'Asia/Calcutta') ||
        indiaTelemetry.timezoneOffsetMinutes !== -330
      ) {
        errors.push(
          `India mounted WebContentsView timezone expected Asia/Kolkata (-330), got ${indiaTelemetry.timezone} (${indiaTelemetry.timezoneOffsetMinutes})`
        );
      }
      if (indiaTelemetry.language !== 'en-IN') {
        errors.push(`India WebContentsView language expected en-IN, got ${indiaTelemetry.language}`);
      }
      if (indiaTelemetry.geolocationErrorCode !== 1) {
        errors.push(
          `India WebContentsView geolocation expected PERMISSION_DENIED (1), got ${indiaTelemetry.geolocationErrorCode}`
        );
      }
      if (indiaTelemetry.webrtcLeakCount !== 0) {
        errors.push(
          `India WebContentsView leaked ${indiaTelemetry.webrtcLeakCount} WebRTC candidates`
        );
      }
    }

    // Activate & verify US East cage (fine-tuned timezone America/New_York)
    manager.switchCage('cage-us-verify');
    const usEastPreflight = await manager.activateCage('cage-us-verify', targetVerifyPage);
    if (usEastPreflight.blocked || !usEastPreflight.ok || usEastPreflight.actualCountry !== 'US') {
      errors.push(`Expected US cage Pre-flight OK, got ${JSON.stringify(usEastPreflight)}`);
    }
    const usTab = manager.getActiveTab('cage-us-verify');
    let usEastTelemetry = {
      ip: null as string | null,
      country: null as string | null,
      timezone: '',
      language: ''
    };
    if (usTab) {
      await waitForTabLoaded(usTab.view.webContents, liveMode ? 25000 : 10000);
      const fullUsProbe = await probeLoadedWebContents(
        usTab.view.webContents,
        `${probeJsonUrl}?t=${Date.now()}-us`
      );
      usEastTelemetry = {
        ip: fullUsProbe.ip,
        country: fullUsProbe.country,
        timezone: fullUsProbe.timezone,
        language: fullUsProbe.language
      };
      if (usEastTelemetry.timezone !== 'America/New_York') {
        errors.push(
          `US fine-tuned timezone expected 'America/New_York', got '${usEastTelemetry.timezone}'`
        );
      }
    } else {
      errors.push('US cage active tab missing after Pre-flight pass');
    }

    // =========================================================================
    // 6. Final Full-Disk `userDataDir` & Daemon Log 0-Plaintext Password Audit
    // =========================================================================
    const diskScan = scanDirectoryForSecret(userDataDir, secretNeedles);
    if (diskScan.occurrences !== 0) {
      errors.push(
        `CRITICAL 0-PLAINTEXT VIOLATION: Found ${diskScan.occurrences} secret occurrences in userDataDir (${diskScan.matchedFiles.join(', ')})`
      );
    }

    const daemonLogs = engineClient.getRecentLogs();
    let logOccurrences = 0;
    for (const needle of secretNeedles) {
      if (needle && daemonLogs.includes(needle)) {
        logOccurrences += 1;
      }
    }
    if (logOccurrences !== 0) {
      errors.push(
        `CRITICAL 0-PLAINTEXT VIOLATION: Secret leaked in gulugulu-engine-host stderr/stdout logs!`
      );
    }

    const report: Step14VerificationReport = {
      ok: errors.length === 0,
      mode: liveMode ? 'live' : 'mock',
      timestamp: new Date().toISOString(),
      electronVersion: process.versions.electron,
      chromeVersion: manager.chromeVersion,
      arch: process.arch,
      daemonPid: engineClient.daemonPid,
      socketPath: engineClient.socketPath,
      socketMode: engineClient.socketModeOctal,
      userDataDir,
      keychainService: keychainStore.serviceName,
      presetsAudit: {
        presetCodes,
        allRequiredCountriesPresent,
        usFineTunedTimezoneSupported
      },
      crudAndKeychain: {
        profilesFilePath: profileStore.profilesFilePath,
        createdCount: 4,
        dtoRedactedVerified,
        reloadedFromDiskVerified,
        specialPasswordRoundtripMatch,
        deletedProfileRemovedFromDisk,
        deletedProfileRemovedFromKeychain,
        plaintextOccurrencesInUserData: diskScan.occurrences,
        plaintextOccurrencesInDaemonLogs: logOccurrences,
        scannedFileCount: diskScan.scannedFileCount
      },
      countryMismatchBreaker: {
        preflight: mismatchPreflight,
        blocked: mismatchPreflight.blocked,
        code: mismatchPreflight.code,
        expectedCountry: mismatchPreflight.expectedCountry,
        actualCountry: mismatchPreflight.actualCountry,
        exitIp: mismatchPreflight.exitIp,
        asn: mismatchPreflight.asn,
        mountedViewIsNull: mountedViewDuringMismatch === null,
        windowChildViewCount: windowChildrenDuringMismatch,
        cageTabCount: cageTabsDuringMismatch,
        rendererCircuitBreakerVisible: mismatchDom.visible,
        rendererDomCode: mismatchDom.code,
        targetBusinessRequestsDelta,
        preflightProbeRequestsDelta
      },
      unreachableBreaker: {
        preflight: unreachablePreflight,
        blocked: unreachablePreflight.blocked,
        code: unreachablePreflight.code,
        rendererDomCode: unreachableDom.code,
        mountedViewIsNull: unreachableMountedIsNull,
        directEscapeHits
      },
      authFailedBreaker: {
        preflight: authFailedPreflight,
        blocked: authFailedPreflight.blocked,
        code: authFailedPreflight.code
      },
      externalProxyUnderMockDaemon: {
        isMockFlag: extPreflight.isMock,
        rfc1929KeychainAuthVerified,
        observedConnectTargets,
        neverProbedWhoamiMock,
        resolvedDefaultHomeUrl,
        rendererModeBadgeForRealCage,
        rendererModeBadgeForMockCage
      },
      greenLightRecovery: {
        indiaPreflight: indiaRecoveryPreflight,
        indiaMountedViewOk,
        indiaCircuitBreakerCleared,
        indiaTelemetry,
        usEastPreflight,
        usEastTelemetry
      },
      errors
    };

    if (outputPath) {
      fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    }

    return report;
  } finally {
    await sentinel.close().catch(() => {});
    await authRejectServer.close().catch(() => {});
    await externalSpyServer.close().catch(() => {});
  }
}
