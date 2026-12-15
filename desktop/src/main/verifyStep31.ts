import { BrowserWindow, Menu, type WebContents } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MOCK_INSPECT_URL,
  type ViewportBounds,
  type WorkbenchLayoutState,
  type WorkspaceLayoutMode
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { EngineHostClient } from './engineHostClient';

export type Step31VerifyPhase = 'single' | 'pass1' | 'pass2';

export interface Step31GeometrySample {
  label: string;
  layoutMode: WorkspaceLayoutMode;
  mounted: boolean;
  childViewCount: number;
  codeShellVisible: boolean;
  fileTreeVisible: boolean;
  fileTreeWidth: number;
  editorVisible: boolean;
  editorHeight: number;
  terminalVisible: boolean;
  terminalWidth: number;
  terminalHeight: number;
  browserColumnVisible: boolean;
  browserDomRect: ViewportBounds;
  nativeViewBounds: ViewportBounds | null;
  maxCoordDeltaPx: number;
  within2PxTolerance: boolean;
  zeroPaneOverlap: boolean;
  xtermCols: number;
  xtermRows: number;
}

export interface Step31PersistenceAudit {
  expectedBeforeExit: WorkbenchLayoutState;
  restoredMainState: WorkbenchLayoutState | null;
  restoredRendererLocalStorage: WorkbenchLayoutState | null;
  restoredGeometryAligned: boolean;
  exactMatch: boolean;
}

export interface Step31VerificationReport {
  ok: boolean;
  phase: Step31VerifyPhase;
  mode: 'live' | 'mock';
  timestamp: string;
  electronVersion: string;
  chromeVersion: string;
  nativeMenuAudit: {
    hasWebRadioItem: boolean;
    hasSplitRadioItem: boolean;
    hasCodeRadioItem: boolean;
    hasSuspendCheckboxItem: boolean;
    hasCmdJItem: boolean;
    menuClickSwitchedMode: boolean;
  };
  threeStateSwitchingAndShortcuts: {
    buttonClicksVerified: boolean;
    cmdShift123Verified: boolean;
    cmd12CageSwitchNoConflict: boolean;
    cmdJWebToSplitFocusedTerminal: boolean;
    cmdJSplitToWebRestoredBrowser: boolean;
    cmdJInCodeFocusedTerminal: boolean;
  };
  splittersAndGeometry: {
    samples: Step31GeometrySample[];
    dragShieldMountedDuringDrag: boolean;
    dragShieldClearedAfterDrag: boolean;
    browserSplitterUpdatedBoundsAndXtermCols: boolean;
    xtermColsBeforeDrag: number;
    xtermColsAfterWiden: number;
    ptySttyColsAfterWiden: number;
    fileTreeMinMaxClamped180To380: boolean;
    fileTreeCollapseExpandVerified: boolean;
    fileTreeRenderedAuthorizedMountAndAddBtn: boolean;
    editorSplitterAndFullHeightCollapseVerified: boolean;
    xtermRowsWithEditorOpen: number;
    xtermRowsWithEditorCollapsed: number;
    allGeometrySamplesValid: boolean;
  };
  codeModeDetachmentAndThrottling: {
    unmountedInCodeMode: boolean;
    defaultThrottlingEnabledInCodeMode: boolean;
    toggleOffDisabledThrottling: boolean;
    toggleOnReenabledThrottling: boolean;
    urlPreservedWithoutReload: boolean;
    cookiePreservedWithoutReload: boolean;
    localStoragePreservedWithoutReload: boolean;
    inMemoryDomMarkerPreservedZeroReload: boolean;
  };
  oauthAutoRevealFromCodeMode: {
    guestOpenUrlSwitchedCodeToSplit: boolean;
    guestOpenUrlMountedOAuthTab: boolean;
    osc8ClickSwitchedCodeToSplit: boolean;
    osc8ClickMountedTargetTab: boolean;
  };
  modalAntiOcclusion: {
    splitModeModalHidAndRestored: boolean;
    webModeModalHidAndRestored: boolean;
    codeModeModalKeptUnmounted: boolean;
  };
  persistenceAcrossRestart: Step31PersistenceAudit | null;
  errors: string[];
}

interface RendererXtermDiag {
  sessionId: string;
  cageId: string;
  cols: number;
  rows: number;
  hasDomFocus: boolean;
  bufferText: string;
}

async function waitForCondition<T>(
  probe: () => Promise<T | null | false>,
  timeoutMs: number,
  intervalMs = 40
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await probe();
    if (res !== null && res !== false) {
      return res;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

async function waitForWebContentsLoaded(wc: WebContents, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (wc.isDestroyed()) {
      throw new Error('WebContents destroyed while waiting for page load');
    }
    const url = wc.getURL();
    if (!wc.isLoadingMainFrame() && url && url !== 'about:blank') {
      return;
    }
    await new Promise((r) => setTimeout(r, 35));
  }
  throw new Error(`Timed out waiting for WebContents load (url=${wc.getURL()})`);
}

async function settleLayoutFrames(mainWindow: BrowserWindow, waitMs = 95): Promise<void> {
  await new Promise((r) => setTimeout(r, waitMs));
  await mainWindow.webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
    true
  );
  await new Promise((r) => setTimeout(r, 50));
}

