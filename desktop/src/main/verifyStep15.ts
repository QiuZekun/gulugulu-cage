import type { BrowserWindow, WebContents } from 'electron';
import fs from 'node:fs';
import {
  MOCK_INSPECT_URL,
  MOCK_JSON_URL,
  PRESET_BOOKMARKS,
  type CageId,
  type HostMemoryFootprintSnapshot,
  type ViewportBounds
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';

interface CageEnvironmentTelemetry {
  cageId: CageId;
  expectedCountry: string;
  expectedTimezone: string;
  expectedLocale: string;
  actualCountry: string | null;
  exitIp: string | null;
  timezone: string;
  language: string;
  geolocationErrorCode: number;
  webrtcLeakCount: number;
  cookieIsolated: boolean;
}

interface ViewportGeometryAuditCase {
  caseName: string;
  windowContentBounds: { width: number; height: number };
  sidebarDomWidth: number;
  topbarDomBottom: number;
  statusbarDomTop: number;
  statusbarDomHeight: number;
  viewportDomRect: ViewportBounds;
  nativeViewBounds: ViewportBounds | null;
  aligned: boolean;
  noNegativeValues: boolean;
  withinWindowBounds: boolean;
  noSidebarOverlap: boolean;
  noTopbarOverlap: boolean;
  noStatusbarOverlap: boolean;
}

export interface Step15VerificationReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  electronVersion: string;
  chromeVersion: string;
  arch: string;
  daemonPid: number | null;
  socketPath: string;
  socketMode: string | null;
  fourCageSwitch: {
    cageIds: CageId[];
    countries: string[];
    cagesTelemetry: CageEnvironmentTelemetry[];
    allFourIsolatedAndLocked: boolean;
    switchIterations: number;
    samplesMs: number[];
    minMs: number;
    avgMs: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    p99BudgetMs: number;
    p99WithinBudget: boolean;
    hibernationVerified: boolean;
  };
  viewportGeometry: {
    cases: ViewportGeometryAuditCase[];
    modalHidWebContentsView: boolean;
    modalCloseRestoredWebContentsView: boolean;
    allCasesAligned: boolean;
  };
  hudAndStatusBar: {
    defaultIpMaskedInHudAndStatus: boolean;
    maskedSampleText: string;
    unmaskedToggleShowsFullIpInBoth: boolean;
    unmaskedSampleText: string;
    remaskedToggleRestored: boolean;
    clocksByCage: Record<string, { expectedTimezone: string; renderedText: string; valid: boolean }>;
    allFourTimezoneClocksAccurate: boolean;
    bookmarkCountInDom: number;
    bookmarksComplete: boolean;
    killSwitchEngagedHudAndStatusLinked: boolean;
    killSwitchBlockedTargetCageTraffic: boolean;
    killSwitchPreservedOtherThreeCages: boolean;
    killSwitchDisengagedRecovered: boolean;
    themeToggleVerified: boolean;
  };
  memoryRedline: HostMemoryFootprintSnapshot & {
    activeConcurrentCages: number;
    budgetLimitGB: number;
  };
  errors: string[];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[idx];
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

async function probeCageWebContents(
  wc: WebContents,
  probeJsonUrl: string,
  markerToken: string
): Promise<{
  country: string | null;
  ip: string | null;
  timezone: string;
  language: string;
  geolocationErrorCode: number;
  webrtcLeakCount: number;
  priorCookie: string;
}> {
  const script = `(async () => {
    const priorCookie = document.cookie || '';
    document.cookie = 'gulu_v15_cage=' + ${JSON.stringify(markerToken)} + '; path=/';

    let country = null;
    let ip = null;
    try {
      const r = await fetch(${JSON.stringify(probeJsonUrl)}, { cache: 'no-store' });
      if (r.ok) {
        const data = await r.json();
        country = data.country || null;
        ip = data.ip || null;
      }
    } catch (_) {}

    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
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
        const t = setTimeout(finish, 600);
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
      country,
      ip,
      timezone,
      language,
      geolocationErrorCode,
      webrtcLeakCount,
      priorCookie
    };
  })()`;

  return wc.executeJavaScript(script, true);
}

async function runQuickFetchCheck(wc: WebContents, url: string): Promise<boolean> {
  const script = `(async () => {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      const r = await fetch(${JSON.stringify(url)}, { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(t);
      return r.ok;
    } catch (_) {
      return false;
    }
  })()`;
  return wc.executeJavaScript(script, true);
}

async function settleRendererAndViewport(mainWindow: BrowserWindow, waitMs = 110): Promise<void> {
  await new Promise((r) => setTimeout(r, waitMs));
  await mainWindow.webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
    true
  );
  await new Promise((r) => setTimeout(r, 60));
}

