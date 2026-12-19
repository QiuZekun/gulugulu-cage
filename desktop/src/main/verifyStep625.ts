import { app, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { EngineReclaimMemoryResult } from '../shared/types';
import {
  type AutoReclaimDiagnostics,
  type CageBrowserManager
} from './cageBrowserManager';
import {
  HEADLESS_IDLE_BALLOON_TARGET_MB,
  type EngineHostClient
} from './engineHostClient';

// Anti-Hang Hard Rule #2: Top-level uncaughtException / unhandledRejection & 180s hard timeout exit
if (
  process.argv.includes('--verify-step-6.2.5') ||
  process.argv.includes('--verify-step-6.2.5-electron')
) {
  process.on('uncaughtException', (err) => {
    console.error('[verify-step-6.2.5] uncaughtException:', err);
    app.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[verify-step-6.2.5] unhandledRejection:', reason);
    app.exit(1);
  });
  const topLevelHardTimer = setTimeout(() => {
    console.error('TIMEOUT');
    app.exit(1);
  }, 180000);
  topLevelHardTimer.unref();
}

export interface Step625VerifyContext {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  screenshotDir?: string;
  outputPath?: string;
}

interface EngineSettingsGeometryAudit {
  theme: 'dark' | 'light';
  windowWidth: number;
  windowHeight: number;
  popoverFound: boolean;
  sectionFound: boolean;
  reclaimBtnFound: boolean;
  verifyBtnFound: boolean;
  guideBtnFound: boolean;
  resultToastFound: boolean;
  zeroHorizontalOverflow: boolean;
  allButtonsInsideSection: boolean;
  toastInsideSection: boolean;
  reclaimBtnText: string;
  resultToastText: string;
}

export interface Step625VerificationReport {
  ok: boolean;
  configuredTimers: {
    emptyPtyReclaimDelayMs: number;
    ptyIdleReclaimMs: number;
    ptyIdleReclaimCooldownMs: number;
  };
  standbyGuard: {
    vmStayedStopped: boolean;
    ipcReturnedGracefulIdle: boolean;
    uiStandbyToastText: string;
    uiStandbyToastMatched: boolean;
  };
  manualReclaim: {
    reclaimed: boolean;
    balloonPulsed: boolean;
    beforeMB: number;
    afterMB: number;
    reclaimedMB: number;
    reclaimedCachedMB: number;
    statusbarEngineBeforeText: string;
    statusbarEngineAfterText: string;
    statusbarTotalBeforeText: string;
    statusbarTotalAfterText: string;
    statusbarEngineDropped: boolean;
    uiToastText: string;
    uiToastMatched: boolean;
    compactToastText: string;
    compactToastMatched: boolean;
  };
  idleAutoReclaim: {
    triggeredAutomatically: boolean;
    beforeMB: number;
    afterMB: number;
    reclaimedMB: number;
    reclaimedCachedMB: number;
    ptySessionSurvived: boolean;
    postIdleCommandOutputMatched: boolean;
    idleTriggerCountImmediatelyAfter: number;
    idleTriggerCountAfterExtraWait: number;
    noRepeatThrashConfirmed: boolean;
  };
  closeAllPtyAutoReclaim: {
    triggeredAutomatically: boolean;
    closeTriggerCount: number;
    beforeVmFootprintMB: number;
    afterVmFootprintMB: number;
    finalBalloonTargetMB: number;
    balloonReturnedTo448MB: boolean;
  };
  timerLifecycleCleanup: {
    armedBeforeStopVm: boolean;
    clearedAfterStopVm: boolean;
  };
  dualThemeGeometry: {
    dark: EngineSettingsGeometryAudit | null;
    light: EngineSettingsGeometryAudit | null;
    bothThemesZeroOverflow: boolean;
  };
  finalDiagnostics: AutoReclaimDiagnostics;
  screenshots: string[];
  errors: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs: number,
  pollMs = 80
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

async function settleFrames(win: BrowserWindow, waitMs = 180): Promise<void> {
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

async function capturePngScreenshot(
  win: BrowserWindow,
  screenshotDir: string | undefined,
  filename: string,
  screenshots: string[]
): Promise<void> {
  if (!screenshotDir) {
    return;
  }
  await settleFrames(win, 200);
  let img = await win.capturePage();
  if (img.isEmpty()) {
    img = await win.webContents.capturePage();
  }
  const fullPath = path.join(screenshotDir, filename);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, img.toPNG());
  screenshots.push(fullPath);
}

async function switchWorkbenchTheme(
  win: BrowserWindow,
  manager: CageBrowserManager,
  mode: 'dark' | 'light'
): Promise<void> {
  manager.setThemeBackground(mode);
  await win.webContents.executeJavaScript(
    `(() => {
      const btn = document.querySelector(${JSON.stringify(
        mode === 'light'
          ? '[data-testid="settings-theme-light"]'
          : '[data-testid="settings-theme-dark"]'
      )});
      if (btn instanceof HTMLElement) {
        btn.click();
      } else {
        document.documentElement.setAttribute('data-theme', ${JSON.stringify(mode)});
      }
      return true;
    })()`,
    true
  );
  await settleFrames(win, 180);
}

async function ensureSettingsPopoverOpenAndScrolled(win: BrowserWindow): Promise<void> {
  await win.webContents.executeJavaScript(
    `(() => {
      const pop = document.querySelector('[data-testid="workbench-settings-popover"]');
      if (!pop || !pop.classList.contains('is-open')) {
        const btn = document.querySelector('[data-testid="workbench-settings-btn"]');
        if (btn instanceof HTMLElement) {
          btn.click();
        }
      }
      return true;
    })()`,
    true
  );
  await waitForCondition(
    () =>
      win.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="workbench-settings-popover"].is-open'))`,
        true
      ),
    4000
  );
  await win.webContents.executeJavaScript(
    `(() => {
      const sec = document.querySelector('[data-testid="settings-engine-section"]');
      if (sec instanceof HTMLElement) {
        sec.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
      return true;
    })()`,
    true
  );
  await settleFrames(win, 160);
}