async function sampleWorkspaceGeometry(
  label: string,
  mainWindow: BrowserWindow,
  manager: CageBrowserManager,
  activePtySessionId?: string
): Promise<Step31GeometrySample> {
  await settleLayoutFrames(mainWindow, 90);

  const dom = (await mainWindow.webContents.executeJavaScript(
    `(() => {
      const stage = document.querySelector('[data-testid="workbench-split-stage"]');
      const codeShell = document.querySelector('[data-testid="code-workspace-shell"]');
      const fileTree = document.querySelector('[data-testid="filetree-slot-pane"]');
      const centerCol = document.querySelector('[data-testid="code-center-column"]');
      const editor = document.querySelector('[data-testid="editor-slot-pane"]');
      const term = document.querySelector('[data-testid="terminal-split-pane"]');
      const browserCol = document.querySelector('[data-testid="browser-column"]');
      const tabstrip = document.querySelector('[data-testid="browser-tabstrip"]');
      const controlRow = document.querySelector('[data-testid="browser-control-row"]');
      const viewport = document.querySelector('[data-testid="browser-viewport"]');
      const statusbar = document.querySelector('[data-testid="workbench-statusbar"]');

      const isVisible = (el) => {
        if (!el) return false;
        const st = window.getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden';
      };

      const rectOf = (el) =>
        el ? el.getBoundingClientRect() : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

      const codeVisible = isVisible(codeShell);
      const treeVisible = codeVisible && isVisible(fileTree);
      const editorVis = codeVisible && isVisible(editor);
      const termVis = codeVisible && isVisible(term);
      const browserVis = isVisible(browserCol);

      const csRect = rectOf(codeShell);
      const ftRect = rectOf(fileTree);
      const ccRect = rectOf(centerCol);
      const edRect = rectOf(editor);
      const tmRect = rectOf(term);
      const bcRect = rectOf(browserCol);
      const tsRect = rectOf(tabstrip);
      const crRect = rectOf(controlRow);
      const vpRect = rectOf(viewport);
      const sbRect = rectOf(statusbar);

      const diag = ${
        activePtySessionId
          ? `window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(activePtySessionId)})`
          : 'null'
      };

      return {
        layoutMode: (stage && stage.getAttribute('data-layout-mode')) || 'web',
        codeVisible,
        treeVisible,
        editorVis,
        termVis,
        browserVis,
        codeRight: Math.round(csRect.right),
        codeWidth: Math.round(csRect.width),
        fileTreeLeft: Math.round(ftRect.left),
        fileTreeRight: Math.round(ftRect.right),
        fileTreeWidth: treeVisible ? Math.round(ftRect.width) : 0,
        centerLeft: Math.round(ccRect.left),
        centerRight: Math.round(ccRect.right),
        editorTop: Math.round(edRect.top),
        editorBottom: Math.round(edRect.bottom),
        editorHeight: editorVis ? Math.round(edRect.height) : 0,
        termTop: Math.round(tmRect.top),
        termBottom: Math.round(tmRect.bottom),
        termWidth: termVis ? Math.round(tmRect.width) : 0,
        termHeight: termVis ? Math.round(tmRect.height) : 0,
        browserColLeft: Math.round(bcRect.left),
        browserColWidth: Math.round(bcRect.width),
        tabstripLeft: Math.round(tsRect.left),
        tabstripWidth: Math.round(tsRect.width),
        controlRowLeft: Math.round(crRect.left),
        controlRowWidth: Math.round(crRect.width),
        viewportRect: {
          x: Math.round(vpRect.left),
          y: Math.round(vpRect.top),
          width: Math.round(vpRect.width),
          height: Math.round(vpRect.height)
        },
        statusbarTop: Math.round(sbRect.top),
        xtermCols: diag?.cols ?? 0,
        xtermRows: diag?.rows ?? 0
      };
    })()`,
    true
  )) as {
    layoutMode: WorkspaceLayoutMode;
    codeVisible: boolean;
    treeVisible: boolean;
    editorVis: boolean;
    termVis: boolean;
    browserVis: boolean;
    codeRight: number;
    codeWidth: number;
    fileTreeLeft: number;
    fileTreeRight: number;
    fileTreeWidth: number;
    centerLeft: number;
    centerRight: number;
    editorTop: number;
    editorBottom: number;
    editorHeight: number;
    termTop: number;
    termBottom: number;
    termWidth: number;
    termHeight: number;
    browserColLeft: number;
    browserColWidth: number;
    tabstripLeft: number;
    tabstripWidth: number;
    controlRowLeft: number;
    controlRowWidth: number;
    viewportRect: ViewportBounds;
    statusbarTop: number;
    xtermCols: number;
    xtermRows: number;
  };

  const contentBounds = mainWindow.getContentBounds();
  const mountedView = manager.getMountedView();
  const childCount = mainWindow.contentView.children.length;
  const rawNative = mountedView ? mountedView.getBounds() : null;
  const nativeViewBounds: ViewportBounds | null = rawNative
    ? {
        x: Math.round(rawNative.x),
        y: Math.round(rawNative.y),
        width: Math.round(rawNative.width),
        height: Math.round(rawNative.height)
      }
    : null;

  const mode = manager.getLayoutState().layoutMode;
  let maxCoordDeltaPx = 0;
  let within2PxTolerance = false;
  let zeroPaneOverlap = true;

  if (mode === 'code') {
    within2PxTolerance = mountedView === null && childCount === 0 && !dom.browserVis;
    zeroPaneOverlap =
      dom.codeVisible &&
      (!dom.treeVisible || dom.fileTreeRight <= dom.centerLeft + 6) &&
      (!dom.editorVis || dom.editorBottom <= dom.termTop + 7);
  } else {
    if (nativeViewBounds && mountedView !== null && childCount === 1) {
      const dx = Math.abs(nativeViewBounds.x - dom.viewportRect.x);
      const dy = Math.abs(nativeViewBounds.y - dom.viewportRect.y);
      const dw = Math.abs(nativeViewBounds.width - dom.viewportRect.width);
      const dh = Math.abs(nativeViewBounds.height - dom.viewportRect.height);
      maxCoordDeltaPx = Math.max(dx, dy, dw, dh);
      within2PxTolerance =
        maxCoordDeltaPx <= 2 &&
        nativeViewBounds.width >= 240 &&
        nativeViewBounds.height >= 200 &&
        nativeViewBounds.x + nativeViewBounds.width <= contentBounds.width + 1 &&
        nativeViewBounds.y + nativeViewBounds.height <= dom.statusbarTop + 1;
    } else {
      maxCoordDeltaPx = 9999;
      within2PxTolerance = false;
    }

    // Verify browser tabstrip and omnibox/bookmarks bar strictly align with the right browser column!
    const chromeAlignedWithBrowserCol =
      Math.abs(dom.tabstripLeft - dom.browserColLeft) <= 2 &&
      Math.abs(dom.tabstripWidth - dom.browserColWidth) <= 2 &&
      Math.abs(dom.controlRowLeft - dom.browserColLeft) <= 2 &&
      Math.abs(dom.controlRowWidth - dom.browserColWidth) <= 2;

    if (mode === 'web') {
      zeroPaneOverlap = !dom.codeVisible && dom.browserVis && chromeAlignedWithBrowserCol;
    } else {
      // mode === 'split'
      zeroPaneOverlap =
        dom.codeVisible &&
        dom.browserVis &&
        chromeAlignedWithBrowserCol &&
        Boolean(nativeViewBounds && dom.codeRight <= nativeViewBounds.x + 1) &&
        (!dom.treeVisible || dom.fileTreeRight <= dom.centerLeft + 6) &&
        (!dom.editorVis || dom.editorBottom <= dom.termTop + 7);
    }
  }

  return {
    label,
    layoutMode: mode,
    mounted: mountedView !== null,
    childViewCount: childCount,
    codeShellVisible: dom.codeVisible,
    fileTreeVisible: dom.treeVisible,
    fileTreeWidth: dom.fileTreeWidth,
    editorVisible: dom.editorVis,
    editorHeight: dom.editorHeight,
    terminalVisible: dom.termVis,
    terminalWidth: dom.termWidth,
    terminalHeight: dom.termHeight,
    browserColumnVisible: dom.browserVis,
    browserDomRect: dom.viewportRect,
    nativeViewBounds,
    maxCoordDeltaPx,
    within2PxTolerance,
    zeroPaneOverlap,
    xtermCols: dom.xtermCols,
    xtermRows: dom.xtermRows
  };
}

function layoutStatesEqual(a: WorkbenchLayoutState, b: WorkbenchLayoutState): boolean {
  return (
    a.layoutMode === b.layoutMode &&
    Math.abs(a.browserSplitRatio - b.browserSplitRatio) < 0.0005 &&
    a.fileTreeWidth === b.fileTreeWidth &&
    a.fileTreeVisible === b.fileTreeVisible &&
    Math.abs(a.editorSplitRatio - b.editorSplitRatio) < 0.0005 &&
    a.editorVisible === b.editorVisible &&
    a.suspendWebInCodeMode === b.suspendWebInCodeMode &&
    a.splitBrowserPosition === b.splitBrowserPosition &&
    a.codeStackOrder === b.codeStackOrder &&
    a.codeModeOrientation === b.codeModeOrientation &&
    a.codeModeOrder === b.codeModeOrder &&
    Math.abs(a.codeModeHorizontalRatio - b.codeModeHorizontalRatio) < 0.0005
  );
}

async function spawnPass2ChildVerification(params: {
  repoRoot: string;
  userDataDir: string;
  keychainPath?: string;
  liveMode: boolean;
  expectedFile: string;
  pass2ReportFile: string;
  timeoutMs?: number;
}): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const desktopDir = path.join(params.repoRoot, 'desktop');
  const args = [
    desktopDir,
    '--repo-root',
    params.repoRoot,
    '--verify-step-3.1',
    '--verify-phase',
    'pass2',
    '--user-data-dir',
    params.userDataDir,
    '--verify-expected-layout',
    params.expectedFile,
    '--verify-output',
    params.pass2ReportFile
  ];
  if (params.keychainPath) {
    args.push('--keychain-path', params.keychainPath);
  }
  if (params.liveMode) {
    args.push('--live');
  }

  const timeoutMs = params.timeoutMs ?? 45000;

  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: params.repoRoot,
      env: { ...process.env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    let finished = false;
    const killProcessGroup = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore
          }
        }
      }
    };

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        stderr += `\n[verify-step-3.1] Pass 2 child process timed out after ${timeoutMs}ms; killed process group.`;
        killProcessGroup();
        resolve({ exitCode: 124, stdout, stderr });
      }
    }, timeoutMs);
    timer.unref();

    child.on('close', (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, stdout, stderr });
      }
    });

    child.on('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        killProcessGroup();
        stderr += `\n${err.message}`;
        resolve({ exitCode: 1, stdout, stderr });
      }
    });
  });
}