async function measureGeometryCase(
  caseName: string,
  mainWindow: BrowserWindow,
  manager: CageBrowserManager
): Promise<ViewportGeometryAuditCase> {
  await settleRendererAndViewport(mainWindow, 120);

  const domMetrics = (await mainWindow.webContents.executeJavaScript(
    `(() => {
      const sb = document.querySelector('[data-testid="workbench-sidebar"]');
      const tb = document.querySelector('[data-testid="workbench-topbar"]');
      const vp = document.querySelector('[data-testid="browser-viewport"]');
      const st = document.querySelector('[data-testid="workbench-statusbar"]');
      const sbRect = sb ? sb.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      const tbRect = tb ? tb.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      const vpRect = vp ? vp.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      const stRect = st ? st.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      return {
        sidebarWidth: Math.round(sbRect.width),
        topbarBottom: Math.round(tbRect.bottom),
        statusbarTop: Math.round(stRect.top),
        statusbarHeight: Math.round(stRect.height),
        viewportRect: {
          x: Math.round(vpRect.left),
          y: Math.round(vpRect.top),
          width: Math.round(vpRect.width),
          height: Math.round(vpRect.height)
        }
      };
    })()`,
    true
  )) as {
    sidebarWidth: number;
    topbarBottom: number;
    statusbarTop: number;
    statusbarHeight: number;
    viewportRect: ViewportBounds;
  };

  const contentBounds = mainWindow.getContentBounds();
  const mounted = manager.getMountedView();
  const rawBounds = mounted ? mounted.getBounds() : null;
  const nativeViewBounds: ViewportBounds | null = rawBounds
    ? {
        x: Math.round(rawBounds.x),
        y: Math.round(rawBounds.y),
        width: Math.round(rawBounds.width),
        height: Math.round(rawBounds.height)
      }
    : null;

  const noNegativeValues = Boolean(
    nativeViewBounds &&
      nativeViewBounds.x >= 0 &&
      nativeViewBounds.y >= 0 &&
      nativeViewBounds.width > 0 &&
      nativeViewBounds.height > 0
  );

  const withinWindowBounds = Boolean(
    nativeViewBounds &&
      nativeViewBounds.x + nativeViewBounds.width <= contentBounds.width &&
      nativeViewBounds.y + nativeViewBounds.height <= contentBounds.height
  );

  const noSidebarOverlap = Boolean(
    nativeViewBounds && nativeViewBounds.x >= domMetrics.sidebarWidth
  );

  const noTopbarOverlap = Boolean(
    nativeViewBounds && nativeViewBounds.y >= domMetrics.topbarBottom
  );

  const noStatusbarOverlap = Boolean(
    nativeViewBounds &&
      domMetrics.statusbarHeight > 0 &&
      nativeViewBounds.y + nativeViewBounds.height <= domMetrics.statusbarTop
  );

  const exactRectMatch = Boolean(
    nativeViewBounds &&
      Math.abs(nativeViewBounds.x - domMetrics.viewportRect.x) <= 1 &&
      Math.abs(nativeViewBounds.y - domMetrics.viewportRect.y) <= 1 &&
      Math.abs(nativeViewBounds.width - domMetrics.viewportRect.width) <= 1 &&
      Math.abs(nativeViewBounds.height - domMetrics.viewportRect.height) <= 1
  );

  const aligned =
    noNegativeValues &&
    withinWindowBounds &&
    noSidebarOverlap &&
    noTopbarOverlap &&
    noStatusbarOverlap &&
    exactRectMatch;

  return {
    caseName,
    windowContentBounds: {
      width: contentBounds.width,
      height: contentBounds.height
    },
    sidebarDomWidth: domMetrics.sidebarWidth,
    topbarDomBottom: domMetrics.topbarBottom,
    statusbarDomTop: domMetrics.statusbarTop,
    statusbarDomHeight: domMetrics.statusbarHeight,
    viewportDomRect: domMetrics.viewportRect,
    nativeViewBounds,
    aligned,
    noNegativeValues,
    withinWindowBounds,
    noSidebarOverlap,
    noTopbarOverlap,
    noStatusbarOverlap
  };
}

function isRenderedClockMatchingTimezone(renderedText: string, timezone: string): boolean {
  if (!renderedText.includes(timezone)) {
    return false;
  }
  const now = Date.now();
  // Allow +/- 60s window in case verification crosses a minute boundary
  const candidates = [now - 60_000, now, now + 60_000].map((ts) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(ts))
  );
  return candidates.some((hhmm) => renderedText.includes(hhmm));
}