async function closeSettingsPopoverIfOpen(win: BrowserWindow): Promise<void> {
  await win.webContents.executeJavaScript(
    `(() => {
      const pop = document.querySelector('[data-testid="workbench-settings-popover"]');
      if (pop && pop.classList.contains('is-open')) {
        const backdrop = document.querySelector('[data-testid="settings-popover-backdrop"]');
        if (backdrop instanceof HTMLElement) {
          backdrop.click();
        }
      }
      return true;
    })()`,
    true
  );
  await settleFrames(win, 120);
}

async function auditSettingsEngineSectionGeometry(
  win: BrowserWindow,
  theme: 'dark' | 'light'
): Promise<EngineSettingsGeometryAudit> {
  await win.webContents.executeJavaScript(
    `(() => {
      const sec = document.querySelector('[data-testid="settings-engine-section"]');
      if (sec instanceof HTMLElement) {
        sec.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
      return true;
    })()`,
    true
  );
  await settleFrames(win, 140);

  return (await win.webContents.executeJavaScript(
    `(() => {
      const pop = document.querySelector('[data-testid="workbench-settings-popover"]');
      const sec = document.querySelector('[data-testid="settings-engine-section"]');
      const reclaimBtn = document.querySelector('[data-testid="settings-reclaim-memory-btn"]');
      const verifyBtn = document.querySelector('[data-testid="settings-verify-engine-btn"]');
      const guideBtn = document.querySelector('[data-testid="open-guide-modal-btn"]');
      const toast = document.querySelector('[data-testid="settings-reclaim-result"]');

      const popRect = pop instanceof HTMLElement ? pop.getBoundingClientRect() : null;
      const secRect = sec instanceof HTMLElement ? sec.getBoundingClientRect() : null;

      const fitsHorizontally = (el) => {
        if (!(el instanceof HTMLElement) || !secRect || !popRect) return false;
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          r.left >= secRect.left - 1.5 &&
          r.right <= secRect.right + 1.5 &&
          r.left >= popRect.left - 1.5 &&
          r.right <= popRect.right + 1.5 &&
          el.scrollWidth <= el.clientWidth + 2
        );
      };

      const popNoOverflow =
        pop instanceof HTMLElement ? pop.scrollWidth <= pop.clientWidth + 2 : false;
      const secNoOverflow =
        sec instanceof HTMLElement ? sec.scrollWidth <= sec.clientWidth + 2 : false;

      return {
        theme: ${JSON.stringify(theme)},
        windowWidth: window.innerWidth,
        windowHeight: window.innerHeight,
        popoverFound: Boolean(pop),
        sectionFound: Boolean(sec),
        reclaimBtnFound: Boolean(reclaimBtn),
        verifyBtnFound: Boolean(verifyBtn),
        guideBtnFound: Boolean(guideBtn),
        resultToastFound: Boolean(toast),
        zeroHorizontalOverflow: popNoOverflow && secNoOverflow,
        allButtonsInsideSection:
          fitsHorizontally(reclaimBtn) &&
          fitsHorizontally(verifyBtn) &&
          fitsHorizontally(guideBtn),
        toastInsideSection: fitsHorizontally(toast),
        reclaimBtnText: reclaimBtn ? (reclaimBtn.textContent || '').trim() : '',
        resultToastText: toast ? (toast.textContent || '').trim() : ''
      };
    })()`,
    true
  )) as EngineSettingsGeometryAudit;
}

