import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  powerMonitor
} from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_WORKBENCH_LAYOUT_STATE,
  isThemePreference,
  PRESET_BOOKMARKS,
  sanitizeBookmarksList,
  sanitizeWorkbenchLayoutState,
  type AiCliToolId,
  type AppUpdaterCheckOptions,
  type AppUpdaterSettingsPatch,
  type BookmarkPreset,
  type CageContextAction,
  type CageId,
  type CageReconnectInput,
  type CageSyncExportFileInput,
  type CageSyncExportFileResult,
  type CageSyncImportFileInput,
  type CageSyncImportFileResult,
  type CageSyncPullInput,
  type CageSyncPushInput,
  type CageSyncSettingsPatch,
  type CageSyncStatusSnapshot,
  type CreateCageProfileInput,
  type CreatePtySessionInput,
  type DraftProxyProbeInput,
  type EnginePowerEventKind,
  type EngineManifestSummary,
  type EngineReclaimMemoryResult,
  type OnboardingCompleteInput,
  type OnboardingCompleteResult,
  type OnboardingOfflineImportInput,
  type OnboardingPickedOfflineSource,
  type OnboardingStartDownloadInput,
  type PasskeyAssistantCloseResult,
  type PasskeyAssistantLaunchInput,
  type PasskeyAssistantLaunchResult,
  type PasskeyAssistantSyncResult,
  type ProxyLatencyTestInput,
  type ProxyPoolImportDiscoveredInput,
  type ProxyPoolImportFileInput,
  type ProxyPoolImportLinksInput,
  type ProxyPoolImportResult,
  type ProxyPoolImportUrlInput,
  type ThemePreference,
  type UnsavedBeforeQuitAckPayload,
  type UnsavedBeforeQuitResponsePayload,
  type UpdateCageProfileInput,
  type ViewportBounds,
  type WorkbenchLayoutState,
  type WorkbenchStateSnapshot,
  type WorkspaceFsCreateInput,
  type WorkspaceFsDeleteInput,
  type WorkspaceFsListDirInput,
  type WorkspaceFsReadFileInput,
  type WorkspaceFsRenameInput,
  type WorkspaceFsRevealInput,
  type WorkspaceFsWriteFileInput,
  type WorkspaceMountInput,
  type WorkspaceTreeContextAction,
  type WorkspaceTreeContextMenuInput
} from '../shared/types';
import { REGION_PRESETS } from '../shared/regionPresets';
import { CageBrowserManager } from './cageBrowserManager';
import { CageSyncService } from './cageSyncService';
import {
  CageProfileStore,
  sanitizeSuggestedMountName,
  validateAndCanonicalizeWorkspaceHostPath
} from './cageProfileStore';
import {
  assertGuestPersistentDataDiskMounted,
  EngineHostClient,
  HEADLESS_IDLE_BALLOON_TARGET_MB,
  type EngineStatusSnapshot
} from './engineHostClient';
import {
  EngineOnboardingService,
  isEnginePersistentDataDiskVersionSupported,
  MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION,
  parseEngineManifest
} from './engineOnboardingService';
import { AppUpdateService } from './appUpdateService';
import { KeychainSecretStore } from './keychainSecretStore';
import { ManagedMihomoService } from './managedMihomoService';
import { ProxyClientScanner } from './proxyClientScanner';
import { ProxyNodePoolService } from './proxyNodePoolService';
import { runStep13Verification } from './verifyStep13';
import { runStep14Verification } from './verifyStep14';
import { runStep15Verification } from './verifyStep15';
import { runStep22ElectronVerification } from './verifyStep22Electron';
import { runStep23ElectronVerification } from './verifyStep23Electron';
import { runStep24ElectronVerification } from './verifyStep24Electron';
import { runStep25Verification } from './verifyStep25';
import {
  runStep31Verification,
  type Step31VerifyPhase
} from './verifyStep31';
import { runStep32Verification } from './verifyStep32';
import { runStep33Verification } from './verifyStep33';
import {
  runStep41Verification,
  type Step41VerifyPhase
} from './verifyStep41';
import { runStep42Verification } from './verifyStep42';
import { runStep43Verification } from './verifyStep43';
import { runStep43ChainVerification } from './verifyStep43Chain';
import { runFingerprintIsolationVerification } from './verifyFingerprintIsolation';
import { runStep44Verification, type Step44VerifyPhase } from './verifyStep44';
import { runUpdaterVerification } from './verifyUpdater';
import { runLiveGithubReleaseSmokeTest } from './verifyLiveGithubSmoke';
import { runStep51Verification } from './verifyStep51';
import { runStep52Verification } from './verifyStep52';
import { runStep61Verification } from './verifyStep61';
import { runStep62Verification } from './verifyStep62';
import { runStep625Verification } from './verifyStep625';
import {
  runStep626Verification,
  type Step626VerifyPhase
} from './verifyStep626';
import { runStep627Verification } from './verifyStep627';
import { runStep632Verification } from './verifyStep632';

interface CliOptions {
  liveMode: boolean;
  verifyStep13: boolean;
  verifyStep14: boolean;
  verifyStep15: boolean;
  verifyStep22Electron: boolean;
  verifyStep23Electron: boolean;
  verifyStep24: boolean;
  verifyStep25: boolean;
  verifyStep31: boolean;
  verifyStep32: boolean;
  verifyStep33: boolean;
  verifyStep41: boolean;
  verifyStep42: boolean;
  verifyStep43: boolean;
  verifyStep43Chain: boolean;
  verifyFingerprint: boolean;
  verifyStep44: boolean;
  verifyUpdater: boolean;
  verifyLiveGithubSmoke: boolean;
  verifyStep51: boolean;
  verifyStep52: boolean;
  verifyStep61: boolean;
  verifyStep62: boolean;
  verifyStep625: boolean;
  verifyStep626: boolean;
  verifyStep627: boolean;
  verifyStep632: boolean;
  verifyStep626Phase: Step626VerifyPhase;
  verifyUpdaterPhase: 'upgrade' | 'post-relaunch' | 'dev-mode';
  verifyPostRelaunchOutput?: string;
  screenshotDir?: string;
  healthCheckIntervalMs?: number;
  verifyPhase: Step31VerifyPhase;
  verifyStep41Phase: Step41VerifyPhase;
  verifyStep44Phase: Step44VerifyPhase;
  verifyExpectedLayout?: string;
  verifyOutput?: string;
  repoRoot: string;
  hasExplicitRepoRoot: boolean;
  explicitEngineDir?: string;
  explicitEngineHostBin?: string;
  simulateFreshInstall: boolean;
  forceOnboarding: boolean;
  customUserDataDir?: string;
  ephemeralUserDataDir?: string;
  isolatedKeychainPath?: string;
  ephemeralKeychainOwned: boolean;
  keychainServiceName: string;
}

function parseCliOptions(argv: string[]): CliOptions {
  let liveMode = false;
  let verifyStep13 = false;
  let verifyStep14 = false;
  let verifyStep15 = false;
  let verifyStep22Electron = false;
  let verifyStep23Electron = false;
  let verifyStep24 = false;
  let verifyStep25 = false;
  let verifyStep31 = false;
  let verifyStep32 = false;
  let verifyStep33 = false;
  let verifyStep41 = false;
  let verifyStep42 = false;
  let verifyStep43 = false;
  let verifyStep43Chain = false;
  let verifyFingerprint = false;
  let verifyStep44 = false;
  let verifyUpdater = false;
  let verifyLiveGithubSmoke = false;
  let verifyStep51 = false;
  let verifyStep52 = false;
  let verifyStep61 = false;
  let verifyStep62 = false;
  let verifyStep625 = false;
  let verifyStep626 = false;
  let verifyStep627 = false;
  let verifyStep632 = false;
  let verifyStep626Phase: Step626VerifyPhase = 'pass1';
  let verifyUpdaterPhase: 'upgrade' | 'post-relaunch' | 'dev-mode' = 'upgrade';
  let verifyPostRelaunchOutput: string | undefined;
  let screenshotDir: string | undefined;
  let healthCheckIntervalMs: number | undefined;
  let verifyPhase: Step31VerifyPhase = 'single';
  let verifyStep41Phase: Step41VerifyPhase = 'single';
  let verifyStep44Phase: Step44VerifyPhase = 'red-blue';
  let verifyExpectedLayout: string | undefined;
  let verifyOutput: string | undefined;
  let explicitEngineDir: string | undefined;
  let explicitEngineHostBin: string | undefined;
  let simulateFreshInstall = false;
  let forceOnboarding = false;
  let customUserDataDir: string | undefined;
  let explicitKeychainPath: string | undefined;
  let repoRoot = path.resolve(__dirname, '../../..');
  let hasExplicitRepoRoot = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--live') {
      liveMode = true;
    } else if (arg === '--verify-step-1.3') {
      verifyStep13 = true;
    } else if (arg === '--verify-step-1.4') {
      verifyStep14 = true;
    } else if (arg === '--verify-step-1.5') {
      verifyStep15 = true;
    } else if (arg === '--verify-step-2.2-electron') {
      verifyStep22Electron = true;
    } else if (arg === '--verify-step-2.3-electron') {
      verifyStep23Electron = true;
    } else if (arg === '--verify-step-2.4' || arg === '--verify-step-2.4-electron') {
      verifyStep24 = true;
    } else if (arg === '--verify-step-2.5' || arg === '--verify-step-2.5-electron') {
      verifyStep25 = true;
    } else if (arg === '--verify-step-3.1' || arg === '--verify-step-3.1-electron') {
      verifyStep31 = true;
    } else if (arg === '--verify-step-3.2' || arg === '--verify-step-3.2-electron') {
      verifyStep32 = true;
    } else if (arg === '--verify-step-3.3' || arg === '--verify-step-3.3-electron') {
      verifyStep33 = true;
    } else if (arg === '--verify-step-4.1' || arg === '--verify-step-4.1-electron') {
      verifyStep41 = true;
    } else if (arg === '--verify-step-4.2' || arg === '--verify-step-4.2-electron') {
      verifyStep42 = true;
    } else if (arg === '--verify-step-4.3' || arg === '--verify-step-4.3-electron') {
      verifyStep43 = true;
    } else if (arg === '--verify-step-4.3-chain') {
      verifyStep43Chain = true;
    } else if (arg === '--verify-fingerprint' || arg === '--verify-step-4.3b') {
      verifyFingerprint = true;
    } else if (arg === '--verify-step-4.4' || arg === '--verify-step-4.4-electron') {
      verifyStep44 = true;
    } else if (arg === '--verify-updater') {
      verifyUpdater = true;
    } else if (arg === '--verify-live-github-smoke') {
      verifyLiveGithubSmoke = true;
    } else if (arg === '--verify-step-5.1' || arg === '--verify-step-5.1-electron') {
      verifyStep51 = true;
    } else if (arg === '--verify-step-5.2' || arg === '--verify-step-5.2-electron') {
      verifyStep52 = true;
    } else if (arg === '--verify-step-6.1' || arg === '--verify-step-6.1-electron') {
      verifyStep61 = true;
    } else if (arg === '--verify-step-6.2' || arg === '--verify-step-6.2-electron') {
      verifyStep62 = true;
    } else if (arg === '--verify-step-6.2.5' || arg === '--verify-step-6.2.5-electron') {
      verifyStep625 = true;
    } else if (arg === '--verify-step-6.2.6' || arg === '--verify-step-6.2.6-electron') {
      verifyStep626 = true;
    } else if (arg === '--verify-step-6.2.7' || arg === '--verify-step-6.2.7-electron') {
      verifyStep627 = true;
    } else if (arg === '--verify-step-6.3.2' || arg === '--verify-step-6.3.2-electron') {
      verifyStep632 = true;
    } else if (arg === '--verify-post-relaunch-output' && i + 1 < argv.length) {
      verifyPostRelaunchOutput = path.resolve(argv[++i]);
    } else if (arg.startsWith('--verify-post-relaunch-output=')) {
      verifyPostRelaunchOutput = path.resolve(
        arg.slice('--verify-post-relaunch-output='.length)
      );
    } else if (arg === '--screenshot-dir' && i + 1 < argv.length) {
      screenshotDir = path.resolve(argv[++i]);
    } else if (arg.startsWith('--screenshot-dir=')) {
      screenshotDir = path.resolve(arg.slice('--screenshot-dir='.length));
    } else if (arg === '--health-interval-ms' && i + 1 < argv.length) {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed > 0) {
        healthCheckIntervalMs = Math.round(parsed);
      }
    } else if (arg.startsWith('--health-interval-ms=')) {
      const parsed = Number(arg.slice('--health-interval-ms='.length));
      if (Number.isFinite(parsed) && parsed > 0) {
        healthCheckIntervalMs = Math.round(parsed);
      }
    } else if (arg === '--simulate-fresh-install') {
      simulateFreshInstall = true;
    } else if (arg === '--force-onboarding') {
      forceOnboarding = true;
    } else if (arg === '--engine-dir' && i + 1 < argv.length) {
      explicitEngineDir = path.resolve(argv[++i]);
    } else if (arg.startsWith('--engine-dir=')) {
      explicitEngineDir = path.resolve(arg.slice('--engine-dir='.length));
    } else if (arg === '--engine-host-bin' && i + 1 < argv.length) {
      explicitEngineHostBin = path.resolve(argv[++i]);
    } else if (arg.startsWith('--engine-host-bin=')) {
      explicitEngineHostBin = path.resolve(arg.slice('--engine-host-bin='.length));
    } else if (arg === '--verify-phase' && i + 1 < argv.length) {
      const p = argv[++i];
      if (p === 'pass1' || p === 'pass2' || p === 'single') {
        verifyPhase = p;
      }
      if (
        p === 'pass1' ||
        p === 'pass2' ||
        p === 'pool-chain' ||
        p === 'legacy-upgrade' ||
        p === 'single'
      ) {
        verifyStep41Phase = p;
      }
      if (p === 'red-blue' || p === 'standalone-smoke') {
        verifyStep44Phase = p;
      }
      if (p === 'upgrade' || p === 'post-relaunch' || p === 'dev-mode') {
        verifyUpdaterPhase = p;
      }
      if (p === 'pass1' || p === 'pass2' || p === 'onboarding') {
        verifyStep626Phase = p;
      }
    } else if (arg.startsWith('--verify-phase=')) {
      const p = arg.slice('--verify-phase='.length);
      if (p === 'pass1' || p === 'pass2' || p === 'single') {
        verifyPhase = p;
      }
      if (
        p === 'pass1' ||
        p === 'pass2' ||
        p === 'pool-chain' ||
        p === 'legacy-upgrade' ||
        p === 'single'
      ) {
        verifyStep41Phase = p;
      }
      if (p === 'red-blue' || p === 'standalone-smoke') {
        verifyStep44Phase = p;
      }
      if (p === 'upgrade' || p === 'post-relaunch' || p === 'dev-mode') {
        verifyUpdaterPhase = p;
      }
      if (p === 'pass1' || p === 'pass2' || p === 'onboarding') {
        verifyStep626Phase = p;
      }
    } else if (arg === '--verify-expected-layout' && i + 1 < argv.length) {
      verifyExpectedLayout = path.resolve(argv[++i]);
    } else if (arg.startsWith('--verify-expected-layout=')) {
      verifyExpectedLayout = path.resolve(arg.slice('--verify-expected-layout='.length));
    } else if (arg === '--verify-output' && i + 1 < argv.length) {
      verifyOutput = argv[++i];
    } else if (arg.startsWith('--verify-output=')) {
      verifyOutput = arg.slice('--verify-output='.length);
    } else if (arg === '--repo-root' && i + 1 < argv.length) {
      repoRoot = path.resolve(argv[++i]);
      hasExplicitRepoRoot = true;
    } else if (arg.startsWith('--repo-root=')) {
      repoRoot = path.resolve(arg.slice('--repo-root='.length));
      hasExplicitRepoRoot = true;
    } else if (arg === '--user-data-dir' && i + 1 < argv.length) {
      customUserDataDir = path.resolve(argv[++i]);
    } else if (arg.startsWith('--user-data-dir=')) {
      customUserDataDir = path.resolve(arg.slice('--user-data-dir='.length));
    } else if (arg === '--keychain-path' && i + 1 < argv.length) {
      explicitKeychainPath = path.resolve(argv[++i]);
    } else if (arg.startsWith('--keychain-path=')) {
      explicitKeychainPath = path.resolve(arg.slice('--keychain-path='.length));
    }
  }

  if (!explicitKeychainPath && process.env.GULUGULU_KEYCHAIN_PATH?.trim()) {
    explicitKeychainPath = path.resolve(process.env.GULUGULU_KEYCHAIN_PATH.trim());
  }

  if (!healthCheckIntervalMs && process.env.GULUGULU_HEALTH_INTERVAL_MS?.trim()) {
    const parsed = Number(process.env.GULUGULU_HEALTH_INTERVAL_MS.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      healthCheckIntervalMs = Math.round(parsed);
    }
  }

  const isVerifyMode =
    verifyStep13 ||
    verifyStep14 ||
    verifyStep15 ||
    verifyStep22Electron ||
    verifyStep23Electron ||
    verifyStep24 ||
    verifyStep25 ||
    verifyStep31 ||
    verifyStep32 ||
    verifyStep33 ||
    verifyStep41 ||
    verifyStep42 ||
    verifyStep43 ||
    verifyStep43Chain ||
    verifyFingerprint ||
    verifyStep44 ||
    verifyUpdater ||
    verifyLiveGithubSmoke ||
    verifyStep51 ||
    verifyStep52 ||
    verifyStep61 ||
    verifyStep62 ||
    verifyStep625 ||
    verifyStep626 ||
    verifyStep627 ||
    verifyStep632;
  const tag = crypto.randomBytes(4).toString('hex');

  let ephemeralUserDataDir: string | undefined;
  if (customUserDataDir) {
    fs.mkdirSync(customUserDataDir, { recursive: true, mode: 0o700 });
  } else if (isVerifyMode) {
    ephemeralUserDataDir = path.join(
      '/tmp',
      `gulugulu-verify-userdata-${process.pid}-${tag}`
    );
    fs.mkdirSync(ephemeralUserDataDir, { recursive: true, mode: 0o700 });
  }

  let isolatedKeychainPath = explicitKeychainPath;
  let ephemeralKeychainOwned = false;
  if (!isolatedKeychainPath && isVerifyMode) {
    isolatedKeychainPath = path.join(
      '/tmp',
      `gulugulu-kc-${process.pid}-${tag}`,
      'gulugulu-verify.keychain-db'
    );
    ephemeralKeychainOwned = true;
  }

  const keychainServiceName =
    process.env.GULUGULU_KEYCHAIN_SERVICE?.trim() ||
    (isVerifyMode
      ? `com.gulugulu.cage.proxy.verify-${process.pid}-${tag}`
      : 'com.gulugulu.cage.proxy');

  return {
    liveMode,
    verifyStep13,
    verifyStep14,
    verifyStep15,
    verifyStep22Electron,
    verifyStep23Electron,
    verifyStep24,
    verifyStep25,
    verifyStep31,
    verifyStep32,
    verifyStep33,
    verifyStep41,
    verifyStep42,
    verifyStep43,
    verifyStep43Chain,
    verifyFingerprint,
    verifyStep44,
    verifyUpdater,
    verifyLiveGithubSmoke,
    verifyStep51,
    verifyStep52,
    verifyStep61,
    verifyStep62,
    verifyStep625,
    verifyStep626,
    verifyStep627,
    verifyStep632,
    verifyStep626Phase,
    verifyUpdaterPhase,
    verifyPostRelaunchOutput,
    screenshotDir,
    healthCheckIntervalMs,
    verifyPhase,
    verifyStep41Phase,
    verifyStep44Phase,
    verifyExpectedLayout,
    verifyOutput,
    repoRoot,
    hasExplicitRepoRoot,
    explicitEngineDir,
    explicitEngineHostBin,
    simulateFreshInstall,
    forceOnboarding,
    customUserDataDir,
    ephemeralUserDataDir,
    isolatedKeychainPath,
    ephemeralKeychainOwned,
    keychainServiceName
  };
}

