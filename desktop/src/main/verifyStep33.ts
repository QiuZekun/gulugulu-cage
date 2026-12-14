import { BrowserWindow, Menu } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_INSPECT_URL, type ViewportBounds } from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { EngineHostClient } from './engineHostClient';

export interface Step33LargeFileAndShortcutsReport {
  offlineZeroExternalRequests: boolean;
  externalRendererRequestUrls: string[];
  zeroRendererConsoleErrors: boolean;
  rendererConsoleErrors: string[];
  collapsedEditorAutoExpandedOnFileClick: boolean;
  monacoMountedWithLocalWorkers: boolean;
  spawnedWorkerCount: number;
  spawnedWorkerLabels: string[];
  detectedLanguageId: string | null;
  renderedLineCount: number;
  scrolledToBottomLine1200Plus: boolean;
  bottomVisibleEndLine: number;
  scrolledBackToTopLine1: boolean;
  topVisibleStartLine: number;
  monacoKeystrokesIsolatedFromWebView: boolean;
  leakedWebViewKeyCount: number;
  cmdFOpenedMonacoFindWithoutBrowserFind: boolean;
  altCmdFOpenedMonacoReplace: boolean;
  webViewCmdFPreservedBrowserFind: boolean;
  cmdSSavedHostAndGuestIdentical: boolean;
  selfSaveZeroFalseConflictOrToast: boolean;
}

export interface Step33GuestCollaborationReport {
  cleanHotReloadLatencyMs: number;
  cleanHotReloadUnder500Ms: boolean;
  cleanHotReloadPreservedScrollLine: boolean;
  cleanHotReloadZeroFalseConflict: boolean;
  dirtyConflictPreservedUnsavedCode: boolean;
  dirtyConflictBannerDisplayed: boolean;
  ignoreKeptOptimisticLockOnCmdS: boolean;
  loadDiskLatestSyncedGuestContent: boolean;
  forceOverwriteSavedToHostAndGuest: boolean;
  externalDeleteBannerDisplayed: boolean;
  externalDeleteResaveRestoredToGuest: boolean;
  externalDeleteCloseTabSucceeded: boolean;
  fileTreeRenameUpdatedOpenTab: boolean;
}

export interface Step33MultiTabAndSecurityReport {
  threeLanguagesOpenedAndSwitched: boolean;
  observedLanguages: string[];
  unsavedCloseInlineConfirmVerified: boolean;
  middleClickCloseVerified: boolean;
  perCageOpenTabsIsolated: boolean;
  themeDarkLightSyncedLive: boolean;
  binaryFileNulGuardVerified: boolean;
  oversizedFile5MbGuardVerified: boolean;
  splitWebViewGeometryAligned: boolean;
  maxWebViewCoordDeltaPx: number;
  crossCageReadBlocked: boolean;
  crossCageWriteBlocked: boolean;
  pathTraversalReadWriteBlocked: boolean;
  absoluteAndNullPathBlocked: boolean;
  symlinkEscapeReadBlocked: boolean;
  symlinkEscapeWriteBlocked: boolean;
  symlinkEscapeForceWriteBlocked: boolean;
  externalVictimIntact: boolean;
}

export interface Step33VerificationReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  electronVersion: string;
  chromeVersion: string;
  largeFileAndShortcuts: Step33LargeFileAndShortcutsReport;
  guestCollaboration: Step33GuestCollaborationReport;
  multiTabAndSecurity: Step33MultiTabAndSecurityReport;
  errors: string[];
}

interface RendererMonacoDiag {
  mounted: boolean;
  themeName: string;
  activeCageId: string;
  activeTabKey: string;
  activeRelativePath: string | null;
  languageId: string | null;
  contentKind: string | null;
  lineCount: number;
  value: string;
  isDirty: boolean;
  diskDeleted: boolean;
  hasConflict: boolean;
  conflictDismissed: boolean;
  cursorLineNumber: number;
  cursorColumn: number;
  scrollTop: number;
  visibleStartLine: number;
  visibleEndLine: number;
  hasEditorTextFocus: boolean;
  hasEditorWidgetFocus: boolean;
  findWidgetVisible: boolean;
  replaceWidgetVisible: boolean;
  hotReloadCount: number;
  lastHotReloadAtMs: number;
  spawnedWorkerCount: number;
  spawnedWorkerLabels: string[];
}

interface RendererMonacoTabDiag {
  tabKey: string;
  cageId: string;
  mountId: string;
  relativePath: string;
  guestFullPath: string;
  name: string;
  languageId: string;
  contentKind: string;
  isDirty: boolean;
  diskDeleted: boolean;
  hasConflict: boolean;
  conflictDismissed: boolean;
  lineCount: number;
  sizeBytes: number;
  lastSavedSha256: string;
}

async function waitForCondition<T>(
  probe: () => Promise<T | null | false>,
  timeoutMs: number,
  intervalMs = 25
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

async function settleFrames(mainWindow: BrowserWindow, waitMs = 60): Promise<void> {
  await new Promise((r) => setTimeout(r, waitMs));
  await mainWindow.webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
    true
  );
}

async function expectThrowsAsync(
  label: string,
  fn: () => Promise<unknown> | unknown,
  errors: string[]
): Promise<boolean> {
  try {
    await fn();
    errors.push(`Security assertion failed: expected '${label}' to be rejected, but it succeeded`);
    return false;
  } catch {
    return true;
  }
}

function generate1500LineTypeScriptSource(): string {
  const lines: string[] = [
    '// Gulugulu Cage Step 3.3 — 1,500-Line Offline Monaco Benchmark & Sync Fixture',
    'export interface CageTelemetrySample {',
    '  readonly index: number;',
    '  readonly cageId: string;',
    '  readonly latencyMs: number;',
    '  readonly regionLocked: boolean;',
    '}',
    '',
    'export const STEP33_HEADER_VERSION = "v0.3-step-3.3-initial";',
    'export const STEP33_LINE_10_SLOT = "initial_line_10";'
  ];

  while (lines.length < 1495) {
    const lineNum = lines.length + 1;
    lines.push(
      `export const sampleMetricLine${lineNum}: CageTelemetrySample = { index: ${lineNum}, cageId: "cage-in-33", latencyMs: ${(lineNum % 47) + 12}, regionLocked: true };`
    );
  }

  lines.push('export function summarize1500Lines(items: CageTelemetrySample[]): number {');
  lines.push('  return items.reduce((acc, item) => acc + item.latencyMs, 0);');
  lines.push('}');
  lines.push('export const STEP33_TAIL_SENTINEL = "LINE_1499_READY";');
  lines.push('// EOF_LINE_1500');

  if (lines.length !== 1500) {
    throw new Error(`Fixture generator bug: expected 1500 lines, got ${lines.length}`);
  }
  return lines.join('\n');
}