function parseStatusbarEngineMB(text: string): number | null {
  const m = /无头底座\s+(\d+)\s*MB/.exec(text);
  return m ? Number(m[1]) : null;
}

export async function runStep625Verification(
  ctx: Step625VerifyContext
): Promise<Step625VerificationReport> {
  const { mainWindow, engineClient, manager, screenshotDir, outputPath } = ctx;
  const errors: string[] = [];
  const screenshots: string[] = [];

  const initialDiag = manager.getAutoReclaimDiagnostics();
  const report: Step625VerificationReport = {
    ok: false,
    configuredTimers: {
      emptyPtyReclaimDelayMs: initialDiag.emptyPtyReclaimDelayMs,
      ptyIdleReclaimMs: initialDiag.ptyIdleReclaimMs,
      ptyIdleReclaimCooldownMs: initialDiag.ptyIdleReclaimCooldownMs
    },
    standbyGuard: {
      vmStayedStopped: false,
      ipcReturnedGracefulIdle: false,
      uiStandbyToastText: '',
      uiStandbyToastMatched: false
    },
    manualReclaim: {
      reclaimed: false,
      balloonPulsed: false,
      beforeMB: 0,
      afterMB: 0,
      reclaimedMB: 0,
      reclaimedCachedMB: 0,
      statusbarEngineBeforeText: '',
      statusbarEngineAfterText: '',
      statusbarTotalBeforeText: '',
      statusbarTotalAfterText: '',
      statusbarEngineDropped: false,
      uiToastText: '',
      uiToastMatched: false,
      compactToastText: '',
      compactToastMatched: false
    },
    idleAutoReclaim: {
      triggeredAutomatically: false,
      beforeMB: 0,
      afterMB: 0,
      reclaimedMB: 0,
      reclaimedCachedMB: 0,
      ptySessionSurvived: false,
      postIdleCommandOutputMatched: false,
      idleTriggerCountImmediatelyAfter: 0,
      idleTriggerCountAfterExtraWait: 0,
      noRepeatThrashConfirmed: false
    },
    closeAllPtyAutoReclaim: {
      triggeredAutomatically: false,
      closeTriggerCount: 0,
      beforeVmFootprintMB: 0,
      afterVmFootprintMB: 0,
      finalBalloonTargetMB: 0,
      balloonReturnedTo448MB: false
    },
    timerLifecycleCleanup: {
      armedBeforeStopVm: false,
      clearedAfterStopVm: false
    },
    dualThemeGeometry: {
      dark: null,
      light: null,
      bothThemesZeroOverflow: false
    },
    finalDiagnostics: initialDiag,
    screenshots,
    errors
  };

  try {
    // Enforce minimum supported 1080x680 window geometry for button-wrap & overflow audit
    mainWindow.setContentSize(1080, 680);
    if (!mainWindow.isVisible()) {
      mainWindow.showInactive();
    }

    const uiReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="workbench-settings-btn"]'))`,
          true
        ),
      15000
    );
    if (!uiReady) {
      throw new Error('Workbench UI did not finish mounting within 15s');
    }

    const activeCageId = manager.getActiveCageId();
    if (!activeCageId) {
      throw new Error('No active cage initialized for Step 6.2.5 verification');
    }

    // =========================================================================
    // Phase 1: VM Standby (!vmRunning) Graceful No-Boot Guard
    // =========================================================================
    await manager.stopHeadlessVM();
    await manager.sampleMemoryFootprint(true);

    const standbyIpcRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.reclaimEngineMemory()`,
      true
    )) as EngineReclaimMemoryResult;
    report.standbyGuard.ipcReturnedGracefulIdle = Boolean(
      standbyIpcRes &&
        standbyIpcRes.ok === true &&
        standbyIpcRes.vmRunning === false &&
        standbyIpcRes.reclaimed === false
    );
    if (!report.standbyGuard.ipcReturnedGracefulIdle) {
      errors.push(
        `engine:reclaim-memory when VM stopped did not return graceful idle DTO: ${JSON.stringify(
          standbyIpcRes
        )}`
      );
    }

    await switchWorkbenchTheme(mainWindow, manager, 'dark');
    await ensureSettingsPopoverOpenAndScrolled(mainWindow);
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="settings-reclaim-memory-btn"]');
        if (btn instanceof HTMLElement) btn.click();
        return true;
      })()`,
      true
    );
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="settings-reclaim-result"]'))`,
          true
        ),
      4000
    );
    report.standbyGuard.uiStandbyToastText = String(
      await mainWindow.webContents.executeJavaScript(
        `(document.querySelector('[data-testid="settings-reclaim-result"]')?.textContent || '').trim()`,
        true
      )
    );
    report.standbyGuard.uiStandbyToastMatched =
      report.standbyGuard.uiStandbyToastText.includes(
        '无头底座当前待命，暂无闲置缓存需要释放'
      );
    if (!report.standbyGuard.uiStandbyToastMatched) {
      errors.push(
        `Unexpected standby toast text: '${report.standbyGuard.uiStandbyToastText}'`
      );
    }

    const postStandbyClickStatus = await engineClient.getStatus(false);
    report.standbyGuard.vmStayedStopped = !postStandbyClickStatus.vm_running;
    if (!report.standbyGuard.vmStayedStopped) {
      errors.push(
        'Clicking settings-reclaim-memory-btn while VM was stopped unexpectedly booted the VM'
      );
    }
    await closeSettingsPopoverIfOpen(mainWindow);

    // =========================================================================
    // Phase 2: Manual IPC & Settings Button Closed-Loop + Dual-Theme Screenshots
    // =========================================================================
    // Install renderer PTY output collector so Phase 3 & 4 can interact with the live PTY
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        window.__step625PtyOut = {};
        if (window.__step625PtyUnsub) {
          try { window.__step625PtyUnsub(); } catch (_) {}
        }
        const dec = new TextDecoder();
        window.__step625PtyUnsub = window.gulugulu.onPtyData((evt) => {
          const prev = window.__step625PtyOut[evt.sessionId] || '';
          const chunk = typeof evt.data === 'string' ? evt.data : dec.decode(evt.data);
          window.__step625PtyOut[evt.sessionId] = (prev + chunk).slice(-32768);
        });
        return true;
      })()`,
      true
    );

    const ptySession = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyCreate(${JSON.stringify({
        cageId: activeCageId,
        preset: 'bash',
        cols: 100,
        rows: 28
      })})`,
      true
    )) as { sessionId: string; guestPid: number };

    if (!ptySession?.sessionId) {
      throw new Error('Failed to create bash PTY session for Step 6.2.5');
    }

    // Write & read ~1.04 GB ext4 file inside Guest cage to populate clean Linux page cache
    const manualBurstExec = await engineClient.execInCage({
      cage_id: activeCageId,
      argv: [
        '/usr/bin/python3',
        '-c',
        `import os
p = os.path.join(os.environ["HOME"], ".gulu-step625-manual.bin")
chunk = (b"GULUGULU_STEP625_MANUAL_CACHE_" * 139811)[:4194304]
with open(p, "wb") as fw:
    for i in range(260):
        fw.write(bytes([i & 0xFF]) + chunk[1:])
    fw.flush()
    os.fsync(fw.fileno())
with open(p, "rb") as fr:
    while fr.read(4194304):
        pass`
      ],
      timeout_s: 45
    });
    if (!manualBurstExec.ok || manualBurstExec.exit_code !== 0) {
      throw new Error(
        `Failed generating manual page-cache burst in Guest: ${manualBurstExec.stderr}`
      );
    }

    await manager.sampleMemoryFootprint(true);
    await settleFrames(mainWindow, 160);

    report.manualReclaim.statusbarEngineBeforeText = String(
      await mainWindow.webContents.executeJavaScript(
        `(document.querySelector('[data-testid="status-engine-readonly"]')?.textContent || '').trim()`,
        true
      )
    );
    report.manualReclaim.statusbarTotalBeforeText = String(
      await mainWindow.webContents.executeJavaScript(
        `(document.querySelector('[data-testid="status-total-memory"]')?.textContent || '').trim()`,
        true
      )
    );

    await switchWorkbenchTheme(mainWindow, manager, 'dark');
    await ensureSettingsPopoverOpenAndScrolled(mainWindow);

    // Click the actual `settings-reclaim-memory-btn` in the renderer UI
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="settings-reclaim-memory-btn"]');
        if (btn instanceof HTMLElement) btn.click();
        return true;
      })()`,
      true
    );

    const manualReclaimFinished = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `(() => {
            const btn = document.querySelector('[data-testid="settings-reclaim-memory-btn"]');
            const toast = document.querySelector('[data-testid="settings-reclaim-result"]');
            return Boolean(btn && !btn.hasAttribute('disabled') && toast && (toast.textContent || '').includes('已释放'));
          })()`,
          true
        ),
      15000
    );

    await engineClient
      .execInCage({
        cage_id: activeCageId,
        argv: ['/bin/rm', '-f', `/data/cages/${activeCageId}/home/.gulu-step625-manual.bin`]
      })
      .catch(() => {});

    const manualDiag = manager.getAutoReclaimDiagnostics();
    const manualLast = manualDiag.lastResult;
    if (manualLast) {
      report.manualReclaim.reclaimed = manualLast.reclaimed;
      report.manualReclaim.balloonPulsed = manualLast.balloonPulsed;
      report.manualReclaim.beforeMB = manualLast.beforeMB;
      report.manualReclaim.afterMB = manualLast.afterMB;
      report.manualReclaim.reclaimedMB = manualLast.reclaimedMB;
      report.manualReclaim.reclaimedCachedMB = manualLast.reclaimedCachedMB;
    }

    await settleFrames(mainWindow, 180);
    report.manualReclaim.uiToastText = String(
      await mainWindow.webContents.executeJavaScript(
        `(document.querySelector('[data-testid="settings-reclaim-result"]')?.textContent || '').trim()`,
        true
      )
    );
    report.manualReclaim.uiToastMatched =
      /^✓ 已释放 \d+ MB 闲置缓存 · 底座 \d+ MB → \d+ MB$/.test(
        report.manualReclaim.uiToastText
      );

    report.manualReclaim.statusbarEngineAfterText = String(
      await mainWindow.webContents.executeJavaScript(
        `(document.querySelector('[data-testid="status-engine-readonly"]')?.textContent || '').trim()`,
        true
      )
    );
    report.manualReclaim.statusbarTotalAfterText = String(
      await mainWindow.webContents.executeJavaScript(
        `(document.querySelector('[data-testid="status-total-memory"]')?.textContent || '').trim()`,
        true
      )
    );

    const statusBeforeMB = parseStatusbarEngineMB(
      report.manualReclaim.statusbarEngineBeforeText
    );
    const statusAfterMB = parseStatusbarEngineMB(
      report.manualReclaim.statusbarEngineAfterText
    );
    report.manualReclaim.statusbarEngineDropped = Boolean(
      statusBeforeMB !== null &&
        statusAfterMB !== null &&
        statusAfterMB < statusBeforeMB - 250
    );

    if (
      !manualReclaimFinished ||
      !report.manualReclaim.reclaimed ||
      !report.manualReclaim.balloonPulsed ||
      !(report.manualReclaim.afterMB < report.manualReclaim.beforeMB) ||
      report.manualReclaim.reclaimedMB < 300 ||
      !report.manualReclaim.uiToastMatched ||
      !report.manualReclaim.statusbarEngineDropped
    ) {
      errors.push(
        `Manual UI/IPC reclaim assertion failed: res=${JSON.stringify(manualLast)}, toast='${
          report.manualReclaim.uiToastText
        }', statusbar='${report.manualReclaim.statusbarEngineBeforeText}'->'${
          report.manualReclaim.statusbarEngineAfterText
        }'`
      );
    }

    // Dual-Theme Geometry Audit & Real Screenshots (Dark + Light at 1080x680)
    const darkGeo = await auditSettingsEngineSectionGeometry(mainWindow, 'dark');
    report.dualThemeGeometry.dark = darkGeo;
    await capturePngScreenshot(
      mainWindow,
      screenshotDir,
      'step625-settings-dark-1080x680.png',
      screenshots
    );

    await switchWorkbenchTheme(mainWindow, manager, 'light');
    await ensureSettingsPopoverOpenAndScrolled(mainWindow);
    const lightGeo = await auditSettingsEngineSectionGeometry(mainWindow, 'light');
    report.dualThemeGeometry.light = lightGeo;
    await capturePngScreenshot(
      mainWindow,
      screenshotDir,
      'step625-settings-light-1080x680.png',
      screenshots
    );

    report.dualThemeGeometry.bothThemesZeroOverflow = Boolean(
      darkGeo.popoverFound &&
        darkGeo.sectionFound &&
        darkGeo.reclaimBtnFound &&
        darkGeo.verifyBtnFound &&
        darkGeo.guideBtnFound &&
        darkGeo.resultToastFound &&
        darkGeo.zeroHorizontalOverflow &&
        darkGeo.allButtonsInsideSection &&
        darkGeo.toastInsideSection &&
        lightGeo.popoverFound &&
        lightGeo.sectionFound &&
        lightGeo.reclaimBtnFound &&
        lightGeo.verifyBtnFound &&
        lightGeo.guideBtnFound &&
        lightGeo.resultToastFound &&
        lightGeo.zeroHorizontalOverflow &&
        lightGeo.allButtonsInsideSection &&
        lightGeo.toastInsideSection
    );
    if (!report.dualThemeGeometry.bothThemesZeroOverflow) {
      errors.push(
        `Dual-theme 1080x680 settings-engine-section geometry audit failed: dark=${JSON.stringify(
          darkGeo
        )}, light=${JSON.stringify(lightGeo)}`
      );
    }

    // Verify compact state toast (< 8 MB delta) when clicked again immediately
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="settings-reclaim-memory-btn"]');
        if (btn instanceof HTMLElement) btn.click();
        return true;
      })()`,
      true
    );
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `(() => {
            const btn = document.querySelector('[data-testid="settings-reclaim-memory-btn"]');
            const toast = document.querySelector('[data-testid="settings-reclaim-result"]');
            return Boolean(btn && !btn.hasAttribute('disabled') && toast && (toast.textContent || '').includes('紧凑状态'));
          })()`,
          true
        ),
      15000
    );
    report.manualReclaim.compactToastText = String(
      await mainWindow.webContents.executeJavaScript(
        `(document.querySelector('[data-testid="settings-reclaim-result"]')?.textContent || '').trim()`,
        true
      )
    );
    report.manualReclaim.compactToastMatched =
      /^✓ 底座内存已处于紧凑状态（当前 \d+ MB）$/.test(
        report.manualReclaim.compactToastText
      );
    if (!report.manualReclaim.compactToastMatched) {
      errors.push(
        `Compact toast did not match expected format: '${report.manualReclaim.compactToastText}'`
      );
    }

    await closeSettingsPopoverIfOpen(mainWindow);
    await switchWorkbenchTheme(mainWindow, manager, 'dark');

    // Install reusable page-cache burst helper script in cage home so PTY commands stay <100 chars
    const helperInstall = await engineClient.execInCage({
      cage_id: activeCageId,
      argv: [
        '/usr/bin/python3',
        '-c',
        `import os
