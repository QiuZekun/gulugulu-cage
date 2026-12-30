import { contextBridge, ipcRenderer } from 'electron';
import type {
  AiCliToolId,
  AppUpdateProgressPayload,
  AppUpdaterCheckOptions,
  AppUpdaterOpenDmgResult,
  AppUpdaterSettingsPatch,
  AppUpdaterStateSnapshot,
  BookmarkPreset,
  CageCheckHealthResult,
  CageCliToolStatus,
  CageContextAction,
  CageId,
  CageReconnectInput,
  CageReconnectResult,
  CageSyncDeleteCloudResult,
  CageSyncExportFileInput,
  CageSyncExportFileResult,
  CageSyncImportFileInput,
  CageSyncImportFileResult,
  CageSyncPullInput,
  CageSyncPullResult,
  CageSyncPushInput,
  CageSyncPushResult,
  CageSyncSettingsPatch,
  CageSyncStatusSnapshot,
  CreateCageProfileInput,
  CreatePtySessionInput,
  DraftProxyProbeInput,
  EgressNicSnapshot,
  EnginePowerEventKind,
  EngineReclaimMemoryResult,
  GuluguluWorkbenchAPI,
  LayoutActionKind,
  MihomoEngineStatusSnapshot,
  OnboardingCompleteInput,
  OnboardingCompleteResult,
  OnboardingEnvironmentCheck,
  OnboardingOfflineImportInput,
  OnboardingPickedOfflineSource,
  OnboardingProgressPayload,
  OnboardingStartDownloadInput,
  OnboardingStateSnapshot,
  OnboardingVerifyEngineResult,
  PasskeyAssistantCloseResult,
  PasskeyAssistantLaunchInput,
  PasskeyAssistantLaunchResult,
  PasskeyAssistantSyncResult,
  ProxyClientScanResult,
  ProxyLatencyTestInput,
  ProxyLatencyTestResult,
  ProxyPoolDeleteSourceResult,
  ProxyPoolImportDiscoveredInput,
  ProxyPoolImportFileInput,
  ProxyPoolImportLinksInput,
  ProxyPoolImportResult,
  ProxyPoolImportUrlInput,
  ProxyPoolSnapshot,
  PtyDataEvent,
  PtyExitEvent,
  PtySessionSnapshot,
  TerminalTabPreset,
  ThemePreference,
  UnsavedBeforeQuitAckPayload,
  UnsavedBeforeQuitCheckEvent,
  UnsavedBeforeQuitResponsePayload,
  UnsavedQuitGuardAbortedEvent,
  UnsavedQuitGuardCancelledEvent,
  UpdateCageProfileInput,
  ViewportBounds,
  WorkbenchLayoutState,
  WorkbenchStateSnapshot,
  WorkspaceFsChangedEvent,
  WorkspaceFsCreateInput,
  WorkspaceFsDeleteInput,
  WorkspaceFsDeleteResult,
  WorkspaceFsEntry,
  WorkspaceFsListDirInput,
  WorkspaceFsReadFileInput,
  WorkspaceFsReadFileResult,
  WorkspaceFsRenameInput,
  WorkspaceFsRevealInput,
  WorkspaceFsRevealResult,
  WorkspaceFsWriteFileInput,
  WorkspaceFsWriteFileResult,
  WorkspaceLayoutMode,
  WorkspaceMountInput,
  WorkspaceTreeContextAction,
  WorkspaceTreeContextMenuInput
} from '../shared/types';

