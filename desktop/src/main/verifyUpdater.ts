import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  AppUpdateService,
  fetchTextWithRedirects,
  resolveCurrentAppBundlePath
} from './appUpdateService';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import {
  normalizeValidSourceDigest,
  parseEngineManifest,
  verifyEngineDirectoryIntegrity,
  type EngineOnboardingService
} from './engineOnboardingService';
import type { KeychainSecretStore } from './keychainSecretStore';

export type UpdaterVerifyPhase = 'upgrade' | 'post-relaunch' | 'dev-mode';

export interface SourceDigestRegressionAudit {
  malformedFallbackToArchiveSha256: boolean;
  testedMalformedValues: string[];
  identicalValid64HexDeduplicated: boolean;
  distinctValid64HexDetectedUpdate: boolean;
  liveHttpMalformedFallbackVerified?: boolean;
}

export interface UpdaterVerificationReport {
  ok: boolean;
  phase: UpdaterVerifyPhase;
  pid: number;
  isPackaged: boolean;
  appVersion: string;
  execPath: string;
  appBundlePath: string | null;
  timestamp: string;
  tamperCheck?: {
    intercepted: boolean;
    errorCode: string | null;
    errorMessage: string | null;
    remainingDmgOrPartFiles: string[];
  };
  uiAndAppOnlyCheck?: {
    appUpdateAvailable: boolean;
    remoteAppVersion: string | null;
    engineUpdateAvailableOnAppOnlyBump: boolean;
    topbarDotRendered: boolean;
    topbarSettingsTitle: string;
    settingsSectionRendered: boolean;
    installButtonRendered: boolean;
    releaseNotesText: string;
    restartingTriggered: boolean;
  };
  postRelaunchAudit?: {
    upgradedTo101: boolean;
    leftoverStagingOrBackupBundles: string[];
    leftoverUpdateDmgFiles: string[];
    persistedCageFound: boolean;
    persistedKeychainSecretMatched: boolean;
    persistedCustomBookmarkFound: boolean;
    engineIntegrityOk: boolean;
    vmRunningOnBoot: boolean;
    upToDateAfterUpgrade: boolean;
    topbarDotClearedWhenUpToDate: boolean;
    engineShaChangedDetected: boolean;
    sourceDigestRegressionAudit: SourceDigestRegressionAudit;
    engineVersionBumpDetected: boolean;
    engineHotUpgradedTo021: boolean;
    allFourSha256VerifiedAfterUpgrade: boolean;
    vmRunningAfterEngineHotUpgrade: boolean;
    githubRedirect302Audit: {
      manifest302Hits: number;
      cdnManifestBlobHits: number;
      releaseArchiveHits: number;
      releaseArchiveRangeHeaders: string[];
      cdnArchive206Hits: number;
      forbiddenCdnArchiveRequests: string[];
      resumedFromPartBytes: number;
    };
  };
  devModeAudit?: {
    isUnpackedDev: boolean;
    phase: string;
    canOpenDmg: boolean;
    message: string;
    verifiedDmgExists: boolean;
    sourceDigestRegressionAudit: SourceDigestRegressionAudit;
  };
  errors: string[];
}

const PERSIST_CAGE_ID = 'e2e-persist-jp';
const PERSIST_KEYCHAIN_SECRET = 'TopSecretPersistPass_991';
const PERSIST_BOOKMARK_URL = 'https://github.com/QiuZekun/gulugulu-cage/releases';

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitForDom<T>(
  mainWindow: BrowserWindow,
  expression: string,
  predicate: (val: T) => boolean,
  timeoutMs = 10000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastVal: unknown;
  while (Date.now() < deadline) {
    lastVal = await mainWindow.webContents.executeJavaScript(expression, true);
    if (predicate(lastVal as T)) {
      return lastVal as T;
    }
    await sleep(40);
  }
  throw new Error(
    `DOM wait timeout (${timeoutMs}ms): ${expression} -> last=${JSON.stringify(lastVal)}`
  );
}

function resolveFeedBaseOrigin(feedUrl: string): string {
  const parsed = new URL(feedUrl);
  return `${parsed.protocol}//${parsed.host}`;
}

