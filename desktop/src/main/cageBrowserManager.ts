import {
  app,
  BrowserWindow,
  nativeTheme,
  session,
  WebContentsView,
  type Session
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  REGION_PRESETS
} from '../shared/regionPresets';
import {
  DEFAULT_POST_PASSKEY_SYNC_FALLBACK_URL,
  DEFAULT_REAL_NEW_TAB_URL,
  DEFAULT_WORKBENCH_LAYOUT_STATE,
  isCleanPasskeyEntryUrl,
  isGooglePasskeyChallengeUrl,
  isGoogleSessionIntermediateUrl,
  isStrictHttpsUrl,
  isThemePreference,
  MOCK_INSPECT_URL,
  PRESET_BOOKMARKS,
  sanitizeBookmarksList,
  sanitizeWorkbenchLayoutState,
  type AppUpdaterStateSnapshot,
  type BookmarkPreset,
  type CageCheckHealthResult,
  type CageHealthSnapshot,
  type CageId,
  type CageNetworkHealthState,
  type CageProfileDTO,
  type CageReconnectInput,
  type CageReconnectResult,
  type CageRegionPreset,
  type CageSingleHealthCheckResult,
  type CageStateSnapshot,
  type CreateCageProfileInput,
  type DraftProxyProbeInput,
  type EnginePowerEventKind,
  type EngineReclaimMemoryResult,
  type EngineReclaimTrigger,
  type EngineRuntimeStatus,
  type FindInPageState,
  type GateAuditRecord,
  type HostMemoryFootprintSnapshot,
  type KillSwitchLockReason,
  type OnboardingStateSnapshot,
  type PasskeyAssistantCloseResult,
  type PasskeyAssistantLaunchInput,
  type PasskeyAssistantLaunchResult,
  type PasskeyAssistantSyncResult,
  type PowerStateSnapshot,
  type PreflightFailureCode,
  type PreflightResult,
  type PreflightStatus,
  type ResolvedThemeMode,
  type TabSnapshot,
  type ThemePreference,
  type UpdateCageProfileInput,
  type ViewportBounds,
  type WorkbenchLayoutState,
  type WorkbenchStateSnapshot,
  type WorkspaceLayoutMode,
  type WorkspaceMount,
  type WorkspaceMountInput,
  type YieldedViewportSnapshot
} from '../shared/types';
import {
  CageHealthMonitor,
  DEFAULT_CAGE_HEALTH_INTERVAL_MS,
  type HealthMonitorCageTarget
} from './cageHealthMonitor';
import {
  buildLanguageListFromPreset,
  extractOAuthLoopbackCallbackPort,
  isProtectedOAuthHostUrl,
  shouldUseGoogleSignInCompatUa,
  writeCageSessionPreloadFile
} from './cageLockPreloadBuilder';
import { CageCliToolService } from './cageCliToolService';
import {
  profileToRegionPreset,
  type CageProfileStore,
  type ResolvedCageProxyEndpoints
} from './cageProfileStore';
import { CagePtyManager } from './cagePtyManager';
import {
  assertGuestPersistentDataDiskMounted,
  HEADLESS_ACTIVE_PTY_BALLOON_TARGET_MB,
  HEADLESS_IDLE_BALLOON_TARGET_MB,
  type CageContainerStatusInfo,
  type CageGatewayEndpointInfo,
  type CageKillSwitchResult,
  type CageOpenUrlNotification,
  type DestroyCageContainerResult,
  type EngineHostClient,
  type EnginePowerStateNotification,
  type EnsureCagePtyReadyRpcResult
} from './engineHostClient';
import { WorkspaceFileService } from './workspaceFileService';
import {
  PasskeyChromeAssistant,
  type ActivePasskeySessionDebugInfo
} from './passkeyChromeAssistant';

interface ManagedTab {
  id: string;
  cageId: CageId;
  view: WebContentsView;
  title: string;
  url: string;
  isLoading: boolean;
  lastError: string | null;
  gateAudit: GateAuditRecord;
  lastCleanEntryUrl: string | null;
  passkeyChallengeDetectedAt: string | null;
  passkeyChallengeUrl: string | null;
  passkeyChallengeSeq: number;
}

export interface ManagedCage {
  id: CageId;
  profile: CageProfileDTO;
  preset: CageRegionPreset;
  partition: string;
  session: Session | null;
  sessionHandlersInstalled: boolean;
  registeredPreloadScriptId: string | null;
  registeredSwPreloadScriptId: string | null;
  registeredPreloadSignature: string | null;
  preloadLockedAtMs: number;
  gateway: CageGatewayEndpointInfo | null;
  proxyRules: string;
  killSwitchEngaged: boolean;
  manualKillSwitchEngaged: boolean;
  killSwitchReasons: KillSwitchLockReason[];
  networkHealth: CageHealthSnapshot;
  sessionLocked: boolean;
  hibernated: boolean;
  hibernatedTabUrls: string[];
  hibernatedActiveIndex: number;
  pendingWakeRevalidation: boolean;
  wakePromise: Promise<void> | null;
  containerRunning: boolean;
  containerFrozen: boolean;
  containerAnchorPid: number | null;
  containerCgroupPath: string | null;
  containerMachineId: string | null;
  preflightStatus: PreflightStatus;
  lastPreflight: PreflightResult | null;
  preflightPassedAtMs: number;
  proxyBoundAtMs: number;
  sessionProxySetAtMs: number;
  geolocationDeniedHandlerAtMs: number;
  activationPromise: Promise<PreflightResult> | null;
  reconnectPromise: Promise<CageReconnectResult> | null;
  tabs: ManagedTab[];
  activeTabId: string;
  lastObservedAcceptLanguage: string | null;
  lastObservedUserAgent: string | null;
  lastObservedSecChUa: string | null;
  lastObservedSecChUaFullVersionList: string | null;
  passkeyChallengeDetectedAt: string | null;
  passkeyChallengeUrl: string | null;
  passkeyChallengeTabId: string | null;
  passkeyChallengeSeq: number;
}

export interface PendingCagePurgeRecord {
  cageId: CageId;
  partition: string;
  phase: 'purging' | 'failed';
  startedAt: string;
  updatedAt: string;
  lastError: string | null;
}

export interface CageBrowserManagerOptions {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  profileStore: CageProfileStore;
  liveMode: boolean;
  dataDiskPath?: string;
  verifyMode?: boolean;
  healthCheckIntervalMs?: number;
  initialOnboardingOverlayOpen?: boolean;
  isEngineUpgradeInProgress?: () => boolean;
  getOnboardingSnapshot?: () => OnboardingStateSnapshot;
  getUpdaterSnapshot?: () => AppUpdaterStateSnapshot;
  onStateChanged: (snapshot: WorkbenchStateSnapshot) => void;
  onLayoutChanged?: (layout: WorkbenchLayoutState) => void;
}

const ISOLATED_SHORTCUT_WORLD_ID = 999;
const DEFAULT_EMPTY_PTY_RECLAIM_DELAY_MS = 2000;
const DEFAULT_PTY_IDLE_RECLAIM_MS = 60000;

function resolvePositiveEnvMs(envName: string, fallbackMs: number, minMs: number): number {
  const raw = process.env[envName]?.trim();
  if (!raw) {
    return fallbackMs;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < minMs) {
    return fallbackMs;
  }
  return Math.round(parsed);
}

export interface AutoReclaimDiagnostics {
  emptyPtyReclaimDelayMs: number;
  ptyIdleReclaimMs: number;
  ptyIdleReclaimCooldownMs: number;
  emptyPtyTimerArmed: boolean;
  ptyIdleTimerArmed: boolean;
  reclaimInFlight: boolean;
  lastPtyActivityAt: number;
  lastReclaimedPtyActivityAt: number;
  lastReclaimCompletedAt: number;
  lastAppliedBalloonTargetMB: number;
  reclaimCounts: Record<EngineReclaimTrigger, number>;
  lastResult: EngineReclaimMemoryResult | null;
}

function guardDetachBeforeGoogleAuth(wc: Electron.WebContents, targetUrl: string): void {
  if (!wc.isDestroyed() && wc.debugger.isAttached() && isProtectedOAuthHostUrl(targetUrl)) {
    try {
      wc.debugger.detach();
    } catch {
      // Ignore detach race
    }
  }
}

export class CageBrowserManager {
  private readonly mainWindow: BrowserWindow;
  private readonly engineClient: EngineHostClient;
  public readonly profileStore: CageProfileStore;
  public readonly ptyManager: CagePtyManager;
  public readonly cliToolService: CageCliToolService;
  public readonly workspaceFileService: WorkspaceFileService;
  public readonly passkeyAssistant: PasskeyChromeAssistant;
  public readonly liveMode: boolean;
  private readonly verifyMode: boolean;
  private readonly isEngineUpgradeInProgressFn?: () => boolean;
  private readonly getOnboardingSnapshot?: () => OnboardingStateSnapshot;
  private readonly getUpdaterSnapshot?: () => AppUpdaterStateSnapshot;
  private readonly onStateChanged: (snapshot: WorkbenchStateSnapshot) => void;
  private onLayoutChanged?: (layout: WorkbenchLayoutState) => void;

  public readonly chromeVersion: string;
  public readonly chromeMajor: string;
  public readonly spoofedUserAgent: string;
  public readonly googleSignInUserAgent: string;
  public readonly spoofedSecChUa: string;
  public readonly spoofedSecChUaFullVersionList: string;
  public readonly googleSignInSecChUa: string;
  public readonly googleSignInSecChUaFullVersionList: string;
  private readonly preloadBaseDir: string;
  private readonly layoutStoreFilePath: string;
  private readonly bookmarksStoreFilePath: string;
  private readonly pendingCagePurgesFilePath: string;
  public readonly dataDiskPath: string;
  private destroyContainerOverrideForTesting:
    | ((cageId: CageId) => Promise<DestroyCageContainerResult>)
    | null = null;
  private readonly unsubscribeOpenUrl: () => void;
  private readonly unsubscribePowerState: () => void;
  private readonly onNativeThemeUpdated: () => void;
  public readonly healthMonitor: CageHealthMonitor;

  private readonly cages = new Map<CageId, ManagedCage>();
  private cageOrder: CageId[] = [];
  private activeCageId: CageId = '';
  private mountedView: WebContentsView | null = null;
  private modalOverlayOpen = false;
  private modalOverlayEpoch = 0;
  private yieldedViewportSnapshot: YieldedViewportSnapshot | null = null;
  private onboardingOverlayOpen = false;
  private terminalFocused = false;
  private lastSwitchLatencyMs: number | null = null;
  private nextTabSeq = 1;
  private nextPasskeyChallengeSeq = 1;
  private themePreference: ThemePreference = 'dark';
  private themeMode: ResolvedThemeMode = 'dark';
  private layoutState: WorkbenchLayoutState;
  private bookmarks: BookmarkPreset[];

  private powerCycleEpoch = 0;
  private lastResumeStartedAtMs = 0;
  private activeWakeRevalidationPromise: Promise<void> | null = null;
  private powerState: PowerStateSnapshot = {
    seq: 0,
    suspended: false,
    revalidating: false,
    lastEvent: null,
    lastEventSource: null,
    lastEventAt: null,
    lastClockSync: null
  };

  private viewportBounds: ViewportBounds = {
    x: 240,
    y: 116,
    width: 1140,
    height: 756
  };
  private viewportRightInset = 0;
  private viewportBottomInset = 28;

  private memoryFootprint: HostMemoryFootprintSnapshot | null = null;
  private memoryPollTimer: NodeJS.Timeout | null = null;
  private memorySampleInFlight: Promise<HostMemoryFootprintSnapshot> | null = null;
  private vmState = 'stopped';
  private vmRunning = false;
  private coldBootSeconds: number | null = null;
  private lastAppliedBalloonTargetMB = 0;
  private balloonSyncChain: Promise<void> = Promise.resolve();
  private disposed = false;
  private readonly emptyPtyReclaimDelayMs: number;
  private readonly ptyIdleReclaimMs: number;
  private readonly ptyIdleReclaimCooldownMs: number;
  private hadActiveOrPendingPtySessions = false;
  private emptyPtyReclaimTimer: NodeJS.Timeout | null = null;
  private ptyIdleReclaimTimer: NodeJS.Timeout | null = null;
  private reclaimMemoryInFlight: Promise<EngineReclaimMemoryResult> | null = null;
  private lastReclaimedPtyActivityAt = 0;
  private lastReclaimCompletedAt = 0;
  private lastReclaimResult: EngineReclaimMemoryResult | null = null;
  private readonly reclaimCounts: Record<EngineReclaimTrigger, number> = {
    manual: 0,
    all_pty_closed: 0,
    pty_idle_60s: 0,
    cli_install_completed: 0
  };

  private findInPageState: FindInPageState = {
    visible: false,
    query: '',
    activeMatchOrdinal: 0,
    matches: 0
  };

