import { app, BrowserWindow, nativeTheme } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_REAL_NEW_TAB_URL,
  PRESET_BOOKMARKS,
  type ThemeMode,
  type WorkspaceLayoutMode
} from '../shared/types';
import { DEFAULT_NURTURE_START_URL } from '../shared/regionPresets';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import type { EngineOnboardingService } from './engineOnboardingService';

export interface Step43ScreenshotEntry {
  id: string;
  filename: string;
  filePath: string;
  width: number;
  height: number;
  theme: ThemeMode;
  byteSize: number;
}

export interface Step43TopbarAuditSample {
  viewport: string;
  theme: ThemeMode;
  layoutMode: WorkspaceLayoutMode;
  topbarHeightPx: number;
  topbarScrollWidth: number;
  topbarClientWidth: number;
  hasLegacySecondModeBar: boolean;
  docScrollWidth: number;
  windowInnerWidth: number;
  noHorizontalOverflow: boolean;
  noThreeZoneOverlap: boolean;
  topbarHasNoExitIpText: boolean;
  statusbarMemoryNotTruncated: boolean;
}

export interface Step43FileTreeTruncationAudit {
  treeWidthPx: number;
  renderedText: string;
  clientWidth: number;
  scrollWidth: number;
  isTruncated: boolean;
  hasGreenRwBadge: boolean;
  rootActionsRestOpacity: string;
}

export interface Step43DogfoodingPolishAudit {
  minWindowSizeVerified: boolean;
  minWidth: number;
  minHeight: number;
  narrow1080NoOverlapAndNoMemTrunc: boolean;
  topbarShieldHasZeroIpText: boolean;
  threeStateThemeVerified: boolean;
  duplicateCollapseExpandButtonsRemoved: boolean;
  customSplitSwapVerified: boolean;
  browserLeftWebViewDeltaPx: number;
  browserLeftDragIncreasedBrowserWidth: boolean;
  terminalTopDragIncreasedTerminalHeight: boolean;
  customSplitPersistedToDisk: boolean;
  newTabUrlSplitVerified: boolean;
  defaultThreeBookmarksVerified: boolean;
  customBookmarksCrudAndPersistVerified: boolean;
  cageCardZeroHoverShiftVerified: boolean;
  cageCardHoverWidthDeltaPx: number;
  cageCardHoverHeightDeltaPx: number;
  cageCardQuickActionCount: number;
  globalSettingsPurifiedVerified: boolean;
  footerButtonsBaselineAlignedVerified: boolean;
  footerButtonsHeightDeltaPx: number;
  footerButtonsTopDeltaPx: number;
  fullWidthStatusbarAndReadonlyEngineVerified: boolean;
}

export interface Step43CodeModeLayoutAudit {
  webModeHidesLayoutPrefs: boolean;
  splitModeShowsSplitLayoutPrefsOnly: boolean;
  codeModeShowsCodeLayoutPrefsOnly: boolean;
  dynamicOrderLabelsVerified: boolean;
  horizontalEditorFirstVerified: boolean;
  horizontalTerminalFirstVerified: boolean;
  horizontalDragEditorFirstUpdatedRatio: boolean;
  horizontalDragTerminalFirstUpdatedRatio: boolean;
  persistedToDiskAndReloadRestored: boolean;
  persistedRatioAfterDrag: number;
}

export interface Step43VerificationReport {
  ok: boolean;
  mode: 'mock' | 'live';
  timestamp: string;
  screenshotDir: string;
  screenshots: Step43ScreenshotEntry[];
  cssHygiene: {
    cssFilesScanned: string[];
    transitionAllCount: number;
    hasPrefersReducedMotion: boolean;
  };
  topbarSamples: Step43TopbarAuditSample[];
  fileTreeAudit: {
    atDefault200Px: Step43FileTreeTruncationAudit;
    atMin180Px: Step43FileTreeTruncationAudit;
  };
  codeModeLayoutAudit: Step43CodeModeLayoutAudit;
  preflightVisualizerAudit: {
    sixItemsRenderedOnCeremony: boolean;
    itemCount: number;
    passedHoldHeadingText: string;
    webViewUnmountedDuringHold: boolean;
    webViewMountedAfterSkipOrFinish: boolean;
    zeroFlashGreenOnRerunVerified: boolean;
    initialCheckingSampleCount: number;
    countdownLabelsObserved: string[];
    passedHoldDurationMs: number;
    passedHoldStayedApprox2000Ms: boolean;
    skipButtonImmediateEnterMs: number;
    skipButtonImmediateEnterVerified: boolean;
    circuitBreakerHaltedRedOnMismatch: boolean;
    circuitBreakerCode: string | null;
    onlineSwitchSamplesMs: number[];
    onlineSwitchMaxMs: number;
    visualizerTriggeredDuringOnlineSwitch: boolean;
  };
  popoverZeroOcclusionAudit: {
    shieldPopoverUnmountedWebView: boolean;
    shieldPopoverRestoredWebView: boolean;
    settingsPopoverUnmountedWebView: boolean;
    settingsPopoverToggledSuspendWeb: boolean;
    settingsPopoverToggledTheme: boolean;
    settingsPopoverRestoredWebView: boolean;
  };
  dogfoodingPolishAudit: Step43DogfoodingPolishAudit;
  onboardingVisualAudit: {
    step1RenderedCleanly: boolean;
    step2RenderedCleanly: boolean;
    hasDecorativeHeroEyebrowBadge: boolean;
    noOverflowAt1280x800: boolean;
  };
  errors: string[];
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function settleFrames(mainWindow: BrowserWindow, waitMs = 110): Promise<void> {
  await mainWindow.webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
    true
  );
  await sleep(waitMs);
}

async function waitForDom<T>(
  mainWindow: BrowserWindow,
  expression: string,
  predicate: (val: T) => boolean,
  timeoutMs = 12000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastVal: unknown;
  while (Date.now() < deadline) {
    lastVal = await mainWindow.webContents.executeJavaScript(expression, true);
    if (predicate(lastVal as T)) {
      return lastVal as T;
    }
    await sleep(35);
  }
  throw new Error(
    `Timed out waiting for DOM condition (${timeoutMs}ms): ${expression} -> last=${JSON.stringify(
      lastVal
    )}`
  );
}

