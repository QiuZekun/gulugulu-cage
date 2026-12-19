import { clipboard, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_INSPECT_URL, MOCK_JSON_URL } from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { EngineHostClient } from './engineHostClient';

interface GeometryCaseAudit {
  phase: string;
  contentWidth: number;
  contentHeight: number;
  terminalVisible: boolean;
  terminalLeft: number;
  terminalRight: number;
  terminalWidth: number;
  resizerWidth: number;
  browserDomLeft: number;
  browserDomWidth: number;
  nativeViewBounds: { x: number; y: number; width: number; height: number };
  xtermCols: number;
  xtermRows: number;
  zeroOverlap: boolean;
  zeroOutOfBounds: boolean;
  zeroGapAligned: boolean;
}

interface DualCageSameOriginAudit {
  cageId: string;
  expectedTimezone: string;
  webJsTimezone: string;
  webJsUtcOffsetMinutes: number;
  ptyDateTzAndOffset: string;
  ptyUtcOffsetMinutes: number;
  timezoneMatches100Percent: boolean;
  webExitCountry: string;
  webExitIp: string;
  ptyExitCountry: string;
  ptyExitIp: string;
  exitIdentityMatches100Percent: boolean;
  ptyWorkspaceEntries: string[];
  ptyDefaultCwd: string;
  workspaceIsolated: boolean;
}

export interface Step24ElectronVerificationReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  autoColdStartFromUi: {
    vmStoppedBeforeClick: boolean;
    vmAutoBootedOnTerminalOpen: boolean;
    inContainerAutoStarted: boolean;
    initialSessionCwd: string;
  };
  dualCageSameOrigin: {
    india: DualCageSameOriginAudit | null;
    us: DualCageSameOriginAudit | null;
  };
  ptyFeaturesAndCleanReap: {
    resize132x42SttyOutput: string;
    agyShortcutLaunched: boolean;
    agyRealTuiBufferType: string;
    agyRealTuiRendererMode: string;
    agyManualFromBashRendered: boolean;
    agyTabTitleReusedAfterClose: boolean;
    activePtySessionsMatchedAfterTabClose: boolean;
    balloonTargetDuringPtyMB: number;
    balloonTargetIdleReclaimedMB: number;
    terminalFocusPreservedAgainstWebView: boolean;
    agyVersionInXterm: string;
    ctrlCSigintInterrupted: boolean;
    cmdCCopiedSelection: boolean;
    cmdKClearedBuffer: boolean;
    perCageTabIsolationVerified: boolean;
    postCloseInProcessCount: number;
    postCloseUsProcessCount: number;
    zeroOrphansAfterClose: boolean;
  };
  splitGeometryCases: GeometryCaseAudit[];
  allGeometryAligned: boolean;
  errors: string[];
}

function parsePosixNumericTzOffsetToJsMinutes(dateOutput: string): number {
  // `date +%Z/%z` outputs e.g. `IST/+0530` or `PST/-0800` or `PDT/-0700`.
  // Note: JS `Date.getTimezoneOffset()` returns `-330` for `+0530` and `+480` for `-0800`.
  const m = dateOutput.match(/([+-])(\d{2})(\d{2})\b/);
  if (!m) {
    return Number.NaN;
  }
  const sign = m[1] === '+' ? 1 : -1;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  const eastMinutes = sign * (hh * 60 + mm);
  return -eastMinutes;
}

