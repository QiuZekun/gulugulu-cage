import type { BrowserWindow, WebContents } from 'electron';
import fs from 'node:fs';
import { MOCK_INSPECT_URL, type WorkbenchStateSnapshot } from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { EngineHostClient } from './engineHostClient';

export interface Step22ElectronLinkageReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  gracefulWithoutContainer: {
    hibernatedCleanly: boolean;
    wokeCleanly: boolean;
  };
  linkedContainerFreezeThaw: {
    cageId: string;
    anchorPid: number | null;
    cgroupPath: string | null;
    machineId: string | null;
    preFreezeDeltaUsec: number;
    frozenFlagDuringHibernate: number;
    frozenWindowSampleMs: number;
    frozenDeltaUsec: number;
    rendererReportedContainerFrozen: boolean;
    sidebarRenderedFrozenBadge: boolean;
    thawedFlagAfterWake: number;
    postWakeDeltaUsec: number;
    rendererRestoredTabsAfterWake: number;
  };
  gracefulWithStoppedVM: {
    hibernatedCleanly: boolean;
    wokeCleanly: boolean;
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

export async function runStep22ElectronVerification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  outputPath?: string;
}): Promise<Step22ElectronLinkageReport> {
  const { mainWindow, engineClient, manager, outputPath } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;

  for (const existing of [...manager.getCageOrder()]) {
    await manager.deleteCageProfile(existing, { autoActivateNext: false });
  }

  const targetUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;

  await manager.createCageProfile({
    id: 'cage-in-1',
    name: '印度开发笼',
    countryCode: 'IN',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    startUrl: targetUrl,
    proxy: {
      proxyUrl: liveMode
        ? (process.env.CAGE_IN_PROXY || process.env.CAGE_A_PROXY || '').trim()
        : 'mock://in'
    }
  });

  await manager.createCageProfile({
    id: 'cage-us-1',
    name: '美区开发笼',
    countryCode: 'US',
    timezone: 'America/Los_Angeles',
    locale: 'en-US',
    startUrl: targetUrl,
    proxy: {
      proxyUrl: liveMode
        ? (process.env.CAGE_US_PROXY || process.env.CAGE_B_PROXY || '').trim()
        : 'mock://us'
    }
  });

  const [pfIn, pfUs] = await Promise.all([
    manager.activateCage('cage-in-1', targetUrl),
    manager.activateCage('cage-us-1', targetUrl)
  ]);

  if (!pfIn.ok || pfIn.blocked || !pfUs.ok || pfUs.blocked) {
    errors.push(
      `Failed activating cages in Electron Step 2.2 linkage check: IN=${JSON.stringify(pfIn)}, US=${JSON.stringify(pfUs)}`
    );
  }

  for (const cid of ['cage-in-1', 'cage-us-1']) {
    const tab = manager.getActiveTab(cid);
    if (tab) {
      await waitForTabLoaded(tab.view.webContents, liveMode ? 25000 : 10000);
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Graceful degradation when headless VM is running but NO container started for cage-us-1
  // ---------------------------------------------------------------------------
  const usAfterHibState = (await mainWindow.webContents.executeJavaScript(
    `window.gulugulu.hibernateCage('cage-us-1')`,
    true
  )) as WorkbenchStateSnapshot;
  const usHibSnap = usAfterHibState.cages['cage-us-1'];
  const noContainerHibernatedCleanly = Boolean(
    usHibSnap &&
      usHibSnap.hibernated === true &&
      usHibSnap.tabs.length === 0 &&
      usHibSnap.containerRunning === false &&
      usHibSnap.containerFrozen === false
  );
  if (!noContainerHibernatedCleanly) {
    errors.push(
      `Graceful hibernate without started container failed: ${JSON.stringify(usHibSnap)}`
    );
  }

  const usAfterWakeState = (await mainWindow.webContents.executeJavaScript(
    `window.gulugulu.wakeCage('cage-us-1')`,
    true
  )) as WorkbenchStateSnapshot;
  const usWakeSnap = usAfterWakeState.cages['cage-us-1'];
  const usWokenTab = manager.getActiveTab('cage-us-1');
  if (usWokenTab) {
    await waitForTabLoaded(usWokenTab.view.webContents, liveMode ? 25000 : 10000);
  }
  const noContainerWokeCleanly = Boolean(
    usWakeSnap &&
      usWakeSnap.hibernated === false &&
      usWakeSnap.tabs.length === 1 &&
      usWakeSnap.containerRunning === false &&
      usWakeSnap.containerFrozen === false
  );
  if (!noContainerWokeCleanly) {
    errors.push(`Graceful wake without started container failed: ${JSON.stringify(usWakeSnap)}`);
  }

  // ---------------------------------------------------------------------------
  // 2. Synchronized Electron hibernateCage/wakeCage <-> Guest cgroup.freeze/thaw on cage-in-1
  // ---------------------------------------------------------------------------
  const startedIn = await manager.startCageContainer('cage-in-1');
  if (
    !startedIn.running ||
    startedIn.frozen !== 0 ||
    startedIn.timezone !== 'Asia/Kolkata' ||
    startedIn.locale !== 'en_IN.UTF-8'
  ) {
    errors.push(`Unexpected startCageContainer('cage-in-1') status: ${JSON.stringify(startedIn)}`);
  }

  // Spawn a 100% CPU busy loop inside cage-in-1 so cpu.stat usage_usec actively climbs until frozen
  const spawnBusyRes = await engineClient.execInCage({
    cage_id: 'cage-in-1',
    argv: [
      '/bin/sh',
      '-c',
      'nohup python3 -c "x = 0\nwhile True:\n x = (x + 1) & 0xFFFFFFFF" >/dev/null 2>&1 </dev/null & echo BUSY_STARTED'
    ],
    timeout_s: 5.0
  });
  if (spawnBusyRes.exit_code !== 0 || !spawnBusyRes.stdout.includes('BUSY_STARTED')) {
    errors.push(`Failed spawning CPU busy worker in cage-in-1: ${JSON.stringify(spawnBusyRes)}`);
  }

  const preS1 = await engineClient.getContainerStatus('cage-in-1');
  await new Promise((r) => setTimeout(r, 250));
  const preS2 = await engineClient.getContainerStatus('cage-in-1');
  const preFreezeDeltaUsec =
    Number(preS2.usage_usec ?? preS2.cpu_stat?.usage_usec ?? 0) -
    Number(preS1.usage_usec ?? preS1.cpu_stat?.usage_usec ?? 0);
  if (preFreezeDeltaUsec <= 50_000) {
    errors.push(
      `Expected cage-in-1 usage_usec to climb rapidly before Electron hibernate, got delta=${preFreezeDeltaUsec}usec`
    );
  }

  // Trigger hibernateCage('cage-in-1') via Renderer preload IPC!
  const inAfterHibState = (await mainWindow.webContents.executeJavaScript(
    `window.gulugulu.hibernateCage('cage-in-1')`,
    true
  )) as WorkbenchStateSnapshot;
  const inHibSnap = inAfterHibState.cages['cage-in-1'];
  const rendererReportedContainerFrozen = Boolean(
    inHibSnap &&
      inHibSnap.hibernated === true &&
      inHibSnap.tabs.length === 0 &&
      inHibSnap.containerRunning === true &&
      inHibSnap.containerFrozen === true
  );
  if (!rendererReportedContainerFrozen) {
    errors.push(
      `Renderer state after hibernateCage('cage-in-1') did not report containerFrozen=true: ${JSON.stringify(inHibSnap)}`
    );
  }

  await new Promise((r) => setTimeout(r, 80));
  const sidebarCardText = (await mainWindow.webContents.executeJavaScript(
    `(() => {
      const card = document.querySelector('[data-testid="cage-switch-cage-in-1"]');
      return card ? (card.textContent || '') : '';
    })()`,
    true
  )) as string;
  const sidebarRenderedFrozenBadge =
    sidebarCardText.includes('已冷冻') || sidebarCardText.includes('❄️');
  if (!sidebarRenderedFrozenBadge) {
    errors.push(
      `Sidebar card for cage-in-1 did not render frozen visual state: '${sidebarCardText}'`
    );
  }

  // Sample cgroup.events frozen==1 and cpu.stat usage_usec delta across 600ms while hibernated
  const frozenT0 = Date.now();
  const frozenSt1 = await engineClient.getContainerStatus('cage-in-1');
  await new Promise((r) => setTimeout(r, 600));
  const frozenSt2 = await engineClient.getContainerStatus('cage-in-1');
  const frozenWindowSampleMs = Date.now() - frozenT0;
  const frozenFlagDuringHibernate = frozenSt2.frozen;
  const frozenDeltaUsec =
    Number(frozenSt2.usage_usec ?? frozenSt2.cpu_stat?.usage_usec ?? 0) -
    Number(frozenSt1.usage_usec ?? frozenSt1.cpu_stat?.usage_usec ?? 0);

  if (frozenSt1.frozen !== 1 || frozenSt2.frozen !== 1 || frozenDeltaUsec !== 0) {
    errors.push(
      `Container cage-in-1 was not zero-CPU frozen during Electron hibernate: st1.frozen=${frozenSt1.frozen}, st2.frozen=${frozenSt2.frozen}, deltaUsec=${frozenDeltaUsec}`
    );
  }

  // Trigger wakeCage('cage-in-1') via Renderer preload IPC -> must thaw container AND restore tab!
  const inAfterWakeState = (await mainWindow.webContents.executeJavaScript(
    `window.gulugulu.wakeCage('cage-in-1')`,
    true
  )) as WorkbenchStateSnapshot;
  const inWakeSnap = inAfterWakeState.cages['cage-in-1'];
  const inWokenTab = manager.getActiveTab('cage-in-1');
  if (inWokenTab) {
    await waitForTabLoaded(inWokenTab.view.webContents, liveMode ? 25000 : 10000);
  }

  const thawedSt1 = await engineClient.getContainerStatus('cage-in-1');
  await new Promise((r) => setTimeout(r, 250));
  const thawedSt2 = await engineClient.getContainerStatus('cage-in-1');
  const postWakeDeltaUsec =
    Number(thawedSt2.usage_usec ?? thawedSt2.cpu_stat?.usage_usec ?? 0) -
    Number(thawedSt1.usage_usec ?? thawedSt1.cpu_stat?.usage_usec ?? 0);

  if (
    !inWakeSnap ||
    inWakeSnap.hibernated !== false ||
    inWakeSnap.containerRunning !== true ||
    inWakeSnap.containerFrozen !== false ||
    inWakeSnap.tabs.length !== 1 ||
    thawedSt2.frozen !== 0 ||
    postWakeDeltaUsec <= 50_000
  ) {
    errors.push(
      `Wake/thaw linkage failed on cage-in-1: snap=${JSON.stringify(inWakeSnap)}, thawedFrozen=${thawedSt2.frozen}, postWakeDeltaUsec=${postWakeDeltaUsec}`
    );
  }

  await engineClient.destroyContainer('cage-in-1', { purgeData: true });

  // ---------------------------------------------------------------------------
  // 3. Graceful degradation when headless micro-VM itself is stopped
  // ---------------------------------------------------------------------------
  await engineClient.stopHeadlessVM();

  const stoppedHibState = (await mainWindow.webContents.executeJavaScript(
    `window.gulugulu.hibernateCage('cage-us-1')`,
    true
  )) as WorkbenchStateSnapshot;
  const stoppedHibOk = Boolean(
    stoppedHibState.cages['cage-us-1']?.hibernated === true &&
      stoppedHibState.cages['cage-us-1']?.containerRunning === false &&
      stoppedHibState.cages['cage-us-1']?.containerFrozen === false
  );

  const stoppedWakeState = (await mainWindow.webContents.executeJavaScript(
    `window.gulugulu.wakeCage('cage-us-1')`,
    true
  )) as WorkbenchStateSnapshot;
  const stoppedWakeOk = Boolean(
    stoppedWakeState.cages['cage-us-1']?.hibernated === false &&
      stoppedWakeState.cages['cage-us-1']?.tabs.length === 1
  );

  if (!stoppedHibOk || !stoppedWakeOk) {
    errors.push(
      `Graceful degradation with stopped VM failed: hibOk=${stoppedHibOk}, wakeOk=${stoppedWakeOk}`
    );
  }

  const report: Step22ElectronLinkageReport = {
    ok: errors.length === 0,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    gracefulWithoutContainer: {
      hibernatedCleanly: noContainerHibernatedCleanly,
      wokeCleanly: noContainerWokeCleanly
    },
    linkedContainerFreezeThaw: {
      cageId: 'cage-in-1',
      anchorPid: startedIn.anchor_pid ?? null,
      cgroupPath: startedIn.cgroup_path ?? null,
      machineId: startedIn.machine_id ?? null,
      preFreezeDeltaUsec,
      frozenFlagDuringHibernate,
      frozenWindowSampleMs,
      frozenDeltaUsec,
      rendererReportedContainerFrozen,
      sidebarRenderedFrozenBadge,
      thawedFlagAfterWake: thawedSt2.frozen,
      postWakeDeltaUsec,
      rendererRestoredTabsAfterWake: inWakeSnap?.tabs.length ?? 0
    },
    gracefulWithStoppedVM: {
      hibernatedCleanly: stoppedHibOk,
      wokeCleanly: stoppedWakeOk
    },
    errors
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