export async function runStep43Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  onboardingService?: EngineOnboardingService | null;
  repoRoot: string;
  screenshotDir?: string;
  outputPath?: string;
}): Promise<Step43VerificationReport> {
  const {
    mainWindow,
    manager,
    onboardingService,
    repoRoot,
    outputPath
  } = params;

  const errors: string[] = [];
  const screenshotDir =
    params.screenshotDir ||
    process.env.GULUGULU_STEP43_SCREENSHOT_DIR?.trim() ||
    fs.mkdtempSync(path.join(os.tmpdir(), 'gulugulu-step43-shots-'));
  fs.mkdirSync(screenshotDir, { recursive: true });

  const screenshots: Step43ScreenshotEntry[] = [];
  const topbarSamples: Step43TopbarAuditSample[] = [];

  if (!mainWindow.isVisible()) {
    mainWindow.showInactive();
  }
  await settleFrames(mainWindow, 160);

  const captureNamedShot = async (
    id: string,
    width: number,
    height: number,
    theme: ThemeMode
  ): Promise<void> => {
    await settleFrames(mainWindow, 140);
    let image = await mainWindow.capturePage();
    if (image.isEmpty()) {
      image = await mainWindow.webContents.capturePage();
    }
    const pngBuffer = image.toPNG();
    const filename = `${String(screenshots.length + 1).padStart(2, '0')}-${id}.png`;
    const filePath = path.join(screenshotDir, filename);
    fs.writeFileSync(filePath, pngBuffer);
    if (pngBuffer.byteLength < 1024) {
      errors.push(`Screenshot '${filename}' unexpectedly small (${pngBuffer.byteLength} bytes)`);
    }
    screenshots.push({
      id,
      filename,
      filePath,
      width,
      height,
      theme,
      byteSize: pngBuffer.byteLength
    });
  };

  const setWindowViewportAndTheme = async (
    width: number,
    height: number,
    theme: ThemeMode
  ): Promise<void> => {
    mainWindow.setContentSize(width, height);
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const targetBtn = document.querySelector(${JSON.stringify(
          theme === 'light'
            ? '[data-testid="settings-theme-light"]'
            : '[data-testid="settings-theme-dark"]'
        )});
        if (targetBtn) {
          targetBtn.click();
        } else if ((document.documentElement.dataset.theme || 'dark') !== ${JSON.stringify(theme)}) {
          document.querySelector('[data-testid="theme-toggle-btn"]')?.click();
        }
        return document.documentElement.dataset.theme;
      })()`,
      true
    );
    await settleFrames(mainWindow, 120);
  };

  const sampleTopbarAndOverflow = async (
    viewportLabel: string,
    theme: ThemeMode,
    expectedMode: WorkspaceLayoutMode
  ): Promise<Step43TopbarAuditSample> => {
    const sample = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const tb = document.querySelector('[data-testid="workbench-topbar"]');
        const tbRect = tb ? tb.getBoundingClientRect() : { height: 0 };
        const leftEl = tb ? tb.querySelector('.topbar-left') : null;
        const centerEl = tb ? tb.querySelector('.topbar-center') : null;
        const rightEl = tb ? tb.querySelector('.topbar-right') : null;
        const lRect = leftEl ? leftEl.getBoundingClientRect() : { right: 0 };
        const cRect = centerEl ? centerEl.getBoundingClientRect() : { left: 0, right: 0 };
        const rRect = rightEl ? rightEl.getBoundingClientRect() : { left: 0 };
        const hud = document.querySelector('[data-testid="region-lock-hud"]');
        const hudText = hud ? (hud.textContent || '').trim() : '';
        const memEl = document.querySelector('[data-testid="status-total-memory"]');
        const memRect = memEl ? memEl.getBoundingClientRect() : { right: 0, width: 0 };
        const memText = memEl ? (memEl.textContent || '').trim() : '';
        const legacyBar = document.querySelector('[data-testid="workspace-mode-bar"]');
        return {
          topbarHeightPx: Math.round(tbRect.height),
          topbarScrollWidth: tb ? tb.scrollWidth : 0,
          topbarClientWidth: tb ? tb.clientWidth : 0,
          hasLegacySecondModeBar: Boolean(legacyBar),
          docScrollWidth: document.documentElement.scrollWidth,
          windowInnerWidth: window.innerWidth,
          noThreeZoneOverlap:
            Boolean(leftEl && centerEl && rightEl) &&
            lRect.right <= cRect.left + 1 &&
            cRect.right <= rRect.left + 1,
          topbarHasNoExitIpText:
            !/\\d+\\.\\d+\\.(xx|\\d+)\\.(xx|\\d+)/i.test(hudText),
          statusbarMemoryNotTruncated:
            Boolean(memEl) &&
            memEl.scrollWidth <= memEl.clientWidth + 1 &&
            memRect.right <= window.innerWidth + 1 &&
            memText.includes('内存') &&
            !memText.includes('/ 2.5 GB')
        };
      })()`,
      true
    )) as {
      topbarHeightPx: number;
      topbarScrollWidth: number;
      topbarClientWidth: number;
      hasLegacySecondModeBar: boolean;
      docScrollWidth: number;
      windowInnerWidth: number;
      noThreeZoneOverlap: boolean;
      topbarHasNoExitIpText: boolean;
      statusbarMemoryNotTruncated: boolean;
    };

    const noHorizontalOverflow =
      sample.topbarScrollWidth <= sample.topbarClientWidth + 1 &&
      sample.docScrollWidth <= sample.windowInnerWidth + 1;

    const record: Step43TopbarAuditSample = {
      viewport: viewportLabel,
      theme,
      layoutMode: expectedMode,
      ...sample,
      noHorizontalOverflow
    };
    topbarSamples.push(record);

    if (sample.topbarHeightPx <= 0 || sample.topbarHeightPx > 56) {
      errors.push(
        `Topbar height out of single-line bounds (expected <= 56px): got ${sample.topbarHeightPx}px at ${viewportLabel}/${theme}/${expectedMode}`
      );
    }
    if (sample.hasLegacySecondModeBar) {
      errors.push('Legacy second toolbar [data-testid="workspace-mode-bar"] still exists in DOM');
    }
    if (!noHorizontalOverflow) {
      errors.push(
        `Horizontal overflow detected at ${viewportLabel}/${theme}/${expectedMode}: topbar(${sample.topbarScrollWidth}/${sample.topbarClientWidth}), doc(${sample.docScrollWidth}/${sample.windowInnerWidth})`
      );
    }
    if (!sample.noThreeZoneOverlap) {
      errors.push(`Topbar left/center/right overlap detected at ${viewportLabel}/${theme}/${expectedMode}`);
    }
    if (!sample.topbarHasNoExitIpText) {
      errors.push(`Topbar shield still contains duplicate IP text at ${viewportLabel}/${theme}/${expectedMode}`);
    }
    if (!sample.statusbarMemoryNotTruncated) {
      errors.push(`Bottom statusbar right memory truncated at ${viewportLabel}/${theme}/${expectedMode}`);
    }
    return record;
  };

  // ===========================================================================
  // 1. CSS Hygiene & Min-Window Size Audit
  // ===========================================================================
  const [minWidth, minHeight] = mainWindow.getMinimumSize();
  const minWindowSizeVerified = minWidth === 1080 && minHeight === 680;
  if (!minWindowSizeVerified) {
    errors.push(`Expected BrowserWindow minimum size 1080x680, got ${minWidth}x${minHeight}`);
  }

  const rendererAssetsDir = path.join(repoRoot, 'desktop', 'dist', 'renderer', 'assets');
  const srcStylesPath = path.join(repoRoot, 'desktop', 'src', 'renderer', 'styles.css');
  const cssFilesScanned: string[] = [];
  let transitionAllCount = 0;
  let hasPrefersReducedMotion = false;

  if (fs.existsSync(srcStylesPath)) {
    cssFilesScanned.push(srcStylesPath);
    const rawSrcCss = fs.readFileSync(srcStylesPath, 'utf8');
    const matches = rawSrcCss.match(/transition\s*:\s*all\b/gi);
    transitionAllCount += matches ? matches.length : 0;
    if (/prefers-reduced-motion\s*:\s*reduce/i.test(rawSrcCss)) {
      hasPrefersReducedMotion = true;
    }
  }
  if (fs.existsSync(rendererAssetsDir)) {
    for (const f of fs.readdirSync(rendererAssetsDir)) {
      if (f.endsWith('.css')) {
        const full = path.join(rendererAssetsDir, f);
        cssFilesScanned.push(full);
        const rawBuilt = fs.readFileSync(full, 'utf8');
        if (/prefers-reduced-motion\s*:\s*reduce/i.test(rawBuilt)) {
          hasPrefersReducedMotion = true;
        }
      }
    }
  }

  if (transitionAllCount !== 0) {
    errors.push(`Expected 0 occurrences of 'transition: all' in styles.css, found ${transitionAllCount}`);
  }
  if (!hasPrefersReducedMotion) {
    errors.push('Missing @media (prefers-reduced-motion: reduce) rule in CSS');
  }

  // Create a temporary `Test` project directory to verify zero `T...` truncation in File Tree & Monaco
  const tempWsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-step43-ws-'));
  const testProjectDir = path.join(tempWsRoot, 'Test');
  fs.mkdirSync(path.join(testProjectDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(testProjectDir, 'src', 'index.ts'),
    [
      '// Gulugulu Cage v1.0 — Isolated Region-Locked AI Workbench',
      'export interface RegionShieldTelemetry {',
      '  readonly cageId: string;',
      '  readonly countryCode: "IN" | "US" | "JP" | "SG";',
      '  readonly timezone: string;',
      '  readonly zeroHostLeakVerified: true;',
      '}',
      '',
      'export function verifyRegionLock(t: RegionShieldTelemetry): string {',
      '  return `${t.cageId} locked to ${t.countryCode} (${t.timezone})`;',
      '}',
      ''
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(testProjectDir, 'README.md'),
    '# Test Project\n\nMounted via VirtioFS into `/workspace/Test`.\n',
    'utf8'
  );

  let mismatchCageId = '';
  let realProtoTestCageId = '';

  try {
    const activeCageId = manager.getActiveCageId();
    const cageOrder = manager.getCageOrder();
    const secondCageId = cageOrder.find((id) => id !== activeCageId) ?? activeCageId;

    // Mount `Test` folder to active cage
    await manager.addCageWorkspaceMount(activeCageId, {
      name: 'Test',
      hostPath: testProjectDir,
      readOnly: false
    });
    manager.emitSnapshotNow();
    await settleFrames(mainWindow, 140);

    // =========================================================================
    // 2. `web` Fullscreen Mode Audit & Screenshots (1440x900, 1280x800, 1080x680)
    // =========================================================================
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="layout-mode-web"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 120);

    // Verify `web` mode settings popover hides both split and pure-code layout preference sections
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 80);
    const webSettingsLayoutDom = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const pop = document.querySelector('[data-testid="workbench-settings-popover"]');
        const children = pop ? Array.from(pop.children) : [];
        let hasAdjacentDividers = false;
        for (let i = 1; i < children.length; i++) {
          if (
            children[i - 1].classList.contains('popover-divider') &&
            children[i].classList.contains('popover-divider')
          ) {
            hasAdjacentDividers = true;
          }
        }
        return {
          hasSplitSection: Boolean(pop?.querySelector('[data-testid="settings-split-layout-section"]')),
          hasCodeSection: Boolean(pop?.querySelector('[data-testid="settings-code-layout-section"]')),
          hasAdjacentDividers
        };
      })()`,
      true
    )) as {
      hasSplitSection: boolean;
      hasCodeSection: boolean;
      hasAdjacentDividers: boolean;
    };
    const webModeHidesLayoutPrefs =
      !webSettingsLayoutDom.hasSplitSection &&
      !webSettingsLayoutDom.hasCodeSection &&
      !webSettingsLayoutDom.hasAdjacentDividers;
    if (!webModeHidesLayoutPrefs) {
      errors.push(
        `Web mode settings layout visibility check failed: ${JSON.stringify(webSettingsLayoutDom)}`
      );
    }
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-popover-backdrop"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 90);

    for (const [w, h] of [
      [1440, 900],
      [1280, 800]
    ] as const) {
      for (const theme of ['dark', 'light'] as const) {
        await setWindowViewportAndTheme(w, h, theme);
        await sampleTopbarAndOverflow(`${w}x${h}`, theme, 'web');
        await captureNamedShot(`web-${w}x${h}-${theme}`, w, h, theme);
      }
    }

    // =========================================================================
    // 3. `split` Mode + File Tree `Test` + Narrow 1080x680 + Footer Baseline + Full-Width Statusbar
    // =========================================================================
    await setWindowViewportAndTheme(1440, 900, 'dark');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="layout-mode-split"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 160);

    await waitForDom<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="filetree-mount-name-Test"]'))`,
      Boolean
    );
    await waitForDom<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="filetree-node"][data-mount-name="Test"][data-rel-path="src"]'))`,
      Boolean
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-mount-name="Test"][data-rel-path="src"]')?.click(); true;`,
      true
    );
    await waitForDom<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="filetree-node"][data-mount-name="Test"][data-rel-path="src/index.ts"]'))`,
      Boolean
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-mount-name="Test"][data-rel-path="src/index.ts"]')?.click(); true;`,
      true
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="new-bash-tab-btn"]')?.click(); true;`,
      true
    );
    await waitForDom<number>(
      mainWindow,
      `document.querySelectorAll('[data-testid="monaco-canvas-host"] .monaco-editor .view-lines .view-line').length`,
      (n) => n >= 5,
      15000
    );
    await sleep(300);

    // Verify duplicate collapse/expand buttons are removed while filetree click auto-expands hidden editor!
    const duplicateButtonsDom = (await mainWindow.webContents.executeJavaScript(
      `(() => ({
        hasEditorCollapseBtn: Boolean(document.querySelector('[data-testid="collapse-editor-btn"]')),
        hasTerminalExpandEditorBtn: Boolean(document.querySelector('[data-testid="terminal-expand-editor-btn"]')),
        hasFileTreeCollapseBtn: Boolean(document.querySelector('[data-testid="collapse-filetree-btn"]')),
        hasTopbarFileTreeBtn: Boolean(document.querySelector('[data-testid="toggle-filetree-btn"]')),
        hasTopbarEditorBtn: Boolean(document.querySelector('[data-testid="toggle-editor-btn"]'))
      }))()`,
      true
    )) as {
      hasEditorCollapseBtn: boolean;
      hasTerminalExpandEditorBtn: boolean;
      hasFileTreeCollapseBtn: boolean;
      hasTopbarFileTreeBtn: boolean;
      hasTopbarEditorBtn: boolean;
    };

    // Hide editor via topbar toggle, click file in tree -> verify editor auto-expands!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-editor-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 80);
    const hiddenAfterToggle = !manager.getLayoutState().editorVisible;
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-mount-name="Test"][data-rel-path="README.md"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 120);
    const autoExpandedOnFileClick = manager.getLayoutState().editorVisible;
    // Switch back to src/index.ts for crisp code screenshot
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-mount-name="Test"][data-rel-path="src/index.ts"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 100);

    const duplicateCollapseExpandButtonsRemoved =
      !duplicateButtonsDom.hasEditorCollapseBtn &&
      !duplicateButtonsDom.hasTerminalExpandEditorBtn &&
      !duplicateButtonsDom.hasFileTreeCollapseBtn &&
      duplicateButtonsDom.hasTopbarFileTreeBtn &&
      duplicateButtonsDom.hasTopbarEditorBtn &&
      hiddenAfterToggle &&
      autoExpandedOnFileClick;

    if (!duplicateCollapseExpandButtonsRemoved) {
      errors.push(
        `Duplicate collapse/expand buttons audit failed: ${JSON.stringify({
          ...duplicateButtonsDom,
          hiddenAfterToggle,
          autoExpandedOnFileClick
        })}`
      );
    }

    // Verify Footer Buttons Equal-Height & Baseline Alignment + Full-Width Statusbar + Non-Clickable Engine Display
    const footerAndStatusDom = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const newCageBtn = document.querySelector('[data-testid="new-cage-btn"]');
        const mountBtn = document.querySelector('[data-testid="filetree-add-mount-btn"]');
        const extraMountGear = document.querySelector('[data-testid="filetree-manage-mounts-btn"]');
        const legacySidebarEngineCard = document.querySelector('[data-testid="engine-status-card"]');
        const statusbar = document.querySelector('[data-testid="workbench-statusbar"]');
        const engineSpan = document.querySelector('[data-testid="status-engine-readonly"]');
        const ncRect = newCageBtn ? newCageBtn.getBoundingClientRect() : { top: 0, height: 0, bottom: 0 };
        const mtRect = mountBtn ? mountBtn.getBoundingClientRect() : { top: 99, height: 99, bottom: 99 };
        const sbRect = statusbar ? statusbar.getBoundingClientRect() : { left: 99, width: 0 };
        const engStyle = engineSpan ? window.getComputedStyle(engineSpan) : null;
        return {
          heightDeltaPx: Number(Math.abs(ncRect.height - mtRect.height).toFixed(2)),
          topDeltaPx: Number(Math.abs(ncRect.top - mtRect.top).toFixed(2)),
          bottomDeltaPx: Number(Math.abs(ncRect.bottom - mtRect.bottom).toFixed(2)),
          hasExtraMountGear: Boolean(extraMountGear),
          hasLegacySidebarEngineCard: Boolean(legacySidebarEngineCard),
          statusbarLeftPx: Math.round(sbRect.left),
          statusbarWidthPx: Math.round(sbRect.width),
          windowInnerWidth: window.innerWidth,
          engineTagName: engineSpan ? engineSpan.tagName : '',
          enginePointerEvents: engStyle ? engStyle.pointerEvents : ''
        };
      })()`,
      true
    )) as {
      heightDeltaPx: number;
      topDeltaPx: number;
      bottomDeltaPx: number;
      hasExtraMountGear: boolean;
      hasLegacySidebarEngineCard: boolean;
      statusbarLeftPx: number;
      statusbarWidthPx: number;
      windowInnerWidth: number;
      engineTagName: string;
      enginePointerEvents: string;
    };

    const footerButtonsBaselineAlignedVerified =
      footerAndStatusDom.heightDeltaPx <= 1 &&
      footerAndStatusDom.topDeltaPx <= 1 &&
      footerAndStatusDom.bottomDeltaPx <= 1 &&
      !footerAndStatusDom.hasExtraMountGear &&
      !footerAndStatusDom.hasLegacySidebarEngineCard;

    const fullWidthStatusbarAndReadonlyEngineVerified =
      footerAndStatusDom.statusbarLeftPx === 0 &&
      Math.abs(footerAndStatusDom.statusbarWidthPx - footerAndStatusDom.windowInnerWidth) <= 1 &&
      footerAndStatusDom.engineTagName === 'SPAN' &&
      footerAndStatusDom.enginePointerEvents === 'none';

    if (!footerButtonsBaselineAlignedVerified) {
      errors.push(`Footer buttons alignment audit failed: ${JSON.stringify(footerAndStatusDom)}`);
    }
    if (!fullWidthStatusbarAndReadonlyEngineVerified) {
      errors.push(`Full-width statusbar / readonly engine audit failed: ${JSON.stringify(footerAndStatusDom)}`);
    }

    // Verify Cage Card 0px Hover/Focus-Within Shift & Strictly 2 Quick Action Buttons
    const cageCardHoverAudit = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const card = document.querySelector('[data-testid="cage-switch-${activeCageId}"]');
        if (!card) return { found: false, widthDelta: 99, heightDelta: 99, btnCount: 0, hasTerminalBtn: true, hasPreflightBtn: true };
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
        const restRect = card.getBoundingClientRect();
        const editBtn = card.querySelector('[data-testid="cage-edit-${activeCageId}"]');
        if (editBtn && typeof editBtn.focus === 'function') {
          editBtn.focus();
        }
        const activeRect = card.getBoundingClientRect();
        const btns = card.querySelectorAll('.cage-card-quick-actions button');
        const hasTerminalBtn = Boolean(card.querySelector('[data-testid^="cage-terminal-"]'));
        const hasPreflightBtn = Boolean(card.querySelector('[data-testid^="cage-preflight-"]'));
        if (editBtn && typeof editBtn.blur === 'function') {
          editBtn.blur();
        }
        return {
          found: true,
          widthDelta: Number(Math.abs(activeRect.width - restRect.width).toFixed(3)),
          heightDelta: Number(Math.abs(activeRect.height - restRect.height).toFixed(3)),
          btnCount: btns.length,
          hasTerminalBtn,
          hasPreflightBtn
        };
      })()`,
      true
    )) as {
      found: boolean;
      widthDelta: number;
      heightDelta: number;
      btnCount: number;
      hasTerminalBtn: boolean;
      hasPreflightBtn: boolean;
    };

    const cageCardZeroHoverShiftVerified =
      cageCardHoverAudit.found &&
      cageCardHoverAudit.widthDelta === 0 &&
      cageCardHoverAudit.heightDelta === 0 &&
      cageCardHoverAudit.btnCount === 2 &&
      !cageCardHoverAudit.hasTerminalBtn &&
      !cageCardHoverAudit.hasPreflightBtn;

    if (!cageCardZeroHoverShiftVerified) {
      errors.push(`Cage card hover shift / 2-button audit failed: ${JSON.stringify(cageCardHoverAudit)}`);
    }

    const inspectFileTreeTestName = async (
      targetWidth: number
    ): Promise<Step43FileTreeTruncationAudit> => {
      manager.updateLayoutState(
        { fileTreeWidth: targetWidth, fileTreeVisible: true },
        { notifyRendererMode: true }
      );
      await settleFrames(mainWindow, 120);
      return mainWindow.webContents.executeJavaScript(
        `(() => {
          const pane = document.querySelector('[data-testid="filetree-slot-pane"]');
          const nameEl = document.querySelector('[data-testid="filetree-mount-name-Test"]');
          const headerEl = document.querySelector('[data-testid="filetree-mount-header-Test"]');
          const actionsEl = headerEl ? headerEl.querySelector('.filetree-root-actions') : null;
          const rwTag = headerEl ? headerEl.querySelector('.filetree-rw-tag') : null;
          const cw = nameEl ? nameEl.clientWidth : 0;
          const sw = nameEl ? nameEl.scrollWidth : 0;
          return {
            treeWidthPx: pane ? Math.round(pane.getBoundingClientRect().width) : 0,
            renderedText: nameEl ? (nameEl.textContent || '').trim() : '',
            clientWidth: cw,
            scrollWidth: sw,
            isTruncated: !nameEl || cw < 60 || sw > cw + 1,
            hasGreenRwBadge: Boolean(rwTag),
            rootActionsRestOpacity: actionsEl ? window.getComputedStyle(actionsEl).opacity : 'missing'
          };
        })()`,
        true
      );
    };

    const atMin180Px = await inspectFileTreeTestName(180);
    const atDefault200Px = await inspectFileTreeTestName(208);

    if (atDefault200Px.renderedText !== 'Test' || atDefault200Px.isTruncated) {
      errors.push(`File tree 'Test' name truncated at ~200px: ${JSON.stringify(atDefault200Px)}`);
    }
    if (atMin180Px.renderedText !== 'Test' || atMin180Px.isTruncated) {
      errors.push(`File tree 'Test' name truncated at 180px minimum width: ${JSON.stringify(atMin180Px)}`);
    }
    if (atDefault200Px.hasGreenRwBadge || atDefault200Px.rootActionsRestOpacity !== '0') {
      errors.push(
        `File tree root header clutter check failed: hasGreenRwBadge=${atDefault200Px.hasGreenRwBadge}, restOpacity=${atDefault200Px.rootActionsRestOpacity}`
      );
    }

    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1080, 680]
    ] as const) {
      for (const theme of ['dark', 'light'] as const) {
        await setWindowViewportAndTheme(w, h, theme);
        await sampleTopbarAndOverflow(`${w}x${h}`, theme, 'split');
        const mounted = manager.getMountedView();
        const nativeBounds = mounted ? mounted.getBounds() : null;
        const domVp = (await mainWindow.webContents.executeJavaScript(
          `(() => {
            const vp = document.querySelector('[data-testid="browser-viewport"]');
            const r = vp ? vp.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
            return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
          })()`,
          true
        )) as { x: number; y: number; width: number; height: number };

        if (
          !nativeBounds ||
          Math.abs(nativeBounds.x - domVp.x) > 2 ||
          Math.abs(nativeBounds.y - domVp.y) > 2 ||
          Math.abs(nativeBounds.width - domVp.width) > 2 ||
          Math.abs(nativeBounds.height - domVp.height) > 2
        ) {
          errors.push(
            `Split mode WebContentsView misaligned at ${w}x${h}/${theme}: dom=${JSON.stringify(
              domVp
            )}, native=${JSON.stringify(nativeBounds)}`
          );
        }

        await captureNamedShot(`split-${w}x${h}-${theme}`, w, h, theme);
      }
    }

    // =========================================================================
    // 3B. Custom Split Swap (`splitBrowserPosition='left'` & `codeStackOrder='terminal-top'`)
    //     + Non-Reversed Splitter Drag + Disk Persistence + Captures
    // =========================================================================
    await setWindowViewportAndTheme(1440, 900, 'dark');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-browser-pos-left"]')?.click();
       document.querySelector('[data-testid="settings-code-order-terminal-top"]')?.click();
       true;`,
      true
    );
    await settleFrames(mainWindow, 140);

    const swappedGeomBeforeDrag = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const bc = document.querySelector('[data-testid="browser-column"]')?.getBoundingClientRect();
        const cs = document.querySelector('[data-testid="code-workspace-shell"]')?.getBoundingClientRect();
        const tm = document.querySelector('[data-testid="terminal-split-pane"]')?.getBoundingClientRect();
        const ed = document.querySelector('[data-testid="editor-slot-pane"]')?.getBoundingClientRect();
        const vp = document.querySelector('[data-testid="browser-viewport"]')?.getBoundingClientRect();
        return {
          browserRight: bc ? Math.round(bc.right) : 9999,
          browserWidth: bc ? Math.round(bc.width) : 0,
          codeLeft: cs ? Math.round(cs.left) : 0,
          termBottom: tm ? Math.round(tm.bottom) : 9999,
          termHeight: tm ? Math.round(tm.height) : 0,
          editorTop: ed ? Math.round(ed.top) : 0,
          vp: vp ? { x: Math.round(vp.left), y: Math.round(vp.top), width: Math.round(vp.width), height: Math.round(vp.height) } : { x: 0, y: 0, width: 0, height: 0 }
        };
      })()`,
      true
    )) as {
      browserRight: number;
      browserWidth: number;
      codeLeft: number;
      termBottom: number;
      termHeight: number;
      editorTop: number;
      vp: { x: number; y: number; width: number; height: number };
    };

    const leftMountedView = manager.getMountedView();
    const leftNativeBounds = leftMountedView
      ? leftMountedView.getBounds()
      : { x: 999, y: 999, width: 0, height: 0 };
    const browserLeftWebViewDeltaPx = Math.max(
      Math.abs(leftNativeBounds.x - swappedGeomBeforeDrag.vp.x),
      Math.abs(leftNativeBounds.y - swappedGeomBeforeDrag.vp.y),
      Math.abs(leftNativeBounds.width - swappedGeomBeforeDrag.vp.width),
      Math.abs(leftNativeBounds.height - swappedGeomBeforeDrag.vp.height)
    );

    await captureNamedShot('split-browser-left-term-top-1440x900-dark', 1440, 900, 'dark');
    await setWindowViewportAndTheme(1280, 800, 'light');
    await captureNamedShot('split-browser-left-term-top-1280x800-light', 1280, 800, 'light');
    await setWindowViewportAndTheme(1440, 900, 'dark');

    // Drag horizontal splitter +90px RIGHT while browser is on the LEFT -> browserWidth MUST increase!
    const widthBeforeLeftDrag = (await mainWindow.webContents.executeJavaScript(
      `Math.round(document.querySelector('[data-testid="browser-column"]')?.getBoundingClientRect().width || 0)`,
      true
    )) as number;
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const resizer = document.querySelector('[data-testid="terminal-split-resizer"]');
        if (!resizer) return false;
        const r = resizer.getBoundingClientRect();
        const sx = Math.round(r.left + 2);
        resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: sx, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx + 90, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx + 90, pointerId: 1 }));
        return true;
      })()`,
      true
    );
    await settleFrames(mainWindow, 110);
    const widthAfterLeftDrag = (await mainWindow.webContents.executeJavaScript(
      `Math.round(document.querySelector('[data-testid="browser-column"]')?.getBoundingClientRect().width || 0)`,
      true
    )) as number;
    const browserLeftDragIncreasedBrowserWidth = widthAfterLeftDrag >= widthBeforeLeftDrag + 50;

    // Drag vertical splitter +70px DOWN while terminal is on TOP -> terminalHeight MUST increase!
    const termHeightBeforeDrag = (await mainWindow.webContents.executeJavaScript(
      `Math.round(document.querySelector('[data-testid="terminal-split-pane"]')?.getBoundingClientRect().height || 0)`,
      true
    )) as number;
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const resizer = document.querySelector('[data-testid="editor-split-resizer"]');
        if (!resizer) return false;
        const r = resizer.getBoundingClientRect();
        const sy = Math.round(r.top + 2);
        resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientY: sy, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientY: sy + 70, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientY: sy + 70, pointerId: 1 }));
        return true;
      })()`,
      true
    );
    await settleFrames(mainWindow, 110);
    const termHeightAfterDrag = (await mainWindow.webContents.executeJavaScript(
      `Math.round(document.querySelector('[data-testid="terminal-split-pane"]')?.getBoundingClientRect().height || 0)`,
      true
    )) as number;
    const terminalTopDragIncreasedTerminalHeight = termHeightAfterDrag >= termHeightBeforeDrag + 40;

    // Verify persisted `workbench-layout.json` on disk
    const layoutDiskPath = path.join(app.getPath('userData'), 'workbench-layout.json');
    let customSplitPersistedToDisk = false;
    if (fs.existsSync(layoutDiskPath)) {
      const savedLayout = JSON.parse(fs.readFileSync(layoutDiskPath, 'utf8')) as {
        splitBrowserPosition?: string;
        codeStackOrder?: string;
      };
      customSplitPersistedToDisk =
        savedLayout.splitBrowserPosition === 'left' &&
        savedLayout.codeStackOrder === 'terminal-top';
    }

    const customSplitSwapVerified =
      swappedGeomBeforeDrag.browserRight <= swappedGeomBeforeDrag.codeLeft &&
      swappedGeomBeforeDrag.termBottom <= swappedGeomBeforeDrag.editorTop &&
      browserLeftWebViewDeltaPx <= 2 &&
      browserLeftDragIncreasedBrowserWidth &&
      terminalTopDragIncreasedTerminalHeight &&
      customSplitPersistedToDisk;

    if (!customSplitSwapVerified) {
      errors.push(
        `Custom split swap audit failed: geom=${JSON.stringify(
          swappedGeomBeforeDrag
        )}, delta=${browserLeftWebViewDeltaPx}px, leftDrag=${widthBeforeLeftDrag}->${widthAfterLeftDrag}, termDrag=${termHeightBeforeDrag}->${termHeightAfterDrag}, diskPersisted=${customSplitPersistedToDisk}`
      );
    }

    // Restore default right / editor-top split layout
    manager.updateLayoutState(
      {
        browserSplitRatio: 0.42,
        editorSplitRatio: 0.34,
        splitBrowserPosition: 'right',
        codeStackOrder: 'editor-top'
      },
      { notifyRendererMode: true }
    );
    await settleFrames(mainWindow, 120);

    // =========================================================================
    // 4. Popover Zero-Occlusion + Purified Global Settings + 3-State Theme + Bookmarks CRUD & New Tab URL Split
    // =========================================================================
    await setWindowViewportAndTheme(1440, 900, 'dark');

    // Verify 3 default bookmarks (`Gemini`, `查账号归属地`, `IP 纯净度检测`, zero `AI Studio`)
    const initialBookmarkUrls = (await mainWindow.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('[data-testid="preset-bookmarks-bar"] button[data-bookmark-url]')).map((el) => el.getAttribute('data-bookmark-url') || '')`,
      true
    )) as string[];
    const defaultThreeBookmarksVerified =
      PRESET_BOOKMARKS.length === 3 &&
      initialBookmarkUrls.length === 3 &&
      initialBookmarkUrls[0] === 'https://gemini.google.com/app' &&
      initialBookmarkUrls[1] === 'https://policies.google.com/terms' &&
      initialBookmarkUrls[2] === 'https://ip.net.coffee/claude/' &&
      !initialBookmarkUrls.some((u) => u.includes('aistudio'));
    if (!defaultThreeBookmarksVerified) {
      errors.push(`Default 3 bookmarks check failed: got ${JSON.stringify(initialBookmarkUrls)}`);
    }

    // Verify Initial Tab (`gemini.google.com/app`) vs `+` New Tab (`https://www.google.com/`) URL Split
    const createdRealProto = await manager.createCageProfile({
      name: '真实代理分流验证笼',
      countryCode: 'US',
      proxy: {
        protocol: 'socks5',
        host: '127.0.0.1',
        port: 1080
      }
    });
    realProtoTestCageId = createdRealProto.id;
    const realFirstHomeUrl = manager.getDefaultHomeUrl(realProtoTestCageId);
    const realPlusNewTabUrl = manager.getNewTabDefaultUrl(realProtoTestCageId);
    const mockPlusNewTabUrl = manager.getNewTabDefaultUrl(activeCageId);
    await manager.deleteCageProfile(realProtoTestCageId);
    realProtoTestCageId = '';

    const newTabUrlSplitVerified =
      realFirstHomeUrl === DEFAULT_NURTURE_START_URL &&
      realPlusNewTabUrl === DEFAULT_REAL_NEW_TAB_URL &&
      mockPlusNewTabUrl.includes('whoami.cage.test');
    if (!newTabUrlSplitVerified) {
      errors.push(
        `Initial vs New Tab URL split failed: realFirst=${realFirstHomeUrl}, realNewTab=${realPlusNewTabUrl}, mockNewTab=${mockPlusNewTabUrl}`
      );
    }

    // Open 6D Shield Posture Popover in `split` mode -> WebContentsView MUST yield!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="region-lock-hud"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 100);
    const shieldPopoverUnmountedWebView =
      manager.getMountedView() === null && mainWindow.contentView.children.length === 0;
    await captureNamedShot('popover-shield-1440x900-dark', 1440, 900, 'dark');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="shield-popover-backdrop"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 100);
    const shieldPopoverRestoredWebView =
      manager.getMountedView() !== null && mainWindow.contentView.children.length === 1;

    // Open Purified Global Settings Popover in `split` mode -> WebContentsView MUST yield!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 100);
    const settingsPopoverUnmountedWebView =
      manager.getMountedView() === null && mainWindow.contentView.children.length === 0;

    // Verify Purified Global Settings Boundary (zero single-cage / terminal buttons inside settings popover)
    const settingsPurityDom = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const pop = document.querySelector('[data-testid="workbench-settings-popover"]');
        return {
          hasTerminalBtnInsideSettings: Boolean(pop?.querySelector('[data-testid="toggle-terminal-btn"]')),
          hasEditCageBtnInsideSettings: Boolean(pop?.querySelector('[data-testid="edit-active-cage-btn"]')),
          hasSystemThemeBtn: Boolean(pop?.querySelector('[data-testid="settings-theme-system"]')),
          hasSplitLayoutSection: Boolean(pop?.querySelector('[data-testid="settings-split-layout-section"]')),
          hasCodeLayoutSection: Boolean(pop?.querySelector('[data-testid="settings-code-layout-section"]')),
          hasBookmarksSection: Boolean(pop?.querySelector('[data-testid="settings-bookmarks-section"]')),
          hasEngineSection: Boolean(pop?.querySelector('[data-testid="settings-engine-section"]'))
        };
      })()`,
      true
    )) as {
      hasTerminalBtnInsideSettings: boolean;
      hasEditCageBtnInsideSettings: boolean;
      hasSystemThemeBtn: boolean;
      hasSplitLayoutSection: boolean;
      hasCodeLayoutSection: boolean;
      hasBookmarksSection: boolean;
      hasEngineSection: boolean;
    };

    const splitModeShowsSplitLayoutPrefsOnly =
      settingsPurityDom.hasSplitLayoutSection && !settingsPurityDom.hasCodeLayoutSection;
    if (!splitModeShowsSplitLayoutPrefsOnly) {
      errors.push(
        `Split mode settings layout visibility check failed: ${JSON.stringify(settingsPurityDom)}`
      );
    }

    const globalSettingsPurifiedVerified =
      !settingsPurityDom.hasTerminalBtnInsideSettings &&
      !settingsPurityDom.hasEditCageBtnInsideSettings &&
      settingsPurityDom.hasSystemThemeBtn &&
      splitModeShowsSplitLayoutPrefsOnly &&
      settingsPurityDom.hasBookmarksSection &&
      settingsPurityDom.hasEngineSection;
    if (!globalSettingsPurifiedVerified) {
      errors.push(`Global settings purity check failed: ${JSON.stringify(settingsPurityDom)}`);
    }

    // Toggle suspendWebInCodeMode OFF and back ON
    const suspendBefore = manager.getLayoutState().suspendWebInCodeMode;
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-suspend-web-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 70);
    const suspendMid = manager.getLayoutState().suspendWebInCodeMode;
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="toggle-suspend-web-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 70);
    const suspendAfter = manager.getLayoutState().suspendWebInCodeMode;
    const settingsPopoverToggledSuspendWeb =
      suspendMid === !suspendBefore && suspendAfter === suspendBefore;

    // Verify 3-State Theme (`system` | `light` | `dark`) + storage persistence
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-theme-light"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 70);
    const themeSnapLight = (await mainWindow.webContents.executeJavaScript(
      `({ resolved: document.documentElement.dataset.theme, pref: document.documentElement.dataset.themePreference, saved: localStorage.getItem('gulugulu.theme') })`,
      true
    )) as { resolved: string; pref: string; saved: string };

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-theme-system"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 90);
    const themeSnapSystem = (await mainWindow.webContents.executeJavaScript(
      `({ resolved: document.documentElement.dataset.theme, pref: document.documentElement.dataset.themePreference, saved: localStorage.getItem('gulugulu.theme') })`,
      true
    )) as { resolved: string; pref: string; saved: string };
    const nativeSourceWasSystem = nativeTheme.themeSource === 'system';

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-theme-dark"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 70);
    const themeSnapDark = (await mainWindow.webContents.executeJavaScript(
      `({ resolved: document.documentElement.dataset.theme, pref: document.documentElement.dataset.themePreference, saved: localStorage.getItem('gulugulu.theme') })`,
      true
    )) as { resolved: string; pref: string; saved: string };

    const settingsPopoverToggledTheme =
      themeSnapLight.resolved === 'light' && themeSnapDark.resolved === 'dark';
    const threeStateThemeVerified =
      settingsPopoverToggledTheme &&
      themeSnapLight.pref === 'light' &&
      themeSnapLight.saved === 'light' &&
      themeSnapSystem.pref === 'system' &&
      themeSnapSystem.saved === 'system' &&
      nativeSourceWasSystem &&
      (themeSnapSystem.resolved === 'dark' || themeSnapSystem.resolved === 'light') &&
      themeSnapDark.pref === 'dark' &&
      themeSnapDark.saved === 'dark';
    if (!threeStateThemeVerified) {
      errors.push(
        `3-state theme check failed: light=${JSON.stringify(themeSnapLight)}, system=${JSON.stringify(
          themeSnapSystem
        )} (nativeSystem=${nativeSourceWasSystem}), dark=${JSON.stringify(themeSnapDark)}`
      );
    }

    // Verify Custom Bookmarks Add -> Edit -> Delete -> Reset & Disk Persistence
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="bookmarks-add-open-btn"]')?.click();
        return true;
      })()`,
      true
    );
    await settleFrames(mainWindow, 60);
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const setInput = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) return;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          setter?.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setInput('[data-testid="bookmark-add-label-input"]', 'Google Cloud');
        setInput('[data-testid="bookmark-add-url-input"]', 'https://console.cloud.google.com');
        document.querySelector('[data-testid="bookmark-add-save-btn"]')?.click();
        return true;
      })()`,
      true
    );
    await settleFrames(mainWindow, 100);

    const bookmarksAfterAdd = manager.getBookmarks();
    const addedCustom = bookmarksAfterAdd.find((b) => b.url === 'https://console.cloud.google.com');
    const bookmarksDiskPath = path.join(app.getPath('userData'), 'bookmarks.json');
    const persistedAddOnDisk =
      fs.existsSync(bookmarksDiskPath) &&
      fs.readFileSync(bookmarksDiskPath, 'utf8').includes('console.cloud.google.com');

    // Edit the custom bookmark via UI
    if (addedCustom) {
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="settings-bookmark-edit-${addedCustom.id}"]')?.click(); true;`,
        true
      );
      await settleFrames(mainWindow, 60);
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const setInput = (sel, val) => {
            const el = document.querySelector(sel);
            if (!el) return;
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
            setter?.call(el, val);
            el.dispatchEvent(new Event('input', { bubbles: true }));
          };
          setInput('[data-testid="bookmark-edit-label-input"]', 'GCP Console');
          setInput('[data-testid="bookmark-edit-url-input"]', 'https://console.cloud.google.com/welcome');
          document.querySelector('[data-testid="bookmark-edit-save-btn"]')?.click();
          return true;
        })()`,
        true
      );
      await settleFrames(mainWindow, 90);
    }

    const domUrlsAfterEdit = (await mainWindow.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('[data-testid="preset-bookmarks-bar"] button[data-bookmark-url]')).map((el) => el.getAttribute('data-bookmark-url') || '')`,
      true
    )) as string[];
    const editedPresentInDom =
      domUrlsAfterEdit.length === 4 &&
      domUrlsAfterEdit.includes('https://console.cloud.google.com/welcome');

    // Delete the custom bookmark, then Reset defaults
    if (addedCustom) {
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="settings-bookmark-delete-${addedCustom.id}"]')?.click(); true;`,
        true
      );
      await settleFrames(mainWindow, 80);
    }
    const countAfterDelete = manager.getBookmarks().length;

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="bookmarks-reset-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 80);
    const resetBookmarksMatch =
      manager.getBookmarks().length === 3 &&
      manager.getBookmarks()[2]?.url === 'https://ip.net.coffee/claude/';

    const customBookmarksCrudAndPersistVerified =
      Boolean(addedCustom) &&
      persistedAddOnDisk &&
      editedPresentInDom &&
      countAfterDelete === 3 &&
      resetBookmarksMatch;
    if (!customBookmarksCrudAndPersistVerified) {
      errors.push(
        `Custom bookmarks CRUD / persistence check failed: added=${Boolean(
          addedCustom
        )}, disk=${persistedAddOnDisk}, editedDom=${editedPresentInDom}, afterDel=${countAfterDelete}, reset=${resetBookmarksMatch}`
      );
    }

    // Close Settings Popover in `split` mode -> WebContentsView restores!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-popover-backdrop"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 100);
    const settingsPopoverRestoredWebView =
      manager.getMountedView() !== null && mainWindow.contentView.children.length === 1;

    if (
      !shieldPopoverUnmountedWebView ||
      !shieldPopoverRestoredWebView ||
      !settingsPopoverUnmountedWebView ||
      !settingsPopoverToggledSuspendWeb ||
      !settingsPopoverToggledTheme ||
      !settingsPopoverRestoredWebView
    ) {
      errors.push(
        `Popover zero-occlusion or controls audit failed: shieldUnmount=${shieldPopoverUnmountedWebView}, shieldRestore=${shieldPopoverRestoredWebView}, settingsUnmount=${settingsPopoverUnmountedWebView}, suspendToggle=${settingsPopoverToggledSuspendWeb}, themeToggle=${settingsPopoverToggledTheme}, settingsRestore=${settingsPopoverRestoredWebView}`
      );
    }

    // Switch to `code` mode + open Purified Global Settings Popover and capture at 1440x900 & 1080x680 (Dark & Light)
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="layout-mode-code"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 110);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 110);

    const codeSettingsVertDom = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const pop = document.querySelector('[data-testid="workbench-settings-popover"]');
        return {
          hasSplitSection: Boolean(pop?.querySelector('[data-testid="settings-split-layout-section"]')),
          hasCodeSection: Boolean(pop?.querySelector('[data-testid="settings-code-layout-section"]')),
          heading: (pop?.querySelector('[data-testid="settings-code-layout-section"] .settings-section-heading')?.textContent || '').trim(),
          edFirstLabel: (pop?.querySelector('[data-testid="settings-codemode-order-editor-first"]')?.textContent || '').trim(),
          tmFirstLabel: (pop?.querySelector('[data-testid="settings-codemode-order-terminal-first"]')?.textContent || '').trim()
        };
      })()`,
      true
    )) as {
      hasSplitSection: boolean;
      hasCodeSection: boolean;
      heading: string;
      edFirstLabel: string;
      tmFirstLabel: string;
    };
    const codeModeShowsCodeLayoutPrefsOnly =
      !codeSettingsVertDom.hasSplitSection &&
      codeSettingsVertDom.hasCodeSection &&
      codeSettingsVertDom.heading === '纯代码布局偏好';
    if (!codeModeShowsCodeLayoutPrefsOnly) {
      errors.push(
        `Code mode settings layout visibility check failed: ${JSON.stringify(codeSettingsVertDom)}`
      );
    }

    for (const [w, h] of [
      [1440, 900],
      [1080, 680]
    ] as const) {
      for (const theme of ['dark', 'light'] as const) {
        await setWindowViewportAndTheme(w, h, theme);
        await sampleTopbarAndOverflow(`${w}x${h}`, theme, 'code');
        await captureNamedShot(`code-settings-${w}x${h}-${theme}`, w, h, theme);
      }
    }

    // =========================================================================
    // 4B. Pure-Code Horizontal Split (`editor-first` & `terminal-first`),
    //     Horizontal Splitter Drag, Real Captures & Cold-Reload Persistence
    // =========================================================================
    await setWindowViewportAndTheme(1440, 900, 'dark');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-codemode-orient-horizontal"]')?.click();
       document.querySelector('[data-testid="settings-codemode-order-editor-first"]')?.click();
       true;`,
      true
    );
    await settleFrames(mainWindow, 120);

    const codeSettingsHorizLabels = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const pop = document.querySelector('[data-testid="workbench-settings-popover"]');
        return {
          edFirstLabel: (pop?.querySelector('[data-testid="settings-codemode-order-editor-first"]')?.textContent || '').trim(),
          tmFirstLabel: (pop?.querySelector('[data-testid="settings-codemode-order-terminal-first"]')?.textContent || '').trim()
        };
      })()`,
      true
    )) as { edFirstLabel: string; tmFirstLabel: string };

    const dynamicOrderLabelsVerified =
      codeSettingsVertDom.edFirstLabel === '编辑器在上' &&
      codeSettingsVertDom.tmFirstLabel === '终端在上' &&
      codeSettingsHorizLabels.edFirstLabel === '编辑器在左' &&
      codeSettingsHorizLabels.tmFirstLabel === '终端在左';
    if (!dynamicOrderLabelsVerified) {
      errors.push(
        `Pure-code dynamic order labels failed: vert=${JSON.stringify(
          codeSettingsVertDom
        )}, horiz=${JSON.stringify(codeSettingsHorizLabels)}`
      );
    }

    // Close settings popover so full side-by-side Monaco + xterm.js workspace is unobstructed
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-popover-backdrop"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 140);

    const sampleCodeHorizGeom = async () =>
      (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const cc = document.querySelector('[data-testid="code-center-column"]')?.getBoundingClientRect();
          const ed = document.querySelector('[data-testid="editor-slot-pane"]')?.getBoundingClientRect();
          const rs = document.querySelector('[data-testid="editor-split-resizer"]')?.getBoundingClientRect();
          const tm = document.querySelector('[data-testid="terminal-split-pane"]')?.getBoundingClientRect();
          const stage = document.querySelector('[data-testid="workbench-split-stage"]');
          const monacoLines = document.querySelectorAll('[data-testid="monaco-canvas-host"] .monaco-editor .view-lines .view-line').length;
          return {
            layoutMode: stage?.getAttribute('data-layout-mode') || '',
            orient: stage?.getAttribute('data-code-mode-orientation') || '',
            order: stage?.getAttribute('data-code-mode-order') || '',
            centerWidth: cc ? Math.round(cc.width) : 0,
            edLeft: ed ? Math.round(ed.left) : 0,
            edRight: ed ? Math.round(ed.right) : 0,
            edTop: ed ? Math.round(ed.top) : 0,
            edWidth: ed ? Math.round(ed.width) : 0,
            edHeight: ed ? Math.round(ed.height) : 0,
            rsLeft: rs ? Math.round(rs.left) : 0,
            rsRight: rs ? Math.round(rs.right) : 0,
            rsWidth: rs ? Math.round(rs.width) : 0,
            rsHeight: rs ? Math.round(rs.height) : 0,
            tmLeft: tm ? Math.round(tm.left) : 0,
            tmRight: tm ? Math.round(tm.right) : 0,
            tmTop: tm ? Math.round(tm.top) : 0,
            tmWidth: tm ? Math.round(tm.width) : 0,
            tmHeight: tm ? Math.round(tm.height) : 0,
            monacoLines
          };
        })()`,
        true
      )) as {
        layoutMode: string;
        orient: string;
        order: string;
        centerWidth: number;
        edLeft: number;
        edRight: number;
        edTop: number;
        edWidth: number;
        edHeight: number;
        rsLeft: number;
        rsRight: number;
        rsWidth: number;
        rsHeight: number;
        tmLeft: number;
        tmRight: number;
        tmTop: number;
        tmWidth: number;
        tmHeight: number;
        monacoLines: number;
      };

    const horizEdFirstBeforeDrag = await sampleCodeHorizGeom();
    const horizontalEditorFirstVerified =
      horizEdFirstBeforeDrag.layoutMode === 'code' &&
      horizEdFirstBeforeDrag.orient === 'horizontal' &&
      horizEdFirstBeforeDrag.order === 'editor-first' &&
      Math.abs(horizEdFirstBeforeDrag.edTop - horizEdFirstBeforeDrag.tmTop) <= 2 &&
      Math.abs(horizEdFirstBeforeDrag.edHeight - horizEdFirstBeforeDrag.tmHeight) <= 2 &&
      horizEdFirstBeforeDrag.edHeight >= 500 &&
      horizEdFirstBeforeDrag.rsWidth === 5 &&
      Math.abs(horizEdFirstBeforeDrag.rsHeight - horizEdFirstBeforeDrag.edHeight) <= 2 &&
      horizEdFirstBeforeDrag.edRight <= horizEdFirstBeforeDrag.rsLeft + 2 &&
      horizEdFirstBeforeDrag.rsRight <= horizEdFirstBeforeDrag.tmLeft + 2 &&
      horizEdFirstBeforeDrag.monacoLines >= 5;
    if (!horizontalEditorFirstVerified) {
      errors.push(
        `Pure-code horizontal editor-first geometry failed: ${JSON.stringify(horizEdFirstBeforeDrag)}`
      );
    }

    await sampleTopbarAndOverflow('1440x900', 'dark', 'code');
    await captureNamedShot('code-horizontal-editor-left-1440x900-dark', 1440, 900, 'dark');

    // Drag vertical divider +90px RIGHT in `editor-first` -> editorWidth & codeModeHorizontalRatio MUST increase
    const ratioBeforeEdDrag = manager.getLayoutState().codeModeHorizontalRatio;
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const resizer = document.querySelector('[data-testid="editor-split-resizer"]');
        if (!resizer) return false;
        const r = resizer.getBoundingClientRect();
        const sx = Math.round(r.left + 2);
        resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: sx, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx + 90, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx + 90, pointerId: 1 }));
        return true;
      })()`,
      true
    );
    await settleFrames(mainWindow, 120);
    const horizEdFirstAfterDrag = await sampleCodeHorizGeom();
    const ratioAfterEdDrag = manager.getLayoutState().codeModeHorizontalRatio;
    const horizontalDragEditorFirstUpdatedRatio =
      horizEdFirstAfterDrag.edWidth >= horizEdFirstBeforeDrag.edWidth + 55 &&
      ratioAfterEdDrag > ratioBeforeEdDrag + 0.04;
    if (!horizontalDragEditorFirstUpdatedRatio) {
      errors.push(
        `Pure-code horizontal drag (editor-first) failed: width ${horizEdFirstBeforeDrag.edWidth}->${horizEdFirstAfterDrag.edWidth}, ratio ${ratioBeforeEdDrag}->${ratioAfterEdDrag}`
      );
    }

    // Swap to `terminal-first` (`终端在左`) and verify side-by-side swap + natural non-inverted drag + Light capture
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-codemode-order-terminal-first"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 130);
    const horizTmFirstBeforeDrag = await sampleCodeHorizGeom();
    const horizontalTerminalFirstVerified =
      horizTmFirstBeforeDrag.orient === 'horizontal' &&
      horizTmFirstBeforeDrag.order === 'terminal-first' &&
      Math.abs(horizTmFirstBeforeDrag.edTop - horizTmFirstBeforeDrag.tmTop) <= 2 &&
      Math.abs(horizTmFirstBeforeDrag.edHeight - horizTmFirstBeforeDrag.tmHeight) <= 2 &&
      horizTmFirstBeforeDrag.tmRight <= horizTmFirstBeforeDrag.rsLeft + 2 &&
      horizTmFirstBeforeDrag.rsRight <= horizTmFirstBeforeDrag.edLeft + 2;
    if (!horizontalTerminalFirstVerified) {
      errors.push(
        `Pure-code horizontal terminal-first geometry failed: ${JSON.stringify(horizTmFirstBeforeDrag)}`
      );
    }

    // Drag vertical divider +95px RIGHT while `terminal-first` -> left terminal width MUST increase!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const resizer = document.querySelector('[data-testid="editor-split-resizer"]');
        if (!resizer) return false;
        const r = resizer.getBoundingClientRect();
        const sx = Math.round(r.left + 2);
        resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: sx, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx + 95, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx + 95, pointerId: 1 }));
        return true;
      })()`,
      true
    );
    await settleFrames(mainWindow, 120);
    const horizTmFirstAfterDrag = await sampleCodeHorizGeom();
    const persistedRatioAfterDrag = manager.getLayoutState().codeModeHorizontalRatio;
    const horizontalDragTerminalFirstUpdatedRatio =
      horizTmFirstAfterDrag.tmWidth >= horizTmFirstBeforeDrag.tmWidth + 55 &&
      persistedRatioAfterDrag < ratioAfterEdDrag - 0.04;
    if (!horizontalDragTerminalFirstUpdatedRatio) {
      errors.push(
        `Pure-code horizontal drag (terminal-first) failed: termWidth ${horizTmFirstBeforeDrag.tmWidth}->${horizTmFirstAfterDrag.tmWidth}, ratio ${ratioAfterEdDrag}->${persistedRatioAfterDrag}`
      );
    }

    await setWindowViewportAndTheme(1280, 800, 'light');
    await sampleTopbarAndOverflow('1280x800', 'light', 'code');
    await captureNamedShot('code-horizontal-term-left-1280x800-light', 1280, 800, 'light');
    await setWindowViewportAndTheme(1440, 900, 'dark');

    // Verify `workbench-layout.json` disk persistence AND full cold renderer reload persistence!
    let diskPersistedCodeHoriz = false;
    if (fs.existsSync(layoutDiskPath)) {
      const savedCodeLayout = JSON.parse(fs.readFileSync(layoutDiskPath, 'utf8')) as {
        layoutMode?: string;
        codeModeOrientation?: string;
        codeModeOrder?: string;
        codeModeHorizontalRatio?: number;
      };
      diskPersistedCodeHoriz =
        savedCodeLayout.layoutMode === 'code' &&
        savedCodeLayout.codeModeOrientation === 'horizontal' &&
        savedCodeLayout.codeModeOrder === 'terminal-first' &&
        typeof savedCodeLayout.codeModeHorizontalRatio === 'number' &&
        Math.abs(savedCodeLayout.codeModeHorizontalRatio - persistedRatioAfterDrag) < 0.0005;
    }

    const reloadDone = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for cold renderer reload')), 12000);
      mainWindow.webContents.once('did-finish-load', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    mainWindow.webContents.reload();
    await reloadDone;
    await waitForDom<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="workbench-split-stage"]'))`,
      Boolean,
      10000
    );
    await settleFrames(mainWindow, 160);

    const geomAfterColdReload = await sampleCodeHorizGeom();
    const lsLayoutAfterReload = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        try {
          return JSON.parse(localStorage.getItem('gulugulu.workbenchLayout.v1') || 'null');
        } catch {
          return null;
        }
      })()`,
      true
    )) as {
      layoutMode?: string;
      codeModeOrientation?: string;
      codeModeOrder?: string;
      codeModeHorizontalRatio?: number;
    } | null;

    const persistedToDiskAndReloadRestored =
      diskPersistedCodeHoriz &&
      geomAfterColdReload.layoutMode === 'code' &&
      geomAfterColdReload.orient === 'horizontal' &&
      geomAfterColdReload.order === 'terminal-first' &&
      Math.abs(geomAfterColdReload.edTop - geomAfterColdReload.tmTop) <= 2 &&
      geomAfterColdReload.tmRight <= geomAfterColdReload.rsLeft + 2 &&
      geomAfterColdReload.rsRight <= geomAfterColdReload.edLeft + 2 &&
      Math.abs(
        geomAfterColdReload.edWidth / Math.max(1, geomAfterColdReload.centerWidth) -
          persistedRatioAfterDrag
      ) < 0.025 &&
      lsLayoutAfterReload?.codeModeOrientation === 'horizontal' &&
      lsLayoutAfterReload?.codeModeOrder === 'terminal-first' &&
      Math.abs((lsLayoutAfterReload?.codeModeHorizontalRatio ?? 0) - persistedRatioAfterDrag) <
        0.0005;

    if (!persistedToDiskAndReloadRestored) {
      errors.push(
        `Pure-code horizontal persistence across disk & reload failed: disk=${diskPersistedCodeHoriz}, geomAfterReload=${JSON.stringify(
          geomAfterColdReload
        )}, ls=${JSON.stringify(lsLayoutAfterReload)}, expectedRatio=${persistedRatioAfterDrag}`
      );
    }

    // Restore clean defaults and switch to `web` mode for Section 5
    manager.updateLayoutState(
      {
        layoutMode: 'web',
        codeModeOrientation: 'vertical',
        codeModeOrder: 'editor-first',
        codeModeHorizontalRatio: 0.55
      },
      { notifyRendererMode: true }
    );
    await setWindowViewportAndTheme(1440, 900, 'dark');

    // =========================================================================
    // 5. 6D Pre-flight Security Visualizer Ceremony (Zero Flash-Green + 2s Countdown + Skip),
    //    Circuit-Breaker & < 50ms Online Switch
    // =========================================================================
    await mainWindow.webContents.executeJavaScript(
      `window.__guluForceVisualizerCeremony = true; true;`,
      true
    );

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="region-lock-hud"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 60);

    // Install high-frequency (rAF + 20ms interval) frame sampler synchronously around rerun click
    // to prove 0 flash-green (`passed-hold` or `revealedCount === 6`) on Frame 0 and during backend wait!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const trace = [];
        const t0 = performance.now();
        let stopped = false;
        const recordSample = () => {
          if (stopped) return;
          const card = document.querySelector('[data-testid="preflight-visualizer"]');
          if (!card) return;
          const visState = card.getAttribute('data-visualizer-state') || '';
          const revealedCount = Number(card.getAttribute('data-revealed-count') ?? -1);
          const passedItems = card.querySelectorAll('[data-testid^="preflight-item-"][data-item-status="passed"]').length;
          const checkingItems = card.querySelectorAll('[data-testid^="preflight-item-"][data-item-status="checking"]').length;
          const skipBtn = document.querySelector('[data-testid="preflight-skip-btn"]');
          const skipText = skipBtn ? (skipBtn.textContent || '').trim() : '';
          trace.push({
            t: Math.round(performance.now() - t0),
            visState,
            revealedCount,
            passedItems,
            checkingItems,
            skipText
          });
        };
        const intervalId = window.setInterval(recordSample, 20);
        const onRaf = () => {
          if (stopped) return;
          recordSample();
          requestAnimationFrame(onRaf);
        };
        window.__guluStopPfTrace = () => {
          stopped = true;
          window.clearInterval(intervalId);
          return trace;
        };
        window.setTimeout(() => {
          stopped = true;
          window.clearInterval(intervalId);
        }, 8000);
        document.querySelector('[data-testid="shield-rerun-preflight-btn"]')?.click();
        recordSample();
        requestAnimationFrame(onRaf);
        return true;
      })()`,
      true
    );

    const passedHoldSnap = await waitForDom<{
      present: boolean;
      state: string;
      itemCount: number;
      heading: string;
      skipText: string;
    }>(
      mainWindow,
      `(() => {
        const card = document.querySelector('[data-testid="preflight-visualizer"]');
        const items = document.querySelectorAll('[data-testid^="preflight-item-"]');
        const h = document.querySelector('[data-testid="preflight-visualizer-heading"]');
        const skipBtn = document.querySelector('[data-testid="preflight-skip-btn"]');
        return {
          present: Boolean(card),
          state: card ? (card.getAttribute('data-visualizer-state') || '') : '',
          itemCount: items.length,
          heading: h ? (h.textContent || '').trim() : '',
          skipText: skipBtn ? (skipBtn.textContent || '').trim() : ''
        };
      })()`,
      (s) => s.present && s.state === 'passed-hold' && s.itemCount === 6,
      8000
    );
    const holdEnteredAtPerf = performance.now();

    const webViewUnmountedDuringHold = manager.getMountedView() === null;
    await captureNamedShot('visualizer-passed-1440x900-dark', 1440, 900, 'dark');

    await waitForDom<boolean>(
      mainWindow,
      `!document.querySelector('[data-testid="preflight-visualizer"]')`,
      Boolean,
      6500
    );
    const passedHoldDurationMs = Math.round(performance.now() - holdEnteredAtPerf);
    const pfTrace = (await mainWindow.webContents.executeJavaScript(
      `typeof window.__guluStopPfTrace === 'function' ? window.__guluStopPfTrace() : []`,
      true
    )) as Array<{
      t: number;
      visState: string;
      revealedCount: number;
      passedItems: number;
      checkingItems: number;
      skipText: string;
    }>;

    await settleFrames(mainWindow, 80);
    const webViewMountedAfterSkipOrFinish = manager.getMountedView() !== null;

    const firstNonCheckingIdx = pfTrace.findIndex((s) => s.visState !== 'checking');
    const initialCheckingSamples =
      firstNonCheckingIdx === -1 ? pfTrace : pfTrace.slice(0, firstNonCheckingIdx);
    const initialCheckingSampleCount = initialCheckingSamples.length;
    const monotonicRevealed = pfTrace.every(
      (s, idx) => idx === 0 || s.revealedCount >= pfTrace[idx - 1].revealedCount
    );
    const sawRevealingPhase = pfTrace.some(
      (s) => s.visState === 'revealing' && s.revealedCount >= 1 && s.revealedCount < 6
    );
    const zeroFlashGreenOnRerunVerified =
      pfTrace.length >= 20 &&
      initialCheckingSampleCount >= 4 &&
      initialCheckingSamples.every(
        (s) =>
          s.visState === 'checking' &&
          s.revealedCount === 0 &&
          s.passedItems === 0 &&
          s.checkingItems === 1
      ) &&
      monotonicRevealed &&
      sawRevealingPhase;

    if (!zeroFlashGreenOnRerunVerified) {
      errors.push(
        `Preflight rerun flash-green timing audit failed: totalSamples=${pfTrace.length}, initialCheckingSamples=${initialCheckingSampleCount}, monotonic=${monotonicRevealed}, sawRevealing=${sawRevealingPhase}, first8=${JSON.stringify(
          pfTrace.slice(0, 8)
        )}`
      );
    }

    const countdownLabelsObserved = Array.from(
      new Set(pfTrace.map((s) => s.skipText).filter((txt) => txt.length > 0))
    );
    const passedHoldStayedApprox2000Ms =
      passedHoldDurationMs >= 1650 &&
      passedHoldDurationMs <= 2900 &&
      countdownLabelsObserved.includes('立即进入 (2s)') &&
      countdownLabelsObserved.includes('立即进入 (1s)');
    if (!passedHoldStayedApprox2000Ms) {
      errors.push(
        `Preflight 2000ms hold / countdown audit failed: durationMs=${passedHoldDurationMs}, labels=${JSON.stringify(
          countdownLabelsObserved
        )}`
      );
    }

    // Capture Visualizer Passed Hold in Daylight Light theme at 1280x800 & verify clicking `立即进入 (2s)` exits hold IMMEDIATELY!
    await setWindowViewportAndTheme(1280, 800, 'light');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="region-lock-hud"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 50);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="shield-rerun-preflight-btn"]')?.click(); true;`,
      true
    );
    await waitForDom<boolean>(
      mainWindow,
      `document.querySelector('[data-testid="preflight-visualizer"]')?.getAttribute('data-visualizer-state') === 'passed-hold'`,
      Boolean,
      8000
    );
    await captureNamedShot('visualizer-passed-1280x800-light', 1280, 800, 'light');
    const skipClickT0 = performance.now();
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="preflight-skip-btn"]')?.click(); true;`,
      true
    );
    await waitForDom<boolean>(
      mainWindow,
      `!document.querySelector('[data-testid="preflight-visualizer"]')`,
      Boolean,
      1500
    );
    await settleFrames(mainWindow, 60);
    const skipButtonImmediateEnterMs = Math.round(performance.now() - skipClickT0);
    const skipButtonImmediateEnterVerified =
      skipButtonImmediateEnterMs < 450 && manager.getMountedView() !== null;
    if (!skipButtonImmediateEnterVerified) {
      errors.push(
        `Preflight skip button immediate enter failed: elapsedMs=${skipButtonImmediateEnterMs}, mounted=${
          manager.getMountedView() !== null
        }`
      );
    }

    // Measure 10 consecutive switches between already-online cages (MUST stay < 50ms & 0 visualizer interruption!)
    const onlineSwitchSamplesMs: number[] = [];
    let visualizerTriggeredDuringOnlineSwitch = false;
    if (secondCageId !== activeCageId) {
      await manager.activateCage(secondCageId);
      manager.switchCage(secondCageId);
      await settleFrames(mainWindow, 60);
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="preflight-skip-btn"]')?.click(); true;`,
        true
      );
      await settleFrames(mainWindow, 60);

      for (let i = 0; i < 10; i++) {
        const target = i % 2 === 0 ? activeCageId : secondCageId;
        const t0 = performance.now();
        manager.switchCage(target);
        const dt = Number((performance.now() - t0).toFixed(3));
        onlineSwitchSamplesMs.push(dt);
        const visShown = (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="preflight-visualizer"]'))`,
          true
        )) as boolean;
        if (visShown) {
          visualizerTriggeredDuringOnlineSwitch = true;
        }
      }
    }
    const onlineSwitchMaxMs =
      onlineSwitchSamplesMs.length > 0 ? Math.max(...onlineSwitchSamplesMs) : 0;

    if (
      passedHoldSnap.itemCount !== 6 ||
      !passedHoldSnap.heading.includes('锁区校验通过') ||
      !webViewUnmountedDuringHold ||
      !webViewMountedAfterSkipOrFinish ||
      onlineSwitchMaxMs >= 50 ||
      visualizerTriggeredDuringOnlineSwitch
    ) {
      errors.push(
        `Pre-flight visualizer or switch speed audit failed: items=${passedHoldSnap.itemCount}, heading='${passedHoldSnap.heading}', holdUnmounted=${webViewUnmountedDuringHold}, postMounted=${webViewMountedAfterSkipOrFinish}, maxSwitchMs=${onlineSwitchMaxMs}, switchInterrupted=${visualizerTriggeredDuringOnlineSwitch}`
      );
    }

    if (!manager.liveMode) {
      const createdMismatch = await manager.createCageProfile({
        name: '印度异常节点测试',
        countryCode: 'IN',
        proxy: {
          protocol: 'mock',
          host: 'us',
          port: 0
        }
      });
      mismatchCageId = createdMismatch.id;
      manager.switchCage(mismatchCageId);
      await manager.activateCage(mismatchCageId);
      await settleFrames(mainWindow, 120);
    }

    let circuitBreakerHaltedRedOnMismatch = true;
    let circuitBreakerCode: string | null = 'SKIPPED_LIVE_MODE';
    if (mismatchCageId) {
      const cbDom = (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const cb = document.querySelector('[data-testid="preflight-circuit-breaker"]');
          const vis = document.querySelector('[data-testid="preflight-visualizer"]');
          const code = document.querySelector('[data-testid="cb-error-code"]');
          const failedItem = document.querySelector('[data-testid="preflight-item-country-match"]');
          return {
            hasCb: Boolean(cb),
            visState: vis ? vis.getAttribute('data-visualizer-state') : null,
            code: code ? (code.textContent || '').trim() : null,
            countryItemStatus: failedItem ? failedItem.getAttribute('data-item-status') : null
          };
        })()`,
        true
      )) as {
        hasCb: boolean;
        visState: string | null;
        code: string | null;
        countryItemStatus: string | null;
      };

      circuitBreakerCode = cbDom.code;
      circuitBreakerHaltedRedOnMismatch =
        cbDom.hasCb &&
        cbDom.visState === 'blocked' &&
        cbDom.code === 'COUNTRY_MISMATCH' &&
        cbDom.countryItemStatus === 'failed' &&
        manager.getMountedView() === null;

      if (!circuitBreakerHaltedRedOnMismatch) {
        errors.push(`Circuit breaker red-light visualizer mismatch: ${JSON.stringify(cbDom)}`);
      }

      await setWindowViewportAndTheme(1440, 900, 'dark');
      await captureNamedShot('visualizer-blocked-1440x900-dark', 1440, 900, 'dark');
      await setWindowViewportAndTheme(1280, 800, 'light');
      await captureNamedShot('visualizer-blocked-1280x800-light', 1280, 800, 'light');

      await manager.deleteCageProfile(mismatchCageId);
      mismatchCageId = '';
      manager.switchCage(activeCageId);
    }

    await mainWindow.webContents.executeJavaScript(
      `window.__guluForceVisualizerCeremony = false; true;`,
      true
    );

    // =========================================================================
    // 6. Onboarding Wizard Visual & Layout Audit (Dark & Light)
    // =========================================================================
    let step1RenderedCleanly = false;
    let step2RenderedCleanly = false;
    let hasDecorativeHeroEyebrowBadge = false;
    let noOverflowAt1280x800 = true;

    if (onboardingService) {
      const origGetOnboardingSnap = onboardingService.getStateSnapshot.bind(onboardingService);
      let simulatedEngineInstalled: boolean | null = false;
      onboardingService.getStateSnapshot = () => {
        const base = origGetOnboardingSnap();
        if (simulatedEngineInstalled === null) {
          return base;
        }
        return {
          ...base,
          onboardingRequired: true,
          onboardingActive: true,
          onboardingCompleted: false,
          engineInstalled: simulatedEngineInstalled
        };
      };

      try {
        manager.setOnboardingOverlayOpen(true);

        simulatedEngineInstalled = false;
        manager.emitSnapshotNow();
        await waitForDom<boolean>(
          mainWindow,
          `Boolean(document.querySelector('[data-testid="onboarding-engine-stage"]'))`,
          Boolean
        );

        await setWindowViewportAndTheme(1440, 900, 'dark');
        await captureNamedShot('onboarding-step1-1440x900-dark', 1440, 900, 'dark');

        await setWindowViewportAndTheme(1280, 800, 'light');
        await captureNamedShot('onboarding-step1-1280x800-light', 1280, 800, 'light');

        const step1Dom = (await mainWindow.webContents.executeJavaScript(
          `(() => ({
            hasStage: Boolean(document.querySelector('[data-testid="onboarding-engine-stage"]')),
            hasHeroBadge: Boolean(document.querySelector('.onboarding-hero-badge')),
            noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1
          }))()`,
          true
        )) as { hasStage: boolean; hasHeroBadge: boolean; noOverflow: boolean };

        step1RenderedCleanly = step1Dom.hasStage;
        hasDecorativeHeroEyebrowBadge = step1Dom.hasHeroBadge;
        if (!step1Dom.noOverflow) {
          noOverflowAt1280x800 = false;
        }

        simulatedEngineInstalled = true;
        manager.emitSnapshotNow();
        await waitForDom<boolean>(
          mainWindow,
          `Boolean(document.querySelector('[data-testid="onboarding-first-cage-stage"]'))`,
          Boolean
        );

        await setWindowViewportAndTheme(1280, 800, 'dark');
        await captureNamedShot('onboarding-step2-1280x800-dark', 1280, 800, 'dark');

        await setWindowViewportAndTheme(1280, 800, 'light');
        await captureNamedShot('onboarding-step2-1280x800-light', 1280, 800, 'light');

        const step2Dom = (await mainWindow.webContents.executeJavaScript(
          `(() => ({
            hasStage: Boolean(document.querySelector('[data-testid="onboarding-first-cage-stage"]')),
            hasPrinciples: Boolean(document.querySelector('[data-testid="anti-drift-principles-card"]')),
            noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1
          }))()`,
          true
        )) as { hasStage: boolean; hasPrinciples: boolean; noOverflow: boolean };

        step2RenderedCleanly = step2Dom.hasStage && step2Dom.hasPrinciples;
        if (!step2Dom.noOverflow) {
          noOverflowAt1280x800 = false;
        }
      } finally {
        simulatedEngineInstalled = null;
        onboardingService.getStateSnapshot = origGetOnboardingSnap;
        manager.setOnboardingOverlayOpen(false);
        manager.emitSnapshotNow();
        await settleFrames(mainWindow, 100);
      }
    }

    if (!step1RenderedCleanly || !step2RenderedCleanly || hasDecorativeHeroEyebrowBadge || !noOverflowAt1280x800) {
      errors.push(
        `Onboarding visual audit failed: step1=${step1RenderedCleanly}, step2=${step2RenderedCleanly}, eyebrowBadge=${hasDecorativeHeroEyebrowBadge}, noOverflow1280=${noOverflowAt1280x800}`
      );
    }

    const narrow1080Samples = topbarSamples.filter((s) => s.viewport === '1080x680');
    const narrow1080NoOverlapAndNoMemTrunc =
      narrow1080Samples.length >= 4 &&
      narrow1080Samples.every(
        (s) => s.noThreeZoneOverlap && s.statusbarMemoryNotTruncated && s.noHorizontalOverflow
      );
    const topbarShieldHasZeroIpText = topbarSamples.every((s) => s.topbarHasNoExitIpText);

    const report: Step43VerificationReport = {
      ok: errors.length === 0,
      mode: manager.liveMode ? 'live' : 'mock',
      timestamp: new Date().toISOString(),
      screenshotDir,
      screenshots,
      cssHygiene: {
        cssFilesScanned,
        transitionAllCount,
        hasPrefersReducedMotion
      },
      topbarSamples,
      fileTreeAudit: {
        atDefault200Px,
        atMin180Px
      },
      codeModeLayoutAudit: {
        webModeHidesLayoutPrefs,
        splitModeShowsSplitLayoutPrefsOnly,
        codeModeShowsCodeLayoutPrefsOnly,
        dynamicOrderLabelsVerified,
        horizontalEditorFirstVerified,
        horizontalTerminalFirstVerified,
        horizontalDragEditorFirstUpdatedRatio,
        horizontalDragTerminalFirstUpdatedRatio,
        persistedToDiskAndReloadRestored,
        persistedRatioAfterDrag
      },
      preflightVisualizerAudit: {
        sixItemsRenderedOnCeremony: passedHoldSnap.itemCount === 6,
        itemCount: passedHoldSnap.itemCount,
        passedHoldHeadingText: passedHoldSnap.heading,
        webViewUnmountedDuringHold,
        webViewMountedAfterSkipOrFinish,
        zeroFlashGreenOnRerunVerified,
        initialCheckingSampleCount,
        countdownLabelsObserved,
        passedHoldDurationMs,
        passedHoldStayedApprox2000Ms,
        skipButtonImmediateEnterMs,
        skipButtonImmediateEnterVerified,
        circuitBreakerHaltedRedOnMismatch,
        circuitBreakerCode,
        onlineSwitchSamplesMs,
        onlineSwitchMaxMs,
        visualizerTriggeredDuringOnlineSwitch
      },
      popoverZeroOcclusionAudit: {
        shieldPopoverUnmountedWebView,
        shieldPopoverRestoredWebView,
        settingsPopoverUnmountedWebView,
        settingsPopoverToggledSuspendWeb,
        settingsPopoverToggledTheme,
        settingsPopoverRestoredWebView
      },
      dogfoodingPolishAudit: {
        minWindowSizeVerified,
        minWidth,
        minHeight,
        narrow1080NoOverlapAndNoMemTrunc,
        topbarShieldHasZeroIpText,
        threeStateThemeVerified,
        duplicateCollapseExpandButtonsRemoved,
        customSplitSwapVerified,
        browserLeftWebViewDeltaPx,
        browserLeftDragIncreasedBrowserWidth,
        terminalTopDragIncreasedTerminalHeight,
        customSplitPersistedToDisk,
        newTabUrlSplitVerified,
        defaultThreeBookmarksVerified,
        customBookmarksCrudAndPersistVerified,
        cageCardZeroHoverShiftVerified,
        cageCardHoverWidthDeltaPx: cageCardHoverAudit.widthDelta,
        cageCardHoverHeightDeltaPx: cageCardHoverAudit.heightDelta,
        cageCardQuickActionCount: cageCardHoverAudit.btnCount,
        globalSettingsPurifiedVerified,
        footerButtonsBaselineAlignedVerified,
        footerButtonsHeightDeltaPx: footerAndStatusDom.heightDeltaPx,
        footerButtonsTopDeltaPx: footerAndStatusDom.topDeltaPx,
        fullWidthStatusbarAndReadonlyEngineVerified
      },
      onboardingVisualAudit: {
        step1RenderedCleanly,
        step2RenderedCleanly,
        hasDecorativeHeroEyebrowBadge,
        noOverflowAt1280x800
      },
      errors
    };

    if (outputPath) {
      fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
      fs.writeFileSync(path.resolve(outputPath), JSON.stringify(report, null, 2) + '\n', 'utf8');
    }
    return report;
  } finally {
    if (mismatchCageId) {
      await manager.deleteCageProfile(mismatchCageId).catch(() => {});
    }
    if (realProtoTestCageId) {
      await manager.deleteCageProfile(realProtoTestCageId).catch(() => {});
    }
    try {
      fs.rmSync(tempWsRoot, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  }
}