  constructor(options: CageBrowserManagerOptions) {
    this.mainWindow = options.mainWindow;
    this.engineClient = options.engineClient;
    this.profileStore = options.profileStore;
    this.liveMode = options.liveMode;
    this.verifyMode = Boolean(options.verifyMode);
    this.emptyPtyReclaimDelayMs = resolvePositiveEnvMs(
      'GULUGULU_EMPTY_PTY_RECLAIM_DELAY_MS',
      DEFAULT_EMPTY_PTY_RECLAIM_DELAY_MS,
      50
    );
    this.ptyIdleReclaimMs = resolvePositiveEnvMs(
      'GULUGULU_IDLE_RECLAIM_MS',
      DEFAULT_PTY_IDLE_RECLAIM_MS,
      200
    );
    this.ptyIdleReclaimCooldownMs = Math.max(
      150,
      Math.round(this.ptyIdleReclaimMs * 0.75)
    );
    this.onboardingOverlayOpen = Boolean(options.initialOnboardingOverlayOpen);
    this.isEngineUpgradeInProgressFn = options.isEngineUpgradeInProgress;
    this.getOnboardingSnapshot = options.getOnboardingSnapshot;
    this.getUpdaterSnapshot = options.getUpdaterSnapshot;
    this.onStateChanged = options.onStateChanged;
    this.onLayoutChanged = options.onLayoutChanged;

    this.chromeVersion = process.versions.chrome;
    this.chromeMajor = this.chromeVersion.split('.')[0] || '136';
    this.spoofedUserAgent = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${this.chromeVersion} Safari/537.36`;
    this.googleSignInUserAgent = `${this.spoofedUserAgent} Vivaldi/7.3.3635.9`;
    this.spoofedSecChUa = `"Not:A-Brand";v="8", "Chromium";v="${this.chromeMajor}", "Google Chrome";v="${this.chromeMajor}"`;
    this.spoofedSecChUaFullVersionList = `"Not:A-Brand";v="8.0.0.0", "Chromium";v="${this.chromeVersion}", "Google Chrome";v="${this.chromeVersion}"`;
    this.googleSignInSecChUa = `"Not:A-Brand";v="8", "Chromium";v="${this.chromeMajor}"`;
    this.googleSignInSecChUaFullVersionList = `"Not:A-Brand";v="8.0.0.0", "Chromium";v="${this.chromeVersion}"`;
    this.preloadBaseDir = path.join(app.getPath('userData'), 'cage-session-preloads');
    this.layoutStoreFilePath = path.join(app.getPath('userData'), 'workbench-layout.json');
    this.bookmarksStoreFilePath = path.join(app.getPath('userData'), 'bookmarks.json');
    this.pendingCagePurgesFilePath = path.join(
      app.getPath('userData'),
      'pending-cage-purges.json'
    );
    this.dataDiskPath =
      options.dataDiskPath ??
      this.engineClient.getDataDiskPath() ??
      path.join(app.getPath('userData'), 'cages-data.ext4');
    this.layoutState = this.loadPersistedLayoutState();
    this.bookmarks = this.loadPersistedBookmarks();
    this.onNativeThemeUpdated = () => {
      if (this.themePreference === 'system') {
        this.applyResolvedThemeColors();
      }
    };
    nativeTheme.on('updated', this.onNativeThemeUpdated);
    this.unsubscribeOpenUrl = this.engineClient.onCageOpenUrl((evt) => {
      void this.handleGuestOpenUrl(evt);
    });
    this.unsubscribePowerState = this.engineClient.onPowerState((evt) => {
      void this.handleDaemonPowerStateNotification(evt);
    });

    this.healthMonitor = new CageHealthMonitor({
      initialIntervalMs: options.healthCheckIntervalMs ?? DEFAULT_CAGE_HEALTH_INTERVAL_MS,
      isPaused: () =>
        this.onboardingOverlayOpen || this.powerState.suspended || this.powerState.revalidating,
      getEligibleCages: () => this.getHealthEligibleCages(),
      getTargetForCage: (cageId) => this.getHealthTargetForCage(cageId),
      probeCage: async (target, timeoutMs) => {
        const resolved = await this.profileStore.resolveUpstreamProxyEndpoints(target.cageId);
        return this.engineClient.preflightProbe({
          cage_id: target.cageId,
          expected_country: target.expectedCountry,
          upstream_proxy: resolved.upstreamUrl,
          ...(resolved.relayUrl ? { relay_proxy: resolved.relayUrl } : {}),
          timeout_ms: timeoutMs,
          enforce_kill_switch: false
        });
      },
      onCageHealthy: (cageId, preflight) => {
        const cage = this.cages.get(cageId);
        if (!cage || cage.networkHealth.state !== 'healthy') {
          return;
        }
        cage.lastPreflight = preflight;
        cage.networkHealth = {
          ...cage.networkHealth,
          consecutiveFailures: 0,
          lastHealthyAt: preflight.checkedAt,
          lastCheckedAt: preflight.checkedAt,
          lastErrorReason: null,
          lastErrorCode: null
        };
        this.emitState();
      },
      onCageTripped: async (cageId, trippedState, preflight, consecutiveFailures) => {
        const cage = this.cages.get(cageId);
        if (!cage) {
          return;
        }
        await this.tripRuntimeProtectiveLock(
          cage,
          trippedState,
          preflight,
          consecutiveFailures
        );
      }
    });

    this.ptyManager = new CagePtyManager({
      mainWindow: this.mainWindow,
      ensureCageReadyForPty: (cageId) => this.ensureCageReadyForPty(cageId),
      getActiveCageId: () => this.activeCageId,
      onSessionsChanged: () => {
        this.emitState();
        this.syncDynamicBalloonTarget();
        this.handlePtySessionLifecycleForAutoReclaim();
      },
      onCliInstallCompleted: () => {
        void this.reclaimEngineMemory('cli_install_completed').catch(() => {});
      },
      onPtyActivity: () => {
        this.schedulePtyIdleReclaimCheck();
      }
    });

    this.cliToolService = new CageCliToolService({
      engineClient: this.engineClient,
      ensureCageContainerReady: (cageId) => this.ensureCageContainerForCli(cageId)
    });

    this.workspaceFileService = new WorkspaceFileService({
      profileStore: this.profileStore,
      interceptRevealInFinder: this.verifyMode,
      onFsChanged: (evt) => {
        if (
          !this.mainWindow.isDestroyed() &&
          !this.mainWindow.webContents.isDestroyed()
        ) {
          this.mainWindow.webContents.send('workspace-fs:changed', evt);
        }
      }
    });

    this.passkeyAssistant = new PasskeyChromeAssistant({
      onSessionsChanged: () => {
        if (!this.disposed) {
          this.emitState();
        }
      }
    });

    for (const profile of this.profileStore.listProfiles()) {
      this.cages.set(profile.id, this.createManagedCageEntry(profile));
      this.cageOrder.push(profile.id);
    }
    this.activeCageId = this.cageOrder[0] ?? '';
    this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);

    // Keep WebContentsView pixel-aligned on every native macOS NSWindow resize tick.
    this.mainWindow.on('resize', () => {
      this.reclampViewportToWindow();
    });

    this.startMemoryPolling();
    this.healthMonitor.start();
  }

  private assertNotInEngineUpgrade(actionLabel: string): void {
    if (this.isEngineUpgradeInProgressFn?.()) {
      throw new Error(
        `ENGINE_UPGRADE_IN_PROGRESS: 无头隔离引擎正在执行安装或热升级事务，已暂时锁定「${actionLabel}」，请待升级完成后再试`
      );
    }
  }

  public setDestroyContainerOverrideForTesting(
    fn: ((cageId: CageId) => Promise<DestroyCageContainerResult>) | null
  ): void {
    this.destroyContainerOverrideForTesting = fn;
  }

  public getPendingCagePurges(): PendingCagePurgeRecord[] {
    try {
      if (!fs.existsSync(this.pendingCagePurgesFilePath)) {
        return [];
      }
      const parsed = JSON.parse(
        fs.readFileSync(this.pendingCagePurgesFilePath, 'utf8')
      ) as unknown;
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.filter(
        (item): item is PendingCagePurgeRecord =>
          Boolean(
            item &&
              typeof item === 'object' &&
              typeof (item as PendingCagePurgeRecord).cageId === 'string'
          )
      );
    } catch {
      return [];
    }
  }

  private writePendingCagePurges(records: PendingCagePurgeRecord[]): void {
    try {
      const dir = path.dirname(this.pendingCagePurgesFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (records.length === 0) {
        fs.rmSync(this.pendingCagePurgesFilePath, { force: true });
        return;
      }
      const tmpPath = `${this.pendingCagePurgesFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600
      });
      fs.renameSync(tmpPath, this.pendingCagePurgesFilePath);
    } catch {
      // Ignore transient disk write error during shutdown
    }
  }

  private upsertPendingCagePurge(record: PendingCagePurgeRecord): void {
    const existing = this.getPendingCagePurges().filter(
      (item) => item.cageId !== record.cageId
    );
    existing.push(record);
    this.writePendingCagePurges(existing);
  }

  private removePendingCagePurge(cageId: CageId): void {
    const remaining = this.getPendingCagePurges().filter(
      (item) => item.cageId !== cageId
    );
    this.writePendingCagePurges(remaining);
  }

  private async verifyLiveVmPersistentDataDisk(contextLabel: string): Promise<void> {
    if (!this.dataDiskPath || !this.dataDiskPath.trim()) {
      return;
    }
    const liveStatus = await this.engineClient.getStatus(true);
    assertGuestPersistentDataDiskMounted(
      {
        attached: liveStatus.guest_status?.data_disk_attached,
        mounted: liveStatus.guest_status?.data_disk_mounted,
        error: liveStatus.guest_status?.data_disk_error
      },
      this.dataDiskPath,
      contextLabel
    );
  }

  public syncNewProfilesFromStore(): void {
    for (const profile of this.profileStore.listProfiles()) {
      if (!this.cages.has(profile.id)) {
        this.cages.set(profile.id, this.createManagedCageEntry(profile));
        this.cageOrder.push(profile.id);
      }
    }
    if (!this.activeCageId && this.cageOrder.length > 0) {
      this.activeCageId = this.cageOrder[0];
      this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
    }
    this.emitState();
  }

  public emitSnapshotNow(): void {
    this.emitState();
  }

  public setOnLayoutChangedListener(listener?: (layout: WorkbenchLayoutState) => void): void {
    this.onLayoutChanged = listener;
  }

  private loadPersistedLayoutState(): WorkbenchLayoutState {
    try {
      if (!fs.existsSync(this.layoutStoreFilePath)) {
        return { ...DEFAULT_WORKBENCH_LAYOUT_STATE };
      }
      const raw = fs.readFileSync(this.layoutStoreFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<WorkbenchLayoutState>;
      return sanitizeWorkbenchLayoutState(parsed, DEFAULT_WORKBENCH_LAYOUT_STATE);
    } catch {
      return { ...DEFAULT_WORKBENCH_LAYOUT_STATE };
    }
  }

  private persistLayoutStateToDisk(state: WorkbenchLayoutState): void {
    try {
      const dir = path.dirname(this.layoutStoreFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmpPath = `${this.layoutStoreFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600
      });
      fs.renameSync(tmpPath, this.layoutStoreFilePath);
    } catch {
      // Ignore transient disk write errors during teardown
    }
  }

  public getLayoutState(): WorkbenchLayoutState {
    return { ...this.layoutState };
  }

  private loadPersistedBookmarks(): BookmarkPreset[] {
    try {
      if (!fs.existsSync(this.bookmarksStoreFilePath)) {
        return PRESET_BOOKMARKS.map((b) => ({ ...b }));
      }
      const raw = fs.readFileSync(this.bookmarksStoreFilePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return PRESET_BOOKMARKS.map((b) => ({ ...b }));
      }
      return sanitizeBookmarksList(parsed);
    } catch {
      return PRESET_BOOKMARKS.map((b) => ({ ...b }));
    }
  }

  private persistBookmarksToDisk(list: BookmarkPreset[]): void {
    try {
      const dir = path.dirname(this.bookmarksStoreFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmpPath = `${this.bookmarksStoreFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(list, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600
      });
      fs.renameSync(tmpPath, this.bookmarksStoreFilePath);
    } catch {
      // Ignore transient disk write errors during teardown
    }
  }

  public getBookmarks(): BookmarkPreset[] {
    return this.bookmarks.map((b) => ({ ...b }));
  }

  public saveBookmarks(rawBookmarks: BookmarkPreset[]): WorkbenchStateSnapshot {
    const cleaned = sanitizeBookmarksList(rawBookmarks);
    this.bookmarks = cleaned;
    this.persistBookmarksToDisk(cleaned);
    this.emitState();
    return this.getSnapshot();
  }

  public resetBookmarks(): WorkbenchStateSnapshot {
    this.bookmarks = PRESET_BOOKMARKS.map((b) => ({ ...b }));
    this.persistBookmarksToDisk(this.bookmarks);
    this.emitState();
    return this.getSnapshot();
  }

  private resolveTabBackgroundThrottling(): boolean {
    if (this.layoutState.layoutMode === 'code') {
      return Boolean(this.layoutState.suspendWebInCodeMode);
    }
    return !this.verifyMode;
  }

  private applyWebBackgroundThrottlingPolicy(): void {
    const shouldThrottle = this.resolveTabBackgroundThrottling();
    for (const cage of this.cages.values()) {
      for (const tab of cage.tabs) {
        const wc = tab.view.webContents;
        if (!wc.isDestroyed()) {
          wc.setBackgroundThrottling(shouldThrottle);
        }
      }
    }
  }

  public updateLayoutState(
    patch: Partial<WorkbenchLayoutState>,
    options?: {
      notifyRendererMode?: boolean;
      reason?: 'shortcut' | 'menu' | 'oauth' | 'ipc';
    }
  ): WorkbenchLayoutState {
    const prev = this.layoutState;
    const next = sanitizeWorkbenchLayoutState(patch, prev);
    const modeChanged = next.layoutMode !== prev.layoutMode;
    const suspendChanged = next.suspendWebInCodeMode !== prev.suspendWebInCodeMode;
    const anyChanged =
      modeChanged ||
      suspendChanged ||
      next.browserSplitRatio !== prev.browserSplitRatio ||
      next.fileTreeWidth !== prev.fileTreeWidth ||
      next.fileTreeVisible !== prev.fileTreeVisible ||
      next.editorSplitRatio !== prev.editorSplitRatio ||
      next.editorVisible !== prev.editorVisible ||
      next.splitBrowserPosition !== prev.splitBrowserPosition ||
      next.codeStackOrder !== prev.codeStackOrder ||
      next.codeModeOrientation !== prev.codeModeOrientation ||
      next.codeModeOrder !== prev.codeModeOrder ||
      next.codeModeHorizontalRatio !== prev.codeModeHorizontalRatio;

    this.layoutState = next;
    if (anyChanged || !fs.existsSync(this.layoutStoreFilePath)) {
      this.persistLayoutStateToDisk(next);
    }

    if (modeChanged || suspendChanged) {
      this.applyWebBackgroundThrottlingPolicy();
      if (next.layoutMode === 'code') {
        this.unmountCurrentView();
        this.focusMainRenderer(true);
      } else {
        if (next.layoutMode === 'web') {
          this.terminalFocused = false;
        }
        this.mountActiveTabView();
      }
      this.onLayoutChanged?.({ ...this.layoutState });
    }

    if (
      options?.notifyRendererMode &&
      !this.mainWindow.isDestroyed() &&
      !this.mainWindow.webContents.isDestroyed()
    ) {
      this.mainWindow.webContents.send('workbench:set-layout-mode', {
        mode: next.layoutMode,
        reason: options.reason ?? 'ipc',
        layout: { ...this.layoutState }
      });
    }

    if (anyChanged) {
      this.emitState();
    }
    return { ...this.layoutState };
  }

  private createManagedCageEntry(profile: CageProfileDTO): ManagedCage {
    return {
      id: profile.id,
      profile,
      preset: profileToRegionPreset(profile),
      partition: `persist:cage-${profile.id}`,
      session: null,
      sessionHandlersInstalled: false,
      registeredPreloadScriptId: null,
      registeredSwPreloadScriptId: null,
      registeredPreloadSignature: null,
      preloadLockedAtMs: 0,
      gateway: null,
      proxyRules: '',
      killSwitchEngaged: false,
      manualKillSwitchEngaged: false,
      killSwitchReasons: [],
      networkHealth: {
        state: 'healthy',
        consecutiveFailures: 0,
        lastHealthyAt: null,
        lastCheckedAt: null,
        lastErrorReason: null,
        lastErrorCode: null,
        reconnecting: false
      },
      sessionLocked: false,
      hibernated: false,
      hibernatedTabUrls: [],
      hibernatedActiveIndex: 0,
      pendingWakeRevalidation: false,
      wakePromise: null,
      containerRunning: false,
      containerFrozen: false,
      containerAnchorPid: null,
      containerCgroupPath: null,
      containerMachineId: null,
      preflightStatus: 'idle',
      lastPreflight: null,
      preflightPassedAtMs: 0,
      proxyBoundAtMs: 0,
      sessionProxySetAtMs: 0,
      geolocationDeniedHandlerAtMs: 0,
      activationPromise: null,
      reconnectPromise: null,
      tabs: [],
      activeTabId: '',
      lastObservedAcceptLanguage: null,
      lastObservedUserAgent: null,
      lastObservedSecChUa: null,
      lastObservedSecChUaFullVersionList: null,
      passkeyChallengeDetectedAt: null,
      passkeyChallengeUrl: null,
      passkeyChallengeTabId: null,
      passkeyChallengeSeq: 0
    };
  }

  private isCageUsingMockProxy(cage?: ManagedCage): boolean {
    if (!cage) {
      return !this.liveMode;
    }
    if (typeof cage.lastPreflight?.isMock === 'boolean') {
      return cage.lastPreflight.isMock;
    }
    return cage.profile.proxy.protocol === 'mock';
  }

  private resolveRealStartUrl(profile: CageProfileDTO): string {
    const candidate = profile.startUrl?.trim() ?? '';
    if (candidate && !candidate.toLowerCase().includes('whoami.cage.test')) {
      return candidate;
    }
    return (
      getRegionPreset(profile.countryCode)?.defaultStartUrl || DEFAULT_NURTURE_START_URL
    );
  }

  public getDefaultHomeUrl(cageId?: CageId): string {
    const cage = cageId ? this.cages.get(cageId) : this.cages.get(this.activeCageId);
    if (this.isCageUsingMockProxy(cage)) {
      if (cage?.profile.startUrl?.toLowerCase().includes('whoami.cage.test')) {
        return cage.profile.startUrl;
      }
      return MOCK_INSPECT_URL;
    }
    if (cage) {
      return this.resolveRealStartUrl(cage.profile);
    }
    return DEFAULT_NURTURE_START_URL;
  }

  public getNewTabDefaultUrl(cageId?: CageId): string {
    const cage = cageId ? this.cages.get(cageId) : this.cages.get(this.activeCageId);
    if (this.isCageUsingMockProxy(cage)) {
      if (cage?.profile.startUrl?.toLowerCase().includes('whoami.cage.test')) {
        return cage.profile.startUrl;
      }
      return MOCK_INSPECT_URL;
    }
    return DEFAULT_REAL_NEW_TAB_URL;
  }

  private resolveInitialActivationUrl(cage: ManagedCage, explicitUrl?: string): string {
    if (explicitUrl) {
      return explicitUrl;
    }
    if (this.isCageUsingMockProxy(cage)) {
      if (cage.profile.startUrl && cage.profile.startUrl.toLowerCase().includes('whoami.cage.test')) {
        return cage.profile.startUrl;
      }
      return MOCK_INSPECT_URL;
    }
    return this.resolveRealStartUrl(cage.profile);
  }

  public async initializeAllCages(initialUrl?: string): Promise<void> {
    const ids = [...this.cageOrder];
    await Promise.all(ids.map((cid) => this.activateCage(cid, initialUrl)));
    this.mountActiveTabView();
    this.emitState();
  }

  /**
   * Pre-flight Region Guard (Gate-before-Mount):
   * 1. Probes exit IP, ISO-2 country, ASN/org, and RTT strictly through the cage's bound upstream proxy.
   * 2. If unreachable, auth fails, or `actualCountry !== profile.countryCode`, IMMEDIATELY engages red-light
   *    circuit breaker (`preflightStatus = 'blocked'`, `killSwitchEngaged = true`, 0 WebContentsView mounted,
   *    0 target page requests).
   * 3. Only when `actualCountry === profile.countryCode` passes does it bind/unlock the session gateway,
   *    apply Step 1.3 Gate-before-Navigate CDP locks, and mount/navigate `WebContentsView`.
   */
  public async activateCage(cageId: CageId, targetUrl?: string): Promise<PreflightResult> {
    const cage = this.requireCage(cageId);
    if (cage.activationPromise) {
      return cage.activationPromise;
    }

    cage.activationPromise = (async () => {
      // P1-06: Preserve any hibernated multi-tab context (`hibernatedTabUrls` & `hibernatedActiveIndex`)
      // across preflight checks and circuit-breaker blocks so editing a hibernated cage's proxy to an
      // unreachable/mismatched node and later fixing + retrying restores 100% of original tabs & active tab!
      const pendingHibernatedUrls =
        cage.hibernatedTabUrls.length > 0 ? [...cage.hibernatedTabUrls] : null;
      const pendingHibernatedActiveIdx = pendingHibernatedUrls
        ? Math.min(
            Math.max(0, cage.hibernatedActiveIndex),
            pendingHibernatedUrls.length - 1
          )
        : 0;
      const hasHibernatedRestoreContext = Boolean(
        pendingHibernatedUrls && pendingHibernatedUrls.length > 0
      );

      // Gate-before-Mount: detach any active view & sever any prior tabs before probing.
      this.teardownCageTabs(cage);
      if (hasHibernatedRestoreContext && pendingHibernatedUrls) {
        cage.hibernated = true;
        cage.hibernatedTabUrls = pendingHibernatedUrls;
        cage.hibernatedActiveIndex = pendingHibernatedActiveIdx;
      } else {
        cage.hibernated = false;
        cage.hibernatedTabUrls = [];
        cage.hibernatedActiveIndex = 0;
      }
      cage.sessionLocked = false;
      cage.preflightStatus = 'checking';
      if (this.activeCageId === cageId) {
        this.unmountCurrentView();
      }
      if (cage.session) {
        await cage.session.closeAllConnections().catch(() => {});
      }
      this.emitState();

      let resolvedEndpoints: ResolvedCageProxyEndpoints;
      try {
        resolvedEndpoints = await this.profileStore.resolveUpstreamProxyEndpoints(cageId);
      } catch (err) {
        const failedResult: PreflightResult = {
          cageId,
          ok: false,
          blocked: true,
          code: 'INVALID_PROXY_CONFIG',
          expectedCountry: cage.profile.countryCode,
          actualCountry: null,
          exitIp: null,
          city: null,
          asn: null,
          org: null,
          dnsPop: null,
          latencyMs: null,
          probeSource: null,
          redactedProxy: cage.profile.redactedProxyUrl,
          reason: err instanceof Error ? err.message : String(err),
          checkedAt: new Date().toISOString()
        };
        await this.enforceCircuitBreakerBlock(cage, failedResult);
        return failedResult;
      }

      const rawPreflight = await this.engineClient.preflightProbe({
        cage_id: cageId,
        expected_country: cage.profile.countryCode,
        upstream_proxy: resolvedEndpoints.upstreamUrl,
        ...(resolvedEndpoints.relayUrl ? { relay_proxy: resolvedEndpoints.relayUrl } : {}),
        enforce_kill_switch: true
      });
      const usesPool =
        cage.profile.proxy.exitSource === 'pool' ||
        cage.profile.proxy.relaySource === 'pool';
      const preflight: PreflightResult = usesPool
        ? { ...rawPreflight, redactedProxy: resolvedEndpoints.redactedUrl }
        : rawPreflight;

      // Guard against concurrent profile deletion while preflight RPC was in-flight.
      if (!this.cages.has(cageId)) {
        return preflight;
      }

      if (
        preflight.blocked ||
        !preflight.ok ||
        preflight.actualCountry !== cage.profile.countryCode
      ) {
        const normalizedBlock: PreflightResult = {
          ...preflight,
          ok: false,
          blocked: true,
          code: preflight.code === 'OK' ? 'COUNTRY_MISMATCH' : preflight.code
        };
        await this.enforceCircuitBreakerBlock(cage, normalizedBlock);
        return normalizedBlock;
      }

      // Pre-flight Region Guard PASSED! Record verified telemetry and proceed to Gate-before-Navigate.
      cage.preflightStatus = 'passed';
      cage.lastPreflight = preflight;
      cage.preflightPassedAtMs = performance.now();
      cage.pendingWakeRevalidation = false;
      cage.networkHealth = {
        state: 'healthy',
        consecutiveFailures: 0,
        lastHealthyAt: preflight.checkedAt,
        lastCheckedAt: preflight.checkedAt,
        lastErrorReason: null,
        lastErrorCode: null,
        reconnecting: false
      };
      this.healthMonitor.resetFailures(cage.id);

      await this.lockCageSessionWithUpstream(
        cage,
        resolvedEndpoints.upstreamUrl,
        resolvedEndpoints.relayUrl
      );
      await this.syncContainerFreezeState(cage, 'thaw');

      if (hasHibernatedRestoreContext && pendingHibernatedUrls && !targetUrl) {
        try {
          for (let i = 0; i < pendingHibernatedUrls.length; i++) {
            await this.createTabInternal(
              cage,
              pendingHibernatedUrls[i],
              i === pendingHibernatedActiveIdx
            );
          }
        } catch (restoreErr) {
          this.teardownCageTabs(cage);
          cage.hibernated = true;
          cage.hibernatedTabUrls = pendingHibernatedUrls;
          cage.hibernatedActiveIndex = pendingHibernatedActiveIdx;
          this.emitState();
          throw restoreErr;
        }
        const chosenRestored =
          cage.tabs[pendingHibernatedActiveIdx] ?? cage.tabs[0] ?? null;
        if (chosenRestored) {
          cage.activeTabId = chosenRestored.id;
        }
        cage.hibernated = false;
        cage.hibernatedTabUrls = [];
        cage.hibernatedActiveIndex = 0;
      } else {
        cage.hibernated = false;
        cage.hibernatedTabUrls = [];
        cage.hibernatedActiveIndex = 0;
        if (cage.tabs.length === 0) {
          const openUrl = this.resolveInitialActivationUrl(cage, targetUrl);
          await this.createTabInternal(cage, openUrl, true);
        } else if (targetUrl) {
          await this.navigateActiveTab(targetUrl, cageId);
        }
      }

      if (this.activeCageId === cageId) {
        this.mountActiveTabView();
      }
      this.emitState();
      this.scheduleMemoryRefresh();
      return preflight;
    })();

    try {
      return await cage.activationPromise;
    } finally {
      cage.activationPromise = null;
    }
  }

  private async enforceCircuitBreakerBlock(
    cage: ManagedCage,
    preflight: PreflightResult
  ): Promise<void> {
    await this.passkeyAssistant.closeForCage(cage.id).catch(() => false);
    this.ptyManager.closeAllForCage(cage.id);
    this.teardownCageTabs(cage);
    if (cage.hibernatedTabUrls.length > 0) {
      // P1-06: Preserve hibernated tab URLs & active tab index when wake/preflight is blocked!
      cage.hibernated = true;
      cage.hibernatedActiveIndex = Math.min(
        Math.max(0, cage.hibernatedActiveIndex),
        cage.hibernatedTabUrls.length - 1
      );
    } else {
      cage.hibernated = false;
      cage.hibernatedTabUrls = [];
      cage.hibernatedActiveIndex = 0;
    }
    cage.pendingWakeRevalidation = false;
    cage.preflightStatus = 'blocked';
    cage.lastPreflight = preflight;
    cage.killSwitchEngaged = true;
    cage.sessionLocked = false;
    const protectiveReason: KillSwitchLockReason =
      preflight.code === 'COUNTRY_MISMATCH' ? 'region_drift' : 'proxy_dropped';
    if (!cage.killSwitchReasons.includes(protectiveReason)) {
      cage.killSwitchReasons = [...cage.killSwitchReasons, protectiveReason];
    }

    if (cage.gateway) {
      const ks = await this.engineClient
        .setKillSwitch(cage.id, true, { reason: protectiveReason })
        .catch(() => null);
      if (ks) {
        this.applyKillSwitchResultToCage(cage, ks);
      }
    }
    if (cage.session) {
      await cage.session.closeAllConnections().catch(() => {});
    }
    if (this.activeCageId === cage.id) {
      this.unmountCurrentView();
    }
    this.emitState();
  }

  public async testDraftProxyPreflight(input: DraftProxyProbeInput): Promise<PreflightResult> {
    const expectedCountry = input.expectedCountry.trim().toUpperCase();
    let resolved: ResolvedCageProxyEndpoints;
    try {
      resolved = await this.profileStore.resolveDraftUpstreamProxyEndpoints(
        input.proxy,
        input.cageId
      );
    } catch (err) {
      return {
        cageId: input.cageId ?? 'draft-probe',
        ok: false,
        blocked: true,
        code: 'INVALID_PROXY_CONFIG',
        expectedCountry,
        actualCountry: null,
        exitIp: null,
        city: null,
        timezone: null,
        asn: null,
        org: null,
        dnsPop: null,
        latencyMs: null,
        probeSource: null,
        redactedProxy: '',
        reason: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString()
      };
    }

    try {
      const probeRes = await this.engineClient.preflightProbe({
        cage_id: input.cageId ?? 'draft-probe',
        expected_country: expectedCountry,
        upstream_proxy: resolved.upstreamUrl,
        ...(resolved.relayUrl ? { relay_proxy: resolved.relayUrl } : {}),
        enforce_kill_switch: false
      });
      const usesPool =
        input.proxy.exitSource === 'pool' || input.proxy.relaySource === 'pool';
      return usesPool
        ? { ...probeRes, redactedProxy: resolved.redactedUrl }
        : probeRes;
    } finally {
      if (resolved.releaseEphemeral) {
        await resolved.releaseEphemeral().catch(() => {});
      }
    }
  }

  /**
   * Gate-before-Navigate Phase 1 (Session Level):
   * Runs strictly AFTER Pre-flight Region Guard has passed (`cage.preflightStatus === 'passed'`).
   */
  public async ensureCageSessionLocked(cageId: CageId): Promise<void> {
    const cage = this.requireCage(cageId);
    if (cage.preflightStatus === 'passed' && cage.sessionLocked) {
      return;
    }
    const preflight = await this.activateCage(cageId);
    if (preflight.blocked || !preflight.ok) {
      throw new Error(
        `Pre-flight Region Guard blocked cage '${cageId}' (${preflight.code}): ${preflight.reason}`
      );
    }
  }

  private applyCageSessionLocaleLock(ses: Session, cage: ManagedCage): void {
    const desiredLanguages = buildLanguageListFromPreset(
      cage.preset.locale,
      cage.preset.acceptLanguage
    );
    // Electron's `ses.setUserAgent(ua, acceptLanguages)` requires a comma-separated
    // ordered list of clean language codes without `;q=` weights (e.g. "en-IN,en").
    ses.setUserAgent(this.spoofedUserAgent, desiredLanguages.join(','));

    try {
      const available = Array.isArray(ses.availableSpellCheckerLanguages)
        ? ses.availableSpellCheckerLanguages
        : [];
      if (available.length > 0) {
        const availableByLower = new Map<string, string>();
        for (const code of available) {
          if (typeof code === 'string' && code.trim()) {
            availableByLower.set(code.trim().toLowerCase(), code);
          }
        }
        const matched: string[] = [];
        for (const candidate of desiredLanguages) {
          const hit = availableByLower.get(candidate.toLowerCase());
          if (hit && !matched.includes(hit)) {
            matched.push(hit);
          }
        }
        if (matched.length === 0) {
          const fallbackEn =
            availableByLower.get('en-us') ?? availableByLower.get('en');
          if (fallbackEn) {
            matched.push(fallbackEn);
          }
        }
        if (matched.length > 0) {
          ses.setSpellCheckerLanguages(matched);
        }
      }
    } catch {
      // Silently degrade on macOS / builds where native NSSpellChecker rejects explicit language lists
    }
  }

  private async lockCageSessionWithUpstream(
    cage: ManagedCage,
    upstreamProxy: string,
    relayProxy?: string
  ): Promise<void> {
    const gw = await this.engineClient.bindGateway({
      cage_id: cage.id,
      upstream_proxy: upstreamProxy,
      ...(relayProxy ? { relay_proxy: relayProxy } : {}),
      kill_switch_engaged: false
    });
    this.applyGatewayEndpointToCage(cage, gw);
    cage.proxyBoundAtMs = performance.now();

    const ses = cage.session ?? session.fromPartition(cage.partition);
    cage.session = ses;
    this.applyCageSessionLocaleLock(ses, cage);

    const proxyRules = `socks5://127.0.0.1:${gw.local_proxy_port}`;
    await ses.setProxy({
      mode: 'fixed_servers',
      proxyRules,
      proxyBypassRules: '<-loopback>'
    });
    await ses.closeAllConnections();

    const resolved = await ses.resolveProxy('https://gemini.google.com/app');
    if (
      !resolved.startsWith(`SOCKS5 127.0.0.1:${gw.local_proxy_port}`) ||
      resolved.includes('DIRECT')
    ) {
      throw new Error(
        `Gate-before-Navigate proxy verification failed for ${cage.id}: expected SOCKS5 127.0.0.1:${gw.local_proxy_port} without DIRECT, got '${resolved}'`
      );
    }
    cage.proxyRules = proxyRules;
    cage.sessionProxySetAtMs = performance.now();

    if (!cage.sessionHandlersInstalled) {
      ses.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };
        let hadSecChUa = false;
        let hadFullVersionList = false;
        let hadFullVersion = false;

        for (const key of Object.keys(headers)) {
          const lower = key.toLowerCase();
          if (lower === 'accept-language' || lower === 'user-agent') {
            delete headers[key];
          } else if (lower === 'sec-ch-ua') {
            hadSecChUa = true;
            delete headers[key];
          } else if (lower === 'sec-ch-ua-full-version-list') {
            hadFullVersionList = true;
            delete headers[key];
          } else if (lower === 'sec-ch-ua-full-version') {
            hadFullVersion = true;
            delete headers[key];
          } else if (lower === 'sec-ch-ua-mobile' || lower === 'sec-ch-ua-platform') {
            delete headers[key];
          }
        }

        const useSignInCompatUa = shouldUseGoogleSignInCompatUa(
          details.url,
          details.referrer
        );
        headers['User-Agent'] = useSignInCompatUa
          ? this.googleSignInUserAgent
          : this.spoofedUserAgent;
        headers['Accept-Language'] = cage.preset.acceptLanguage;

        const lowerUrl = details.url.toLowerCase();
        const isSecureOrLocal =
          lowerUrl.startsWith('https://') ||
          lowerUrl.startsWith('http://localhost') ||
          lowerUrl.startsWith('http://127.0.0.1');

        if (isSecureOrLocal || hadSecChUa) {
          headers['Sec-CH-UA'] = useSignInCompatUa
            ? this.googleSignInSecChUa
            : this.spoofedSecChUa;
          headers['Sec-CH-UA-Mobile'] = '?0';
          headers['Sec-CH-UA-Platform'] = '"macOS"';
          if (hadFullVersionList || useSignInCompatUa) {
            headers['Sec-CH-UA-Full-Version-List'] = useSignInCompatUa
              ? this.googleSignInSecChUaFullVersionList
              : this.spoofedSecChUaFullVersionList;
          }
          if (hadFullVersion) {
            headers['Sec-CH-UA-Full-Version'] = `"${this.chromeVersion}"`;
          }
        }

        cage.lastObservedUserAgent = headers['User-Agent'];
        cage.lastObservedAcceptLanguage = headers['Accept-Language'];
        cage.lastObservedSecChUa = headers['Sec-CH-UA'] ?? cage.lastObservedSecChUa;
        cage.lastObservedSecChUaFullVersionList =
          headers['Sec-CH-UA-Full-Version-List'] ?? cage.lastObservedSecChUaFullVersionList;
        callback({ requestHeaders: headers });
      });

      // Unconditionally and permanently deny HTML5 Geolocation so macOS CoreLocation / Wi-Fi BSSID is NEVER touched.
      ses.setPermissionCheckHandler((_webContents, permission) => {
        if (permission === 'geolocation' || permission === 'geolocation-approximate') {
          return false;
        }
        return true;
      });
      ses.setPermissionRequestHandler((_webContents, permission, callback) => {
        if (permission === 'geolocation' || permission === 'geolocation-approximate') {
          callback(false);
          return;
        }
        callback(true);
      });

      cage.sessionHandlersInstalled = true;
    }

    cage.geolocationDeniedHandlerAtMs = performance.now();

    // Register per-cage Main-World IANA Timezone, Locale & Hardware Fingerprint session preload (`0600`)
    // across all frames WITHOUT attaching CDP `wc.debugger`, eliminating Google BotGuard `/v3/signin/rejected`.
    this.syncCageSessionPreload(cage, ses);
    cage.preloadLockedAtMs = performance.now();
    cage.sessionLocked = true;
  }

  private syncCageSessionPreload(cage: ManagedCage, explicitSession?: Session): void {
    const ses = explicitSession ?? cage.session;
    if (!ses) {
      return;
    }
    const languages = buildLanguageListFromPreset(
      cage.preset.locale,
      cage.preset.acceptLanguage
    );
    const fingerprintIsolationEnabled = cage.profile.fingerprintIsolationEnabled !== false;
    const fingerprintSeed = cage.profile.fingerprintSeed ?? '';
    const preloadSig = JSON.stringify({
      v: 6,
      tz: cage.preset.timezone,
      locale: cage.preset.locale,
      languages,
      signInUa: this.googleSignInUserAgent,
      fpEnabled: fingerprintIsolationEnabled,
      fpSeed: fingerprintSeed
    });
    if (
      !cage.registeredPreloadScriptId ||
      cage.registeredPreloadSignature !== preloadSig
    ) {
      if (cage.registeredPreloadScriptId) {
        try {
          ses.unregisterPreloadScript(cage.registeredPreloadScriptId);
        } catch {
          // Ignore stale preload id
        }
        cage.registeredPreloadScriptId = null;
      }
      if (cage.registeredSwPreloadScriptId) {
        try {
          ses.unregisterPreloadScript(cage.registeredSwPreloadScriptId);
        } catch {
          // Ignore stale service-worker preload id
        }
        cage.registeredSwPreloadScriptId = null;
      }
      const preloadPath = writeCageSessionPreloadFile(this.preloadBaseDir, {
        cageId: cage.id,
        timezone: cage.preset.timezone,
        locale: cage.preset.locale,
        languages,
        googleSignInUserAgent: this.googleSignInUserAgent,
        fingerprintSeed,
        fingerprintIsolationEnabled
      });
      cage.registeredPreloadScriptId = ses.registerPreloadScript({
        type: 'frame',
        filePath: preloadPath
      });
      try {
        cage.registeredSwPreloadScriptId = ses.registerPreloadScript({
          type: 'service-worker',
          filePath: preloadPath
        });
      } catch {
        cage.registeredSwPreloadScriptId = null;
      }
      cage.registeredPreloadSignature = preloadSig;
    }
  }

  private async reloadCageTabsForPreloadUpdate(
    cage: ManagedCage,
    timeoutMs = 5000
  ): Promise<void> {
    const liveTabs = cage.tabs.filter((t) => !t.view.webContents.isDestroyed());
    if (liveTabs.length === 0) {
      return;
    }
    await Promise.all(
      liveTabs.map(
        (tab) =>
          new Promise<void>((resolve) => {
            const wc = tab.view.webContents;
            if (wc.isDestroyed()) {
              resolve();
              return;
            }
            const curUrl = wc.getURL();
            if (!curUrl || curUrl === 'about:blank') {
              resolve();
              return;
            }
            let settled = false;
            const finish = () => {
              if (settled) {
                return;
              }
              settled = true;
              clearTimeout(timer);
              if (!wc.isDestroyed()) {
                wc.removeListener('did-stop-loading', finish);
                wc.removeListener('did-fail-load', finish);
              }
              resolve();
            };
            const timer = setTimeout(finish, timeoutMs);
            wc.once('did-stop-loading', finish);
            wc.once('did-fail-load', finish);
            try {
              wc.reload();
            } catch {
              finish();
            }
          })
      )
    );
  }

  // ===========================================================================
  // CageProfile CRUD Integration
  // ===========================================================================

  public async createCageProfile(input: CreateCageProfileInput): Promise<CageProfileDTO> {
    const created = await this.profileStore.createProfile(input);
    const managed = this.createManagedCageEntry(created);
    this.cages.set(created.id, managed);
    this.cageOrder.push(created.id);
    if (!this.activeCageId) {
      this.activeCageId = created.id;
    }
    await this.reconcileCageWorkspaceMountsWithEngine(created.id, [], created.workspaceMounts);
    this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
    this.emitState();
    return created;
  }

  public async updateCageProfile(
    input: UpdateCageProfileInput,
    options: { reactivateIfActive?: boolean } = { reactivateIfActive: true }
  ): Promise<CageProfileDTO> {
    const cage = this.requireCage(input.id);
    const prev = cage.profile;
    const updated = await this.profileStore.updateProfile(input);

    const regionIdentityChanged =
      prev.countryCode !== updated.countryCode ||
      prev.timezone !== updated.timezone ||
      prev.locale !== updated.locale ||
      prev.acceptLanguage !== updated.acceptLanguage;
    const fingerprintChanged =
      prev.fingerprintSeed !== updated.fingerprintSeed ||
      (prev.fingerprintIsolationEnabled !== false) !==
        (updated.fingerprintIsolationEnabled !== false);
    const proxyChanged = input.proxy !== undefined;
    const securityCriticalChanged = regionIdentityChanged || proxyChanged;

    cage.profile = updated;
    cage.preset = profileToRegionPreset(updated);
    if (regionIdentityChanged && cage.session) {
      this.applyCageSessionLocaleLock(cage.session, cage);
    }
    if ((fingerprintChanged || regionIdentityChanged) && cage.session) {
      this.syncCageSessionPreload(cage, cage.session);
      cage.preloadLockedAtMs = performance.now();
    }

    if (input.workspaceMounts !== undefined) {
      await this.reconcileCageWorkspaceMountsWithEngine(
        updated.id,
        prev.workspaceMounts,
        updated.workspaceMounts
      );
      this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
    }

    // Step 4.2 Zero-Restart Hot-Reconnect Path:
    // When ONLY the upstream proxy node changed on an already-activated, non-hibernated cage
    // (`regionIdentityChanged === false && cage.sessionLocked && cage.gateway !== null`),
    // preserve 100% of open WebContentsView tabs, LocalStorage/Cookies, xterm.js PTY sessions,
    // and Guest 5-NS container (`anchor_pid`)!
    if (!regionIdentityChanged && proxyChanged && cage.sessionLocked && cage.gateway && !cage.hibernated) {
      if (cage.session) {
        await cage.session.closeAllConnections().catch(() => {});
      }
      if (this.powerState.suspended) {
        // System is currently suspended under `sleep_guard`: keep `sleep_guard` physical cut engaged
        // until `resume` runs wake Pre-flight revalidation against the newly configured proxy.
        const ks = await this.engineClient
          .setKillSwitch(cage.id, true, { reason: 'sleep_guard' })
          .catch(() => null);
        if (ks) {
          this.applyKillSwitchResultToCage(cage, ks);
        }
        this.emitState();
        return updated;
      }

      if (options.reactivateIfActive !== false) {
        await this.reconnectCage({ cageId: cage.id });
        return updated;
      }

      const ks = await this.engineClient
        .setKillSwitch(cage.id, true, { reason: 'proxy_dropped' })
        .catch(() => null);
      if (ks) {
        this.applyKillSwitchResultToCage(cage, ks);
      }
      this.emitState();
      return updated;
    }

    if (securityCriticalChanged) {
      const preservedHibernatedUrls =
        cage.hibernatedTabUrls.length > 0 ? [...cage.hibernatedTabUrls] : null;
      const preservedHibernatedActiveIdx = preservedHibernatedUrls
        ? Math.min(
            Math.max(0, cage.hibernatedActiveIndex),
            preservedHibernatedUrls.length - 1
          )
        : 0;

      this.ptyManager.closeAllForCage(cage.id);
      this.teardownCageTabs(cage);
      cage.preflightStatus = 'idle';
      cage.lastPreflight = null;
      cage.sessionLocked = false;
      if (preservedHibernatedUrls) {
        cage.hibernated = true;
        cage.hibernatedTabUrls = preservedHibernatedUrls;
        cage.hibernatedActiveIndex = preservedHibernatedActiveIdx;
      }
      if (cage.gateway) {
        const ks = await this.engineClient
          .setKillSwitch(cage.id, true, { reason: 'proxy_dropped' })
          .catch(() => null);
        if (ks) {
          this.applyKillSwitchResultToCage(cage, ks);
        } else {
          cage.killSwitchEngaged = true;
        }
      }
      if (cage.session) {
        await cage.session.closeAllConnections().catch(() => {});
      }
      if (this.activeCageId === cage.id) {
        this.unmountCurrentView();
        if (options.reactivateIfActive) {
          this.emitState();
          if (cage.hibernated) {
            await this.wakeCage(cage.id);
          } else {
            await this.activateCage(cage.id);
          }
          return updated;
        }
      }
    }

    if (
      !securityCriticalChanged &&
      fingerprintChanged &&
      cage.sessionLocked &&
      !cage.hibernated &&
      cage.tabs.length > 0
    ) {
      await this.reloadCageTabsForPreloadUpdate(cage);
    }

    this.emitState();
    return updated;
  }

  public async resetCageFingerprintSeed(cageId: CageId): Promise<CageProfileDTO> {
    return this.updateCageProfile({
      id: cageId,
      regenerateFingerprintSeed: true
    });
  }

  private purgeCageBrowserPartitionAndPreloadFiles(
    cageId: CageId,
    cage: ManagedCage | undefined
  ): Promise<void> {
    return (async () => {
      const partitionName = cage?.partition ?? `persist:cage-${cageId}`;
      const partSession = cage?.session ?? session.fromPartition(partitionName);

      if (cage?.registeredPreloadScriptId) {
        try {
          partSession.unregisterPreloadScript(cage.registeredPreloadScriptId);
        } catch {
          // Ignore stale preload id
        }
        cage.registeredPreloadScriptId = null;
      }
      if (cage?.registeredSwPreloadScriptId) {
        try {
          partSession.unregisterPreloadScript(cage.registeredSwPreloadScriptId);
        } catch {
          // Ignore stale service-worker preload id
        }
        cage.registeredSwPreloadScriptId = null;
      }
      if (cage) {
        cage.registeredPreloadSignature = null;
      }

      await partSession.closeAllConnections().catch(() => {});
      await partSession.clearStorageData();
      await partSession.clearCache();
      await partSession.clearAuthCache();
      if (typeof partSession.clearHostResolverCache === 'function') {
        await partSession.clearHostResolverCache().catch(() => {});
      }
      partSession.flushStorageData();

      // Remove on-disk Chromium Partition directory (`<userData>/Partitions/cage-<id>`)
      // Strictly bounded to `<userData>/Partitions/cage-<safeId>` — NEVER touches any Mac workspace mount!
      const safePartitionDirLeaf = partitionName.startsWith('persist:')
        ? partitionName.slice('persist:'.length)
        : '';
      if (
        safePartitionDirLeaf &&
        /^cage-[A-Za-z0-9._-]+$/.test(safePartitionDirLeaf) &&
        !safePartitionDirLeaf.includes('..')
      ) {
        const partitionsRoot = path.resolve(app.getPath('userData'), 'Partitions');
        const partitionDir = path.resolve(partitionsRoot, safePartitionDirLeaf);
        if (
          partitionDir.startsWith(`${partitionsRoot}${path.sep}`) &&
          path.basename(partitionDir) === safePartitionDirLeaf
        ) {
          await fs.promises
            .rm(partitionDir, { recursive: true, force: true })
            .catch(() => {});
        }
      }

      // Remove generated per-cage session preload file under `<userData>/cage-session-preloads/`
      if (/^[A-Za-z0-9._-]+$/.test(cageId) && !cageId.includes('..')) {
        const preloadRoot = path.resolve(this.preloadBaseDir);
        const safePreloadId = cageId.replace(/[^A-Za-z0-9._-]/g, '_');
        try {
          if (fs.existsSync(preloadRoot)) {
            for (const entry of await fs.promises.readdir(preloadRoot)) {
              if (
                entry === `cage-web-lock-${safePreloadId}.cjs` ||
                (entry.startsWith(`cage-web-lock-${safePreloadId}-`) &&
                  entry.endsWith('.cjs'))
              ) {
                const candidatePath = path.resolve(preloadRoot, entry);
                if (candidatePath.startsWith(`${preloadRoot}${path.sep}`)) {
                  await fs.promises.rm(candidatePath, { force: true }).catch(() => {});
                }
              }
            }
          }
        } catch {
          // Ignore preload dir scan race
        }
        for (const candidateName of [
          `cage-${cageId}-preload.cjs`,
          `${cageId}-preload.cjs`,
          `preload-${cageId}.cjs`
        ]) {
          const candidatePath = path.resolve(preloadRoot, candidateName);
          if (candidatePath.startsWith(`${preloadRoot}${path.sep}`)) {
            await fs.promises.rm(candidatePath, { force: true }).catch(() => {});
          }
        }
      }
    })();
  }

  public async deleteCageProfile(
    cageId: CageId,
    options: { autoActivateNext?: boolean } = { autoActivateNext: true }
  ): Promise<boolean> {
    this.assertNotInEngineUpgrade('删除笼子并销毁笼内持久化数据');
    const cage = this.cages.get(cageId);
    const partitionName = cage?.partition ?? `persist:cage-${cageId}`;
    const startedIso = new Date().toISOString();

    this.upsertPendingCagePurge({
      cageId,
      partition: partitionName,
      phase: 'purging',
      startedAt: startedIso,
      updatedAt: startedIso,
      lastError: null
    });

    await this.passkeyAssistant.closeForCage(cageId).catch(() => false);
    if (cage) {
      this.ptyManager.closeAllForCage(cageId);
      this.teardownCageTabs(cage);
      if (this.activeCageId === cageId) {
        this.unmountCurrentView();
      }
      if (cage.session) {
        await cage.session.closeAllConnections().catch(() => {});
      }
      // Unmount VirtioFS workspace mappings in EngineHost ONLY — 100% NEVER touching Mac hostPath files!
      for (const ws of cage.profile.workspaceMounts) {
        await this.engineClient.unmountWorkspace(cageId, ws.name).catch(() => {});
      }
    }

    // P1-05: Verify Guest Linux persistent HOME (`/data/cages/<cageId>`) permanent destruction!
    // If Guest deletion fails, NEVER silently delete `CageProfile` — record retryable purge state and throw!
    const hasPersistentDataDiskOnHost = Boolean(
      this.dataDiskPath && fs.existsSync(this.dataDiskPath)
    );
    const shouldPurgeGuestHome = Boolean(
      this.destroyContainerOverrideForTesting ||
        this.vmRunning ||
        hasPersistentDataDiskOnHost
    );

    if (shouldPurgeGuestHome) {
      let destroyRes: DestroyCageContainerResult;
      try {
        destroyRes = this.destroyContainerOverrideForTesting
          ? await this.destroyContainerOverrideForTesting(cageId)
          : await this.engineClient.destroyContainer(cageId, {
              purgeData: true,
              unbindGateway: false,
              clearWorkspaces: true,
              autoBootVmForPurge: true,
              dataDiskPath: this.dataDiskPath
            });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.upsertPendingCagePurge({
          cageId,
          partition: partitionName,
          phase: 'failed',
          startedAt: startedIso,
          updatedAt: new Date().toISOString(),
          lastError: errMsg
        });
        if (cage) {
          cage.preflightStatus = 'idle';
          cage.sessionLocked = false;
        }
        this.emitState();
        throw new Error(
          `CAGE_PURGE_FAILED: 销毁笼内 Linux 持久化 Home 目录失败（${errMsg}），已保留笼子配置与待清理记录以便安全重试`
        );
      }

      const verifiedPurged =
        destroyRes.ok !== false &&
        destroyRes.purged_data === true &&
        destroyRes.data_preserved === false &&
        destroyRes.home_deleted_verified === true;
      if (!verifiedPurged) {
        const reason = `purged_data=${String(destroyRes.purged_data)}, data_preserved=${String(
          destroyRes.data_preserved
        )}, home_deleted_verified=${String(destroyRes.home_deleted_verified)}`;
        this.upsertPendingCagePurge({
          cageId,
          partition: partitionName,
          phase: 'failed',
          startedAt: startedIso,
          updatedAt: new Date().toISOString(),
          lastError: reason
        });
        if (cage) {
          cage.preflightStatus = 'idle';
          cage.sessionLocked = false;
        }
        this.emitState();
        throw new Error(
          `CAGE_PURGE_FAILED: Guest 未确认笼内 Linux 持久化 Home 彻底删除（${reason}），已保留笼子配置与待清理记录以便安全重试`
        );
      }
    }

    // P1-05: Explicitly clear & purge isolated Chromium browser partition (`persist:cage-<id>`):
    // `clearStorageData()` + `clearCache()` + `clearAuthCache()` + `<userData>/Partitions/cage-<id>` removal!
    await this.purgeCageBrowserPartitionAndPreloadFiles(cageId, cage);

    if (cage) {
      if (cage.gateway) {
        await this.engineClient.unbindGateway(cageId).catch(() => {});
      }
      this.cages.delete(cageId);
      this.cageOrder = this.cageOrder.filter((id) => id !== cageId);
    }

    const deleted = await this.profileStore.deleteProfile(cageId);
    this.removePendingCagePurge(cageId);

    if (this.activeCageId === cageId) {
      this.unmountCurrentView();
      this.activeCageId = this.cageOrder[0] ?? '';
      if (this.activeCageId) {
        const nextActive = this.cages.get(this.activeCageId);
        if (nextActive && nextActive.preflightStatus === 'passed') {
          this.mountActiveTabView();
        } else if (
          options.autoActivateNext &&
          nextActive &&
          nextActive.preflightStatus === 'idle'
        ) {
          void this.activateCage(this.activeCageId);
        }
      }
    }

    this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
    this.emitState();
    return deleted;
  }

  /**
   * Step 6.2: Gracefully pauses & releases open WebContentsView tabs, PTY sessions,
   * active 5-NS Guest container (preserving `/data/cages/<id>` persistent volume), and proxy gateway
   * BEFORE atomic `.gulucage` state restoration writes cookies & Linux home credentials.
   */
  public async quiesceCageForStateRestore(cageId: CageId): Promise<void> {
    const cage = this.cages.get(cageId);
    if (!cage) {
      return;
    }

    await this.passkeyAssistant.closeForCage(cageId).catch(() => false);
    this.ptyManager.closeAllForCage(cageId);
    this.teardownCageTabs(cage);
    if (this.activeCageId === cageId) {
      this.unmountCurrentView();
    }

    cage.hibernated = false;
    cage.hibernatedTabUrls = [];
    cage.hibernatedActiveIndex = 0;
    cage.pendingWakeRevalidation = false;
    cage.preflightStatus = 'idle';
    cage.lastPreflight = null;
    cage.sessionLocked = false;
    cage.containerRunning = false;
    cage.containerFrozen = false;
    cage.containerAnchorPid = null;

    if (cage.session) {
      await cage.session.closeAllConnections().catch(() => {});
    }

    for (const ws of cage.profile.workspaceMounts) {
      await this.engineClient.unmountWorkspace(cageId, ws.name).catch(() => {});
    }
    await this.engineClient
      .destroyContainer(cageId, {
        purgeData: false,
        unbindGateway: false,
        clearWorkspaces: false
      })
      .catch(() => {});

    if (cage.gateway) {
      await this.engineClient.unbindGateway(cageId).catch(() => {});
      cage.gateway = null;
      cage.proxyRules = '';
    }

    this.emitState();
  }

  /**
   * Step 6.2: Registers or refreshes a restored `CageProfileDTO` in `CageBrowserManager`
   * after atomic profile, Keychain, cookie, and Guest state restoration succeeds.
   */
  public async applyRestoredSyncedCageProfile(
    profile: CageProfileDTO,
    syncedBookmarks?: BookmarkPreset[]
  ): Promise<WorkbenchStateSnapshot> {
    const existing = this.cages.get(profile.id);
    if (existing) {
      const prevMounts = existing.profile.workspaceMounts;
      existing.profile = profile;
      existing.preset = profileToRegionPreset(profile);
      if (existing.session) {
        this.applyCageSessionLocaleLock(existing.session, existing);
        this.syncCageSessionPreload(existing, existing.session);
        existing.preloadLockedAtMs = performance.now();
      }
      await this.reconcileCageWorkspaceMountsWithEngine(
        profile.id,
        prevMounts,
        profile.workspaceMounts
      );
    } else {
      const managed = this.createManagedCageEntry(profile);
      this.cages.set(profile.id, managed);
      if (!this.cageOrder.includes(profile.id)) {
        this.cageOrder.push(profile.id);
      }
      if (!this.activeCageId) {
        this.activeCageId = profile.id;
      }
      await this.reconcileCageWorkspaceMountsWithEngine(
        profile.id,
        [],
        profile.workspaceMounts
      );
    }

    if (Array.isArray(syncedBookmarks) && syncedBookmarks.length > 0) {
      const sanitizedIncoming = sanitizeBookmarksList(syncedBookmarks);
      if (sanitizedIncoming.length > 0) {
        const current = this.getBookmarks();
        const seenUrls = new Set(current.map((b) => b.url.trim().toLowerCase()));
        let added = false;
        const merged = [...current];
        for (const item of sanitizedIncoming) {
          const key = item.url.trim().toLowerCase();
          if (!seenUrls.has(key)) {
            seenUrls.add(key);
            merged.push(item);
            added = true;
          }
        }
        if (added) {
          this.saveBookmarks(merged);
        }
      }
    }

    this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
    this.emitState();
    return this.getSnapshot();
  }

  private teardownCageTabs(cage: ManagedCage): void {
    for (const tab of [...cage.tabs]) {
      this.destroyTabView(tab);
    }
    cage.tabs = [];
    cage.activeTabId = '';
    cage.passkeyChallengeDetectedAt = null;
    cage.passkeyChallengeUrl = null;
    cage.passkeyChallengeTabId = null;
  }

  /**
   * Handles Guest `$BROWSER` / `xdg-open` OAuth URL events pushed from `gulugulu-engined` ->
   * `gulugulu-engine-host`, opening a new locked tab strictly inside the originating `cage_id`'s
   * own `WebContentsView` (`persist:cage-<cage_id>`).
   */
  private async handleGuestOpenUrl(evt: CageOpenUrlNotification): Promise<void> {
    const cageId = evt.cage_id?.trim();
    const rawUrl = evt.url?.trim();
    if (!cageId || !rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      return;
    }
    if (!this.cages.has(cageId)) {
      return;
    }
    try {
      // Step 3.1 + 2.5 OAuth Seamless Linkage:
      // If user is in `code` mode (`WebContentsView` hidden) when `agy` / `xdg-open` triggers an OAuth URL,
      // automatically switch to `split` mode and activate the originating cage so the new OAuth tab is
      // immediately mounted and visible alongside the terminal.
      if (this.layoutState.layoutMode === 'code') {
        if (this.activeCageId !== cageId) {
          this.stopFindInActiveTab(false);
          this.activeCageId = cageId;
          this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
        }
        this.updateLayoutState(
          { layoutMode: 'split' },
          { notifyRendererMode: true, reason: 'oauth' }
        );
      }
      await this.createTab(cageId, rawUrl, true);
    } catch (err) {
      console.warn(
        `[gulugulu-desktop] Failed opening guest URL for cage '${cageId}': ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  private async maybeRegisterOAuthCallbackFromUrl(
    cageId: CageId,
    rawUrl: string
  ): Promise<void> {
    const port = extractOAuthLoopbackCallbackPort(rawUrl);
    if (port === null) {
      return;
    }
    try {
      await this.engineClient.registerOAuthCallback({
        cage_id: cageId,
        port,
        ttl_s: 180
      });
    } catch {
      // Gateway may not be running in standalone offline harnesses; ignore gracefully
    }
  }

  /**
   * Gate-before-Navigate Phase 2 (Per-Tab WebContentsView Level, Zero Resident CDP):
   * Requires Pre-flight Region Guard + Session Proxy + Geolocation Deny + Frame Preload
   * Timezone/Locale Lock to have completed strictly BEFORE creating the view and calling loadURL(),
   * keeping `wc.debugger.isAttached() === false` so Google BotGuard never rejects sign-in.
   */
  public async createTab(
    cageId: CageId = this.activeCageId,
    rawUrl?: string,
    makeActive = true
  ): Promise<ManagedTab> {
    const cage = this.requireCage(cageId);
    // Shared wake restoration path (`wakeCage`):
    // When `cage.hibernated === true`, first restore ALL `hibernatedTabUrls` via `wakeCage(cageId)`
    // (preserving `hibernatedTabUrls` intact if wake/revalidation fails), then append the new tab!
    if (cage.hibernated) {
      await this.wakeCage(cageId);
      if (cage.hibernated || cage.preflightStatus !== 'passed' || !cage.sessionLocked) {
        throw new Error(
          `Failed waking hibernated cage '${cageId}' before tab creation (${
            cage.lastPreflight?.code ?? 'WAKE_BLOCKED'
          }): ${cage.lastPreflight?.reason ?? 'wake failed'}`
        );
      }
      return this.createTabInternal(cage, rawUrl, makeActive);
    }
    if (cage.containerFrozen) {
      await this.syncContainerFreezeState(cage, 'thaw');
    }
    if (cage.preflightStatus !== 'passed' || !cage.sessionLocked) {
      const preflight = await this.activateCage(cageId, rawUrl);
      if (preflight.blocked || !preflight.ok) {
        throw new Error(
          `Pre-flight Region Guard blocked tab creation for '${cageId}' (${preflight.code}): ${preflight.reason}`
        );
      }
      // `activateCage` already created the initial tab with `rawUrl`!
      const active = this.getActiveTab(cageId);
      if (active) {
        return active;
      }
    }
    return this.createTabInternal(cage, rawUrl, makeActive);
  }

  private async createTabInternal(
    cage: ManagedCage,
    rawUrl?: string,
    makeActive = true
  ): Promise<ManagedTab> {
    if (cage.preflightStatus !== 'passed' || !cage.session || !cage.sessionLocked) {
      throw new Error(
        `Cage ${cage.id} Pre-flight / session lock invariant violated before createTab`
      );
    }

    const targetUrl = this.normalizeInputUrl(rawUrl ?? this.getNewTabDefaultUrl(cage.id));
    const tabId = `${cage.id}-tab-${this.nextTabSeq++}`;

    const initialBackgroundThrottling = this.resolveTabBackgroundThrottling();
    const view = new WebContentsView({
      webPreferences: {
        session: cage.session,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: true,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: initialBackgroundThrottling
      }
    });

    view.setBackgroundColor(this.themeMode === 'light' ? '#f7f8fa' : '#0a0c10');
    const wc = view.webContents;
    wc.setBackgroundThrottling(initialBackgroundThrottling);
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

    // Defensive ensure: zero resident CDP debugger attached before navigation
    if (wc.debugger.isAttached()) {
      try {
        wc.debugger.detach();
      } catch {
        // Ignore
      }
    }
    const preloadLockedAtMs = Math.max(cage.preloadLockedAtMs, cage.geolocationDeniedHandlerAtMs);

    // Force target="_blank" / window.open() into a new tab inside the EXACT SAME CAGE.
    wc.setWindowOpenHandler(({ url }) => {
      const normalized = this.normalizePopupUrl(url);
      if (normalized) {
        void this.createTab(cage.id, normalized, true).catch(() => {});
      }
      return { action: 'deny' };
    });

    await this.maybeRegisterOAuthCallbackFromUrl(cage.id, targetUrl);

    const firstNavigateAtMs = performance.now();
    const gateSatisfied =
      cage.preflightPassedAtMs > 0 &&
      cage.preflightPassedAtMs <= cage.proxyBoundAtMs &&
      cage.proxyBoundAtMs <= cage.sessionProxySetAtMs &&
      cage.sessionProxySetAtMs <= cage.geolocationDeniedHandlerAtMs &&
      cage.geolocationDeniedHandlerAtMs <= preloadLockedAtMs &&
      preloadLockedAtMs <= firstNavigateAtMs &&
      !wc.debugger.isAttached();

    if (!gateSatisfied) {
      throw new Error(`Gate-before-Navigate timestamp ordering assertion failed for ${tabId}`);
    }

    const tab: ManagedTab = {
      id: tabId,
      cageId: cage.id,
      view,
      title: 'New Tab',
      url: targetUrl,
      isLoading: true,
      lastError: null,
      gateAudit: {
        preflightPassedAtMs: cage.preflightPassedAtMs,
        proxyBoundAtMs: cage.proxyBoundAtMs,
        sessionProxySetAtMs: cage.sessionProxySetAtMs,
        geolocationDeniedHandlerAtMs: cage.geolocationDeniedHandlerAtMs,
        cdpAttachedAndLockedAtMs: preloadLockedAtMs,
        preloadLockedAtMs,
        debuggerAttached: false,
        firstNavigateAtMs,
        gateBeforeNavigateSatisfied: gateSatisfied
      },
      lastCleanEntryUrl: isCleanPasskeyEntryUrl(targetUrl)
        ? new URL(targetUrl).toString()
        : null,
      passkeyChallengeDetectedAt: null,
      passkeyChallengeUrl: null,
      passkeyChallengeSeq: 0
    };

    this.installWebContentsListeners(cage, tab);

    cage.tabs.push(tab);
    if (makeActive || !cage.activeTabId) {
      cage.activeTabId = tab.id;
      if (cage.id === this.activeCageId) {
        this.mountActiveTabView();
      }
    }
    this.emitState();

    // Only initiate network navigation AFTER Pre-flight pass + proxy + geolocation + CDP locks have resolved.
    void wc.loadURL(targetUrl).catch((err: Error) => {
      if (!String(err?.message ?? '').includes('ERR_ABORTED')) {
        tab.lastError = err.message;
        tab.isLoading = false;
        this.emitState();
      }
    });

    return tab;
  }

  private maybeRecordTabCleanEntryUrl(
    tab: ManagedTab,
    rawUrl: string | undefined | null
  ): void {
    if (!isCleanPasskeyEntryUrl(rawUrl)) {
      return;
    }
    try {
      tab.lastCleanEntryUrl = new URL(rawUrl!.trim()).toString();
    } catch {
      // Ignore malformed URL
    }
  }

  private installWebContentsListeners(cage: ManagedCage, tab: ManagedTab): void {
    const wc = tab.view.webContents;

    wc.on('did-start-loading', () => {
      tab.isLoading = true;
      tab.lastError = null;
      this.emitState();
    });

    wc.on('did-stop-loading', () => {
      tab.isLoading = false;
      const currentUrl = wc.getURL();
      if (currentUrl) {
        tab.url = currentUrl;
        this.maybeRecordTabCleanEntryUrl(tab, currentUrl);
      }
      const currentTitle = wc.getTitle();
      if (currentTitle) {
        tab.title = currentTitle;
      }
      this.emitState();
    });

    wc.on('page-title-updated', (_event, title) => {
      if (title) {
        tab.title = title;
        this.emitState();
      }
    });

    wc.on('focus', () => {
      this.terminalFocused = false;
    });

    const guardNoDebuggerOnGoogleAuth = (targetNavUrl: string) => {
      if (wc.debugger.isAttached() && isProtectedOAuthHostUrl(targetNavUrl)) {
        try {
          wc.debugger.detach();
        } catch {
          // Ignore detach race
        }
      }
    };

    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame) {
        this.maybeRecordTabCleanEntryUrl(tab, details.url);
      }
    });

    wc.on('will-navigate', (details, url) => {
      const navUrl = details.url || url;
      if (details.isMainFrame !== false) {
        this.maybeRecordTabCleanEntryUrl(tab, navUrl);
      }
      guardNoDebuggerOnGoogleAuth(navUrl);
      void this.maybeRegisterOAuthCallbackFromUrl(cage.id, navUrl);
    });

    wc.on('will-redirect', (details, url) => {
      const redirectUrl = details.url || url;
      if (details.isMainFrame !== false) {
        this.maybeRecordTabCleanEntryUrl(tab, redirectUrl);
      }
      guardNoDebuggerOnGoogleAuth(redirectUrl);
      void this.maybeRegisterOAuthCallbackFromUrl(cage.id, redirectUrl);
    });

    wc.on('did-navigate', (_event, url) => {
      tab.url = url;
      this.maybeRecordTabCleanEntryUrl(tab, url);
      if (tab.passkeyChallengeDetectedAt && !isGooglePasskeyChallengeUrl(url)) {
        tab.passkeyChallengeDetectedAt = null;
        tab.passkeyChallengeUrl = null;
        if (cage.passkeyChallengeTabId === tab.id) {
          cage.passkeyChallengeDetectedAt = null;
          cage.passkeyChallengeUrl = null;
          cage.passkeyChallengeTabId = null;
        }
      }
      guardNoDebuggerOnGoogleAuth(url);
      void this.maybeRegisterOAuthCallbackFromUrl(cage.id, url);
      this.emitState();
    });

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) {
        tab.url = url;
        this.maybeRecordTabCleanEntryUrl(tab, url);
        if (tab.passkeyChallengeDetectedAt && !isGooglePasskeyChallengeUrl(url)) {
          let changedRoute = true;
          try {
            if (tab.passkeyChallengeUrl) {
              const prevParsed = new URL(tab.passkeyChallengeUrl);
              const nextParsed = new URL(url);
              changedRoute =
                prevParsed.origin !== nextParsed.origin ||
                prevParsed.pathname !== nextParsed.pathname;
            }
          } catch {
            changedRoute = true;
          }
          if (changedRoute) {
            tab.passkeyChallengeDetectedAt = null;
            tab.passkeyChallengeUrl = null;
            if (cage.passkeyChallengeTabId === tab.id) {
              cage.passkeyChallengeDetectedAt = null;
              cage.passkeyChallengeUrl = null;
              cage.passkeyChallengeTabId = null;
            }
          }
        }
        this.emitState();
      }
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) {
        return;
      }
      tab.isLoading = false;
      if (validatedURL) {
        tab.url = validatedURL;
      }
      tab.lastError = `${errorDescription} (${errorCode})`;
      this.emitState();
    });

    wc.on('found-in-page', (_event, result) => {
      if (tab.cageId === this.activeCageId && cage.activeTabId === tab.id) {
        this.findInPageState = {
          ...this.findInPageState,
          activeMatchOrdinal: result.activeMatchOrdinal,
          matches: result.matches
        };
        this.emitState();
      }
    });

    wc.on('before-input-event', (event, input) => {
      if (
        input.type === 'keyDown' &&
        input.meta &&
        input.shift &&
        !input.alt &&
        !input.control
      ) {
        let targetMode: WorkspaceLayoutMode | null = null;
        if (input.code === 'Digit1' || input.key === '1' || input.key === '!') {
          targetMode = 'web';
        } else if (input.code === 'Digit2' || input.key === '2' || input.key === '@') {
          targetMode = 'split';
        } else if (input.code === 'Digit3' || input.key === '3' || input.key === '#') {
          targetMode = 'code';
        }
        if (targetMode) {
          event.preventDefault();
          this.updateLayoutState(
            { layoutMode: targetMode },
            { notifyRendererMode: true, reason: 'shortcut' }
          );
          return;
        }
      }

      if (
        input.type === 'keyDown' &&
        input.meta &&
        !input.alt &&
        !input.control &&
        !input.shift &&
        (input.key === 'ArrowLeft' || input.key === 'ArrowRight')
      ) {
        const direction = input.key === 'ArrowLeft' ? 'back' : 'forward';
        void wc
          .executeJavaScriptInIsolatedWorld(ISOLATED_SHORTCUT_WORLD_ID, [
            {
              code: `(() => {
                const el = document.activeElement;
                if (!el) return false;
                if (el.isContentEditable) return true;
                const tag = el.tagName;
                return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
              })()`
            }
          ])
          .then((isEditable: boolean) => {
            if (isEditable || wc.isDestroyed()) {
              return;
            }
            if (direction === 'back' && wc.navigationHistory.canGoBack()) {
              wc.navigationHistory.goBack();
            } else if (direction === 'forward' && wc.navigationHistory.canGoForward()) {
              wc.navigationHistory.goForward();
            }
          })
          .catch(() => {});
      }
    });
  }

  /**
   * Synchronous sub-millisecond view swap for already-activated cages.
   */
  public switchCage(cageId: CageId): number {
    if (!this.cages.has(cageId)) {
      throw new Error(`Unknown cage '${cageId}'`);
    }
    const t0 = performance.now();
    if (this.activeCageId !== cageId) {
      this.stopFindInActiveTab(false);
      this.activeCageId = cageId;
      this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
    }
    this.mountActiveTabView();
    const elapsedMs = performance.now() - t0;
    this.lastSwitchLatencyMs = Number(elapsedMs.toFixed(3));
    this.emitState();
    return elapsedMs;
  }

  /**
   * Switches active cage and automatically runs Pre-flight Region Guard if the target cage
   * has not been activated yet (`preflightStatus === 'idle'`), or wakes a hibernated cage.
   */
  public async switchCageAndActivateIfIdle(cageId: CageId): Promise<number> {
    const cage = this.requireCage(cageId);
    const elapsedMs = this.switchCage(cageId);
    if (cage.hibernated) {
      await this.wakeCage(cageId);
    } else if (cage.preflightStatus === 'idle') {
      await this.activateCage(cageId);
    }
    return elapsedMs;
  }

  private static toPosixUtf8Locale(bcp47Locale: string): string {
    const trimmed = bcp47Locale.trim();
    if (!trimmed) {
      return 'en_US.UTF-8';
    }
    if (trimmed === 'C' || trimmed === 'POSIX' || trimmed.toUpperCase() === 'C.UTF-8') {
      return 'C.UTF-8';
    }
    const base = trimmed.split('.')[0].replace(/-/g, '_');
    const parts = base.split('_');
    const normalized =
      parts.length >= 2
        ? `${parts[0].toLowerCase()}_${parts[1].toUpperCase()}`
        : parts[0].toLowerCase();
    return `${normalized}.UTF-8`;
  }

  private applyContainerStatusToCage(
    cage: ManagedCage,
    status: CageContainerStatusInfo | null
  ): void {
    if (!status || !status.running) {
      cage.containerRunning = false;
      cage.containerFrozen = false;
      cage.containerAnchorPid = null;
      cage.containerCgroupPath = status?.cgroup_path ?? null;
      cage.containerMachineId = status?.machine_id ?? cage.containerMachineId;
      return;
    }
    cage.containerRunning = true;
    cage.containerFrozen = Boolean(status.is_frozen || status.frozen === 1);
    cage.containerAnchorPid = status.anchor_pid ?? null;
    cage.containerCgroupPath = status.cgroup_path ?? null;
    cage.containerMachineId = status.machine_id ?? cage.containerMachineId;
  }

  /**
   * Starts (or re-syncs) the headless 5-Namespace CLI container for `cageId` aligned with
   * the cage's bound gateway (`vsock_port`), IANA timezone, and target country UTF-8 locale.
   */
  public async startCageContainer(cageId: CageId): Promise<CageContainerStatusInfo> {
    this.assertNotInEngineUpgrade('启动笼内 5-NS 隔离容器');
    await this.ensureCageSessionLocked(cageId);
    await this.verifyLiveVmPersistentDataDisk('startCageContainer');
    const cage = this.requireCage(cageId);
    await this.syncAllProfileWorkspaceMountsToEngine(cage.id);
    const status = await this.engineClient.startContainer({
      cage_id: cage.id,
      timezone: cage.profile.timezone,
      locale: CageBrowserManager.toPosixUtf8Locale(cage.profile.locale)
    });
    this.applyContainerStatusToCage(cage, status);
    this.emitState();
    this.scheduleMemoryRefresh();
    return status;
  }

  /**
   * Ensures `cageId` has passed Pre-flight Region Guard and its isolated 5-NS Linux container
   * is running and thawed for lightweight CLI status probes / uninstall operations, keeping
   * Virtio-Balloon at `HEADLESS_IDLE_BALLOON_TARGET_MB` whenever 0 PTY sessions are open.
   */
  public async ensureCageContainerForCli(cageId: CageId): Promise<void> {
    this.assertNotInEngineUpgrade('准备笼内 AI CLI 隔离容器');
    const cage = this.requireCage(cageId);
    if (cage.hibernated) {
      await this.wakeCage(cageId);
    }
    await this.ensureCageSessionLocked(cageId);

    if (this.vmRunning && cage.containerRunning && !cage.containerFrozen) {
      await this.verifyLiveVmPersistentDataDisk('ensureCageContainerForCli:cached');
      return;
    }

    // When the headless micro-VM is already running and this cage's proxy gateway is already bound,
    // verify `/dev/vdb` persistent data disk health first, then start or thaw the 5-NS container.
    if (this.vmRunning && cage.gateway) {
      await this.verifyLiveVmPersistentDataDisk('ensureCageContainerForCli:fastpath');
      if (cage.containerRunning && cage.containerFrozen) {
        const thawed = await this.engineClient.thawContainer(cage.id);
        this.applyContainerStatusToCage(cage, thawed);
      } else {
        await this.syncAllProfileWorkspaceMountsToEngine(cage.id);
        const started = await this.engineClient.startContainer({
          cage_id: cage.id,
          timezone: cage.profile.timezone,
          locale: CageBrowserManager.toPosixUtf8Locale(cage.profile.locale)
        });
        this.applyContainerStatusToCage(cage, started);
      }
      this.emitState();
      this.syncDynamicBalloonTarget();
      return;
    }

    const desiredBalloonMB = this.ptyManager.hasActiveOrPendingSessions()
      ? HEADLESS_ACTIVE_PTY_BALLOON_TARGET_MB
      : HEADLESS_IDLE_BALLOON_TARGET_MB;
    const resolvedEndpoints = await this.profileStore.resolveUpstreamProxyEndpoints(cageId);

    const ready = await this.engineClient.ensurePtyReady({
      cage_id: cage.id,
      upstream_proxy: resolvedEndpoints.upstreamUrl,
      ...(resolvedEndpoints.relayUrl ? { relay_proxy: resolvedEndpoints.relayUrl } : {}),
      timezone: cage.profile.timezone,
      locale: CageBrowserManager.toPosixUtf8Locale(cage.profile.locale),
      ephemeral_rootfs: true,
      data_disk_path: this.dataDiskPath,
      balloon_target_mb: desiredBalloonMB,
      workspace_mounts: cage.profile.workspaceMounts.map((ws) => ({
        mount_name: ws.name,
        host_path: ws.hostPath,
        read_only: ws.readOnly
      }))
    });

    this.vmRunning = true;
    this.vmState = 'running';
    this.lastAppliedBalloonTargetMB =
      typeof ready.balloon_target_mb === 'number' && ready.balloon_target_mb > 0
        ? ready.balloon_target_mb
        : desiredBalloonMB;
    if (typeof ready.cold_boot_seconds === 'number') {
      this.coldBootSeconds = ready.cold_boot_seconds;
    }
    this.applyContainerStatusToCage(cage, ready.container);
    this.emitState();
    this.syncDynamicBalloonTarget();
  }

  /**
   * Step 2.4 One-Click Auto-Ready PTY Orchestration:
   * 1. Wakes cage if hibernated & enforces Pre-flight Region Guard (`ensureCageSessionLocked`);
   * 2. Calls `gulugulu-engine-host` `cage.ensure_pty_ready` to auto-cold-boot the headless Linux
   *    micro-VM (~0.7s) if stopped, bind the unified same-origin proxy gateway, sync VirtioFS
   *    `workspaceMounts`, and start or thaw the 5-Namespace isolated container.
   */
  public async ensureCageReadyForPty(cageId: CageId): Promise<EnsureCagePtyReadyRpcResult> {
    this.assertNotInEngineUpgrade('新建隔离终端会话');
    const cage = this.requireCage(cageId);
    if (cage.hibernated) {
      await this.wakeCage(cageId);
    }
    await this.ensureCageSessionLocked(cageId);
    const resolvedEndpoints = await this.profileStore.resolveUpstreamProxyEndpoints(cageId);

    const ready = await this.engineClient.ensurePtyReady({
      cage_id: cage.id,
      upstream_proxy: resolvedEndpoints.upstreamUrl,
      ...(resolvedEndpoints.relayUrl ? { relay_proxy: resolvedEndpoints.relayUrl } : {}),
      timezone: cage.profile.timezone,
      locale: CageBrowserManager.toPosixUtf8Locale(cage.profile.locale),
      ephemeral_rootfs: true,
      data_disk_path: this.dataDiskPath,
      balloon_target_mb: HEADLESS_ACTIVE_PTY_BALLOON_TARGET_MB,
      workspace_mounts: cage.profile.workspaceMounts.map((ws) => ({
        mount_name: ws.name,
        host_path: ws.hostPath,
        read_only: ws.readOnly
      }))
    });

    this.vmRunning = true;
    this.vmState = 'running';
    this.lastAppliedBalloonTargetMB =
      typeof ready.balloon_target_mb === 'number' && ready.balloon_target_mb > 0
        ? ready.balloon_target_mb
        : HEADLESS_ACTIVE_PTY_BALLOON_TARGET_MB;
    if (typeof ready.cold_boot_seconds === 'number') {
      this.coldBootSeconds = ready.cold_boot_seconds;
    }
    this.applyContainerStatusToCage(cage, ready.container);
    this.emitState();
    this.scheduleMemoryRefresh();
    return ready;
  }

  /**
   * Dynamically scales the headless VM's Virtio-Balloon memory ceiling:
   * - Expands to `HEADLESS_ACTIVE_PTY_BALLOON_TARGET_MB` (1792 MB) whenever >= 1 PTY session
   *   is active or booting so `agy` / Node.js / TUI workflows run with > 1.4 GB available RAM;
   * - Reclaims back to `HEADLESS_IDLE_BALLOON_TARGET_MB` (448 MB) as soon as all PTY sessions close.
   */
  public syncDynamicBalloonTarget(): void {
    this.balloonSyncChain = this.balloonSyncChain
      .then(async () => {
        if (!this.vmRunning) {
          return;
        }
        const desiredMB = this.ptyManager.hasActiveOrPendingSessions()
          ? HEADLESS_ACTIVE_PTY_BALLOON_TARGET_MB
          : HEADLESS_IDLE_BALLOON_TARGET_MB;
        if (this.lastAppliedBalloonTargetMB === desiredMB) {
          return;
        }
        try {
          const applied = await this.engineClient.setBalloonTarget(desiredMB);
          this.lastAppliedBalloonTargetMB = Number(applied.balloon_target_mb || desiredMB);
          this.scheduleMemoryRefresh(120);
        } catch {
          // VM may have been stopped concurrently; ignore transient state error
        }
      })
      .catch(() => {});
  }

  /**
   * Synchronizes all persisted `CageProfile.workspaceMounts` across every cage into
   * `gulugulu-engine-host` (safe to call right after `gulugulu-engine-host` starts).
   */
  public async syncAllPersistedWorkspacesWithEngine(): Promise<void> {
    for (const cid of this.cageOrder) {
      await this.syncAllProfileWorkspaceMountsToEngine(cid);
    }
  }

  public async syncAllProfileWorkspaceMountsToEngine(cageId: CageId): Promise<void> {
    const cage = this.cages.get(cageId);
    if (!cage) {
      return;
    }
    for (const ws of cage.profile.workspaceMounts) {
      await this.engineClient.mountWorkspace({
        cage_id: cage.id,
        mount_name: ws.name,
        host_path: ws.hostPath,
        read_only: ws.readOnly
      });
    }
  }

  public async addCageWorkspaceMount(
    cageId: CageId,
    mountInput: WorkspaceMountInput
  ): Promise<CageProfileDTO> {
    const cage = this.requireCage(cageId);
    const prevMounts = cage.profile.workspaceMounts;
    const updated = await this.profileStore.updateProfile({
      id: cageId,
      workspaceMounts: [...prevMounts, mountInput]
    });
    const added = updated.workspaceMounts.find(
      (m) => !prevMounts.some((old) => old.name === m.name)
    );
    try {
      if (added) {
        await this.engineClient.mountWorkspace({
          cage_id: cageId,
          mount_name: added.name,
          host_path: added.hostPath,
          read_only: added.readOnly
        });
      }
    } catch (err) {
      // Roll back persisted profile mount if EngineHost guardrail rejected it
      await this.profileStore.updateProfile({
        id: cageId,
        workspaceMounts: prevMounts
      });
      throw err;
    }
    cage.profile = updated;
    this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
    this.emitState();
    return updated;
  }

  public async removeCageWorkspaceMount(
    cageId: CageId,
    mountNameOrId: string
  ): Promise<CageProfileDTO> {
    const cage = this.requireCage(cageId);
    const target = cage.profile.workspaceMounts.find(
      (m) => m.name === mountNameOrId || m.id === mountNameOrId
    );
    if (!target) {
      return cage.profile;
    }
    await this.engineClient.unmountWorkspace(cageId, target.name);
    const remaining = cage.profile.workspaceMounts.filter((m) => m.name !== target.name);
    const updated = await this.profileStore.updateProfile({
      id: cageId,
      workspaceMounts: remaining
    });
    cage.profile = updated;
    this.workspaceFileService.syncWatchersForActiveCage(this.activeCageId);
    this.emitState();
    return updated;
  }

  private async reconcileCageWorkspaceMountsWithEngine(
    cageId: CageId,
    previousMounts: WorkspaceMount[],
    nextMounts: WorkspaceMount[]
  ): Promise<void> {
    const nextByName = new Map(nextMounts.map((m) => [m.name, m]));
    const prevByName = new Map(previousMounts.map((m) => [m.name, m]));

    // 1. Unmount removed or changed mounts first
    for (const prev of previousMounts) {
      const next = nextByName.get(prev.name);
      if (!next || next.hostPath !== prev.hostPath || next.readOnly !== prev.readOnly) {
        await this.engineClient.unmountWorkspace(cageId, prev.name);
      }
    }

    // 2. Mount newly added or updated mounts
    for (const next of nextMounts) {
      const prev = prevByName.get(next.name);
      if (!prev || prev.hostPath !== next.hostPath || prev.readOnly !== next.readOnly) {
        await this.engineClient.mountWorkspace({
          cage_id: cageId,
          mount_name: next.name,
          host_path: next.hostPath,
          read_only: next.readOnly
        });
      }
    }
  }

  /**
   * Synchronizes Electron view hibernation / wake with Guest `cgroup.freeze` (`cage.freeze` / `cage.thaw`):
   * - If the headless micro-VM and target cage container are running, freezes or thaws the container
   *   and updates `CageStateSnapshot` (`containerRunning`, `containerFrozen`);
   * - If the headless micro-VM or container has not been started yet, degrades gracefully with zero error.
   */
  private async syncContainerFreezeState(
    cage: ManagedCage,
    action: 'freeze' | 'thaw'
  ): Promise<void> {
    const current = await this.engineClient.tryGetContainerStatus(cage.id);
    if (!current || !current.running) {
      this.applyContainerStatusToCage(cage, current);
      return;
    }

    const currentlyFrozen = Boolean(current.is_frozen || current.frozen === 1);
    if (action === 'freeze') {
      if (currentlyFrozen) {
        this.applyContainerStatusToCage(cage, current);
        return;
      }
      try {
        const frozen = await this.engineClient.freezeContainer(cage.id);
        this.applyContainerStatusToCage(cage, frozen);
      } catch {
        this.applyContainerStatusToCage(cage, current);
      }
    } else {
      if (!currentlyFrozen) {
        this.applyContainerStatusToCage(cage, current);
        return;
      }
      try {
        const thawed = await this.engineClient.thawContainer(cage.id);
        this.applyContainerStatusToCage(cage, thawed);
      } catch {
        this.applyContainerStatusToCage(cage, current);
      }
    }
  }

  /**
   * Releases all `WebContentsView` instances for `cageId` so Chromium terminates the renderer
   * process to reclaim RAM, while preserving `persist:cage-<id>` login cookies, local storage,
   * bound gateway, and open tab URLs — and synchronously freezes the cage's 5-NS headless container
   * via `cgroup.freeze` when running (gracefully degrading if no headless container is running).
   */
  public async hibernateCage(cageId: CageId): Promise<void> {
    const cage = this.requireCage(cageId);
    if (cage.preflightStatus !== 'passed' || cage.hibernated) {
      return;
    }

    const activeIdx = Math.max(
      0,
      cage.tabs.findIndex((t) => t.id === cage.activeTabId)
    );
    const savedUrls = cage.tabs.map((t) => t.url || this.getDefaultHomeUrl(cage.id));
    cage.hibernatedTabUrls = savedUrls.length > 0 ? savedUrls : [this.getDefaultHomeUrl(cage.id)];
    cage.hibernatedActiveIndex = activeIdx;
    cage.hibernated = true;

    await this.passkeyAssistant.closeForCage(cageId).catch(() => false);
    this.teardownCageTabs(cage);
    if (this.activeCageId === cageId) {
      this.unmountCurrentView();
    }
    if (cage.session) {
      await cage.session.closeAllConnections().catch(() => {});
    }
    await this.syncContainerFreezeState(cage, 'freeze');
    this.emitState();
    this.scheduleMemoryRefresh();
  }

  /**
   * Reconciles a deferred `pendingWakeRevalidation` marker on a cage that was hibernated
   * across a macOS system `suspend/resume` cycle:
   * - If `manualKillSwitchEngaged === true`: clears ONLY `'sleep_guard'` while strictly preserving `'manual'`;
   * - Otherwise runs Pre-flight gateway revalidation (`revalidateSingleCageAfterWake`) to lift `'sleep_guard'`.
   */
  private async reconcilePendingWakeRevalidationForCage(cage: ManagedCage): Promise<void> {
    if (!cage.pendingWakeRevalidation || this.powerState.suspended) {
      return;
    }
    if (!cage.gateway || cage.preflightStatus !== 'passed') {
      cage.pendingWakeRevalidation = false;
      return;
    }

    if (cage.manualKillSwitchEngaged) {
      const ks = await this.engineClient
        .setKillSwitch(cage.id, false, {
          reason: 'sleep_guard',
          clearProtectiveLocks: false
        })
        .catch(() => null);
      if (ks) {
        this.applyKillSwitchResultToCage(cage, ks);
      } else {
        cage.killSwitchReasons = ['manual'];
        cage.manualKillSwitchEngaged = true;
        cage.killSwitchEngaged = true;
      }
      cage.pendingWakeRevalidation = false;
      this.emitState();
      return;
    }

    cage.networkHealth = {
      ...cage.networkHealth,
      state: 'sleep_guard_revalidating',
      reconnecting: false
    };
    this.emitState();

    const epochAtStart = this.powerCycleEpoch;
    try {
      await this.revalidateSingleCageAfterWake(cage, epochAtStart);
      if (epochAtStart === this.powerCycleEpoch) {
        cage.pendingWakeRevalidation = false;
      }
    } catch (err) {
      if (epochAtStart === this.powerCycleEpoch) {
        const errMsg = err instanceof Error ? err.message : String(err);
        cage.killSwitchEngaged = true;
        if (!cage.killSwitchReasons.includes('sleep_guard')) {
          cage.killSwitchReasons = (
            [...cage.killSwitchReasons, 'sleep_guard'] as KillSwitchLockReason[]
          ).sort();
        }
        cage.networkHealth = {
          ...cage.networkHealth,
          state: 'sleep_guard_blocked',
          consecutiveFailures: Math.max(1, cage.networkHealth.consecutiveFailures + 1),
          lastCheckedAt: new Date().toISOString(),
          lastErrorCode: 'PROBE_FAILED',
          lastErrorReason: errMsg,
          reconnecting: false
        };
        cage.pendingWakeRevalidation = false;
        this.emitState();
      }
    }
  }

  /**
   * Wakes a hibernated cage, reconciles any pending post-sleep `sleep_guard` revalidation,
   * thaws its headless 5-NS container via `cage.thaw` if frozen, and atomically restores
   * all `hibernatedTabUrls` (preserving `hibernatedTabUrls` on failure and deduplicating retries).
   */
  public async wakeCage(cageId: CageId): Promise<void> {
    const cage = this.requireCage(cageId);
    if (cage.wakePromise) {
      await cage.wakePromise;
      return;
    }

    if (!cage.hibernated) {
      if (
        cage.pendingWakeRevalidation &&
        !this.powerState.suspended &&
        cage.gateway &&
        cage.preflightStatus === 'passed'
      ) {
        await this.reconcilePendingWakeRevalidationForCage(cage);
      }
      if (cage.containerFrozen) {
        await this.syncContainerFreezeState(cage, 'thaw');
        this.emitState();
      }
      if (cage.preflightStatus === 'idle') {
        await this.activateCage(cageId);
      }
      return;
    }

    const job = (async () => {
      const urlsToRestore =
        cage.hibernatedTabUrls.length > 0
          ? [...cage.hibernatedTabUrls]
          : [this.getDefaultHomeUrl(cage.id)];
      const targetActiveIdx = Math.min(
        Math.max(0, cage.hibernatedActiveIndex),
        urlsToRestore.length - 1
      );

      if (
        cage.pendingWakeRevalidation &&
        !this.powerState.suspended &&
        cage.gateway &&
        cage.preflightStatus === 'passed'
      ) {
        await this.reconcilePendingWakeRevalidationForCage(cage);
      }

      await this.syncContainerFreezeState(cage, 'thaw');

      if (cage.preflightStatus !== 'passed' || !cage.sessionLocked) {
        // Ensure hibernated restore context is stamped on `cage` so `activateCage` atomically
        // restores all `urlsToRestore` + `targetActiveIdx` on pass, or preserves them on block!
        cage.hibernated = true;
        cage.hibernatedTabUrls = urlsToRestore;
        cage.hibernatedActiveIndex = targetActiveIdx;
        let pf: PreflightResult;
        try {
          pf = await this.activateCage(cageId);
        } catch (err) {
          cage.hibernated = true;
          cage.hibernatedTabUrls = urlsToRestore;
          cage.hibernatedActiveIndex = targetActiveIdx;
          this.emitState();
          throw err;
        }
        if (!pf.ok || pf.blocked || cage.preflightStatus !== 'passed' || !cage.sessionLocked) {
          // P1-06: Activation blocked/failed: keep `hibernated = true`, `hibernatedTabUrls`, and
          // `hibernatedActiveIndex` intact so fixing the proxy and retrying restores 100% of original tabs!
          cage.hibernated = true;
          cage.hibernatedTabUrls = urlsToRestore;
          cage.hibernatedActiveIndex = targetActiveIdx;
          this.emitState();
          return;
        }
        return;
      }

      // Ensure zero partial tabs exist before restoring so retries never create duplicate tabs
      this.teardownCageTabs(cage);
      const restoredTabs: ManagedTab[] = [];
      try {
        for (let i = 0; i < urlsToRestore.length; i++) {
          const tab = await this.createTabInternal(
            cage,
            urlsToRestore[i],
            i === targetActiveIdx
          );
          restoredTabs.push(tab);
        }
      } catch (err) {
        this.teardownCageTabs(cage);
        cage.hibernated = true;
        cage.hibernatedTabUrls = urlsToRestore;
        cage.hibernatedActiveIndex = targetActiveIdx;
        this.emitState();
        throw err;
      }

      cage.hibernated = false;
      cage.hibernatedTabUrls = [];
      cage.hibernatedActiveIndex = 0;
      const chosen = restoredTabs[targetActiveIdx] ?? restoredTabs[0];
      if (chosen) {
        cage.activeTabId = chosen.id;
      }
      if (this.activeCageId === cageId) {
        this.mountActiveTabView();
      }
      this.emitState();
      this.scheduleMemoryRefresh();
    })();

    cage.wakePromise = job;
    try {
      await job;
    } finally {
      if (cage.wakePromise === job) {
        cage.wakePromise = null;
      }
    }
  }

  public reorderTabs(
    fromIndex: number,
    toIndex: number,
    cageId: CageId = this.activeCageId
  ): void {
    const cage = this.cages.get(cageId);
    if (!cage) {
      return;
    }
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= cage.tabs.length ||
      toIndex >= cage.tabs.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = cage.tabs.splice(fromIndex, 1);
    cage.tabs.splice(toIndex, 0, moved);
    this.emitState();
  }

  public async refreshLatency(cageId: CageId = this.activeCageId): Promise<number | null> {
    const cage = this.cages.get(cageId);
    if (!cage) {
      return null;
    }
    if (cage.preflightStatus !== 'passed') {
      const pf = await this.activateCage(cageId);
      return pf.latencyMs;
    }
    let resolvedEndpoints: ResolvedCageProxyEndpoints;
    try {
      resolvedEndpoints = await this.profileStore.resolveUpstreamProxyEndpoints(cageId);
    } catch {
      return cage.lastPreflight?.latencyMs ?? null;
    }
    const probe = await this.engineClient.preflightProbe({
      cage_id: cageId,
      expected_country: cage.profile.countryCode,
      upstream_proxy: resolvedEndpoints.upstreamUrl,
      ...(resolvedEndpoints.relayUrl ? { relay_proxy: resolvedEndpoints.relayUrl } : {}),
      enforce_kill_switch: false
    });
    if (probe.blocked || !probe.ok || probe.actualCountry !== cage.profile.countryCode) {
      const normalizedBlock: PreflightResult = {
        ...probe,
        ok: false,
        blocked: true,
        code: probe.code === 'OK' ? 'COUNTRY_MISMATCH' : probe.code
      };
      const trippedKind =
        normalizedBlock.code === 'COUNTRY_MISMATCH' ? 'region_drift' : 'proxy_dropped';
      await this.tripRuntimeProtectiveLock(cage, trippedKind, normalizedBlock, 1);
      return null;
    }
    cage.lastPreflight = probe;
    if (cage.networkHealth.state === 'healthy') {
      cage.networkHealth = {
        ...cage.networkHealth,
        consecutiveFailures: 0,
        lastHealthyAt: probe.checkedAt,
        lastCheckedAt: probe.checkedAt,
        lastErrorReason: null,
        lastErrorCode: null
      };
    }
    this.emitState();
    return probe.latencyMs;
  }

  public switchCageByIndex(zeroBasedIndex: number): void {
    const targetId = this.cageOrder[zeroBasedIndex];
    if (targetId) {
      void this.switchCageAndActivateIfIdle(targetId);
    }
  }

  public switchTab(tabId: string, cageId: CageId = this.activeCageId): void {
    const cage = this.cages.get(cageId);
    if (!cage) {
      return;
    }
    const target = cage.tabs.find((t) => t.id === tabId);
    if (!target) {
      return;
    }
    if (cage.activeTabId !== tabId) {
      this.stopFindInActiveTab(false);
      cage.activeTabId = tabId;
    }
    if (cageId === this.activeCageId) {
      this.terminalFocused = false;
      this.mountActiveTabView();
      if (this.mountedView && !this.mountedView.webContents.isDestroyed()) {
        this.mountedView.webContents.focus();
      }
    }
    this.emitState();
  }

  public async closeTab(tabId?: string, cageId: CageId = this.activeCageId): Promise<void> {
    const cage = this.cages.get(cageId);
    if (!cage) {
      return;
    }
    const targetId = tabId ?? cage.activeTabId;
    const idx = cage.tabs.findIndex((t) => t.id === targetId);
    if (idx === -1) {
      return;
    }

    if (cage.tabs.length === 1) {
      const replacement = await this.createTab(cageId, this.getNewTabDefaultUrl(cageId), true);
      const [removed] = cage.tabs.splice(idx, 1);
      if (cage.passkeyChallengeTabId === removed.id) {
        cage.passkeyChallengeDetectedAt = null;
        cage.passkeyChallengeUrl = null;
        cage.passkeyChallengeTabId = null;
      }
      cage.activeTabId = replacement.id;
      this.destroyTabView(removed);
      if (cageId === this.activeCageId) {
        this.mountActiveTabView();
      }
      this.emitState();
      return;
    }

    const [removed] = cage.tabs.splice(idx, 1);
    if (cage.passkeyChallengeTabId === removed.id) {
      cage.passkeyChallengeDetectedAt = null;
      cage.passkeyChallengeUrl = null;
      cage.passkeyChallengeTabId = null;
    }
    if (cage.activeTabId === removed.id) {
      const nextIdx = Math.min(idx, cage.tabs.length - 1);
      cage.activeTabId = cage.tabs[nextIdx].id;
    }
    this.destroyTabView(removed);
    if (cageId === this.activeCageId) {
      this.mountActiveTabView();
    }
    this.emitState();
  }

  private destroyTabView(tab: ManagedTab): void {
    if (this.mountedView === tab.view) {
      this.unmountCurrentView();
    }
    const wc = tab.view.webContents;
    if (!wc.isDestroyed()) {
      try {
        if (wc.debugger.isAttached()) {
          wc.debugger.detach();
        }
      } catch {
        // Ignore
      }
      wc.close();
    }
  }

  public async navigateActiveTab(rawUrl: string, cageId: CageId = this.activeCageId): Promise<void> {
    const cage = this.requireCage(cageId);
    if (cage.preflightStatus !== 'passed') {
      await this.activateCage(cageId, rawUrl);
      return;
    }
    const tab = this.getActiveTab(cageId);
    if (!tab) {
      await this.createTab(cageId, rawUrl, true);
      return;
    }
    const targetUrl = this.normalizeInputUrl(rawUrl);
    this.maybeRecordTabCleanEntryUrl(tab, targetUrl);
    guardDetachBeforeGoogleAuth(tab.view.webContents, targetUrl);
    await this.maybeRegisterOAuthCallbackFromUrl(cage.id, targetUrl);
    tab.url = targetUrl;
    tab.lastError = null;
    this.emitState();
    await tab.view.webContents.loadURL(targetUrl).catch((err: Error) => {
      if (!String(err?.message ?? '').includes('ERR_ABORTED')) {
        tab.lastError = err.message;
        tab.isLoading = false;
        this.emitState();
      }
    });
  }

  public goBack(cageId: CageId = this.activeCageId): void {
    const tab = this.getActiveTab(cageId);
    if (tab && !tab.view.webContents.isDestroyed() && tab.view.webContents.navigationHistory.canGoBack()) {
      tab.view.webContents.navigationHistory.goBack();
    }
  }

  public goForward(cageId: CageId = this.activeCageId): void {
    const tab = this.getActiveTab(cageId);
    if (tab && !tab.view.webContents.isDestroyed() && tab.view.webContents.navigationHistory.canGoForward()) {
      tab.view.webContents.navigationHistory.goForward();
    }
  }

  public reload(ignoreCache = false, cageId: CageId = this.activeCageId): void {
    const tab = this.getActiveTab(cageId);
    if (!tab || tab.view.webContents.isDestroyed()) {
      return;
    }
    if (ignoreCache) {
      tab.view.webContents.reloadIgnoringCache();
    } else {
      tab.view.webContents.reload();
    }
  }

  public async setKillSwitch(cageId: CageId, engaged: boolean): Promise<void> {
    const cage = this.requireCage(cageId);
    if (!engaged && cage.preflightStatus !== 'passed') {
      // Never allow disengaging Kill Switch on a cage that hasn't passed Pre-flight Region Guard!
      await this.activateCage(cageId);
      return;
    }
    if (!cage.gateway) {
      await this.ensureCageSessionLocked(cageId);
    }
    if (engaged) {
      await this.passkeyAssistant.closeForCage(cageId).catch(() => false);
    }
    // Strictly manipulate ONLY the user's `'manual'` lock reason — never clears protective locks!
    const res = await this.engineClient.setKillSwitch(cageId, engaged, {
      reason: 'manual',
      clearProtectiveLocks: false
    });
    this.applyKillSwitchResultToCage(cage, res);
    if (!engaged && cage.networkHealth.state === 'healthy') {
      this.healthMonitor.resetFailures(cageId);
    }
    if (cage.session) {
      await cage.session.closeAllConnections();
    }
    this.emitState();
  }

  // ===========================================================================
  // Step 4.2: Runtime Proxy Health Monitor, Zero-Restart Hot-Reconnect & Sleep/Wake
  // ===========================================================================

  private applyGatewayEndpointToCage(
    cage: ManagedCage,
    gw: CageGatewayEndpointInfo
  ): void {
    cage.gateway = gw;
    cage.killSwitchEngaged = Boolean(gw.kill_switch_engaged);
    if (Array.isArray(gw.kill_switch_reasons)) {
      cage.killSwitchReasons = [...gw.kill_switch_reasons];
    } else if (!gw.kill_switch_engaged) {
      cage.killSwitchReasons = [];
    }
    if (typeof gw.manual_kill_switch_engaged === 'boolean') {
      cage.manualKillSwitchEngaged = gw.manual_kill_switch_engaged;
    } else {
      cage.manualKillSwitchEngaged = cage.killSwitchReasons.includes('manual');
    }
  }

  private applyKillSwitchResultToCage(
    cage: ManagedCage,
    ks: CageKillSwitchResult
  ): void {
    cage.killSwitchEngaged = Boolean(ks.kill_switch_engaged);
    if (Array.isArray(ks.kill_switch_reasons)) {
      cage.killSwitchReasons = [...ks.kill_switch_reasons];
    } else if (!ks.kill_switch_engaged) {
      cage.killSwitchReasons = [];
    }
    if (typeof ks.manual_kill_switch_engaged === 'boolean') {
      cage.manualKillSwitchEngaged = ks.manual_kill_switch_engaged;
    } else {
      cage.manualKillSwitchEngaged = cage.killSwitchReasons.includes('manual');
    }
  }

  private getHealthEligibleCages(): HealthMonitorCageTarget[] {
    const out: HealthMonitorCageTarget[] = [];
    for (const cid of this.cageOrder) {
      const lookup = this.getHealthTargetForCage(cid);
      if (lookup.target) {
        out.push(lookup.target);
      }
    }
    return out;
  }

  private getHealthTargetForCage(cageId: CageId): {
    target: HealthMonitorCageTarget | null;
    skippedReason?: string;
    currentState: CageNetworkHealthState;
  } {
    const cage = this.cages.get(cageId);
    if (!cage) {
      return { target: null, skippedReason: 'unknown_cage', currentState: 'healthy' };
    }
    const currentState = cage.networkHealth.state;
    if (cage.preflightStatus !== 'passed' || !cage.sessionLocked || !cage.gateway) {
      return { target: null, skippedReason: 'not_activated', currentState };
    }
    if (cage.hibernated) {
      return { target: null, skippedReason: 'hibernated', currentState };
    }
    if (cage.manualKillSwitchEngaged) {
      return { target: null, skippedReason: 'manual_kill_switch_engaged', currentState };
    }
    if (cage.networkHealth.reconnecting || cage.reconnectPromise !== null) {
      return { target: null, skippedReason: 'reconnecting', currentState };
    }
    if (currentState !== 'healthy') {
      return {
        target: null,
        skippedReason: `already_in_${currentState}`,
        currentState
      };
    }
    return {
      target: {
        cageId: cage.id,
        expectedCountry: cage.profile.countryCode
      },
      currentState
    };
  }

  /**
   * Engages a protective zero-leak physical cut (`proxy_dropped` or `region_drift`) on an
   * already-activated cage while 100% preserving its `WebContentsView` tabs, Cookies/LocalStorage,
   * `xterm.js` / `agy` PTY sessions, and Guest 5-NS container (`anchor_pid`).
   */
  private async tripRuntimeProtectiveLock(
    cage: ManagedCage,
    trippedState: 'proxy_dropped' | 'region_drift',
    preflight: PreflightResult,
    consecutiveFailures: number
  ): Promise<void> {
    await this.passkeyAssistant.closeForCage(cage.id).catch(() => false);
    const lockReason: KillSwitchLockReason =
      trippedState === 'region_drift' ? 'region_drift' : 'proxy_dropped';

    if (cage.gateway) {
      const ks = await this.engineClient
        .setKillSwitch(cage.id, true, { reason: lockReason })
        .catch(() => null);
      if (ks) {
        this.applyKillSwitchResultToCage(cage, ks);
      } else {
        cage.killSwitchEngaged = true;
        if (!cage.killSwitchReasons.includes(lockReason)) {
          cage.killSwitchReasons = [...cage.killSwitchReasons, lockReason];
        }
      }
    } else {
      cage.killSwitchEngaged = true;
      if (!cage.killSwitchReasons.includes(lockReason)) {
        cage.killSwitchReasons = [...cage.killSwitchReasons, lockReason];
      }
    }

    if (cage.session) {
      await cage.session.closeAllConnections().catch(() => {});
    }

    const failCode: PreflightFailureCode =
      preflight.code === 'OK'
        ? trippedState === 'region_drift'
          ? 'COUNTRY_MISMATCH'
          : 'PROXY_UNREACHABLE'
        : preflight.code;

    cage.lastPreflight = {
      ...preflight,
      ok: false,
      blocked: true,
      code: failCode
    };
    cage.networkHealth = {
      ...cage.networkHealth,
      state: trippedState,
      consecutiveFailures,
      lastCheckedAt: preflight.checkedAt,
      lastErrorCode: failCode,
      lastErrorReason: preflight.reason,
      reconnecting: false
    };
    this.emitState();
  }

  public setHealthMonitorIntervalMs(intervalMs: number): number {
    const applied = this.healthMonitor.setIntervalMs(intervalMs);
    this.emitState();
    return applied;
  }

  public async checkCageHealthNow(cageId?: CageId): Promise<CageCheckHealthResult> {
    const results: CageSingleHealthCheckResult[] = await this.healthMonitor.checkNow(cageId);
    return {
      results,
      state: this.getSnapshot()
    };
  }

  /**
   * Zero-Restart Hot-Reconnect (`cage:reconnect` -> Swift `cage.reconnect_gateway`):
   * 1. Optionally updates stored proxy config if `input.proxy` was provided;
   * 2. Runs strict `PreflightRegionGuard` over the target upstream proxy (zero direct fallback);
   * 3. On pass: atomically swaps upstream in `CageProxyMultiplexer` on the SAME `local_proxy_port`
   *    and SAME `vsock_port`, flushes reverse-DNS cache, clears protective locks (`proxy_dropped`,
   *    `region_drift`, `sleep_guard`), and strictly preserves `manual` lock + all open tabs,
   *    LocalStorage/Cookies, PTY sessions, VM PID, and Guest container `anchor_pid`!
   * 4. On failure: keeps protective physical cut locked and updates precise red-shield alert state.
   */
  public async reconnectCage(input: CageReconnectInput): Promise<CageReconnectResult> {
    const cage = this.requireCage(input.cageId);
    if (cage.reconnectPromise) {
      return cage.reconnectPromise;
    }

    cage.reconnectPromise = (async (): Promise<CageReconnectResult> => {
      const t0 = performance.now();

      if (input.proxy !== undefined) {
        const updatedProfile = await this.profileStore.updateProfile({
          id: cage.id,
          proxy: input.proxy
        });
        cage.profile = updatedProfile;
        cage.preset = profileToRegionPreset(updatedProfile);
      }

      // If this cage was never activated yet (cold idle / cold boot-blocked), run initial activation.
      if (!cage.sessionLocked || !cage.gateway) {
        const pf = await this.activateCage(cage.id);
        const ok = Boolean(pf.ok && !pf.blocked);
        return {
          ok,
          reconnected: ok,
          cageId: cage.id,
          protectiveLockReason: ok
            ? null
            : pf.code === 'COUNTRY_MISMATCH'
              ? 'region_drift'
              : 'proxy_dropped',
          manualKillSwitchPreserved: cage.manualKillSwitchEngaged,
          preflight: pf,
          elapsedMs: Number((performance.now() - t0).toFixed(2)),
          state: this.getSnapshot()
        };
      }

      cage.networkHealth = {
        ...cage.networkHealth,
        reconnecting: true
      };
      this.emitState();

      let resolvedEndpoints: ResolvedCageProxyEndpoints;
      try {
        resolvedEndpoints = await this.profileStore.resolveUpstreamProxyEndpoints(cage.id);
      } catch (err) {
        const invalidPreflight: PreflightResult = {
          cageId: cage.id,
          ok: false,
          blocked: true,
          code: 'INVALID_PROXY_CONFIG',
          expectedCountry: cage.profile.countryCode,
          actualCountry: null,
          exitIp: null,
          city: null,
          asn: null,
          org: null,
          dnsPop: null,
          latencyMs: null,
          probeSource: null,
          redactedProxy: cage.profile.redactedProxyUrl,
          reason: err instanceof Error ? err.message : String(err),
          checkedAt: new Date().toISOString()
        };
        await this.tripRuntimeProtectiveLock(cage, 'proxy_dropped', invalidPreflight, 1);
        return {
          ok: false,
          reconnected: false,
          cageId: cage.id,
          protectiveLockReason: 'proxy_dropped',
          manualKillSwitchPreserved: cage.manualKillSwitchEngaged,
          preflight: invalidPreflight,
          elapsedMs: Number((performance.now() - t0).toFixed(2)),
          state: this.getSnapshot()
        };
      }

      const rpcRes = await this.engineClient.reconnectGateway({
        cage_id: cage.id,
        expected_country: cage.profile.countryCode,
        upstream_proxy: resolvedEndpoints.upstreamUrl,
        ...(resolvedEndpoints.relayUrl ? { relay_proxy: resolvedEndpoints.relayUrl } : {}),
        timeout_ms: input.timeoutMs ?? 7000
      });

      if (rpcRes.gateway) {
        this.applyGatewayEndpointToCage(cage, rpcRes.gateway);
      }
      if (cage.session) {
        await cage.session.closeAllConnections().catch(() => {});
      }

      if (!rpcRes.ok || !rpcRes.reconnected) {
        const failCode: PreflightFailureCode =
          rpcRes.preflight.code === 'OK' ? 'PROXY_UNREACHABLE' : rpcRes.preflight.code;
        const nextHealthState: CageNetworkHealthState =
          failCode === 'COUNTRY_MISMATCH' ? 'region_drift' : 'proxy_dropped';
        cage.lastPreflight = {
          ...rpcRes.preflight,
          ok: false,
          blocked: true,
          code: failCode
        };
        cage.networkHealth = {
          ...cage.networkHealth,
          state: nextHealthState,
          consecutiveFailures: Math.max(1, cage.networkHealth.consecutiveFailures + 1),
          lastCheckedAt: rpcRes.preflight.checkedAt,
          lastErrorCode: failCode,
          lastErrorReason: rpcRes.preflight.reason,
          reconnecting: false
        };
        this.emitState();
        return {
          ok: false,
          reconnected: false,
          cageId: cage.id,
          protectiveLockReason: rpcRes.protective_lock_reason ?? 'proxy_dropped',
          manualKillSwitchPreserved: rpcRes.manual_kill_switch_preserved,
          preflight: cage.lastPreflight,
          elapsedMs: Number((performance.now() - t0).toFixed(2)),
          state: this.getSnapshot()
        };
      }

      // Hot-reconnect PASSED!
      this.healthMonitor.resetFailures(cage.id);
      cage.preflightStatus = 'passed';
      cage.lastPreflight = rpcRes.preflight;
      cage.pendingWakeRevalidation = false;
      cage.networkHealth = {
        state: 'healthy',
        consecutiveFailures: 0,
        lastHealthyAt: rpcRes.preflight.checkedAt,
        lastCheckedAt: rpcRes.preflight.checkedAt,
        lastErrorReason: null,
        lastErrorCode: null,
        reconnecting: false
      };

      if (input.reloadActiveTab) {
        this.reload(false, cage.id);
      }
      this.emitState();

      return {
        ok: true,
        reconnected: true,
        cageId: cage.id,
        protectiveLockReason: null,
        manualKillSwitchPreserved: rpcRes.manual_kill_switch_preserved,
        preflight: rpcRes.preflight,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
        state: this.getSnapshot()
      };
    })();

    try {
      return await cage.reconnectPromise;
    } finally {
      cage.reconnectPromise = null;
    }
  }

  private async handleDaemonPowerStateNotification(
    evt: EnginePowerStateNotification
  ): Promise<void> {
    // Only act on unsolicited `nsworkspace` daemon notifications; RPC-initiated events
    // are already awaited directly by `handlePowerEvent`.
    if (evt.source === 'rpc') {
      return;
    }
    await this.handlePowerEvent(evt.event, {
      source: evt.source,
      daemonPayload: evt
    });
  }

  /**
   * Bidirectional Sleep / Wake & Network-Change Zero-Leak Coordinator:
   * - `suspend`: Immediately locks all active cages in `sleep_guard` physical cut and closes all
   *   Chromium `Session` sockets so 0 packets can escape during sleep transition or initial wake instant.
   * - `resume` / `network_change`: Keeps all cages locked in `sleep_guard`, calibrates headless VM
   *   Guest clock via `vsock:5000` `sync_clock`, then revalidates each active cage's upstream proxy
   *   exit country (with brief retry window for Wi-Fi wake delay, 0 retry on `COUNTRY_MISMATCH`),
   *   strictly preserving any user `manual` Kill Switch!
   */
  public async handlePowerEvent(
    event: EnginePowerEventKind,
    options?: {
      source?: string;
      daemonPayload?: EnginePowerStateNotification;
    }
  ): Promise<void> {
    const source = options?.source ?? 'electron';
    const nowIso = new Date().toISOString();

    if (event === 'suspend') {
      await this.passkeyAssistant.closeAll(800).catch(() => {});
      this.clearAutoReclaimTimers();
      this.powerCycleEpoch += 1;
      this.powerState = {
        ...this.powerState,
        suspended: true,
        revalidating: false,
        lastEvent: 'suspend',
        lastEventSource: source,
        lastEventAt: nowIso
      };

      for (const cage of this.cages.values()) {
        if (cage.gateway && cage.preflightStatus === 'passed') {
          cage.pendingWakeRevalidation = true;
          cage.killSwitchEngaged = true;
          if (!cage.killSwitchReasons.includes('sleep_guard')) {
            cage.killSwitchReasons = (
              [...cage.killSwitchReasons, 'sleep_guard'] as KillSwitchLockReason[]
            ).sort();
          }
          if (!cage.hibernated && !cage.manualKillSwitchEngaged) {
            cage.networkHealth = {
              ...cage.networkHealth,
              state: 'sleep_guard_revalidating',
              reconnecting: false
            };
          }
        }
      }
      this.emitState();

      await Promise.all([
        options?.daemonPayload
          ? Promise.resolve(options.daemonPayload)
          : this.engineClient.powerEvent('suspend').catch(() => null),
        ...[...this.cages.values()].map((c) =>
          c.session ? c.session.closeAllConnections().catch(() => {}) : Promise.resolve()
        )
      ]).then(([daemonRes]) => {
        if (daemonRes) {
          this.powerState = {
            ...this.powerState,
            seq: daemonRes.seq || this.powerState.seq,
            lastEventAt: daemonRes.timestamp || nowIso
          };
          this.emitState();
        }
      });
      return;
    }

    // Coalesce simultaneous `NSWorkspace.didWakeNotification` + Electron `powerMonitor.on('resume')`
    const nowPerf = performance.now();
    if (
      this.activeWakeRevalidationPromise &&
      nowPerf - this.lastResumeStartedAtMs < 400
    ) {
      if (options?.daemonPayload?.clock_sync) {
        this.powerState = {
          ...this.powerState,
          seq: Math.max(this.powerState.seq, options.daemonPayload.seq),
          lastClockSync: options.daemonPayload.clock_sync
        };
        this.emitState();
      }
      await this.activeWakeRevalidationPromise;
      return;
    }

    const myEpoch = ++this.powerCycleEpoch;
    this.lastResumeStartedAtMs = nowPerf;

    const job = (async () => {
      try {
        this.powerState = {
          ...this.powerState,
          suspended: false,
          revalidating: true,
          lastEvent: event,
          lastEventSource: source,
          lastEventAt: nowIso
        };

        // Immediately hold all active non-manual cages in `sleep_guard_revalidating` & flush Chromium sockets
        for (const cage of this.cages.values()) {
          if (cage.gateway && cage.preflightStatus === 'passed') {
            cage.pendingWakeRevalidation = true;
            cage.killSwitchEngaged = true;
            if (!cage.killSwitchReasons.includes('sleep_guard')) {
              cage.killSwitchReasons = (
                [...cage.killSwitchReasons, 'sleep_guard'] as KillSwitchLockReason[]
              ).sort();
            }
            if (!cage.hibernated && !cage.manualKillSwitchEngaged) {
              cage.networkHealth = {
                ...cage.networkHealth,
                state: 'sleep_guard_revalidating',
                reconnecting: false
              };
            }
          }
        }
        this.emitState();

        await Promise.all(
          [...this.cages.values()].map((c) =>
            c.session ? c.session.closeAllConnections().catch(() => {}) : Promise.resolve()
          )
        );

        const daemonRes =
          options?.daemonPayload ??
          (await this.engineClient.powerEvent(event).catch(() => null));

        if (myEpoch !== this.powerCycleEpoch) {
          return;
        }

        if (daemonRes) {
          this.powerState = {
            ...this.powerState,
            seq: daemonRes.seq || this.powerState.seq,
            lastEventAt: daemonRes.timestamp || nowIso,
            lastClockSync: daemonRes.clock_sync ?? this.powerState.lastClockSync
          };
          this.emitState();
        }

        // Revalidate all bound cages sequentially while locked under `sleep_guard`.
        // Each cage runs in an independent `try/catch` so a single cage error NEVER skips subsequent cages!
        for (const cid of [...this.cageOrder]) {
          if (myEpoch !== this.powerCycleEpoch) {
            return;
          }
          const cage = this.cages.get(cid);
          if (!cage || !cage.gateway || cage.preflightStatus !== 'passed') {
            continue;
          }

          try {
            // CRITICAL SAFETY INVARIANT:
            // If user explicitly enabled `manual` Kill Switch on this cage, release ONLY `sleep_guard`
            // so `manual` physical cut remains 100% engaged (0 bytes ever sent or unlocked!).
            if (cage.manualKillSwitchEngaged) {
              const ks = await this.engineClient
                .setKillSwitch(cage.id, false, {
                  reason: 'sleep_guard',
                  clearProtectiveLocks: false
                })
                .catch(() => null);
              if (ks) {
                this.applyKillSwitchResultToCage(cage, ks);
              } else {
                cage.killSwitchReasons = ['manual'];
                cage.manualKillSwitchEngaged = true;
                cage.killSwitchEngaged = true;
              }
              cage.pendingWakeRevalidation = false;
              this.emitState();
              continue;
            }

            if (cage.hibernated) {
              // Keep `pendingWakeRevalidation = true` while hibernated so waking this cage later
              // automatically revalidates the proxy exit and lifts `sleep_guard`.
              cage.pendingWakeRevalidation = true;
              continue;
            }

            await this.revalidateSingleCageAfterWake(cage, myEpoch);
            if (myEpoch === this.powerCycleEpoch) {
              cage.pendingWakeRevalidation = false;
            }
          } catch (cageWakeErr) {
            if (myEpoch !== this.powerCycleEpoch) {
              return;
            }
            const errMsg =
              cageWakeErr instanceof Error ? cageWakeErr.message : String(cageWakeErr);
            console.warn(
              `[gulugulu-desktop] Isolated wake revalidation error for cage '${cage.id}': ${errMsg}`
            );
            cage.killSwitchEngaged = true;
            if (!cage.killSwitchReasons.includes('sleep_guard')) {
              cage.killSwitchReasons = (
                [...cage.killSwitchReasons, 'sleep_guard'] as KillSwitchLockReason[]
              ).sort();
            }
            cage.networkHealth = {
              ...cage.networkHealth,
              state: 'sleep_guard_blocked',
              consecutiveFailures: Math.max(1, cage.networkHealth.consecutiveFailures + 1),
              lastCheckedAt: new Date().toISOString(),
              lastErrorCode: 'PROBE_FAILED',
              lastErrorReason: errMsg,
              reconnecting: false
            };
            cage.pendingWakeRevalidation = false;
            this.emitState();
          }
        }
      } finally {
        // Strictly reset `powerState.revalidating` ONLY when `myEpoch === this.powerCycleEpoch`,
        // ensuring global `CageHealthMonitor` NEVER deadlocks even if a cage threw during resume!
        if (myEpoch === this.powerCycleEpoch) {
          this.powerState = {
            ...this.powerState,
            revalidating: false
          };
          this.emitState();
        }
      }
    })();

    this.activeWakeRevalidationPromise = job;
    try {
      await job;
    } finally {
      if (this.activeWakeRevalidationPromise === job) {
        this.activeWakeRevalidationPromise = null;
      }
    }
  }

  private async revalidateSingleCageAfterWake(
    cage: ManagedCage,
    expectedEpoch: number
  ): Promise<void> {
    let resolvedEndpoints: ResolvedCageProxyEndpoints;
    try {
      resolvedEndpoints = await this.profileStore.resolveUpstreamProxyEndpoints(cage.id);
    } catch (err) {
      const invalidPreflight: PreflightResult = {
        cageId: cage.id,
        ok: false,
        blocked: true,
        code: 'INVALID_PROXY_CONFIG',
        expectedCountry: cage.profile.countryCode,
        actualCountry: null,
        exitIp: null,
        city: null,
        asn: null,
        org: null,
        dnsPop: null,
        latencyMs: null,
        probeSource: null,
        redactedProxy: cage.profile.redactedProxyUrl,
        reason: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString()
      };
      cage.lastPreflight = invalidPreflight;
      cage.networkHealth = {
        ...cage.networkHealth,
        state: 'sleep_guard_blocked',
        consecutiveFailures: 1,
        lastCheckedAt: invalidPreflight.checkedAt,
        lastErrorCode: 'INVALID_PROXY_CONFIG',
        lastErrorReason: invalidPreflight.reason,
        reconnecting: false
      };
      this.emitState();
      return;
    }

    // Brief retry window (up to 3 attempts, 350ms backoff) ONLY for transient Wi-Fi wake delays
    // (`PROXY_UNREACHABLE` / `PROBE_FAILED`); zero retry on `COUNTRY_MISMATCH` or `PROXY_AUTH_FAILED`!
    const maxAttempts = this.verifyMode ? 2 : 3;
    const retryBackoffMs = this.verifyMode ? 180 : 450;

    let lastRes = await this.engineClient.reconnectGateway({
      cage_id: cage.id,
      expected_country: cage.profile.countryCode,
      upstream_proxy: resolvedEndpoints.upstreamUrl,
      ...(resolvedEndpoints.relayUrl ? { relay_proxy: resolvedEndpoints.relayUrl } : {}),
      timeout_ms: 4000,
      keep_sleep_guard_on_unreachable: true
    });

    for (let attempt = 2; attempt <= maxAttempts; attempt++) {
      if (expectedEpoch !== this.powerCycleEpoch) {
        return;
      }
      if (
        lastRes.ok ||
        lastRes.preflight.code === 'COUNTRY_MISMATCH' ||
        lastRes.preflight.code === 'PROXY_AUTH_FAILED' ||
        lastRes.preflight.code === 'INVALID_PROXY_CONFIG'
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, retryBackoffMs));
      if (expectedEpoch !== this.powerCycleEpoch) {
        return;
      }
      // Re-resolve in case user edited proxy during wake retry window
      try {
        resolvedEndpoints = await this.profileStore.resolveUpstreamProxyEndpoints(cage.id);
      } catch {
        break;
      }
      lastRes = await this.engineClient.reconnectGateway({
        cage_id: cage.id,
        expected_country: cage.profile.countryCode,
        upstream_proxy: resolvedEndpoints.upstreamUrl,
        ...(resolvedEndpoints.relayUrl ? { relay_proxy: resolvedEndpoints.relayUrl } : {}),
        timeout_ms: 4000,
        keep_sleep_guard_on_unreachable: true
      });
    }

    if (expectedEpoch !== this.powerCycleEpoch) {
      return;
    }

    if (lastRes.gateway) {
      this.applyGatewayEndpointToCage(cage, lastRes.gateway);
    }
    if (cage.session) {
      await cage.session.closeAllConnections().catch(() => {});
    }

    if (lastRes.ok && lastRes.reconnected) {
      this.healthMonitor.resetFailures(cage.id);
      cage.lastPreflight = lastRes.preflight;
      cage.networkHealth = {
        state: 'healthy',
        consecutiveFailures: 0,
        lastHealthyAt: lastRes.preflight.checkedAt,
        lastCheckedAt: lastRes.preflight.checkedAt,
        lastErrorReason: null,
        lastErrorCode: null,
        reconnecting: false
      };
      this.emitState();
      return;
    }

    const failCode: PreflightFailureCode =
      lastRes.preflight.code === 'OK' ? 'PROXY_UNREACHABLE' : lastRes.preflight.code;
    const blockedState: CageNetworkHealthState =
      failCode === 'COUNTRY_MISMATCH' ? 'region_drift' : 'sleep_guard_blocked';

    cage.lastPreflight = {
      ...lastRes.preflight,
      ok: false,
      blocked: true,
      code: failCode
    };
    cage.networkHealth = {
      ...cage.networkHealth,
      state: blockedState,
      consecutiveFailures: Math.max(1, cage.networkHealth.consecutiveFailures + 1),
      lastCheckedAt: lastRes.preflight.checkedAt,
      lastErrorCode: failCode,
      lastErrorReason: lastRes.preflight.reason,
      reconnecting: false
    };
    this.emitState();
  }

  private applyResolvedThemeColors(): void {
    const resolved: ResolvedThemeMode =
      this.themePreference === 'system'
        ? nativeTheme.shouldUseDarkColors
          ? 'dark'
          : 'light'
        : this.themePreference;
    this.themeMode = resolved;
    const bgHex = resolved === 'light' ? '#f7f8fa' : '#0a0c10';
    if (!this.mainWindow.isDestroyed()) {
      this.mainWindow.setBackgroundColor(bgHex);
    }
    for (const cage of this.cages.values()) {
      for (const tab of cage.tabs) {
        if (!tab.view.webContents.isDestroyed()) {
          tab.view.setBackgroundColor(bgHex);
        }
      }
    }
  }

  public setThemeBackground(pref: ThemePreference): void {
    const validPref: ThemePreference = isThemePreference(pref) ? pref : 'dark';
    this.themePreference = validPref;
    if (nativeTheme.themeSource !== validPref) {
      nativeTheme.themeSource = validPref;
    }
    this.applyResolvedThemeColors();
  }

  public recordEngineBootStatus(status: {
    vm_state: string;
    vm_running: boolean;
    cold_boot_seconds?: number | null;
    balloon_target_mb?: number;
  }): void {
    this.vmState = status.vm_state;
    this.vmRunning = status.vm_running;
    if (!status.vm_running) {
      this.lastAppliedBalloonTargetMB = 0;
      this.clearAutoReclaimTimers();
    } else if (typeof status.balloon_target_mb === 'number' && status.balloon_target_mb > 0) {
      this.lastAppliedBalloonTargetMB = status.balloon_target_mb;
    }
    if (typeof status.cold_boot_seconds === 'number') {
      this.coldBootSeconds = status.cold_boot_seconds;
    }
    this.emitState();
    this.scheduleMemoryRefresh(50);
  }

  public async stopHeadlessVM(options?: {
    forceWithoutSyncError?: boolean;
    abortOnSyncFailure?: boolean;
  }): Promise<{
    vm_state: string;
    vm_running: boolean;
    bound_cages_preserved: string[];
  }> {
    this.clearAutoReclaimTimers();
    const stopped = await this.engineClient.stopHeadlessVM(options);
    this.recordEngineBootStatus(stopped);
    return stopped;
  }

  public getAutoReclaimDiagnostics(): AutoReclaimDiagnostics {
    return {
      emptyPtyReclaimDelayMs: this.emptyPtyReclaimDelayMs,
      ptyIdleReclaimMs: this.ptyIdleReclaimMs,
      ptyIdleReclaimCooldownMs: this.ptyIdleReclaimCooldownMs,
      emptyPtyTimerArmed: this.emptyPtyReclaimTimer !== null,
      ptyIdleTimerArmed: this.ptyIdleReclaimTimer !== null,
      reclaimInFlight: this.reclaimMemoryInFlight !== null,
      lastPtyActivityAt: this.ptyManager.getLastPtyActivityAt(),
      lastReclaimedPtyActivityAt: this.lastReclaimedPtyActivityAt,
      lastReclaimCompletedAt: this.lastReclaimCompletedAt,
      lastAppliedBalloonTargetMB: this.lastAppliedBalloonTargetMB,
      reclaimCounts: { ...this.reclaimCounts },
      lastResult: this.lastReclaimResult ? { ...this.lastReclaimResult } : null
    };
  }

  private clearAutoReclaimTimers(): void {
    if (this.emptyPtyReclaimTimer) {
      clearTimeout(this.emptyPtyReclaimTimer);
      this.emptyPtyReclaimTimer = null;
    }
    if (this.ptyIdleReclaimTimer) {
      clearTimeout(this.ptyIdleReclaimTimer);
      this.ptyIdleReclaimTimer = null;
    }
  }

  private handlePtySessionLifecycleForAutoReclaim(): void {
    if (this.disposed) {
      this.clearAutoReclaimTimers();
      return;
    }
    const hasActiveOrPending = this.ptyManager.hasActiveOrPendingSessions();
    if (hasActiveOrPending) {
      this.hadActiveOrPendingPtySessions = true;
      if (this.emptyPtyReclaimTimer) {
        clearTimeout(this.emptyPtyReclaimTimer);
        this.emptyPtyReclaimTimer = null;
      }
      this.schedulePtyIdleReclaimCheck();
      return;
    }

    if (this.ptyIdleReclaimTimer) {
      clearTimeout(this.ptyIdleReclaimTimer);
      this.ptyIdleReclaimTimer = null;
    }

    if (this.hadActiveOrPendingPtySessions) {
      this.hadActiveOrPendingPtySessions = false;
      this.scheduleEmptyPtyReclaim();
    }
  }

  private scheduleEmptyPtyReclaim(): void {
    if (this.emptyPtyReclaimTimer) {
      clearTimeout(this.emptyPtyReclaimTimer);
      this.emptyPtyReclaimTimer = null;
    }
    if (this.disposed || !this.vmRunning) {
      return;
    }
    this.emptyPtyReclaimTimer = setTimeout(() => {
      this.emptyPtyReclaimTimer = null;
      void (async () => {
        if (
          this.disposed ||
          !this.vmRunning ||
          this.ptyManager.hasActiveOrPendingSessions()
        ) {
          return;
        }
        await this.balloonSyncChain.catch(() => {});
        if (
          this.disposed ||
          !this.vmRunning ||
          this.ptyManager.hasActiveOrPendingSessions()
        ) {
          return;
        }
        await this.reclaimEngineMemory('all_pty_closed');
      })().catch(() => {});
    }, this.emptyPtyReclaimDelayMs);
    this.emptyPtyReclaimTimer.unref();
  }

  private schedulePtyIdleReclaimCheck(): void {
    if (this.disposed || !this.vmRunning || !this.ptyManager.hasActiveOrPendingSessions()) {
      if (this.ptyIdleReclaimTimer) {
        clearTimeout(this.ptyIdleReclaimTimer);
        this.ptyIdleReclaimTimer = null;
      }
      return;
    }

    const latestActivity = this.ptyManager.getLastPtyActivityAt();
    if (latestActivity <= 0 || latestActivity <= this.lastReclaimedPtyActivityAt) {
      if (this.ptyIdleReclaimTimer) {
        clearTimeout(this.ptyIdleReclaimTimer);
        this.ptyIdleReclaimTimer = null;
      }
      return;
    }

    const now = Date.now();
    const idleDueAt = latestActivity + this.ptyIdleReclaimMs;
    const cooldownDueAt =
      this.lastReclaimCompletedAt > 0
        ? this.lastReclaimCompletedAt + this.ptyIdleReclaimCooldownMs
        : 0;
    const targetAt = Math.max(idleDueAt, cooldownDueAt);
    const delayMs = Math.max(50, targetAt - now);

    if (this.ptyIdleReclaimTimer) {
      clearTimeout(this.ptyIdleReclaimTimer);
      this.ptyIdleReclaimTimer = null;
    }
    this.ptyIdleReclaimTimer = setTimeout(() => {
      this.ptyIdleReclaimTimer = null;
      this.handlePtyIdleTimerFired();
    }, delayMs);
    this.ptyIdleReclaimTimer.unref();
  }

  private handlePtyIdleTimerFired(): void {
    if (
      this.disposed ||
      !this.vmRunning ||
      this.powerState.suspended ||
      !this.ptyManager.hasActiveOrPendingSessions()
    ) {
      return;
    }

    const latestActivity = this.ptyManager.getLastPtyActivityAt();
    if (latestActivity <= 0 || latestActivity <= this.lastReclaimedPtyActivityAt) {
      return;
    }

    const now = Date.now();
    if (now - latestActivity < this.ptyIdleReclaimMs - 25) {
      this.schedulePtyIdleReclaimCheck();
      return;
    }

    if (this.ptyManager.isAnyCliInstalling()) {
      this.ptyIdleReclaimTimer = setTimeout(() => {
        this.ptyIdleReclaimTimer = null;
        this.handlePtyIdleTimerFired();
      }, this.ptyIdleReclaimMs);
      this.ptyIdleReclaimTimer.unref();
      return;
    }

    if (
      this.lastReclaimCompletedAt > 0 &&
      now - this.lastReclaimCompletedAt < this.ptyIdleReclaimCooldownMs - 25
    ) {
      this.schedulePtyIdleReclaimCheck();
      return;
    }

    void this.reclaimEngineMemory('pty_idle_60s').catch(() => {});
  }

  public async reclaimEngineMemory(
    trigger: EngineReclaimTrigger = 'manual'
  ): Promise<EngineReclaimMemoryResult> {
    if (this.reclaimMemoryInFlight) {
      return this.reclaimMemoryInFlight;
    }

    const task = (async (): Promise<EngineReclaimMemoryResult> => {
      const currentBaseMB = this.memoryFootprint
        ? Number(
            (
              this.memoryFootprint.daemonPhysFootprintMB +
              this.memoryFootprint.vmServicePhysFootprintMB
            ).toFixed(2)
          )
        : 0;

      if (this.disposed || this.isEngineUpgradeInProgressFn?.()) {
        return {
          ok: true,
          vmRunning: false,
          reclaimed: false,
          beforeMB: 0,
          afterMB: 0,
          reclaimedMB: 0,
          reclaimedCachedMB: 0,
          balloonPulsed: false,
          trigger,
          skippedReason: this.disposed ? 'disposed' : 'engine_upgrade_in_progress'
        };
      }

      if (!this.vmRunning) {
        const status = await this.engineClient.getStatus(false).catch(() => null);
        if (!status?.vm_running) {
          this.vmRunning = false;
          this.vmState = status?.vm_state || 'stopped';
          this.clearAutoReclaimTimers();
          const idleRes: EngineReclaimMemoryResult = {
            ok: true,
            vmRunning: false,
            reclaimed: false,
            beforeMB: 0,
            afterMB: 0,
            reclaimedMB: 0,
            reclaimedCachedMB: 0,
            balloonPulsed: false,
            trigger,
            skippedReason: 'vm_not_running'
          };
          this.lastReclaimResult = idleRes;
          return idleRes;
        }
        this.vmRunning = true;
        this.vmState = status.vm_state || 'running';
      }

      const activitySnapshotAtStart = this.ptyManager.getLastPtyActivityAt();

      try {
        const raw = await this.engineClient.reclaimMemory();
        if (!raw.vm_running) {
          this.vmRunning = false;
          this.vmState = 'stopped';
          this.clearAutoReclaimTimers();
          await this.sampleMemoryFootprint(true).catch(() => {});
          const stoppedRes: EngineReclaimMemoryResult = {
            ok: true,
            vmRunning: false,
            reclaimed: false,
            beforeMB: 0,
            afterMB: 0,
            reclaimedMB: 0,
            reclaimedCachedMB: 0,
            balloonPulsed: false,
            trigger,
            skippedReason: 'vm_not_running'
          };
          this.lastReclaimResult = stoppedRes;
          return stoppedRes;
        }

        const rawBeforeObj = raw.before_phys_footprint as
          | Record<string, unknown>
          | undefined;
        const rawAfterObj = raw.phys_footprint as
          | Record<string, unknown>
          | undefined;
        const rawBeforeTotal = Number(rawBeforeObj?.total_phys_footprint_mb);
        const rawAfterTotal = Number(rawAfterObj?.total_phys_footprint_mb);
        const fallbackDaemonMB = this.memoryFootprint?.daemonPhysFootprintMB ?? 0;

        const beforeMB = Number(
          (Number.isFinite(rawBeforeTotal) && rawBeforeTotal > 0
            ? rawBeforeTotal
            : typeof raw.before_phys_footprint_mb === 'number'
              ? raw.before_phys_footprint_mb + fallbackDaemonMB
              : currentBaseMB
          ).toFixed(2)
        );

        const postSnap = await this.sampleMemoryFootprint(true).catch(() => null);
        this.scheduleMemoryRefresh(120);

        const afterMB = Number(
          (Number.isFinite(rawAfterTotal) && rawAfterTotal > 0
            ? rawAfterTotal
            : postSnap
              ? postSnap.daemonPhysFootprintMB + postSnap.vmServicePhysFootprintMB
              : typeof raw.after_phys_footprint_mb === 'number'
                ? raw.after_phys_footprint_mb + fallbackDaemonMB
                : beforeMB
          ).toFixed(2)
        );

        const reclaimedMB = Number(Math.max(0, beforeMB - afterMB).toFixed(2));
        const reclaimedCachedMB = Number(
          (Math.max(0, Number(raw.reclaimed_cached_kb ?? 0)) / 1024).toFixed(2)
        );

        if (raw.ok) {
          this.lastReclaimCompletedAt = Date.now();
          this.lastReclaimedPtyActivityAt = Math.max(
            this.lastReclaimedPtyActivityAt,
            activitySnapshotAtStart
          );
          this.reclaimCounts[trigger] = (this.reclaimCounts[trigger] ?? 0) + 1;
        }

        const result: EngineReclaimMemoryResult = {
          ok: Boolean(raw.ok),
          vmRunning: true,
          reclaimed: Boolean(raw.reclaimed),
          beforeMB,
          afterMB,
          reclaimedMB,
          reclaimedCachedMB,
          balloonPulsed: Boolean(raw.balloon_pulsed),
          trigger
        };
        this.lastReclaimResult = result;
        return result;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const failRes: EngineReclaimMemoryResult = {
          ok: false,
          vmRunning: this.vmRunning,
          reclaimed: false,
          beforeMB: currentBaseMB,
          afterMB: currentBaseMB,
          reclaimedMB: 0,
          reclaimedCachedMB: 0,
          balloonPulsed: false,
          trigger,
          error: errMsg
        };
        this.lastReclaimResult = failRes;
        return failRes;
      }
    })();

    this.reclaimMemoryInFlight = task;
    try {
      return await task;
    } finally {
      if (this.reclaimMemoryInFlight === task) {
        this.reclaimMemoryInFlight = null;
      }
      this.schedulePtyIdleReclaimCheck();
    }
  }

  private startMemoryPolling(): void {
    this.scheduleMemoryRefresh(120);
    this.memoryPollTimer = setInterval(() => {
      void this.sampleMemoryFootprint().catch(() => {});
    }, 3000);
    this.memoryPollTimer.unref();
  }

  private scheduleMemoryRefresh(delayMs = 280): void {
    const t = setTimeout(() => {
      void this.sampleMemoryFootprint().catch(() => {});
    }, delayMs);
    t.unref();
  }

  public async sampleMemoryFootprint(
    forceFreshAndEmit = false
  ): Promise<HostMemoryFootprintSnapshot> {
    if (this.memorySampleInFlight) {
      if (!forceFreshAndEmit) {
        return this.memorySampleInFlight;
      }
      await this.memorySampleInFlight.catch(() => {});
    }
    this.memorySampleInFlight = (async () => {
      const metrics = app.getAppMetrics();
      const electronPids: number[] = [];
      const fallbackRssBytesByPid: Record<string, number> = {};
      for (const m of metrics) {
        if (typeof m.pid === 'number' && m.pid > 0) {
          electronPids.push(m.pid);
          const workingSetKB = m.memory?.workingSetSize ?? 0;
          if (workingSetKB > 0) {
            fallbackRssBytesByPid[String(m.pid)] = Math.round(workingSetKB * 1024);
          }
        }
      }
      const snapshot = await this.engineClient.sampleMemoryFootprint({
        electronPids,
        fallbackRssBytesByPid
      });
      this.vmRunning = snapshot.vmRunning;
      this.vmState = snapshot.vmState;
      if (!snapshot.vmRunning) {
        this.clearAutoReclaimTimers();
      }

      const prevMB = this.memoryFootprint?.totalPhysFootprintMB ?? -100;
      const prevRunning = this.memoryFootprint?.vmRunning;
      this.memoryFootprint = snapshot;
      if (
        forceFreshAndEmit ||
        Math.abs(snapshot.totalPhysFootprintMB - prevMB) >= 1.5 ||
        prevRunning !== snapshot.vmRunning
      ) {
        this.emitState();
      }
      return snapshot;
    })();

    try {
      return await this.memorySampleInFlight;
    } finally {
      this.memorySampleInFlight = null;
    }
  }

  public async setModalOverlayOpen(open: boolean): Promise<void> {
    const nextOpen = Boolean(open);
    const epoch = ++this.modalOverlayEpoch;

    if (!nextOpen) {
      const hadSnapshot = this.yieldedViewportSnapshot !== null;
      if (!this.modalOverlayOpen && !hadSnapshot) {
        return;
      }
      this.modalOverlayOpen = false;
      this.yieldedViewportSnapshot = null;
      this.mountActiveTabView();
      this.emitState();
      return;
    }

    if (this.modalOverlayOpen) {
      return;
    }

    let capturedSnapshot: YieldedViewportSnapshot | null = null;
    const viewToCapture = this.mountedView;
    const activeCageId = this.activeCageId;
    const boundsSnap = { ...this.viewportBounds };
    if (
      viewToCapture &&
      !viewToCapture.webContents.isDestroyed() &&
      activeCageId &&
      boundsSnap.width > 0 &&
      boundsSnap.height > 0
    ) {
      const activeTabId = this.getActiveTab(activeCageId)?.id ?? '';
      const captureWithShortRetry = async (): Promise<Electron.NativeImage | null> => {
        if (viewToCapture.webContents.isDestroyed()) {
          return null;
        }
        const first = await viewToCapture.webContents.capturePage().catch(() => null);
        if (first && !first.isEmpty()) {
          return first;
        }
        await new Promise<void>((resolve) => {
          const retryTimer = setTimeout(resolve, 24);
          retryTimer.unref();
        });
        if (epoch !== this.modalOverlayEpoch || viewToCapture.webContents.isDestroyed()) {
          return null;
        }
        return viewToCapture.webContents.capturePage().catch(() => null);
      };
      try {
        const img = await Promise.race<Electron.NativeImage | null>([
          captureWithShortRetry(),
          new Promise<null>((resolve) => {
            const timer = setTimeout(() => resolve(null), 120);
            timer.unref();
          })
        ]);
        if (epoch !== this.modalOverlayEpoch) {
          return;
        }
        if (img && !img.isEmpty()) {
          const jpegBuf = img.toJPEG(92);
          if (jpegBuf.length > 0) {
            capturedSnapshot = {
              cageId: activeCageId,
              tabId: activeTabId,
              dataUrl: `data:image/jpeg;base64,${jpegBuf.toString('base64')}`,
              width: boundsSnap.width,
              height: boundsSnap.height
            };
          }
        }
      } catch {
        // Degrade silently without blocking popover or modal open
      }
      if (epoch !== this.modalOverlayEpoch) {
        return;
      }
    }

    this.yieldedViewportSnapshot = capturedSnapshot;
    this.modalOverlayOpen = true;
    this.mountActiveTabView();
    this.emitState();
  }

  public setOnboardingOverlayOpen(open: boolean): void {
    if (this.onboardingOverlayOpen === open) {
      return;
    }
    this.onboardingOverlayOpen = open;
    this.mountActiveTabView();
    this.emitState();
  }

  public setViewportBounds(bounds: ViewportBounds): void {
    const contentBounds = !this.mainWindow.isDestroyed()
      ? this.mainWindow.getContentBounds()
      : null;

    const x = Math.max(0, Math.round(bounds.x));
    const y = Math.max(0, Math.round(bounds.y));
    const maxW = contentBounds ? Math.max(0, contentBounds.width - x) : Math.max(0, Math.round(bounds.width));
    const maxH = contentBounds ? Math.max(0, contentBounds.height - y) : Math.max(0, Math.round(bounds.height));

    const width = Math.min(maxW, Math.max(0, Math.round(bounds.width)));
    const height = Math.min(maxH, Math.max(0, Math.round(bounds.height)));

    if (typeof bounds.rightInset === 'number' && Number.isFinite(bounds.rightInset)) {
      this.viewportRightInset = Math.max(0, Math.round(bounds.rightInset));
    } else if (contentBounds) {
      this.viewportRightInset = Math.max(0, contentBounds.width - (x + width));
    }

    if (typeof bounds.bottomInset === 'number' && Number.isFinite(bounds.bottomInset)) {
      this.viewportBottomInset = Math.max(0, Math.round(bounds.bottomInset));
    } else if (contentBounds) {
      this.viewportBottomInset = Math.max(0, contentBounds.height - (y + height));
    }

    const clean: ViewportBounds = { x, y, width, height };
    this.viewportBounds = clean;
    if (this.mountedView) {
      this.mountedView.setBounds(clean);
    }
  }

  public getViewportBounds(): ViewportBounds {
    return { ...this.viewportBounds };
  }

  private reclampViewportToWindow(): void {
    if (this.mainWindow.isDestroyed()) {
      return;
    }
    const contentBounds = this.mainWindow.getContentBounds();
    const x = Math.min(contentBounds.width, Math.max(0, this.viewportBounds.x));
    const y = Math.min(contentBounds.height, Math.max(0, this.viewportBounds.y));
    const width =
      this.layoutState.layoutMode === 'split' &&
      this.layoutState.splitBrowserPosition === 'left'
        ? Math.min(this.viewportBounds.width, Math.max(0, contentBounds.width - x))
        : Math.max(0, contentBounds.width - x - this.viewportRightInset);
    const height = Math.max(0, contentBounds.height - y - this.viewportBottomInset);
    this.viewportBounds = { x, y, width, height };
    if (this.mountedView) {
      this.mountedView.setBounds(this.viewportBounds);
    }
  }

  private unmountCurrentView(): void {
    if (this.mountedView) {
      try {
        if (!this.mainWindow.isDestroyed()) {
          this.mainWindow.contentView.removeChildView(this.mountedView);
        }
      } catch {
        // Ignore
      }
      this.mountedView = null;
    }
  }

  public isTerminalFocused(): boolean {
    return this.terminalFocused;
  }

  /**
   * Pulls native macOS `NSWindow.firstResponder` back from the right-hand child `WebContentsView`
   * to `mainWindow.webContents` so keyboard input routes 100% into `xterm.js` / workbench shell UI.
   */
  public focusMainRenderer(terminalFocused = true): void {
    this.terminalFocused = Boolean(terminalFocused);
    if (!this.mainWindow.isDestroyed() && !this.mainWindow.webContents.isDestroyed()) {
      this.mainWindow.webContents.focus();
    }
  }

  public setTerminalFocused(focused: boolean, restoreWebViewFocusWhenUnfocused = false): void {
    this.terminalFocused = Boolean(focused);
    if (
      !this.terminalFocused &&
      restoreWebViewFocusWhenUnfocused &&
      !this.modalOverlayOpen &&
      this.mountedView &&
      !this.mountedView.webContents.isDestroyed()
    ) {
      this.mountedView.webContents.focus();
    }
  }

  private mountActiveTabView(): void {
    if (this.mainWindow.isDestroyed()) {
      return;
    }
    if (
      this.modalOverlayOpen ||
      this.onboardingOverlayOpen ||
      !this.activeCageId ||
      this.layoutState.layoutMode === 'code'
    ) {
      this.unmountCurrentView();
      return;
    }
    const activeCage = this.cages.get(this.activeCageId);
    if (
      !activeCage ||
      activeCage.preflightStatus !== 'passed' ||
      activeCage.hibernated
    ) {
      // Strictly never mount a WebContentsView unless Pre-flight Region Guard passed and view is awake!
      this.unmountCurrentView();
      return;
    }

    const nextTab = this.getActiveTab(this.activeCageId);
    const nextView = nextTab?.view ?? null;

    if (this.mountedView && this.mountedView !== nextView) {
      this.unmountCurrentView();
    }

    if (nextView) {
      const didMountNewView = this.mountedView !== nextView;
      nextView.setBounds(this.viewportBounds);
      if (didMountNewView) {
        this.mainWindow.contentView.addChildView(nextView);
        this.mountedView = nextView;
      }
      // Only focus the webpage when a genuinely new WebContentsView was mounted AND focus is NOT in xterm.js!
      if (didMountNewView && !this.terminalFocused && !nextView.webContents.isDestroyed()) {
        nextView.webContents.focus();
      }
    }
  }

  public findInPage(query: string, forward = true, findNext = false): void {
    const tab = this.getActiveTab(this.activeCageId);
    this.findInPageState.visible = true;
    this.findInPageState.query = query;
    if (!tab || tab.view.webContents.isDestroyed()) {
      this.emitState();
      return;
    }
    if (!query) {
      tab.view.webContents.stopFindInPage('clearSelection');
      this.findInPageState.activeMatchOrdinal = 0;
      this.findInPageState.matches = 0;
      this.emitState();
      return;
    }
    tab.view.webContents.findInPage(query, { forward, findNext });
    this.emitState();
  }

  public closeFindInPage(): void {
    this.stopFindInActiveTab(true);
    this.emitState();
  }

  private stopFindInActiveTab(hideBar: boolean): void {
    const tab = this.getActiveTab(this.activeCageId);
    if (tab && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.stopFindInPage('clearSelection');
    }
    this.findInPageState = {
      visible: hideBar ? false : this.findInPageState.visible,
      query: hideBar ? '' : this.findInPageState.query,
      activeMatchOrdinal: 0,
      matches: 0
    };
  }

  public getActiveCageId(): CageId {
    return this.activeCageId;
  }

  public getCageOrder(): CageId[] {
    return [...this.cageOrder];
  }

  public getActiveTab(cageId: CageId = this.activeCageId): ManagedTab | null {
    const cage = this.cages.get(cageId);
    if (!cage) {
      return null;
    }
    return cage.tabs.find((t) => t.id === cage.activeTabId) ?? cage.tabs[0] ?? null;
  }

  public getManagedCage(cageId: CageId): ManagedCage {
    return this.requireCage(cageId);
  }

  public findManagedCage(cageId: CageId): ManagedCage | undefined {
    return this.cages.get(cageId);
  }

  public getMountedView(): WebContentsView | null {
    return this.mountedView;
  }

  private requireCage(cageId: CageId): ManagedCage {
    const cage = this.cages.get(cageId);
    if (!cage) {
      throw new Error(`Cage '${cageId}' does not exist`);
    }
    return cage;
  }

  public normalizeInputUrl(rawInput: string): string {
    const trimmed = rawInput.trim();
    if (!trimmed || trimmed === 'about:blank') {
      return 'about:blank';
    }
    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }
    if (trimmed.toLowerCase().startsWith('whoami.cage.test')) {
      return `http://${trimmed}`;
    }
    if (/^(localhost|127\.0\.0\.1)(:\d+)?([/:?#].*)?$/i.test(trimmed)) {
      return `http://${trimmed}`;
    }
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(trimmed)) {
      return `https://${trimmed}`;
    }
    return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
  }

  private normalizePopupUrl(rawUrl: string): string | null {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      return null;
    }
    if (/^https?:\/\//i.test(trimmed) || trimmed === 'about:blank') {
      return trimmed;
    }
    return null;
  }

  // ===========================================================================
  // Step 6.3.2: Passkey Challenge Detection & Locked-Region Temporary Chrome Assistant
  // ===========================================================================

  public recordPasskeyChallengeByWebContentsId(
    webContentsId: number,
    payload?: { kind?: string; url?: string }
  ): boolean {
    if (!Number.isInteger(webContentsId) || webContentsId <= 0) {
      return false;
    }
    for (const cage of this.cages.values()) {
      for (const tab of cage.tabs) {
        const wc = tab.view.webContents;
        if (!wc.isDestroyed() && wc.id === webContentsId) {
          const nowIso = new Date().toISOString();
          const seq = this.nextPasskeyChallengeSeq++;
          const rawPayloadUrl =
            typeof payload?.url === 'string' ? payload.url.trim() : '';
          const liveUrl = wc.getURL() || tab.url || rawPayloadUrl;
          tab.passkeyChallengeDetectedAt = nowIso;
          tab.passkeyChallengeUrl = liveUrl;
          tab.passkeyChallengeSeq = seq;
          cage.passkeyChallengeDetectedAt = nowIso;
          cage.passkeyChallengeUrl = liveUrl;
          cage.passkeyChallengeTabId = tab.id;
          cage.passkeyChallengeSeq = seq;
          this.emitState();
          return true;
        }
      }
    }
    return false;
  }

  private resolveCleanEntryUrlForPasskeyLaunch(
    cage: ManagedCage | undefined,
    input: PasskeyAssistantLaunchInput
  ): string | null {
    if (!cage) {
      return null;
    }
    const requestedTabId =
      typeof input?.tabId === 'string' ? input.tabId.trim() : '';
    if (requestedTabId) {
      const byId = cage.tabs.find((t) => t.id === requestedTabId);
      if (byId) {
        return byId.lastCleanEntryUrl;
      }
    }
    const activeTab = this.getActiveTab(cage.id);
    const rawTarget =
      typeof input?.targetUrl === 'string' ? input.targetUrl.trim() : '';
    if (rawTarget) {
      if (
        activeTab &&
        (activeTab.url === rawTarget ||
          (!activeTab.view.webContents.isDestroyed() &&
            activeTab.view.webContents.getURL() === rawTarget))
      ) {
        return activeTab.lastCleanEntryUrl;
      }
      const matchedTab = cage.tabs.find(
        (t) =>
          t.url === rawTarget ||
          (!t.view.webContents.isDestroyed() &&
            t.view.webContents.getURL() === rawTarget)
      );
      if (matchedTab) {
        return matchedTab.lastCleanEntryUrl;
      }
    }
    return activeTab?.lastCleanEntryUrl ?? null;
  }

  public async launchPasskeyChrome(
    input: PasskeyAssistantLaunchInput
  ): Promise<PasskeyAssistantLaunchResult> {
    const cageId = typeof input?.cageId === 'string' ? input.cageId.trim() : '';
    const cage = cageId ? this.cages.get(cageId) : undefined;
    const gateCtx = cage
      ? {
          id: cage.id,
          exists: true,
          preflightStatus: cage.preflightStatus,
          sessionLocked: cage.sessionLocked,
          hibernated: cage.hibernated,
          killSwitchEngaged: cage.killSwitchEngaged,
          localProxyPort: cage.gateway?.local_proxy_port ?? 0,
          timezone: cage.preset.timezone,
          locale: cage.preset.locale
        }
      : null;

    const fallbackCleanEntryUrl = this.resolveCleanEntryUrlForPasskeyLaunch(
      cage,
      input
    );

    const res = await this.passkeyAssistant.launchForCage({
      cage: gateCtx,
      isSystemSuspendedOrRevalidating:
        this.powerState.suspended || this.powerState.revalidating,
      targetUrl: input?.targetUrl,
      fallbackCleanEntryUrl,
      replaceExisting: input?.replaceExisting
    });

    if (res.ok && res.session?.targetUrl && cage) {
      void this.maybeRegisterOAuthCallbackFromUrl(cage.id, res.session.targetUrl);
    }

    return {
      ...res,
      state: this.getSnapshot()
    };
  }

  public async closePasskeyChrome(cageId: CageId): Promise<PasskeyAssistantCloseResult> {
    const cleanId = typeof cageId === 'string' ? cageId.trim() : '';
    const closed = cleanId ? await this.passkeyAssistant.closeForCage(cleanId) : false;
    return {
      ok: true,
      closed,
      cageId: cleanId,
      state: this.getSnapshot()
    };
  }

  /**
   * Resolves the clean destination URL to navigate the cage tab to after Passkey cookies
   * have been written into `persist:cage-<id>`:
   * - If the cage tab is sitting on a Google session-bound intermediate URL (`/challenge/pk`,
   *   `/signin/oauth/.../consent`, or carrying `TL=`/`part=`/`dsh=`/`rapt=`/`flowName=`),
   *   NEVER reload that dead intermediate token URL; instead navigate back to `tab.lastCleanEntryUrl`
   *   (e.g. original `/o/oauth2/auth?...` or `https://gemini.google.com/app`), else a clean
   *   `https://` `continue`/`followup` param, else `https://myaccount.google.com/`.
   * - Returns `null` when `currentUrl` is already a clean non-intermediate page (safe to `reload()`).
   */
  private resolvePostPasskeySyncNavigationTarget(
    tab: ManagedTab,
    rawUrl: string
  ): string | null {
    if (
      !isGoogleSessionIntermediateUrl(rawUrl) &&
      !isGooglePasskeyChallengeUrl(rawUrl)
    ) {
      return null;
    }
    if (isCleanPasskeyEntryUrl(tab.lastCleanEntryUrl)) {
      return new URL(tab.lastCleanEntryUrl!.trim()).toString();
    }
    try {
      const parsed = new URL(rawUrl);
      for (const paramKey of ['continue', 'followup']) {
        const candidate = parsed.searchParams.get(paramKey)?.trim();
        if (
          candidate &&
          isCleanPasskeyEntryUrl(candidate) &&
          !isGooglePasskeyChallengeUrl(candidate)
        ) {
          return new URL(candidate).toString();
        }
      }
    } catch {
      // Fall through to default clean Google Account root
    }
    return DEFAULT_POST_PASSKEY_SYNC_FALLBACK_URL;
  }

  public async syncPasskeyChromeToCage(
    cageId: CageId
  ): Promise<PasskeyAssistantSyncResult> {
    const cleanId = typeof cageId === 'string' ? cageId.trim() : '';
    const cage = cleanId ? this.cages.get(cleanId) : undefined;
    const gateCtx = cage
      ? {
          id: cage.id,
          exists: true,
          preflightStatus: cage.preflightStatus,
          sessionLocked: cage.sessionLocked,
          hibernated: cage.hibernated,
          killSwitchEngaged: cage.killSwitchEngaged,
          localProxyPort: cage.gateway?.local_proxy_port ?? 0,
          timezone: cage.preset.timezone,
          locale: cage.preset.locale
        }
      : null;

    const targetSession = cage
      ? cage.session ?? session.fromPartition(cage.partition)
      : null;

    const syncRes = await this.passkeyAssistant.syncCookiesToCageAndClose({
      cage: gateCtx,
      targetSession,
      isSystemSuspendedOrRevalidating:
        this.powerState.suspended || this.powerState.revalidating
    });

    if (syncRes.ok && cage) {
      // Clear active Passkey challenge prompt state on this cage's tabs now that auth cookies arrived
      cage.passkeyChallengeDetectedAt = null;
      cage.passkeyChallengeUrl = null;
      cage.passkeyChallengeTabId = null;
      for (const t of cage.tabs) {
        t.passkeyChallengeDetectedAt = null;
        t.passkeyChallengeUrl = null;
      }

      const activeTab = this.getActiveTab(cage.id);
      if (activeTab && !activeTab.view.webContents.isDestroyed()) {
        const currentUrl = activeTab.view.webContents.getURL() || activeTab.url;
        const redirectTarget = this.resolvePostPasskeySyncNavigationTarget(
          activeTab,
          currentUrl
        );
        if (redirectTarget) {
          void this.navigateActiveTab(redirectTarget, cage.id).catch(() => {});
        } else if (currentUrl && currentUrl !== 'about:blank') {
          this.reload(false, cage.id);
        }
      }
      this.emitState();
    }

    return {
      ...syncRes,
      state: this.getSnapshot()
    };
  }

  public async closeAllPasskeyAssistants(): Promise<void> {
    await this.passkeyAssistant.closeAll();
  }

  public getPasskeyDebugSessionInfo(
    cageId: CageId
  ): ActivePasskeySessionDebugInfo | null {
    return this.passkeyAssistant.getDebugSessionInfo(cageId);
  }

  public getSnapshot(): WorkbenchStateSnapshot {
    const cagesRecord: Record<CageId, CageStateSnapshot> = {};
    let activeGatewayCount = 0;
    for (const cid of this.cageOrder) {
      const cage = this.cages.get(cid);
      if (cage?.gateway && cage.preflightStatus === 'passed') {
        activeGatewayCount += 1;
      }
      cagesRecord[cid] = this.serializeCage(cid);
    }

    const engineRuntime: EngineRuntimeStatus = {
      daemonPid: this.engineClient.daemonPid,
      vmState: this.vmState,
      vmRunning: this.vmRunning,
      coldBootSeconds: this.coldBootSeconds,
      activeGatewayCount
    };

    return {
      liveMode: this.liveMode,
      verifyMode: this.verifyMode,
      daemonPid: this.engineClient.daemonPid,
      socketPath: this.engineClient.socketPath,
      ptySocketPath: this.engineClient.ptySocketPath,
      activeCageId: this.activeCageId,
      cageOrder: [...this.cageOrder],
      lastSwitchLatencyMs: this.lastSwitchLatencyMs,
      chromeVersion: this.chromeVersion,
      spoofedUserAgent: this.spoofedUserAgent,
      bookmarks: this.bookmarks.map((b) => ({ ...b })),
      regionPresets: [...REGION_PRESETS],
      findInPage: { ...this.findInPageState },
      layout: { ...this.layoutState },
      webViewMounted: this.mountedView !== null,
      yieldedViewportSnapshot: this.yieldedViewportSnapshot,
      engineRuntime,
      memoryFootprint: this.memoryFootprint,
      powerState: { ...this.powerState },
      healthMonitorIntervalMs: this.healthMonitor.getIntervalMs(),
      ...(this.getOnboardingSnapshot
        ? { onboarding: this.getOnboardingSnapshot() }
        : {}),
      ...(this.getUpdaterSnapshot
        ? { updater: this.getUpdaterSnapshot() }
        : {}),
      cages: cagesRecord
    };
  }

  private serializeCage(cageId: CageId): CageStateSnapshot {
    const cage = this.requireCage(cageId);
    const tabs: TabSnapshot[] = cage.tabs.map((tab) => {
      const alive = !tab.view.webContents.isDestroyed();
      return {
        id: tab.id,
        cageId: tab.cageId,
        title: tab.title || 'New Tab',
        url: tab.url,
        isLoading: tab.isLoading,
        canGoBack: alive ? tab.view.webContents.navigationHistory.canGoBack() : false,
        canGoForward: alive ? tab.view.webContents.navigationHistory.canGoForward() : false,
        lastError: tab.lastError,
        backgroundThrottling: alive ? tab.view.webContents.getBackgroundThrottling() : false,
        lastCleanEntryUrl: tab.lastCleanEntryUrl,
        passkeyChallengeDetectedAt: tab.passkeyChallengeDetectedAt,
        passkeyChallengeUrl: tab.passkeyChallengeUrl,
        passkeyChallengeSeq: tab.passkeyChallengeSeq
      };
    });

    return {
      id: cage.id,
      profile: cage.profile,
      preset: cage.preset,
      partition: cage.partition,
      localProxyHost: cage.gateway?.local_proxy_host ?? '127.0.0.1',
      localProxyPort: cage.gateway?.local_proxy_port ?? 0,
      proxyRules: cage.proxyRules,
      upstreamScheme:
        cage.profile.proxy.exitSource === 'pool'
          ? cage.profile.proxy.exitNodeProtocol ?? 'mihomo'
          : cage.gateway?.upstream_proxy.split('://')[0] ?? cage.profile.proxy.protocol,
      upstreamEndpoint:
        cage.profile.proxy.exitSource === 'pool' ||
        cage.profile.proxy.relaySource === 'pool'
          ? cage.profile.redactedProxyUrl
          : cage.gateway?.relay_proxy
            ? `${cage.gateway.relay_proxy} → ${cage.gateway.upstream_proxy}`
            : cage.gateway?.upstream_proxy ?? cage.profile.redactedProxyUrl,
      killSwitchEngaged: cage.killSwitchEngaged,
      manualKillSwitchEngaged: cage.manualKillSwitchEngaged,
      killSwitchReasons: [...cage.killSwitchReasons],
      networkHealth: { ...cage.networkHealth },
      sessionLocked: cage.sessionLocked,
      hibernated: cage.hibernated,
      hibernatedTabCount: cage.hibernatedTabUrls.length,
      containerRunning: cage.containerRunning,
      containerFrozen: cage.containerFrozen,
      containerAnchorPid: cage.containerAnchorPid,
      containerCgroupPath: cage.containerCgroupPath,
      containerMachineId: cage.containerMachineId,
      preflightStatus: cage.preflightStatus,
      lastPreflight: cage.lastPreflight,
      activeTabId: cage.activeTabId,
      tabs,
      ptySessions: this.ptyManager.listSessions(cage.id),
      lastObservedAcceptLanguage: cage.lastObservedAcceptLanguage,
      lastObservedUserAgent: cage.lastObservedUserAgent,
      lastObservedSecChUa: cage.lastObservedSecChUa,
      lastObservedSecChUaFullVersionList: cage.lastObservedSecChUaFullVersionList,
      passkeyChallengeDetectedAt: cage.passkeyChallengeDetectedAt,
      passkeyChallengeUrl: cage.passkeyChallengeUrl,
      passkeyChallengeTabId: cage.passkeyChallengeTabId,
      passkeyChallengeSeq: cage.passkeyChallengeSeq,
      passkeyChromeSession: this.passkeyAssistant.getSessionSnapshot(cage.id)
    };
  }

  private emitState(): void {
    if (!this.mainWindow.isDestroyed()) {
      this.onStateChanged(this.getSnapshot());
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.yieldedViewportSnapshot = null;
    this.clearAutoReclaimTimers();
    this.powerCycleEpoch += 1;
    nativeTheme.removeListener('updated', this.onNativeThemeUpdated);
    this.healthMonitor.dispose();
    this.unsubscribeOpenUrl();
    this.unsubscribePowerState();
    if (this.memoryPollTimer) {
      clearInterval(this.memoryPollTimer);
      this.memoryPollTimer = null;
    }
    this.workspaceFileService.dispose();
    this.ptyManager.dispose();
    this.passkeyAssistant.disposeSync();
    this.unmountCurrentView();
    for (const cage of this.cages.values()) {
      this.teardownCageTabs(cage);
    }
  }
}