const cliOptions = parseCliOptions(process.argv.slice(1));

const isAnyVerifyCliMode =
  cliOptions.verifyStep13 ||
  cliOptions.verifyStep14 ||
  cliOptions.verifyStep15 ||
  cliOptions.verifyStep22Electron ||
  cliOptions.verifyStep23Electron ||
  cliOptions.verifyStep24 ||
  cliOptions.verifyStep25 ||
  cliOptions.verifyStep31 ||
  cliOptions.verifyStep32 ||
  cliOptions.verifyStep33 ||
  cliOptions.verifyStep41 ||
  cliOptions.verifyStep42 ||
  cliOptions.verifyStep43 ||
  cliOptions.verifyStep43Chain ||
  cliOptions.verifyFingerprint ||
  cliOptions.verifyStep44 ||
  cliOptions.verifyUpdater ||
  cliOptions.verifyLiveGithubSmoke ||
  cliOptions.verifyStep51 ||
  cliOptions.verifyStep52 ||
  cliOptions.verifyStep61 ||
  cliOptions.verifyStep62 ||
  cliOptions.verifyStep625 ||
  cliOptions.verifyStep626 ||
  cliOptions.verifyStep627 ||
  cliOptions.verifyStep632;

// Anti-Hang Hard Guards for Automated Electron Verification:
// Suppress modal crash dialogs & enforce hard process timeout + uncaught exception exit.
if (isAnyVerifyCliMode) {
  dialog.showErrorBox = (title: string, content: string) => {
    console.error(`[gulugulu-verify-error-box] ${title}: ${content}`);
  };
  const defaultTimeoutMs =
    cliOptions.verifyStep51 ||
    cliOptions.verifyStep52 ||
    cliOptions.verifyStep61 ||
    cliOptions.verifyStep62 ||
    cliOptions.verifyStep625 ||
    cliOptions.verifyStep626 ||
    cliOptions.verifyStep627 ||
    cliOptions.verifyStep632
      ? 180000
      : 120000;
  const hardTimeoutMs = Math.max(
    15000,
    Number(process.env.GULUGULU_VERIFY_TIMEOUT_MS || defaultTimeoutMs)
  );
  const watchdog = setTimeout(() => {
    console.error(
      `[gulugulu-desktop] HARD TIMEOUT (${hardTimeoutMs}ms) reached in verify mode; forcing exit(1).`
    );
    app.exit(1);
  }, hardTimeoutMs);
  watchdog.unref();
}

process.on('uncaughtException', (err) => {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  console.error(`[gulugulu-desktop] uncaughtException:\n${msg}`);
  if (isAnyVerifyCliMode) {
    void shutdownAllAndExit(1);
  }
});

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
  console.error(`[gulugulu-desktop] unhandledRejection:\n${msg}`);
  if (isAnyVerifyCliMode) {
    void shutdownAllAndExit(1);
  }
});

// Isolate userData when --user-data-dir or --verify-step-1.3 / --verify-step-1.4 is specified.
const targetUserDataPath = cliOptions.customUserDataDir ?? cliOptions.ephemeralUserDataDir;
if (targetUserDataPath) {
  app.setPath('userData', targetUserDataPath);
}

// =============================================================================
// Global Anti-Leakage & Anti-Bot Chromium Switches (MUST run before whenReady)
// =============================================================================
// 0. Strip host macOS UI locale (e.g. zh-CN) so Chromium ICU default locale,
//    Web/Service Workers, and native HTML form controls never fall back to zh-CN.
app.commandLine.appendSwitch('lang', 'en-US');
// 1. Disable QUIC / UDP:443 bypass so all HTTP/3 attempts stay over TCP SOCKS5 tunnel.
app.commandLine.appendSwitch('disable-quic');
// 2. Lock WebRTC non-proxied UDP so STUN/ICE never probes host NIC / Wi-Fi local IPs.
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
// 3. Disable Chromium built-in AsyncDns, DnsOverHttps & Cast/DIAL LAN MediaRouter mDNS discovery
//    so 100% of DNS goes via remote SOCKS5 proxy and Chromium never scans local Wi-Fi LAN devices.
app.commandLine.appendSwitch(
  'disable-features',
  'AsyncDns,DnsOverHttps,MediaRouter,DialMediaRouteProvider'
);
app.commandLine.appendSwitch('disable-background-networking');
// 4. Hide Blink AutomationControlled flag so accounts.google.com & gemini.google.com allow normal sign-in.
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
// 5. Set global default User-Agent before whenReady to clean standard modern Chrome
//    (zero Electron/<ver>, zero Vivaldi/<ver>) so myaccount.google.com, gemini.google.com,
//    aistudio.google.com, antigravity.google & all web origins see modern first-class Chrome.
app.userAgentFallback = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

let mainWindow: BrowserWindow | null = null;
let engineClient: EngineHostClient | null = null;
let keychainStore: KeychainSecretStore | null = null;
let profileStore: CageProfileStore | null = null;
let proxyClientScanner: ProxyClientScanner | null = null;
let proxyNodePoolService: ProxyNodePoolService | null = null;
let managedMihomoService: ManagedMihomoService | null = null;
let browserManager: CageBrowserManager | null = null;
let onboardingService: EngineOnboardingService | null = null;
let appUpdateService: AppUpdateService | null = null;
let cageSyncService: CageSyncService | null = null;
let engineRuntimeBootPromise: Promise<void> | null = null;
let pendingViewportBounds: ViewportBounds | null = null;
let pendingThemeMode: ThemePreference = 'dark';
let pendingLayoutState: WorkbenchLayoutState = { ...DEFAULT_WORKBENCH_LAYOUT_STATE };
let pendingBookmarks: BookmarkPreset[] | null = null;
let shuttingDown = false;
let quitConfirmedByGuard = false;
let suppressQuitExitForVerifyTest = false;
let quitGuardAckTimeoutMs = 3500;
let simulateQuitGuardSendFailure = false;
let lastQuitGuardOutcome: {
  requestId: string;
  proceed: boolean;
  dirtyCount: number;
  reason?: string;
} | null = null;

interface ActiveQuitGuardSession {
  requestId: string;
  purpose: 'quit-app' | 'install-update';
  dirtyCount: number;
  ackTimer: NodeJS.Timeout | null;
  promise: Promise<{ proceed: boolean; dirtyCount: number; reason?: string }>;
  settle: (outcome: { proceed: boolean; dirtyCount: number; reason?: string }) => void;
}

let activeQuitGuardSession: ActiveQuitGuardSession | null = null;
const cancelledQuitGuardRequestIds = new Set<string>();
const seenVmBootInstanceIds = new Set<string>();
let queuedVerifyCageContextAction: CageContextAction | null | undefined = undefined;
let proxyPoolListIpcCallCount = 0;
let queuedVerifyWorkspaceContextAction: WorkspaceTreeContextAction | null | undefined =
  undefined;

export function queueNextCageContextMenuActionForVerify(
  action: CageContextAction | null
): void {
  if (isAnyVerifyCliMode) {
    queuedVerifyCageContextAction = action;
  }
}

export function queueNextWorkspaceContextMenuActionForVerify(
  action: WorkspaceTreeContextAction | null
): void {
  if (isAnyVerifyCliMode) {
    queuedVerifyWorkspaceContextAction = action;
  }
}

export function setSuppressQuitExitForVerifyTest(suppress: boolean): void {
  suppressQuitExitForVerifyTest = Boolean(suppress);
  if (suppress) {
    quitConfirmedByGuard = false;
  }
}

export function setQuitGuardAckTimeoutMsForVerify(timeoutMs: number): void {
  if (Number.isFinite(timeoutMs) && timeoutMs >= 20) {
    quitGuardAckTimeoutMs = Math.round(timeoutMs);
  } else {
    quitGuardAckTimeoutMs = 3500;
  }
}

export function setSimulateQuitGuardSendFailureForVerify(enabled: boolean): void {
  simulateQuitGuardSendFailure = Boolean(enabled);
}

export function setEditorAndWorkspaceQuitLock(
  locked: boolean,
  requestId?: string
): void {
  const flag = Boolean(locked);
  browserManager?.workspaceFileService.setWriteLockedForQuitOrUpdate(flag);
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    try {
      mainWindow.webContents.send('workbench:set-editor-quit-lock', {
        locked: flag,
        ...(requestId ? { requestId } : {})
      });
    } catch {
      // Ignore transient renderer IPC error while unlocking/locking
    }
  }
}

function recordQuitGuardRequestCancelled(params: {
  requestId: string;
  purpose?: 'quit-app' | 'install-update';
  reason?: string;
}): void {
  const cleanId = (params.requestId ?? '').trim();
  if (cleanId) {
    if (cancelledQuitGuardRequestIds.size >= 512) {
      const oldest = cancelledQuitGuardRequestIds.values().next().value;
      if (oldest) {
        cancelledQuitGuardRequestIds.delete(oldest);
      }
    }
    cancelledQuitGuardRequestIds.add(cleanId);
  }
  if (!shuttingDown && !quitConfirmedByGuard) {
    setEditorAndWorkspaceQuitLock(false, cleanId || undefined);
    if (
      cleanId &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()
    ) {
      try {
        mainWindow.webContents.send('workbench:quit-guard-cancelled', {
          requestId: cleanId,
          purpose: params.purpose,
          reason: params.reason ?? 'cancelled'
        });
      } catch {
        // Ignore transient renderer IPC error
      }
    }
  }
}

export function isQuitGuardRequestCancelledForVerify(requestId: string): boolean {
  return cancelledQuitGuardRequestIds.has(requestId);
}

export function isEngineUpgradeTransactionActive(): boolean {
  return Boolean(onboardingService?.isEngineUpgradeInProgress());
}

function assertNotInEngineUpgradeTransaction(actionLabel: string): void {
  if (isEngineUpgradeTransactionActive()) {
    throw new Error(
      `ENGINE_UPGRADE_IN_PROGRESS: 无头隔离引擎正在执行安装或热升级事务，已暂时锁定「${actionLabel}」，请待升级完成后再试`
    );
  }
}

export function getLastQuitGuardOutcome(): {
  requestId: string;
  proceed: boolean;
  dirtyCount: number;
  reason?: string;
} | null {
  return lastQuitGuardOutcome ? { ...lastQuitGuardOutcome } : null;
}

function notifyQuitGuardFailClosedAbort(params: {
  win: BrowserWindow;
  requestId: string;
  purpose: 'quit-app' | 'install-update';
  reason: string;
}): void {
  const { win, requestId, purpose, reason } = params;
  recordQuitGuardRequestCancelled({ requestId, purpose, reason });
  const actionLabel = purpose === 'install-update' ? '安装更新并重启' : '退出应用';
  const message = `未能确认编辑器未保存草稿状态（${reason}），为防止代码草稿丢失，已安全中止${actionLabel}。请检查编辑器保存状态后重试。`;
  if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
    try {
      win.webContents.send('workbench:quit-guard-aborted', {
        requestId,
        purpose,
        reason,
        message
      });
    } catch {
      // Ignore notification send error when IPC channel is unhealthy
    }
  }
  if (!isAnyVerifyCliMode && !win.isDestroyed()) {
    void dialog
      .showMessageBox(win, {
        type: 'warning',
        title: `已中止${actionLabel}`,
        message: `无法读取未保存草稿状态，已安全中止${actionLabel}`,
        detail: message,
        buttons: ['知道了'],
        defaultId: 0
      })
      .catch(() => {});
  }
}

export async function coordinateQuitWithRendererDraftGuard(options?: {
  dryRunNoExit?: boolean;
  purpose?: 'quit-app' | 'install-update';
  lockEditorOnProceed?: boolean;
}): Promise<{ proceed: boolean; dirtyCount: number; reason?: string }> {
  const dryRun = Boolean(options?.dryRunNoExit || suppressQuitExitForVerifyTest);
  const purpose = options?.purpose ?? 'quit-app';
  const lockEditorOnProceed = Boolean(
    options?.lockEditorOnProceed || (!dryRun && purpose === 'quit-app')
  );
  if (shuttingDown) {
    return { proceed: true, dirtyCount: 0, reason: 'already_shutting_down' };
  }

  const win = mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
    if (!dryRun) {
      quitConfirmedByGuard = true;
      await shutdownAllAndExit(0);
    }
    return { proceed: true, dirtyCount: 0, reason: 'no_live_renderer' };
  }

  // P0-03 Fail-Closed Invariant:
  // Whenever a live BrowserWindow exists, NEVER treat renderer crash, main-frame loading,
  // IPC send failure, or renderer ack timeout as "0 dirty drafts"!
  if (win.webContents.isCrashed() || win.webContents.isLoadingMainFrame()) {
    const reason = win.webContents.isCrashed()
      ? 'renderer_crashed'
      : 'renderer_loading_main_frame';
    const requestId = crypto.randomBytes(6).toString('hex');
    const abortedOutcome = {
      proceed: false,
      dirtyCount: 0,
      reason
    };
    lastQuitGuardOutcome = { requestId, ...abortedOutcome };
    notifyQuitGuardFailClosedAbort({ win, requestId, purpose, reason });
    return abortedOutcome;
  }

  if (activeQuitGuardSession) {
    if (!isAnyVerifyCliMode && !win.isDestroyed()) {
      win.show();
      win.focus();
    }
    return activeQuitGuardSession.promise;
  }

  const requestId = crypto.randomBytes(6).toString('hex');
  let settleFn!: (outcome: { proceed: boolean; dirtyCount: number; reason?: string }) => void;
  const promise = new Promise<{ proceed: boolean; dirtyCount: number; reason?: string }>(
    (resolve) => {
      settleFn = resolve;
    }
  );

  const onRendererGone = () => {
    sessionObj.settle({
      proceed: false,
      dirtyCount: sessionObj.dirtyCount,
      reason: 'renderer_process_gone'
    });
  };

  const sessionObj: ActiveQuitGuardSession = {
    requestId,
    purpose,
    dirtyCount: 0,
    ackTimer: null,
    promise,
    settle: (outcome) => {
      if (activeQuitGuardSession !== sessionObj) {
        return;
      }
      if (sessionObj.ackTimer) {
        clearTimeout(sessionObj.ackTimer);
        sessionObj.ackTimer = null;
      }
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.removeListener('render-process-gone', onRendererGone);
      }
      activeQuitGuardSession = null;
      lastQuitGuardOutcome = {
        requestId,
        ...outcome
      };
      settleFn(outcome);
    }
  };

  win.webContents.once('render-process-gone', onRendererGone);

  sessionObj.ackTimer = setTimeout(() => {
    sessionObj.settle({
      proceed: false,
      dirtyCount: 0,
      reason: 'renderer_ack_timeout'
    });
  }, quitGuardAckTimeoutMs);
  sessionObj.ackTimer.unref();

  activeQuitGuardSession = sessionObj;
  try {
    if (simulateQuitGuardSendFailure) {
      throw new Error('SIMULATED_QUIT_GUARD_IPC_SEND_FAILED');
    }
    win.webContents.send('workbench:check-unsaved-before-quit', {
      requestId,
      purpose,
      lockEditorOnProceed
    });
  } catch {
    sessionObj.settle({
      proceed: false,
      dirtyCount: 0,
      reason: 'renderer_send_failed'
    });
  }

  const outcome = await promise;
  if (!outcome.proceed) {
    recordQuitGuardRequestCancelled({
      requestId,
      purpose,
      reason: outcome.reason ?? 'cancelled'
    });
  }
  if (
    !outcome.proceed &&
    (outcome.reason === 'renderer_ack_timeout' ||
      outcome.reason === 'renderer_send_failed' ||
      outcome.reason === 'renderer_process_gone')
  ) {
    notifyQuitGuardFailClosedAbort({
      win,
      requestId,
      purpose,
      reason: outcome.reason
    });
  }
  if (outcome.proceed) {
    if (lockEditorOnProceed) {
      setEditorAndWorkspaceQuitLock(true, requestId);
    }
    if (!dryRun) {
      quitConfirmedByGuard = true;
      await shutdownAllAndExit(0);
    }
  }
  return outcome;
}

function readFallbackBookmarksFromUserData(): BookmarkPreset[] {
  if (pendingBookmarks) {
    return pendingBookmarks.map((b) => ({ ...b }));
  }
  try {
    const file = path.join(app.getPath('userData'), 'bookmarks.json');
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (Array.isArray(parsed)) {
        return sanitizeBookmarksList(parsed);
      }
    }
  } catch {
    // Ignore
  }
  return PRESET_BOOKMARKS.map((b) => ({ ...b }));
}