export async function runStep15Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  outputPath?: string;
}): Promise<Step15VerificationReport> {
  const { mainWindow, engineClient, manager, outputPath } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;

  // ===========================================================================
  // 1. Setup 4 Concurrent Country Cages (🇮🇳 IN / 🇺🇸 US / 🇯🇵 JP / 🇸🇬 SG)
  // ===========================================================================
  for (const existing of [...manager.getCageOrder()]) {
    await manager.deleteCageProfile(existing, { autoActivateNext: false });
  }

  const fourSpecs = [
    {
      id: 'cage-in-v01',
      name: '印度主力号',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      expectedMockIp: '103.21.244.10',
      proxyUrl: liveMode
        ? (process.env.CAGE_IN_PROXY || process.env.CAGE_A_PROXY || '').trim()
        : 'mock://in'
    },
    {
      id: 'cage-us-v01',
      name: '美区 AI Ultra',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      expectedMockIp: '104.28.14.20',
      proxyUrl: liveMode
        ? (process.env.CAGE_US_PROXY || process.env.CAGE_B_PROXY || '').trim()
        : 'mock://us'
    },
    {
      id: 'cage-jp-v01',
      name: '日区开发号',
      countryCode: 'JP',
      timezone: 'Asia/Tokyo',
      locale: 'ja-JP',
      expectedMockIp: '133.242.18.30',
      proxyUrl: liveMode ? (process.env.CAGE_JP_PROXY || '').trim() : 'mock://jp'
    },
    {
      id: 'cage-sg-v01',
      name: '新加坡备用号',
      countryCode: 'SG',
      timezone: 'Asia/Singapore',
      locale: 'en-SG',
      expectedMockIp: '103.6.84.40',
      proxyUrl: liveMode ? (process.env.CAGE_SG_PROXY || '').trim() : 'mock://sg'
    }
  ] as const;

  if (liveMode && fourSpecs.some((s) => !s.proxyUrl)) {
    throw new Error(
      '--verify-step-1.5 --live requires CAGE_IN_PROXY (or CAGE_A_PROXY), CAGE_US_PROXY (or CAGE_B_PROXY), CAGE_JP_PROXY, and CAGE_SG_PROXY.'
    );
  }

  const targetUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
  const probeJsonUrl = liveMode ? 'https://ipinfo.io/json' : MOCK_JSON_URL;

  for (const spec of fourSpecs) {
    await manager.createCageProfile({
      id: spec.id,
      name: spec.name,
      countryCode: spec.countryCode,
      timezone: spec.timezone,
      locale: spec.locale,
      startUrl: targetUrl,
      proxy: { proxyUrl: spec.proxyUrl }
    });
  }

  // Concurrently activate all 4 country cages
  const preflights = await Promise.all(
    fourSpecs.map((spec) => manager.activateCage(spec.id, targetUrl))
  );

  for (let i = 0; i < fourSpecs.length; i++) {
    const pf = preflights[i];
    const spec = fourSpecs[i];
    if (pf.blocked || !pf.ok || pf.actualCountry !== spec.countryCode) {
      errors.push(
        `Pre-flight failed for 4-cage member '${spec.id}' (${spec.countryCode}): ${JSON.stringify(pf)}`
      );
    }
  }

  // Wait for all 4 WebContentsView instances to finish loading & verify 6-dim isolation
  const cagesTelemetry: CageEnvironmentTelemetry[] = [];
  for (const spec of fourSpecs) {
    const tab = manager.getActiveTab(spec.id);
    if (!tab) {
      errors.push(`Missing active WebContentsView tab for '${spec.id}'`);
      continue;
    }
    await waitForTabLoaded(tab.view.webContents, liveMode ? 25000 : 10000);
    const probe = await probeCageWebContents(
      tab.view.webContents,
      `${probeJsonUrl}?c=${spec.id}&t=${Date.now()}`,
      `secret_${spec.id}`
    );

    const tzValid =
      spec.timezone === 'Asia/Kolkata'
        ? probe.timezone === 'Asia/Kolkata' || probe.timezone === 'Asia/Calcutta'
        : probe.timezone === spec.timezone;
    const cookieIsolated = !probe.priorCookie.includes('gulu_v15_cage=');
    const countryMatches = probe.country === spec.countryCode;
    const ipMatches = liveMode ? Boolean(probe.ip) : probe.ip === spec.expectedMockIp;
    const langMatches = probe.language === spec.locale;

    if (!tzValid || !cookieIsolated || !countryMatches || !ipMatches || !langMatches) {
      errors.push(
        `4-cage telemetry mismatch for ${spec.id}: got ${JSON.stringify(probe)}, expected country=${spec.countryCode}, tz=${spec.timezone}, lang=${spec.locale}`
      );
    }
    if (probe.geolocationErrorCode !== 1 || probe.webrtcLeakCount !== 0) {
      errors.push(
        `4-cage geolocation/WebRTC lock failed for ${spec.id}: geo=${probe.geolocationErrorCode}, webrtcLeaks=${probe.webrtcLeakCount}`
      );
    }

    cagesTelemetry.push({
      cageId: spec.id,
      expectedCountry: spec.countryCode,
      expectedTimezone: spec.timezone,
      expectedLocale: spec.locale,
      actualCountry: probe.country,
      exitIp: probe.ip,
      timezone: probe.timezone,
      language: probe.language,
      geolocationErrorCode: probe.geolocationErrorCode,
      webrtcLeakCount: probe.webrtcLeakCount,
      cookieIsolated
    });
  }

  const allFourIsolatedAndLocked =
    cagesTelemetry.length === 4 && errors.length === 0;

  // ===========================================================================
  // 1B. 24x Cross-4-Cage Rapid Switch Benchmark (Assert P99 < 100ms)
  // ===========================================================================
  const switchOrderPattern: CageId[] = [
    'cage-us-v01',
    'cage-jp-v01',
    'cage-sg-v01',
    'cage-in-v01',
    'cage-jp-v01',
    'cage-us-v01',
    'cage-in-v01',
    'cage-sg-v01'
  ];
  manager.switchCage('cage-in-v01');

  const switchSamples: number[] = [];
  for (let i = 0; i < 24; i++) {
    const nextCageId = switchOrderPattern[i % switchOrderPattern.length];
    const elapsedMs = manager.switchCage(nextCageId);
    const expectedTab = manager.getActiveTab(nextCageId);
    const mounted = manager.getMountedView();
    if (
      !expectedTab ||
      mounted !== expectedTab.view ||
      mainWindow.contentView.children.length !== 1 ||
      mainWindow.contentView.children[0] !== expectedTab.view
    ) {
      errors.push(
        `24x switch iteration #${i} (${nextCageId}) failed native WebContentsView mount check`
      );
    }
    switchSamples.push(Number(elapsedMs.toFixed(3)));
  }

  const sortedSwitch = [...switchSamples].sort((a, b) => a - b);
  const switchSum = sortedSwitch.reduce((acc, v) => acc + v, 0);
  const p99Ms = percentile(sortedSwitch, 99);
  const p99BudgetMs = 100.0;
  const p99WithinBudget = p99Ms < p99BudgetMs;
  if (!p99WithinBudget) {
    errors.push(
      `4-cage 24x switch P99 latency ${p99Ms.toFixed(3)}ms exceeded ${p99BudgetMs}ms budget`
    );
  }

  // ===========================================================================
  // 2. 4-Cage Concurrent Memory Redline Assertion (<= 2.5 GB / 2560 MB)
  //    Sampled while ALL 4 WebContentsView partitions + Engine Host + Headless VM are live!
  // ===========================================================================
  await new Promise((r) => setTimeout(r, 350));
  const memSnapshot = await manager.sampleMemoryFootprint();
  const activeOnlineCages = fourSpecs.filter((s) => {
    const c = manager.getManagedCage(s.id);
    return c.preflightStatus === 'passed' && !c.hibernated && c.tabs.length >= 1;
  }).length;

  if (activeOnlineCages !== 4) {
    errors.push(
      `Expected all 4 cages concurrently live during memory redline sampling, got ${activeOnlineCages}`
    );
  }
  if (!memSnapshot.vmRunning || memSnapshot.vmServicePhysFootprintMB <= 0) {
    errors.push(
      `Expected headless Linux micro-VM running and accounted during Step 1.5 memory audit, got vmRunning=${memSnapshot.vmRunning} (${memSnapshot.vmServicePhysFootprintMB}MB)`
    );
  }
  if (memSnapshot.electronProcessCount < 4 || memSnapshot.electronPhysFootprintMB <= 0) {
    errors.push(
      `Invalid Electron process tree memory sample: procs=${memSnapshot.electronProcessCount}, mb=${memSnapshot.electronPhysFootprintMB}`
    );
  }
  if (!memSnapshot.withinBudget || memSnapshot.totalPhysFootprintMB > 2560) {
    errors.push(
      `4-cage concurrent total memory ${memSnapshot.totalPhysFootprintMB.toFixed(1)}MB exceeded 2.5GB (2560MB) redline!`
    );
  }

  // Test background cage hibernation & wake lifecycle
  await manager.hibernateCage('cage-jp-v01');
  const jpAfterHibernate = manager.getManagedCage('cage-jp-v01');
  const hibernatedCleanly =
    jpAfterHibernate.hibernated === true && jpAfterHibernate.tabs.length === 0;
  await manager.wakeCage('cage-jp-v01');
  const jpAfterWake = manager.getManagedCage('cage-jp-v01');
  const jpWokenTab = manager.getActiveTab('cage-jp-v01');
  if (jpWokenTab) {
    await waitForTabLoaded(jpWokenTab.view.webContents, liveMode ? 25000 : 10000);
  }
  const hibernationVerified =
    hibernatedCleanly &&
    jpAfterWake.hibernated === false &&
    jpAfterWake.tabs.length === 1;
  if (!hibernationVerified) {
    errors.push(
      `Cage hibernation/wake lifecycle failed: hibernatedCleanly=${hibernatedCleanly}, afterWakeTabs=${jpAfterWake.tabs.length}`
    );
  }

  // ===========================================================================
  // 3. Viewport Pixel Geometry Alignment Assertions
  // ===========================================================================
  manager.switchCage('cage-in-v01');
  // Ensure sidebar starts expanded & IP starts masked
  await mainWindow.webContents.executeJavaScript(
    `(() => {
      const expandBtn = document.querySelector('[data-testid="sidebar-expand-btn"]');
      if (expandBtn) expandBtn.click();
      return true;
    })()`,
    true
  );

  const geometryCases: ViewportGeometryAuditCase[] = [];

  // Case 1: Expanded sidebar at default 1380x900
  const caseExpanded = await measureGeometryCase(
    'sidebar-expanded-1380x900',
    mainWindow,
    manager
  );
  geometryCases.push(caseExpanded);
  if (!caseExpanded.aligned || caseExpanded.sidebarDomWidth < 200) {
    errors.push(
      `Viewport geometry failed in expanded state: ${JSON.stringify(caseExpanded)}`
    );
  }

  // Case 2: Collapse sidebar -> sidebarWidth === 0, WebContentsView.x === 0
  await mainWindow.webContents.executeJavaScript(
    `(() => {
      const btn = document.querySelector('[data-testid="sidebar-toggle-btn"]');
      if (btn) btn.click();
      return Boolean(btn);
    })()`,
    true
  );
  const caseCollapsed = await measureGeometryCase(
    'sidebar-collapsed-1380x900',
    mainWindow,
    manager
  );
  geometryCases.push(caseCollapsed);
  if (
    !caseCollapsed.aligned ||
    caseCollapsed.sidebarDomWidth !== 0 ||
    caseCollapsed.nativeViewBounds?.x !== 0
  ) {
    errors.push(
      `Viewport geometry failed in collapsed state: ${JSON.stringify(caseCollapsed)}`
    );
  }

  // Case 3: Re-expand sidebar & resize window to 1120x740 and 1440x920
  await mainWindow.webContents.executeJavaScript(
    `(() => {
      const btn = document.querySelector('[data-testid="sidebar-expand-btn"]');
      if (btn) btn.click();
      return Boolean(btn);
    })()`,
    true
  );
  mainWindow.setContentSize(1120, 740);
  const caseResizedCompact = await measureGeometryCase(
    'window-resized-1120x740',
    mainWindow,
    manager
  );
  geometryCases.push(caseResizedCompact);
  if (!caseResizedCompact.aligned) {
    errors.push(
      `Viewport geometry failed after resize to 1120x740: ${JSON.stringify(caseResizedCompact)}`
    );
  }

  mainWindow.setContentSize(1440, 920);
  const caseResizedLarge = await measureGeometryCase(
    'window-resized-1440x920',
    mainWindow,
    manager
  );
  geometryCases.push(caseResizedLarge);
  if (!caseResizedLarge.aligned) {
    errors.push(
      `Viewport geometry failed after resize to 1440x920: ${JSON.stringify(caseResizedLarge)}`
    );
  }

  // Case 4: Modal open hides WebContentsView; modal close restores WebContentsView
  await mainWindow.webContents.executeJavaScript(
    `(() => {
      const btn = document.querySelector('[data-testid="new-cage-btn"]');
      if (btn) btn.click();
      return Boolean(btn);
    })()`,
    true
  );
  await settleRendererAndViewport(mainWindow, 100);
  const modalVisibleInDom = (await mainWindow.webContents.executeJavaScript(
    `Boolean(document.querySelector('[data-testid="profile-modal"]'))`,
    true
  )) as boolean;
  const modalHidWebContentsView =
    modalVisibleInDom &&
    manager.getMountedView() === null &&
    mainWindow.contentView.children.length === 0;
  if (!modalHidWebContentsView) {
    errors.push(
      `Expected profile modal to hide native WebContentsView (modalVisible=${modalVisibleInDom}, children=${mainWindow.contentView.children.length})`
    );
  }

  await mainWindow.webContents.executeJavaScript(
    `(() => {
      const closeBtn = document.querySelector('[data-testid="profile-modal"] .modal-close-btn');
      if (closeBtn) closeBtn.click();
      return Boolean(closeBtn);
    })()`,
    true
  );
  const caseAfterModalClose = await measureGeometryCase(
    'after-modal-closed-restore',
    mainWindow,
    manager
  );
  geometryCases.push(caseAfterModalClose);
  const modalCloseRestoredWebContentsView =
    manager.getMountedView() !== null &&
    mainWindow.contentView.children.length === 1 &&
    caseAfterModalClose.aligned;
  if (!modalCloseRestoredWebContentsView) {
    errors.push('Closing profile modal did not restore aligned native WebContentsView');
  }

  const allCasesAligned =
    geometryCases.every((c) => c.aligned) &&
    modalHidWebContentsView &&
    modalCloseRestoredWebContentsView;

  // ===========================================================================
  // 4. HUD & Bottom Real-Time Status Bar Functional Assertions
  // ===========================================================================
  manager.switchCage('cage-in-v01');
  await settleRendererAndViewport(mainWindow, 100);

  const inFullIp = manager.getManagedCage('cage-in-v01').lastPreflight?.exitIp ?? '';
  const expectedMaskedPrefix = inFullIp.split('.').slice(0, 2).join('.') + '.xx.xx';

  const readIpTexts = async () =>
    mainWindow.webContents.executeJavaScript(
      `(() => {
        const hudIp = document.querySelector('[data-testid="hud-exit-ip-text"]');
        const statusIp = document.querySelector('[data-testid="status-exit-ip"]');
        return {
          hudText: hudIp ? hudIp.textContent || '' : '',
          statusText: statusIp ? statusIp.textContent || '' : ''
        };
      })()`,
      true
    ) as Promise<{ hudText: string; statusText: string }>;

  const initialIpDom = await readIpTexts();
  const defaultIpMaskedInHudAndStatus =
    Boolean(inFullIp) &&
    initialIpDom.hudText.includes(expectedMaskedPrefix) &&
    initialIpDom.statusText.includes(expectedMaskedPrefix) &&
    !initialIpDom.hudText.includes(inFullIp) &&
    !initialIpDom.statusText.includes(inFullIp);
  if (!defaultIpMaskedInHudAndStatus) {
    errors.push(
      `Default IP masking mismatch: expected '${expectedMaskedPrefix}', got HUD='${initialIpDom.hudText}', status='${initialIpDom.statusText}'`
    );
  }

  // Click HUD mask button -> unmask in both HUD and Statusbar
  await mainWindow.webContents.executeJavaScript(
    `(() => { document.querySelector('[data-testid="hud-ip-mask-btn"]')?.click(); return true; })()`,
    true
  );
  await settleRendererAndViewport(mainWindow, 80);
  const unmaskedIpDom = await readIpTexts();
  const unmaskedToggleShowsFullIpInBoth =
    Boolean(inFullIp) &&
    unmaskedIpDom.hudText.includes(inFullIp) &&
    unmaskedIpDom.statusText.includes(inFullIp);
  if (!unmaskedToggleShowsFullIpInBoth) {
    errors.push(
      `IP unmask toggle failed: expected full IP '${inFullIp}', got HUD='${unmaskedIpDom.hudText}', status='${unmaskedIpDom.statusText}'`
    );
  }

  // Click bottom statusbar IP -> re-mask in both!
  await mainWindow.webContents.executeJavaScript(
    `(() => { document.querySelector('[data-testid="status-exit-ip"]')?.click(); return true; })()`,
    true
  );
  await settleRendererAndViewport(mainWindow, 80);
  const remaskedIpDom = await readIpTexts();
  const remaskedToggleRestored =
    remaskedIpDom.hudText.includes(expectedMaskedPrefix) &&
    remaskedIpDom.statusText.includes(expectedMaskedPrefix);
  if (!remaskedToggleRestored) {
    errors.push('Re-masking IP from bottom status bar did not sync HUD & status bar');
  }

  // Verify real-time target clock across all 4 IANA timezones
  const clocksByCage: Record<
    string,
    { expectedTimezone: string; renderedText: string; valid: boolean }
  > = {};
  for (const spec of fourSpecs) {
    manager.switchCage(spec.id);
    await settleRendererAndViewport(mainWindow, 80);
    const clockText = (await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="status-target-clock"]')?.textContent || ''`,
      true
    )) as string;
    const valid = isRenderedClockMatchingTimezone(clockText, spec.timezone);
    clocksByCage[spec.id] = {
      expectedTimezone: spec.timezone,
      renderedText: clockText.trim(),
      valid
    };
    if (!valid) {
      errors.push(
        `Status bar target clock mismatch for ${spec.id} (${spec.timezone}): rendered '${clockText}'`
      );
    }
  }
  const allFourTimezoneClocksAccurate = Object.values(clocksByCage).every((c) => c.valid);

  // Verify 3 default preset nurture bookmarks in DOM
  manager.switchCage('cage-in-v01');
  await settleRendererAndViewport(mainWindow, 80);
  const domBookmarkUrls = (await mainWindow.webContents.executeJavaScript(
    `Array.from(document.querySelectorAll('[data-testid="preset-bookmarks-bar"] button[data-bookmark-url]')).map((el) => el.getAttribute('data-bookmark-url') || '')`,
    true
  )) as string[];
  const expectedBookmarkUrls = PRESET_BOOKMARKS.map((b) => b.url);
  const bookmarksComplete =
    domBookmarkUrls.length === expectedBookmarkUrls.length &&
    expectedBookmarkUrls.every((u, idx) => domBookmarkUrls[idx] === u);
  if (!bookmarksComplete) {
    errors.push(
      `Preset bookmarks DOM mismatch: expected ${JSON.stringify(expectedBookmarkUrls)}, got ${JSON.stringify(domBookmarkUrls)}`
    );
  }

  // Verify Kill Switch HUD + Status Bar + Actual Network Cutoff Linkage across 4 cages
  await mainWindow.webContents.executeJavaScript(
    `(() => { document.querySelector('[data-testid="hud-kill-switch-btn"]')?.click(); return true; })()`,
    true
  );
  const ksEngageDeadline = Date.now() + 2000;
  while (
    !manager.getManagedCage('cage-in-v01').killSwitchEngaged &&
    Date.now() < ksEngageDeadline
  ) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await settleRendererAndViewport(mainWindow, 80);

  const ksEngagedDom = (await mainWindow.webContents.executeJavaScript(
    `(() => ({
      hudText: document.querySelector('[data-testid="region-lock-hud"]')?.textContent || '',
      statusConnText: document.querySelector('[data-testid="status-proxy-connection"]')?.textContent || ''
    }))()`,
    true
  )) as { hudText: string; statusConnText: string };

  const killSwitchEngagedHudAndStatusLinked =
    manager.getManagedCage('cage-in-v01').killSwitchEngaged &&
    ksEngagedDom.hudText.includes('断流') &&
    ksEngagedDom.statusConnText.includes('断流');

  const [inFetchWhileKilled, usFetchOk, jpFetchOk, sgFetchOk] = await Promise.all([
    runQuickFetchCheck(
      manager.getActiveTab('cage-in-v01')!.view.webContents,
      `${probeJsonUrl}?ks=in_${Date.now()}`
    ),
    runQuickFetchCheck(
      manager.getActiveTab('cage-us-v01')!.view.webContents,
      `${probeJsonUrl}?ks=us_${Date.now()}`
    ),
    runQuickFetchCheck(
      manager.getActiveTab('cage-jp-v01')!.view.webContents,
      `${probeJsonUrl}?ks=jp_${Date.now()}`
    ),
    runQuickFetchCheck(
      manager.getActiveTab('cage-sg-v01')!.view.webContents,
      `${probeJsonUrl}?ks=sg_${Date.now()}`
    )
  ]);

  const killSwitchBlockedTargetCageTraffic = !inFetchWhileKilled;
  const killSwitchPreservedOtherThreeCages = usFetchOk && jpFetchOk && sgFetchOk;

  if (
    !killSwitchEngagedHudAndStatusLinked ||
    !killSwitchBlockedTargetCageTraffic ||
    !killSwitchPreservedOtherThreeCages
  ) {
    errors.push(
      `Kill Switch linkage failure: domLinked=${killSwitchEngagedHudAndStatusLinked} (${JSON.stringify(ksEngagedDom)}), inBlocked=${killSwitchBlockedTargetCageTraffic}, othersHealthy=${killSwitchPreservedOtherThreeCages}`
    );
  }

  // Disengage Kill Switch via HUD button -> verify recovery
  await mainWindow.webContents.executeJavaScript(
    `(() => { document.querySelector('[data-testid="hud-kill-switch-btn"]')?.click(); return true; })()`,
    true
  );
  const ksDisengageDeadline = Date.now() + 2000;
  while (
    manager.getManagedCage('cage-in-v01').killSwitchEngaged &&
    Date.now() < ksDisengageDeadline
  ) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await settleRendererAndViewport(mainWindow, 80);

  const inRecoveredFetch = await runQuickFetchCheck(
    manager.getActiveTab('cage-in-v01')!.view.webContents,
    `${probeJsonUrl}?ks=in_recovered_${Date.now()}`
  );
  const recoveredHudText = (await mainWindow.webContents.executeJavaScript(
    `document.querySelector('[data-testid="region-lock-hud"]')?.textContent || ''`,
    true
  )) as string;
  const killSwitchDisengagedRecovered =
    !manager.getManagedCage('cage-in-v01').killSwitchEngaged &&
    inRecoveredFetch &&
    recoveredHudText.includes('Locked');
  if (!killSwitchDisengagedRecovered) {
    errors.push(
      `Kill Switch recovery failed: engaged=${manager.getManagedCage('cage-in-v01').killSwitchEngaged}, fetchOk=${inRecoveredFetch}, hud='${recoveredHudText}'`
    );
  }

  // Verify Dark <-> Light theme toggle
  const themeBefore = (await mainWindow.webContents.executeJavaScript(
    `document.documentElement.dataset.theme || 'dark'`,
    true
  )) as string;
  await mainWindow.webContents.executeJavaScript(
    `(() => { document.querySelector('[data-testid="theme-toggle-btn"]')?.click(); return true; })()`,
    true
  );
  await settleRendererAndViewport(mainWindow, 60);
  const themeToggled = (await mainWindow.webContents.executeJavaScript(
    `document.documentElement.dataset.theme || ''`,
    true
  )) as string;
  await mainWindow.webContents.executeJavaScript(
    `(() => { document.querySelector('[data-testid="theme-toggle-btn"]')?.click(); return true; })()`,
    true
  );
  await settleRendererAndViewport(mainWindow, 60);
  const themeRestored = (await mainWindow.webContents.executeJavaScript(
    `document.documentElement.dataset.theme || ''`,
    true
  )) as string;
  const themeToggleVerified =
    themeBefore !== themeToggled && themeRestored === themeBefore;
  if (!themeToggleVerified) {
    errors.push(
      `Theme toggle check failed: before=${themeBefore}, toggled=${themeToggled}, restored=${themeRestored}`
    );
  }

  const report: Step15VerificationReport = {
    ok: errors.length === 0,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    electronVersion: process.versions.electron,
    chromeVersion: manager.chromeVersion,
    arch: process.arch,
    daemonPid: engineClient.daemonPid,
    socketPath: engineClient.socketPath,
    socketMode: engineClient.socketModeOctal,
    fourCageSwitch: {
      cageIds: fourSpecs.map((s) => s.id),
      countries: fourSpecs.map((s) => s.countryCode),
      cagesTelemetry,
      allFourIsolatedAndLocked,
      switchIterations: switchSamples.length,
      samplesMs: switchSamples,
      minMs: sortedSwitch[0] ?? 0,
      avgMs: Number((switchSum / Math.max(1, sortedSwitch.length)).toFixed(3)),
      p50Ms: percentile(sortedSwitch, 50),
      p95Ms: percentile(sortedSwitch, 95),
      p99Ms,
      maxMs: sortedSwitch[sortedSwitch.length - 1] ?? 0,
      p99BudgetMs,
      p99WithinBudget,
      hibernationVerified
    },
    viewportGeometry: {
      cases: geometryCases,
      modalHidWebContentsView,
      modalCloseRestoredWebContentsView,
      allCasesAligned
    },
    hudAndStatusBar: {
      defaultIpMaskedInHudAndStatus,
      maskedSampleText: initialIpDom.hudText.trim(),
      unmaskedToggleShowsFullIpInBoth,
      unmaskedSampleText: unmaskedIpDom.hudText.trim(),
      remaskedToggleRestored,
      clocksByCage,
      allFourTimezoneClocksAccurate,
      bookmarkCountInDom: domBookmarkUrls.length,
      bookmarksComplete,
      killSwitchEngagedHudAndStatusLinked,
      killSwitchBlockedTargetCageTraffic,
      killSwitchPreservedOtherThreeCages,
      killSwitchDisengagedRecovered,
      themeToggleVerified
    },
    memoryRedline: {
      ...memSnapshot,
      activeConcurrentCages: activeOnlineCages,
      budgetLimitGB: 2.5
    },
    errors
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  return report;
}