function runSourceDigestValidationRegressionChecks(
  errors: string[]
): SourceDigestRegressionAudit {
  const makeRawManifest = (archiveSha: string, sourceDigest?: unknown) => ({
    schemaVersion: 2,
    name: 'gulugulu-engine',
    imageVersion: '0.2.2',
    headless: true,
    architecture: 'arm64',
    kernelVersion: '6.6.74-arm64-16k',
    ...(sourceDigest !== undefined ? { sourceDigest } : {}),
    archive: {
      filename: 'gulugulu-engine-arm64.tar.zst',
      sizeBytes: 240000000,
      sha256: archiveSha,
      compression: 'zstd'
    },
    artifacts: {
      vmlinuz: {
        filename: 'vmlinuz',
        sizeBytes: 16000000,
        sha256: '1'.repeat(64)
      },
      initrd: {
        filename: 'initrd.img',
        sizeBytes: 8000000,
        sha256: '2'.repeat(64)
      },
      rootfs: {
        filename: 'rootfs.ext4',
        sizeBytes: 2147483648,
        sha256: '3'.repeat(64)
      }
    }
  });

  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);
  const malformedValues = [
    'unknown',
    'not-a-sha',
    '',
    '   ',
    'deadbeef',
    ` ${'c'.repeat(64)} `
  ];

  let malformedFallbackToArchiveSha256 = true;
  for (const bad of malformedValues) {
    if (normalizeValidSourceDigest(bad) !== undefined) {
      malformedFallbackToArchiveSha256 = false;
      errors.push(`Expected normalizeValidSourceDigest(${JSON.stringify(bad)}) === undefined`);
    }
    const parsedLocal = parseEngineManifest(makeRawManifest(shaA, bad));
    const parsedRemoteDiff = parseEngineManifest(makeRawManifest(shaB, bad));
    const parsedRemoteSame = parseEngineManifest(makeRawManifest(shaA, bad));
    if (parsedLocal.sourceDigest !== undefined || parsedRemoteDiff.sourceDigest !== undefined) {
      malformedFallbackToArchiveSha256 = false;
      errors.push(
        `parseEngineManifest failed to strip malformed sourceDigest=${JSON.stringify(bad)}`
      );
    }

    // 1a. Parsed manifests with identical malformed sourceDigest & different archive.sha256 -> MUST report update!
    const cmpParsed = AppUpdateService.compareEngineManifests(
      parsedLocal,
      parsedRemoteDiff
    );
    if (!cmpParsed.hasNewerEngine || cmpParsed.engineReason !== 'sha256-changed') {
      malformedFallbackToArchiveSha256 = false;
      errors.push(
        `P1-02 regression (parsed): sourceDigest=${JSON.stringify(bad)} with distinct archive.sha256 returned ${JSON.stringify(
          cmpParsed
        )}`
      );
    }

    // 1b. Unparsed in-memory summaries with identical malformed sourceDigest & different archive.sha256 -> MUST report update!
    const cmpRaw = AppUpdateService.compareEngineManifests(
      { ...parsedLocal, sourceDigest: bad },
      { ...parsedRemoteDiff, sourceDigest: bad }
    );
    if (!cmpRaw.hasNewerEngine || cmpRaw.engineReason !== 'sha256-changed') {
      malformedFallbackToArchiveSha256 = false;
      errors.push(
        `P1-02 regression (raw summary): sourceDigest=${JSON.stringify(bad)} with distinct archive.sha256 returned ${JSON.stringify(
          cmpRaw
        )}`
      );
    }

    // 1c. Same archive.sha256 fallback -> no update
    const cmpSameSha = AppUpdateService.compareEngineManifests(
      { ...parsedLocal, sourceDigest: bad },
      { ...parsedRemoteSame, sourceDigest: bad }
    );
    if (cmpSameSha.hasNewerEngine || cmpSameSha.engineReason !== 'none') {
      malformedFallbackToArchiveSha256 = false;
      errors.push(
        `P1-02 regression (same archive.sha256 fallback): sourceDigest=${JSON.stringify(
          bad
        )} returned ${JSON.stringify(cmpSameSha)}`
      );
    }
  }

  // 2. Same 0.2.2 + distinct archive.sha256 + identical valid 64-char hex sourceDigest (case-insensitive) -> hasNewerEngine === false
  const validHexUpper = 'A1B2C3D4'.repeat(8);
  const validHexLower = validHexUpper.toLowerCase();
  const validLocal = parseEngineManifest(makeRawManifest(shaA, validHexUpper));
  const validRemoteSameDigest = parseEngineManifest(
    makeRawManifest(shaB, validHexLower)
  );
  const cmpSameValidDigest = AppUpdateService.compareEngineManifests(
    validLocal,
    validRemoteSameDigest
  );
  const identicalValid64HexDeduplicated =
    validLocal.sourceDigest === validHexLower &&
    cmpSameValidDigest.hasNewerEngine === false &&
    cmpSameValidDigest.engineReason === 'none';
  if (!identicalValid64HexDeduplicated) {
    errors.push(
      `P1-02 regression: identical valid 64-char hex sourceDigest failed deduplication: ${JSON.stringify(
        cmpSameValidDigest
      )}`
    );
  }

  // 3. Same 0.2.2 + distinct archive.sha256 + distinct valid 64-char hex sourceDigest -> hasNewerEngine === true
  const validRemoteDiffDigest = parseEngineManifest(
    makeRawManifest(shaB, 'e5f60718'.repeat(8))
  );
  const cmpDiffValidDigest = AppUpdateService.compareEngineManifests(
    validLocal,
    validRemoteDiffDigest
  );
  const distinctValid64HexDetectedUpdate =
    cmpDiffValidDigest.hasNewerEngine === true &&
    cmpDiffValidDigest.engineReason === 'sha256-changed';
  if (!distinctValid64HexDetectedUpdate) {
    errors.push(
      `P1-02 regression: distinct valid 64-char hex sourceDigest failed update detection: ${JSON.stringify(
        cmpDiffValidDigest
      )}`
    );
  }

  return {
    malformedFallbackToArchiveSha256,
    testedMalformedValues: malformedValues,
    identicalValid64HexDeduplicated,
    distinctValid64HexDetectedUpdate
  };
}