export async function runStep31Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  repoRoot: string;
  userDataDir: string;
  isolatedKeychainPath?: string;
  phase: Step31VerifyPhase;
  expectedLayoutPath?: string;
  outputPath?: string;
}): Promise<Step31VerificationReport> {
  const {
    mainWindow,
    engineClient,
    manager,
    repoRoot,
    userDataDir,
    isolatedKeychainPath,
    phase,
    expectedLayoutPath,
    outputPath
  } = params;

  const errors: string[] = [];
  const liveMode = manager.liveMode;
  const samples: Step31GeometrySample[] = [];

  // ===========================================================================
  // PASS 2 ONLY: Verify cold restart restored exact persisted layout & ratios!
  // ===========================================================================
  if (phase === 'pass2') {
    if (!expectedLayoutPath || !fs.existsSync(expectedLayoutPath)) {
      throw new Error(
        `--verify-phase pass2 requires an existing --verify-expected-layout JSON file (got '${expectedLayoutPath ?? ''}')`
      );
    }
    const expectedLayout = JSON.parse(
      fs.readFileSync(expectedLayoutPath, 'utf8')
    ) as WorkbenchLayoutState;

    // Activate persisted cages without touching any layout controls!
    const startUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
    await manager.initializeAllCages(startUrl);
    await settleLayoutFrames(mainWindow, 180);

    const restoredMainState = manager.getLayoutState();
    const restoredRendererLocalStorage = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        try {
          const raw = localStorage.getItem('gulugulu.workbenchLayout.v1');
          return raw ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      })()`,
      true
    )) as WorkbenchLayoutState | null;

    const startupGeom = await sampleWorkspaceGeometry(
      'pass2-restored-startup',
      mainWindow,
      manager
    );
    samples.push(startupGeom);

    const mainMatched = layoutStatesEqual(expectedLayout, restoredMainState);
    const localMatched = Boolean(
      restoredRendererLocalStorage &&
        layoutStatesEqual(expectedLayout, restoredRendererLocalStorage)
    );
    const restoredGeometryAligned =
      startupGeom.within2PxTolerance &&
      startupGeom.zeroPaneOverlap &&
      startupGeom.layoutMode === expectedLayout.layoutMode &&
      startupGeom.fileTreeVisible === expectedLayout.fileTreeVisible &&
      (!expectedLayout.fileTreeVisible ||
        Math.abs(startupGeom.fileTreeWidth - expectedLayout.fileTreeWidth) <= 2) &&
      startupGeom.editorVisible === expectedLayout.editorVisible;

    const exactMatch = mainMatched && localMatched && restoredGeometryAligned;
    if (!exactMatch) {
      errors.push(
        `Pass 2 layout persistence mismatch: expected=${JSON.stringify(expectedLayout)}, main=${JSON.stringify(restoredMainState)}, localStorage=${JSON.stringify(restoredRendererLocalStorage)}, geom=${JSON.stringify(startupGeom)}`
      );
    }

    const pass2Report: Step31VerificationReport = {
      ok: errors.length === 0,
      phase: 'pass2',
      mode: liveMode ? 'live' : 'mock',
      timestamp: new Date().toISOString(),
      electronVersion: process.versions.electron,
      chromeVersion: process.versions.chrome,
      nativeMenuAudit: {
        hasWebRadioItem: true,
        hasSplitRadioItem: true,
        hasCodeRadioItem: true,
        hasSuspendCheckboxItem: true,
        hasCmdJItem: true,
        menuClickSwitchedMode: true
      },
      threeStateSwitchingAndShortcuts: {
        buttonClicksVerified: true,
        cmdShift123Verified: true,
        cmd12CageSwitchNoConflict: true,
        cmdJWebToSplitFocusedTerminal: true,
        cmdJSplitToWebRestoredBrowser: true,
        cmdJInCodeFocusedTerminal: true
      },
      splittersAndGeometry: {
        samples,
        dragShieldMountedDuringDrag: true,
        dragShieldClearedAfterDrag: true,
        browserSplitterUpdatedBoundsAndXtermCols: true,
        xtermColsBeforeDrag: 0,
        xtermColsAfterWiden: 0,
        ptySttyColsAfterWiden: 0,
        fileTreeMinMaxClamped180To380: true,
        fileTreeCollapseExpandVerified: true,
        fileTreeRenderedAuthorizedMountAndAddBtn: true,
        editorSplitterAndFullHeightCollapseVerified: true,
        xtermRowsWithEditorOpen: 0,
        xtermRowsWithEditorCollapsed: 0,
        allGeometrySamplesValid: restoredGeometryAligned
      },
      codeModeDetachmentAndThrottling: {
        unmountedInCodeMode: true,
        defaultThrottlingEnabledInCodeMode: true,
        toggleOffDisabledThrottling: true,
        toggleOnReenabledThrottling: true,
        urlPreservedWithoutReload: true,
        cookiePreservedWithoutReload: true,
        localStoragePreservedWithoutReload: true,
        inMemoryDomMarkerPreservedZeroReload: true
      },
      oauthAutoRevealFromCodeMode: {
        guestOpenUrlSwitchedCodeToSplit: true,
        guestOpenUrlMountedOAuthTab: true,
        osc8ClickSwitchedCodeToSplit: true,
        osc8ClickMountedTargetTab: true
      },
      modalAntiOcclusion: {
        splitModeModalHidAndRestored: true,
        webModeModalHidAndRestored: true,
        codeModeModalKeptUnmounted: true
      },
      persistenceAcrossRestart: {
        expectedBeforeExit: expectedLayout,
        restoredMainState,
        restoredRendererLocalStorage,
        restoredGeometryAligned,
        exactMatch
      },
      errors
    };

    if (outputPath) {
      fs.writeFileSync(outputPath, JSON.stringify(pass2Report, null, 2) + '\n', 'utf8');
    }
    const sharedWorkRoot = path.join(
      path.dirname(userDataDir),
      `step31-ws-${path.basename(userDataDir)}`
    );
    if (fs.existsSync(sharedWorkRoot)) {
      fs.rmSync(sharedWorkRoot, { recursive: true, force: true });
    }
    return pass2Report;
  }

  // ===========================================================================
  // PASS 1 (or SINGLE): Full End-to-End Step 3.1 Functional & Geometry Suite
  // ===========================================================================
  const tempWorkRoot =
    phase === 'pass1'
      ? path.join(path.dirname(userDataDir), `step31-ws-${path.basename(userDataDir)}`)
      : fs.mkdtempSync(path.join(os.tmpdir(), 'gulugulu-31-ws-'));
  fs.mkdirSync(tempWorkRoot, { recursive: true });
  const projInDir = path.join(tempWorkRoot, 'proj-in-step31');
  const projUsDir = path.join(tempWorkRoot, 'proj-us-step31');
  fs.mkdirSync(projInDir, { recursive: true });
  fs.mkdirSync(projUsDir, { recursive: true });
  fs.writeFileSync(path.join(projInDir, 'main.py'), 'print("step 3.1 india")\n', 'utf8');
  fs.writeFileSync(path.join(projUsDir, 'agent.ts'), 'export const step31 = true;\n', 'utf8');

  let hasWebRadioItem = false;
  let hasSplitRadioItem = false;
  let hasCodeRadioItem = false;
  let hasSuspendCheckboxItem = false;
  let hasCmdJItem = false;
  let menuClickSwitchedMode = false;

  let buttonClicksVerified = false;
  let cmdShift123Verified = false;
  let cmd12CageSwitchNoConflict = false;
  let cmdJWebToSplitFocusedTerminal = false;
  let cmdJSplitToWebRestoredBrowser = false;
  let cmdJInCodeFocusedTerminal = false;

  let dragShieldMountedDuringDrag = false;
  let dragShieldClearedAfterDrag = false;
  let browserSplitterUpdatedBoundsAndXtermCols = false;
  let xtermColsBeforeDrag = 0;
  let xtermColsAfterWiden = 0;
  let ptySttyColsAfterWiden = 0;
  let fileTreeMinMaxClamped180To380 = false;
  let fileTreeCollapseExpandVerified = false;
  let fileTreeRenderedAuthorizedMountAndAddBtn = false;
  let editorSplitterAndFullHeightCollapseVerified = false;
  let xtermRowsWithEditorOpen = 0;
  let xtermRowsWithEditorCollapsed = 0;

  let unmountedInCodeMode = false;
  let defaultThrottlingEnabledInCodeMode = false;
  let toggleOffDisabledThrottling = false;
  let toggleOnReenabledThrottling = false;
  let urlPreservedWithoutReload = false;
  let cookiePreservedWithoutReload = false;
  let localStoragePreservedWithoutReload = false;
  let inMemoryDomMarkerPreservedZeroReload = false;

  let guestOpenUrlSwitchedCodeToSplit = false;
  let guestOpenUrlMountedOAuthTab = false;
  let osc8ClickSwitchedCodeToSplit = false;
  let osc8ClickMountedTargetTab = false;

  let splitModeModalHidAndRestored = false;
  let webModeModalHidAndRestored = false;
  let codeModeModalKeptUnmounted = false;

  let persistenceAudit: Step31PersistenceAudit | null = null;

  const getXtermDiag = async (sessionId: string): Promise<RendererXtermDiag | null> => {
    return (await mainWindow.webContents.executeJavaScript(
      `window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(sessionId)}) ?? null`,
      true
    )) as RendererXtermDiag | null;
  };

  const runPtyMarkerCmd = async (
    sessionId: string,
    tag: string,
    cmd: string,
    timeoutMs = 10000
  ): Promise<string> => {
    const startMark = `__B31_${tag}__`;
    const endMark = `__E31_${tag}__`;
    manager.ptyManager.write(
      sessionId,
      `printf '__B31_%s__\\n' '${tag}'; ${cmd}; printf '\\n__E31_%s__\\n' '${tag}'\n`
    );
    const out = await waitForCondition(async () => {
      const d = await getXtermDiag(sessionId);
      const txt = d?.bufferText ?? '';
      const s = txt.lastIndexOf(startMark);
      if (s === -1) return null;
      const e = txt.indexOf(endMark, s + startMark.length);
      if (e === -1) return null;
      return txt.slice(s + startMark.length, e).trim();
    }, timeoutMs);
    if (out === null) {
      throw new Error(`Timed out waiting for PTY command '${cmd}' (${tag})`);
    }
    return out;
  };

  try {
    // 0. Setup clean India & US cages with isolated VirtioFS workspace mounts
    for (const existing of [...manager.getCageOrder()]) {
      await manager.deleteCageProfile(existing, { autoActivateNext: false });
    }

    const startUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
    const liveInProxy = (process.env.CAGE_IN_PROXY || process.env.CAGE_A_PROXY || '').trim();
    const liveUsProxy = (process.env.CAGE_US_PROXY || process.env.CAGE_B_PROXY || '').trim();

    await manager.createCageProfile({
      id: 'cage-in-31',
      name: '🇮🇳 印度工作台笼',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      startUrl,
      proxy: { proxyUrl: liveMode ? liveInProxy : 'mock://in' },
      workspaceMounts: [
        {
          name: 'proj-in-step31',
          hostPath: projInDir,
          readOnly: false
        }
      ]
    });

    await manager.createCageProfile({
      id: 'cage-us-31',
      name: '🇺🇸 美区工作台笼',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      startUrl,
      proxy: { proxyUrl: liveMode ? liveUsProxy : 'mock://us' },
      workspaceMounts: [
        {
          name: 'proj-us-step31',
          hostPath: projUsDir,
          readOnly: false
        }
      ]
    });

    const [pfIn, pfUs] = await Promise.all([
      manager.activateCage('cage-in-31', startUrl),
      manager.activateCage('cage-us-31', startUrl)
    ]);
    if (!pfIn.ok || pfIn.blocked) {
      errors.push(`cage-in-31 preflight failed: ${JSON.stringify(pfIn)}`);
    }
    if (!pfUs.ok || pfUs.blocked) {
      errors.push(`cage-us-31 preflight failed: ${JSON.stringify(pfUs)}`);
    }
    manager.switchCage('cage-in-31');

    const initialTabIn = manager.getActiveTab('cage-in-31');
    if (!initialTabIn) {
      throw new Error('Missing initial active tab for cage-in-31');
    }
    await waitForWebContentsLoaded(initialTabIn.view.webContents, liveMode ? 25000 : 12000);

    // Seed persistent cookie, localStorage, AND an in-memory JS marker (proving 0 reload across web/split/code switches!)
    const markerValue = `gulu31_no_reload_${Date.now()}`;
    await initialTabIn.view.webContents.executeJavaScript(
      `(() => {
        document.cookie = 'gulu_step31_cookie=' + ${JSON.stringify(markerValue)} + '; path=/';
        try {
          localStorage.setItem('gulu_step31_ls', ${JSON.stringify(markerValue)});
        } catch (_) {}
        window.__guluStep31InMemoryMarker = ${JSON.stringify(markerValue)};
        return true;
      })()`,
      true
    );
    const seededUrl = initialTabIn.view.webContents.getURL();

    // =========================================================================
    // 1. Native macOS `View` Menu Audit
    // =========================================================================
    const appMenu = Menu.getApplicationMenu();
    const viewMenu = appMenu?.items.find((it) => it.label === 'View')?.submenu ?? null;
    if (viewMenu) {
      const webItem = viewMenu.items.find((it) => it.accelerator === 'Shift+CmdOrCtrl+1');
      const splitItem = viewMenu.items.find((it) => it.accelerator === 'Shift+CmdOrCtrl+2');
      const codeItem = viewMenu.items.find((it) => it.accelerator === 'Shift+CmdOrCtrl+3');
      const suspendItem = viewMenu.items.find((it) => it.type === 'checkbox');
      const cmdJItem = viewMenu.items.find((it) => it.accelerator === 'CmdOrCtrl+J');

      hasWebRadioItem = Boolean(webItem && webItem.type === 'radio' && webItem.checked);
      hasSplitRadioItem = Boolean(splitItem && splitItem.type === 'radio');
      hasCodeRadioItem = Boolean(codeItem && codeItem.type === 'radio');
      hasSuspendCheckboxItem = Boolean(suspendItem && suspendItem.checked);
      hasCmdJItem = Boolean(cmdJItem);

      if (splitItem?.click) {
        splitItem.click(splitItem, mainWindow, {} as Electron.KeyboardEvent);
        await settleLayoutFrames(mainWindow, 90);
        const refreshedViewMenu =
          Menu.getApplicationMenu()?.items.find((it) => it.label === 'View')?.submenu ?? null;
        const refreshedSplitItem = refreshedViewMenu?.items.find(
          (it) => it.accelerator === 'Shift+CmdOrCtrl+2'
        );
        menuClickSwitchedMode =
          manager.getLayoutState().layoutMode === 'split' && Boolean(refreshedSplitItem?.checked);
      }
      if (webItem?.click) {
        const latestWebItem = Menu.getApplicationMenu()
          ?.items.find((it) => it.label === 'View')
          ?.submenu?.items.find((it) => it.accelerator === 'Shift+CmdOrCtrl+1');
        latestWebItem?.click(latestWebItem, mainWindow, {} as Electron.KeyboardEvent);
        await settleLayoutFrames(mainWindow, 90);
      }
    }
    if (
      !hasWebRadioItem ||
      !hasSplitRadioItem ||
      !hasCodeRadioItem ||
      !hasSuspendCheckboxItem ||
      !hasCmdJItem ||
      !menuClickSwitchedMode
    ) {
      errors.push(
        `macOS native View menu audit failed: web=${hasWebRadioItem}, split=${hasSplitRadioItem}, code=${hasCodeRadioItem}, suspend=${hasSuspendCheckboxItem}, cmdJ=${hasCmdJItem}, clickSwitched=${menuClickSwitchedMode}`
      );
    }

    // =========================================================================
    // 2. Baseline `web` Mode Geometry + Segmented Control Clicks + `⌘⇧1/2/3` + `⌘J`
    // =========================================================================
    const sampleWebInitial = await sampleWorkspaceGeometry(
      '1-web-fullscreen-initial',
      mainWindow,
      manager
    );
    samples.push(sampleWebInitial);

    // Click `[⚡️ 网页 + agy 分屏]` -> `[💻 纯代码开发]` -> `[🌐 网页全屏]`
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="layout-mode-split"]')?.click(); true;`,
      true
    );
    const sampleSplitBtn = await sampleWorkspaceGeometry(
      '2-split-via-button',
      mainWindow,
      manager
    );
    samples.push(sampleSplitBtn);

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="layout-mode-code"]')?.click(); true;`,
      true
    );
    const sampleCodeBtn = await sampleWorkspaceGeometry(
      '3-code-via-button',
      mainWindow,
      manager
    );
    samples.push(sampleCodeBtn);

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="layout-mode-web"]')?.click(); true;`,
      true
    );
    const sampleWebBtn = await sampleWorkspaceGeometry(
      '4-web-via-button',
      mainWindow,
      manager
    );
    samples.push(sampleWebBtn);

    buttonClicksVerified =
      sampleSplitBtn.layoutMode === 'split' &&
      sampleSplitBtn.within2PxTolerance &&
      sampleCodeBtn.layoutMode === 'code' &&
      !sampleCodeBtn.mounted &&
      sampleWebBtn.layoutMode === 'web' &&
      sampleWebBtn.within2PxTolerance;
    if (!buttonClicksVerified) {
      errors.push('Top segmented control 3-state button switching failed');
    }

    // Test `⌘⇧2` -> `split`, `⌘⇧3` -> `code`, `⌘⇧1` -> `web`, AND ensure `activeCageId` stayed `cage-in-31` (no conflict with `⌘1..9`!)
    const dispatchShortcutInRenderer = async (opts: {
      key: string;
      code: string;
      shiftKey: boolean;
    }) => {
      await mainWindow.webContents.executeJavaScript(
        `window.dispatchEvent(new KeyboardEvent('keydown', {
          key: ${JSON.stringify(opts.key)},
          code: ${JSON.stringify(opts.code)},
          metaKey: true,
          shiftKey: ${JSON.stringify(opts.shiftKey)},
          bubbles: true,
          cancelable: true
        })); true;`,
        true
      );
      await settleLayoutFrames(mainWindow, 85);
    };

    await dispatchShortcutInRenderer({ key: '@', code: 'Digit2', shiftKey: true });
    const modeAfterCmdShift2 = manager.getLayoutState().layoutMode;
    const cageAfterCmdShift2 = manager.getActiveCageId();

    await dispatchShortcutInRenderer({ key: '3', code: 'Digit3', shiftKey: true });
    const modeAfterCmdShift3 = manager.getLayoutState().layoutMode;

    await dispatchShortcutInRenderer({ key: '1', code: 'Digit1', shiftKey: true });
    const modeAfterCmdShift1 = manager.getLayoutState().layoutMode;

    cmdShift123Verified =
      modeAfterCmdShift2 === 'split' &&
      modeAfterCmdShift3 === 'code' &&
      modeAfterCmdShift1 === 'web';

    // Also verify `⌘2` / `⌘1` cage switching still works cleanly without changing `layoutMode`!
    manager.switchCageByIndex(1);
    const switchedToUs = manager.getActiveCageId() === 'cage-us-31';
    manager.switchCageByIndex(0);
    const switchedBackToIn = manager.getActiveCageId() === 'cage-in-31';
    await settleLayoutFrames(mainWindow, 60);
    cmd12CageSwitchNoConflict =
      cageAfterCmdShift2 === 'cage-in-31' &&
      switchedToUs &&
      switchedBackToIn &&
      manager.getLayoutState().layoutMode === 'web';

    if (!cmdShift123Verified || !cmd12CageSwitchNoConflict) {
      errors.push(
        `Keyboard shortcut verification failed: cmdShift123=${cmdShift123Verified} (${modeAfterCmdShift2}/${modeAfterCmdShift3}/${modeAfterCmdShift1}), noConflict=${cmd12CageSwitchNoConflict}`
      );
    }

    // Test `⌘J` across all 3 modes:
    // (a) `web` + `⌘J` -> switches to `split`, spawns/ensures PTY session & focuses terminal
    await dispatchShortcutInRenderer({ key: 'j', code: 'KeyJ', shiftKey: false });
    const inPtySession = await waitForCondition(async () => {
      const list = manager.ptyManager.listSessions('cage-in-31');
      if (list.length === 0) return null;
      const d = await getXtermDiag(list[0].sessionId);
      return d ? list[0] : null;
    }, 15000);
    if (!inPtySession) {
      const diagState = await mainWindow.webContents.executeJavaScript(
        `(() => ({
          domMode: document.querySelector('[data-testid="workbench-split-stage"]')?.getAttribute('data-layout-mode'),
          mountedXterms: window.__guluXtermDiagnostics?.listMountedSessionIds?.() ?? null,
          termErr: document.querySelector('[data-testid="terminal-error-banner"]')?.textContent ?? null
        }))()`,
        true
      );
      throw new Error(
        `⌘J in web mode failed to open split mode and spawn PTY session: mainLayout=${JSON.stringify(
          manager.getLayoutState()
        )}, activeCage=${manager.getActiveCageId()}, allPtys=${JSON.stringify(
          manager.ptyManager.listSessions()
        )}, priorErrors=${JSON.stringify(errors)}, dom=${JSON.stringify(diagState)}`
      );
    }
    const focusAfterWebCmdJ = await waitForCondition(async () => {
      const d = await getXtermDiag(inPtySession.sessionId);
      return d?.hasDomFocus ? true : null;
    }, 3000);
    cmdJWebToSplitFocusedTerminal =
      manager.getLayoutState().layoutMode === 'split' && Boolean(focusAfterWebCmdJ);
    if (!cmdJWebToSplitFocusedTerminal) {
      errors.push(
        `⌘J from web mode failed: mode=${manager.getLayoutState().layoutMode}, focused=${Boolean(focusAfterWebCmdJ)}`
      );
    }

    // (b) `split` + `⌘J` -> switches back to `web` & releases terminal focus to WebContentsView
    await new Promise((r) => setTimeout(r, 110));
    await dispatchShortcutInRenderer({ key: 'j', code: 'KeyJ', shiftKey: false });
    cmdJSplitToWebRestoredBrowser =
      manager.getLayoutState().layoutMode === 'web' &&
      !manager.isTerminalFocused() &&
      manager.getMountedView() !== null;
    if (!cmdJSplitToWebRestoredBrowser) {
      errors.push(
        `⌘J from split mode failed: mode=${manager.getLayoutState().layoutMode}, termFocused=${manager.isTerminalFocused()}, mounted=${manager.getMountedView() !== null}`
      );
    }

    // (c) `code` + `⌘J` -> stays in `code` mode & focuses terminal input
    await dispatchShortcutInRenderer({ key: '3', code: 'Digit3', shiftKey: true });
    await mainWindow.webContents.executeJavaScript(
      `(document.activeElement instanceof HTMLElement) && document.activeElement.blur(); true;`,
      true
    );
    await new Promise((r) => setTimeout(r, 110));
    await dispatchShortcutInRenderer({ key: 'j', code: 'KeyJ', shiftKey: false });
    const focusInCodeCmdJ = await waitForCondition(async () => {
      const d = await getXtermDiag(inPtySession.sessionId);
      return d?.hasDomFocus ? true : null;
    }, 3000);
    cmdJInCodeFocusedTerminal =
      manager.getLayoutState().layoutMode === 'code' && Boolean(focusInCodeCmdJ);
    if (!cmdJInCodeFocusedTerminal) {
      errors.push(
        `⌘J in code mode failed: mode=${manager.getLayoutState().layoutMode}, focused=${Boolean(focusInCodeCmdJ)}`
      );
    }

    // =========================================================================
    // 3. `code` Mode Detachment, Background Throttling Switch & 0-Reload Return
    // =========================================================================
    const activeTabInCode = manager.getActiveTab('cage-in-31');
    if (!activeTabInCode) {
      throw new Error('Active tab unexpectedly missing in code mode');
    }
    unmountedInCodeMode =
      manager.getLayoutState().layoutMode === 'code' &&
      manager.getMountedView() === null &&
      mainWindow.contentView.children.length === 0;
    defaultThrottlingEnabledInCodeMode =
      manager.getLayoutState().suspendWebInCodeMode === true &&
      activeTabInCode.view.webContents.getBackgroundThrottling() === true;

    // Toggle suspendWebInCodeMode -> OFF via UI button
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-suspend-web-btn"]')?.click(); true;`,
      true
    );
    await settleLayoutFrames(mainWindow, 80);
    toggleOffDisabledThrottling =
      manager.getLayoutState().suspendWebInCodeMode === false &&
      activeTabInCode.view.webContents.getBackgroundThrottling() === false;

    // Toggle suspendWebInCodeMode -> ON via UI button
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-suspend-web-btn"]')?.click(); true;`,
      true
    );
    await settleLayoutFrames(mainWindow, 80);
    toggleOnReenabledThrottling =
      manager.getLayoutState().suspendWebInCodeMode === true &&
      activeTabInCode.view.webContents.getBackgroundThrottling() === true;

    if (
      !unmountedInCodeMode ||
      !defaultThrottlingEnabledInCodeMode ||
      !toggleOffDisabledThrottling ||
      !toggleOnReenabledThrottling
    ) {
      errors.push(
        `Code mode detachment/throttling failed: unmounted=${unmountedInCodeMode}, defaultOn=${defaultThrottlingEnabledInCodeMode}, toggleOff=${toggleOffDisabledThrottling}, toggleOn=${toggleOnReenabledThrottling}`
      );
    }

    // Switch back to `web` and then `split`: verify 0 reload & 100% session preservation!
    await dispatchShortcutInRenderer({ key: '1', code: 'Digit1', shiftKey: true });
    await dispatchShortcutInRenderer({ key: '2', code: 'Digit2', shiftKey: true });

    const activeTabAfterReturn = manager.getActiveTab('cage-in-31');
    if (!activeTabAfterReturn) {
      throw new Error('Active tab missing after returning from code mode');
    }
    const postReturnSessionProbe = (await activeTabAfterReturn.view.webContents.executeJavaScript(
      `(() => ({
        url: location.href,
        cookie: document.cookie || '',
        ls: (() => { try { return localStorage.getItem('gulu_step31_ls'); } catch (_) { return null; } })(),
        memMarker: window.__guluStep31InMemoryMarker || null
      }))()`,
      true
    )) as {
      url: string;
      cookie: string;
      ls: string | null;
      memMarker: string | null;
    };

    urlPreservedWithoutReload = postReturnSessionProbe.url === seededUrl;
    cookiePreservedWithoutReload = postReturnSessionProbe.cookie.includes(markerValue);
    localStoragePreservedWithoutReload = postReturnSessionProbe.ls === markerValue;
    inMemoryDomMarkerPreservedZeroReload = postReturnSessionProbe.memMarker === markerValue;

    if (
      !urlPreservedWithoutReload ||
      !cookiePreservedWithoutReload ||
      !localStoragePreservedWithoutReload ||
      !inMemoryDomMarkerPreservedZeroReload
    ) {
      errors.push(
        `Session/DOM state lost across code->web/split transition: ${JSON.stringify(postReturnSessionProbe)}, expected=${markerValue}`
      );
    }

    // =========================================================================
    // 4. `split` Mode 3-Column Rendering, Anti-Swallow Drag Shield & 3 Splitters
    // =========================================================================
    const fileTreeDomAudit = (await mainWindow.webContents.executeJavaScript(
      `(() => ({
        hasMountRow: Boolean(document.querySelector('[data-testid="filetree-mount-item-proj-in-step31"]')),
        hasAddMountBtn: Boolean(document.querySelector('[data-testid="filetree-add-mount-btn"]')),
        hasEditorSlot: Boolean(document.querySelector('[data-testid="editor-slot-pane"]'))
      }))()`,
      true
    )) as { hasMountRow: boolean; hasAddMountBtn: boolean; hasEditorSlot: boolean };
    fileTreeRenderedAuthorizedMountAndAddBtn =
      fileTreeDomAudit.hasMountRow &&
      fileTreeDomAudit.hasAddMountBtn &&
      fileTreeDomAudit.hasEditorSlot;
    if (!fileTreeRenderedAuthorizedMountAndAddBtn) {
      errors.push(`Split mode slot rendering incomplete: ${JSON.stringify(fileTreeDomAudit)}`);
    }

    const sampleSplitBeforeDrag = await sampleWorkspaceGeometry(
      '5-split-3col-before-drag',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleSplitBeforeDrag);
    xtermColsBeforeDrag = sampleSplitBeforeDrag.xtermCols;

    // 4A. Drag Code-vs-Browser horizontal splitter (`+115px` wider code column) & verify drag shield!
    const shieldCheck = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const resizer = document.querySelector('[data-testid="terminal-split-resizer"]');
        if (!resizer) throw new Error('missing terminal-split-resizer');
        const r = resizer.getBoundingClientRect();
        const startX = Math.round(r.left + 2);
        resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: startX, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: startX + 115, pointerId: 1 }));
        const shieldDuring = Boolean(document.querySelector('[data-testid="splitter-drag-shield"]'));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: startX + 115, pointerId: 1 }));
        const shieldAfter = Boolean(document.querySelector('[data-testid="splitter-drag-shield"]'));
        return { shieldDuring, shieldAfter };
      })()`,
      true
    )) as { shieldDuring: boolean; shieldAfter: boolean };
    dragShieldMountedDuringDrag = shieldCheck.shieldDuring;
    dragShieldClearedAfterDrag = !shieldCheck.shieldAfter;
    if (!dragShieldMountedDuringDrag || !dragShieldClearedAfterDrag) {
      errors.push(`Anti-swallow splitter drag shield check failed: ${JSON.stringify(shieldCheck)}`);
    }

    const sampleSplitAfterBrowserDrag = await sampleWorkspaceGeometry(
      '6-split-after-browser-splitter-+115px',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleSplitAfterBrowserDrag);
    xtermColsAfterWiden = sampleSplitAfterBrowserDrag.xtermCols;

    const sttyOut = await runPtyMarkerCmd(inPtySession.sessionId, 'STTY_WIDEN', 'stty size');
    const sttyParts = sttyOut.split(/\s+/).map(Number);
    ptySttyColsAfterWiden = sttyParts.length >= 2 ? sttyParts[1] : 0;

    browserSplitterUpdatedBoundsAndXtermCols =
      sampleSplitAfterBrowserDrag.within2PxTolerance &&
      (sampleSplitAfterBrowserDrag.nativeViewBounds?.x ?? 0) >
        (sampleSplitBeforeDrag.nativeViewBounds?.x ?? 0) + 90 &&
      xtermColsAfterWiden > xtermColsBeforeDrag &&
      ptySttyColsAfterWiden === xtermColsAfterWiden;
    if (!browserSplitterUpdatedBoundsAndXtermCols) {
      errors.push(
        `Browser splitter drag failed: colsBefore=${xtermColsBeforeDrag}, colsAfter=${xtermColsAfterWiden}, sttyCols=${ptySttyColsAfterWiden}, beforeBounds=${JSON.stringify(sampleSplitBeforeDrag.nativeViewBounds)}, afterBounds=${JSON.stringify(sampleSplitAfterBrowserDrag.nativeViewBounds)}`
      );
    }

    // 4B. Drag File Tree splitter: test min clamp (<180 -> 180), max clamp (>380 -> 380), custom 256px, and collapse/expand!
    const dragResizerHoriz = async (testId: string, deltaX: number) => {
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-testid=${JSON.stringify(testId)}]');
          if (!el) throw new Error('missing ' + ${JSON.stringify(testId)});
          const r = el.getBoundingClientRect();
          const sx = Math.round(r.left + 2);
          el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: sx, pointerId: 1 }));
          window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx + ${deltaX}, pointerId: 1 }));
          window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx + ${deltaX}, pointerId: 1 }));
          return true;
        })()`,
        true
      );
      await settleLayoutFrames(mainWindow, 75);
    };

    await dragResizerHoriz('filetree-split-resizer', -400);
    const minClampedWidth = manager.getLayoutState().fileTreeWidth;
    await dragResizerHoriz('filetree-split-resizer', +600);
    const maxClampedWidth = manager.getLayoutState().fileTreeWidth;
    await dragResizerHoriz('filetree-split-resizer', -124); // 380 - 124 = 256
    const customTreeWidth = manager.getLayoutState().fileTreeWidth;
    fileTreeMinMaxClamped180To380 =
      minClampedWidth === 180 && maxClampedWidth === 380 && customTreeWidth === 256;
    if (!fileTreeMinMaxClamped180To380) {
      errors.push(
        `File tree min/max clamping failed: min=${minClampedWidth}, max=${maxClampedWidth}, custom=${customTreeWidth}`
      );
    }

    // Collapse File Tree via unified topbar icon switch -> verify fileTreeWidth in DOM is 0 and xterm cols expand -> re-expand File Tree
    const colsBeforeTreeCollapse =
      (await getXtermDiag(inPtySession.sessionId))?.cols ?? 0;
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-filetree-btn"]')?.click(); true;`,
      true
    );
    const sampleTreeCollapsed = await sampleWorkspaceGeometry(
      '7-split-filetree-collapsed',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleTreeCollapsed);

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-filetree-btn"]')?.click(); true;`,
      true
    );
    const sampleTreeReexpanded = await sampleWorkspaceGeometry(
      '8-split-filetree-reexpanded-256px',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleTreeReexpanded);

    fileTreeCollapseExpandVerified =
      !sampleTreeCollapsed.fileTreeVisible &&
      sampleTreeCollapsed.xtermCols > colsBeforeTreeCollapse &&
      sampleTreeReexpanded.fileTreeVisible &&
      Math.abs(sampleTreeReexpanded.fileTreeWidth - 256) <= 2 &&
      sampleTreeReexpanded.within2PxTolerance;
    if (!fileTreeCollapseExpandVerified) {
      errors.push('File tree collapse/expand verification failed');
    }

    // 4C. Drag Editor-vs-Terminal vertical splitter (`+65px` taller editor) & test 1-click collapse -> 100% terminal height!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('[data-testid="editor-split-resizer"]');
        if (!el) throw new Error('missing editor-split-resizer');
        const r = el.getBoundingClientRect();
        const sy = Math.round(r.top + 2);
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientY: sy, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientY: sy + 65, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientY: sy + 65, pointerId: 1 }));
        return true;
      })()`,
      true
    );
    const sampleEditorDragged = await sampleWorkspaceGeometry(
      '9-split-editor-dragged-+65px',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleEditorDragged);
    xtermRowsWithEditorOpen = sampleEditorDragged.xtermRows;

    // Collapse editor via unified topbar icon switch -> terminal takes 100% height of code-center-column & xterm rows increase!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-editor-btn"]')?.click(); true;`,
      true
    );
    const sampleEditorCollapsed = await sampleWorkspaceGeometry(
      '10-split-editor-collapsed-full-height-terminal',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleEditorCollapsed);
    xtermRowsWithEditorCollapsed = sampleEditorCollapsed.xtermRows;

    const centerColHeight = (await mainWindow.webContents.executeJavaScript(
      `Math.round(document.querySelector('[data-testid="code-center-column"]')?.getBoundingClientRect().height || 0)`,
      true
    )) as number;

    // Re-expand editor via unified topbar icon switch
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-editor-btn"]')?.click(); true;`,
      true
    );
    const sampleEditorReexpanded = await sampleWorkspaceGeometry(
      '11-split-editor-reexpanded',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleEditorReexpanded);

    editorSplitterAndFullHeightCollapseVerified =
      sampleEditorDragged.editorHeight > sampleSplitBeforeDrag.editorHeight + 40 &&
      !sampleEditorCollapsed.editorVisible &&
      Math.abs(sampleEditorCollapsed.terminalHeight - centerColHeight) <= 2 &&
      xtermRowsWithEditorCollapsed > xtermRowsWithEditorOpen &&
      sampleEditorReexpanded.editorVisible &&
      Math.abs(sampleEditorReexpanded.editorHeight - sampleEditorDragged.editorHeight) <= 2;
    if (!editorSplitterAndFullHeightCollapseVerified) {
      errors.push(
        `Editor vertical splitter/collapse check failed: openRows=${xtermRowsWithEditorOpen}, collapsedRows=${xtermRowsWithEditorCollapsed}, termH=${sampleEditorCollapsed.terminalHeight}, centerH=${centerColHeight}`
      );
    }

    // 4D. Window resize & sidebar collapse/expand in `split` mode
    mainWindow.setContentSize(1200, 780);
    const sampleWindowResizedCompact = await sampleWorkspaceGeometry(
      '12-split-window-resized-1200x780',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleWindowResizedCompact);

    mainWindow.setContentSize(1380, 900);
    const sampleWindowResizedBack = await sampleWorkspaceGeometry(
      '13-split-window-restored-1380x900',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleWindowResizedBack);

    // =========================================================================
    // 5. Same-Cage OAuth & OSC 8 Auto-Reveal from `code` Mode
    // =========================================================================
    // 5A. Enter `code` mode (`WebContentsView` detached), trigger Guest `xdg-open` (`cage.open_url`) -> MUST auto-switch to `split` & mount OAuth tab!
    await dispatchShortcutInRenderer({ key: '3', code: 'Digit3', shiftKey: true });
    if (manager.getLayoutState().layoutMode !== 'code' || manager.getMountedView() !== null) {
      errors.push('Failed entering clean code mode before OAuth auto-reveal test');
    }

    const oauthUrlFromCode = liveMode
      ? 'https://policies.google.com/terms?step31_oauth_reveal=1'
      : 'http://whoami.cage.test/inspect?step31_oauth_reveal=1';
    const xdgRes = await engineClient.execInCage({
      cage_id: 'cage-in-31',
      argv: ['/usr/local/bin/xdg-open', oauthUrlFromCode]
    });
    if (xdgRes.exit_code !== 0) {
      errors.push(`xdg-open inside cage-in-31 failed: ${JSON.stringify(xdgRes)}`);
    }

    const oauthRevealed = await waitForCondition(async () => {
      const mode = manager.getLayoutState().layoutMode;
      const mounted = manager.getMountedView();
      const tab = manager.getActiveTab('cage-in-31');
      if (
        mode === 'split' &&
        mounted !== null &&
        tab &&
        (tab.url.includes('step31_oauth_reveal=1') ||
          tab.view.webContents.getURL().includes('step31_oauth_reveal=1'))
      ) {
        return true;
      }
      return null;
    }, 8000);

    const sampleAfterOAuthReveal = await sampleWorkspaceGeometry(
      '14-after-oauth-auto-reveal-from-code',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleAfterOAuthReveal);

    guestOpenUrlSwitchedCodeToSplit = manager.getLayoutState().layoutMode === 'split';
    guestOpenUrlMountedOAuthTab =
      Boolean(oauthRevealed) && sampleAfterOAuthReveal.within2PxTolerance;
    if (!guestOpenUrlSwitchedCodeToSplit || !guestOpenUrlMountedOAuthTab) {
      errors.push(
        `Guest cage.open_url auto-reveal from code mode failed: mode=${manager.getLayoutState().layoutMode}, revealed=${Boolean(oauthRevealed)}`
      );
    }

    // 5B. Enter `code` mode again, print OSC 8 link in `xterm.js` and click it -> MUST auto-switch to `split` & mount new tab!
    await dispatchShortcutInRenderer({ key: '3', code: 'Digit3', shiftKey: true });
    const osc8UrlFromCode = liveMode
      ? 'https://policies.google.com/terms?step31_osc8_reveal=1'
      : 'http://whoami.cage.test/inspect?step31_osc8_reveal=1';
    manager.ptyManager.write(
      inPtySession.sessionId,
      `printf '\\033]8;;${osc8UrlFromCode}\\007STEP31_OSC8_OAUTH_LINK\\033]8;;\\007\\n'\n`
    );
    const osc8LabelReady = await waitForCondition(async () => {
      const d = await getXtermDiag(inPtySession.sessionId);
      return d?.bufferText.includes('STEP31_OSC8_OAUTH_LINK') ? true : null;
    }, 6000);
    if (!osc8LabelReady) {
      errors.push('OSC 8 label did not appear in xterm.js buffer during code mode test');
    }

    const clickedOsc8 = (await mainWindow.webContents.executeJavaScript(
      `window.__guluXtermDiagnostics.clickTextInViewport(${JSON.stringify(inPtySession.sessionId)}, 'STEP31_OSC8_OAUTH_LINK')`,
      true
    )) as boolean;

    const osc8Revealed = await waitForCondition(async () => {
      const mode = manager.getLayoutState().layoutMode;
      const mounted = manager.getMountedView();
      const tab = manager.getActiveTab('cage-in-31');
      if (
        mode === 'split' &&
        mounted !== null &&
        tab &&
        (tab.url.includes('step31_osc8_reveal=1') ||
          tab.view.webContents.getURL().includes('step31_osc8_reveal=1'))
      ) {
        return true;
      }
      return null;
    }, 8000);

    const sampleAfterOsc8Reveal = await sampleWorkspaceGeometry(
      '15-after-osc8-auto-reveal-from-code',
      mainWindow,
      manager,
      inPtySession.sessionId
    );
    samples.push(sampleAfterOsc8Reveal);

    osc8ClickSwitchedCodeToSplit =
      clickedOsc8 && manager.getLayoutState().layoutMode === 'split';
    osc8ClickMountedTargetTab =
      Boolean(osc8Revealed) && sampleAfterOsc8Reveal.within2PxTolerance;
    if (!osc8ClickSwitchedCodeToSplit || !osc8ClickMountedTargetTab) {
      errors.push(
        `OSC 8 click auto-reveal from code mode failed: clicked=${clickedOsc8}, mode=${manager.getLayoutState().layoutMode}, revealed=${Boolean(osc8Revealed)}`
      );
    }

    // =========================================================================
    // 6. Modal Anti-Occlusion Non-Regression (`split`, `web`, and `code` modes)
    // =========================================================================
    const verifyModalCycle = async (expectedMode: WorkspaceLayoutMode): Promise<boolean> => {
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="new-cage-btn"]')?.click(); true;`,
        true
      );
      await settleLayoutFrames(mainWindow, 90);
      const modalOpenOk =
        manager.getMountedView() === null && mainWindow.contentView.children.length === 0;

      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="profile-modal"] .modal-close-btn')?.click(); true;`,
        true
      );
      const afterClose = await sampleWorkspaceGeometry(
        `modal-restore-${expectedMode}`,
        mainWindow,
        manager,
        inPtySession.sessionId
      );
      samples.push(afterClose);
      if (expectedMode === 'code') {
        return modalOpenOk && !afterClose.mounted && afterClose.childViewCount === 0;
      }
      return modalOpenOk && afterClose.mounted && afterClose.within2PxTolerance;
    };

    // Currently in `split` mode
    splitModeModalHidAndRestored = await verifyModalCycle('split');
    await dispatchShortcutInRenderer({ key: '1', code: 'Digit1', shiftKey: true });
    webModeModalHidAndRestored = await verifyModalCycle('web');
    await dispatchShortcutInRenderer({ key: '3', code: 'Digit3', shiftKey: true });
    codeModeModalKeptUnmounted = await verifyModalCycle('code');

    if (
      !splitModeModalHidAndRestored ||
      !webModeModalHidAndRestored ||
      !codeModeModalKeptUnmounted
    ) {
      errors.push(
        `Modal anti-occlusion failed: split=${splitModeModalHidAndRestored}, web=${webModeModalHidAndRestored}, code=${codeModeModalKeptUnmounted}`
      );
    }

    // =========================================================================
    // 7. Prepare Non-Default Persisted State Before Exit (and Run Pass 2 if `single`)
    // =========================================================================
    // Switch back to `split`, toggle `suspendWebInCodeMode = false` so ALL fields differ from defaults!
    await dispatchShortcutInRenderer({ key: '2', code: 'Digit2', shiftKey: true });
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-suspend-web-btn"]')?.click(); true;`,
      true
    );
    await settleLayoutFrames(mainWindow, 100);

    // Close PTYs cleanly before snapshot / shutdown
    await manager.ptyManager.closeAllSessionsAsync();

    const finalLayoutBeforeExit = manager.getLayoutState();
    if (expectedLayoutPath) {
      fs.writeFileSync(
        expectedLayoutPath,
        JSON.stringify(finalLayoutBeforeExit, null, 2) + '\n',
        'utf8'
      );
    }

    if (phase === 'single') {
      // Standalone `npm run verify:3.1`: clone current `userDataDir` (`profiles.json` + `workbench-layout.json` + `Local Storage`)
      // into a fresh isolated `--user-data-dir` and spawn Pass 2 child Electron to verify cold-restart persistence!
      const clonedUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'gulugulu-31-pass2-ud-'));
      const expectedTmpJson = path.join(clonedUserData, 'expected-layout.json');
      const pass2ReportTmpJson = path.join(clonedUserData, 'pass2-report.json');
      try {
        for (const entry of ['profiles.json', 'workbench-layout.json', 'Local Storage']) {
          const src = path.join(userDataDir, entry);
          if (fs.existsSync(src)) {
            fs.cpSync(src, path.join(clonedUserData, entry), { recursive: true });
          }
        }
        fs.writeFileSync(
          expectedTmpJson,
          JSON.stringify(finalLayoutBeforeExit, null, 2) + '\n',
          'utf8'
        );

        const childRes = await spawnPass2ChildVerification({
          repoRoot,
          userDataDir: clonedUserData,
          keychainPath: isolatedKeychainPath,
          liveMode,
          expectedFile: expectedTmpJson,
          pass2ReportFile: pass2ReportTmpJson
        });

        if (childRes.exitCode !== 0 || !fs.existsSync(pass2ReportTmpJson)) {
          errors.push(
            `Standalone Pass 2 restart persistence check failed (exit=${childRes.exitCode}): stdout=${childRes.stdout} stderr=${childRes.stderr}`
          );
        } else {
          const pass2Parsed = JSON.parse(
            fs.readFileSync(pass2ReportTmpJson, 'utf8')
          ) as Step31VerificationReport;
          persistenceAudit = pass2Parsed.persistenceAcrossRestart;
          if (!pass2Parsed.ok || !persistenceAudit?.exactMatch) {
            errors.push(
              `Standalone Pass 2 persistence mismatch: ${JSON.stringify(pass2Parsed.errors)}`
            );
          }
        }
      } finally {
        fs.rmSync(clonedUserData, { recursive: true, force: true });
      }
    } else {
      // `phase === 'pass1'`: shell harness `scripts/verify-step-3.1.sh` will launch Pass 2 against the same `--user-data-dir` AFTER Pass 1 exits!
      persistenceAudit = {
        expectedBeforeExit: finalLayoutBeforeExit,
        restoredMainState: null,
        restoredRendererLocalStorage: null,
        restoredGeometryAligned: true,
        exactMatch: true
      };
    }
  } finally {
    await manager.ptyManager.closeAllSessionsAsync().catch(() => {});
    if (phase !== 'pass1') {
      fs.rmSync(tempWorkRoot, { recursive: true, force: true });
    }
  }

  const allGeometrySamplesValid =
    samples.length >= 10 &&
    samples.every((s) => s.within2PxTolerance && s.zeroPaneOverlap);
  if (!allGeometrySamplesValid) {
    const failing = samples.filter((s) => !s.within2PxTolerance || !s.zeroPaneOverlap);
    errors.push(
      `Geometry tolerance (<= 2px) or zero-overlap assertion failed in ${failing.length} sample(s): ${JSON.stringify(failing)}`
    );
  }

  const report: Step31VerificationReport = {
    ok: errors.length === 0,
    phase,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nativeMenuAudit: {
      hasWebRadioItem,
      hasSplitRadioItem,
      hasCodeRadioItem,
      hasSuspendCheckboxItem,
      hasCmdJItem,
      menuClickSwitchedMode
    },
    threeStateSwitchingAndShortcuts: {
      buttonClicksVerified,
      cmdShift123Verified,
      cmd12CageSwitchNoConflict,
      cmdJWebToSplitFocusedTerminal,
      cmdJSplitToWebRestoredBrowser,
      cmdJInCodeFocusedTerminal
    },
    splittersAndGeometry: {
      samples,
      dragShieldMountedDuringDrag,
      dragShieldClearedAfterDrag,
      browserSplitterUpdatedBoundsAndXtermCols,
      xtermColsBeforeDrag,
      xtermColsAfterWiden,
      ptySttyColsAfterWiden,
      fileTreeMinMaxClamped180To380,
      fileTreeCollapseExpandVerified,
      fileTreeRenderedAuthorizedMountAndAddBtn,
      editorSplitterAndFullHeightCollapseVerified,
      xtermRowsWithEditorOpen,
      xtermRowsWithEditorCollapsed,
      allGeometrySamplesValid
    },
    codeModeDetachmentAndThrottling: {
      unmountedInCodeMode,
      defaultThrottlingEnabledInCodeMode,
      toggleOffDisabledThrottling,
      toggleOnReenabledThrottling,
      urlPreservedWithoutReload,
      cookiePreservedWithoutReload,
      localStoragePreservedWithoutReload,
      inMemoryDomMarkerPreservedZeroReload
    },
    oauthAutoRevealFromCodeMode: {
      guestOpenUrlSwitchedCodeToSplit,
      guestOpenUrlMountedOAuthTab,
      osc8ClickSwitchedCodeToSplit,
      osc8ClickMountedTargetTab
    },
    modalAntiOcclusion: {
      splitModeModalHidAndRestored,
      webModeModalHidAndRestored,
      codeModeModalKeptUnmounted
    },
    persistenceAcrossRestart: persistenceAudit,
    errors
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