script = """import os, sys
p = sys.argv[1]
blocks = int(sys.argv[2])
chunk = os.urandom(4 * 1024 * 1024)
with open(p, "wb") as fw:
    for i in range(blocks):
        fw.write(bytes([i & 0xFF]) + chunk[1:])
    fw.flush()
    os.fsync(fw.fileno())
with open(p, "rb") as fr:
    while fr.read(4 * 1024 * 1024):
        pass
"""
hp = os.path.join(os.environ["HOME"], ".gulu-step625-burst.py")
with open(hp, "w", encoding="utf-8") as f:
    f.write(script)
`
      ],
      timeout_s: 15
    });
    if (!helperInstall.ok || helperInstall.exit_code !== 0) {
      throw new Error(`Failed installing burst helper script: ${helperInstall.stderr}`);
    }

    // =========================================================================
    // Phase 3: Idle Timeout Auto-Reclaim (`pty_idle_60s` via short env window)
    // =========================================================================
    // Close Phase 2's PTY and immediately open a fresh PTY within the 1000ms debounce window:
    // - Verifies debounce cancellation (`all_pty_closed` stays 0 when user opens a new tab)
    // - Restores active PTY Virtio-Balloon ceiling to 1792 MB (`HEADLESS_ACTIVE_PTY_BALLOON_TARGET_MB`)
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyClose(${JSON.stringify(ptySession.sessionId)})`,
      true
    );
    const idlePtySession = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyCreate(${JSON.stringify({
        cageId: activeCageId,
        preset: 'bash',
        cols: 100,
        rows: 28
      })})`,
      true
    )) as { sessionId: string; guestPid: number };
    if (!idlePtySession?.sessionId) {
      throw new Error('Failed to create Phase 3 bash PTY session');
    }

    const idleCountBefore = manager.getAutoReclaimDiagnostics().reclaimCounts.pty_idle_60s;

    // Wait for initial bash prompt to settle, then run ~960 MB page-cache burst *through the live bash PTY*
    await sleep(250);
    await mainWindow.webContents.executeJavaScript(
      `(() => { window.__step625PtyOut[${JSON.stringify(idlePtySession.sessionId)}] = ''; return true; })()`,
      true
    );
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyWrite(${JSON.stringify(
        idlePtySession.sessionId
      )}, 'python3 "$HOME/.gulu-step625-burst.py" "$HOME/.gulu-step625-idle.bin" 240 && echo "GULU_IDLE_READY_$((30+12))"\\n')`,
      true
    );

    const idleBurstReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean((window.__step625PtyOut[${JSON.stringify(
            idlePtySession.sessionId
          )}] || '').includes('GULU_IDLE_READY_42'))`,
          true
        ),
      35000
    );
    if (!idleBurstReady) {
      throw new Error('PTY page-cache burst command did not complete within 35s');
    }

    // Now stay 100% quiet (zero PTY input/output) and wait for automatic `pty_idle_60s` trigger
    const idleTriggered = await waitForCondition(
      () =>
        manager.getAutoReclaimDiagnostics().reclaimCounts.pty_idle_60s >=
        idleCountBefore + 1,
      Math.max(12000, initialDiag.ptyIdleReclaimMs * 3 + 3000)
    );
    report.idleAutoReclaim.triggeredAutomatically = idleTriggered;

    const afterIdleDiag = manager.getAutoReclaimDiagnostics();
    report.idleAutoReclaim.idleTriggerCountImmediatelyAfter =
      afterIdleDiag.reclaimCounts.pty_idle_60s;
    if (afterIdleDiag.lastResult && afterIdleDiag.lastResult.trigger === 'pty_idle_60s') {
      report.idleAutoReclaim.beforeMB = afterIdleDiag.lastResult.beforeMB;
      report.idleAutoReclaim.afterMB = afterIdleDiag.lastResult.afterMB;
      report.idleAutoReclaim.reclaimedMB = afterIdleDiag.lastResult.reclaimedMB;
      report.idleAutoReclaim.reclaimedCachedMB =
        afterIdleDiag.lastResult.reclaimedCachedMB;
    }

    // Anti-thrash check: remain idle for another 1.4x idle window and assert trigger count does NOT increment again!
    await sleep(Math.max(3600, Math.round(initialDiag.ptyIdleReclaimMs * 1.35)));
    const postExtraWaitDiag = manager.getAutoReclaimDiagnostics();
    report.idleAutoReclaim.idleTriggerCountAfterExtraWait =
      postExtraWaitDiag.reclaimCounts.pty_idle_60s;
    report.idleAutoReclaim.noRepeatThrashConfirmed =
      idleTriggered &&
      report.idleAutoReclaim.idleTriggerCountAfterExtraWait ===
        report.idleAutoReclaim.idleTriggerCountImmediatelyAfter &&
      !postExtraWaitDiag.ptyIdleTimerArmed;

    // Verify PTY session is 100% alive and interactive after automatic idle reclaim!
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyWrite(${JSON.stringify(
        idlePtySession.sessionId
      )}, 'rm -f "$HOME/.gulu-step625-idle.bin" && echo "GULU_PTY_SURVIVED_$((19+23))"\\n')`,
      true
    );
    const ptySurvivedOutput = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean((window.__step625PtyOut[${JSON.stringify(
            idlePtySession.sessionId
          )}] || '').includes('GULU_PTY_SURVIVED_42'))`,
          true
        ),
      10000
    );
    const liveSessionsAfterIdle = manager.ptyManager.listSessions(activeCageId);
    const activePtySnap = liveSessionsAfterIdle.find(
      (s) => s.sessionId === idlePtySession.sessionId
    );
    report.idleAutoReclaim.postIdleCommandOutputMatched = ptySurvivedOutput;
    report.idleAutoReclaim.ptySessionSurvived = Boolean(
      ptySurvivedOutput && activePtySnap && !activePtySnap.exited
    );

    if (
      !report.idleAutoReclaim.triggeredAutomatically ||
      !(report.idleAutoReclaim.afterMB < report.idleAutoReclaim.beforeMB) ||
      report.idleAutoReclaim.reclaimedMB < 300 ||
      !report.idleAutoReclaim.noRepeatThrashConfirmed ||
      !report.idleAutoReclaim.ptySessionSurvived
    ) {
      errors.push(
        `Idle auto-reclaim assertion failed: ${JSON.stringify(report.idleAutoReclaim)}`
      );
    }

    // =========================================================================
    // Phase 4: Close All Terminals Auto-Reclaim (`all_pty_closed` + 448 MB Balloon)
    // =========================================================================
    const closeCountBefore =
      manager.getAutoReclaimDiagnostics().reclaimCounts.all_pty_closed;

    await mainWindow.webContents.executeJavaScript(
      `(() => { window.__step625PtyOut[${JSON.stringify(idlePtySession.sessionId)}] = ''; return true; })()`,
      true
    );
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyWrite(${JSON.stringify(
        idlePtySession.sessionId
      )}, 'python3 "$HOME/.gulu-step625-burst.py" "$HOME/.gulu-step625-close.bin" 120 && echo "GULU_CLOSE_READY_$((30+12))"\\n')`,
      true
    );
    const closeBurstReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean((window.__step625PtyOut[${JSON.stringify(
            idlePtySession.sessionId
          )}] || '').includes('GULU_CLOSE_READY_42'))`,
          true
        ),
      30000
    );
    if (!closeBurstReady) {
      throw new Error('Close-PTY page-cache burst command did not complete within 30s');
    }

    const beforeCloseFootprint = await manager.sampleMemoryFootprint(true);
    report.closeAllPtyAutoReclaim.beforeVmFootprintMB =
      beforeCloseFootprint.vmServicePhysFootprintMB;

    // Close the last PTY session -> should deflate Guest to 448 MB & auto-trigger `all_pty_closed`
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyClose(${JSON.stringify(idlePtySession.sessionId)})`,
      true
    );

    const closeAutoTriggered = await waitForCondition(
      () =>
        manager.getAutoReclaimDiagnostics().reclaimCounts.all_pty_closed >=
        closeCountBefore + 1,
      Math.max(10000, initialDiag.emptyPtyReclaimDelayMs * 3 + 5000)
    );
    report.closeAllPtyAutoReclaim.triggeredAutomatically = closeAutoTriggered;
    report.closeAllPtyAutoReclaim.closeTriggerCount =
      manager.getAutoReclaimDiagnostics().reclaimCounts.all_pty_closed;

    const afterCloseStatus = await engineClient.getStatus(true);
    const afterCloseFootprint = await manager.sampleMemoryFootprint(true);
    report.closeAllPtyAutoReclaim.afterVmFootprintMB =
      afterCloseFootprint.vmServicePhysFootprintMB;
    report.closeAllPtyAutoReclaim.finalBalloonTargetMB = Number(
      afterCloseStatus.balloon_target_mb ?? 0
    );
    report.closeAllPtyAutoReclaim.balloonReturnedTo448MB =
      report.closeAllPtyAutoReclaim.finalBalloonTargetMB ===
      HEADLESS_IDLE_BALLOON_TARGET_MB;

    await engineClient
      .execInCage({
        cage_id: activeCageId,
        argv: [
          '/bin/rm',
          '-f',
          `/data/cages/${activeCageId}/home/.gulu-step625-close.bin`,
          `/data/cages/${activeCageId}/home/.gulu-step625-burst.py`
        ]
      })
      .catch(() => {});

    if (
      !report.closeAllPtyAutoReclaim.triggeredAutomatically ||
      !report.closeAllPtyAutoReclaim.balloonReturnedTo448MB ||
      !(
        report.closeAllPtyAutoReclaim.afterVmFootprintMB <
        report.closeAllPtyAutoReclaim.beforeVmFootprintMB
      ) ||
      report.closeAllPtyAutoReclaim.afterVmFootprintMB > 540
    ) {
      errors.push(
        `Close-all-PTY auto-reclaim assertion failed: ${JSON.stringify(
          report.closeAllPtyAutoReclaim
        )}`
      );
    }

    // =========================================================================
    // Phase 5: Timer Lifecycle Cleanup on `stopHeadlessVM()`
    // =========================================================================
    const quickSession = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyCreate(${JSON.stringify({
        cageId: activeCageId,
        preset: 'bash',
        cols: 80,
        rows: 24
      })})`,
      true
    )) as { sessionId: string };
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyClose(${JSON.stringify(quickSession.sessionId)})`,
      true
    );
    report.timerLifecycleCleanup.armedBeforeStopVm =
      manager.getAutoReclaimDiagnostics().emptyPtyTimerArmed;
    await manager.stopHeadlessVM();
    const stoppedDiag = manager.getAutoReclaimDiagnostics();
    report.timerLifecycleCleanup.clearedAfterStopVm =
      !stoppedDiag.emptyPtyTimerArmed && !stoppedDiag.ptyIdleTimerArmed;
    if (
      !report.timerLifecycleCleanup.armedBeforeStopVm ||
      !report.timerLifecycleCleanup.clearedAfterStopVm
    ) {
      errors.push(
        `Timer lifecycle cleanup on stopHeadlessVM failed: ${JSON.stringify(
          report.timerLifecycleCleanup
        )}`
      );
    }

    report.finalDiagnostics = manager.getAutoReclaimDiagnostics();
    report.ok = errors.length === 0;
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
    report.finalDiagnostics = manager.getAutoReclaimDiagnostics();
    report.ok = false;
  }

  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outputPath), JSON.stringify(report, null, 2), 'utf8');
  }

  return report;
}