function writeReportSync(
  outputPath: string | undefined,
  report: UpdaterVerificationReport
): void {
  if (!outputPath) {
    return;
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const tmp = `${outputPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, outputPath);
}

export async function runUpdaterVerification(params: {
  phase: UpdaterVerifyPhase;
  mainWindow: BrowserWindow;
  appUpdateService: AppUpdateService;
  onboardingService: EngineOnboardingService | null;
  getEngineClient: () => EngineHostClient | null;
  getBrowserManager: () => CageBrowserManager | null;
  profileStore: CageProfileStore | null;
  keychainStore: KeychainSecretStore | null;
  userDataDir: string;
  outputPath?: string;
}): Promise<{ report: UpdaterVerificationReport; awaitingExternalRelaunch: boolean }> {
  // Anti-hang hard watchdog inside verification runner
  const localWatchdog = setTimeout(() => {
    console.error('[verify-updater] Inner 150000ms hard watchdog expired; forcing app.exit(1)');
    app.exit(1);
  }, 150000);
  localWatchdog.unref();

  const {
    phase,
    mainWindow,
    appUpdateService,
    getEngineClient,
    getBrowserManager,
    profileStore,
    keychainStore,
    userDataDir,
    outputPath
  } = params;

  const errors: string[] = [];
  const appBundlePath = resolveCurrentAppBundlePath(process.execPath);
  const envFeedUrl = process.env.GULUGULU_UPDATE_FEED_URL?.trim() || '';

  const report: UpdaterVerificationReport = {
    ok: false,
    phase,
    pid: process.pid,
    isPackaged: app.isPackaged,
    appVersion: app.getVersion(),
    execPath: process.execPath,
    appBundlePath,
    timestamp: new Date().toISOString(),
    errors
  };

  try {
    if (!envFeedUrl) {
      throw new Error('Missing GULUGULU_UPDATE_FEED_URL for verify-updater');
    }
    const baseOrigin = resolveFeedBaseOrigin(envFeedUrl);

    // =========================================================================
    // Phase A: Dev-Mode Protection Audit (!app.isPackaged)
    // =========================================================================
    if (phase === 'dev-mode') {
      if (app.isPackaged) {
        errors.push('Expected !app.isPackaged in dev-mode updater check');
      }
      appUpdateService.updateSettings({
        customFeedUrl: `${baseOrigin}/api/releases/latest`
      });
      const checkSnap = await appUpdateService.checkForUpdates({ silent: false });
      if (!checkSnap.appUpdateAvailable || checkSnap.remoteAppVersion !== '1.0.1') {
        errors.push(
          `Dev-mode checkForUpdates failed: available=${checkSnap.appUpdateAvailable}, ver=${checkSnap.remoteAppVersion}`
        );
      }

      const installSnap = await appUpdateService.downloadAndInstallAppUpdate();
      const sourceDigestRegressionAudit =
        runSourceDigestValidationRegressionChecks(errors);
      const verifiedDmgExists = Boolean(
        installSnap.downloadedDmgPath && fs.existsSync(installSnap.downloadedDmgPath)
      );
      report.devModeAudit = {
        isUnpackedDev: !app.isPackaged,
        phase: installSnap.progress.phase,
        canOpenDmg: installSnap.canOpenDmg,
        message: installSnap.progress.message,
        verifiedDmgExists,
        sourceDigestRegressionAudit
      };

      if (
        installSnap.progress.phase !== 'ready-to-open-dmg' ||
        !installSnap.canOpenDmg ||
        !installSnap.progress.message.includes('源码开发模式') ||
        !verifiedDmgExists
      ) {
        errors.push(
          `Dev-mode protection failed: ${JSON.stringify(report.devModeAudit)}`
        );
      }

      report.ok = errors.length === 0;
      writeReportSync(outputPath, report);
      return { report, awaitingExternalRelaunch: false };
    }

    // =========================================================================
    // Phase B: Standalone Packaged 1.0.0 -> Tamper Check + Atomic Upgrade to 1.0.1
    // =========================================================================
    if (phase === 'upgrade') {
      if (!app.isPackaged) {
        errors.push('Expected app.isPackaged === true in standalone 1.0.0 upgrade phase');
      }
      if (app.getVersion() !== '1.0.0') {
        errors.push(`Expected starting app.getVersion() === '1.0.0', got '${app.getVersion()}'`);
      }
      if (!appBundlePath || !fs.existsSync(appBundlePath)) {
        errors.push(`Failed to resolve current .app bundle path: ${String(appBundlePath)}`);
      }

      // 1. Seed persistent userData (custom cage profile + Keychain password + custom bookmark)
      const manager = getBrowserManager();
      if (!manager || !profileStore || !keychainStore) {
        throw new Error('Workbench services not initialized before upgrade test');
      }

      await manager.createCageProfile({
        id: PERSIST_CAGE_ID,
        name: '日本持久化测试号',
        countryCode: 'JP',
        timezone: 'Asia/Tokyo',
        locale: 'ja-JP',
        proxy: {
          mode: 'single',
          protocol: 'socks5',
          host: '127.0.0.1',
          port: 19080,
          username: 'persist_user',
          password: PERSIST_KEYCHAIN_SECRET
        }
      });

      const storedSecretBefore = await keychainStore.getProxyPassword(PERSIST_CAGE_ID);
      if (storedSecretBefore !== PERSIST_KEYCHAIN_SECRET) {
        errors.push('Failed to persist test proxy password in isolated Keychain prior to upgrade');
      }

      const curBookmarks = manager.getBookmarks();
      manager.saveBookmarks([
        ...curBookmarks,
        {
          id: 'bm-updater-e2e',
          label: 'Updater E2E Docs',
          url: PERSIST_BOOKMARK_URL,
          icon: '🚀'
        }
      ]);

      // 2. Assertion 1: Tampered .dmg SHA-256 interception & immediate cleanup
      appUpdateService.updateSettings({
        customFeedUrl: `${baseOrigin}/api/releases/tampered`
      });
      const tamperedCheck = await appUpdateService.checkForUpdates({ silent: false });
      if (!tamperedCheck.appUpdateAvailable || tamperedCheck.remoteAppVersion !== '1.0.1') {
        errors.push('Failed to discover 1.0.1 release on tampered route');
      }

      const tamperedInstall = await appUpdateService.downloadAndInstallAppUpdate();
      const remainingAfterTamper = fs.existsSync(appUpdateService.updatesDir)
        ? fs
            .readdirSync(appUpdateService.updatesDir)
            .filter((f) => f.endsWith('.dmg') || f.endsWith('.part'))
        : [];

      const intercepted =
        tamperedInstall.progress.phase === 'error' &&
        tamperedInstall.progress.errorCode === 'DMG_SHA256_MISMATCH' &&
        remainingAfterTamper.length === 0;

      report.tamperCheck = {
        intercepted,
        errorCode: tamperedInstall.progress.errorCode,
        errorMessage: tamperedInstall.progress.error,
        remainingDmgOrPartFiles: remainingAfterTamper
      };

      if (!intercepted) {
        errors.push(
          `Tampered DMG SHA-256 interception failed: ${JSON.stringify(report.tamperCheck)}`
        );
      }

      // 3. Assertion 3a + Restrained UI Dot + Authentic 1.0.0 -> 1.0.1 In-Place Atomic Upgrade
      appUpdateService.updateSettings({
        customFeedUrl: `${baseOrigin}/api/releases/latest`
      });
      const validSilentCheck = await appUpdateService.checkForUpdates({ silent: true });

      // Wait for subtle emerald dot on top-right ⚙️ settings icon (zero modal!)
      const topbarUi = await waitForDom<{
        hasDot: boolean;
        title: string;
        popoverAutoOpened: boolean;
      }>(
        mainWindow,
        `(() => {
          const btn = document.querySelector('[data-testid="workbench-settings-btn"]');
          const dot = document.querySelector('[data-testid="topbar-update-dot"]');
          const pop = document.querySelector('[data-testid="workbench-settings-popover"]');
          return {
            hasDot: Boolean(dot),
            title: btn ? (btn.getAttribute('title') || '') : '',
            popoverAutoOpened: Boolean(pop && pop.classList.contains('is-open'))
          };
        })()`,
        (v) => v.hasDot && v.title.includes('1.0.1'),
        8000
      );

      if (topbarUi.popoverAutoOpened) {
        errors.push('Silent update check must NOT auto-open any intrusive modal/popover');
      }
      if (validSilentCheck.engineUpdateAvailable) {
        errors.push(
          'Engine update must NOT be flagged when remote manifest.json matches deployed engine!'
        );
      }

      // Open ⚙️ Settings popover via real UI click and inspect Software Update section
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
        true
      );
      const settingsDom = await waitForDom<{
        hasSection: boolean;
        hasInstallBtn: boolean;
        notes: string;
      }>(
        mainWindow,
        `(() => {
          const sec = document.querySelector('[data-testid="settings-updater-section"]');
          const btn = document.querySelector('[data-testid="updater-install-app-btn"]');
          const notes = document.querySelector('[data-testid="updater-release-notes"]');
          return {
            hasSection: Boolean(sec),
            hasInstallBtn: Boolean(btn),
            notes: notes ? (notes.textContent || '').trim() : ''
          };
        })()`,
        (v) => v.hasSection && v.hasInstallBtn,
        8000
      );

      if (errors.length > 0) {
        report.ok = false;
        writeReportSync(outputPath, report);
        return { report, awaitingExternalRelaunch: false };
      }

      // Reset customFeedUrl to '' so the relaunched 1.0.1 reads GULUGULU_UPDATE_FEED_URL cleanly (or keeps latest)
      const upgradeSnap = await mainWindow.webContents.executeJavaScript(
        `window.gulugulu.updaterDownloadAndInstallApp()`,
        true
      );

      const restartingTriggered =
        Boolean(upgradeSnap) &&
        typeof upgradeSnap === 'object' &&
        (upgradeSnap as { progress?: { phase?: string } }).progress?.phase ===
          'restarting';

      report.uiAndAppOnlyCheck = {
        appUpdateAvailable: validSilentCheck.appUpdateAvailable,
        remoteAppVersion: validSilentCheck.remoteAppVersion,
        engineUpdateAvailableOnAppOnlyBump: validSilentCheck.engineUpdateAvailable,
        topbarDotRendered: topbarUi.hasDot,
        topbarSettingsTitle: topbarUi.title,
        settingsSectionRendered: settingsDom.hasSection,
        installButtonRendered: settingsDom.hasInstallBtn,
        releaseNotesText: settingsDom.notes,
        restartingTriggered
      };

      if (!restartingTriggered) {
        errors.push(
          `Expected downloadAndInstallAppUpdate to reach 'restarting' phase, got: ${JSON.stringify(
            upgradeSnap
          )}`
        );
      }

      report.ok = errors.length === 0;
      writeReportSync(outputPath, report);
      return { report, awaitingExternalRelaunch: restartingTriggered && report.ok };
    }

    // =========================================================================
    // Phase C: Post-Relaunch Verification inside Upgraded 1.0.1 Standalone .app
    // =========================================================================
    const upgradedTo101 = app.isPackaged && app.getVersion() === '1.0.1';
    if (!upgradedTo101) {
      errors.push(
        `Expected relaunched standalone .app version '1.0.1' (isPackaged=true), got version='${app.getVersion()}', isPackaged=${app.isPackaged}`
      );
    }

    const parentDir = appBundlePath ? path.dirname(appBundlePath) : '/tmp/gulu-updater-e2e';
    const leftoverStagingOrBackupBundles = fs.existsSync(parentDir)
      ? fs
          .readdirSync(parentDir)
          .filter(
            (name) =>
              name.startsWith('.GuluguluCage.update-') ||
              name.startsWith('.GuluguluCage.backup-')
          )
      : [];
    if (leftoverStagingOrBackupBundles.length > 0) {
      errors.push(
        `Leftover staging/backup .app directories found: ${JSON.stringify(
          leftoverStagingOrBackupBundles
        )}`
      );
    }

    const leftoverUpdateDmgFiles = fs.existsSync(appUpdateService.updatesDir)
      ? fs
          .readdirSync(appUpdateService.updatesDir)
          .filter((name) => name.endsWith('.dmg') || name.endsWith('.part'))
      : [];
    if (leftoverUpdateDmgFiles.length > 0) {
      errors.push(
        `Leftover temporary DMG files found in updates dir: ${JSON.stringify(
          leftoverUpdateDmgFiles
        )}`
      );
    }

    // Verify 100% lossless preservation of userData cage profiles, Keychain secret, bookmarks & engine
    const profiles = profileStore ? profileStore.listProfiles() : [];
    const persistedCage = profiles.find((p) => p.id === PERSIST_CAGE_ID);
    const persistedCageFound = Boolean(
      persistedCage &&
        persistedCage.countryCode === 'JP' &&
        persistedCage.timezone === 'Asia/Tokyo'
    );
    if (!persistedCageFound) {
      errors.push('Persisted cage profile e2e-persist-jp was lost across 1.0.0 -> 1.0.1 upgrade');
    }

    const secretAfter = keychainStore
      ? await keychainStore.getProxyPassword(PERSIST_CAGE_ID)
      : null;
    const persistedKeychainSecretMatched = secretAfter === PERSIST_KEYCHAIN_SECRET;
    if (!persistedKeychainSecretMatched) {
      errors.push('Persisted Keychain proxy password did not match after 1.0.0 -> 1.0.1 upgrade');
    }

    const manager = getBrowserManager();
    const bookmarksAfter = manager ? manager.getBookmarks() : [];
    const persistedCustomBookmarkFound = bookmarksAfter.some(
      (b) => b.url === PERSIST_BOOKMARK_URL
    );
    if (!persistedCustomBookmarkFound) {
      errors.push('Persisted custom bookmark was lost across 1.0.0 -> 1.0.1 upgrade');
    }

    const userEngineDir = path.join(userDataDir, 'engine');
    const engineCheck = await verifyEngineDirectoryIntegrity(userEngineDir);
    if (!engineCheck.ok) {
      errors.push(`Persisted <userData>/engine integrity check failed: ${engineCheck.error}`);
    }

    const engineClient = getEngineClient();
    const vmStatusBoot = engineClient ? await engineClient.getStatus(true) : null;
    const vmRunningOnBoot = Boolean(vmStatusBoot?.vm_running);
    if (!vmRunningOnBoot) {
      errors.push('Headless micro-VM failed to boot cleanly in upgraded 1.0.1 .app');
    }

    // Verify checking /api/releases/latest in 1.0.1 reports up-to-date
    appUpdateService.updateSettings({
      customFeedUrl: `${baseOrigin}/api/releases/latest`
    });
    const upToDateSnap = await appUpdateService.checkForUpdates({ silent: false });
    const upToDateAfterUpgrade =
      !upToDateSnap.appUpdateAvailable &&
      !upToDateSnap.engineUpdateAvailable &&
      upToDateSnap.progress.phase === 'up-to-date';
    if (!upToDateAfterUpgrade) {
      errors.push(
        `Expected 1.0.1 to report up-to-date against 1.0.1 feed, got: ${JSON.stringify(
          upToDateSnap
        )}`
      );
    }

    await sleep(120);
    const topbarDotClearedWhenUpToDate = !(await mainWindow.webContents.executeJavaScript(
      `Boolean(document.querySelector('[data-testid="topbar-update-dot"]'))`,
      true
    ));
    if (!topbarDotClearedWhenUpToDate) {
      errors.push('Topbar update dot remained visible even when app & engine are up-to-date');
    }

    // Assertion 3b: Same-version sourceDigest anti-false-positive guard + P1-02 malformed sourceDigest fallback + genuine rebuild SHA-256 detection (when App is already 1.0.1)
    const sourceDigestRegressionAudit =
      runSourceDigestValidationRegressionChecks(errors);

    appUpdateService.updateSettings({
      customFeedUrl: `${baseOrigin}/api/releases/engine-sha-changed`
    });
    const localManifestFile = path.join(userEngineDir, 'manifest.json');
    const origLocalManifestRaw = fs.readFileSync(localManifestFile, 'utf8');
    const origLocalManifestObj = JSON.parse(origLocalManifestRaw) as Record<string, unknown>;
    const hasValidSourceDigest = Boolean(
      normalizeValidSourceDigest(origLocalManifestObj.sourceDigest)
    );

    if (hasValidSourceDigest) {
      // Same imageVersion + identical valid 64-char hex sourceDigest MUST suppress archive timestamp SHA-256 drift
      const sameSourceDigestSnap = await appUpdateService.checkForUpdates({ silent: false });
      if (sameSourceDigestSnap.engineUpdateAvailable) {
        errors.push(
          `Same-version identical sourceDigest unexpectedly triggered engine update: ${JSON.stringify({
            engAvail: sameSourceDigestSnap.engineUpdateAvailable,
            reason: sameSourceDigestSnap.engineUpdateReason
          })}`
        );
      }
    }

    // Live HTTP end-to-end verification for malformed sourceDigest values ("unknown", "not-a-sha", ""):
    // When both local and remote manifests are 0.2.2 with distinct archive.sha256 and identical malformed sourceDigest,
    // checkForUpdates MUST fall back to archive.sha256 and report engineUpdateAvailable === true!
    let liveHttpMalformedFallbackVerified = true;
    try {
      for (const badVal of ['unknown', 'not-a-sha', '']) {
        const badLocalObj = {
          ...origLocalManifestObj,
          imageVersion: '0.2.2',
          sourceDigest: badVal
        };
        fs.writeFileSync(
          localManifestFile,
          JSON.stringify(badLocalObj, null, 2) + '\n',
          'utf8'
        );
        appUpdateService.updateSettings({
          customFeedUrl: `${baseOrigin}/api/releases/engine-malformed-digest?digest=${encodeURIComponent(
            badVal
          )}`
        });
        const badSnap = await appUpdateService.checkForUpdates({ silent: false });
        if (
          !badSnap.engineUpdateAvailable ||
          badSnap.engineUpdateReason !== 'sha256-changed'
        ) {
          liveHttpMalformedFallbackVerified = false;
          errors.push(
            `P1-02 live HTTP checkForUpdates failed for malformed sourceDigest=${JSON.stringify(
              badVal
            )}: ${JSON.stringify({
              engAvail: badSnap.engineUpdateAvailable,
              reason: badSnap.engineUpdateReason
            })}`
          );
        }
      }
    } finally {
      fs.writeFileSync(localManifestFile, origLocalManifestRaw, 'utf8');
      appUpdateService.updateSettings({
        customFeedUrl: `${baseOrigin}/api/releases/engine-sha-changed`
      });
      appUpdateService.syncWithDeployedEngineManifest({ emit: false });
    }
    sourceDigestRegressionAudit.liveHttpMalformedFallbackVerified =
      liveHttpMalformedFallbackVerified;

    let shaChangedSnap = await (async () => {
      if (!hasValidSourceDigest) {
        return appUpdateService.checkForUpdates({ silent: false });
      }
      try {
        const curDigest = normalizeValidSourceDigest(origLocalManifestObj.sourceDigest)!;
        const mutatedManifestObj = {
          ...origLocalManifestObj,
          sourceDigest: `${curDigest[0] === 'a' ? 'b' : 'a'}${curDigest.slice(1)}`
        };
        fs.writeFileSync(
          localManifestFile,
          JSON.stringify(mutatedManifestObj, null, 2) + '\n',
          'utf8'
        );
        return await appUpdateService.checkForUpdates({ silent: false });
      } finally {
        fs.writeFileSync(localManifestFile, origLocalManifestRaw, 'utf8');
        appUpdateService.syncWithDeployedEngineManifest({ emit: false });
      }
    })();

    const engineShaChangedDetected =
      !shaChangedSnap.appUpdateAvailable &&
      shaChangedSnap.engineUpdateAvailable &&
      shaChangedSnap.engineUpdateReason === 'sha256-changed';
    if (!engineShaChangedDetected) {
      errors.push(
        `Engine SHA-256 change detection failed: ${JSON.stringify({
          appAvail: shaChangedSnap.appUpdateAvailable,
          engAvail: shaChangedSnap.engineUpdateAvailable,
          reason: shaChangedSnap.engineUpdateReason
        })}`
      );
    }

    // Assertion 3c: Independent Engine Version Bump (dynamic patch increment from manifest.json, e.g. 0.2.2 -> 0.2.3),
    // Cross-Origin / Signed-Blob 302 Redirect (/releases/latest/download/manifest.json -> /cdn-blob/random-uuid-12345?sig=abc),
    // HTTP 206 Range Resume on /releases/latest/download/gulugulu-engine-arm64.tar.zst,
    // 4/4 SHA-256 Verification & Live Headless VM Hot Reboot!
    const baseEngineVersion = (engineCheck.manifest?.imageVersion || '0.2.2').trim().replace(/^v/i, '');
    const expectedBumpedEngineVersion = (() => {
      const segs = baseEngineVersion.split('.');
      if (segs.length >= 3 && /^\d+$/.test(segs[2])) {
        return `${segs[0]}.${segs[1]}.${Number(segs[2]) + 1}`;
      }
      return `${baseEngineVersion}.1`;
    })();

    appUpdateService.updateSettings({
      customFeedUrl: `${baseOrigin}/api/releases/engine-bump`
    });
    const engBumpSnap = await appUpdateService.checkForUpdates({ silent: false });
    const expectedRedirectManifestUrl = `${baseOrigin}/releases/latest/download/manifest.json`;
    const engineVersionBumpDetected =
      !engBumpSnap.appUpdateAvailable &&
      engBumpSnap.engineUpdateAvailable &&
      engBumpSnap.engineUpdateReason === 'version-bump' &&
      engBumpSnap.remoteEngineVersion === expectedBumpedEngineVersion &&
      engBumpSnap.remoteEngineManifestUrl === expectedRedirectManifestUrl;
    if (!engineVersionBumpDetected) {
      errors.push(
        `Engine version bump detection failed (expected ${baseEngineVersion} -> ${expectedBumpedEngineVersion}): ${JSON.stringify({
          appAvail: engBumpSnap.appUpdateAvailable,
          engAvail: engBumpSnap.engineUpdateAvailable,
          reason: engBumpSnap.engineUpdateReason,
          remoteVer: engBumpSnap.remoteEngineVersion,
          manifestUrl: engBumpSnap.remoteEngineManifestUrl
        })}`
      );
    }

    // Attempt #1: Server simulates 25% TCP drop so partial .part is preserved for HTTP 206 Range resume
    const interruptedEngineSnap = await appUpdateService.installEngineUpdate();
    const expectedEnginePartPath = path.join(
      userDataDir,
      'engine-staging',
      'gulugulu-engine-arm64.tar.zst.part'
    );
    const resumedFromPartBytes = fs.existsSync(expectedEnginePartPath)
      ? fs.statSync(expectedEnginePartPath).size
      : 0;
    if (interruptedEngineSnap.progress.phase !== 'error' || resumedFromPartBytes <= 0) {
      errors.push(
        `Expected resumable .part after 25% disconnect during engine hot update (partBytes=${resumedFromPartBytes}, progress=${JSON.stringify(
          interruptedEngineSnap.progress
        )})`
      );
    }

    // Attempt #2: Resumes via HTTP 206 Range against /releases/latest/download/gulugulu-engine-arm64.tar.zst!
    const afterEngineInstall = await appUpdateService.installEngineUpdate();
    const upgradedEngineCheck = await verifyEngineDirectoryIntegrity(userEngineDir);
    const allFourSha256VerifiedAfterUpgrade =
      upgradedEngineCheck.ok &&
      upgradedEngineCheck.manifest?.imageVersion === expectedBumpedEngineVersion;
    const engineHotUpgradedTo021 =
      !afterEngineInstall.engineUpdateAvailable &&
      afterEngineInstall.currentEngineVersion === expectedBumpedEngineVersion &&
      allFourSha256VerifiedAfterUpgrade;
    const vmStatusAfterHotUpgrade = engineClient
      ? await engineClient.getStatus(true)
      : null;
    const vmRunningAfterEngineHotUpgrade = Boolean(
      vmStatusAfterHotUpgrade?.vm_running &&
        vmStatusAfterHotUpgrade?.guest_status?.built_image_version ===
          expectedBumpedEngineVersion
    );

    if (!engineHotUpgradedTo021 || !vmRunningAfterEngineHotUpgrade) {
      errors.push(
        `Engine hot upgrade to ${expectedBumpedEngineVersion} failed: curVer=${afterEngineInstall.currentEngineVersion}, engAvail=${afterEngineInstall.engineUpdateAvailable}, sha4of4=${allFourSha256VerifiedAfterUpgrade}, vmRunning=${vmRunningAfterEngineHotUpgrade}, progress=${JSON.stringify(
          afterEngineInstall.progress
        )}`
      );
    }

    const metricsAc = new AbortController();
    const { bodyText: rawServerMetrics } = await fetchTextWithRedirects(
      `${baseOrigin}/api/test-metrics`,
      metricsAc.signal,
      'application/json'
    );
    const parsedMetrics = JSON.parse(rawServerMetrics) as {
      manifest_302_hits: number;
      cdn_manifest_blob_hits: number;
      release_archive_hits: number;
      release_archive_range_headers: string[];
      cdn_archive_206_hits: number;
      forbidden_cdn_archive_requests: string[];
    };

    const githubRedirect302Audit = {
      manifest302Hits: parsedMetrics.manifest_302_hits,
      cdnManifestBlobHits: parsedMetrics.cdn_manifest_blob_hits,
      releaseArchiveHits: parsedMetrics.release_archive_hits,
      releaseArchiveRangeHeaders: parsedMetrics.release_archive_range_headers,
      cdnArchive206Hits: parsedMetrics.cdn_archive_206_hits,
      forbiddenCdnArchiveRequests: parsedMetrics.forbidden_cdn_archive_requests,
      resumedFromPartBytes
    };

    if (
      githubRedirect302Audit.manifest302Hits < 2 ||
      githubRedirect302Audit.cdnManifestBlobHits < 2
    ) {
      errors.push(
        `Expected /releases/latest/download/manifest.json -> 302 -> /cdn-blob/random-uuid-12345?sig=abc hits >= 2, got ${JSON.stringify(
          githubRedirect302Audit
        )}`
      );
    }
    if (githubRedirect302Audit.forbiddenCdnArchiveRequests.length > 0) {
      errors.push(
        `Regression: Updater engine downloader requested forbidden /cdn-blob/gulugulu-engine-arm64.tar.zst: ${JSON.stringify(
          githubRedirect302Audit.forbiddenCdnArchiveRequests
        )}`
      );
    }
    if (
      githubRedirect302Audit.releaseArchiveHits < 2 ||
      githubRedirect302Audit.releaseArchiveRangeHeaders.length < 1 ||
      !githubRedirect302Audit.releaseArchiveRangeHeaders[0].startsWith(
        `bytes=${resumedFromPartBytes}-`
      ) ||
      githubRedirect302Audit.cdnArchive206Hits < 1
    ) {
      errors.push(
        `Expected HTTP 206 Range request routed to /releases/latest/download/gulugulu-engine-arm64.tar.zst from byte ${resumedFromPartBytes}, got ${JSON.stringify(
          githubRedirect302Audit
        )}`
      );
    }

    report.postRelaunchAudit = {
      upgradedTo101,
      leftoverStagingOrBackupBundles,
      leftoverUpdateDmgFiles,
      persistedCageFound,
      persistedKeychainSecretMatched,
      persistedCustomBookmarkFound,
      engineIntegrityOk: engineCheck.ok,
      vmRunningOnBoot,
      upToDateAfterUpgrade,
      topbarDotClearedWhenUpToDate,
      engineShaChangedDetected,
      sourceDigestRegressionAudit,
      engineVersionBumpDetected,
      engineHotUpgradedTo021,
      allFourSha256VerifiedAfterUpgrade,
      vmRunningAfterEngineHotUpgrade,
      githubRedirect302Audit
    };

    report.ok = errors.length === 0;
    writeReportSync(outputPath, report);
    return { report, awaitingExternalRelaunch: false };
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
    report.ok = false;
    writeReportSync(outputPath, report);
    return { report, awaitingExternalRelaunch: false };
  }
}
