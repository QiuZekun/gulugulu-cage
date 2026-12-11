import { app, type BrowserWindow, type WebContents } from 'electron';
import fs from 'node:fs';
import {
  MOCK_INSPECT_URL,
  MOCK_JSON_URL,
  PRESET_BOOKMARKS,
  type CageId
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { EngineHostClient } from './engineHostClient';

interface InPageProbeResult {
  href: string;
  fetchOk: boolean;
  fetchData: {
    country?: string;
    ip?: string;
    dns_pop?: string;
    cage_route?: string;
  } | null;
  fetchError: string | null;
  timezone: string;
  timezoneOffsetMinutes: number;
  intlLocale: string;
  language: string;
  languages: string[];
  userAgent: string;
  uaBrands: Array<{ brand: string; version: string }>;
  webdriver: unknown;
  geolocationPermissionState: string;
  geolocationErrorCode: number;
  webrtcLeakedCandidates: string[];
}

export interface Step13VerificationReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  electronVersion: string;
  chromeVersion: string;
  arch: string;
  daemonPid: number | null;
  socketPath: string;
  socketMode: string | null;
  cliSwitches: Record<string, string | boolean>;
  gateways: Record<
    CageId,
    {
      partition: string;
      localProxyPort: number;
      proxyRules: string;
      gateBeforeNavigateSatisfied: boolean;
      observedAcceptLanguage: string | null;
      observedUserAgent: string | null;
    }
  >;
  storageIsolation: {
    sameOriginTested: string;
    cageACookieVisibleInB: boolean;
    cageALocalStorageVisibleInB: boolean;
    cageBCookieVisibleInA: boolean;
    cageBLocalStorageVisibleInA: boolean;
    sessionCookieCountA: number;
    sessionCookieCountB: number;
  };
  probes: Record<CageId, InPageProbeResult>;
  killSwitch: {
    cageABlockedWhenEngaged: boolean;
    cageABlockError: string | null;
    cageBHealthyDuringCageAKillSwitch: boolean;
    cageARecoveredAfterDisengage: boolean;
  };
  tabsAndBookmarks: {
    bookmarkCount: number;
    bookmarksVerified: boolean;
    createdTabWorked: boolean;
    sameCageWindowOpenIntercepted: boolean;
    crossCagePopupCount: number;
    closeTabWorked: boolean;
    lastTabClosePreservedWindow: boolean;
  };
  switchLatencyMs: {
    iterations: number;
    samples: number[];
    min: number;
    avg: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  errors: string[];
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
    const onFail = (_ev: Electron.Event, code: number, desc: string, url: string, isMainFrame: boolean) => {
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

async function runInPageEnvironmentProbe(
  wc: WebContents,
  probeFetchUrl: string
): Promise<InPageProbeResult> {
  const script = `(async () => {
    let fetchOk = false;
    let fetchData = null;
    let fetchError = null;
    try {
      const resp = await fetch(${JSON.stringify(probeFetchUrl)}, { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error('HTTP ' + resp.status);
      }
      fetchData = await resp.json();
      fetchOk = true;
    } catch (err) {
      fetchError = String(err && err.message ? err.message : err);
    }

    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timezoneOffsetMinutes = new Date().getTimezoneOffset();
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    const language = navigator.language;
    const languages = Array.from(navigator.languages || []);
    const userAgent = navigator.userAgent;
    const uaBrands = (navigator.userAgentData && Array.isArray(navigator.userAgentData.brands))
      ? navigator.userAgentData.brands.map((b) => ({ brand: b.brand, version: b.version }))
      : [];
    const webdriver = navigator.webdriver;

    let geolocationPermissionState = 'unknown';
    try {
      const perm = await navigator.permissions.query({ name: 'geolocation' });
      geolocationPermissionState = perm.state;
    } catch (err) {
      geolocationPermissionState = 'error:' + String(err);
    }

    const geolocationErrorCode = await new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve(-1);
        return;
      }
      const timer = setTimeout(() => resolve(3), 1500);
      navigator.geolocation.getCurrentPosition(
        () => {
          clearTimeout(timer);
          resolve(0);
        },
        (err) => {
          clearTimeout(timer);
          resolve(err.code);
        },
        { timeout: 1200, maximumAge: 0 }
      );
    });

    const webrtcLeakedCandidates = await new Promise((resolve) => {
      const leaked = [];
      const ipv4Re = /\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b/;
      try {
        const pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:8.8.8.8:3478' }]
        });
        pc.createDataChannel('leakcheck');
        const finish = () => {
          try { pc.close(); } catch (_) {}
          resolve(leaked);
        };
        const timer = setTimeout(finish, 750);
        pc.onicecandidate = (ev) => {
          if (ev.candidate && ev.candidate.candidate) {
            const raw = ev.candidate.candidate.trim();
            const parts = raw.split(/\\s+/);
            const addr = parts.length > 4 ? parts[4] : '';
            const isMdns = addr.endsWith('.local') && !ipv4Re.test(addr) && !addr.includes(':');
            if (!isMdns) {
              leaked.push(raw);
            }
          } else if (!ev.candidate) {
            clearTimeout(timer);
            finish();
          }
        };
        pc.createOffer()
          .then((offer) => pc.setLocalDescription(offer))
          .catch(() => {
            clearTimeout(timer);
            finish();
          });
      } catch (_) {
        resolve([]);
      }
    });

    return {
      href: location.href,
      fetchOk,
      fetchData,
      fetchError,
      timezone,
      timezoneOffsetMinutes,
      intlLocale,
      language,
      languages,
      userAgent,
      uaBrands,
      webdriver,
      geolocationPermissionState,
      geolocationErrorCode,
      webrtcLeakedCandidates
    };
  })()`;

  return wc.executeJavaScript(script, true) as Promise<InPageProbeResult>;
}

async function runInPageFetchCheck(
  wc: WebContents,
  url: string
): Promise<{ ok: boolean; data: Record<string, unknown> | null; error: string | null }> {
  const script = `(async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(${JSON.stringify(url)}, {
        cache: 'no-store',
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!resp.ok) {
        return { ok: false, data: null, error: 'HTTP ' + resp.status };
      }
      const data = await resp.json();
      return { ok: true, data, error: null };
    } catch (err) {
      return { ok: false, data: null, error: String(err && err.message ? err.message : err) };
    }
  })()`;
  return wc.executeJavaScript(script, true);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export async function runStep13Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  outputPath?: string;
}): Promise<Step13VerificationReport> {
  const { mainWindow, engineClient, manager, outputPath } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;

  const sameOriginPageUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
  const probeJsonUrl = liveMode ? 'https://ipinfo.io/json' : MOCK_JSON_URL;

  const tabA = manager.getActiveTab('cage-a');
  const tabB = manager.getActiveTab('cage-b');
  if (!tabA || !tabB) {
    throw new Error('Failed to initialize active WebContentsView tabs for cage-a and cage-b');
  }

  await Promise.all([
    waitForTabLoaded(tabA.view.webContents, liveMode ? 25000 : 10000),
    waitForTabLoaded(tabB.view.webContents, liveMode ? 25000 : 10000)
  ]);

  // ---------------------------------------------------------------------------
  // 1. CLI Switches, Daemon Socket 0600, Independent Partitions & Proxy Ports
  // ---------------------------------------------------------------------------
  if (process.arch !== 'arm64') {
    errors.push(`Expected arm64 architecture, got ${process.arch}`);
  }
  const cliSwitches = {
    'disable-quic': app.commandLine.hasSwitch('disable-quic'),
    'force-webrtc-ip-handling-policy': app.commandLine.getSwitchValue(
      'force-webrtc-ip-handling-policy'
    ),
    'disable-features': app.commandLine.getSwitchValue('disable-features'),
    'disable-blink-features': app.commandLine.getSwitchValue('disable-blink-features')
  };

  if (!cliSwitches['disable-quic']) {
    errors.push('Missing Chromium switch --disable-quic');
  }
  if (cliSwitches['force-webrtc-ip-handling-policy'] !== 'disable_non_proxied_udp') {
    errors.push(
      `Expected --force-webrtc-ip-handling-policy=disable_non_proxied_udp, got '${cliSwitches['force-webrtc-ip-handling-policy']}'`
    );
  }
  if (
    !String(cliSwitches['disable-features']).includes('AsyncDns') ||
    !String(cliSwitches['disable-features']).includes('DnsOverHttps')
  ) {
    errors.push(
      `Expected --disable-features to include AsyncDns and DnsOverHttps, got '${cliSwitches['disable-features']}'`
    );
  }
  if (!String(cliSwitches['disable-blink-features']).includes('AutomationControlled')) {
    errors.push(
      `Expected --disable-blink-features=AutomationControlled, got '${cliSwitches['disable-blink-features']}'`
    );
  }
  if (engineClient.socketModeOctal !== '0600') {
    errors.push(`Expected Unix socket mode 0600, got ${engineClient.socketModeOctal}`);
  }

  const cageA = manager.getManagedCage('cage-a');
  const cageB = manager.getManagedCage('cage-b');
  const portA = cageA.gateway?.local_proxy_port ?? 0;
  const portB = cageB.gateway?.local_proxy_port ?? 0;

  if (portA <= 0 || portB <= 0 || portA === portB) {
    errors.push(`Invalid or colliding local proxy ports: cage-a=${portA}, cage-b=${portB}`);
  }
  if (!tabA.gateAudit.gateBeforeNavigateSatisfied) {
    errors.push('Gate-before-Navigate ordering failed on cage-a initial tab');
  }
  if (!tabB.gateAudit.gateBeforeNavigateSatisfied) {
    errors.push('Gate-before-Navigate ordering failed on cage-b initial tab');
  }

  // ---------------------------------------------------------------------------
  // 2. Storage Isolation Assertion (Cookie & LocalStorage on identical origin)
  // ---------------------------------------------------------------------------
  await tabA.view.webContents.executeJavaScript(
    `(() => {
      document.cookie = 'gulu_isolation_token=india_secret_a; path=/';
      localStorage.setItem('gulu_cage_marker', 'only_in_cage_a');
      return true;
    })()`,
    true
  );

  const bSeesBeforeWrite = (await tabB.view.webContents.executeJavaScript(
    `(() => ({
      cookie: document.cookie,
      ls: localStorage.getItem('gulu_cage_marker')
    }))()`,
    true
  )) as { cookie: string; ls: string | null };

  await tabB.view.webContents.executeJavaScript(
    `(() => {
      document.cookie = 'gulu_isolation_token=us_secret_b; path=/';
      localStorage.setItem('gulu_cage_marker', 'only_in_cage_b');
      return true;
    })()`,
    true
  );

  const aSeesAfterBWrite = (await tabA.view.webContents.executeJavaScript(
    `(() => ({
      cookie: document.cookie,
      ls: localStorage.getItem('gulu_cage_marker')
    }))()`,
    true
  )) as { cookie: string; ls: string | null };

  const cageACookieVisibleInB = bSeesBeforeWrite.cookie.includes('india_secret_a');
  const cageALocalStorageVisibleInB = bSeesBeforeWrite.ls !== null;
  const cageBCookieVisibleInA =
    aSeesAfterBWrite.cookie.includes('us_secret_b') ||
    !aSeesAfterBWrite.cookie.includes('india_secret_a');
  const cageBLocalStorageVisibleInA = aSeesAfterBWrite.ls !== 'only_in_cage_a';

  if (cageACookieVisibleInB || cageALocalStorageVisibleInB) {
    errors.push(
      `Storage isolation leak A->B on ${sameOriginPageUrl}: ${JSON.stringify(bSeesBeforeWrite)}`
    );
  }
  if (cageBCookieVisibleInA || cageBLocalStorageVisibleInA) {
    errors.push(
      `Storage isolation leak B->A on ${sameOriginPageUrl}: ${JSON.stringify(aSeesAfterBWrite)}`
    );
  }

  const cookiesJarA = (await cageA.session?.cookies.get({ name: 'gulu_isolation_token' })) ?? [];
  const cookiesJarB = (await cageB.session?.cookies.get({ name: 'gulu_isolation_token' })) ?? [];
  if (
    cookiesJarA.length !== 1 ||
    cookiesJarA[0].value !== 'india_secret_a' ||
    cookiesJarB.length !== 1 ||
    cookiesJarB[0].value !== 'us_secret_b'
  ) {
    errors.push(
      `Partition cookie jar mismatch: A=${JSON.stringify(cookiesJarA)}, B=${JSON.stringify(cookiesJarB)}`
    );
  }

  // ---------------------------------------------------------------------------
  // 3. Proxy Exit & Anti-Location-Drift Telemetry Assertions
  // ---------------------------------------------------------------------------
  const [probeA, probeB] = await Promise.all([
    runInPageEnvironmentProbe(tabA.view.webContents, `${probeJsonUrl}?t=${Date.now()}-a`),
    runInPageEnvironmentProbe(tabB.view.webContents, `${probeJsonUrl}?t=${Date.now()}-b`)
  ]);

  if (!probeA.fetchOk || !probeA.fetchData) {
    errors.push(`Cage A in-page fetch failed: ${probeA.fetchError}`);
  } else if (!liveMode) {
    if (
      probeA.fetchData.country !== 'IN' ||
      probeA.fetchData.ip !== '103.21.244.10' ||
      probeA.fetchData.dns_pop !== 'BOM-India'
    ) {
      errors.push(`Cage A mock proxy exit mismatch: ${JSON.stringify(probeA.fetchData)}`);
    }
  }

  if (!probeB.fetchOk || !probeB.fetchData) {
    errors.push(`Cage B in-page fetch failed: ${probeB.fetchError}`);
  } else if (!liveMode) {
    if (
      probeB.fetchData.country !== 'US' ||
      probeB.fetchData.ip !== '104.28.14.20' ||
      probeB.fetchData.dns_pop !== 'LAX-UnitedStates'
    ) {
      errors.push(`Cage B mock proxy exit mismatch: ${JSON.stringify(probeB.fetchData)}`);
    }
  }

  if (liveMode && probeA.fetchData?.ip && probeB.fetchData?.ip) {
    if (probeA.fetchData.ip === probeB.fetchData.ip) {
      errors.push(`Live mode Cage A and Cage B shared identical exit IP ${probeA.fetchData.ip}`);
    }
  }

  // Timezone checks (Chromium ICU CLDR canonicalizes IANA 'Asia/Kolkata' to 'Asia/Calcutta', UTC+05:30 = -330m)
  if (
    (probeA.timezone !== 'Asia/Kolkata' && probeA.timezone !== 'Asia/Calcutta') ||
    probeA.timezoneOffsetMinutes !== -330
  ) {
    errors.push(
      `Cage A timezone expected 'Asia/Kolkata' (ICU 'Asia/Calcutta', offset -330), got '${probeA.timezone}' (offset ${probeA.timezoneOffsetMinutes})`
    );
  }
  if (
    probeB.timezone !== 'America/Los_Angeles' ||
    (probeB.timezoneOffsetMinutes !== 480 && probeB.timezoneOffsetMinutes !== 420)
  ) {
    errors.push(
      `Cage B timezone expected 'America/Los_Angeles' (offset 480/420), got '${probeB.timezone}' (offset ${probeB.timezoneOffsetMinutes})`
    );
  }

  // Language & Accept-Language checks
  if (probeA.language !== 'en-IN' || probeA.languages[0] !== 'en-IN') {
    errors.push(
      `Cage A navigator.language expected 'en-IN', got '${probeA.language}' (${JSON.stringify(probeA.languages)})`
    );
  }
  if (probeB.language !== 'en-US' || probeB.languages[0] !== 'en-US') {
    errors.push(
      `Cage B navigator.language expected 'en-US', got '${probeB.language}' (${JSON.stringify(probeB.languages)})`
    );
  }
  if (!cageA.lastObservedAcceptLanguage?.startsWith('en-IN')) {
    errors.push(
      `Cage A outgoing Accept-Language expected 'en-IN...', got '${cageA.lastObservedAcceptLanguage}'`
    );
  }
  if (!cageB.lastObservedAcceptLanguage?.startsWith('en-US')) {
    errors.push(
      `Cage B outgoing Accept-Language expected 'en-US...', got '${cageB.lastObservedAcceptLanguage}'`
    );
  }

  // Clean Chrome UA & navigator.webdriver === false & Geolocation PERMISSION_DENIED & WebRTC 0 leak
  for (const [label, probe] of [
    ['Cage A', probeA],
    ['Cage B', probeB]
  ] as const) {
    if (
      probe.userAgent.includes('Electron') ||
      !probe.userAgent.includes(`Chrome/${manager.chromeVersion}`)
    ) {
      errors.push(`${label} User-Agent leaked Electron or mismatched Chrome: '${probe.userAgent}'`);
    }
    if (probe.uaBrands.some((b) => b.brand.toLowerCase().includes('electron'))) {
      errors.push(`${label} navigator.userAgentData.brands leaked Electron: ${JSON.stringify(probe.uaBrands)}`);
    }
    if (probe.webdriver !== false) {
      errors.push(`${label} expected navigator.webdriver === false, got ${String(probe.webdriver)}`);
    }
    if (probe.geolocationErrorCode !== 1) {
      errors.push(
        `${label} expected geolocation error code 1 (PERMISSION_DENIED), got ${probe.geolocationErrorCode}`
      );
    }
    if (probe.geolocationPermissionState !== 'denied') {
      errors.push(
        `${label} expected geolocation permission state 'denied', got '${probe.geolocationPermissionState}'`
      );
    }
    if (probe.webrtcLeakedCandidates.length > 0) {
      errors.push(
        `${label} leaked WebRTC non-proxied candidates: ${JSON.stringify(probe.webrtcLeakedCandidates)}`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Kill Switch Linked Severing & Recovery Assertion
  // ---------------------------------------------------------------------------
  await manager.setKillSwitch('cage-a', true);
  const [ksFetchA, ksFetchB] = await Promise.all([
    runInPageFetchCheck(tabA.view.webContents, `${probeJsonUrl}?ks_engaged=${Date.now()}`),
    runInPageFetchCheck(tabB.view.webContents, `${probeJsonUrl}?ks_sibling=${Date.now()}`)
  ]);

  const cageABlockedWhenEngaged = !ksFetchA.ok;
  const cageBHealthyDuringCageAKillSwitch =
    ksFetchB.ok && (liveMode ? Boolean(ksFetchB.data?.ip) : ksFetchB.data?.country === 'US');

  if (!cageABlockedWhenEngaged) {
    errors.push(`Cage A Kill Switch LEAKED traffic while engaged: ${JSON.stringify(ksFetchA)}`);
  }
  if (!cageBHealthyDuringCageAKillSwitch) {
    errors.push(`Cage B failed while Cage A Kill Switch was engaged: ${JSON.stringify(ksFetchB)}`);
  }

  await manager.setKillSwitch('cage-a', false);
  const recoveredFetchA = await runInPageFetchCheck(
    tabA.view.webContents,
    `${probeJsonUrl}?ks_recovered=${Date.now()}`
  );
  const cageARecoveredAfterDisengage =
    recoveredFetchA.ok &&
    (liveMode ? Boolean(recoveredFetchA.data?.ip) : recoveredFetchA.data?.country === 'IN');
  if (!cageARecoveredAfterDisengage) {
    errors.push(
      `Cage A failed to recover after Kill Switch disengage: ${JSON.stringify(recoveredFetchA)}`
    );
  }

  // ---------------------------------------------------------------------------
  // 5. Multi-Tab Lifecycle, Same-Cage Popup Handler, 4 Bookmarks & 20x Switch P99
  // ---------------------------------------------------------------------------
  const expectedBookmarkUrls = [
    'https://gemini.google.com/app',
    'https://aistudio.google.com',
    'https://policies.google.com/terms',
    'https://browserleaks.com/ip'
  ];
  const actualBookmarkUrls = PRESET_BOOKMARKS.map((b) => b.url);
  const bookmarksVerified =
    expectedBookmarkUrls.length === actualBookmarkUrls.length &&
    expectedBookmarkUrls.every((u, idx) => actualBookmarkUrls[idx] === u);
  if (!bookmarksVerified) {
    errors.push(`Preset bookmarks mismatch: got ${JSON.stringify(actualBookmarkUrls)}`);
  }

  manager.switchCage('cage-a');
  const bTabCountBefore = cageB.tabs.length;

  const secondTabUrl = liveMode ? 'https://ipinfo.io/json' : `${MOCK_INSPECT_URL}?tab=2`;
  const secondTab = await manager.createTab('cage-a', secondTabUrl, true);
  await waitForTabLoaded(secondTab.view.webContents, liveMode ? 25000 : 10000);
  const createdTabWorked = cageA.tabs.length === 2 && cageA.activeTabId === secondTab.id;
  if (!createdTabWorked) {
    errors.push('Failed creating and activating 2nd tab in cage-a');
  }

  // Test window.open(..., '_blank') inside cage-a stays strictly inside cage-a as a new tab!
  const popupUrl = liveMode ? 'https://policies.google.com/terms?popup=1' : `${MOCK_INSPECT_URL}?popup=1`;
  await secondTab.view.webContents.executeJavaScript(
    `(() => { window.open(${JSON.stringify(popupUrl)}, '_blank'); return true; })()`,
    true
  );

  // Give main process setWindowOpenHandler -> createTab async tick up to 800ms to register the 3rd tab
  const popupDeadline = Date.now() + 1500;
  while (cageA.tabs.length < 3 && Date.now() < popupDeadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  const sameCageWindowOpenIntercepted = cageA.tabs.length === 3;
  const crossCagePopupCount = cageB.tabs.length - bTabCountBefore;
  if (!sameCageWindowOpenIntercepted || crossCagePopupCount !== 0) {
    errors.push(
      `setWindowOpenHandler same-cage confinement failed: cageA.tabs=${cageA.tabs.length}, crossCageDelta=${crossCagePopupCount}`
    );
  }

  // Switch back to tab 1, then close tabs 3 and 2
  manager.switchTab(tabA.id, 'cage-a');
  if (cageA.activeTabId !== tabA.id) {
    errors.push('switchTab failed to activate initial tab in cage-a');
  }
  for (const extra of [...cageA.tabs]) {
    if (extra.id !== tabA.id) {
      await manager.closeTab(extra.id, 'cage-a');
    }
  }
  const closeTabWorked = cageA.tabs.length === 1 && cageA.activeTabId === tabA.id;
  if (!closeTabWorked) {
    errors.push(`closeTab failed: expected 1 remaining tab in cage-a, got ${cageA.tabs.length}`);
  }

  // Test closing the LAST tab in cage-a preserves the window and opens a fresh replacement tab
  await manager.closeTab(tabA.id, 'cage-a');
  const lastTabClosePreservedWindow = !mainWindow.isDestroyed() && cageA.tabs.length === 1;
  if (!lastTabClosePreservedWindow) {
    errors.push('Closing last tab in cage-a destroyed mainWindow or left 0 tabs');
  }
  const replacementTabA = manager.getActiveTab('cage-a');
  if (replacementTabA) {
    await waitForTabLoaded(replacementTabA.view.webContents, liveMode ? 25000 : 10000);
  }

  // 20x Cage A <-> Cage B WebContentsView native switch benchmark
  const samples: number[] = [];
  for (let i = 0; i < 20; i++) {
    const targetCage: CageId = i % 2 === 0 ? 'cage-b' : 'cage-a';
    const ms = manager.switchCage(targetCage);
    const expectedActiveTab = manager.getActiveTab(targetCage);
    const mounted = manager.getMountedView();
    if (
      !expectedActiveTab ||
      mounted !== expectedActiveTab.view ||
      !mainWindow.contentView.children.includes(expectedActiveTab.view)
    ) {
      errors.push(`Switch iteration #${i} failed to mount ${targetCage} WebContentsView`);
    }
    samples.push(Number(ms.toFixed(3)));
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const switchStats = {
    iterations: samples.length,
    samples,
    min: sorted[0] ?? 0,
    avg: Number((sum / Math.max(1, sorted.length)).toFixed(3)),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] ?? 0
  };

  if (switchStats.p99 >= 100.0) {
    errors.push(
      `Cage WebContentsView switch P99 latency ${switchStats.p99.toFixed(3)}ms exceeded 100.0ms budget`
    );
  }

  const report: Step13VerificationReport = {
    ok: errors.length === 0,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    electronVersion: process.versions.electron,
    chromeVersion: manager.chromeVersion,
    arch: process.arch,
    daemonPid: engineClient.daemonPid,
    socketPath: engineClient.socketPath,
    socketMode: engineClient.socketModeOctal,
    cliSwitches,
    gateways: {
      'cage-a': {
        partition: cageA.partition,
        localProxyPort: portA,
        proxyRules: cageA.proxyRules,
        gateBeforeNavigateSatisfied: tabA.gateAudit.gateBeforeNavigateSatisfied,
        observedAcceptLanguage: cageA.lastObservedAcceptLanguage,
        observedUserAgent: cageA.lastObservedUserAgent
      },
      'cage-b': {
        partition: cageB.partition,
        localProxyPort: portB,
        proxyRules: cageB.proxyRules,
        gateBeforeNavigateSatisfied: tabB.gateAudit.gateBeforeNavigateSatisfied,
        observedAcceptLanguage: cageB.lastObservedAcceptLanguage,
        observedUserAgent: cageB.lastObservedUserAgent
      }
    },
    storageIsolation: {
      sameOriginTested: sameOriginPageUrl,
      cageACookieVisibleInB,
      cageALocalStorageVisibleInB,
      cageBCookieVisibleInA,
      cageBLocalStorageVisibleInA,
      sessionCookieCountA: cookiesJarA.length,
      sessionCookieCountB: cookiesJarB.length
    },
    probes: {
      'cage-a': probeA,
      'cage-b': probeB
    },
    killSwitch: {
      cageABlockedWhenEngaged,
      cageABlockError: ksFetchA.error,
      cageBHealthyDuringCageAKillSwitch,
      cageARecoveredAfterDisengage
    },
    tabsAndBookmarks: {
      bookmarkCount: PRESET_BOOKMARKS.length,
      bookmarksVerified,
      createdTabWorked,
      sameCageWindowOpenIntercepted,
      crossCagePopupCount,
      closeTabWorked,
      lastTabClosePreservedWindow
    },
    switchLatencyMs: switchStats,
    errors
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  return report;
}