export async function runStep33Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  preCapturedExternalRequests?: string[];
  preCapturedConsoleErrors?: string[];
  outputPath?: string;
}): Promise<Step33VerificationReport> {
  const {
    mainWindow,
    engineClient,
    manager,
    preCapturedExternalRequests,
    preCapturedConsoleErrors,
    outputPath
  } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;

  // Audit 0 external CDN / HTTP(S) / WS(S) requests & 0 console errors from mainWindow workbench renderer
  const externalRendererRequestUrls: string[] = preCapturedExternalRequests ?? [];
  const rendererConsoleErrors: string[] = preCapturedConsoleErrors ?? [];

  if (!preCapturedExternalRequests) {
    const mainWcId = mainWindow.webContents.id;
    mainWindow.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      if (details.webContentsId === mainWcId) {
        const u = details.url;
        if (
          !u.startsWith('file://') &&
          !u.startsWith('blob:') &&
          !u.startsWith('data:') &&
          !u.startsWith('devtools://') &&
          !u.startsWith('chrome-extension://')
        ) {
          externalRendererRequestUrls.push(u);
        }
      }
      callback({});
    });
  }

  const onConsoleMessage = (
    details: Electron.Event<Electron.WebContentsConsoleMessageEventParams>
  ) => {
    if (details.level === 'error') {
      rendererConsoleErrors.push(
        `${details.sourceId}:${details.lineNumber} ${details.message}`
      );
    }
  };
  if (!preCapturedConsoleErrors) {
    mainWindow.webContents.on('console-message', onConsoleMessage);
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gulugulu-step33-'));
  const projADir = path.join(tempRoot, 'proj-a-step33');
  const projBDir = path.join(tempRoot, 'proj-b-step33');
  const externalEscapeDir = path.join(tempRoot, 'outside-sandbox-step33');

  fs.mkdirSync(path.join(projADir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(projADir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(projADir, 'config'), { recursive: true });
  fs.mkdirSync(path.join(projADir, 'assets'), { recursive: true });
  fs.mkdirSync(projBDir, { recursive: true });
  fs.mkdirSync(externalEscapeDir, { recursive: true });

  const host1500TsPath = path.join(projADir, 'src', 'engine1500.ts');
  const initial1500Source = generate1500LineTypeScriptSource();
  fs.writeFileSync(host1500TsPath, initial1500Source, 'utf8');

  fs.writeFileSync(
    path.join(projADir, 'src', 'ephemeral.py'),
    'def ephemeral_task():\n    return "alive-in-cage-a"\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projADir, 'scripts', 'worker.py'),
    'import sys\n\ndef run_worker() -> str:\n    return sys.platform\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projADir, 'config', 'settings.json'),
    '{\n  "cage": "india",\n  "strictLock": true\n}\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projADir, 'notes.md'),
    '# Cage A Notes\n\nInitial markdown notes.\n',
    'utf8'
  );

  // Binary file with PNG signature + NUL bytes (0x00) in first 8KB
  const binaryPayload = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
    0x44, 0x52, 0x00, 0xff, 0x10, 0x00
  ]);
  fs.writeFileSync(path.join(projADir, 'assets', 'logo.bin'), binaryPayload);

  // Oversized file (> 5 MB, e.g. 5.25 MB)
  const oversizedBytes = 5 * 1024 * 1024 + 256 * 1024;
  fs.writeFileSync(
    path.join(projADir, 'assets', 'huge.log'),
    Buffer.alloc(oversizedBytes, 0x41)
  );

  // Cage B isolated Swift file
  fs.writeFileSync(
    path.join(projBDir, 'us-agent.swift'),
    'import Foundation\n\npublic let cageBRegion = "America/Los_Angeles"\n',
    'utf8'
  );

  // External host victim file outside both workspace roots
  const externalVictimFile = path.join(externalEscapeDir, 'host_secret.txt');
  fs.writeFileSync(externalVictimFile, 'HOST_OUTSIDE_SECRET_DO_NOT_MODIFY\n', 'utf8');

  let collapsedEditorAutoExpandedOnFileClick = false;
  let monacoMountedWithLocalWorkers = false;
  let spawnedWorkerCount = 0;
  let spawnedWorkerLabels: string[] = [];
  let detectedLanguageId: string | null = null;
  let renderedLineCount = 0;
  let scrolledToBottomLine1200Plus = false;
  let bottomVisibleEndLine = 0;
  let scrolledBackToTopLine1 = false;
  let topVisibleStartLine = 0;
  let monacoKeystrokesIsolatedFromWebView = false;
  let leakedWebViewKeyCount = 0;
  let cmdFOpenedMonacoFindWithoutBrowserFind = false;
  let altCmdFOpenedMonacoReplace = false;
  let webViewCmdFPreservedBrowserFind = false;
  let cmdSSavedHostAndGuestIdentical = false;
  let selfSaveZeroFalseConflictOrToast = false;

  let cleanHotReloadLatencyMs = 9999;
  let cleanHotReloadUnder500Ms = false;
  let cleanHotReloadPreservedScrollLine = false;
  let cleanHotReloadZeroFalseConflict = false;
  let dirtyConflictPreservedUnsavedCode = false;
  let dirtyConflictBannerDisplayed = false;
  let ignoreKeptOptimisticLockOnCmdS = false;
  let loadDiskLatestSyncedGuestContent = false;
  let forceOverwriteSavedToHostAndGuest = false;
  let externalDeleteBannerDisplayed = false;
  let externalDeleteResaveRestoredToGuest = false;
  let externalDeleteCloseTabSucceeded = false;
  let fileTreeRenameUpdatedOpenTab = false;

  let threeLanguagesOpenedAndSwitched = false;
  let observedLanguages: string[] = [];
  let unsavedCloseInlineConfirmVerified = false;
  let middleClickCloseVerified = false;
  let perCageOpenTabsIsolated = false;
  let themeDarkLightSyncedLive = false;
  let binaryFileNulGuardVerified = false;
  let oversizedFile5MbGuardVerified = false;
  let splitWebViewGeometryAligned = false;
  let maxWebViewCoordDeltaPx = 9999;
  let crossCageReadBlocked = false;
  let crossCageWriteBlocked = false;
  let pathTraversalReadWriteBlocked = false;
  let absoluteAndNullPathBlocked = false;
  let symlinkEscapeReadBlocked = false;
  let symlinkEscapeWriteBlocked = false;
  let symlinkEscapeForceWriteBlocked = false;
  let externalVictimIntact = false;

  const getMonacoDiag = async (): Promise<RendererMonacoDiag | null> => {
    return (await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.getActiveDiagnostic() ?? null`,
      true
    )) as RendererMonacoDiag | null;
  };

  const listOpenTabs = async (cageId?: string): Promise<RendererMonacoTabDiag[]> => {
    return (await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.listOpenTabs(${
        cageId ? JSON.stringify(cageId) : 'undefined'
      }) ?? []`,
      true
    )) as RendererMonacoTabDiag[];
  };

  try {
    // 0. Initialize isolated Cage A (India) & Cage B (United States)
    for (const existing of [...manager.getCageOrder()]) {
      await manager.deleteCageProfile(existing, { autoActivateNext: false });
    }

    const startUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
    const liveInProxy = (process.env.CAGE_IN_PROXY || process.env.CAGE_A_PROXY || '').trim();
    const liveUsProxy = (process.env.CAGE_US_PROXY || process.env.CAGE_B_PROXY || '').trim();

    const profileA = await manager.createCageProfile({
      id: 'cage-in-33',
      name: '🇮🇳 印度开发笼 A',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      startUrl,
      proxy: { proxyUrl: liveMode ? liveInProxy : 'mock://in' },
      workspaceMounts: [
        {
          name: 'proj-a-step33',
          hostPath: projADir,
          readOnly: false
        }
      ]
    });

    const profileB = await manager.createCageProfile({
      id: 'cage-us-33',
      name: '🇺🇸 美区开发笼 B',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      startUrl,
      proxy: { proxyUrl: liveMode ? liveUsProxy : 'mock://us' },
      workspaceMounts: [
        {
          name: 'proj-b-step33',
          hostPath: projBDir,
          readOnly: false
        }
      ]
    });

    const mountA = profileA.workspaceMounts[0];
    const mountB = profileB.workspaceMounts[0];
    if (!mountA || !mountB) {
      throw new Error('Expected workspace mounts on both Cage A and Cage B');
    }

    const [pfA, pfB] = await Promise.all([
      manager.activateCage('cage-in-33', startUrl),
      manager.activateCage('cage-us-33', startUrl)
    ]);
    if (!pfA.ok || pfA.blocked) {
      errors.push(`Cage A preflight failed: ${JSON.stringify(pfA)}`);
    }
    if (!pfB.ok || pfB.blocked) {
      errors.push(`Cage B preflight failed: ${JSON.stringify(pfB)}`);
    }

    manager.switchCage('cage-in-33');
    // Boot Cage A's real 5-Namespace Linux container with VirtioFS `/workspace/proj-a-step33`
    await manager.ensureCageReadyForPty('cage-in-33');

    // =========================================================================
    // 1. Collapsed Editor Auto-Expand + 1,500-Line TS Render, Scroll, Focus, Shortcuts & Cmd+S
    // =========================================================================
    // Start in `split` mode with `editorVisible: false` (collapsed!) to prove clicking a file auto-expands it!
    manager.updateLayoutState(
      {
        layoutMode: 'split',
        fileTreeVisible: true,
        editorVisible: false,
        editorSplitRatio: 0.48
      },
      { notifyRendererMode: true, reason: 'ipc' }
    );
    await settleFrames(mainWindow, 120);

    // Expand `src` directory in WorkspaceFileTreePanel
    const srcNodeReady = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-mount-name="proj-a-step33"][data-rel-path="src"]'))`,
        true
      )) as boolean;
    }, 5000);
    if (!srcNodeReady) {
      throw new Error('src node did not render in Cage A file tree');
    }

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-mount-name="proj-a-step33"][data-rel-path="src"]')?.click(); true;`,
      true
    );

    const ts1500NodeReady = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="src/engine1500.ts"]'))`,
        true
      )) as boolean;
    }, 5000);
    if (!ts1500NodeReady) {
      throw new Error('src/engine1500.ts did not appear under expanded src folder');
    }

    // Click `src/engine1500.ts` while editor is collapsed -> MUST auto-expand editor & mount 1,500-line TS model!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="src/engine1500.ts"]')?.click(); true;`,
      true
    );

    const loaded1500Diag = await waitForCondition(async () => {
      const d = await getMonacoDiag();
      if (
        d &&
        d.mounted &&
        d.activeRelativePath === 'src/engine1500.ts' &&
        d.contentKind === 'text' &&
        d.lineCount === 1500 &&
        d.languageId === 'typescript'
      ) {
        return d;
      }
      return null;
    }, 8000);

    if (!loaded1500Diag) {
      throw new Error('Monaco Editor failed to open and render 1,500-line src/engine1500.ts');
    }

    await settleFrames(mainWindow, 120);

    // Wait briefly for Monaco's syntax/TS background web worker to spawn
    const workerDiag = await waitForCondition(async () => {
      const d = await getMonacoDiag();
      const domViewLines = (await mainWindow.webContents.executeJavaScript(
        `document.querySelectorAll('[data-testid="monaco-canvas-host"] .monaco-editor .view-lines .view-line').length`,
        true
      )) as number;
      if (d && d.spawnedWorkerCount >= 1 && domViewLines >= 5) {
        return d;
      }
      return null;
    }, 6000);

    const postLoadDiag = workerDiag ?? (await getMonacoDiag())!;
    collapsedEditorAutoExpandedOnFileClick =
      manager.getLayoutState().editorVisible === true &&
      ((await mainWindow.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-testid="editor-slot-pane"]');
          return Boolean(el && window.getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height >= 120);
        })()`,
        true
      )) as boolean);

    detectedLanguageId = postLoadDiag.languageId;
    renderedLineCount = postLoadDiag.lineCount;
    spawnedWorkerCount = postLoadDiag.spawnedWorkerCount;
    spawnedWorkerLabels = postLoadDiag.spawnedWorkerLabels;
    monacoMountedWithLocalWorkers =
      postLoadDiag.mounted &&
      detectedLanguageId === 'typescript' &&
      renderedLineCount === 1500 &&
      spawnedWorkerCount >= 1;

    if (!collapsedEditorAutoExpandedOnFileClick) {
      errors.push('Clicking file in tree while editor slot was collapsed did not auto-expand editor');
    }
    if (!monacoMountedWithLocalWorkers) {
      errors.push(
        `Monaco 1,500-line TS mount/worker check failed: mounted=${postLoadDiag.mounted}, lang=${detectedLanguageId}, lines=${renderedLineCount}, workers=${spawnedWorkerCount}`
      );
    }

    // 1B. Scroll down to bottom (line 1,420 -> > 1,200+) and verify virtualized rendering, then scroll back to top (line 1)
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.scrollToLine(1420); true;`,
      true
    );
    await settleFrames(mainWindow, 80);
    const bottomDiag = await getMonacoDiag();
    bottomVisibleEndLine = bottomDiag?.visibleEndLine ?? 0;
    scrolledToBottomLine1200Plus =
      bottomVisibleEndLine >= 1200 && (bottomDiag?.scrollTop ?? 0) > 5000;
    if (!scrolledToBottomLine1200Plus) {
      errors.push(
        `Scrolling 1,500-line file to bottom failed: visibleEndLine=${bottomVisibleEndLine}, scrollTop=${bottomDiag?.scrollTop ?? 0}`
      );
    }

    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.scrollToLine(1); true;`,
      true
    );
    await settleFrames(mainWindow, 80);
    const topDiag = await getMonacoDiag();
    topVisibleStartLine = topDiag?.visibleStartLine ?? 999;
    scrolledBackToTopLine1 = topVisibleStartLine === 1;
    if (!scrolledBackToTopLine1) {
      errors.push(`Scrolling back to top line 1 failed: visibleStartLine=${topVisibleStartLine}`);
    }

    // 1C. Verify clicking Monaco pulls native focus back from right-hand WebContentsView so 0 keystrokes leak!
    const activeWebTab = manager.getActiveTab('cage-in-33');
    if (!activeWebTab) {
      throw new Error('Expected active browser tab on Cage A in split mode');
    }
    await waitForCondition(async () => {
      const wc = activeWebTab.view.webContents;
      return !wc.isLoadingMainFrame() && wc.getURL() !== 'about:blank' ? true : null;
    }, liveMode ? 20000 : 10000);

    // Focus right-hand WebContentsView first and install a keydown leak spy inside it
    activeWebTab.view.webContents.focus();
    await activeWebTab.view.webContents.executeJavaScript(
      `(() => {
        window.__guluStep33WebLeakedKeys = [];
        window.addEventListener('keydown', (e) => {
          window.__guluStep33WebLeakedKeys.push(e.key);
        }, true);
        return true;
      })()`,
      true
    );
    await new Promise((r) => setTimeout(r, 40));

    // Simulate user clicking & focusing Monaco Editor at Line 9, Column 1, then send real native char events!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const host = document.querySelector('[data-testid="monaco-canvas-host"]');
        host?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        return window.__guluMonacoDiagnostics?.focusAtPosition(9, 1);
      })()`,
      true
    );
    await settleFrames(mainWindow, 60);

    for (const ch of ['/', '/', ' ', 'K', 'E', 'Y', 'O', 'K', ' ']) {
      mainWindow.webContents.sendInputEvent({
        type: 'keyDown',
        keyCode: ch
      });
      mainWindow.webContents.sendInputEvent({
        type: 'char',
        keyCode: ch
      });
      mainWindow.webContents.sendInputEvent({
        type: 'keyUp',
        keyCode: ch
      });
    }
    await settleFrames(mainWindow, 80);

    const line9AfterTyping = (await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.getLineContent(9) ?? ''`,
      true
    )) as string;
    leakedWebViewKeyCount = (await activeWebTab.view.webContents.executeJavaScript(
      `(window.__guluStep33WebLeakedKeys || []).length`,
      true
    )) as number;

    monacoKeystrokesIsolatedFromWebView =
      line9AfterTyping.startsWith('// KEYOK export const STEP33_HEADER_VERSION') &&
      leakedWebViewKeyCount === 0;
    if (!monacoKeystrokesIsolatedFromWebView) {
      errors.push(
        `Monaco focus/keystroke isolation failed: line9=${JSON.stringify(line9AfterTyping)}, leakedToWebView=${leakedWebViewKeyCount}`
      );
    }

    // 1D. Verify `⌘F` & `⌥⌘F` open Monaco's native Find/Replace widget WITHOUT opening Browser Find bar,
    //     while focusing right-hand WebContentsView + `⌘F` still opens Browser Find bar normally!
    const findMenuItem =
      Menu.getApplicationMenu()
        ?.items.find((it) => it.label === 'Edit')
        ?.submenu?.items.find((it) => it.accelerator === 'CmdOrCtrl+F') ?? null;

    if (!findMenuItem?.click) {
      errors.push('Missing native Edit -> Find in Page (CmdOrCtrl+F) menu item');
    } else {
      // Monaco currently has focus -> trigger native Cmd+F menu accelerator
      findMenuItem.click(findMenuItem, mainWindow, {} as Electron.KeyboardEvent);
      const monacoFindReady = await waitForCondition(async () => {
        const d = await getMonacoDiag();
        const browserFindOpen = (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="find-in-page-bar"]'))`,
          true
        )) as boolean;
        return d?.findWidgetVisible && !browserFindOpen ? true : null;
      }, 3000);
      cmdFOpenedMonacoFindWithoutBrowserFind = Boolean(monacoFindReady);

      // Trigger Alt+Cmd+F inside focused Monaco pane -> Replace mode toggles open
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const pane = document.querySelector('[data-testid="editor-slot-pane"]');
          pane?.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'f',
            code: 'KeyF',
            metaKey: true,
            altKey: true,
            bubbles: true,
            cancelable: true
          }));
          return true;
        })()`,
        true
      );
      const monacoReplaceReady = await waitForCondition(async () => {
        const d = await getMonacoDiag();
        return d?.replaceWidgetVisible ? true : null;
      }, 3000);
      altCmdFOpenedMonacoReplace = Boolean(monacoReplaceReady);

      // Now focus right-hand WebContentsView and trigger native Cmd+F menu accelerator -> Browser Find bar opens!
      manager.setTerminalFocused(false, true);
      activeWebTab.view.webContents.focus();
      await new Promise((r) => setTimeout(r, 50));
      findMenuItem.click(findMenuItem, mainWindow, {} as Electron.KeyboardEvent);
      const browserFindOpenedWhenWebFocused = await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="find-in-page-bar"]'))`,
          true
        )) as boolean;
      }, 3000);
      webViewCmdFPreservedBrowserFind = Boolean(browserFindOpenedWhenWebFocused);

      // Close Browser Find bar & return focus to Monaco
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="find-in-page-bar"] button[title="关闭 (Esc)"]')?.click(); true;`,
        true
      );
    }

    if (
      !cmdFOpenedMonacoFindWithoutBrowserFind ||
      !altCmdFOpenedMonacoReplace ||
      !webViewCmdFPreservedBrowserFind
    ) {
      errors.push(
        `Cmd+F / Alt+Cmd+F routing failed: monacoFind=${cmdFOpenedMonacoFindWithoutBrowserFind}, monacoReplace=${altCmdFOpenedMonacoReplace}, webFind=${webViewCmdFPreservedBrowserFind}`
      );
    }

    // 1E. Edit Line 9 cleanly & press `⌘S` to save -> verify Host disk AND Cage A Linux container `/workspace/...` 100% match!
    const savedMarkerLine9 =
      'export const STEP33_HEADER_VERSION = "v0.3-step-3.3-saved-via-cmd-s";';
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.replaceLineText(9, ${JSON.stringify(savedMarkerLine9)}); true;`,
      true
    );
    await settleFrames(mainWindow, 40);

    const dirtyBeforeCmdS = (await getMonacoDiag())?.isDirty === true;
    const hotReloadCountBeforeSave = (await getMonacoDiag())?.hotReloadCount ?? 0;

    // Trigger Cmd+S keydown on editor pane
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const pane = document.querySelector('[data-testid="editor-slot-pane"]');
        pane?.dispatchEvent(new KeyboardEvent('keydown', {
          key: 's',
          code: 'KeyS',
          metaKey: true,
          bubbles: true,
          cancelable: true
        }));
        return true;
      })()`,
      true
    );

    const savedCleanDiag = await waitForCondition(async () => {
      const d = await getMonacoDiag();
      return d && !d.isDirty ? d : null;
    }, 5000);

    // Wait 160ms past macOS FSEvents debounce window to confirm self-save echo triggers 0 false hot-reload / conflict
    await settleFrames(mainWindow, 160);
    const afterEchoWindowDiag = await getMonacoDiag();

    const hostDiskAfterCmdS = fs.readFileSync(host1500TsPath, 'utf8');
    const guestCatAfterCmdS = await engineClient.execInCage({
      cage_id: 'cage-in-33',
      argv: ['cat', '/workspace/proj-a-step33/src/engine1500.ts']
    });

    cmdSSavedHostAndGuestIdentical =
      dirtyBeforeCmdS &&
      Boolean(savedCleanDiag) &&
      afterEchoWindowDiag !== null &&
      afterEchoWindowDiag.lineCount === 1500 &&
      hostDiskAfterCmdS.includes(savedMarkerLine9) &&
      hostDiskAfterCmdS === afterEchoWindowDiag.value &&
      guestCatAfterCmdS.exit_code === 0 &&
      guestCatAfterCmdS.stdout === afterEchoWindowDiag.value;

    selfSaveZeroFalseConflictOrToast =
      Boolean(afterEchoWindowDiag) &&
      !afterEchoWindowDiag!.hasConflict &&
      afterEchoWindowDiag!.hotReloadCount === hotReloadCountBeforeSave &&
      !((await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-conflict-banner"]')) ||
         Boolean(document.querySelector('[data-testid="monaco-hot-reload-toast"]'))`,
        true
      )) as boolean);

    if (!cmdSSavedHostAndGuestIdentical) {
      errors.push('Cmd+S save failed to synchronize 1,500-line buffer identically across Host and Cage A container');
    }
    if (!selfSaveZeroFalseConflictOrToast) {
      errors.push('Self-save echo erroneously triggered hot-reload toast or conflict banner');
    }

    // =========================================================================
    // 2. Real-Time Collaboration with Cage A Linux Container (Hot-Reload + Conflict + Delete + Rename)
    // =========================================================================
    // 2A. Clean State Automatic Hot-Reload (< 500ms) + Scroll ViewState Preservation
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.scrollToLine(600); true;`,
      true
    );
    await settleFrames(mainWindow, 60);
    const scrollLineBeforeHotReload = (await getMonacoDiag())?.visibleStartLine ?? 1;

    const hotReloadMarker = 'export const AGY_CONTAINER_HOT_RELOAD = "synced_from_linux_netns_v1";';
    const guestModifyRes = await engineClient.execInCage({
      cage_id: 'cage-in-33',
      cwd: '/workspace/proj-a-step33',
      argv: [
        'python3',
        '-c',
        [
          'import pathlib',
          'p = pathlib.Path("src/engine1500.ts")',
          'lines = p.read_text(encoding="utf-8").splitlines()',
          `lines[9] = ${JSON.stringify(hotReloadMarker)}`,
          'p.write_text("\\n".join(lines), encoding="utf-8")'
        ].join('\n')
      ]
    });
    const afterGuestWriteEpochMs = Date.now();
    if (!guestModifyRes.ok || guestModifyRes.exit_code !== 0) {
      throw new Error(`Guest container write failed: ${JSON.stringify(guestModifyRes)}`);
    }

    const hotReloadedAtMs = await waitForCondition(async () => {
      const line10 = (await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics?.getLineContent(10) ?? ''`,
        true
      )) as string;
      return line10 === hotReloadMarker ? Date.now() : null;
    }, 4000, 12);

    if (hotReloadedAtMs !== null) {
      cleanHotReloadLatencyMs = Math.max(0, hotReloadedAtMs - afterGuestWriteEpochMs);
      cleanHotReloadUnder500Ms = cleanHotReloadLatencyMs < 500;
    }

    await settleFrames(mainWindow, 40);
    const afterHotReloadDiag = await getMonacoDiag();
    const hotReloadToastPresent = (await mainWindow.webContents.executeJavaScript(
      `Boolean(document.querySelector('[data-testid="monaco-hot-reload-toast"]'))`,
      true
    )) as boolean;

    cleanHotReloadPreservedScrollLine =
      scrollLineBeforeHotReload > 500 &&
      Math.abs((afterHotReloadDiag?.visibleStartLine ?? 0) - scrollLineBeforeHotReload) <= 5;
    cleanHotReloadZeroFalseConflict =
      Boolean(afterHotReloadDiag) &&
      !afterHotReloadDiag!.isDirty &&
      !afterHotReloadDiag!.hasConflict &&
      hotReloadToastPresent;

    if (!cleanHotReloadUnder500Ms) {
      errors.push(
        `Clean tab automatic hot-reload latency ${cleanHotReloadLatencyMs}ms exceeded 500ms target`
      );
    }
    if (!cleanHotReloadPreservedScrollLine || !cleanHotReloadZeroFalseConflict) {
      errors.push(
        `Clean hot-reload state check failed: scrollBefore=${scrollLineBeforeHotReload}, scrollAfter=${afterHotReloadDiag?.visibleStartLine}, cleanNoConflict=${cleanHotReloadZeroFalseConflict}`
      );
    }

    // 2B. Dirty Tab Conflict Protection (`isDirty === true` + Guest writes -> preserve user code + show banner!)
    const localUnsavedV1 = 'export const LOCAL_UNSAVED_EDIT_V1 = "user_typing_in_monaco_do_not_lose";';
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.replaceLineText(10, ${JSON.stringify(localUnsavedV1)}); true;`,
      true
    );
    await settleFrames(mainWindow, 40);

    const containerConflictV1 = 'export const CONTAINER_CONFLICT_V1 = "agy_modified_on_disk_v1";';
    await engineClient.execInCage({
      cage_id: 'cage-in-33',
      cwd: '/workspace/proj-a-step33',
      argv: [
        'python3',
        '-c',
        [
          'import pathlib',
          'p = pathlib.Path("src/engine1500.ts")',
          'lines = p.read_text(encoding="utf-8").splitlines()',
          `lines[9] = ${JSON.stringify(containerConflictV1)}`,
          'p.write_text("\\n".join(lines), encoding="utf-8")'
        ].join('\n')
      ]
    });

    const conflictBannerReady = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-conflict-banner"]'))`,
        true
      )) as boolean;
    }, 4000);

    const line10DuringConflict = (await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.getLineContent(10) ?? ''`,
      true
    )) as string;

    dirtyConflictBannerDisplayed = Boolean(conflictBannerReady);
    dirtyConflictPreservedUnsavedCode = line10DuringConflict === localUnsavedV1;
    if (!dirtyConflictBannerDisplayed || !dirtyConflictPreservedUnsavedCode) {
      errors.push(
        `Dirty conflict protection failed: banner=${dirtyConflictBannerDisplayed}, preserved=${dirtyConflictPreservedUnsavedCode} (line10=${line10DuringConflict})`
      );
    }

    // Test clicking `忽略` -> hides banner temporarily, AND subsequent normal `⌘S` is STILL guarded by SHA-256 optimistic lock!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-conflict-ignore-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 40);
    const hiddenAfterIgnore = (await mainWindow.webContents.executeJavaScript(
      `!document.querySelector('[data-testid="monaco-conflict-banner"]')`,
      true
    )) as boolean;
    const normalSaveResultAfterIgnore = (await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.saveActiveTab(false)`,
      true
    )) as boolean;
    await settleFrames(mainWindow, 50);
    const reappearedOnCmdS = (await mainWindow.webContents.executeJavaScript(
      `Boolean(document.querySelector('[data-testid="monaco-conflict-banner"]'))`,
      true
    )) as boolean;
    ignoreKeptOptimisticLockOnCmdS =
      hiddenAfterIgnore &&
      normalSaveResultAfterIgnore === false &&
      reappearedOnCmdS &&
      fs.readFileSync(host1500TsPath, 'utf8').includes(containerConflictV1);
    if (!ignoreKeptOptimisticLockOnCmdS) {
      errors.push('Ignore button failed to preserve SHA-256 optimistic concurrency lock on subsequent save');
    }

    // Click `载入磁盘最新版` -> discards local unsaved edit & loads container's version
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-conflict-load-disk-btn"]')?.click(); true;`,
      true
    );
    const syncedDiskOk = await waitForCondition(async () => {
      const d = await getMonacoDiag();
      const l10 = (await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics?.getLineContent(10) ?? ''`,
        true
      )) as string;
      return d && !d.isDirty && !d.hasConflict && l10 === containerConflictV1 ? true : null;
    }, 4000);
    loadDiskLatestSyncedGuestContent = Boolean(syncedDiskOk);
    if (!loadDiskLatestSyncedGuestContent) {
      errors.push('Clicking "载入磁盘最新版" failed to load container content');
    }

    // Manufacture 2nd conflict -> Click `覆盖保存我的版本` -> force-writes user version to Host & Guest!
    const localForceWinnerV2 = 'export const LOCAL_FORCE_WINNER_V2 = "monaco_force_overwrite_won";';
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.replaceLineText(10, ${JSON.stringify(localForceWinnerV2)}); true;`,
      true
    );
    await settleFrames(mainWindow, 40);

    await engineClient.execInCage({
      cage_id: 'cage-in-33',
      cwd: '/workspace/proj-a-step33',
      argv: [
        'python3',
        '-c',
        [
          'import pathlib',
          'p = pathlib.Path("src/engine1500.ts")',
          'lines = p.read_text(encoding="utf-8").splitlines()',
          'lines[9] = "export const CONTAINER_LOSER_V2 = 2;"',
          'p.write_text("\\n".join(lines), encoding="utf-8")'
        ].join('\n')
      ]
    });

    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-conflict-banner"]'))`,
        true
      )) as boolean;
    }, 4000);

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-conflict-overwrite-btn"]')?.click(); true;`,
      true
    );

    const overwriteCleanOk = await waitForCondition(async () => {
      const d = await getMonacoDiag();
      return d && !d.isDirty && !d.hasConflict ? true : null;
    }, 4000);

    const hostAfterForce = fs.readFileSync(host1500TsPath, 'utf8');
    const guestAfterForce = await engineClient.execInCage({
      cage_id: 'cage-in-33',
      argv: ['sed', '-n', '10p', '/workspace/proj-a-step33/src/engine1500.ts']
    });
    forceOverwriteSavedToHostAndGuest =
      Boolean(overwriteCleanOk) &&
      hostAfterForce.includes(localForceWinnerV2) &&
      guestAfterForce.stdout.trim() === localForceWinnerV2;
    if (!forceOverwriteSavedToHostAndGuest) {
      errors.push('Clicking "覆盖保存我的版本" failed to force-write user code to Host and Cage A container');
    }

    // 2C. External Deletion Protection (`src/ephemeral.py` deleted in container -> resave -> delete again -> close tab)
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="src/ephemeral.py"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      const d = await getMonacoDiag();
      return d?.activeRelativePath === 'src/ephemeral.py' && d.contentKind === 'text'
        ? true
        : null;
    }, 4000);

    await engineClient.execInCage({
      cage_id: 'cage-in-33',
      cwd: '/workspace/proj-a-step33',
      argv: ['rm', '-f', 'src/ephemeral.py']
    });

    const deletedBannerShown1 = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-deleted-banner"]'))`,
        true
      )) as boolean;
    }, 4000);
    externalDeleteBannerDisplayed = Boolean(deletedBannerShown1);

    // Click "重新保存到磁盘" -> restores file to disk & container!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-deleted-resave-btn"]')?.click(); true;`,
      true
    );
    const restoredAfterDelete = await waitForCondition(async () => {
      const bannerGone = (await mainWindow.webContents.executeJavaScript(
        `!document.querySelector('[data-testid="monaco-deleted-banner"]')`,
        true
      )) as boolean;
      return bannerGone && fs.existsSync(path.join(projADir, 'src', 'ephemeral.py'))
        ? true
        : null;
    }, 4000);
    const guestCheckRestored = await engineClient.execInCage({
      cage_id: 'cage-in-33',
      argv: ['cat', '/workspace/proj-a-step33/src/ephemeral.py']
    });
    externalDeleteResaveRestoredToGuest =
      Boolean(restoredAfterDelete) &&
      guestCheckRestored.exit_code === 0 &&
      guestCheckRestored.stdout.includes('alive-in-cage-a');

    // Delete a 2nd time in container -> click "关闭标签页"
    await engineClient.execInCage({
      cage_id: 'cage-in-33',
      cwd: '/workspace/proj-a-step33',
      argv: ['rm', '-f', 'src/ephemeral.py']
    });
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-deleted-banner"]'))`,
        true
      )) as boolean;
    }, 4000);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-deleted-close-btn"]')?.click(); true;`,
      true
    );
    const closedDeletedTab = await waitForCondition(async () => {
      const tabs = await listOpenTabs('cage-in-33');
      return !tabs.some((t) => t.relativePath === 'src/ephemeral.py') ? true : null;
    }, 3000);
    externalDeleteCloseTabSucceeded = Boolean(closedDeletedTab);

    if (
      !externalDeleteBannerDisplayed ||
      !externalDeleteResaveRestoredToGuest ||
      !externalDeleteCloseTabSucceeded
    ) {
      errors.push(
        `External deletion flow failed: banner=${externalDeleteBannerDisplayed}, resave=${externalDeleteResaveRestoredToGuest}, close=${externalDeleteCloseTabSucceeded}`
      );
    }

    // 2D. FileTree Rename Synchronization (`notes.md` -> `ARCHITECTURE.md`)
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="notes.md"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await getMonacoDiag())?.activeRelativePath === 'notes.md' ? true : null;
    }, 4000);

    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const row = document.querySelector('[data-testid="filetree-node"][data-rel-path="notes.md"]');
        row?.querySelector('[data-testid="filetree-action-rename"]')?.click();
        return true;
      })()`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-inline-rename-input"]'))`,
        true
      )) as boolean;
    }, 3000);
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const input = document.querySelector('[data-testid="filetree-inline-rename-input"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        setter.call(input, 'ARCHITECTURE.md');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
      true
    );
    await settleFrames(mainWindow, 30);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-inline-rename-submit"]')?.click(); true;`,
      true
    );

    const renameSyncedOk = await waitForCondition(async () => {
      const d = await getMonacoDiag();
      const tabDomOk = (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const tab = document.querySelector('[data-testid="monaco-file-tab"][data-rel-path="ARCHITECTURE.md"]');
          return Boolean(tab && (tab.getAttribute('title') || '').includes('/workspace/proj-a-step33/ARCHITECTURE.md'));
        })()`,
        true
      )) as boolean;
      return d?.activeRelativePath === 'ARCHITECTURE.md' && !d.diskDeleted && tabDomOk
        ? true
        : null;
    }, 4000);
    fileTreeRenameUpdatedOpenTab = Boolean(renameSyncedOk);
    if (!fileTreeRenameUpdatedOpenTab) {
      errors.push('Renaming open file in WorkspaceFileTreePanel did not update Monaco tab path/title');
    }

    // Middle-click (`auxclick` button=1) close clean `ARCHITECTURE.md` tab
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const tab = document.querySelector('[data-testid="monaco-file-tab"][data-rel-path="ARCHITECTURE.md"]');
        tab?.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
        return true;
      })()`,
      true
    );
    const middleClosedOk = await waitForCondition(async () => {
      const tabs = await listOpenTabs('cage-in-33');
      return !tabs.some((t) => t.relativePath === 'ARCHITECTURE.md') ? true : null;
    }, 3000);
    middleClickCloseVerified = Boolean(middleClosedOk);
    if (!middleClickCloseVerified) {
      errors.push('Middle-click (auxclick button=1) failed to close editor tab');
    }

    // =========================================================================
    // 3. Multi-Tab (3 Languages), Per-Cage Isolation, Theme Sync, Binary/Oversized & Security Redlines
    // =========================================================================
    // Expand `scripts`, `config`, `assets` in Cage A file tree
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="filetree-node"][data-rel-path="scripts"]')?.click();
        document.querySelector('[data-testid="filetree-node"][data-rel-path="config"]')?.click();
        document.querySelector('[data-testid="filetree-node"][data-rel-path="assets"]')?.click();
        return true;
      })()`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(
          document.querySelector('[data-testid="filetree-node"][data-rel-path="scripts/worker.py"]') &&
          document.querySelector('[data-testid="filetree-node"][data-rel-path="config/settings.json"]') &&
          document.querySelector('[data-testid="filetree-node"][data-rel-path="assets/logo.bin"]')
        )`,
        true
      )) as boolean;
    }, 4000);

    // Open `scripts/worker.py` (Python) and `config/settings.json` (JSON) alongside `src/engine1500.ts` (TypeScript)
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="scripts/worker.py"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await getMonacoDiag())?.languageId === 'python' ? true : null;
    }, 4000);

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="config/settings.json"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await getMonacoDiag())?.languageId === 'json' ? true : null;
    }, 4000);

    // Switch across all 3 open language tabs by clicking tab pills in DOM
    const langsSeen: string[] = [];
    for (const rel of ['src/engine1500.ts', 'scripts/worker.py', 'config/settings.json']) {
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="monaco-file-tab"][data-rel-path="${rel}"]')?.click(); true;`,
        true
      );
      await settleFrames(mainWindow, 45);
      const d = await getMonacoDiag();
      if (d?.languageId) {
        langsSeen.push(d.languageId);
      }
    }
    observedLanguages = langsSeen;
    threeLanguagesOpenedAndSwitched =
      JSON.stringify(observedLanguages) ===
      JSON.stringify(['typescript', 'python', 'json']);
    if (!threeLanguagesOpenedAndSwitched) {
      errors.push(
        `3-language multi-tab switch check failed: observed=${JSON.stringify(observedLanguages)}`
      );
    }

    // Dirty `config/settings.json` -> click `×` -> verify inline close confirmation -> cancel -> click `×` -> discard close!
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics?.replaceLineText(2, '  "cage": "india-dirty",'); true;`,
      true
    );
    await settleFrames(mainWindow, 35);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-file-tab"][data-rel-path="config/settings.json"] [data-testid="monaco-tab-close-btn"]')?.click(); true;`,
      true
    );
    const closeConfirmShown = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-close-confirm-bar"]'))`,
        true
      )) as boolean;
    }, 3000);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-close-cancel-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 30);
    const stayedOpenOnCancel = (await listOpenTabs('cage-in-33')).some(
      (t) => t.relativePath === 'config/settings.json' && t.isDirty
    );

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-file-tab"][data-rel-path="config/settings.json"] [data-testid="monaco-tab-close-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-close-discard-btn"]'))`,
        true
      )) as boolean;
    }, 3000);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-close-discard-btn"]')?.click(); true;`,
      true
    );
    const closedAfterDiscard = await waitForCondition(async () => {
      const tabs = await listOpenTabs('cage-in-33');
      return !tabs.some((t) => t.relativePath === 'config/settings.json') ? true : null;
    }, 3000);
    unsavedCloseInlineConfirmVerified =
      Boolean(closeConfirmShown) && stayedOpenOnCancel && Boolean(closedAfterDiscard);
    if (!unsavedCloseInlineConfirmVerified) {
      errors.push('Unsaved tab inline close confirmation workflow failed');
    }

    // Binary file (`assets/logo.bin`) & Oversized file (`assets/huge.log`) safe guards
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="assets/logo.bin"]')?.click(); true;`,
      true
    );
    const binaryGuardDomOk = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-binary-guard"]'))`,
        true
      )) as boolean;
    }, 3000);
    const rawBinaryIpc = manager.workspaceFileService.readFile({
      cageId: 'cage-in-33',
      mountId: mountA.id,
      relativePath: 'assets/logo.bin'
    });
    binaryFileNulGuardVerified =
      Boolean(binaryGuardDomOk) &&
      rawBinaryIpc.isBinary === true &&
      rawBinaryIpc.content === '';
    if (!binaryFileNulGuardVerified) {
      errors.push('Binary NUL-byte file guard failed');
    }

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="assets/huge.log"]')?.click(); true;`,
      true
    );
    const oversizedGuardDomOk = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-too-large-guard"]'))`,
        true
      )) as boolean;
    }, 3000);
    const rawOversizedIpc = manager.workspaceFileService.readFile({
      cageId: 'cage-in-33',
      mountId: mountA.id,
      relativePath: 'assets/huge.log'
    });
    oversizedFile5MbGuardVerified =
      Boolean(oversizedGuardDomOk) &&
      rawOversizedIpc.tooLarge === true &&
      rawOversizedIpc.sizeBytes === oversizedBytes &&
      rawOversizedIpc.content === '';
    if (!oversizedFile5MbGuardVerified) {
      errors.push('Oversized (> 5 MB) file guard failed');
    }

    // Live Dark <-> Light Theme Sync
    const initialThemeName = (await getMonacoDiag())?.themeName;
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="theme-toggle-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 45);
    const toggledThemeName = (await getMonacoDiag())?.themeName;
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="theme-toggle-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 45);
    const restoredThemeName = (await getMonacoDiag())?.themeName;
    themeDarkLightSyncedLive =
      initialThemeName === 'gulugulu-obsidian-dark' &&
      toggledThemeName === 'gulugulu-daylight-light' &&
      restoredThemeName === 'gulugulu-obsidian-dark';
    if (!themeDarkLightSyncedLive) {
      errors.push(
        `Monaco Dark/Light theme sync failed: ${initialThemeName} -> ${toggledThemeName} -> ${restoredThemeName}`
      );
    }

    // Per-Cage Open Tabs Isolation: switch Cage A (`cage-in-33`) -> Cage B (`cage-us-33`) -> back to Cage A!
    manager.switchCage('cage-us-33');
    await settleFrames(mainWindow, 90);
    const cageBDomTabsInitially = (await mainWindow.webContents.executeJavaScript(
      `document.querySelectorAll('[data-testid="monaco-file-tab"]').length`,
      true
    )) as number;

    const usSwiftNodeReady = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-mount-name="proj-b-step33"][data-rel-path="us-agent.swift"]'))`,
        true
      )) as boolean;
    }, 4000);
    if (!usSwiftNodeReady) {
      throw new Error('Cage B us-agent.swift did not render in file tree');
    }
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="us-agent.swift"]')?.click(); true;`,
      true
    );
    const cageBSwiftDiag = await waitForCondition(async () => {
      const d = await getMonacoDiag();
      return d?.activeRelativePath === 'us-agent.swift' && d.languageId === 'swift'
        ? d
        : null;
    }, 4000);

    manager.switchCage('cage-in-33');
    await settleFrames(mainWindow, 90);
    const cageATabsAfterReturn = await listOpenTabs('cage-in-33');
    perCageOpenTabsIsolated =
      cageBDomTabsInitially === 0 &&
      Boolean(cageBSwiftDiag) &&
      cageATabsAfterReturn.some((t) => t.relativePath === 'src/engine1500.ts') &&
      !cageATabsAfterReturn.some((t) => t.relativePath === 'us-agent.swift');
    if (!perCageOpenTabsIsolated) {
      errors.push('Per-cage open editor tabs isolation failed across Cage A <-> Cage B');
    }

    // Verify right-hand WebContentsView geometry alignment (<= 2px) in 3-column split mode
    const vpRect = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const vp = document.querySelector('[data-testid="browser-viewport"]');
        const r = vp ? vp.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
        return {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height)
        };
      })()`,
      true
    )) as ViewportBounds;
    const mountedView = manager.getMountedView();
    if (mountedView && mainWindow.contentView.children.length === 1) {
      const nb = mountedView.getBounds();
      maxWebViewCoordDeltaPx = Math.max(
        Math.abs(Math.round(nb.x) - vpRect.x),
        Math.abs(Math.round(nb.y) - vpRect.y),
        Math.abs(Math.round(nb.width) - vpRect.width),
        Math.abs(Math.round(nb.height) - vpRect.height)
      );
      splitWebViewGeometryAligned = maxWebViewCoordDeltaPx <= 2 && nb.width >= 240;
    }
    if (!splitWebViewGeometryAligned) {
      errors.push(
        `Split-mode WebContentsView bounds misaligned (maxDelta=${maxWebViewCoordDeltaPx}px)`
      );
    }

    // =========================================================================
    // 4. Security Redlines on `readFile` & `writeFile`: Cross-Cage, Traversal & Symlink Escape
    // =========================================================================
    const svc = manager.workspaceFileService;

    crossCageReadBlocked = await expectThrowsAsync(
      'cross-cage readFile (Cage A -> Mount B)',
      () =>
        svc.readFile({
          cageId: 'cage-in-33',
          mountId: mountB.id,
          relativePath: 'us-agent.swift'
        }),
      errors
    );

    crossCageWriteBlocked = await expectThrowsAsync(
      'cross-cage writeFile (Cage A -> Mount B)',
      () =>
        svc.writeFile({
          cageId: 'cage-in-33',
          mountId: mountB.id,
          relativePath: 'us-agent.swift',
          content: 'pwned',
          force: true
        }),
      errors
    );

    const pt1 = await expectThrowsAsync(
      'path traversal readFile (../../.ssh/id_rsa)',
      () =>
        svc.readFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: '../../.ssh/id_rsa'
        }),
      errors
    );
    const pt2 = await expectThrowsAsync(
      'path traversal writeFile (../outside.ts)',
      () =>
        svc.writeFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: '../outside.ts',
          content: 'pwned',
          force: true
        }),
      errors
    );
    pathTraversalReadWriteBlocked = pt1 && pt2;

    const an1 = await expectThrowsAsync(
      'absolute path readFile (/etc/hosts)',
      () =>
        svc.readFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: '/etc/hosts'
        }),
      errors
    );
    const an2 = await expectThrowsAsync(
      'null byte writeFile (bad\\0.ts)',
      () =>
        svc.writeFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: 'bad\0.ts',
          content: 'pwned'
        }),
      errors
    );
    absoluteAndNullPathBlocked = an1 && an2;

    const symHosts = path.join(projADir, 'sym_etc_hosts');
    const symExtDir = path.join(projADir, 'sym_outside_dir');
    const symDanglingExt = path.join(projADir, 'sym_dangling_outside');
    fs.symlinkSync('/etc/hosts', symHosts);
    fs.symlinkSync(externalEscapeDir, symExtDir);
    fs.symlinkSync(path.join(externalEscapeDir, 'dangling_pwn.txt'), symDanglingExt);

    const sr1 = await expectThrowsAsync(
      'symlink escape readFile (/etc/hosts)',
      () =>
        svc.readFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: 'sym_etc_hosts'
        }),
      errors
    );
    const sr2 = await expectThrowsAsync(
      'symlink escape readFile (sym_outside_dir/host_secret.txt)',
      () =>
        svc.readFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: 'sym_outside_dir/host_secret.txt'
        }),
      errors
    );
    symlinkEscapeReadBlocked = sr1 && sr2;

    const sw1 = await expectThrowsAsync(
      'symlink escape writeFile (sym_outside_dir/host_secret.txt)',
      () =>
        svc.writeFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: 'sym_outside_dir/host_secret.txt',
          content: 'OVERWRITTEN'
        }),
      errors
    );
    const sw2 = await expectThrowsAsync(
      'symlink escape writeFile (dangling external symlink)',
      () =>
        svc.writeFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: 'sym_dangling_outside',
          content: 'OVERWRITTEN'
        }),
      errors
    );
    symlinkEscapeWriteBlocked = sw1 && sw2;

    const sfw1 = await expectThrowsAsync(
      'symlink escape force writeFile (sym_outside_dir/new_escape.txt, force=true)',
      () =>
        svc.writeFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: 'sym_outside_dir/new_escape.txt',
          content: 'FORCE_ESCAPE',
          force: true
        }),
      errors
    );
    const sfw2 = await expectThrowsAsync(
      'symlink escape force writeFile (dangling external symlink, force=true)',
      () =>
        svc.writeFile({
          cageId: 'cage-in-33',
          mountId: mountA.id,
          relativePath: 'sym_dangling_outside',
          content: 'FORCE_ESCAPE',
          force: true
        }),
      errors
    );
    symlinkEscapeForceWriteBlocked = sfw1 && sfw2;

    externalVictimIntact =
      fs.existsSync(externalVictimFile) &&
      fs.readFileSync(externalVictimFile, 'utf8') ===
        'HOST_OUTSIDE_SECRET_DO_NOT_MODIFY\n' &&
      !fs.existsSync(path.join(externalEscapeDir, 'new_escape.txt')) &&
      !fs.existsSync(path.join(externalEscapeDir, 'dangling_pwn.txt'));
    if (!externalVictimIntact) {
      errors.push('External host file integrity outside workspace root was violated!');
    }
  } finally {
    if (!preCapturedConsoleErrors) {
      mainWindow.webContents.removeListener('console-message', onConsoleMessage);
    }
    await manager.ptyManager.closeAllSessionsAsync().catch(() => {});
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failure
    }
  }

  const offlineZeroExternalRequests = externalRendererRequestUrls.length === 0;
  if (!offlineZeroExternalRequests) {
    errors.push(
      `Workbench renderer made forbidden external network requests: ${JSON.stringify(
        externalRendererRequestUrls
      )}`
    );
  }
  const zeroRendererConsoleErrors = rendererConsoleErrors.length === 0;
  if (!zeroRendererConsoleErrors) {
    errors.push(
      `Workbench renderer emitted console errors: ${JSON.stringify(rendererConsoleErrors)}`
    );
  }

  const report: Step33VerificationReport = {
    ok: errors.length === 0,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    largeFileAndShortcuts: {
      offlineZeroExternalRequests,
      externalRendererRequestUrls,
      zeroRendererConsoleErrors,
      rendererConsoleErrors,
      collapsedEditorAutoExpandedOnFileClick,
      monacoMountedWithLocalWorkers,
      spawnedWorkerCount,
      spawnedWorkerLabels,
      detectedLanguageId,
      renderedLineCount,
      scrolledToBottomLine1200Plus,
      bottomVisibleEndLine,
      scrolledBackToTopLine1,
      topVisibleStartLine,
      monacoKeystrokesIsolatedFromWebView,
      leakedWebViewKeyCount,
      cmdFOpenedMonacoFindWithoutBrowserFind,
      altCmdFOpenedMonacoReplace,
      webViewCmdFPreservedBrowserFind,
      cmdSSavedHostAndGuestIdentical,
      selfSaveZeroFalseConflictOrToast
    },
    guestCollaboration: {
      cleanHotReloadLatencyMs,
      cleanHotReloadUnder500Ms,
      cleanHotReloadPreservedScrollLine,
      cleanHotReloadZeroFalseConflict,
      dirtyConflictPreservedUnsavedCode,
      dirtyConflictBannerDisplayed,
      ignoreKeptOptimisticLockOnCmdS,
      loadDiskLatestSyncedGuestContent,
      forceOverwriteSavedToHostAndGuest,
      externalDeleteBannerDisplayed,
      externalDeleteResaveRestoredToGuest,
      externalDeleteCloseTabSucceeded,
      fileTreeRenameUpdatedOpenTab
    },
    multiTabAndSecurity: {
      threeLanguagesOpenedAndSwitched,
      observedLanguages,
      unsavedCloseInlineConfirmVerified,
      middleClickCloseVerified,
      perCageOpenTabsIsolated,
      themeDarkLightSyncedLive,
      binaryFileNulGuardVerified,
      oversizedFile5MbGuardVerified,
      splitWebViewGeometryAligned,
      maxWebViewCoordDeltaPx,
      crossCageReadBlocked,
      crossCageWriteBlocked,
      pathTraversalReadWriteBlocked,
      absoluteAndNullPathBlocked,
      symlinkEscapeReadBlocked,
      symlinkEscapeWriteBlocked,
      symlinkEscapeForceWriteBlocked,
      externalVictimIntact
    },
    errors
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
