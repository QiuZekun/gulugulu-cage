import { BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ThemeMode, WorkspaceLayoutMode } from '../shared/types';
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
  preflightVisualizerAudit: {
    sixItemsRenderedOnCeremony: boolean;
    itemCount: number;
    passedHoldHeadingText: string;
    webViewUnmountedDuringHold: boolean;
    webViewMountedAfterSkipOrFinish: boolean;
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

  // Show window inactive so macOS WindowServer & Metal compositor render full native frames
  // (including child WebContentsView, Monaco canvas, and xterm.js) without stealing user focus.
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
  ): Promise<void> => {
    const sample = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const tb = document.querySelector('[data-testid="workbench-topbar"]');
        const tbRect = tb ? tb.getBoundingClientRect() : { height: 0 };
        const legacyBar = document.querySelector('[data-testid="workspace-mode-bar"]');
        return {
          topbarHeightPx: Math.round(tbRect.height),
          topbarScrollWidth: tb ? tb.scrollWidth : 0,
          topbarClientWidth: tb ? tb.clientWidth : 0,
          hasLegacySecondModeBar: Boolean(legacyBar),
          docScrollWidth: document.documentElement.scrollWidth,
          windowInnerWidth: window.innerWidth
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
  };

  // ===========================================================================
  // 1. CSS Hygiene Audit (0 `transition: all`, `@media (prefers-reduced-motion: reduce)`)
  // ===========================================================================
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
    // 2. `web` Fullscreen Mode Audit & Screenshots (1440x900 & 1280x800 x Dark & Light)
    // =========================================================================
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="layout-mode-web"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 120);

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
    // 3. `split` Mode + File Tree `Test` Anti-Truncation + Monaco + xterm.js Audit
    // =========================================================================
    await setWindowViewportAndTheme(1440, 900, 'dark');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="layout-mode-split"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 160);

    // Expand `src` in `Test` mount and open `src/index.ts` in Monaco Editor + start 1 bash tab in xterm.js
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
    await sleep(350);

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
      errors.push(
        `File tree 'Test' name truncated at ~200px: ${JSON.stringify(atDefault200Px)}`
      );
    }
    if (atMin180Px.renderedText !== 'Test' || atMin180Px.isTruncated) {
      errors.push(
        `File tree 'Test' name truncated at 180px minimum width: ${JSON.stringify(atMin180Px)}`
      );
    }
    if (atDefault200Px.hasGreenRwBadge || atDefault200Px.rootActionsRestOpacity !== '0') {
      errors.push(
        `File tree root header clutter check failed: hasGreenRwBadge=${atDefault200Px.hasGreenRwBadge}, restOpacity=${atDefault200Px.rootActionsRestOpacity}`
      );
    }

    for (const [w, h] of [
      [1440, 900],
      [1280, 800]
    ] as const) {
      for (const theme of ['dark', 'light'] as const) {
        await setWindowViewportAndTheme(w, h, theme);
        await sampleTopbarAndOverflow(`${w}x${h}`, theme, 'split');
        // Verify 0px WebContentsView alignment in split mode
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
    // 4. Popover Zero-Occlusion Audit (`ShieldPosturePopover` + `WorkbenchSettingsPopover`) & `code` Mode
    // =========================================================================
    await setWindowViewportAndTheme(1440, 900, 'dark');
    // Open 6D Shield Posture Popover in `split` mode -> WebContentsView MUST yield!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="region-lock-hud"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 100);
    const shieldPopoverUnmountedWebView =
      manager.getMountedView() === null && mainWindow.contentView.children.length === 0;
    await captureNamedShot('popover-shield-1440x900-dark', 1440, 900, 'dark');

    // Close Shield Popover -> WebContentsView MUST immediately restore!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="shield-popover-backdrop"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 100);
    const shieldPopoverRestoredWebView =
      manager.getMountedView() !== null && mainWindow.contentView.children.length === 1;

    // Also test Settings Popover zero-occlusion while in `split` mode first
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 100);
    const settingsPopoverUnmountedWebView =
      manager.getMountedView() === null && mainWindow.contentView.children.length === 0;

    // Toggle suspendWebInCodeMode OFF and back ON inside Settings Popover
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

    // Toggle theme inside Settings Popover
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-theme-light"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 70);
    const domThemeLight = await mainWindow.webContents.executeJavaScript(
      `document.documentElement.dataset.theme`,
      true
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-theme-dark"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 70);
    const domThemeDark = await mainWindow.webContents.executeJavaScript(
      `document.documentElement.dataset.theme`,
      true
    );
    const settingsPopoverToggledTheme = domThemeLight === 'light' && domThemeDark === 'dark';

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

    // Switch to `code` mode + open Settings Popover and capture at 1440x900 & 1280x800 (Dark & Light)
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

    for (const [w, h] of [
      [1440, 900],
      [1280, 800]
    ] as const) {
      for (const theme of ['dark', 'light'] as const) {
        await setWindowViewportAndTheme(w, h, theme);
        await sampleTopbarAndOverflow(`${w}x${h}`, theme, 'code');
        await captureNamedShot(`code-settings-${w}x${h}-${theme}`, w, h, theme);
      }
    }

    // Close Settings Popover and return to `web` mode for Pre-flight Visualizer & Switch Speed Audit
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-popover-backdrop"]')?.click();
       document.querySelector('[data-testid="layout-mode-web"]')?.click();
       true;`,
      true
    );
    await setWindowViewportAndTheme(1440, 900, 'dark');

    // =========================================================================
    // 5. 6D Pre-flight Security Visualizer Ceremony, Circuit-Breaker & < 50ms Online Switch
    // =========================================================================
    await mainWindow.webContents.executeJavaScript(
      `window.__guluForceVisualizerCeremony = true; true;`,
      true
    );

    // Trigger Re-preflight from Shield Popover -> observe 6D Visualizer Ceremony & Passed Hold!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="region-lock-hud"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 60);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="shield-rerun-preflight-btn"]')?.click(); true;`,
      true
    );

    const passedHoldSnap = await waitForDom<{
      present: boolean;
      state: string;
      itemCount: number;
      heading: string;
    }>(
      mainWindow,
      `(() => {
        const card = document.querySelector('[data-testid="preflight-visualizer"]');
        const items = document.querySelectorAll('[data-testid^="preflight-item-"]');
        const h = document.querySelector('[data-testid="preflight-visualizer-heading"]');
        return {
          present: Boolean(card),
          state: card ? (card.getAttribute('data-visualizer-state') || '') : '',
          itemCount: items.length,
          heading: h ? (h.textContent || '').trim() : ''
        };
      })()`,
      (s) => s.present && s.state === 'passed-hold' && s.itemCount === 6,
      8000
    );

    const webViewUnmountedDuringHold = manager.getMountedView() === null;
    await captureNamedShot('visualizer-passed-1440x900-dark', 1440, 900, 'dark');

    // Wait for natural fade-out completion -> WebContentsView mounts automatically!
    await waitForDom<boolean>(
      mainWindow,
      `!document.querySelector('[data-testid="preflight-visualizer"]')`,
      Boolean,
      5000
    );
    await settleFrames(mainWindow, 80);
    const webViewMountedAfterSkipOrFinish = manager.getMountedView() !== null;

    // Also capture Visualizer Passed Hold in Daylight Light theme at 1280x800
    await setWindowViewportAndTheme(1280, 800, 'light');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="cage-preflight-${activeCageId}"]')?.click(); true;`,
      true
    );
    await waitForDom<boolean>(
      mainWindow,
      `document.querySelector('[data-testid="preflight-visualizer"]')?.getAttribute('data-visualizer-state') === 'passed-hold'`,
      Boolean,
      8000
    );
    await captureNamedShot('visualizer-passed-1280x800-light', 1280, 800, 'light');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="preflight-skip-btn"]')?.click(); true;`,
      true
    );
    await settleFrames(mainWindow, 90);

    // Measure 10 consecutive switches between already-online cages (MUST stay < 50ms & 0 visualizer interruption!)
    const onlineSwitchSamplesMs: number[] = [];
    let visualizerTriggeredDuringOnlineSwitch = false;
    if (secondCageId !== activeCageId) {
      await manager.activateCage(secondCageId);
      // Visit secondCageId once so both are online & visited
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

    // Create a Country-Mismatch cage (India expected vs US mock proxy) to verify & screenshot Red Circuit-Breaker state!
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
    // 6. Onboarding Wizard Visual & Layout Audit (Dark & Light at 1440x900 & 1280x800)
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

        // Onboarding Step 1 (Engine Deployment Stage)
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

        // Onboarding Step 2 (3 Principles + Create First Cage Stage)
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
      preflightVisualizerAudit: {
        sixItemsRenderedOnCeremony: passedHoldSnap.itemCount === 6,
        itemCount: passedHoldSnap.itemCount,
        passedHoldHeadingText: passedHoldSnap.heading,
        webViewUnmountedDuringHold,
        webViewMountedAfterSkipOrFinish,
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
    try {
      fs.rmSync(tempWsRoot, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  }
}