function writeFallbackBookmarksToUserData(list: BookmarkPreset[]): BookmarkPreset[] {
  const cleaned = sanitizeBookmarksList(list);
  pendingBookmarks = cleaned;
  try {
    const file = path.join(app.getPath('userData'), 'bookmarks.json');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(cleaned, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
  } catch {
    // Ignore
  }
  return cleaned;
}

function resolveEngineHostBinaryPath(repoRoot: string, hasExplicitRepoRoot: boolean): string {
  if (cliOptions.explicitEngineHostBin && fs.existsSync(cliOptions.explicitEngineHostBin)) {
    return cliOptions.explicitEngineHostBin;
  }
  const envBin = process.env.GULUGULU_ENGINE_HOST_BIN?.trim();
  if (envBin && fs.existsSync(envBin)) {
    return path.resolve(envBin);
  }
  if (process.resourcesPath) {
    const primaryBundled = path.join(process.resourcesPath, 'bin', 'gulugulu-engine-host');
    if (app.isPackaged || fs.existsSync(primaryBundled)) {
      const packagedCandidates = [
        primaryBundled,
        path.join(process.resourcesPath, 'gulugulu-engine-host'),
        path.join(path.dirname(process.execPath), 'gulugulu-engine-host')
      ];
      for (const candidate of packagedCandidates) {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
      if (app.isPackaged && !hasExplicitRepoRoot) {
        return primaryBundled;
      }
    }
  }
  const releaseCandidate = path.join(repoRoot, '.build', 'release', 'gulugulu-engine-host');
  if (fs.existsSync(releaseCandidate)) {
    return releaseCandidate;
  }
  const flatBuildCandidate = path.join(repoRoot, '.build', 'gulugulu-engine-host');
  if (fs.existsSync(flatBuildCandidate)) {
    return flatBuildCandidate;
  }
  return releaseCandidate;
}

function buildPreEngineWorkbenchSnapshot(): WorkbenchStateSnapshot {
  const chromeVersion = process.versions.chrome;
  return {
    liveMode: cliOptions.liveMode,
    daemonPid: null,
    socketPath: '',
    ptySocketPath: '',
    activeCageId: '',
    cageOrder: [],
    lastSwitchLatencyMs: null,
    chromeVersion,
    spoofedUserAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`,
    bookmarks: readFallbackBookmarksFromUserData(),
    regionPresets: [...REGION_PRESETS],
    findInPage: {
      visible: false,
      query: '',
      activeMatchOrdinal: 0,
      matches: 0
    },
    layout: { ...pendingLayoutState },
    webViewMounted: false,
    engineRuntime: {
      daemonPid: null,
      vmState: 'not-installed',
      vmRunning: false,
      coldBootSeconds: null,
      activeGatewayCount: 0
    },
    memoryFootprint: null,
    ...(onboardingService ? { onboarding: onboardingService.getStateSnapshot() } : {}),
    ...(appUpdateService ? { updater: appUpdateService.getStateSnapshot() } : {}),
    cages: {}
  };
}

function getCurrentWorkbenchSnapshot(): WorkbenchStateSnapshot {
  if (browserManager) {
    return browserManager.getSnapshot();
  }
  return buildPreEngineWorkbenchSnapshot();
}

function requireBrowserManager(): CageBrowserManager {
  if (!browserManager) {
    throw new Error('引擎尚未部署启动，请先在首次引导向导中完成引擎安装');
  }
  return browserManager;
}

function requireEngineClient(): EngineHostClient {
  if (!engineClient) {
    throw new Error('gulugulu-engine-host 守护进程尚未启动');
  }
  return engineClient;
}

async function shutdownAllAndExit(exitCode = 0): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  try {
    if (onboardingService) {
      await onboardingService.pauseDownload().catch(() => {});
    }
  } catch {
    // Ignore onboarding pause errors on exit
  }

  // Note: Do NOT cancel appUpdateService during 'restarting' phase, only abort active HTTP streams if quitting mid-download
  try {
    if (
      appUpdateService &&
      appUpdateService.getStateSnapshot().progress.phase === 'downloading'
    ) {
      await appUpdateService.cancelActiveDownload().catch(() => {});
    }
  } catch {
    // Ignore updater cleanup on exit
  }

  try {
    if (browserManager) {
      await browserManager.closeAllPasskeyAssistants().catch(() => {});
    }
    browserManager?.dispose();
    browserManager = null;
  } catch {
    // Ignore view disposal errors on exit
  }

  if (managedMihomoService) {
    try {
      await managedMihomoService.dispose();
    } catch {
      // Ignore managed mihomo teardown errors
    }
    managedMihomoService = null;
  }
  proxyClientScanner?.clearSessions();
  proxyClientScanner = null;
  proxyNodePoolService = null;

  if (engineClient) {
    try {
      await engineClient.stop();
    } catch {
      // Ignore engine host stop errors
    }
    engineClient = null;
  }

  if (keychainStore && cliOptions.ephemeralKeychainOwned) {
    try {
      await keychainStore.destroyIsolatedKeychain();
    } catch {
      // Ignore isolated keychain cleanup errors
    }
  }
  keychainStore = null;
  profileStore = null;

  // Note: Only auto-delete internally generated ephemeralUserDataDir; never delete an explicit --user-data-dir!
  if (cliOptions.ephemeralUserDataDir) {
    try {
      fs.rmSync(cliOptions.ephemeralUserDataDir, { recursive: true, force: true });
    } catch {
      // Ignore temp userData cleanup errors
    }
  }

  app.exit(exitCode);
}

function buildNativeMacMenu(manager: CageBrowserManager, win: BrowserWindow): void {
  const currentLayout = manager.getLayoutState();

  const sendFocusAddressBar = () => {
    if (!win.isDestroyed()) {
      win.webContents.focus();
      win.webContents.send('workbench:focus-address-bar');
    }
  };

  const sendToggleSidebar = () => {
    if (!win.isDestroyed()) {
      win.webContents.send('workbench:toggle-sidebar');
    }
  };

  const cageShortcutItems: Electron.MenuItemConstructorOptions[] = Array.from(
    { length: 9 },
    (_unused, idx) => ({
      label: `Switch to Account Cage #${idx + 1}`,
      accelerator: `CmdOrCtrl+${idx + 1}`,
      click: () => {
        manager.switchCageByIndex(idx);
      }
    })
  );

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name || 'Gulugulu Cage',
      submenu: [
        { role: 'about' },
        {
          label: '检查更新…',
          click: () => {
            if (!win.isDestroyed()) {
              win.show();
              win.focus();
              win.webContents.focus();
              win.webContents.send('updater:menu-check-for-updates');
            }
            void appUpdateService?.checkForUpdates({ silent: false }).catch(() => {});
          }
        },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          label: 'Quit Gulugulu Cage',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            void coordinateQuitWithRendererDraftGuard();
          }
        }
      ]
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'New Tab in Active Cage',
          accelerator: 'CmdOrCtrl+T',
          click: () => {
            const activeId = manager.getActiveCageId();
            if (activeId) {
              void manager.createTab(activeId, undefined, true).catch(() => {});
            }
          }
        },
        {
          label: 'Close Current Tab',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            void manager.closeTab();
          }
        },
        { type: 'separator' },
        ...cageShortcutItems
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find in Page…',
          accelerator: 'CmdOrCtrl+F',
          click: () => {
            if (!win.isDestroyed()) {
              const mountedWc = manager.getMountedView()?.webContents;
              const hasLiveMountedWc = Boolean(mountedWc && !mountedWc.isDestroyed());
              const webViewHadFocus = Boolean(
                (hasLiveMountedWc && mountedWc!.isFocused()) ||
                  (hasLiveMountedWc && !manager.isTerminalFocused())
              );
              const source: 'webview' | 'workbench' = webViewHadFocus
                ? 'webview'
                : 'workbench';
              win.webContents.focus();
              win.webContents.send('workbench:toggle-find-bar', {
                visible: true,
                source
              });
            }
          }
        }
      ]
    },
    {
      label: 'View',
      submenu: [
        {
          label: '🌐 Gemini 网页全屏 (Web Fullscreen)',
          accelerator: 'Shift+CmdOrCtrl+1',
          type: 'radio',
          checked: currentLayout.layoutMode === 'web',
          click: () => {
            manager.updateLayoutState(
              { layoutMode: 'web' },
              { notifyRendererMode: true, reason: 'menu' }
            );
          }
        },
        {
          label: '⚡️ 网页 + agy 分屏 (Web + agy Split)',
          accelerator: 'Shift+CmdOrCtrl+2',
          type: 'radio',
          checked: currentLayout.layoutMode === 'split',
          click: () => {
            manager.updateLayoutState(
              { layoutMode: 'split' },
              { notifyRendererMode: true, reason: 'menu' }
            );
          }
        },
        {
          label: '💻 纯代码开发 (Pure Code Dev)',
          accelerator: 'Shift+CmdOrCtrl+3',
          type: 'radio',
          checked: currentLayout.layoutMode === 'code',
          click: () => {
            manager.updateLayoutState(
              { layoutMode: 'code' },
              { notifyRendererMode: true, reason: 'menu' }
            );
          }
        },
        { type: 'separator' },
        {
          label: '纯代码模式挂起隐藏网页渲染省内存 (Suspend Hidden Web Renderer)',
          type: 'checkbox',
          checked: currentLayout.suspendWebInCodeMode,
          click: (menuItem) => {
            manager.updateLayoutState(
              { suspendWebInCodeMode: menuItem.checked },
              { notifyRendererMode: true, reason: 'menu' }
            );
          }
        },
        { type: 'separator' },
        {
          label: 'Toggle Account Cages Sidebar (切换账号笼子侧边栏)',
          accelerator: 'CmdOrCtrl+B',
          click: () => {
            sendToggleSidebar();
          }
        },
        {
          label: 'Toggle Project File Tree (切换项目文件树)',
          click: () => {
            if (!win.isDestroyed()) {
              win.webContents.send('workbench:layout-action', 'toggle-file-tree');
            }
          }
        },
        {
          label: 'Toggle Code Editor Slot (切换代码编辑器)',
          click: () => {
            if (!win.isDestroyed()) {
              win.webContents.send('workbench:layout-action', 'toggle-editor');
            }
          }
        },
        {
          label: 'Toggle / Focus Isolated Terminal & agy (切换或聚焦终端)',
          accelerator: 'CmdOrCtrl+J',
          click: () => {
            if (!win.isDestroyed()) {
              win.webContents.focus();
              win.webContents.send('workbench:toggle-terminal');
            }
          }
        },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Navigate',
      submenu: [
        {
          label: 'Focus Address Bar',
          accelerator: 'CmdOrCtrl+L',
          click: () => {
            sendFocusAddressBar();
          }
        },
        {
          label: 'Reload Page',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            manager.reload(false);
          }
        },
        {
          label: 'Hard Reload Page',
          accelerator: 'Shift+CmdOrCtrl+R',
          click: () => {
            manager.reload(true);
          }
        },
        { type: 'separator' },
        {
          label: 'Back',
          accelerator: 'CmdOrCtrl+[',
          click: () => {
            manager.goBack();
          }
        },
        {
          label: 'Forward',
          accelerator: 'CmdOrCtrl+]',
          click: () => {
            manager.goForward();
          }
        }
      ]
    },
    {
      label: 'Developer',
      submenu: [
        {
          label: 'Inspect Active Cage Tab',
          accelerator: 'Alt+CmdOrCtrl+I',
          click: () => {
            const activeTab = manager.getActiveTab();
            if (activeTab && !activeTab.view.webContents.isDestroyed()) {
              activeTab.view.webContents.toggleDevTools();
            }
          }
        },
        {
          label: 'Inspect Workbench Shell',
          accelerator: 'Shift+Alt+CmdOrCtrl+I',
          click: () => {
            if (!win.isDestroyed()) {
              win.webContents.toggleDevTools();
            }
          }
        }
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: '🛡️ Google 账号防改区三原则 & 引擎状态…',
          click: () => {
            if (!win.isDestroyed()) {
              win.webContents.focus();
              win.webContents.send('onboarding:open-guide');
            }
          }
        }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildOnboardingMacMenu(win: BrowserWindow): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name || 'Gulugulu Cage',
      submenu: [
        { role: 'about' },
        {
          label: '检查更新…',
          click: () => {
            if (!win.isDestroyed()) {
              win.show();
              win.focus();
              win.webContents.focus();
              win.webContents.send('updater:menu-check-for-updates');
            }
            void appUpdateService?.checkForUpdates({ silent: false }).catch(() => {});
          }
        },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          label: 'Quit Gulugulu Cage',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            void coordinateQuitWithRendererDraftGuard();
          }
        }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'Developer',
      submenu: [
        {
          label: 'Inspect Workbench Shell',
          accelerator: 'Shift+Alt+CmdOrCtrl+I',
          click: () => {
            if (!win.isDestroyed()) {
              win.webContents.toggleDevTools();
            }
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function getUserDataDiskPath(): string {
  return path.join(app.getPath('userData'), 'cages-data.ext4');
}

function readLocalManifestFromEngineDir(engineDir: string): EngineManifestSummary | null {
  try {
    const manifestPath = path.join(engineDir, 'manifest.json');
    if (fs.existsSync(manifestPath) && fs.lstatSync(manifestPath).isFile()) {
      return parseEngineManifest(fs.readFileSync(manifestPath, 'utf8'));
    }
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT')
    ) {
      throw err;
    }
    // Ignore parse error; caller validates artifacts / guest response directly
  }
  return null;
}

async function verifyBootedHeadlessVmHealth(
  client: EngineHostClient,
  engineDir: string,
  options?: {
    expectedManifest?: EngineManifestSummary | null;
    requireFreshColdBoot?: boolean;
  }
): Promise<EngineStatusSnapshot> {
  const rootfsPath = path.join(engineDir, 'rootfs.ext4');
  if (!fs.existsSync(rootfsPath)) {
    throw new Error(`引擎目录缺少 rootfs.ext4: ${rootfsPath}`);
  }
  const manifestToVerify =
    options?.expectedManifest ?? readLocalManifestFromEngineDir(engineDir);
  if (
    !manifestToVerify ||
    !isEnginePersistentDataDiskVersionSupported(manifestToVerify.imageVersion)
  ) {
    const verLabel = manifestToVerify?.imageVersion
      ? `v${manifestToVerify.imageVersion}`
      : '缺失有效 manifest.json 或 imageVersion';
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 本地无头引擎版本 (${verLabel}) 低于 /dev/vdb 持久化数据盘安全准入要求（要求 ≥ v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}）`
    );
  }

  if (options?.requireFreshColdBoot) {
    const preBootStatus = await client.getStatus(false).catch(() => null);
    const prevBootId =
      typeof preBootStatus?.boot_instance_id === 'string'
        ? preBootStatus.boot_instance_id.trim()
        : '';
    if (prevBootId) {
      seenVmBootInstanceIds.add(prevBootId);
    }
  }

  const dataDiskPath = getUserDataDiskPath();
  // P0-02 Mandatory Pre-Mount Gate: Verify on-disk engine component SHA-256s against
  // `<userData>/trusted-engine-identities.json` (or execute one-shot diskless vsock identity
  // preflight with `data_disk_path: null`) BEFORE mounting `cages-data.ext4`!
  await client.ensureEngineIdentityPreflighted(engineDir, {
    expectedManifestVersion: manifestToVerify.imageVersion,
    dataDiskPath,
    contextLabel: 'verifyBootedHeadlessVmHealth'
  });

  const vmStatus = await client.startHeadlessVM({
    engine_dir: engineDir,
    ephemeral_rootfs: true,
    data_disk_path: dataDiskPath,
    balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
  });

  try {
    if (!vmStatus.vm_running) {
      throw new Error('无头虚拟化底座启动后未进入运行状态 (vm_running=false)');
    }
    if (options?.requireFreshColdBoot && vmStatus.already_running === true) {
      throw new Error(
        'ENGINE_STALE_VM_INSTANCE: 引擎换盘后检测到旧 VM 实例仍在运行 (already_running=true)，已拒绝将旧 VM 混充新版引擎'
      );
    }

    const liveStatus =
      options?.requireFreshColdBoot || !vmStatus.guest_status
        ? await client.getStatus(true)
        : vmStatus;
    if (!liveStatus.vm_running || liveStatus.guest_status?.ok === false) {
      throw new Error('无头虚拟化底座 vsock 健康自检未通过');
    }

    const hostBootId =
      typeof liveStatus.boot_instance_id === 'string'
        ? liveStatus.boot_instance_id.trim()
        : '';
    const guestBootId =
      typeof liveStatus.guest_status?.boot_id === 'string'
        ? liveStatus.guest_status.boot_id.trim()
        : '';
    if (options?.requireFreshColdBoot) {
      if (!hostBootId || !guestBootId || hostBootId !== guestBootId) {
        throw new Error(
          `ENGINE_STALE_VM_INSTANCE: 新引擎冷启动未返回匹配的全新 boot_instance_id (host=${
            hostBootId || 'missing'
          }, guest=${guestBootId || 'missing'})`
        );
      }
      if (seenVmBootInstanceIds.has(hostBootId)) {
        throw new Error(
          `ENGINE_STALE_VM_INSTANCE: 检测到复用的旧 VM boot_instance_id (${hostBootId})，已拒绝提交`
        );
      }
    }
    if (hostBootId) {
      seenVmBootInstanceIds.add(hostBootId);
    }

    // P0-01: Strictly enforce boolean `data_disk_attached === true && data_disk_mounted === true`.
    assertGuestPersistentDataDiskMounted(
      {
        attached: liveStatus.guest_status?.data_disk_attached,
        mounted: liveStatus.guest_status?.data_disk_mounted,
        error: liveStatus.guest_status?.data_disk_error
      },
      dataDiskPath,
      'verifyBootedHeadlessVmHealth'
    );

    if (
      liveStatus.engine_dir &&
      path.resolve(liveStatus.engine_dir) !== path.resolve(engineDir)
    ) {
      throw new Error(
        `ENGINE_DIR_MISMATCH: 运行中 VM 绑定目录 (${liveStatus.engine_dir}) 与目标引擎目录 (${engineDir}) 不一致`
      );
    }

    // P1-01: Strictly verify Guest image's own immutable `built_image_version` (from /etc/gulugulu-engine-version),
    // NEVER relying on host-injected cmdline manifest version!
    const guestBuiltVer =
      typeof liveStatus.guest_status?.built_image_version === 'string'
        ? liveStatus.guest_status.built_image_version.trim()
        : '';
    const guestBuiltVerErr =
      typeof liveStatus.guest_status?.built_image_version_error === 'string'
        ? liveStatus.guest_status.built_image_version_error.trim()
        : '';
    if (!isEnginePersistentDataDiskVersionSupported(guestBuiltVer)) {
      throw new Error(
        `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 运行中 Guest 镜像固化版本 (${
          guestBuiltVer || guestBuiltVerErr || 'missing'
        }) 低于最低安全要求 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}`
      );
    }
    if (guestBuiltVer !== manifestToVerify.imageVersion) {
      throw new Error(
        `ENGINE_VERSION_MISMATCH: 运行中 Guest 镜像自报固化版本 built_image_version (${
          guestBuiltVer || 'missing'
        }) 与目标清单版本 (${manifestToVerify.imageVersion}) 不一致`
      );
    }

    return liveStatus;
  } catch (healthErr) {
    // P1-02: Destroy the unhealthy / incompatible VM immediately; if stop fails, NEVER swallow the stop failure!
    try {
      await client.stopHeadlessVM({ forceWithoutSyncError: true });
    } catch (stopErr) {
      const hMsg = healthErr instanceof Error ? healthErr.message : String(healthErr);
      const sMsg = stopErr instanceof Error ? stopErr.message : String(stopErr);
      throw new Error(
        `ENGINE_STOP_BEFORE_ROLLBACK_FAILED: 故障 VM 健康校验失败（${hMsg}）且停机销毁失败（${sMsg}）`
      );
    }
    throw healthErr;
  }
}

async function ensureEngineRuntimeStarted(
  engineDir: string,
  options?: {
    onboardingOverlayActive?: boolean;
    requireVmBoot?: boolean;
    expectedManifest?: EngineManifestSummary | null;
    requireFreshColdBoot?: boolean;
    allowDuringEngineUpgrade?: boolean;
  }
): Promise<CageBrowserManager> {
  if (!options?.allowDuringEngineUpgrade) {
    assertNotInEngineUpgradeTransaction('启动无头虚拟化引擎');
  }
  if (browserManager && engineClient) {
    if (options?.requireVmBoot) {
      await browserManager.syncAllPersistedWorkspacesWithEngine().catch(() => {});
      const vmStatus = await verifyBootedHeadlessVmHealth(engineClient, engineDir, {
        expectedManifest: options.expectedManifest,
        requireFreshColdBoot: options.requireFreshColdBoot
      });
      browserManager.recordEngineBootStatus(vmStatus);
    }
    return browserManager;
  }
  if (engineRuntimeBootPromise) {
    await engineRuntimeBootPromise;
    const manager = requireBrowserManager();
    if (options?.requireVmBoot && engineClient) {
      const vmStatus = await verifyBootedHeadlessVmHealth(engineClient, engineDir, {
        expectedManifest: options.expectedManifest,
        requireFreshColdBoot: options.requireFreshColdBoot
      });
      manager.recordEngineBootStatus(vmStatus);
    }
    return manager;
  }

  engineRuntimeBootPromise = (async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new Error('主窗口尚未就绪，无法初始化引擎服务');
    }
    if (!profileStore) {
      throw new Error('CageProfileStore 尚未初始化');
    }

    const engineHostBinary = resolveEngineHostBinaryPath(
      cliOptions.repoRoot,
      cliOptions.hasExplicitRepoRoot
    );
    const dataDiskPath = getUserDataDiskPath();
    const client = new EngineHostClient({
      binaryPath: engineHostBinary,
      engineDir,
      liveMode: cliOptions.liveMode,
      dataDiskPath,
      userDataDir: app.getPath('userData')
    });
    await client.start();
    engineClient = client;

    const isVerifyMode = isAnyVerifyCliMode;
    const manager = new CageBrowserManager({
      mainWindow,
      engineClient: client,
      profileStore,
      liveMode: cliOptions.liveMode,
      dataDiskPath,
      verifyMode: isVerifyMode,
      healthCheckIntervalMs: cliOptions.healthCheckIntervalMs,
      initialOnboardingOverlayOpen: Boolean(options?.onboardingOverlayActive),
      isEngineUpgradeInProgress: () => isEngineUpgradeTransactionActive(),
      getOnboardingSnapshot: () => onboardingService!.getStateSnapshot(),
      getUpdaterSnapshot: () => appUpdateService!.getStateSnapshot(),
      onStateChanged: (snapshot) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('workbench:state-changed', snapshot);
        }
      }
    });
    browserManager = manager;

    if (pendingViewportBounds) {
      manager.setViewportBounds(pendingViewportBounds);
    }
    manager.setThemeBackground(pendingThemeMode);
    if (
      JSON.stringify(pendingLayoutState) !== JSON.stringify(DEFAULT_WORKBENCH_LAYOUT_STATE)
    ) {
      manager.updateLayoutState(pendingLayoutState);
    }
    if (pendingBookmarks) {
      manager.saveBookmarks(pendingBookmarks);
    }

    // Pre-register any persisted per-cage VirtioFS workspace mounts before or after VM boot
    await manager.syncAllPersistedWorkspacesWithEngine().catch((err) => {
      console.warn(
        `[gulugulu-desktop] Initial workspace mount sync warning: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    });

    // Boot the shared headless Linux micro-VM (~200MB idle, APFS CoW ephemeral rootfs + persistent /dev/vdb /data disk)
    if (options?.requireVmBoot) {
      const vmStatus = await verifyBootedHeadlessVmHealth(client, engineDir, {
        expectedManifest: options.expectedManifest,
        requireFreshColdBoot: options.requireFreshColdBoot
      });
      manager.recordEngineBootStatus(vmStatus);
    } else if (!cliOptions.verifyStep13 && !cliOptions.verifyStep14) {
      const rootfsPath = path.join(engineDir, 'rootfs.ext4');
      if (fs.existsSync(rootfsPath)) {
        try {
          const vmStatus = await verifyBootedHeadlessVmHealth(client, engineDir, {
            expectedManifest: options?.expectedManifest
          });
          manager.recordEngineBootStatus(vmStatus);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          // P0-01 / P0-02 / P1-01: NEVER swallow persistent data disk incompatibility, identity mismatch, or corrupted disk errors!
          if (
            errMsg.includes('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT') ||
            errMsg.includes('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED') ||
            errMsg.includes('ENGINE_VERSION_MISMATCH') ||
            errMsg.includes('ENGINE_STOP_BEFORE_ROLLBACK_FAILED') ||
            errMsg.includes('DATA_DISK_') ||
            cliOptions.verifyStep15 ||
            cliOptions.verifyStep22Electron ||
            cliOptions.verifyStep23Electron ||
            cliOptions.verifyStep24 ||
            cliOptions.verifyStep25 ||
            cliOptions.verifyStep31 ||
            cliOptions.verifyStep32 ||
            cliOptions.verifyStep33 ||
            cliOptions.verifyStep41 ||
            cliOptions.verifyStep42 ||
            cliOptions.verifyStep43 ||
            cliOptions.verifyStep44 ||
            cliOptions.verifyStep51 ||
            cliOptions.verifyStep61 ||
            cliOptions.verifyStep62 ||
            cliOptions.verifyStep625 ||
            cliOptions.verifyStep626 ||
            cliOptions.verifyStep627
          ) {
            throw err;
          }
          console.warn(
            `[gulugulu-desktop] Headless micro-VM optional boot skipped: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }

    buildNativeMacMenu(manager, mainWindow);
    manager.setOnLayoutChangedListener(() => {
      if (browserManager && mainWindow && !mainWindow.isDestroyed()) {
        buildNativeMacMenu(browserManager, mainWindow);
      }
    });
    manager.emitSnapshotNow();
  })();

  try {
    await engineRuntimeBootPromise;
    return requireBrowserManager();
  } finally {
    engineRuntimeBootPromise = null;
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('workbench:get-state', () => getCurrentWorkbenchSnapshot());

  ipcMain.handle('workbench:switch-cage', async (_event, cageId: CageId) => {
    const manager = requireBrowserManager();
    const elapsedMs = await manager.switchCageAndActivateIfIdle(cageId);
    return {
      state: manager.getSnapshot(),
      elapsedMs
    };
  });

  ipcMain.handle(
    'workbench:activate-cage',
    async (_event, payload: { cageId: CageId; targetUrl?: string }) => {
      const manager = requireBrowserManager();
      const preflight = await manager.activateCage(payload.cageId, payload.targetUrl);
      return {
        preflight,
        state: manager.getSnapshot()
      };
    }
  );

  ipcMain.handle('workbench:retry-preflight', async (_event, payload: { cageId: CageId }) => {
    const manager = requireBrowserManager();
    const preflight = await manager.activateCage(payload.cageId);
    return {
      preflight,
      state: manager.getSnapshot()
    };
  });

  ipcMain.handle(
    'workbench:create-tab',
    async (_event, payload: { url?: string; cageId?: CageId }) => {
      const manager = requireBrowserManager();
      await manager.createTab(payload?.cageId ?? manager.getActiveCageId(), payload?.url, true);
      return manager.getSnapshot();
    }
  );

  ipcMain.handle(
    'workbench:switch-tab',
    (_event, payload: { tabId: string; cageId?: CageId }) => {
      const manager = requireBrowserManager();
      manager.switchTab(payload.tabId, payload.cageId ?? manager.getActiveCageId());
      return manager.getSnapshot();
    }
  );

  ipcMain.handle(
    'workbench:close-tab',
    async (_event, payload: { tabId?: string; cageId?: CageId }) => {
      const manager = requireBrowserManager();
      await manager.closeTab(payload?.tabId, payload?.cageId ?? manager.getActiveCageId());
      return manager.getSnapshot();
    }
  );

  ipcMain.handle('workbench:navigate', async (_event, url: string) => {
    const manager = requireBrowserManager();
    await manager.navigateActiveTab(url);
    return manager.getSnapshot();
  });

  ipcMain.handle('workbench:go-back', () => {
    const manager = requireBrowserManager();
    manager.goBack();
    return manager.getSnapshot();
  });

  ipcMain.handle('workbench:go-forward', () => {
    const manager = requireBrowserManager();
    manager.goForward();
    return manager.getSnapshot();
  });

  ipcMain.handle('workbench:reload', () => {
    const manager = requireBrowserManager();
    manager.reload(false);
    return manager.getSnapshot();
  });

  ipcMain.handle(
    'workbench:set-kill-switch',
    async (_event, payload: { cageId: CageId; engaged: boolean }) => {
      const manager = requireBrowserManager();
      await manager.setKillSwitch(payload.cageId, payload.engaged);
      return manager.getSnapshot();
    }
  );

  ipcMain.handle('workbench:set-viewport-bounds', (_event, bounds: ViewportBounds) => {
    pendingViewportBounds = bounds;
    if (browserManager) {
      browserManager.setViewportBounds(bounds);
    }
  });

  ipcMain.handle('workbench:set-modal-open', async (_event, open: boolean) => {
    if (browserManager) {
      await browserManager.setModalOverlayOpen(Boolean(open));
    }
  });

  ipcMain.handle(
    'workbench:find-in-page',
    (_event, payload: { query: string; forward?: boolean; findNext?: boolean }) => {
      browserManager?.findInPage(payload.query, payload.forward ?? true, payload.findNext ?? false);
    }
  );

  ipcMain.handle('workbench:close-find-in-page', () => {
    browserManager?.closeFindInPage();
  });

  // ===========================================================================
  // Step 1.5: Hibernation, Tab Drag Reorder, Memory Accounting & Context Menu
  // ===========================================================================
  ipcMain.handle('workbench:hibernate-cage', async (_event, payload: { cageId: CageId }) => {
    const manager = requireBrowserManager();
    await manager.hibernateCage(payload.cageId);
    return manager.getSnapshot();
  });

  ipcMain.handle('workbench:wake-cage', async (_event, payload: { cageId: CageId }) => {
    const manager = requireBrowserManager();
    await manager.wakeCage(payload.cageId);
    return manager.getSnapshot();
  });

  ipcMain.handle(
    'workbench:reorder-tabs',
    (_event, payload: { fromIndex: number; toIndex: number; cageId?: CageId }) => {
      const manager = requireBrowserManager();
      manager.reorderTabs(
        payload.fromIndex,
        payload.toIndex,
        payload.cageId ?? manager.getActiveCageId()
      );
      return manager.getSnapshot();
    }
  );

  ipcMain.handle('workbench:refresh-latency', async (_event, payload?: { cageId?: CageId }) => {
    const manager = requireBrowserManager();
    const latencyMs = await manager.refreshLatency(
      payload?.cageId ?? manager.getActiveCageId()
    );
    return {
      latencyMs,
      state: manager.getSnapshot()
    };
  });

  ipcMain.handle('workbench:get-memory-footprint', async () => {
    const manager = requireBrowserManager();
    return manager.sampleMemoryFootprint();
  });

  ipcMain.handle('workbench:set-theme-background', (_event, theme: ThemePreference) => {
    const normalized: ThemePreference = isThemePreference(theme) ? theme : 'dark';
    pendingThemeMode = normalized;
    if (nativeTheme.themeSource !== normalized) {
      nativeTheme.themeSource = normalized;
    }
    if (browserManager) {
      browserManager.setThemeBackground(normalized);
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      const useLight =
        normalized === 'light' ||
        (normalized === 'system' && !nativeTheme.shouldUseDarkColors);
      mainWindow.setBackgroundColor(useLight ? '#f7f8fa' : '#0a0c10');
    }
  });

  ipcMain.handle(
    'workbench:save-bookmarks',
    (_event, payload: { bookmarks?: BookmarkPreset[] }): WorkbenchStateSnapshot => {
      const incoming = Array.isArray(payload?.bookmarks) ? payload.bookmarks : [];
      if (browserManager) {
        return browserManager.saveBookmarks(incoming);
      }
      writeFallbackBookmarksToUserData(incoming);
      const snap = buildPreEngineWorkbenchSnapshot();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('workbench:state-changed', snap);
      }
      return snap;
    }
  );

  ipcMain.handle('workbench:reset-bookmarks', (): WorkbenchStateSnapshot => {
    if (browserManager) {
      return browserManager.resetBookmarks();
    }
    writeFallbackBookmarksToUserData(PRESET_BOOKMARKS);
    const snap = buildPreEngineWorkbenchSnapshot();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('workbench:state-changed', snap);
    }
    return snap;
  });

  ipcMain.handle(
    'workbench:show-cage-context-menu',
    async (_event, payload: { cageId: CageId }): Promise<CageContextAction | null> => {
      if (!browserManager) {
        return null;
      }
      const manager = browserManager;
      const cage = manager.findManagedCage(payload.cageId);
      const win = mainWindow;
      if (!cage || !win || win.isDestroyed()) {
        return null;
      }

      if (isAnyVerifyCliMode && queuedVerifyCageContextAction !== undefined) {
        const simulated = queuedVerifyCageContextAction;
        queuedVerifyCageContextAction = undefined;
        return simulated;
      }

      return new Promise<CageContextAction | null>((resolve) => {
        let chosen: CageContextAction | null = null;
        const canHibernate = cage.preflightStatus === 'passed' && !cage.hibernated;
        const canWake = cage.hibernated;
        const canToggleKill = cage.preflightStatus === 'passed';

        const menu = Menu.buildFromTemplate([
          {
            label: `${cage.profile.flag} ${cage.profile.name} (${cage.profile.countryCode})`,
            enabled: false
          },
          { type: 'separator' },
          {
            label: '✦ 在此笼启动 Antigravity (内置 agy CLI)',
            click: () => {
              chosen = 'launch-agy';
            }
          },
          {
            label: '在此笼启动其他 AI CLI',
            submenu: [
              {
                label: 'Claude Code (@anthropic-ai/claude-code)',
                click: () => {
                  chosen = 'launch-claude';
                }
              },
              {
                label: 'Codex CLI (@openai/codex)',
                click: () => {
                  chosen = 'launch-codex';
                }
              }
            ]
          },
          {
            label: '💻 打开此笼隔离终端 (bash)',
            click: () => {
              chosen = 'open-terminal';
            }
          },
          { type: 'separator' },
          {
            label: '加密备份 / 同步至 iCloud…',
            click: () => {
              chosen = 'sync-backup';
            }
          },
          {
            label: '编辑代理与时区配置…',
            click: () => {
              chosen = 'edit';
            }
          },
          {
            label: '重新执行锁区一致性预检',
            click: () => {
              chosen = 'retry-preflight';
            }
          },
          canWake
            ? {
                label: '唤醒并恢复浏览器视图',
                click: () => {
                  chosen = 'wake';
                }
              }
            : {
                label: '释放休眠浏览器视图（省内存）',
                enabled: canHibernate,
                click: () => {
                  chosen = 'hibernate';
                }
              },
          {
            label: cage.manualKillSwitchEngaged
              ? '恢复笼子联网（关闭手动 Kill Switch）'
              : '物理断流（开启手动 Kill Switch）',
            enabled: canToggleKill,
            click: () => {
              chosen = 'toggle-kill-switch';
            }
          },
          { type: 'separator' },
          {
            label: '删除此谷歌笼子…',
            click: () => {
              chosen = 'delete';
            }
          }
        ]);

        menu.popup({
          window: win,
          callback: () => {
            resolve(chosen);
          }
        });
      });
    }
  );

  // ===========================================================================
  // Step 1.4: CageProfile CRUD, Presets & Draft Proxy Preflight IPCs
  // ===========================================================================
  ipcMain.handle('profiles:presets', () => {
    return profileStore ? profileStore.getRegionPresets() : [...REGION_PRESETS];
  });

  ipcMain.handle('profiles:list', () => {
    return profileStore ? profileStore.listProfiles() : [];
  });

  ipcMain.handle('profiles:create', async (_event, input: CreateCageProfileInput) => {
    return requireBrowserManager().createCageProfile(input);
  });

  ipcMain.handle('profiles:update', async (_event, input: UpdateCageProfileInput) => {
    return requireBrowserManager().updateCageProfile(input, { reactivateIfActive: true });
  });

  ipcMain.handle(
    'profiles:reset-fingerprint-seed',
    async (_event, payload: { cageId?: CageId } | CageId) => {
      const cageId = typeof payload === 'string' ? payload : payload?.cageId ?? '';
      return requireBrowserManager().resetCageFingerprintSeed(cageId);
    }
  );

  ipcMain.handle('profiles:delete', async (_event, cageId: CageId) => {
    const ok = await requireBrowserManager().deleteCageProfile(cageId);
    return { deletedId: cageId, ok };
  });

  ipcMain.handle('profiles:test-proxy', async (_event, input: DraftProxyProbeInput) => {
    const manager =
      browserManager ??
      (onboardingService?.isEngineInstalled() && onboardingService.getActiveEngineDir()
        ? await ensureEngineRuntimeStarted(onboardingService.getActiveEngineDir()!, {
            onboardingOverlayActive: onboardingService.isOnboardingActive()
          })
        : requireBrowserManager());
    return manager.testDraftProxyPreflight(input);
  });

  // ===========================================================================
  // Step 2.3: Native Authorized Workspace Directory Picker & VirtioFS Mount IPCs
  // ===========================================================================
  ipcMain.handle(
    'profiles:pick-workspace-dir',
    async (): Promise<{ hostPath: string; suggestedName: string } | null> => {
      const win = mainWindow;
      const dialogOpts: Electron.OpenDialogOptions = {
        title: '选择授权挂载给此笼子的本地项目目录',
        buttonLabel: '授权此目录',
        properties: ['openDirectory', 'dontAddToRecent']
      };
      const picked =
        win && !win.isDestroyed()
          ? await dialog.showOpenDialog(win, dialogOpts)
          : await dialog.showOpenDialog(dialogOpts);
      if (picked.canceled || picked.filePaths.length === 0) {
        return null;
      }
      const canonicalPath = validateAndCanonicalizeWorkspaceHostPath(picked.filePaths[0]);
      return {
        hostPath: canonicalPath,
        suggestedName: sanitizeSuggestedMountName(path.basename(canonicalPath))
      };
    }
  );

  ipcMain.handle(
    'profiles:add-workspace-mount',
    async (_event, payload: { cageId: CageId; mount: WorkspaceMountInput }) => {
      return requireBrowserManager().addCageWorkspaceMount(payload.cageId, payload.mount);
    }
  );

  ipcMain.handle(
    'profiles:remove-workspace-mount',
    async (_event, payload: { cageId: CageId; mountNameOrId: string }) => {
      return requireBrowserManager().removeCageWorkspaceMount(
        payload.cageId,
        payload.mountNameOrId
      );
    }
  );

  // ===========================================================================
  // Step 2.4: Multi-Session PTY Stream & Clipboard Bridge IPCs
  // ===========================================================================
  ipcMain.handle('pty:create', async (_event, input?: CreatePtySessionInput) => {
    assertNotInEngineUpgradeTransaction('新建隔离终端 Bash');
    return requireBrowserManager().ptyManager.createSession(input ?? {});
  });

  ipcMain.on(
    'pty:write',
    (_event, payload: { sessionId: string; data: string | Uint8Array }) => {
      if (
        browserManager &&
        payload &&
        typeof payload.sessionId === 'string' &&
        payload.data !== undefined
      ) {
        browserManager.ptyManager.write(payload.sessionId, payload.data);
      }
    }
  );

  ipcMain.on(
    'pty:resize',
    (_event, payload: { sessionId: string; cols: number; rows: number }) => {
      if (browserManager && payload && typeof payload.sessionId === 'string') {
        browserManager.ptyManager.resize(payload.sessionId, payload.cols, payload.rows);
      }
    }
  );

  ipcMain.handle('pty:close', async (_event, payload: { sessionId: string }) => {
    if (browserManager && payload && typeof payload.sessionId === 'string') {
      await browserManager.ptyManager.closeSessionAsync(payload.sessionId);
    }
  });

  ipcMain.handle('pty:list', (_event, payload?: { cageId?: CageId }) => {
    return browserManager ? browserManager.ptyManager.listSessions(payload?.cageId) : [];
  });

  ipcMain.handle(
    'workbench:focus-main-renderer',
    (_event, payload?: { terminalFocused?: boolean }) => {
      if (browserManager) {
        browserManager.focusMainRenderer(payload?.terminalFocused ?? true);
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.focus();
      }
    }
  );

  ipcMain.on(
    'workbench:set-terminal-focused',
    (
      _event,
      payload?: { focused?: boolean; restoreWebViewFocusWhenUnfocused?: boolean }
    ) => {
      browserManager?.setTerminalFocused(
        Boolean(payload?.focused),
        Boolean(payload?.restoreWebViewFocusWhenUnfocused)
      );
    }
  );

  ipcMain.handle('workbench:clipboard-read', async () => {
    return String((await clipboard.readText()) ?? '');
  });

  ipcMain.handle('workbench:clipboard-write', async (_event, payload: { text: string }) => {
    const text = String(payload?.text ?? '');
    if (text.length === 0) {
      clipboard.clear();
    } else {
      await clipboard.writeText(text);
    }
  });

  // ===========================================================================
  // Step 3.1: Three-State Workspace Layout, Splitter Persistence & Throttling
  // ===========================================================================
  ipcMain.handle('workbench:get-layout-state', () => {
    return browserManager ? browserManager.getLayoutState() : { ...pendingLayoutState };
  });

  ipcMain.handle(
    'workbench:update-layout-state',
    (_event, patch: Partial<WorkbenchLayoutState>) => {
      pendingLayoutState = sanitizeWorkbenchLayoutState(patch ?? {}, pendingLayoutState);
      if (browserManager) {
        return browserManager.updateLayoutState(patch ?? {});
      }
      return { ...pendingLayoutState };
    }
  );

  // ===========================================================================
  // Step 3.2: Per-Cage Authorized Workspace File Tree CRUD, Finder & Context Menu
  // ===========================================================================
  ipcMain.handle('workspace-fs:list-dir', (_event, input: WorkspaceFsListDirInput) => {
    return requireBrowserManager().workspaceFileService.listDir(input);
  });

  ipcMain.handle('workspace-fs:create-file', (_event, input: WorkspaceFsCreateInput) => {
    return requireBrowserManager().workspaceFileService.createFile(input);
  });

  ipcMain.handle('workspace-fs:create-dir', (_event, input: WorkspaceFsCreateInput) => {
    return requireBrowserManager().workspaceFileService.createDir(input);
  });

  ipcMain.handle('workspace-fs:rename', (_event, input: WorkspaceFsRenameInput) => {
    return requireBrowserManager().workspaceFileService.renameEntry(input);
  });

  ipcMain.handle('workspace-fs:delete', async (_event, input: WorkspaceFsDeleteInput) => {
    return requireBrowserManager().workspaceFileService.deleteEntry(input);
  });

  ipcMain.handle(
    'workspace-fs:reveal-in-finder',
    (_event, input: WorkspaceFsRevealInput) => {
      return requireBrowserManager().workspaceFileService.revealInFinder(input);
    }
  );

  // Step 3.3: Safe Host File Read/Write + Binary/Size Guards + SHA-256 Optimistic Concurrency Lock
  ipcMain.handle(
    'workspace-fs:read-file',
    (_event, input: WorkspaceFsReadFileInput) => {
      return requireBrowserManager().workspaceFileService.readFile(input);
    }
  );

  ipcMain.handle(
    'workspace-fs:write-file',
    (_event, input: WorkspaceFsWriteFileInput) => {
      return requireBrowserManager().workspaceFileService.writeFile(input);
    }
  );

  ipcMain.handle(
    'workspace-fs:context-menu',
    async (
      _event,
      input: WorkspaceTreeContextMenuInput
    ): Promise<WorkspaceTreeContextAction | null> => {
      if (!browserManager) {
        return null;
      }
      const manager = browserManager;
      const win = mainWindow;
      if (!win || win.isDestroyed() || !input) {
        return null;
      }
      // Verify the mount belongs to the requested cage before displaying context menu
      const cage = manager.findManagedCage(input.cageId);
      const mount = cage?.profile.workspaceMounts.find((m) => m.id === input.mountId);
      if (!cage || !mount) {
        return null;
      }

      if (isAnyVerifyCliMode && queuedVerifyWorkspaceContextAction !== undefined) {
        const simulated = queuedVerifyWorkspaceContextAction;
        queuedVerifyWorkspaceContextAction = undefined;
        return simulated;
      }

      const writable = !mount.readOnly;
      const targetKind = input.targetKind;
      const relLabel = input.relativePath || `/workspace/${mount.name}`;

      return new Promise<WorkspaceTreeContextAction | null>((resolve) => {
        let chosen: WorkspaceTreeContextAction | null = null;
        let template: Electron.MenuItemConstructorOptions[];

        if (targetKind === 'mount') {
          template = [
            {
              label: `📂 ${mount.name} (/workspace/${mount.name})`,
              enabled: false
            },
            { type: 'separator' },
            {
              label: '新建文件…',
              enabled: writable,
              click: () => {
                chosen = 'new-file';
              }
            },
            {
              label: '新建文件夹…',
              enabled: writable,
              click: () => {
                chosen = 'new-folder';
              }
            },
            { type: 'separator' },
            {
              label: '刷新项目文件树',
              click: () => {
                chosen = 'refresh';
              }
            },
            {
              label: '在 Finder 中显示',
              click: () => {
                chosen = 'reveal-in-finder';
              }
            },
            { type: 'separator' },
            {
              label: '从此笼卸载目录',
              click: () => {
                chosen = 'unmount';
              }
            }
          ];
        } else if (targetKind === 'directory') {
          template = [
            {
              label: `📁 ${relLabel}`,
              enabled: false
            },
            { type: 'separator' },
            {
              label: '在此新建文件…',
              enabled: writable,
              click: () => {
                chosen = 'new-file';
              }
            },
            {
              label: '在此新建文件夹…',
              enabled: writable,
              click: () => {
                chosen = 'new-folder';
              }
            },
            { type: 'separator' },
            {
              label: '重命名…',
              enabled: writable,
              click: () => {
                chosen = 'rename';
              }
            },
            {
              label: '在 Finder 中显示',
              click: () => {
                chosen = 'reveal-in-finder';
              }
            },
            { type: 'separator' },
            {
              label: '删除文件夹…',
              enabled: writable,
              click: () => {
                chosen = 'delete';
              }
            }
          ];
        } else {
          template = [
            {
              label: `📄 ${relLabel}`,
              enabled: false
            },
            { type: 'separator' },
            {
              label: '重命名…',
              enabled: writable,
              click: () => {
                chosen = 'rename';
              }
            },
            {
              label: '在 Finder 中显示',
              click: () => {
                chosen = 'reveal-in-finder';
              }
            },
            { type: 'separator' },
            {
              label: '删除文件…',
              enabled: writable,
              click: () => {
                chosen = 'delete';
              }
            }
          ];
        }

        const menu = Menu.buildFromTemplate(template);
        menu.popup({
          window: win,
          callback: () => {
            resolve(chosen);
          }
        });
      });
    }
  );

  // ===========================================================================
  // Step 4.1: Zero-Threshold Onboarding Downloader, Offline Import & Guide IPCs
  // ===========================================================================
  ipcMain.handle('onboarding:get-state', () => {
    if (!onboardingService) {
      throw new Error('Onboarding 服务尚未初始化');
    }
    return onboardingService.getStateSnapshot();
  });

  ipcMain.handle('onboarding:run-env-check', async () => {
    if (!onboardingService) {
      throw new Error('Onboarding 服务尚未初始化');
    }
    return onboardingService.recheckEnvironment();
  });

  ipcMain.handle(
    'onboarding:set-custom-manifest-url',
    (_event, payload: { manifestUrl?: string }) => {
      if (!onboardingService) {
        throw new Error('Onboarding 服务尚未初始化');
      }
      return onboardingService.setCustomManifestUrl(payload?.manifestUrl ?? '');
    }
  );

  ipcMain.handle(
    'onboarding:start-download',
    async (_event, input?: OnboardingStartDownloadInput) => {
      if (!onboardingService) {
        throw new Error('Onboarding 服务尚未初始化');
      }
      return onboardingService.startDownload(input);
    }
  );

  ipcMain.handle('onboarding:retry-boot', async () => {
    if (!onboardingService) {
      throw new Error('Onboarding 服务尚未初始化');
    }
    return onboardingService.retryBootVerifiedEngine();
  });

  ipcMain.handle('onboarding:pause-download', async () => {
    if (!onboardingService) {
      throw new Error('Onboarding 服务尚未初始化');
    }
    return onboardingService.pauseDownload();
  });

  ipcMain.handle('onboarding:cancel-download', async () => {
    if (!onboardingService) {
      throw new Error('Onboarding 服务尚未初始化');
    }
    return onboardingService.cancelDownload();
  });

  ipcMain.handle(
    'onboarding:pick-offline-archive',
    async (): Promise<OnboardingPickedOfflineSource | null> => {
      const win = mainWindow;
      const archiveOpts: Electron.OpenDialogOptions = {
        title: '选择离线引擎安装包 (gulugulu-engine-arm64.tar.zst)',
        buttonLabel: '选择离线包',
        properties: ['openFile', 'dontAddToRecent'],
        filters: [
          { name: 'Gulugulu 引擎离线安装包 (.tar.zst)', extensions: ['zst', 'tar'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      };
      const pickedArchive =
        win && !win.isDestroyed()
          ? await dialog.showOpenDialog(win, archiveOpts)
          : await dialog.showOpenDialog(archiveOpts);
      if (pickedArchive.canceled || pickedArchive.filePaths.length === 0) {
        return null;
      }
      const archivePath = path.resolve(pickedArchive.filePaths[0]);
      const siblingManifest = path.join(path.dirname(archivePath), 'manifest.json');
      if (fs.existsSync(siblingManifest) && fs.lstatSync(siblingManifest).isFile()) {
        return {
          kind: 'archive',
          archivePath,
          manifestPath: siblingManifest
        };
      }

      const manifestOpts: Electron.OpenDialogOptions = {
        title: '选择配套的 manifest.json 校验清单文件',
        buttonLabel: '选择 manifest.json',
        defaultPath: path.dirname(archivePath),
        properties: ['openFile', 'dontAddToRecent'],
        filters: [{ name: '引擎校验清单 (manifest.json)', extensions: ['json'] }]
      };
      const pickedManifest =
        win && !win.isDestroyed()
          ? await dialog.showOpenDialog(win, manifestOpts)
          : await dialog.showOpenDialog(manifestOpts);
      if (pickedManifest.canceled || pickedManifest.filePaths.length === 0) {
        return null;
      }
      return {
        kind: 'archive',
        archivePath,
        manifestPath: path.resolve(pickedManifest.filePaths[0])
      };
    }
  );

  ipcMain.handle(
    'onboarding:pick-offline-directory',
    async (): Promise<OnboardingPickedOfflineSource | null> => {
      const win = mainWindow;
      const dirOpts: Electron.OpenDialogOptions = {
        title: '选择包含 manifest.json 与引擎文件的本地目录',
        buttonLabel: '导入此引擎目录',
        properties: ['openDirectory', 'dontAddToRecent']
      };
      const pickedDir =
        win && !win.isDestroyed()
          ? await dialog.showOpenDialog(win, dirOpts)
          : await dialog.showOpenDialog(dirOpts);
      if (pickedDir.canceled || pickedDir.filePaths.length === 0) {
        return null;
      }
      const directoryPath = path.resolve(pickedDir.filePaths[0]);
      const manifestPath = path.join(directoryPath, 'manifest.json');
      if (!fs.existsSync(manifestPath) || !fs.lstatSync(manifestPath).isFile()) {
        throw new Error(
          `所选目录未包含 manifest.json 校验清单文件：${directoryPath}`
        );
      }
      return {
        kind: 'directory',
        directoryPath,
        manifestPath
      };
    }
  );

  ipcMain.handle(
    'onboarding:import-offline',
    async (_event, input: OnboardingOfflineImportInput) => {
      if (!onboardingService) {
        throw new Error('Onboarding 服务尚未初始化');
      }
      const snap = await onboardingService.importOfflineEngine(input);
      appUpdateService?.syncWithDeployedEngineManifest();
      return snap;
    }
  );

  ipcMain.handle('onboarding:verify-installed-engine', async () => {
    if (!onboardingService) {
      throw new Error('Onboarding 服务尚未初始化');
    }
    const res = await onboardingService.reverifyActiveEngine();
    appUpdateService?.syncWithDeployedEngineManifest();
    return res;
  });

  ipcMain.handle(
    'onboarding:complete',
    async (_event, input: OnboardingCompleteInput): Promise<OnboardingCompleteResult> => {
      if (!onboardingService || !profileStore) {
        throw new Error('Onboarding 服务尚未初始化');
      }
      if (!onboardingService.isEngineInstalled()) {
        throw new Error('请先完成引擎下载或离线导入，再创建锁区笼子');
      }

      const activeEngineDir = onboardingService.getActiveEngineDir();
      if (!activeEngineDir) {
        throw new Error('未找到有效的已安装引擎目录');
      }

      const manager = await ensureEngineRuntimeStarted(activeEngineDir, {
        onboardingOverlayActive: true
      });

      if (input.mode === 'create-cage') {
        if (!input.profile) {
          throw new Error('缺少首个锁区笼子的配置参数');
        }
        const preflight = await manager.testDraftProxyPreflight({
          expectedCountry: input.profile.countryCode,
          proxy: input.profile.proxy
        });
        if (preflight.blocked || !preflight.ok) {
          return {
            ok: false,
            activeCageId: '',
            preflight,
            onboarding: onboardingService.getStateSnapshot(),
            state: manager.getSnapshot()
          };
        }

        const created = await manager.createCageProfile(input.profile);
        const onboardingSnap = onboardingService.markOnboardingCompleted();
        appUpdateService?.syncWithDeployedEngineManifest();
        manager.setOnboardingOverlayOpen(false);
        manager.switchCage(created.id);
        const activatedPreflight = await manager.activateCage(created.id);
        if (mainWindow && !mainWindow.isDestroyed()) {
          buildNativeMacMenu(manager, mainWindow);
        }
        return {
          ok: true,
          activeCageId: created.id,
          preflight: activatedPreflight,
          onboarding: onboardingSnap,
          state: manager.getSnapshot()
        };
      }

      if (input.mode === 'demo-cages') {
        await profileStore.seedDefaultDemoProfiles({ liveMode: cliOptions.liveMode });
      }
      manager.syncNewProfilesFromStore();

      const onboardingSnap = onboardingService.markOnboardingCompleted();
      appUpdateService?.syncWithDeployedEngineManifest();
      manager.setOnboardingOverlayOpen(false);
      if (manager.getCageOrder().length > 0) {
        await manager.initializeAllCages();
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        buildNativeMacMenu(manager, mainWindow);
      }
      const activeId = manager.getActiveCageId();
      const activePreflight = activeId
        ? manager.findManagedCage(activeId)?.lastPreflight ?? null
        : null;

      return {
        ok: true,
        activeCageId: activeId,
        preflight: activePreflight,
        onboarding: onboardingSnap,
        state: manager.getSnapshot()
      };
    }
  );

  // ===========================================================================
  // Step 4.2: Runtime Proxy Health Monitor, Zero-Restart Hot-Reconnect & Sleep/Wake
  // ===========================================================================
  ipcMain.handle('cage:reconnect', async (_event, input: CageReconnectInput) => {
    return requireBrowserManager().reconnectCage(input);
  });

  ipcMain.handle('cage:check-health-now', async (_event, payload?: { cageId?: CageId }) => {
    return requireBrowserManager().checkCageHealthNow(payload?.cageId);
  });

  ipcMain.handle(
    'cage:set-health-interval',
    (_event, payload: { intervalMs: number }) => {
      const manager = requireBrowserManager();
      const intervalMs = manager.setHealthMonitorIntervalMs(Number(payload?.intervalMs));
      return {
        intervalMs,
        state: manager.getSnapshot()
      };
    }
  );

  ipcMain.handle(
    'power:simulate-event',
    async (_event, payload: { event: EnginePowerEventKind }) => {
      const manager = requireBrowserManager();
      const raw = String(payload?.event ?? 'resume')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
      const normalized: EnginePowerEventKind =
        raw === 'suspend' || raw === 'network_change' ? raw : 'resume';
      await manager.handlePowerEvent(normalized, { source: 'ipc-simulate' });
      return manager.getSnapshot();
    }
  );

  // ===========================================================================
  // Dual-Layer In-App & Headless Engine Atomic Updater IPCs
  // ===========================================================================
  ipcMain.handle('updater:get-state', () => {
    if (!appUpdateService) {
      throw new Error('更新服务尚未初始化');
    }
    return appUpdateService.getStateSnapshot();
  });

  ipcMain.handle('updater:check', async (_event, options?: AppUpdaterCheckOptions) => {
    if (!appUpdateService) {
      throw new Error('更新服务尚未初始化');
    }
    return appUpdateService.checkForUpdates(options);
  });

  ipcMain.handle(
    'updater:update-settings',
    (_event, patch: AppUpdaterSettingsPatch) => {
      if (!appUpdateService) {
        throw new Error('更新服务尚未初始化');
      }
      return appUpdateService.updateSettings(patch ?? {});
    }
  );

  ipcMain.handle('updater:install-app', async () => {
    if (!appUpdateService) {
      throw new Error('更新服务尚未初始化');
    }
    return appUpdateService.downloadAndInstallAppUpdate();
  });

  ipcMain.handle('updater:install-engine', async () => {
    if (!appUpdateService) {
      throw new Error('更新服务尚未初始化');
    }
    return appUpdateService.installEngineUpdate();
  });

  ipcMain.handle('updater:cancel', async () => {
    if (!appUpdateService) {
      throw new Error('更新服务尚未初始化');
    }
    return appUpdateService.cancelActiveDownload();
  });

  ipcMain.handle('updater:open-dmg', async () => {
    if (!appUpdateService) {
      throw new Error('更新服务尚未初始化');
    }
    return appUpdateService.openVerifiedDmg();
  });

  // ===========================================================================
  // Step 5.1: Read-Only Proxy Client Scanner, Multi-Format Node Pool & Managed Single-Instance mihomo IPCs
  // ===========================================================================
  const requireProxyPoolServices = (): {
    scanner: ProxyClientScanner;
    pool: ProxyNodePoolService;
    mihomo: ManagedMihomoService;
  } => {
    if (!proxyClientScanner || !proxyNodePoolService || !managedMihomoService) {
      throw new Error('代理节点池与受控 mihomo 服务尚未完成初始化');
    }
    return {
      scanner: proxyClientScanner,
      pool: proxyNodePoolService,
      mihomo: managedMihomoService
    };
  };

  ipcMain.handle('proxy-pool:scan-clients', () => {
    const { scanner } = requireProxyPoolServices();
    return scanner.scan();
  });

  ipcMain.handle(
    'proxy-pool:import-discovered',
    (_event, input: ProxyPoolImportDiscoveredInput) => {
      const { scanner, pool } = requireProxyPoolServices();
      const configId = (input?.configId ?? '').trim();
      if (!configId) {
        throw new Error('缺少待导入客户端配置标识 (configId)');
      }
      const resolved = scanner.resolveDiscoveredForImport(
        configId,
        input?.sessionHandleId?.trim() || undefined
      );
      return pool.importPreParsedClientSource({
        clientName: resolved.clientName,
        configName: input?.name?.trim() || resolved.configName,
        subscriptionUrl: resolved.subscriptionUrl,
        parsed: resolved.parsed
      });
    }
  );

  ipcMain.handle(
    'proxy-pool:import-url',
    async (_event, input: ProxyPoolImportUrlInput) => {
      const { pool } = requireProxyPoolServices();
      return pool.importFromSubscriptionUrl(input);
    }
  );

  ipcMain.handle(
    'proxy-pool:import-file',
    async (_event, input?: ProxyPoolImportFileInput): Promise<ProxyPoolImportResult> => {
      const { pool } = requireProxyPoolServices();
      let targetPath = input?.filePath?.trim() ?? '';
      if (!targetPath) {
        const dialogOpts: Electron.OpenDialogOptions = {
          title: '选择 Clash/Mihomo YAML 或 Surge .conf 配置文件',
          properties: ['openFile'],
          filters: [
            {
              name: '代理配置文件 (.yaml, .yml, .conf)',
              extensions: ['yaml', 'yml', 'conf', 'txt', 'json']
            }
          ]
        };
        const picked =
          mainWindow && !mainWindow.isDestroyed()
            ? await dialog.showOpenDialog(mainWindow, dialogOpts)
            : await dialog.showOpenDialog(dialogOpts);
        if (picked.canceled || picked.filePaths.length === 0) {
          return {
            ok: false,
            canceled: true,
            source: null,
            importedNodes: [],
            importedCount: 0,
            skippedCount: 0,
            skippedIssues: [],
            pool: pool.getSnapshot()
          };
        }
        targetPath = picked.filePaths[0];
      }
      return pool.importFromLocalFilePath(targetPath, input?.name);
    }
  );

  ipcMain.handle(
    'proxy-pool:import-links',
    (_event, input: ProxyPoolImportLinksInput) => {
      const { pool } = requireProxyPoolServices();
      return pool.importFromShareLinks(input);
    }
  );

  ipcMain.handle(
    'proxy-pool:refresh-source',
    async (_event, payload: string | { sourceId?: string }) => {
      const { pool, mihomo } = requireProxyPoolServices();
      const sourceId =
        typeof payload === 'string'
          ? payload.trim()
          : (payload?.sourceId ?? '').trim();
      if (!sourceId) {
        throw new Error('缺少待刷新的节点来源 ID (sourceId)');
      }
      const res = await pool.refreshSource(sourceId);
      await mihomo.reconcileAfterPoolMutation();
      return res;
    }
  );

  ipcMain.handle(
    'proxy-pool:delete-source',
    async (_event, payload: string | { sourceId?: string }) => {
      const { pool, mihomo } = requireProxyPoolServices();
      const sourceId =
        typeof payload === 'string'
          ? payload.trim()
          : (payload?.sourceId ?? '').trim();
      if (!sourceId) {
        throw new Error('缺少待删除的节点来源 ID (sourceId)');
      }
      const res = pool.deleteSource(sourceId);
      await mihomo.reconcileAfterPoolMutation();
      return res;
    }
  );

  ipcMain.handle('proxy-pool:list', () => {
    proxyPoolListIpcCallCount += 1;
    const { pool } = requireProxyPoolServices();
    return pool.getSnapshot();
  });

  ipcMain.handle(
    'proxy-pool:test-latency',
    async (_event, input?: ProxyLatencyTestInput) => {
      const { mihomo } = requireProxyPoolServices();
      return mihomo.testNodesLatency(input ?? {});
    }
  );

  ipcMain.handle('proxy-pool:engine-status', () => {
    const { mihomo } = requireProxyPoolServices();
    return mihomo.getEngineStatus();
  });

  ipcMain.handle('proxy-pool:list-nics', async () => {
    const { mihomo } = requireProxyPoolServices();
    return mihomo.listEgressNics();
  });

    ipcMain.handle(
      'proxy-pool:set-egress-nic',
      async (_event, payload: string | { interfaceName?: string }) => {
        const { mihomo } = requireProxyPoolServices();
        const interfaceName =
          typeof payload === 'string' ? payload : (payload?.interfaceName ?? '');
        return mihomo.setEgressInterface(interfaceName);
      }
    );

  // ===========================================================================
  // Step 6.1: Per-Cage Isolated Multi-AI CLI Registry, Probe & Lifecycle Management IPCs
  // ===========================================================================
  ipcMain.handle(
    'cli-tools:list',
    async (_event, payload?: CageId | { cageId?: CageId }) => {
      const manager = requireBrowserManager();
      const rawCageId =
        typeof payload === 'string' ? payload : payload?.cageId;
      const targetCageId = (rawCageId ?? '').trim() || manager.getActiveCageId();
      return manager.cliToolService.listTools(targetCageId);
    }
  );

  ipcMain.handle(
    'cli-tools:uninstall',
    async (_event, payload: { cageId?: CageId; toolId: AiCliToolId }) => {
      const manager = requireBrowserManager();
      const targetCageId =
        (payload?.cageId ?? '').trim() || manager.getActiveCageId();
      return manager.cliToolService.uninstallTool(targetCageId, payload?.toolId);
    }
  );

  ipcMain.handle('cli-tools:reclaim-memory', async () => {
    const client = requireEngineClient();
    return client.reclaimMemory();
  });

  // ===========================================================================
  // Step 6.2.5: Headless Engine Idle Page-Cache Auto-Reclaim & Manual One-Click Cache Release IPC
  // ===========================================================================
  ipcMain.handle(
    'engine:reclaim-memory',
    async (): Promise<EngineReclaimMemoryResult> => {
      if (!browserManager || !engineClient) {
        return {
          ok: true,
          vmRunning: false,
          reclaimed: false,
          beforeMB: 0,
          afterMB: 0,
          reclaimedMB: 0,
          reclaimedCachedMB: 0,
          balloonPulsed: false,
          trigger: 'manual',
          skippedReason: 'vm_not_running'
        };
      }
      return browserManager.reclaimEngineMemory('manual');
    }
  );

  // ===========================================================================
  // Step 6.2.7: Unified Unsaved Draft Interception Before App Quit / Window Close
  // ===========================================================================
  ipcMain.on(
    'workbench:unsaved-before-quit-ack',
    (_event, payload: UnsavedBeforeQuitAckPayload) => {
      if (
        !payload?.requestId ||
        cancelledQuitGuardRequestIds.has(payload.requestId) ||
        !activeQuitGuardSession ||
        payload.requestId !== activeQuitGuardSession.requestId
      ) {
        if (payload?.requestId) {
          recordQuitGuardRequestCancelled({
            requestId: payload.requestId,
            reason: 'stale_or_cancelled_request'
          });
        }
        return;
      }
      activeQuitGuardSession.dirtyCount = Math.max(0, Number(payload.dirtyCount) || 0);
      if (activeQuitGuardSession.ackTimer) {
        clearTimeout(activeQuitGuardSession.ackTimer);
        activeQuitGuardSession.ackTimer = null;
      }
      if (!isAnyVerifyCliMode && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    }
  );

  ipcMain.on(
    'workbench:unsaved-before-quit-response',
    (_event, payload: UnsavedBeforeQuitResponsePayload) => {
      if (
        !payload?.requestId ||
        cancelledQuitGuardRequestIds.has(payload.requestId) ||
        !activeQuitGuardSession ||
        payload.requestId !== activeQuitGuardSession.requestId
      ) {
        if (payload?.requestId) {
          recordQuitGuardRequestCancelled({
            requestId: payload.requestId,
            reason: 'stale_or_cancelled_request'
          });
        }
        return;
      }
      activeQuitGuardSession.settle({
        proceed: payload.decision === 'proceed',
        dirtyCount: activeQuitGuardSession.dirtyCount,
        reason: payload.reason
      });
    }
  );

  // ===========================================================================
  // Step 6.2: AES-256-GCM `.gulucage` Backup, Cookie Re-Encryption & iCloud Sync
  // ===========================================================================
  const requireCageSyncService = (): CageSyncService => {
    if (!cageSyncService) {
      throw new Error('云端同步与加密备份服务尚未初始化');
    }
    return cageSyncService;
  };

  ipcMain.handle('sync:get-status', async (): Promise<CageSyncStatusSnapshot> => {
    return requireCageSyncService().getStatus();
  });

  ipcMain.handle(
    'sync:update-settings',
    async (_event, patch: CageSyncSettingsPatch): Promise<CageSyncStatusSnapshot> => {
      return requireCageSyncService().updateSettings(patch ?? {});
    }
  );

  ipcMain.handle(
    'sync:pick-directory',
    async (): Promise<{
      directoryPath: string;
      status: CageSyncStatusSnapshot;
    } | null> => {
      const syncSvc = requireCageSyncService();
      const win = mainWindow;
      const dialogOpts: Electron.OpenDialogOptions = {
        title: '选择笼子端到端加密同步目录（如 iCloud Drive / Dropbox / 外接硬盘）',
        buttonLabel: '使用此同步目录',
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent']
      };
      const picked =
        win && !win.isDestroyed()
          ? await dialog.showOpenDialog(win, dialogOpts)
          : await dialog.showOpenDialog(dialogOpts);
      if (picked.canceled || picked.filePaths.length === 0) {
        return null;
      }
      const directoryPath = path.resolve(picked.filePaths[0]);
      const status = await syncSvc.updateSettings({
        syncMode: 'custom',
        customSyncDir: directoryPath
      });
      return { directoryPath, status };
    }
  );

  ipcMain.handle('sync:push-cage', async (_event, input: CageSyncPushInput) => {
    assertNotInEngineUpgradeTransaction('云同步推送笼子');
    return requireCageSyncService().pushCage(input);
  });

  ipcMain.handle('sync:pull-cage', async (_event, input: CageSyncPullInput) => {
    assertNotInEngineUpgradeTransaction('云同步拉取笼子');
    const res = await requireCageSyncService().pullCage(input);
    if (
      res.ok &&
      res.workbenchState &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()
    ) {
      mainWindow.webContents.send('workbench:state-changed', res.workbenchState);
    }
    return res;
  });

  ipcMain.handle(
    'sync:delete-cloud-cage',
    async (_event, payload: { cageId?: CageId } | CageId) => {
      const cageId = typeof payload === 'string' ? payload : payload?.cageId ?? '';
      return requireCageSyncService().deleteCloudCage(cageId);
    }
  );

  ipcMain.handle(
    'sync:export-file',
    async (_event, input: CageSyncExportFileInput): Promise<CageSyncExportFileResult> => {
      assertNotInEngineUpgradeTransaction('离线导出加密笼子快照');
      const syncSvc = requireCageSyncService();
      let targetPath = input?.filePath?.trim() ? path.resolve(input.filePath.trim()) : '';
      if (!targetPath) {
        const win = mainWindow;
        const safeName = (input?.cageId ?? 'cage').replace(/[^a-zA-Z0-9_-]+/g, '-');
        const saveOpts: Electron.SaveDialogOptions = {
          title: '离线导出 AES-256-GCM 加密笼子备份 (.gulucage)',
          buttonLabel: '加密导出',
          defaultPath: `${safeName}.gulucage`,
          filters: [
            { name: 'Gulugulu 加密笼子快照 (.gulucage)', extensions: ['gulucage'] }
          ]
        };
        const saved =
          win && !win.isDestroyed()
            ? await dialog.showSaveDialog(win, saveOpts)
            : await dialog.showSaveDialog(saveOpts);
        if (saved.canceled || !saved.filePath) {
          return {
            ok: false,
            canceled: true,
            cageId: input?.cageId ?? '',
            filePath: null,
            status: await syncSvc.getStatus()
          };
        }
        targetPath = saved.filePath.endsWith('.gulucage')
          ? saved.filePath
          : `${saved.filePath}.gulucage`;
      }
      assertNotInEngineUpgradeTransaction('离线导出加密笼子快照');
      return syncSvc.exportToFile({
        ...input,
        resolvedFilePath: targetPath
      });
    }
  );

  ipcMain.handle(
    'sync:import-file',
    async (
      _event,
      input?: CageSyncImportFileInput
    ): Promise<CageSyncImportFileResult> => {
      assertNotInEngineUpgradeTransaction('离线导入加密笼子快照');
      const syncSvc = requireCageSyncService();
      let targetPath = input?.filePath?.trim() ? path.resolve(input.filePath.trim()) : '';
      if (!targetPath) {
        const win = mainWindow;
        const openOpts: Electron.OpenDialogOptions = {
          title: '选择要离线导入的 .gulucage 加密笼子备份文件',
          buttonLabel: '预览加密快照',
          properties: ['openFile', 'dontAddToRecent'],
          filters: [
            { name: 'Gulugulu 加密笼子快照 (.gulucage)', extensions: ['gulucage'] },
            { name: '所有文件', extensions: ['*'] }
          ]
        };
        const picked =
          win && !win.isDestroyed()
            ? await dialog.showOpenDialog(win, openOpts)
            : await dialog.showOpenDialog(openOpts);
        if (picked.canceled || picked.filePaths.length === 0) {
          return {
            ok: false,
            canceled: true,
            status: await syncSvc.getStatus()
          };
        }
        targetPath = path.resolve(picked.filePaths[0]);
        // When opened via native file dialog without explicit previewOnly=false, preview redacted header first
        if (input?.previewOnly === undefined && !input?.passphrase) {
          return syncSvc.importFromFile({
            ...input,
            previewOnly: true,
            resolvedFilePath: targetPath
          });
        }
      }

      assertNotInEngineUpgradeTransaction('离线导入加密笼子快照');
      const res = await syncSvc.importFromFile({
        ...(input ?? {}),
        resolvedFilePath: targetPath
      });
      if (
        res.ok &&
        !res.previewOnly &&
        res.workbenchState &&
        mainWindow &&
        !mainWindow.isDestroyed() &&
        !mainWindow.webContents.isDestroyed()
      ) {
        mainWindow.webContents.send('workbench:state-changed', res.workbenchState);
      }
      return res;
    }
  );

  // Step 6.3.2: Passkey Challenge Detection & Locked-Region Temporary Chrome Assistant IPCs
  ipcMain.on(
    'cage:passkey-challenge-detected',
    (event, payload?: { kind?: string; url?: string }) => {
      if (!browserManager || event.sender.isDestroyed()) {
        return;
      }
      browserManager.recordPasskeyChallengeByWebContentsId(event.sender.id, payload);
    }
  );

  ipcMain.handle(
    'passkey:launch-chrome',
    async (
      _event,
      input: PasskeyAssistantLaunchInput
    ): Promise<PasskeyAssistantLaunchResult> => {
      return requireBrowserManager().launchPasskeyChrome(input);
    }
  );

  ipcMain.handle(
    'passkey:sync-cookies',
    async (
      _event,
      payload: { cageId?: CageId } | CageId
    ): Promise<PasskeyAssistantSyncResult> => {
      const cageId = typeof payload === 'string' ? payload : payload?.cageId ?? '';
      return requireBrowserManager().syncPasskeyChromeToCage(cageId);
    }
  );

  ipcMain.handle(
    'passkey:close-chrome',
    async (
      _event,
      payload: { cageId?: CageId } | CageId
    ): Promise<PasskeyAssistantCloseResult> => {
      const cageId = typeof payload === 'string' ? payload : payload?.cageId ?? '';
      return requireBrowserManager().closePasskeyChrome(cageId);
    }
  );
}

async function bootstrap(): Promise<void> {
  if (cliOptions.verifyLiveGithubSmoke) {
    const report = await runLiveGithubReleaseSmokeTest(15000);
    if (cliOptions.verifyOutput) {
      fs.mkdirSync(path.dirname(path.resolve(cliOptions.verifyOutput)), {
        recursive: true,
        mode: 0o700
      });
      fs.writeFileSync(
        path.resolve(cliOptions.verifyOutput),
        JSON.stringify(report, null, 2) + '\n',
        'utf8'
      );
    }
    console.log(`[verify-live-github-smoke] PASS ${JSON.stringify(report)}`);
    await shutdownAllAndExit(0);
    return;
  }

  if (cliOptions.liveMode) {
    if (!process.env.CAGE_A_PROXY?.trim() || !process.env.CAGE_B_PROXY?.trim()) {
      throw new Error(
        '--live mode requires both CAGE_A_PROXY and CAGE_B_PROXY environment variables to be set.'
      );
    }
  }

  const resolvedUserDataDir = app.getPath('userData');
  const engineHostBinary = resolveEngineHostBinaryPath(
    cliOptions.repoRoot,
    cliOptions.hasExplicitRepoRoot
  );

  // Set custom Dock icon in local unpacked developer runs (`make run-desktop`);
  // packaged `Gulugulu Cage.app` natively uses `Contents/Resources/GuluguluCage.icns` via `Info.plist`.
  if (!app.isPackaged && !isAnyVerifyCliMode && process.platform === 'darwin') {
    const devIcnsPath = path.join(cliOptions.repoRoot, 'Resources', 'GuluguluCage.icns');
    if (fs.existsSync(devIcnsPath)) {
      try {
        app.dock?.setIcon(devIcnsPath);
      } catch {
        // Ignore non-GUI / icns dock icon fallback
      }
    }
  }

  onboardingService = new EngineOnboardingService({
    userDataDir: resolvedUserDataDir,
    repoRoot: cliOptions.repoRoot,
    engineHostBinaryPath: engineHostBinary,
    isPackaged: app.isPackaged,
    hasExplicitRepoRoot: cliOptions.hasExplicitRepoRoot,
    explicitEngineDir: cliOptions.explicitEngineDir,
    simulateFreshInstall: cliOptions.simulateFreshInstall,
    forceOnboarding: cliOptions.forceOnboarding,
    getExistingCageCount: () => (profileStore ? profileStore.listProfiles().length : -1),
    onProgress: (progress) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('onboarding:progress', progress);
      }
    },
    onStateChanged: () => {
      const syncedUpdaterSnap = appUpdateService
        ? appUpdateService.syncWithDeployedEngineManifest({ emit: false })
        : null;
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        if (syncedUpdaterSnap) {
          mainWindow.webContents.send('updater:state-changed', syncedUpdaterSnap);
        }
        mainWindow.webContents.send('workbench:state-changed', getCurrentWorkbenchSnapshot());
      }
    },
    onEngineReadyToBoot: async ({ engineDir, manifest, requireFreshColdBoot }) => {
      if (browserManager && engineClient) {
        await browserManager.syncAllPersistedWorkspacesWithEngine().catch(() => {});
        const vmStatus = await verifyBootedHeadlessVmHealth(engineClient, engineDir, {
          expectedManifest: manifest,
          requireFreshColdBoot
        });
        browserManager.recordEngineBootStatus(vmStatus);
        appUpdateService?.syncWithDeployedEngineManifest();
        return;
      }
      await ensureEngineRuntimeStarted(engineDir, {
        onboardingOverlayActive: onboardingService?.isOnboardingActive() ?? true,
        requireVmBoot: true,
        expectedManifest: manifest,
        requireFreshColdBoot,
        allowDuringEngineUpgrade: true
      });
      appUpdateService?.syncWithDeployedEngineManifest();
    },
    onStopEngineBeforeRollback: async () => {
      // P1-02: NEVER swallow stop failures before swapping directories back on rollback!
      if (browserManager) {
        await browserManager.stopHeadlessVM({ forceWithoutSyncError: true });
      } else if (engineClient) {
        await engineClient.stopHeadlessVM({ forceWithoutSyncError: true });
      }
      if (engineClient) {
        const postStopStatus = await engineClient.getStatus(false);
        if (postStopStatus.vm_running || postStopStatus.vm_state !== 'stopped') {
          throw new Error(
            `ENGINE_STOP_BEFORE_ROLLBACK_FAILED: 故障 VM 未能确认彻底停止 (vm_running=${String(
              postStopStatus.vm_running
            )}, vm_state=${String(postStopStatus.vm_state)})`
          );
        }
      }
    }
  });

  appUpdateService = new AppUpdateService({
    userDataDir: resolvedUserDataDir,
    currentAppVersion:
      (isAnyVerifyCliMode && process.env.GULUGULU_VERIFY_APP_VERSION?.trim()) ||
      app.getVersion(),
    isPackaged: app.isPackaged,
    backgroundRelaunch: isAnyVerifyCliMode,
    getRelaunchOpenArguments: () => {
      if (cliOptions.verifyUpdater && cliOptions.verifyPostRelaunchOutput) {
        const openArgs: string[] = [];
        for (const envKey of [
          'GULUGULU_KEYCHAIN_SERVICE',
          'GULUGULU_KEYCHAIN_PASSPHRASE',
          'GULUGULU_UPDATE_FEED_URL',
          'GULUGULU_VERIFY_TIMEOUT_MS'
        ]) {
          const val = process.env[envKey];
          if (typeof val === 'string' && val.length > 0) {
            openArgs.push('--env', `${envKey}=${val}`);
          }
        }
        openArgs.push(
          '--args',
          '--verify-updater',
          '--verify-phase',
          'post-relaunch',
          '--user-data-dir',
          resolvedUserDataDir
        );
        if (cliOptions.isolatedKeychainPath) {
          openArgs.push('--keychain-path', cliOptions.isolatedKeychainPath);
        }
        openArgs.push('--verify-output', cliOptions.verifyPostRelaunchOutput);
        return openArgs;
      }

      const forwarded: string[] = [];
      if (cliOptions.customUserDataDir) {
        forwarded.push('--user-data-dir', cliOptions.customUserDataDir);
      }
      if (cliOptions.liveMode) {
        forwarded.push('--live');
      }
      return forwarded.length > 0 ? ['--args', ...forwarded] : [];
    },
    getLocalEngineManifest: () =>
      onboardingService?.getInstalledManifestSummary() ?? null,
    confirmUnsavedDraftsBeforeInstall: async ({ lockEditorOnProceed }) => {
      const guardRes = await coordinateQuitWithRendererDraftGuard({
        dryRunNoExit: true,
        purpose: 'install-update',
        lockEditorOnProceed
      });
      return {
        proceed: guardRes.proceed,
        reason: guardRes.reason
      };
    },
    unlockEditorAfterAbortedInstall: async () => {
      setEditorAndWorkspaceQuitLock(false);
    },
    runEngineUpdateInstall: async ({ manifestUrl, signal, onProgress }) => {
      if (!onboardingService) {
        throw new Error('引擎部署服务尚未初始化');
      }
      if (signal.aborted) {
        throw new Error('ENGINE_UPDATE_CANCELLED: 用户在停机前已取消无头引擎更新');
      }

      onboardingService.setExternalEngineUpgradeLock(true);
      let shouldRestoreVmOnFailure = false;
      const previousEngineDir = onboardingService.getActiveEngineDir();
      const restorePreviousVmIfNeeded = async (): Promise<void> => {
        if (!shouldRestoreVmOnFailure || !engineClient) {
          return;
        }
        const fallbackDir = onboardingService?.getActiveEngineDir() ?? previousEngineDir;
        if (!fallbackDir || !fs.existsSync(path.join(fallbackDir, 'rootfs.ext4'))) {
          return;
        }
        const curStatus = await engineClient.getStatus(false).catch(() => null);
        if (
          curStatus?.vm_running &&
          curStatus.engine_dir &&
          path.resolve(curStatus.engine_dir) !== path.resolve(fallbackDir)
        ) {
          await engineClient
            .stopHeadlessVM({ forceWithoutSyncError: true })
            .catch(() => {});
        }
        const afterStop = await engineClient.getStatus(false).catch(() => null);
        if (!afterStop?.vm_running) {
          try {
            const restored = await verifyBootedHeadlessVmHealth(engineClient, fallbackDir);
            browserManager?.recordEngineBootStatus(restored);
          } catch {
            // Ignore VM recovery fallback error
          }
        } else {
          browserManager?.recordEngineBootStatus(afterStop);
        }
      };

      try {
        if (engineClient) {
          // P1-04 Fail-Closed Status Probe: NEVER treat status RPC failure/timeout as `wasRunning = false`!
          let st: EngineStatusSnapshot;
          try {
            st = await engineClient.getStatus(false);
          } catch (statusErr) {
            const detail =
              statusErr instanceof Error ? statusErr.message : String(statusErr);
            throw new Error(
              `ENGINE_STATUS_UNKNOWN_ABORT: 无法确认当前无头虚拟化引擎运行状态（${detail}），为防止运行中换盘或跳过数据盘刷盘校验，已安全中止本次引擎升级`
            );
          }
          if (typeof st?.vm_running !== 'boolean') {
            throw new Error(
              'ENGINE_STATUS_UNKNOWN_ABORT: 引擎宿主返回未知运行状态 (vm_running 缺失)，已安全中止本次引擎升级'
            );
          }
          const wasRunning = st.vm_running;
          shouldRestoreVmOnFailure = wasRunning;
          if (wasRunning) {
            // P1-04: Do NOT swallow sync_data_disk failures!
            // If Guest sync_data_disk fails (`abortOnSyncFailure: true`), `stopHeadlessVM` throws
            // `DATA_DISK_SYNC_FAILED` BEFORE tearing down the VM or swapping `<userData>/engine/`!
            if (browserManager) {
              await browserManager.stopHeadlessVM({ abortOnSyncFailure: true });
            } else {
              await engineClient.stopHeadlessVM({ abortOnSyncFailure: true });
            }
          }
        }

        // P1-03: If the user clicked Cancel while `stopHeadlessVM` was executing, abort immediately
        // BEFORE making a single HTTP manifest/archive request, and bring the previous engine back online!
        if (signal.aborted) {
          await restorePreviousVmIfNeeded();
          throw new Error('ENGINE_UPDATE_CANCELLED: 用户在停机阶段已取消无头引擎更新');
        }

        const resultSnap = await onboardingService.installEngineUpdateFromManifestUrl(
          manifestUrl,
          { onProgress, signal }
        );
        if (resultSnap.progress.phase !== 'ready' || !resultSnap.installedManifest) {
          await restorePreviousVmIfNeeded();
          if (resultSnap.progress.phase === 'idle' || signal.aborted) {
            throw new Error('ENGINE_UPDATE_CANCELLED: 用户已取消无头引擎更新');
          }
          throw new Error(
            resultSnap.progress.error ||
              resultSnap.progress.message ||
              '无头引擎底座更新校验未通过'
          );
        }
        return resultSnap.installedManifest;
      } finally {
        onboardingService.setExternalEngineUpgradeLock(false);
      }
    },
    cancelEngineUpdateDownload: async () => {
      await onboardingService?.cancelDownload();
    },
    onProgress: (progress) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('updater:progress', progress);
      }
    },
    onStateChanged: (updaterSnap) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('updater:state-changed', updaterSnap);
        mainWindow.webContents.send(
          'workbench:state-changed',
          getCurrentWorkbenchSnapshot()
        );
      }
    },
    onRequestGracefulQuit: async () => {
      quitConfirmedByGuard = true;
      await shutdownAllAndExit(0);
    }
  });

  const engineResolution = await onboardingService.initializeAndResolveEngine();

  keychainStore = new KeychainSecretStore({
    serviceName: cliOptions.keychainServiceName,
    isolatedKeychainPath: cliOptions.isolatedKeychainPath
  });
  proxyClientScanner = new ProxyClientScanner();
  proxyNodePoolService = new ProxyNodePoolService({
    userDataDir: resolvedUserDataDir
  });
  managedMihomoService = new ManagedMihomoService({
    userDataDir: resolvedUserDataDir,
    poolService: proxyNodePoolService,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    repoRoot: cliOptions.repoRoot
  });
  profileStore = new CageProfileStore({
    userDataDir: resolvedUserDataDir,
    keychainStore,
    poolService: proxyNodePoolService,
    mihomoService: managedMihomoService
  });
  await profileStore.initialize({
    liveMode: cliOptions.liveMode,
    skipDefaultSeed: engineResolution.onboardingRequired
  });

  cageSyncService = new CageSyncService({
    userDataDir: resolvedUserDataDir,
    keychainStore,
    getProfileStore: () => profileStore,
    getPoolService: () => proxyNodePoolService,
    getBrowserManager: () => browserManager,
    getEngineClient: () => engineClient,
    isEngineUpgradeInProgress: () => isEngineUpgradeTransactionActive(),
    getFallbackBookmarks: () => readFallbackBookmarksFromUserData(),
    saveFallbackBookmarks: (list) => writeFallbackBookmarksToUserData(list)
  });

  const isVerifyMode = isAnyVerifyCliMode;
  const preloadPath = path.join(__dirname, '..', 'preload', 'index.cjs');
  const rendererHtmlPath = path.join(__dirname, '..', 'renderer', 'index.html');

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: !isVerifyMode,
    backgroundColor: '#0a0c10',
    title: 'Gulugulu Cage',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: !isVerifyMode
    }
  });

  // P0 Architectural Security Redline: Physically deny ANY window.open() or external navigation
  // from mainWindow's workbench renderer so zero unlocked host-network BrowserWindows can EVER spawn.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!navigationUrl.startsWith('file://')) {
      event.preventDefault();
    }
  });

  mainWindow.on('close', (event) => {
    if (!shuttingDown && !quitConfirmedByGuard) {
      event.preventDefault();
      void coordinateQuitWithRendererDraftGuard();
    }
  });

  mainWindow.on('closed', () => {
    if (activeQuitGuardSession) {
      activeQuitGuardSession.settle({
        proceed: Boolean(quitConfirmedByGuard),
        dirtyCount: activeQuitGuardSession.dirtyCount,
        reason: 'window_closed'
      });
    }
    mainWindow = null;
    if (!isVerifyMode) {
      void shutdownAllAndExit(0);
    }
  });

  registerIpcHandlers();
  buildOnboardingMacMenu(mainWindow);

  // Step 4.2: Native Electron `powerMonitor` Sleep/Wake bidirectional coordination
  powerMonitor.on('suspend', () => {
    if (browserManager && !shuttingDown) {
      void browserManager
        .handlePowerEvent('suspend', { source: 'electron-powerMonitor' })
        .catch(() => {});
    }
  });
  powerMonitor.on('resume', () => {
    if (browserManager && !shuttingDown) {
      void browserManager
        .handlePowerEvent('resume', { source: 'electron-powerMonitor' })
        .catch(() => {});
    }
  });

  // Only start gulugulu-engine-host on boot if a verified engine directory already exists!
  // In fresh beginner first-launch mode (or --simulate-fresh-install with clean userData),
  // neither gulugulu-engine-host nor any WebContentsView starts until Onboarding installs <userData>/engine/.
  if (engineResolution.installed && engineResolution.engineDir) {
    if (engineResolution.onboardingRequired) {
      try {
        await ensureEngineRuntimeStarted(engineResolution.engineDir, {
          onboardingOverlayActive: true,
          requireVmBoot: true,
          expectedManifest: engineResolution.manifest
        });
      } catch (bootErr) {
        onboardingService.recordInitialBootFailure(bootErr);
      }
    } else {
      try {
        await ensureEngineRuntimeStarted(engineResolution.engineDir, {
          onboardingOverlayActive: false,
          expectedManifest: engineResolution.manifest
        });
      } catch (bootErr) {
        onboardingService.recordInitialBootFailure(bootErr);
        browserManager?.setOnboardingOverlayOpen(true);
        if (
          isAnyVerifyCliMode &&
          !cliOptions.verifyStep41 &&
          !cliOptions.verifyStep626
        ) {
          throw bootErr;
        }
      }
    }
  }

  const step33ExternalRequests: string[] = [];
  const step33ConsoleErrors: string[] = [];
  if (cliOptions.verifyStep33 || cliOptions.verifyStep44) {
    const mainWcId = mainWindow.webContents.id;
    if (cliOptions.verifyStep33) {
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
            step33ExternalRequests.push(u);
          }
        }
        callback({});
      });
    }
    mainWindow.webContents.on('console-message', (details) => {
      if (details.level === 'error') {
        step33ConsoleErrors.push(
          `${details.sourceId}:${details.lineNumber} ${details.message}`
        );
      }
    });
  }

  await mainWindow.loadFile(rendererHtmlPath);

  if (cliOptions.verifyStep14) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep14Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore,
      keychainStore,
      userDataDir: resolvedUserDataDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-1.4] PASS (mode=${report.mode}, scannedFiles=${report.crudAndKeychain.scannedFileCount}, plaintextLeaks=${report.crudAndKeychain.plaintextOccurrencesInUserData}, mismatchTargetReqs=${report.countryMismatchBreaker.targetBusinessRequestsDelta})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-1.4] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep15) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep15Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-1.5] PASS (mode=${report.mode}, 4-cage switch P99=${report.fourCageSwitch.p99Ms.toFixed(3)}ms, totalMemory=${report.memoryRedline.totalPhysFootprintMB.toFixed(1)}MB <= ${report.memoryRedline.budgetLimitMB}MB, geometryAligned=${report.viewportGeometry.allCasesAligned})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-1.5] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep22Electron) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep22ElectronVerification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-2.2-electron] PASS (mode=${report.mode}, preFreezeDeltaUsec=${report.linkedContainerFreezeThaw.preFreezeDeltaUsec}, frozen=${report.linkedContainerFreezeThaw.frozenFlagDuringHibernate}, frozenDeltaUsec=${report.linkedContainerFreezeThaw.frozenDeltaUsec}, postWakeDeltaUsec=${report.linkedContainerFreezeThaw.postWakeDeltaUsec})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-2.2-electron] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep23Electron) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep23ElectronVerification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-2.3-electron] PASS (mode=${report.mode}, inMounts=${JSON.stringify(report.guestIsolationAndSync.inVisibleWorkspaces)}, usMounts=${JSON.stringify(report.guestIsolationAndSync.usVisibleWorkspaces)}, modalRendered=${report.uiModalRendered.renderedRowForBeta})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-2.3-electron] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep24) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep24ElectronVerification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-2.4] PASS (mode=${report.mode}, autoColdBoot=${report.autoColdStartFromUi.vmAutoBootedOnTerminalOpen}, stty=${report.ptyFeaturesAndCleanReap.resize132x42SttyOutput}, agy=${report.ptyFeaturesAndCleanReap.agyVersionInXterm}, geometryCases=${report.splitGeometryCases.length}/5 aligned)`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-2.4] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep25) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep25Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-2.5] PASS (mode=${report.mode}, osc8Windows=${report.osc8AndPopupLockdown.windowCountAfterOsc8Click}, inOAuthState=${report.sameCageOAuthClosedLoop.india.receivedState}, usOAuthState=${report.sameCageOAuthClosedLoop.us.receivedState}, crossCageBlocked=${report.sameCageOAuthClosedLoop.crossCageCallbackIsolation.usToIndiaPortBlocked}, googleDebugger=${report.googleAuthNoCdpAudit.debuggerAttachedOnAccountsGoogle})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-2.5] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep31) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep31Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      repoRoot: cliOptions.repoRoot,
      userDataDir: resolvedUserDataDir,
      isolatedKeychainPath: cliOptions.isolatedKeychainPath,
      phase: cliOptions.verifyPhase,
      expectedLayoutPath: cliOptions.verifyExpectedLayout,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-3.1] PASS (phase=${report.phase}, mode=${report.mode}, geomSamples=${report.splittersAndGeometry.samples.length}, cols=${report.splittersAndGeometry.xtermColsBeforeDrag}->${report.splittersAndGeometry.xtermColsAfterWiden}, rows=${report.splittersAndGeometry.xtermRowsWithEditorOpen}->${report.splittersAndGeometry.xtermRowsWithEditorCollapsed}, oauthReveal=${report.oauthAutoRevealFromCodeMode.guestOpenUrlMountedOAuthTab && report.oauthAutoRevealFromCodeMode.osc8ClickMountedTargetTab}, persistedMatch=${report.persistenceAcrossRestart?.exactMatch ?? false})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error(`[verify-step-3.1] FAIL (phase=${report.phase}):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep32) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep32Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-3.2] PASS (mode=${report.mode}, batchCreate=${report.realtimeSync.batchCreateSyncMs}ms<300ms, batchDelete=${report.realtimeSync.batchDeleteSyncMs}ms<300ms, srcExpanded=${report.realtimeSync.expandedSrcPreservedAfterBatch}, crud=OK, crossCageBlocked=OK, symlinkEscapeBlocked=OK, watchersZeroOnTeardown=${report.securityAndWatchers.watcherZeroAfterDispose})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-3.2] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep33) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep33Verification({
      mainWindow,
      engineClient: engineClient!,
      manager: requireBrowserManager(),
      preCapturedExternalRequests: step33ExternalRequests,
      preCapturedConsoleErrors: step33ConsoleErrors,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-3.3] PASS (mode=${report.mode}, lines=${report.largeFileAndShortcuts.renderedLineCount}, workers=${report.largeFileAndShortcuts.spawnedWorkerCount}, extReqs=${report.largeFileAndShortcuts.externalRendererRequestUrls.length}, consoleErrs=${report.largeFileAndShortcuts.rendererConsoleErrors.length}, hotReload=${report.guestCollaboration.cleanHotReloadLatencyMs}ms<500ms, conflictGuard=OK, binaryGuard=OK, crossCageBlocked=OK)`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-3.3] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep41) {
    if (!engineResolution.onboardingRequired && browserManager) {
      await browserManager.initializeAllCages();
    }
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep41Verification({
      phase: cliOptions.verifyStep41Phase,
      mainWindow,
      onboardingService,
      getEngineClient: () => engineClient,
      getBrowserManager: () => browserManager,
      profileStore,
      keychainStore,
      scanner: proxyClientScanner ?? undefined,
      poolService: proxyNodePoolService ?? undefined,
      mihomoService: managedMihomoService ?? undefined,
      getProxyPoolListIpcCount: () => proxyPoolListIpcCallCount,
      repoRoot: cliOptions.repoRoot,
      userDataDir: resolvedUserDataDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(`[verify-step-4.1] PASS (phase=${report.phase})`);
      await shutdownAllAndExit(0);
    } else {
      console.error(`[verify-step-4.1] FAIL (phase=${report.phase}):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep44) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep44Verification({
      phase: cliOptions.verifyStep44Phase,
      mainWindow,
      onboardingService,
      getEngineClient: () => engineClient,
      getBrowserManager: () => browserManager,
      profileStore,
      hasExplicitRepoRoot: cliOptions.hasExplicitRepoRoot,
      userDataDir: resolvedUserDataDir,
      preCapturedConsoleErrors: step33ConsoleErrors,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(`[verify-step-4.4] PASS (phase=${report.phase})`);
      await shutdownAllAndExit(0);
    } else {
      console.error(`[verify-step-4.4] FAIL (phase=${report.phase}):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyUpdater) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const { report, awaitingExternalRelaunch } = await runUpdaterVerification({
      phase: cliOptions.verifyUpdaterPhase,
      mainWindow,
      appUpdateService: appUpdateService!,
      onboardingService,
      getEngineClient: () => engineClient,
      getBrowserManager: () => browserManager,
      profileStore,
      keychainStore,
      userDataDir: resolvedUserDataDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-updater] PASS (phase=${report.phase}, version=${report.appVersion}, awaitingRelaunch=${awaitingExternalRelaunch})`
      );
      if (!awaitingExternalRelaunch) {
        await shutdownAllAndExit(0);
      }
      // When awaitingExternalRelaunch is true, appUpdateService's 150ms timer calls shutdownAllAndExit(0)
    } else {
      console.error(`[verify-updater] FAIL (phase=${report.phase}):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep42) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep42Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      const s1 = report.scenario1ProxyDropAndHotReconnect;
      const s2 = report.scenario2SleepWakeClockAndRegionDrift;
      const s3 = report.scenario3ZeroLeakSocketAudit;
      console.log(
        `[verify-step-4.2] PASS (mode=${report.mode}, dropDetect=${s1.autoDetectedDropElapsedMs}ms, hotReconnect=${s1.hotReconnectElapsedMs}ms, suspendCut=${s2.suspendCutElapsedMs}ms, clockSync=${s2.clockSyncSnapshot?.elapsedMs ?? 0}ms [drift=${s2.clockSyncSnapshot?.driftMs ?? 0}ms], wakeResume=${s2.wake2aResumeElapsedMs}ms, manualKsPreserved=${s2.cageBManualKillSwitchStrictlyPreserved}, vzSockets=${s3.totalHypervisorPublicSockets}, hostEscapes=${s3.totalHostEscapeSockets})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-4.2] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyFingerprint) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runFingerprintIsolationVerification({
      phase: cliOptions.verifyPhase === 'pass2' ? 'pass2' : 'pass1',
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore,
      keychainStore,
      userDataDir: resolvedUserDataDir,
      stateFilePath: cliOptions.verifyExpectedLayout,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(`[verify-fingerprint] PASS (phase=${report.phase})`);
      await shutdownAllAndExit(0);
    } else {
      console.error(`[verify-fingerprint] FAIL (phase=${report.phase}):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep51) {
    if (!engineResolution.onboardingRequired && browserManager) {
      await browserManager.initializeAllCages();
    }
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep51Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore: profileStore!,
      keychainStore: keychainStore!,
      scanner: proxyClientScanner!,
      poolService: proxyNodePoolService!,
      mihomoService: managedMihomoService!,
      repoRoot: cliOptions.repoRoot,
      userDataDir: resolvedUserDataDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-5.1] PASS (idleZeroProc=${report.idleLazyLoad.mihomoRunningWhenAllManual === false}, scannedClients=${report.clientScanner.discoveredCount}, formatsParsed=${report.multiFormatPool.totalImportedNodes}, dualCageIsolated=${report.mihomoDualCageIsolation.isolatedOk}, hybridChainOk=${report.hybridTwoHopChain.endToEndOk}, ksMs=${report.hybridTwoHopChain.killSwitchWebSeverMs}/${report.hybridTwoHopChain.killSwitchCliSeverMs})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-5.1] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep52) {
    if (!engineResolution.onboardingRequired && browserManager) {
      await browserManager.initializeAllCages();
    }
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep52Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore: profileStore!,
      keychainStore: keychainStore!,
      scanner: proxyClientScanner!,
      poolService: proxyNodePoolService!,
      mihomoService: managedMihomoService!,
      repoRoot: cliOptions.repoRoot,
      userDataDir: resolvedUserDataDir,
      screenshotDir: cliOptions.screenshotDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-5.2] PASS (version=${report.appVersion}, imported=${report.modalSegmentedAndScanner.clashVergeImportedCount}, hybridChainOnline=${report.hybridChainCreationAndOnline.activatedOnline}, directBypass=${report.hybridChainCreationAndOnline.directBypassToExitCount}, standaloneNoOcclusion=${report.settingsAndStandalonePoolModal.webViewUnmountedDuringStandaloneModal}, kc25308=${report.keychainMinus25308Polish.copiedCommandExactMatch}, screenshots=${report.screenshots.length})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-5.2] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep61) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep61Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore: profileStore!,
      repoRoot: cliOptions.repoRoot,
      userDataDir: resolvedUserDataDir,
      screenshotDir: cliOptions.screenshotDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-6.1] PASS (tools=${report.registryAndInitialProbe.registeredToolIds.join(',')}, proxyReqs=${report.offlineProxyRegistryRouting.requestsViaCageAProxy}/${report.offlineProxyRegistryRouting.totalRegistryHttpRequests} [direct=${report.offlineProxyRegistryRouting.directHostBypassRequests}], claude=${report.cageAInstallLaunchAndUpgrade.claudeInitialVersion}->${report.cageAInstallLaunchAndUpgrade.claudeUpgradedVersion}, codex=${report.cageAInstallLaunchAndUpgrade.codexInstalledVersion}, cageBIsolated=${report.crossCageIsolationRedline.cageBListAllNonPreinstalledFalse}, oauth3Providers=${report.multiProviderSameCageOAuth.allThreeClosedLoopOk}, screenshots=${report.screenshots.length})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-6.1] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep626) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep626Verification({
      phase: cliOptions.verifyStep626Phase,
      mainWindow,
      onboardingService,
      appUpdateService,
      getEngineClient: () => engineClient,
      getBrowserManager: () => browserManager,
      getProfileStore: () => profileStore,
      getPoolService: () => proxyNodePoolService,
      getScanner: () => proxyClientScanner,
      getMihomoService: () => managedMihomoService,
      engineHostBinaryPath: engineHostBinary,
      repoRoot: cliOptions.repoRoot,
      userDataDir: resolvedUserDataDir,
      handoffFilePath: cliOptions.verifyExpectedLayout,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(`[verify-step-6.2.6] PASS (phase=${report.phase})`);
      await shutdownAllAndExit(0);
    } else {
      console.error(`[verify-step-6.2.6] FAIL (phase=${report.phase}):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep627) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep627Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore: profileStore!,
      appUpdateService: appUpdateService!,
      userDataDir: resolvedUserDataDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-6.2.7] PASS (trashRmCalls=${report.trashFailureGuard.rmCallsOnServiceTrashFail}/${report.trashFailureGuard.rmCallsOnUiTrashFail}, gbkHex=${report.nonUtf8EncodingGuard.gbkHexAfterUiAttempts}, tabsAfterHibernateCmdT=${report.hibernationCreateTabAndOnlineCount.tabsAfterCreateTabWhileHibernated}, onlineCount=${report.hibernationCreateTabAndOnlineCount.onlineCountBothAwake}->${report.hibernationCreateTabAndOnlineCount.onlineCountWithOneHibernated}, sleepWakeCageBOk=${report.hibernateSuspendResumeAndFaultIsolation.hibernatedCageBAutoClearedSleepGuardOnWake}, exitedBashFreshOk=${report.exitedBashReuseSkip.freshSessionEchoVerified})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-6.2.7] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep632) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep632Verification({
      mainWindow,
      manager: requireBrowserManager(),
      screenshotDir: cliOptions.screenshotDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-6.3.2] PASS (getMs=${report.passkeyDegradationAndStealth.credentialsGetElapsedMs}ms, createMs=${report.passkeyDegradationAndStealth.credentialsCreateElapsedMs}ms, mode=${report.chromeAssistantGatesAndLifecycle.userDataDirModeOctal}, visualSamples=${report.visualGeometrySamples.length}, screenshots=${report.screenshots.length})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-6.3.2] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep625) {
    if (!engineResolution.onboardingRequired && browserManager) {
      await browserManager.initializeAllCages();
    }
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep625Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      screenshotDir: cliOptions.screenshotDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-6.2.5] PASS (manualReclaimed=${report.manualReclaim.reclaimedMB}MB [${report.manualReclaim.beforeMB}MB->${report.manualReclaim.afterMB}MB], idleReclaimed=${report.idleAutoReclaim.reclaimedMB}MB [ptyAlive=${report.idleAutoReclaim.ptySessionSurvived}, count=${report.idleAutoReclaim.idleTriggerCountAfterExtraWait}], closePtyBalloon=${report.closeAllPtyAutoReclaim.finalBalloonTargetMB}MB [count=${report.closeAllPtyAutoReclaim.closeTriggerCount}], screenshots=${report.screenshots.length})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-6.2.5] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep62) {
    if (!engineResolution.onboardingRequired && browserManager) {
      await browserManager.initializeAllCages();
    }
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep62Verification({
      phase: cliOptions.verifyPhase === 'pass2' ? 'pass2' : 'pass1',
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore: profileStore!,
      keychainStore: keychainStore!,
      poolService: proxyNodePoolService!,
      syncService: cageSyncService!,
      userDataDir: resolvedUserDataDir,
      screenshotDir: cliOptions.screenshotDir,
      stateFilePath: cliOptions.verifyExpectedLayout,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-6.2] PASS (phase=${report.phase}, screenshots=${report.screenshots.length})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error(`[verify-step-6.2] FAIL (phase=${report.phase}):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep43Chain) {
    if (!engineResolution.onboardingRequired && browserManager && cliOptions.verifyPhase !== 'pass2') {
      await browserManager.initializeAllCages();
    }
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep43ChainVerification({
      phase: cliOptions.verifyPhase === 'pass2' ? 'pass2' : 'pass1',
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore,
      keychainStore,
      userDataDir: resolvedUserDataDir,
      screenshotDir: cliOptions.screenshotDir,
      stateFilePath: cliOptions.verifyExpectedLayout,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-4.3-chain] PASS (phase=${report.phase}, screenshots=${report.screenshots.length})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error(`[verify-step-4.3-chain] FAIL (phase=${report.phase}):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (cliOptions.verifyStep43) {
    if (!engineResolution.onboardingRequired && browserManager) {
      await browserManager.initializeAllCages();
    }
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep43Verification({
      mainWindow,
      engineClient: requireEngineClient(),
      manager: requireBrowserManager(),
      profileStore,
      onboardingService,
      repoRoot: cliOptions.repoRoot,
      screenshotDir: cliOptions.screenshotDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-4.3] PASS (mode=${report.mode}, screenshots=${report.screenshots.length}, topbarMaxH=${Math.max(...report.topbarSamples.map((s) => s.topbarHeightPx))}px, fileTreeTest180Truncated=${report.fileTreeAudit.atMin180Px.isTruncated}, sixDimItems=${report.preflightVisualizerAudit.itemCount}, maxOnlineSwitch=${report.preflightVisualizerAudit.onlineSwitchMaxMs.toFixed(2)}ms, transitionAll=${report.cssHygiene.transitionAllCount})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-4.3] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  if (!engineResolution.onboardingRequired && browserManager) {
    const initialUrl = cliOptions.verifyStep13
      ? cliOptions.liveMode
        ? 'https://policies.google.com/terms'
        : 'http://whoami.cage.test/inspect'
      : undefined;
    await browserManager.initializeAllCages(initialUrl);

    if (cliOptions.verifyStep13 && engineClient) {
      const report = await runStep13Verification({
        mainWindow,
        engineClient,
        manager: browserManager,
        outputPath: cliOptions.verifyOutput
      });

      if (report.ok) {
        console.log(
          `[verify-step-1.3] PASS (mode=${report.mode}, arch=${report.arch}, Chrome/${report.chromeVersion}, switch P99=${report.switchLatencyMs.p99.toFixed(3)}ms)`
        );
        await shutdownAllAndExit(0);
      } else {
        console.error('[verify-step-1.3] FAIL:');
        for (const err of report.errors) {
          console.error(`  - ${err}`);
        }
        await shutdownAllAndExit(1);
      }
    }
  }

  // Silent non-blocking startup update check (enabled by default; skipped in automated verify modes
  // so offline verification suites stay 100% deterministic; network errors degrade silently without modals).
  if (!isAnyVerifyCliMode && appUpdateService && appUpdateService.shouldAutoCheckOnStartup()) {
    const startupCheckTimer = setTimeout(() => {
      if (!shuttingDown && appUpdateService) {
        void appUpdateService.checkForUpdates({ silent: true }).catch(() => {});
      }
    }, 1500);
    startupCheckTimer.unref();
  }
}

app.on('before-quit', (event) => {
  if (!shuttingDown) {
    event.preventDefault();
    if (quitConfirmedByGuard) {
      void shutdownAllAndExit(0);
    } else {
      void coordinateQuitWithRendererDraftGuard();
    }
  }
});

app.on('window-all-closed', () => {
  void shutdownAllAndExit(0);
});

process.on('SIGINT', () => {
  void shutdownAllAndExit(0);
});

process.on('SIGTERM', () => {
  void shutdownAllAndExit(0);
});

void app
  .whenReady()
  .then(bootstrap)
  .catch(async (err: unknown) => {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    console.error(`[gulugulu-desktop] Fatal startup error:\n${msg}`);
    await shutdownAllAndExit(1);
  });