const api: GuluguluWorkbenchAPI = {
  getInitialState: () => ipcRenderer.invoke('workbench:get-state'),
  switchCage: (cageId: CageId) => ipcRenderer.invoke('workbench:switch-cage', cageId),
  activateCage: (cageId: CageId, targetUrl?: string) =>
    ipcRenderer.invoke('workbench:activate-cage', { cageId, targetUrl }),
  retryPreflight: (cageId: CageId) =>
    ipcRenderer.invoke('workbench:retry-preflight', { cageId }),
  createTab: (url?: string, cageId?: CageId) =>
    ipcRenderer.invoke('workbench:create-tab', { url, cageId }),
  switchTab: (tabId: string, cageId?: CageId) =>
    ipcRenderer.invoke('workbench:switch-tab', { tabId, cageId }),
  closeTab: (tabId?: string, cageId?: CageId) =>
    ipcRenderer.invoke('workbench:close-tab', { tabId, cageId }),
  navigate: (url: string) => ipcRenderer.invoke('workbench:navigate', url),
  goBack: () => ipcRenderer.invoke('workbench:go-back'),
  goForward: () => ipcRenderer.invoke('workbench:go-forward'),
  reload: () => ipcRenderer.invoke('workbench:reload'),
  setKillSwitch: (cageId: CageId, engaged: boolean) =>
    ipcRenderer.invoke('workbench:set-kill-switch', { cageId, engaged }),
  setViewportBounds: (bounds: ViewportBounds) =>
    ipcRenderer.invoke('workbench:set-viewport-bounds', bounds),
  setModalOpen: (open: boolean) => ipcRenderer.invoke('workbench:set-modal-open', open),
  findInPage: (query: string, forward = true, findNext = false) =>
    ipcRenderer.invoke('workbench:find-in-page', { query, forward, findNext }),
  closeFindInPage: () => ipcRenderer.invoke('workbench:close-find-in-page'),

  // Step 1.5: Multi-cage view hibernation, tab reordering, telemetry & theme polish IPCs
  hibernateCage: (cageId: CageId) => ipcRenderer.invoke('workbench:hibernate-cage', { cageId }),
  wakeCage: (cageId: CageId) => ipcRenderer.invoke('workbench:wake-cage', { cageId }),
  reorderTabs: (fromIndex: number, toIndex: number, cageId?: CageId) =>
    ipcRenderer.invoke('workbench:reorder-tabs', { fromIndex, toIndex, cageId }),
  refreshLatency: (cageId?: CageId) =>
    ipcRenderer.invoke('workbench:refresh-latency', { cageId }),
  getMemoryFootprint: () => ipcRenderer.invoke('workbench:get-memory-footprint'),
  setThemeBackground: (theme: ThemePreference) =>
    ipcRenderer.invoke('workbench:set-theme-background', theme),
  saveBookmarks: (bookmarks: BookmarkPreset[]) =>
    ipcRenderer.invoke('workbench:save-bookmarks', { bookmarks }),
  resetBookmarks: () => ipcRenderer.invoke('workbench:reset-bookmarks'),
  showCageContextMenu: (cageId: CageId): Promise<CageContextAction | null> =>
    ipcRenderer.invoke('workbench:show-cage-context-menu', { cageId }),

  // Step 1.4: CageProfile CRUD & Region Presets & Pre-flight Speed Test IPCs
  listRegionPresets: () => ipcRenderer.invoke('profiles:presets'),
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  createProfile: (input: CreateCageProfileInput) =>
    ipcRenderer.invoke('profiles:create', input),
  updateProfile: (input: UpdateCageProfileInput) =>
    ipcRenderer.invoke('profiles:update', input),
  resetFingerprintSeed: (cageId: CageId) =>
    ipcRenderer.invoke('profiles:reset-fingerprint-seed', { cageId }),
  deleteProfile: (cageId: CageId) => ipcRenderer.invoke('profiles:delete', cageId),
  testProxyPreflight: (input: DraftProxyProbeInput) =>
    ipcRenderer.invoke('profiles:test-proxy', input),

  // Step 2.3: Native Authorized Workspace Directory Picker & Per-Cage VirtioFS Mount Sync IPCs
  pickWorkspaceDirectory: () => ipcRenderer.invoke('profiles:pick-workspace-dir'),
  addWorkspaceMount: (cageId: CageId, mount: WorkspaceMountInput) =>
    ipcRenderer.invoke('profiles:add-workspace-mount', { cageId, mount }),
  removeWorkspaceMount: (cageId: CageId, mountNameOrId: string) =>
    ipcRenderer.invoke('profiles:remove-workspace-mount', { cageId, mountNameOrId }),

  // Step 2.4: Per-Cage Multi-Tab PTY Stream & xterm.js Split Panel IPCs
  ptyCreate: (input?: CreatePtySessionInput): Promise<PtySessionSnapshot> =>
    ipcRenderer.invoke('pty:create', input ?? {}),
  ptyWrite: (sessionId: string, data: string | Uint8Array): Promise<void> => {
    ipcRenderer.send('pty:write', { sessionId, data });
    return Promise.resolve();
  },
  ptyResize: (sessionId: string, cols: number, rows: number): Promise<void> => {
    ipcRenderer.send('pty:resize', { sessionId, cols, rows });
    return Promise.resolve();
  },
  ptyClose: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke('pty:close', { sessionId }),
  ptyList: (cageId?: CageId): Promise<PtySessionSnapshot[]> =>
    ipcRenderer.invoke('pty:list', { cageId }),
  focusMainRenderer: (terminalFocused = true): Promise<void> =>
    ipcRenderer.invoke('workbench:focus-main-renderer', { terminalFocused }),
  setTerminalFocused: (
    focused: boolean,
    restoreWebViewFocusWhenUnfocused = false
  ): void => {
    ipcRenderer.send('workbench:set-terminal-focused', {
      focused,
      restoreWebViewFocusWhenUnfocused
    });
  },
  readClipboardText: (): Promise<string> => ipcRenderer.invoke('workbench:clipboard-read'),
  writeClipboardText: (text: string): Promise<void> =>
    ipcRenderer.invoke('workbench:clipboard-write', { text }),

  onPtyData: (callback: (event: PtyDataEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: PtyDataEvent) => {
      callback(payload);
    };
    ipcRenderer.on('pty:data', handler);
    return () => {
      ipcRenderer.removeListener('pty:data', handler);
    };
  },

  onPtyExit: (callback: (event: PtyExitEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: PtyExitEvent) => {
      callback(payload);
    };
    ipcRenderer.on('pty:exit', handler);
    return () => {
      ipcRenderer.removeListener('pty:exit', handler);
    };
  },

  onToggleTerminal: (
    callback: (options?: { preset?: TerminalTabPreset; forceOpen?: boolean }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      options?: { preset?: TerminalTabPreset; forceOpen?: boolean }
    ) => {
      callback(options);
    };
    ipcRenderer.on('workbench:toggle-terminal', handler);
    return () => {
      ipcRenderer.removeListener('workbench:toggle-terminal', handler);
    };
  },

  onStateChanged: (callback: (state: WorkbenchStateSnapshot) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: WorkbenchStateSnapshot) => {
      callback(snapshot);
    };
    ipcRenderer.on('workbench:state-changed', handler);
    return () => {
      ipcRenderer.removeListener('workbench:state-changed', handler);
    };
  },

  onFocusAddressBar: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('workbench:focus-address-bar', handler);
    return () => {
      ipcRenderer.removeListener('workbench:focus-address-bar', handler);
    };
  },

  onToggleFindBar: (
    callback: (visible: boolean, source?: 'webview' | 'workbench') => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: boolean | { visible: boolean; source?: 'webview' | 'workbench' }
    ) => {
      if (typeof payload === 'boolean') {
        callback(payload, undefined);
      } else if (payload && typeof payload === 'object') {
        callback(Boolean(payload.visible), payload.source);
      }
    };
    ipcRenderer.on('workbench:toggle-find-bar', handler);
    return () => {
      ipcRenderer.removeListener('workbench:toggle-find-bar', handler);
    };
  },

  onToggleSidebar: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('workbench:toggle-sidebar', handler);
    return () => {
      ipcRenderer.removeListener('workbench:toggle-sidebar', handler);
    };
  },

  getLayoutState: (): Promise<WorkbenchLayoutState> =>
    ipcRenderer.invoke('workbench:get-layout-state'),

  updateLayoutState: (patch: Partial<WorkbenchLayoutState>): Promise<WorkbenchLayoutState> =>
    ipcRenderer.invoke('workbench:update-layout-state', patch),

  onSetLayoutMode: (
    callback: (payload: {
      mode: WorkspaceLayoutMode;
      reason?: 'shortcut' | 'menu' | 'oauth' | 'ipc';
      layout?: WorkbenchLayoutState;
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        mode: WorkspaceLayoutMode;
        reason?: 'shortcut' | 'menu' | 'oauth' | 'ipc';
        layout?: WorkbenchLayoutState;
      }
    ) => {
      callback(payload);
    };
    ipcRenderer.on('workbench:set-layout-mode', handler);
    return () => {
      ipcRenderer.removeListener('workbench:set-layout-mode', handler);
    };
  },

  onLayoutAction: (callback: (action: LayoutActionKind) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, action: LayoutActionKind) => {
      callback(action);
    };
    ipcRenderer.on('workbench:layout-action', handler);
    return () => {
      ipcRenderer.removeListener('workbench:layout-action', handler);
    };
  },

  // Step 3.2: Per-cage isolated Workspace File Tree CRUD, Finder integration & FSEvents real-time watch IPCs
  workspaceListDir: (input: WorkspaceFsListDirInput): Promise<WorkspaceFsEntry[]> =>
    ipcRenderer.invoke('workspace-fs:list-dir', input),
  workspaceCreateFile: (input: WorkspaceFsCreateInput): Promise<WorkspaceFsEntry> =>
    ipcRenderer.invoke('workspace-fs:create-file', input),
  workspaceCreateDir: (input: WorkspaceFsCreateInput): Promise<WorkspaceFsEntry> =>
    ipcRenderer.invoke('workspace-fs:create-dir', input),
  workspaceRename: (input: WorkspaceFsRenameInput): Promise<WorkspaceFsEntry> =>
    ipcRenderer.invoke('workspace-fs:rename', input),
  workspaceDelete: (input: WorkspaceFsDeleteInput): Promise<WorkspaceFsDeleteResult> =>
    ipcRenderer.invoke('workspace-fs:delete', input),
  workspaceRevealInFinder: (input: WorkspaceFsRevealInput): Promise<WorkspaceFsRevealResult> =>
    ipcRenderer.invoke('workspace-fs:reveal-in-finder', input),
  showWorkspaceContextMenu: (
    input: WorkspaceTreeContextMenuInput
  ): Promise<WorkspaceTreeContextAction | null> =>
    ipcRenderer.invoke('workspace-fs:context-menu', input),
  onWorkspaceFsChanged: (callback: (event: WorkspaceFsChangedEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: WorkspaceFsChangedEvent) => {
      callback(payload);
    };
    ipcRenderer.on('workspace-fs:changed', handler);
    return () => {
      ipcRenderer.removeListener('workspace-fs:changed', handler);
    };
  },

  // Step 3.3: Safe host file read/write with binary/size guards & SHA-256 optimistic concurrency lock IPCs
  workspaceReadFile: (input: WorkspaceFsReadFileInput): Promise<WorkspaceFsReadFileResult> =>
    ipcRenderer.invoke('workspace-fs:read-file', input),
  workspaceWriteFile: (input: WorkspaceFsWriteFileInput): Promise<WorkspaceFsWriteFileResult> =>
    ipcRenderer.invoke('workspace-fs:write-file', input),

  // Step 4.1: Zero-threshold Onboarding Engine Downloader, Zero-Dep Extractor & Anti-Drift Guide IPCs
  onboardingGetState: (): Promise<OnboardingStateSnapshot> =>
    ipcRenderer.invoke('onboarding:get-state'),
  onboardingRunEnvCheck: (): Promise<OnboardingEnvironmentCheck> =>
    ipcRenderer.invoke('onboarding:run-env-check'),
  onboardingSetCustomManifestUrl: (manifestUrl: string): Promise<OnboardingStateSnapshot> =>
    ipcRenderer.invoke('onboarding:set-custom-manifest-url', { manifestUrl }),
  onboardingStartDownload: (
    input?: OnboardingStartDownloadInput
  ): Promise<OnboardingStateSnapshot> =>
    ipcRenderer.invoke('onboarding:start-download', input ?? {}),
  onboardingRetryBoot: (): Promise<OnboardingStateSnapshot> =>
    ipcRenderer.invoke('onboarding:retry-boot'),
  onboardingPauseDownload: (): Promise<OnboardingStateSnapshot> =>
    ipcRenderer.invoke('onboarding:pause-download'),
  onboardingCancelDownload: (): Promise<OnboardingStateSnapshot> =>
    ipcRenderer.invoke('onboarding:cancel-download'),
  onboardingPickOfflineArchive: (): Promise<OnboardingPickedOfflineSource | null> =>
    ipcRenderer.invoke('onboarding:pick-offline-archive'),
  onboardingPickOfflineDirectory: (): Promise<OnboardingPickedOfflineSource | null> =>
    ipcRenderer.invoke('onboarding:pick-offline-directory'),
  onboardingImportOffline: (
    input: OnboardingOfflineImportInput
  ): Promise<OnboardingStateSnapshot> =>
    ipcRenderer.invoke('onboarding:import-offline', input),
  onboardingVerifyInstalledEngine: (): Promise<OnboardingVerifyEngineResult> =>
    ipcRenderer.invoke('onboarding:verify-installed-engine'),
  onboardingComplete: (input: OnboardingCompleteInput): Promise<OnboardingCompleteResult> =>
    ipcRenderer.invoke('onboarding:complete', input),
  onOnboardingProgress: (callback: (progress: OnboardingProgressPayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: OnboardingProgressPayload) => {
      callback(payload);
    };
    ipcRenderer.on('onboarding:progress', handler);
    return () => {
      ipcRenderer.removeListener('onboarding:progress', handler);
    };
  },
  onOnboardingOpenGuide: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('onboarding:open-guide', handler);
    return () => {
      ipcRenderer.removeListener('onboarding:open-guide', handler);
    };
  },

  // Step 4.2: Runtime Proxy Health Monitor, Zero-Restart Hot-Reconnect & Sleep/Wake Shield IPCs
  reconnectCage: (input: CageReconnectInput): Promise<CageReconnectResult> =>
    ipcRenderer.invoke('cage:reconnect', input),
  checkHealthNow: (cageId?: CageId): Promise<CageCheckHealthResult> =>
    ipcRenderer.invoke('cage:check-health-now', { cageId }),
  setHealthCheckInterval: (
    intervalMs: number
  ): Promise<{ intervalMs: number; state: WorkbenchStateSnapshot }> =>
    ipcRenderer.invoke('cage:set-health-interval', { intervalMs }),
  simulatePowerEvent: (event: EnginePowerEventKind): Promise<WorkbenchStateSnapshot> =>
    ipcRenderer.invoke('power:simulate-event', { event }),

  // Dual-Layer In-App & Headless Engine Atomic Updater IPCs
  updaterGetState: (): Promise<AppUpdaterStateSnapshot> =>
    ipcRenderer.invoke('updater:get-state'),
  updaterCheckForUpdates: (
    options?: AppUpdaterCheckOptions
  ): Promise<AppUpdaterStateSnapshot> =>
    ipcRenderer.invoke('updater:check', options ?? {}),
  updaterUpdateSettings: (
    patch: AppUpdaterSettingsPatch
  ): Promise<AppUpdaterStateSnapshot> =>
    ipcRenderer.invoke('updater:update-settings', patch),
  updaterDownloadAndInstallApp: (): Promise<AppUpdaterStateSnapshot> =>
    ipcRenderer.invoke('updater:install-app'),
  updaterInstallEngineUpdate: (): Promise<AppUpdaterStateSnapshot> =>
    ipcRenderer.invoke('updater:install-engine'),
  updaterCancelDownload: (): Promise<AppUpdaterStateSnapshot> =>
    ipcRenderer.invoke('updater:cancel'),
  updaterOpenVerifiedDmg: (): Promise<AppUpdaterOpenDmgResult> =>
    ipcRenderer.invoke('updater:open-dmg'),
  onUpdaterProgress: (callback: (progress: AppUpdateProgressPayload) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: AppUpdateProgressPayload
    ) => {
      callback(payload);
    };
    ipcRenderer.on('updater:progress', handler);
    return () => {
      ipcRenderer.removeListener('updater:progress', handler);
    };
  },
  onUpdaterStateChanged: (callback: (state: AppUpdaterStateSnapshot) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: AppUpdaterStateSnapshot
    ) => {
      callback(payload);
    };
    ipcRenderer.on('updater:state-changed', handler);
    return () => {
      ipcRenderer.removeListener('updater:state-changed', handler);
    };
  },
  onUpdaterMenuCheck: (callback: () => void) => {
    const handler = () => {
      callback();
    };
    ipcRenderer.on('updater:menu-check-for-updates', handler);
    return () => {
      ipcRenderer.removeListener('updater:menu-check-for-updates', handler);
    };
  },

  // Step 5.1: Read-Only Proxy Client Scanner, Multi-Format Node Pool & Managed Single-Instance mihomo IPCs
  proxyPoolScanClients: (): Promise<ProxyClientScanResult> =>
    ipcRenderer.invoke('proxy-pool:scan-clients'),
  proxyPoolImportDiscovered: (
    input: ProxyPoolImportDiscoveredInput
  ): Promise<ProxyPoolImportResult> =>
    ipcRenderer.invoke('proxy-pool:import-discovered', input),
  proxyPoolImportUrl: (
    input: ProxyPoolImportUrlInput
  ): Promise<ProxyPoolImportResult> =>
    ipcRenderer.invoke('proxy-pool:import-url', input),
  proxyPoolImportFile: (
    input?: ProxyPoolImportFileInput
  ): Promise<ProxyPoolImportResult> =>
    ipcRenderer.invoke('proxy-pool:import-file', input ?? {}),
  proxyPoolImportLinks: (
    input: ProxyPoolImportLinksInput
  ): Promise<ProxyPoolImportResult> =>
    ipcRenderer.invoke('proxy-pool:import-links', input),
  proxyPoolRefreshSource: (sourceId: string): Promise<ProxyPoolImportResult> =>
    ipcRenderer.invoke('proxy-pool:refresh-source', { sourceId }),
  proxyPoolDeleteSource: (sourceId: string): Promise<ProxyPoolDeleteSourceResult> =>
    ipcRenderer.invoke('proxy-pool:delete-source', { sourceId }),
  proxyPoolList: (): Promise<ProxyPoolSnapshot> =>
    ipcRenderer.invoke('proxy-pool:list'),
  proxyPoolTestLatency: (
    input?: ProxyLatencyTestInput
  ): Promise<ProxyLatencyTestResult> =>
    ipcRenderer.invoke('proxy-pool:test-latency', input ?? {}),
  proxyPoolGetEngineStatus: (): Promise<MihomoEngineStatusSnapshot> =>
    ipcRenderer.invoke('proxy-pool:engine-status'),
  proxyPoolListNics: (): Promise<EgressNicSnapshot> =>
    ipcRenderer.invoke('proxy-pool:list-nics'),
  proxyPoolSetEgressNic: (
    interfaceName: string
  ): Promise<{ nics: EgressNicSnapshot; engine: MihomoEngineStatusSnapshot }> =>
    ipcRenderer.invoke('proxy-pool:set-egress-nic', { interfaceName }),

  // Step 6.1: Per-Cage Isolated Multi-AI CLI Registry, Probe & Lifecycle Management IPCs
  cliToolsList: (cageId: CageId): Promise<CageCliToolStatus[]> =>
    ipcRenderer.invoke('cli-tools:list', { cageId }),
  cliToolsUninstall: (
    cageId: CageId,
    toolId: AiCliToolId
  ): Promise<CageCliToolStatus[]> =>
    ipcRenderer.invoke('cli-tools:uninstall', { cageId, toolId }),
  cliToolsReclaimMemory: (): Promise<{
    ok: boolean;
    vm_running: boolean;
    reclaimed: boolean;
    reclaimed_cached_kb?: number;
    balloon_pulsed?: boolean;
    balloon_pulse_target_mb?: number;
    before_phys_footprint_mb?: number;
    after_phys_footprint_mb?: number;
  }> => ipcRenderer.invoke('cli-tools:reclaim-memory'),

  // Step 6.2: AES-256-GCM End-to-End Encrypted `.gulucage` Backup, Cross-Mac Cookie Re-Encryption & iCloud Drive Sync IPCs
  syncGetStatus: (): Promise<CageSyncStatusSnapshot> =>
    ipcRenderer.invoke('sync:get-status'),
  syncUpdateSettings: (patch: CageSyncSettingsPatch): Promise<CageSyncStatusSnapshot> =>
    ipcRenderer.invoke('sync:update-settings', patch),
  syncPickDirectory: (): Promise<{
    directoryPath: string;
    status: CageSyncStatusSnapshot;
  } | null> => ipcRenderer.invoke('sync:pick-directory'),
  syncPushCage: (input: CageSyncPushInput): Promise<CageSyncPushResult> =>
    ipcRenderer.invoke('sync:push-cage', input),
  syncPullCage: (input: CageSyncPullInput): Promise<CageSyncPullResult> =>
    ipcRenderer.invoke('sync:pull-cage', input),
  syncDeleteCloudCage: (cageId: CageId): Promise<CageSyncDeleteCloudResult> =>
    ipcRenderer.invoke('sync:delete-cloud-cage', { cageId }),
  syncExportFile: (input: CageSyncExportFileInput): Promise<CageSyncExportFileResult> =>
    ipcRenderer.invoke('sync:export-file', input),
  syncImportFile: (input?: CageSyncImportFileInput): Promise<CageSyncImportFileResult> =>
    ipcRenderer.invoke('sync:import-file', input ?? {}),

  // Step 6.2.5: Headless Engine Idle Page-Cache Auto-Reclaim & Manual One-Click Cache Release IPC
  reclaimEngineMemory: (): Promise<EngineReclaimMemoryResult> =>
    ipcRenderer.invoke('engine:reclaim-memory'),

  // Step 6.2.7: Unified Unsaved Draft Interception Before App Quit / Window Close
  onCheckUnsavedBeforeQuit: (
    callback: (payload: UnsavedBeforeQuitCheckEvent) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: UnsavedBeforeQuitCheckEvent
    ) => {
      callback(payload);
    };
    ipcRenderer.on('workbench:check-unsaved-before-quit', handler);
    return () => {
      ipcRenderer.removeListener('workbench:check-unsaved-before-quit', handler);
    };
  },
  ackUnsavedBeforeQuitPromptShown: (payload: UnsavedBeforeQuitAckPayload): void => {
    ipcRenderer.send('workbench:unsaved-before-quit-ack', payload);
  },
  respondUnsavedBeforeQuit: (payload: UnsavedBeforeQuitResponsePayload): void => {
    ipcRenderer.send('workbench:unsaved-before-quit-response', payload);
  },
  onQuitGuardAborted: (
    callback: (payload: UnsavedQuitGuardAbortedEvent) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: UnsavedQuitGuardAbortedEvent
    ) => {
      callback(payload);
    };
    ipcRenderer.on('workbench:quit-guard-aborted', handler);
    return () => {
      ipcRenderer.removeListener('workbench:quit-guard-aborted', handler);
    };
  },
  onQuitGuardCancelled: (
    callback: (payload: UnsavedQuitGuardCancelledEvent) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: UnsavedQuitGuardCancelledEvent
    ) => {
      callback(payload);
    };
    ipcRenderer.on('workbench:quit-guard-cancelled', handler);
    return () => {
      ipcRenderer.removeListener('workbench:quit-guard-cancelled', handler);
    };
  },
  onSetEditorQuitLock: (
    callback: (payload: { locked: boolean; requestId?: string }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { locked: boolean; requestId?: string }
    ) => {
      callback(payload);
    };
    ipcRenderer.on('workbench:set-editor-quit-lock', handler);
    return () => {
      ipcRenderer.removeListener('workbench:set-editor-quit-lock', handler);
    };
  },

  // Step 6.3.2: Passkey Graceful Degradation & Locked-Region Temporary Chrome Assistant IPCs
  passkeyLaunchChrome: (
    input: PasskeyAssistantLaunchInput
  ): Promise<PasskeyAssistantLaunchResult> =>
    ipcRenderer.invoke('passkey:launch-chrome', input),
  passkeySyncCookies: (cageId: CageId): Promise<PasskeyAssistantSyncResult> =>
    ipcRenderer.invoke('passkey:sync-cookies', { cageId }),
  passkeyCloseChrome: (cageId: CageId): Promise<PasskeyAssistantCloseResult> =>
    ipcRenderer.invoke('passkey:close-chrome', { cageId })
};

contextBridge.exposeInMainWorld('gulugulu', api);