async function waitForCondition<T>(
  probe: () => Promise<T | null | false>,
  timeoutMs: number,
  intervalMs = 45
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await probe();
    if (val !== null && val !== false) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

export async function runStep24ElectronVerification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  outputPath?: string;
}): Promise<Step24ElectronVerificationReport> {
  const { mainWindow, engineClient, manager, outputPath } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;

  const tempWorkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gulugulu-24-electron-'));
  const projInDir = path.join(tempWorkRoot, 'proj-in-agy');
  const projUsDir = path.join(tempWorkRoot, 'proj-us-agy');
  fs.mkdirSync(projInDir, { recursive: true });
  fs.mkdirSync(projUsDir, { recursive: true });
  fs.writeFileSync(path.join(projInDir, 'india_only.txt'), 'INDIA_WORKSPACE_OK\n', 'utf8');
  fs.writeFileSync(path.join(projUsDir, 'us_only.txt'), 'US_WORKSPACE_OK\n', 'utf8');

  let vmStoppedBeforeClick = false;
  let vmAutoBootedOnTerminalOpen = false;
  let inContainerAutoStarted = false;
  let initialSessionCwd = '';

  let indiaAudit: DualCageSameOriginAudit | null = null;
  let usAudit: DualCageSameOriginAudit | null = null;

  let resize132x42SttyOutput = '';
  let agyShortcutLaunched = false;
  let agyRealTuiBufferType = '';
  let agyRealTuiRendererMode = '';
  let agyManualFromBashRendered = false;
  let agyTabTitleReusedAfterClose = false;
  let activePtySessionsMatchedAfterTabClose = false;
  let balloonTargetDuringPtyMB = 0;
  let balloonTargetIdleReclaimedMB = 0;
  let terminalFocusPreservedAgainstWebView = false;
  let agyVersionInXterm = '';
  let ctrlCSigintInterrupted = false;
  let cmdCCopiedSelection = false;
  let cmdKClearedBuffer = false;
  let perCageTabIsolationVerified = false;
  let postCloseInProcessCount = -1;
  let postCloseUsProcessCount = -1;
  let zeroOrphansAfterClose = false;
  const splitGeometryCases: GeometryCaseAudit[] = [];

  interface RendererXtermDiagnostic {
    sessionId: string;
    cageId: string;
    cols: number;
    rows: number;
    bufferType: 'normal' | 'alternate';
    rendererMode: 'webgl' | 'dom-fallback';
    hasDomFocus: boolean;
    webglCanvasWidth: number;
    webglCanvasHeight: number;
    webglCssWidth: number;
    webglCssHeight: number;
    bufferText: string;
  }

  const getXtermDiagnostic = async (
    sessionId: string
  ): Promise<RendererXtermDiagnostic | null> => {
    return (await mainWindow.webContents.executeJavaScript(
      `window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(sessionId)}) ?? null`,
      true
    )) as RendererXtermDiagnostic | null;
  };

  const getXtermBuffer = async (sessionId: string): Promise<string> => {
    const diag = await getXtermDiagnostic(sessionId);
    return diag?.bufferText ?? '';
  };

  const isRealAgyTuiDiagnostic = (diag: RendererXtermDiagnostic | null): boolean => {
    if (!diag || diag.bufferType !== 'alternate') {
      return false;
    }
    if (
      diag.rendererMode === 'webgl' &&
      (diag.webglCanvasWidth <= 0 ||
        diag.webglCanvasHeight <= 0 ||
        diag.webglCssWidth < 200 ||
        diag.webglCssHeight < 150)
    ) {
      return false;
    }
    const txt = diag.bufferText;
    return (
      txt.includes('Antigravity CLI') &&
      (txt.includes('Select login method') || txt.includes('Continue with Google')) &&
      !txt.includes('✦ Google Antigravity CLI (agy')
    );
  };

  const runCommandInPtyAndCaptureMarker = async (
    sessionId: string,
    tag: string,
    shellCmd: string,
    timeoutMs = 10000
  ): Promise<string> => {
    const startMark = `__B_${tag}__`;
    const endMark = `__E_${tag}__`;
    // Build marker dynamically in printf so the echoed input line itself never matches `startMark...endMark`!
    const wrapped = `printf '__B_%s__\\n' '${tag}'; ${shellCmd}; printf '\\n__E_%s__\\n' '${tag}'\n`;
    manager.ptyManager.write(sessionId, wrapped);

    const matched = await waitForCondition(async () => {
      const text = await getXtermBuffer(sessionId);
      const sIdx = text.lastIndexOf(startMark);
      if (sIdx === -1) {
        return null;
      }
      const eIdx = text.indexOf(endMark, sIdx + startMark.length);
      if (eIdx === -1) {
        return null;
      }
      return text.slice(sIdx + startMark.length, eIdx).trim();
    }, timeoutMs);

    if (matched === null) {
      const latestDiag = await getXtermDiagnostic(sessionId);
      const latestBuf = latestDiag?.bufferText ?? '';
      throw new Error(
        `Timed out waiting for PTY command '${shellCmd}' (${tag}) in ${sessionId} (priorErrors=${JSON.stringify(errors)}, diag=${JSON.stringify({
          bufferType: latestDiag?.bufferType,
          rendererMode: latestDiag?.rendererMode,
          cols: latestDiag?.cols,
          rows: latestDiag?.rows
        })}). Buffer tail:\n${latestBuf.slice(-600)}`
      );
    }
    return matched;
  };

  const captureGeometryCase = async (
    phase: string,
    activeSessionId?: string
  ): Promise<GeometryCaseAudit> => {
    await new Promise((r) => setTimeout(r, 90));
    const domInfo = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const pane = document.querySelector('[data-testid="terminal-split-pane"]');
        const resizer = document.querySelector('[data-testid="terminal-split-resizer"]');
        const browser = document.querySelector('[data-testid="browser-viewport"]');
        const statusbar = document.querySelector('[data-testid="workbench-statusbar"]');
        const paneStyle = pane ? window.getComputedStyle(pane) : null;
        const termVisible = Boolean(pane && paneStyle && paneStyle.display !== 'none');
        const pRect = termVisible && pane ? pane.getBoundingClientRect() : { left: 0, right: 0, width: 0, height: 0 };
        const rRect = resizer ? resizer.getBoundingClientRect() : { left: 0, right: 0, width: 0, height: 0 };
        const bRect = browser ? browser.getBoundingClientRect() : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
        const sRect = statusbar ? statusbar.getBoundingClientRect() : { top: window.innerHeight };
        const diag = ${activeSessionId ? `window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(activeSessionId)})` : 'null'};
        return {
          winW: window.innerWidth,
          winH: window.innerHeight,
          termVisible,
          terminalLeft: Math.round(pRect.left),
          terminalRight: Math.round(pRect.right),
          terminalWidth: Math.round(pRect.width),
          resizerLeft: Math.round(rRect.left),
          resizerRight: Math.round(rRect.right),
          resizerWidth: Math.round(rRect.width),
          browserLeft: Math.round(bRect.left),
          browserTop: Math.round(bRect.top),
          browserWidth: Math.round(bRect.width),
          browserHeight: Math.round(bRect.height),
          statusbarTop: Math.round(sRect.top),
          xtermCols: diag?.cols ?? 0,
          xtermRows: diag?.rows ?? 0
        };
      })()`,
      true
    )) as {
      winW: number;
      winH: number;
      termVisible: boolean;
      terminalLeft: number;
      terminalRight: number;
      terminalWidth: number;
      resizerLeft: number;
      resizerRight: number;
      resizerWidth: number;
      browserLeft: number;
      browserTop: number;
      browserWidth: number;
      browserHeight: number;
      statusbarTop: number;
      xtermCols: number;
      xtermRows: number;
    };

    const contentBounds = mainWindow.getContentBounds();
    const mounted = manager.getMountedView();
    const nativeBounds = mounted
      ? mounted.getBounds()
      : { x: 0, y: 0, width: 0, height: 0 };

    const zeroOverlap = domInfo.termVisible
      ? domInfo.terminalWidth >= 300 &&
        domInfo.terminalRight <= nativeBounds.x &&
        domInfo.resizerRight <= nativeBounds.x
      : domInfo.terminalWidth === 0;

    const zeroOutOfBounds =
      nativeBounds.x >= 0 &&
      nativeBounds.y >= 0 &&
      nativeBounds.width >= 300 &&
      nativeBounds.height >= 200 &&
      nativeBounds.x + nativeBounds.width <= contentBounds.width &&
      nativeBounds.y + nativeBounds.height <= contentBounds.height;

    const zeroGapAligned =
      Math.abs(nativeBounds.x - domInfo.browserLeft) <= 1 &&
      Math.abs(nativeBounds.width - domInfo.browserWidth) <= 1 &&
      Math.abs(nativeBounds.x + nativeBounds.width - contentBounds.width) <= 1 &&
      Math.abs(nativeBounds.y + nativeBounds.height - domInfo.statusbarTop) <= 1;

    return {
      phase,
      contentWidth: contentBounds.width,
      contentHeight: contentBounds.height,
      terminalVisible: domInfo.termVisible,
      terminalLeft: domInfo.terminalLeft,
      terminalRight: domInfo.terminalRight,
      terminalWidth: domInfo.terminalWidth,
      resizerWidth: domInfo.resizerWidth,
      browserDomLeft: domInfo.browserLeft,
      browserDomWidth: domInfo.browserWidth,
      nativeViewBounds: nativeBounds,
      xtermCols: domInfo.xtermCols,
      xtermRows: domInfo.xtermRows,
      zeroOverlap,
      zeroOutOfBounds,
      zeroGapAligned
    };
  };

  try {
    // 1. Setup clean dual cages: 🇮🇳 India (`Asia/Kolkata`) & 🇺🇸 US (`America/Los_Angeles`) with isolated VirtioFS mounts
    for (const existing of [...manager.getCageOrder()]) {
      await manager.deleteCageProfile(existing, { autoActivateNext: false });
    }

    const startUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
    await manager.createCageProfile({
      id: 'cage-in-1',
      name: '🇮🇳 印度 AI 开发笼',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      startUrl,
      proxy: {
        proxyUrl: liveMode
          ? (process.env.CAGE_IN_PROXY || process.env.CAGE_A_PROXY || '').trim()
          : 'mock://in'
      },
      workspaceMounts: [
        {
          name: 'proj-in-agy',
          hostPath: projInDir,
          readOnly: false
        }
      ]
    });

    await manager.createCageProfile({
      id: 'cage-us-1',
      name: '🇺🇸 美区 AI 开发笼',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      startUrl,
      proxy: {
        proxyUrl: liveMode
          ? (process.env.CAGE_US_PROXY || process.env.CAGE_B_PROXY || '').trim()
          : 'mock://us'
      },
      workspaceMounts: [
        {
          name: 'proj-us-agy',
          hostPath: projUsDir,
          readOnly: false
        }
      ]
    });

    await Promise.all([
      manager.activateCage('cage-in-1', startUrl),
      manager.activateCage('cage-us-1', startUrl)
    ]);
    manager.switchCage('cage-in-1');

    // Wait for both WebContentsViews to finish initial page load
    await new Promise((r) => setTimeout(r, 350));

    // Geometry Case 1: Collapsed full-width browser baseline
    const geomCollapsedBefore = await captureGeometryCase('1-collapsed-initial');
    splitGeometryCases.push(geomCollapsedBefore);

    // 2. Deliberately STOP the headless VM first so we prove One-Click Auto Cold-Boot + 5-NS Container Ready when clicking Terminal in UI!
    const stoppedSnap = await engineClient.stopHeadlessVM();
    vmStoppedBeforeClick = !stoppedSnap.vm_running;
    if (!vmStoppedBeforeClick) {
      errors.push(`Expected headless VM to stop before UI auto-ready test: ${JSON.stringify(stoppedSnap)}`);
    }

    // Click `[💻 终端 / agy]` button in top HUD!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-terminal-btn"]')?.click(); true;`,
      true
    );

    const autoInSession = await waitForCondition(async () => {
      const list = manager.ptyManager.listSessions('cage-in-1');
      return list.length >= 1 ? list[0] : null;
    }, 15000);

    if (!autoInSession) {
      throw new Error('Clicking [💻 终端 / agy] did not auto-boot VM + start container + open PTY session');
    }

    const postAutoStatus = await engineClient.getStatus(false);
    const inContStatus = await engineClient.getContainerStatus('cage-in-1');
    vmAutoBootedOnTerminalOpen = Boolean(postAutoStatus.vm_running);
    inContainerAutoStarted = Boolean(inContStatus.running);
    initialSessionCwd = autoInSession.cwd;

    if (!vmAutoBootedOnTerminalOpen || !inContainerAutoStarted) {
      errors.push(
        `Auto cold-start failed: vmRunning=${vmAutoBootedOnTerminalOpen}, containerRunning=${inContainerAutoStarted}`
      );
    }
    if (initialSessionCwd !== '/workspace/proj-in-agy') {
      errors.push(
        `Expected initial India PTY cwd '/workspace/proj-in-agy', got '${initialSessionCwd}'`
      );
    }

    // Geometry Case 2: Expanded default split view
    const geomExpandedDefault = await captureGeometryCase(
      '2-expanded-default',
      autoInSession.sessionId
    );
    splitGeometryCases.push(geomExpandedDefault);
    const colsBeforeWiden = geomExpandedDefault.xtermCols;

    // Geometry Case 3: Drag splitter +120px wider & verify live WebContentsView bounds + xterm FitAddon cols increase!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const resizer = document.querySelector('[data-testid="terminal-split-resizer"]');
        if (!resizer) throw new Error('missing terminal-split-resizer');
        const r = resizer.getBoundingClientRect();
        const startX = Math.round(r.left + 2);
        resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: startX, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: startX + 120, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: startX + 120, pointerId: 1 }));
        return true;
      })()`,
      true
    );
    await new Promise((r) => setTimeout(r, 80));
    const geomDraggedWider = await captureGeometryCase(
      '3-dragged-wider-+120px',
      autoInSession.sessionId
    );
    splitGeometryCases.push(geomDraggedWider);
    if (geomDraggedWider.xtermCols <= colsBeforeWiden) {
      errors.push(
        `Expected xterm FitAddon cols to increase after widening split (+120px): before=${colsBeforeWiden}, after=${geomDraggedWider.xtermCols}`
      );
    }

    // Geometry Case 4: Drag splitter -150px narrower
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const resizer = document.querySelector('[data-testid="terminal-split-resizer"]');
        if (!resizer) throw new Error('missing terminal-split-resizer');
        const r = resizer.getBoundingClientRect();
        const startX = Math.round(r.left + 2);
        resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: startX, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: startX - 150, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: startX - 150, pointerId: 1 }));
        return true;
      })()`,
      true
    );
    await new Promise((r) => setTimeout(r, 80));
    const geomDraggedNarrower = await captureGeometryCase(
      '4-dragged-narrower--150px',
      autoInSession.sessionId
    );
    splitGeometryCases.push(geomDraggedNarrower);

    // 3. Real `agy` TUI Render + Dynamic Balloon (>= 1536 MB) + Tab Title Reuse + Zero-Leak Tab Close + Focus Preservation
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="launch-agy-btn"]')?.click(); true;`,
      true
    );

    const agyInSession1 = await waitForCondition(async () => {
      const list = manager.ptyManager.listSessions('cage-in-1');
      return list.find((s) => s.preset === 'agy') ?? null;
    }, 10000);

    if (!agyInSession1) {
      errors.push('[✦ 启动 agy] button did not create an agy PTY session in cage-in-1');
    } else {
      if (agyInSession1.title !== '✦ Antigravity') {
        errors.push(`Expected first agy tab title '✦ Antigravity', got '${agyInSession1.title}'`);
      }

      const realTuiDiag = await waitForCondition(async () => {
        const diag = await getXtermDiagnostic(agyInSession1.sessionId);
        return isRealAgyTuiDiagnostic(diag) ? diag : null;
      }, 10000);

      if (!realTuiDiag) {
        const lastDiag = await getXtermDiagnostic(agyInSession1.sessionId);
        errors.push(
          `[✦ 启动 agy] did not render real alternate-screen agy TUI in xterm.js: ${JSON.stringify(lastDiag)}`
        );
      } else {
        agyRealTuiBufferType = realTuiDiag.bufferType;
        agyRealTuiRendererMode = realTuiDiag.rendererMode;

        // Verify interactive arrow-key navigation inside real `agy` TUI (`\x1b[B` Down Arrow)
        manager.ptyManager.write(agyInSession1.sessionId, '\x1b[B');
        const postArrowDiag = await waitForCondition(async () => {
          const d = await getXtermDiagnostic(agyInSession1.sessionId);
          return d && d.bufferType === 'alternate' && d.bufferText.includes('Use enterprise SSO')
            ? d
            : null;
        }, 4000);
        agyShortcutLaunched = Boolean(postArrowDiag);
        if (!agyShortcutLaunched) {
          errors.push('agy TUI did not stay interactive after sending Down Arrow key');
        }
      }

      // Verify Virtio-Balloon dynamically expanded to >= 1536 MB during active PTY sessions
      const activeBalloonSnap = await waitForCondition(async () => {
        const st = await engineClient.getStatus(false);
        const b = Number(st.balloon_target_mb ?? 0);
        return b >= 1536 ? b : null;
      }, 4000);
      balloonTargetDuringPtyMB = activeBalloonSnap ?? Number((await engineClient.getStatus(false)).balloon_target_mb ?? 0);
      if (balloonTargetDuringPtyMB < 1536) {
        errors.push(
          `Expected balloon_target_mb >= 1536 during active PTY / agy session, got ${balloonTargetDuringPtyMB}`
        );
      }

      // Verify terminal keyboard focus is held by mainWindow / xterm textarea and NOT stolen by WebContentsView
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const pane = document.querySelector('[data-testid="terminal-split-pane"]');
          pane?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
          return true;
        })()`,
        true
      );
      await new Promise((r) => setTimeout(r, 60));
      // Trigger mountActiveTabView() paths (modal toggle false / viewport bounds update) while terminal is focused
      manager.setViewportBounds(manager.getViewportBounds());
      const focusDiag = await getXtermDiagnostic(agyInSession1.sessionId);
      terminalFocusPreservedAgainstWebView =
        manager.isTerminalFocused() && Boolean(focusDiag?.hasDomFocus);
      if (!terminalFocusPreservedAgainstWebView) {
        errors.push(
          `Terminal keyboard focus was lost or stolen by WebContentsView: managerTerminalFocused=${manager.isTerminalFocused()}, hasDomFocus=${focusDiag?.hasDomFocus}`
        );
      }

      // Open a 2nd concurrent `agy` tab -> verify it gets `'✦ agy #2'`, then close BOTH `agy` tabs
      // via DOM `×` buttons -> verify `active_pty_sessions` immediately drops back to 1 (matching remaining bash tab)
      // AND reopening `agy` reuses the title `'✦ agy'` (NOT `'✦ agy #2'` or `'✦ agy #3'`)!
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="launch-agy-btn"]')?.click(); true;`,
        true
      );
      const agyInSession2 = await waitForCondition(async () => {
        const list = manager.ptyManager.listSessions('cage-in-1');
        return list.find((s) => s.preset === 'agy' && s.sessionId !== agyInSession1.sessionId) ?? null;
      }, 10000);

      const secondTitleWasHash2 = agyInSession2?.title === '✦ Antigravity #2';
      if (!secondTitleWasHash2) {
        errors.push(
          `Expected 2nd concurrent agy tab title '✦ Antigravity #2', got '${agyInSession2?.title ?? 'null'}'`
        );
      }

      // Close both `agyInSession1` and `agyInSession2` via actual UI close buttons
      for (const targetSid of [agyInSession1.sessionId, agyInSession2?.sessionId].filter(
        Boolean
      ) as string[]) {
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-session-id=${JSON.stringify(targetSid)}] .tab-close-btn')?.click(); true;`,
          true
        );
      }

      const leakedCheckOk = await waitForCondition(async () => {
        const feInList = manager.ptyManager.listSessions('cage-in-1');
        const st = await engineClient.getStatus(true);
        const hostActive = Number(st.active_pty_sessions ?? -1);
        const guestActive = Number(
          (st.guest_status as { active_pty_sessions?: number } | null)?.active_pty_sessions ?? -1
        );
        return feInList.length === 1 && hostActive === 1 && guestActive === 1 ? true : null;
      }, 4000);
      activePtySessionsMatchedAfterTabClose = Boolean(leakedCheckOk);
      if (!activePtySessionsMatchedAfterTabClose) {
        const st = await engineClient.getStatus(true);
        errors.push(
          `Closing running agy tabs leaked PTY sessions: frontendTabs=${manager.ptyManager.listSessions().length}, hostActive=${st.active_pty_sessions}, guestStatus=${JSON.stringify(st.guest_status)}`
        );
      }

      // Re-click `[✦ 启动 agy]` -> title MUST reuse `'✦ agy'` (not `'✦ agy #2'` / `'✦ agy #3'`) and render real TUI!
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="launch-agy-btn"]')?.click(); true;`,
        true
      );
      const agyReopened = await waitForCondition(async () => {
        const list = manager.ptyManager.listSessions('cage-in-1');
        return list.find((s) => s.preset === 'agy') ?? null;
      }, 10000);
      const reopenedTuiOk = agyReopened
        ? await waitForCondition(async () => {
            const d = await getXtermDiagnostic(agyReopened.sessionId);
            return isRealAgyTuiDiagnostic(d) ? true : null;
          }, 10000)
        : null;

      agyTabTitleReusedAfterClose =
        secondTitleWasHash2 && agyReopened?.title === '✦ Antigravity' && Boolean(reopenedTuiOk);
      if (!agyTabTitleReusedAfterClose) {
        errors.push(
          `Expected reopened agy tab to reuse title '✦ Antigravity' and render real TUI, got title='${agyReopened?.title ?? 'null'}', tuiOk=${Boolean(reopenedTuiOk)}`
        );
      }
    }

    // Switch to US cage in UI -> verify India's 2 terminal tabs are NOT shown in US cage's tabstrip!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="cage-switch-cage-us-1"]')?.click(); true;`,
      true
    );
    await new Promise((r) => setTimeout(r, 150));

    const usTabsBeforeCreate = (await mainWindow.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('[data-testid^="terminal-tab-"]')).filter((el) => !el.dataset.testid?.includes('close')).map((el) => el.getAttribute('data-cage-id'))`,
      true
    )) as string[];

    // Now click `+ bash` twice in US cage so both India (2 PTYs) and US (2 PTYs) have concurrent active PTYs!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="new-bash-tab-btn"]')?.click(); true;`,
      true
    );
    const usBash1 = await waitForCondition(async () => {
      const list = manager.ptyManager.listSessions('cage-us-1');
      return list.length >= 1 ? list[0] : null;
    }, 12000);
    if (!usBash1) {
      throw new Error('Failed creating first US bash PTY session');
    }

    // Verify manually typing `agy\r` inside an interactive `bash` tab ALSO renders the real alternate-screen `agy` TUI!
    await runCommandInPtyAndCaptureMarker(usBash1.sessionId, 'US_BASH_READY', 'echo BASH_READY');
    manager.ptyManager.write(usBash1.sessionId, 'agy\r');
    const bashManualAgyDiag = await waitForCondition(async () => {
      const d = await getXtermDiagnostic(usBash1.sessionId);
      return isRealAgyTuiDiagnostic(d) ? d : null;
    }, 10000);
    if (!bashManualAgyDiag) {
      const d = await getXtermDiagnostic(usBash1.sessionId);
      errors.push(`Typing 'agy\\r' inside bash did not render real agy TUI: ${JSON.stringify(d)}`);
    } else {
      // Exit manual `agy` cleanly via Ctrl+C back to normal bash prompt
      await new Promise((r) => setTimeout(r, 180));
      const returnedToNormalBash = await waitForCondition(async () => {
        const d = await getXtermDiagnostic(usBash1.sessionId);
        if (d && d.bufferType === 'normal') {
          return true;
        }
        manager.ptyManager.write(usBash1.sessionId, '\x03');
        return null;
      }, 5000);
      const postExitEcho = await runCommandInPtyAndCaptureMarker(
        usBash1.sessionId,
        'POST_MANUAL_AGY',
        'echo RETURNED_TO_BASH_OK'
      );
      agyManualFromBashRendered =
        Boolean(returnedToNormalBash) && postExitEcho.includes('RETURNED_TO_BASH_OK');
      if (!agyManualFromBashRendered) {
        errors.push('Exiting manual agy in bash via Ctrl+C did not return cleanly to normal bash');
      }
    }

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="new-bash-tab-btn"]')?.click(); true;`,
      true
    );
    const usBash2 = await waitForCondition(async () => {
      const list = manager.ptyManager.listSessions('cage-us-1');
      return list.length >= 2 ? list[1] : null;
    }, 10000);
    if (!usBash2) {
      throw new Error('Failed creating second concurrent US bash PTY session');
    }
    if (usBash1.title !== 'bash' || usBash2.title !== 'bash #2') {
      errors.push(
        `Expected US bash tab titles ['bash', 'bash #2'], got ['${usBash1.title}', '${usBash2.title}']`
      );
    }

    const usRenderedTabCages = (await mainWindow.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('[data-testid^="terminal-tab-"]')).filter((el) => !el.dataset.testid?.includes('close')).map((el) => el.getAttribute('data-cage-id'))`,
      true
    )) as string[];

    // Switch back to India cage and check rendered tab cage IDs
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="cage-switch-cage-in-1"]')?.click(); true;`,
      true
    );
    await new Promise((r) => setTimeout(r, 150));

    const inRenderedTabCages = (await mainWindow.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('[data-testid^="terminal-tab-"]')).filter((el) => !el.dataset.testid?.includes('close')).map((el) => el.getAttribute('data-cage-id'))`,
      true
    )) as string[];

    perCageTabIsolationVerified =
      usTabsBeforeCreate.length === 0 &&
      usRenderedTabCages.length === 2 &&
      usRenderedTabCages.every((c) => c === 'cage-us-1') &&
      inRenderedTabCages.length === 2 &&
      inRenderedTabCages.every((c) => c === 'cage-in-1');

    if (!perCageTabIsolationVerified) {
      errors.push(
        `Per-cage terminal tab isolation failed: usBefore=${JSON.stringify(usTabsBeforeCreate)}, usTabs=${JSON.stringify(usRenderedTabCages)}, inTabs=${JSON.stringify(inRenderedTabCages)}`
      );
    }

    // 4. Dual-Cage Concurrent PTY <-> Same-Cage WebContentsView 100% Same-Origin Audit
    const probeWebIdentity = async (
      cageId: string
    ): Promise<{ tz: string; offsetMin: number; country: string; ip: string }> => {
      const tab = manager.getActiveTab(cageId);
      if (!tab || tab.view.webContents.isDestroyed()) {
        throw new Error(`Missing active WebContentsView tab for ${cageId}`);
      }
      const probeUrl = liveMode ? 'https://ipinfo.io/json' : MOCK_JSON_URL;
      return (await tab.view.webContents.executeJavaScript(
        `(async () => {
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
          const offsetMin = new Date().getTimezoneOffset();
          const resp = await fetch(${JSON.stringify(probeUrl)}, { cache: 'no-store' });
          const body = await resp.json();
          return {
            tz,
            offsetMin,
            country: String(body.country || body.country_code || '').toUpperCase(),
            ip: String(body.ip || '')
          };
        })()`,
        true
      )) as { tz: string; offsetMin: number; country: string; ip: string };
    };

    const curlUrl = liveMode ? 'https://ipinfo.io/json' : MOCK_JSON_URL;
    const [webIn, webUs, ptyInProbeRaw, ptyUsProbeRaw] = await Promise.all([
      probeWebIdentity('cage-in-1'),
      probeWebIdentity('cage-us-1'),
      runCommandInPtyAndCaptureMarker(
        autoInSession.sessionId,
        'IN_ORIGIN',
        `python3 -c 'import json, os, subprocess; d = subprocess.check_output(["date", "+%Z/%z"], text=True).strip(); c = json.loads(subprocess.check_output(["curl", "-fsSL", "${curlUrl}"], text=True)); print(json.dumps({"date": d, "country": str(c.get("country") or "").upper(), "ip": str(c.get("ip") or ""), "ws": sorted(os.listdir("/workspace")), "cwd": os.getcwd()}))'`,
        15000
      ),
      runCommandInPtyAndCaptureMarker(
        usBash1.sessionId,
        'US_ORIGIN',
        `python3 -c 'import json, os, subprocess; d = subprocess.check_output(["date", "+%Z/%z"], text=True).strip(); c = json.loads(subprocess.check_output(["curl", "-fsSL", "${curlUrl}"], text=True)); print(json.dumps({"date": d, "country": str(c.get("country") or "").upper(), "ip": str(c.get("ip") or ""), "ws": sorted(os.listdir("/workspace")), "cwd": os.getcwd()}))'`,
        15000
      )
    ]);

    const ptyInObj = JSON.parse(ptyInProbeRaw.split('\n').pop()!.trim()) as {
      date: string;
      country: string;
      ip: string;
      ws: string[];
      cwd: string;
    };
    const ptyUsObj = JSON.parse(ptyUsProbeRaw.split('\n').pop()!.trim()) as {
      date: string;
      country: string;
      ip: string;
      ws: string[];
      cwd: string;
    };

    const ptyInOffset = parsePosixNumericTzOffsetToJsMinutes(ptyInObj.date);
    const ptyUsOffset = parsePosixNumericTzOffsetToJsMinutes(ptyUsObj.date);

    indiaAudit = {
      cageId: 'cage-in-1',
      expectedTimezone: 'Asia/Kolkata',
      webJsTimezone: webIn.tz,
      webJsUtcOffsetMinutes: webIn.offsetMin,
      ptyDateTzAndOffset: ptyInObj.date,
      ptyUtcOffsetMinutes: ptyInOffset,
      // Chromium ICU CLDR canonicalizes IANA 'Asia/Kolkata' to 'Asia/Calcutta' (UTC+05:30 = -330m)
      timezoneMatches100Percent:
        (webIn.tz === 'Asia/Kolkata' || webIn.tz === 'Asia/Calcutta') &&
        webIn.offsetMin === -330 &&
        ptyInOffset === webIn.offsetMin,
      webExitCountry: webIn.country,
      webExitIp: webIn.ip,
      ptyExitCountry: ptyInObj.country,
      ptyExitIp: ptyInObj.ip,
      exitIdentityMatches100Percent:
        webIn.country === 'IN' &&
        ptyInObj.country === 'IN' &&
        webIn.ip === ptyInObj.ip &&
        (liveMode || ptyInObj.ip === '103.21.244.10'),
      ptyWorkspaceEntries: ptyInObj.ws,
      ptyDefaultCwd: ptyInObj.cwd,
      workspaceIsolated:
        JSON.stringify(ptyInObj.ws) === JSON.stringify(['proj-in-agy']) &&
        ptyInObj.cwd === '/workspace/proj-in-agy'
    };

    usAudit = {
      cageId: 'cage-us-1',
      expectedTimezone: 'America/Los_Angeles',
      webJsTimezone: webUs.tz,
      webJsUtcOffsetMinutes: webUs.offsetMin,
      ptyDateTzAndOffset: ptyUsObj.date,
      ptyUtcOffsetMinutes: ptyUsOffset,
      timezoneMatches100Percent:
        webUs.tz === 'America/Los_Angeles' && ptyUsOffset === webUs.offsetMin,
      webExitCountry: webUs.country,
      webExitIp: webUs.ip,
      ptyExitCountry: ptyUsObj.country,
      ptyExitIp: ptyUsObj.ip,
      exitIdentityMatches100Percent:
        webUs.country === 'US' &&
        ptyUsObj.country === 'US' &&
        webUs.ip === ptyUsObj.ip &&
        (liveMode || ptyUsObj.ip === '104.28.14.20'),
      ptyWorkspaceEntries: ptyUsObj.ws,
      ptyDefaultCwd: ptyUsObj.cwd,
      workspaceIsolated:
        JSON.stringify(ptyUsObj.ws) === JSON.stringify(['proj-us-agy']) &&
        ptyUsObj.cwd === '/workspace/proj-us-agy'
    };

    if (
      !indiaAudit.timezoneMatches100Percent ||
      !indiaAudit.exitIdentityMatches100Percent ||
      !indiaAudit.workspaceIsolated
    ) {
      errors.push(`India cage Web<->PTY consistency failed: ${JSON.stringify(indiaAudit)}`);
    }
    if (
      !usAudit.timezoneMatches100Percent ||
      !usAudit.exitIdentityMatches100Percent ||
      !usAudit.workspaceIsolated
    ) {
      errors.push(`US cage Web<->PTY consistency failed: ${JSON.stringify(usAudit)}`);
    }

    // 5. Verify `RESIZE (132x42)` -> `stty size` == `42 132`, `agy --version`, `Ctrl+C` (\x03), `Cmd+C` & `Cmd+K`
    manager.ptyManager.resize(usBash2.sessionId, 132, 42);
    await new Promise((r) => setTimeout(r, 60));
    const sttyRaw = await runCommandInPtyAndCaptureMarker(
      usBash2.sessionId,
      'STTY_132_42',
      'stty size'
    );
    resize132x42SttyOutput = sttyRaw.split('\n').pop()!.trim();
    if (resize132x42SttyOutput !== '42 132') {
      errors.push(`Expected stty size '42 132' after RESIZE(132,42), got '${resize132x42SttyOutput}'`);
    }

    const agyVerRaw = await runCommandInPtyAndCaptureMarker(
      autoInSession.sessionId,
      'AGY_VER',
      'agy --version'
    );
    agyVersionInXterm = agyVerRaw.split('\n').pop()!.trim();
    if (!/^\d+\.\d+\.\d+/.test(agyVersionInXterm)) {
      errors.push(`Unexpected agy --version output in PTY: '${agyVersionInXterm}'`);
    }

    // Short interactive foreground process interrupted via raw `Ctrl+C` (`\x03`)
    manager.ptyManager.write(
      autoInSession.sessionId,
      `python3 -c 'import signal, sys, time; signal.signal(signal.SIGINT, lambda *_: (print("SIGINT_CAUGHT_OK", flush=True), sys.exit(130))); print("READY_FOR_CTRL_C", flush=True); time.sleep(20)'\n`
    );
    const readyForCtrlC = await waitForCondition(async () => {
      const buf = await getXtermBuffer(autoInSession.sessionId);
      return buf.includes('READY_FOR_CTRL_C') ? true : null;
    }, 6000);
    if (!readyForCtrlC) {
      errors.push('Interactive Python foreground process did not print READY_FOR_CTRL_C');
    } else {
      manager.ptyManager.write(autoInSession.sessionId, '\x03');
      const sigintSeen = await waitForCondition(async () => {
        const buf = await getXtermBuffer(autoInSession.sessionId);
        return buf.includes('SIGINT_CAUGHT_OK') ? true : null;
      }, 5000);
      const afterCtrlC = await runCommandInPtyAndCaptureMarker(
        autoInSession.sessionId,
        'POST_CTRL_C',
        'echo SHELL_ALIVE_AFTER_SIGINT'
      );
      ctrlCSigintInterrupted =
        Boolean(sigintSeen) && afterCtrlC.includes('SHELL_ALIVE_AFTER_SIGINT');
    }
    if (!ctrlCSigintInterrupted) {
      errors.push('Ctrl+C (\\x03) SIGINT interruption check failed in xterm PTY');
    }

    // Verify Cmd+C copies selection to clipboard & Cmd+K clears xterm buffer
    // (Save and restore the host macOS clipboard so automated verification never clobbers user state)
    // Activate `autoInSession` tab in cage-in-1 so `.xterm-instance-slot.active` targets `autoInSession`,
    // then verify Cmd+C copies selection to clipboard & Cmd+K clears xterm buffer
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-session-id=${JSON.stringify(autoInSession.sessionId)}]')?.click(); true;`,
      true
    );
    await new Promise((r) => setTimeout(r, 80));

    let savedHostClipboard = '';
    try {
      savedHostClipboard = String((await clipboard.readText()) ?? '');
    } catch {
      savedHostClipboard = '';
    }
    try {
      await clipboard.writeText('__CLIPBOARD_BEFORE__');
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const sid = ${JSON.stringify(autoInSession.sessionId)};
          window.__guluXtermDiagnostics?.selectAllAndGetText(sid);
          const ta = document.querySelector('.xterm-instance-slot.active textarea.xterm-helper-textarea');
          if (ta) {
            ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }));
          }
          return true;
        })()`,
        true
      );
      const copiedOk = await waitForCondition(async () => {
        const txt = String((await clipboard.readText()) ?? '');
        return txt.includes('SHELL_ALIVE_AFTER_SIGINT') ? true : null;
      }, 3000);
      cmdCCopiedSelection = Boolean(copiedOk);
      if (!cmdCCopiedSelection) {
        const curTxt = String((await clipboard.readText()) ?? '');
        errors.push(
          `Cmd+C did not copy xterm selection to macOS clipboard (got '${curTxt.slice(0, 80)}')`
        );
      }
    } finally {
      try {
        if (savedHostClipboard.length > 0 && savedHostClipboard !== '[object Promise]') {
          await clipboard.writeText(savedHostClipboard);
        } else {
          clipboard.clear();
        }
      } catch {
        // Ignore clipboard restore errors in headless verification environments
      }
    }

    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const ta = document.querySelector('.xterm-instance-slot.active textarea.xterm-helper-textarea');
        if (ta) {
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
        }
        return true;
      })()`,
      true
    );
    await new Promise((r) => setTimeout(r, 80));
    const afterClearBuf = await getXtermBuffer(autoInSession.sessionId);
    cmdKClearedBuffer = !afterClearBuf.includes('READY_FOR_CTRL_C');
    if (!cmdKClearedBuffer) {
      errors.push('Cmd+K did not clear xterm scrollback buffer');
    }

    // Geometry Case 5: Collapse terminal split panel -> WebContentsView immediately restores full width
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-terminal-btn"]')?.click(); true;`,
      true
    );
    const geomCollapsedAfter = await captureGeometryCase('5-collapsed-restored');
    splitGeometryCases.push(geomCollapsedAfter);

    // 6. Close all open PTY sessions across both cages & assert 0 orphan/zombie processes,
    //    0 leaked `active_pty_sessions`, and Virtio-Balloon reclamation back to idle low-water mark (<= 512 MB)!
    await manager.ptyManager.closeAllSessionsAsync();

    const cleanReaped = await waitForCondition(async () => {
      const [st, inSt, usSt] = await Promise.all([
        engineClient.getStatus(true),
        engineClient.getContainerStatus('cage-in-1'),
        engineClient.getContainerStatus('cage-us-1')
      ]);
      const inCnt = Number(inSt.process_count ?? -1);
      const usCnt = Number(usSt.process_count ?? -1);
      const hostActive = Number(st.active_pty_sessions ?? -1);
      const guestActive = Number(
        (st.guest_status as { active_pty_sessions?: number } | null)?.active_pty_sessions ?? -1
      );
      const balloonAfter = Number(st.balloon_target_mb ?? 9999);
      postCloseInProcessCount = inCnt;
      postCloseUsProcessCount = usCnt;
      balloonTargetIdleReclaimedMB = balloonAfter;
      return inCnt === 1 &&
        usCnt === 1 &&
        hostActive === 0 &&
        guestActive === 0 &&
        balloonAfter <= 512
        ? true
        : null;
    }, 5000);

    if (balloonTargetIdleReclaimedMB <= 0 || balloonTargetIdleReclaimedMB > 512) {
      errors.push(
        `Expected Virtio-Balloon to reclaim to <= 512 MB after closing all PTYs, got ${balloonTargetIdleReclaimedMB}`
      );
    }

    const zombieAudit = await engineClient.execInCage({
      cage_id: 'cage-in-1',
      argv: [
        'python3',
        '-c',
        'import json, os; states = [open(f"/proc/{p}/stat").read().rfind(")") and open(f"/proc/{p}/stat").read().split(")")[1].split()[0] for p in os.listdir("/proc") if p.isdigit()]; print(json.dumps({"zombies": states.count("Z")}))'
      ]
    });
    const zombiesInGuest =
      zombieAudit.exit_code === 0
        ? (JSON.parse(zombieAudit.stdout.trim()) as { zombies: number }).zombies
        : 99;

    zeroOrphansAfterClose = Boolean(cleanReaped) && zombiesInGuest === 0;
    if (!zeroOrphansAfterClose) {
      errors.push(
        `Orphan/zombie processes detected after closing all PTYs: inProcs=${postCloseInProcessCount}, usProcs=${postCloseUsProcessCount}, zombies=${zombiesInGuest}`
      );
    }
  } finally {
    fs.rmSync(tempWorkRoot, { recursive: true, force: true });
  }

  const allGeometryAligned =
    splitGeometryCases.length === 5 &&
    splitGeometryCases.every(
      (c) => c.zeroOverlap && c.zeroOutOfBounds && c.zeroGapAligned
    );
  if (!allGeometryAligned) {
    errors.push(
      `Split-screen WebContentsView geometry alignment failed in >=1 case: ${JSON.stringify(splitGeometryCases)}`
    );
  }

  const report: Step24ElectronVerificationReport = {
    ok: errors.length === 0,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    autoColdStartFromUi: {
      vmStoppedBeforeClick,
      vmAutoBootedOnTerminalOpen,
      inContainerAutoStarted,
      initialSessionCwd
    },
    dualCageSameOrigin: {
      india: indiaAudit,
      us: usAudit
    },
    ptyFeaturesAndCleanReap: {
      resize132x42SttyOutput,
      agyShortcutLaunched,
      agyRealTuiBufferType,
      agyRealTuiRendererMode,
      agyManualFromBashRendered,
      agyTabTitleReusedAfterClose,
      activePtySessionsMatchedAfterTabClose,
      balloonTargetDuringPtyMB,
      balloonTargetIdleReclaimedMB,
      terminalFocusPreservedAgainstWebView,
      agyVersionInXterm,
      ctrlCSigintInterrupted,
      cmdCCopiedSelection,
      cmdKClearedBuffer,
      perCageTabIsolationVerified,
      postCloseInProcessCount,
      postCloseUsProcessCount,
      zeroOrphansAfterClose
    },
    splitGeometryCases,
    allGeometryAligned,
    errors
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
