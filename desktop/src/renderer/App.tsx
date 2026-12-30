import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  buildAcceptLanguage,
  countryCodeToFlag,
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  inferRegionDefaultsFromCountry,
  isSupportedMockRegion,
  REGION_PRESETS,
  type SupportedMockRegion
} from '../shared/regionPresets';
import {
  DEFAULT_PASSKEY_SECURITY_SETTINGS_URL,
  DEFAULT_WORKBENCH_LAYOUT_STATE,
  MAX_BROWSER_SPLIT_RATIO,
  MAX_CODE_MODE_HORIZONTAL_RATIO,
  MAX_EDITOR_SPLIT_RATIO,
  MAX_FILE_TREE_WIDTH_PX,
  MIN_BROWSER_SPLIT_RATIO,
  MIN_CODE_MODE_HORIZONTAL_RATIO,
  MIN_EDITOR_SPLIT_RATIO,
  MIN_FILE_TREE_WIDTH_PX,
  MOCK_INSPECT_URL,
  PRESET_BOOKMARKS,
  APPLE_SILICON_HARDWARE_PROFILES,
  isGooglePasskeyChallengeUrl,
  isStrictHttpsUrl,
  isValidFingerprintSeed,
  resolveFingerprintHardwareProfile,
  resolveFingerprintHardwareSlotIndex,
  sanitizeWorkbenchLayoutState,
  type AppUpdaterStateSnapshot,
  type BookmarkPreset,
  type CageContextAction,
  type CageId,
  type CageProfileDTO,
  type CageStateSnapshot,
  type CageSyncStatusSnapshot,
  type HostMemoryFootprintSnapshot,
  type OnboardingProgressPayload,
  type PreflightResult,
  type ProxyConfigInput,
  type ProxyHopSource,
  type ProxyNodeSummary,
  type ProxyPoolSnapshot,
  type ProxyProtocol,
  type ProxyRoutingMode,
  type RelayProxyProtocol,
  type TerminalTabPreset,
  type ThemeMode,
  type ThemePreference,
  type ViewportBounds,
  type WorkbenchLayoutState,
  type WorkbenchStateSnapshot,
  type WorkspaceFsEntryKind,
  type WorkspaceLayoutMode,
  type WorkspaceMount,
  type WorkspaceSelectedFile,
  type YieldedViewportSnapshot
} from '../shared/types';
import {
  MonacoEditorPanel,
  type DirtyDraftFilter,
  type DirtyDraftSummaryItem,
  type MonacoEditorPanelHandle
} from './MonacoEditorPanel';
import {
  AntiDriftPrinciplesCard,
  EngineAndGuideModal,
  OnboardingWizard
} from './OnboardingWizard';
import {
  TerminalSplitPanel,
  type TerminalSplitPanelHandle
} from './TerminalSplitPanel';
import { WorkspaceFileTreePanel } from './WorkspaceFileTreePanel';
import {
  BookmarkGlyph,
  IconAlertTriangle,
  IconArrowDown,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconCheckCircle,
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconCodeTerminal,
  IconCpu,
  IconCross,
  IconEditorPane,
  IconFileTree,
  IconGlobe,
  IconKey,
  IconKillSwitch,
  IconLock,
  IconMoon,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconShield,
  IconShieldAlert,
  IconSidebarLeft,
  IconSpinner,
  IconSplitWorkspace,
  IconSun,
  IconTrash,
  IconZap
} from './Icons';
import {
  PreflightSecurityVisualizer,
  ShieldPosturePopover,
  WorkbenchSettingsPopover
} from './SecurityPanels';
import { CageSyncModal } from './CageSyncModal';
import {
  formatShortProtocolCode,
  ProxyPoolManagerModal,
  stripLeadingFlagEmoji,
  type ProxyUiTab
} from './ProxyNodePoolPanel';
import {
  buildProxyInputFromForm,
  formatSidebarProxyBadge,
  formatStatusbarTunnelLabel,
  isKeychainLockedErrorMessage,
  KeychainLockedGuideCard,
  ProxyConfigSection,
  suggestCageNameForRegion,
  toMockRegionForCountry,
  type ProxyFormFields
} from './ProxyConfigSection';

declare global {
  interface Window {
    __guluForceVisualizerCeremony?: boolean;
  }
}

const STORAGE_KEY_THEME = 'gulugulu.theme';
const STORAGE_KEY_SIDEBAR_COLLAPSED = 'gulugulu.sidebarCollapsed';
const STORAGE_KEY_IP_MASKED = 'gulugulu.ipMasked';
const STORAGE_KEY_LAYOUT = 'gulugulu.workbenchLayout.v1';

const MIN_MIDDLE_CODE_WIDTH = 305;
const MIN_BROWSER_PANE_WIDTH = 340;
const MIN_EDITOR_PANE_HEIGHT = 120;
const MIN_TERMINAL_PANE_HEIGHT = 180;
const FILE_TREE_SPLITTER_PX = 4;
const CODE_BROWSER_SPLITTER_PX = 5;
const EDITOR_SPLITTER_PX = 5;

const CEREMONY_MIN_CHECKING_DWELL_MS = 220;
const CEREMONY_REVEAL_STEP_MS = 90;
const CEREMONY_PASSED_HOLD_MS = 2000;
const CEREMONY_PASSED_HOLD_REDUCED_MOTION_MS = 1200;

interface VisualizerCeremonyState {
  cageId: CageId;
  phase: 'checking' | 'revealing' | 'passed-hold';
  revealedCount: number;
  awaitingFreshBackendCheck: boolean;
  revealScheduled: boolean;
  startedAtMs: number;
  holdRemainingSec: number | null;
}

type ActiveSplitterDragKind = 'filetree' | 'browser' | 'editor-row' | 'editor-col' | null;

interface DeleteCageConfirmState {
  cageId: CageId;
  fromEditModal: boolean;
  errorMessage?: string | null;
}

interface UnsavedDraftGuardState {
  kind: 'quit-app' | 'install-update' | 'unmount-dir' | 'delete-cage';
  quitRequestId?: string;
  lockEditorOnProceed?: boolean;
  filter?: DirtyDraftFilter;
  title: string;
  description: string;
  drafts: DirtyDraftSummaryItem[];
  busy: boolean;
  errorMessage: string | null;
  onProceed?: () => Promise<void>;
}

interface ProfileFormState {
  mode: 'create' | 'edit';
  editId?: CageId;
  name: string;
  nameTouched: boolean;
  countryCode: string;
  customCountryMode: boolean;
  customCountryName: string;
  regionAutoMatched: boolean;
  timezone: string;
  locale: string;
  acceptLanguage: string;
  startUrl: string;
  fingerprintSeed: string;
  fingerprintIsolationEnabled: boolean;
  proxyUiTab: ProxyUiTab;
  proxyMode: ProxyRoutingMode;
  exitSource: ProxyHopSource;
  exitNodeId: string;
  exitNodeName: string;
  exitNodeProtocol: string;
  relaySource: ProxyHopSource;
  relayNodeId: string;
  relayNodeName: string;
  relayNodeProtocol: string;
  relayProtocol: RelayProxyProtocol;
  relayHost: string;
  relayPort: string;
  relayUsername: string;
  relayPassword: string;
  hasSavedRelayKeychainPassword: boolean;
  clearSavedRelayPassword: boolean;
  protocol: ProxyProtocol;
  mockRegion: SupportedMockRegion;
  host: string;
  port: string;
  username: string;
  password: string;
  hasSavedKeychainPassword: boolean;
  clearSavedPassword: boolean;
  workspaceMounts: WorkspaceMount[];
}

export function maskIpAddress(ip: string | null | undefined, masked: boolean): string {
  if (!ip) {
    return '—';
  }
  const trimmed = ip.trim();
  if (!masked) {
    return trimmed;
  }
  const v4Parts = trimmed.split('.');
  if (v4Parts.length === 4) {
    return `${v4Parts[0]}.${v4Parts[1]}.xx.xx`;
  }
  if (trimmed.includes(':')) {
    const v6Parts = trimmed.split(':').filter((p) => p.length > 0);
    if (v6Parts.length >= 2) {
      return `${v6Parts[0]}:${v6Parts[1]}:xxxx:xxxx`;
    }
    return 'xxxx:xxxx';
  }
  return trimmed;
}

export function formatTargetTimezoneClock(timezone: string, nowMs: number): string {
  try {
    const d = new Date(nowMs);
    const weekday = new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone,
      weekday: 'short'
    }).format(d);
    const hms = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(d);
    return `${timezone} ${weekday} ${hms}`;
  } catch {
    return `${timezone} --:--:--`;
  }
}

function formatMemoryShort(mem: HostMemoryFootprintSnapshot | null | undefined): string {
  if (!mem || mem.totalPhysFootprintMB <= 0) {
    return '采样中…';
  }
  if (mem.totalPhysFootprintMB >= 1024) {
    return `${(mem.totalPhysFootprintMB / 1024).toFixed(2)} GB`;
  }
  return `${Math.round(mem.totalPhysFootprintMB)} MB`;
}

function formatMemoryTooltip(mem: HostMemoryFootprintSnapshot | null | undefined): string {
  if (!mem) {
    return '正在采样 Electron 进程树 + gulugulu-engine-host + 无头微内核底座物理内存…';
  }
  const vmPart = mem.vmRunning
    ? `无头 Linux 微内核 VM: ${mem.vmServicePhysFootprintMB.toFixed(1)} MB`
    : '无头 Linux 微内核 VM: 待命 (0 MB)';
  return [
    `整机总物理内存 (phys_footprint): ${mem.totalPhysFootprintMB.toFixed(1)} MB (${mem.totalPhysFootprintGB.toFixed(2)} GB)`,
    `Electron 进程树 (${mem.electronProcessCount} 进程): ${mem.electronPhysFootprintMB.toFixed(1)} MB`,
    `gulugulu-engine-host 守护进程: ${mem.daemonPhysFootprintMB.toFixed(1)} MB`,
    vmPart
  ].join(' · ');
}

function resolveCageStatusVisual(cage: CageStateSnapshot): {
  dotClass: 'online' | 'hibernated' | 'blocked' | 'cut' | 'checking' | 'idle';
  shortLabel: string;
} {
  if (cage.preflightStatus === 'blocked') {
    return { dotClass: 'blocked', shortLabel: '熔断阻断' };
  }
  if (cage.preflightStatus === 'checking') {
    return { dotClass: 'checking', shortLabel: '预检中…' };
  }
  if (cage.preflightStatus === 'passed') {
    const healthState = cage.networkHealth?.state ?? 'healthy';
    if (healthState === 'proxy_dropped') {
      return { dotClass: 'blocked', shortLabel: '代理掉线 · 已断流' };
    }
    if (healthState === 'region_drift') {
      return { dotClass: 'blocked', shortLabel: '出口国漂移 · 已拦截' };
    }
    if (healthState === 'sleep_guard_revalidating') {
      return { dotClass: 'checking', shortLabel: '唤醒复检中…' };
    }
    if (healthState === 'sleep_guard_blocked') {
      return { dotClass: 'blocked', shortLabel: '唤醒未恢复 · 已断流' };
    }
    if (cage.manualKillSwitchEngaged || cage.killSwitchEngaged) {
      return { dotClass: 'cut', shortLabel: '已断流' };
    }
    if (cage.hibernated) {
      return cage.containerFrozen
        ? { dotClass: 'hibernated', shortLabel: '已冷冻' }
        : { dotClass: 'hibernated', shortLabel: '已休眠' };
    }
    return { dotClass: 'online', shortLabel: '已锁定在线' };
  }
  return { dotClass: 'idle', shortLabel: '未启动' };
}

function readInitialThemePreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_THEME);
    if (saved === 'system' || saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return 'dark';
}

function readSystemPrefersDark(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
  } catch {
    // Ignore
  }
  return true;
}

function readInitialBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'true') {
      return true;
    }
    if (raw === 'false') {
      return false;
    }
  } catch {
    // Ignore
  }
  return fallback;
}

function readInitialLayoutState(): { state: WorkbenchLayoutState; hadLocalSaved: boolean } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_LAYOUT);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WorkbenchLayoutState>;
      return {
        state: sanitizeWorkbenchLayoutState(parsed, DEFAULT_WORKBENCH_LAYOUT_STATE),
        hadLocalSaved: true
      };
    }
  } catch {
    // Ignore storage parse errors
  }
  return {
    state: { ...DEFAULT_WORKBENCH_LAYOUT_STATE },
    hadLocalSaved: false
  };
}

function persistLocalLayoutState(next: WorkbenchLayoutState): void {
  try {
    localStorage.setItem(STORAGE_KEY_LAYOUT, JSON.stringify(next));
  } catch {
    // Ignore storage write errors
  }
}

function generateBrowserFingerprintSeedHex(excludeSeeds?: Iterable<string>): string {
  const excluded = new Set<string>();
  const usedSlots = new Set<number>();
  if (excludeSeeds) {
    for (const item of excludeSeeds) {
      if (typeof item === 'string' && item.trim()) {
        const clean = item.trim().toLowerCase();
        excluded.add(clean);
        if (isValidFingerprintSeed(clean)) {
          usedSlots.add(resolveFingerprintHardwareSlotIndex(clean));
        }
      }
    }
  }
  const canAvoidSlot = usedSlots.size < APPLE_SILICON_HARDWARE_PROFILES.length;
  for (let attempt = 0; attempt < 256; attempt++) {
    const bytes = new Uint8Array(32);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 32; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    if (excluded.has(hex)) {
      continue;
    }
    if (canAvoidSlot && usedSlots.has(resolveFingerprintHardwareSlotIndex(hex))) {
      continue;
    }
    return hex;
  }
  return 'a'.repeat(64);
}

function formatFingerprintSummary(seed?: string): string {
  const clean = (seed ?? '').trim().toLowerCase();
  if (clean.length >= 12) {
    const hw = isValidFingerprintSeed(clean)
      ? resolveFingerprintHardwareProfile(clean)
      : null;
    return hw
      ? `${clean.slice(0, 12)}… · ${hw.chip} (${hw.hardwareConcurrency}C)`
      : `${clean.slice(0, 12)}…`;
  }
  return clean || 'auto';
}

function buildCreateFormState(
  _liveMode: boolean,
  existingSeeds?: Iterable<string>,
  presetPoolNode?: ProxyNodeSummary
): ProfileFormState {
  const defaultPreset = getRegionPreset('US') ?? REGION_PRESETS[0];
  const hintedCode = (presetPoolNode?.countryCodeHint ?? '').trim().toUpperCase();
  const hintedInferred =
    /^[A-Z]{2}$/.test(hintedCode) ? inferRegionDefaultsFromCountry(hintedCode) : null;

  return {
    mode: 'create',
    name: hintedInferred
      ? suggestCageNameForRegion(
          hintedInferred.countryCode,
          hintedInferred.isBuiltinPreset ? undefined : hintedInferred.countryNameZh
        )
      : '',
    nameTouched: false,
    countryCode: hintedInferred?.countryCode ?? defaultPreset.countryCode,
    customCountryMode: hintedInferred ? !hintedInferred.isBuiltinPreset : false,
    customCountryName:
      hintedInferred && !hintedInferred.isBuiltinPreset
        ? hintedInferred.countryNameZh
        : '',
    regionAutoMatched: false,
    timezone: hintedInferred?.timezone ?? defaultPreset.defaultTimezone,
    locale: hintedInferred?.locale ?? defaultPreset.locale,
    acceptLanguage: hintedInferred?.acceptLanguage ?? defaultPreset.acceptLanguage,
    startUrl: DEFAULT_NURTURE_START_URL,
    fingerprintSeed: generateBrowserFingerprintSeedHex(existingSeeds),
    fingerprintIsolationEnabled: true,
    proxyUiTab: 'import',
    proxyMode: 'single',
    exitSource: presetPoolNode ? 'pool' : 'manual',
    exitNodeId: presetPoolNode?.id ?? '',
    exitNodeName: presetPoolNode?.name ?? '',
    exitNodeProtocol: presetPoolNode?.type ?? '',
    relaySource: 'manual',
    relayNodeId: '',
    relayNodeName: '',
    relayNodeProtocol: '',
    relayProtocol: 'socks5',
    relayHost: '127.0.0.1',
    relayPort: '7890',
    relayUsername: '',
    relayPassword: '',
    hasSavedRelayKeychainPassword: false,
    clearSavedRelayPassword: false,
    protocol: 'socks5',
    mockRegion: 'us',
    host: '',
    port: '1080',
    username: '',
    password: '',
    hasSavedKeychainPassword: false,
    clearSavedPassword: false,
    workspaceMounts: []
  };
}

function buildEditFormState(profile: CageProfileDTO): ProfileFormState {
  const exitSource: ProxyHopSource =
    profile.proxy.exitSource === 'pool' && Boolean(profile.proxy.exitNodeId)
      ? 'pool'
      : 'manual';
  const hasPoolRelay =
    profile.proxy.relaySource === 'pool' && Boolean(profile.proxy.relayNodeId);
  const isChain =
    profile.proxy.mode === 'chain' &&
    Boolean(hasPoolRelay || profile.proxy.relay);
  const relaySource: ProxyHopSource = isChain && hasPoolRelay ? 'pool' : 'manual';
  const isMock = exitSource === 'manual' && profile.proxy.protocol === 'mock';
  const rawMock = profile.proxy.host.toLowerCase();
  const isBuiltinPreset = Boolean(getRegionPreset(profile.countryCode));
  const relay = profile.proxy.relay;

  return {
    mode: 'edit',
    editId: profile.id,
    name: profile.name,
    nameTouched: true,
    countryCode: profile.countryCode,
    customCountryMode: !isBuiltinPreset,
    customCountryName: !isBuiltinPreset ? profile.countryName : '',
    regionAutoMatched: false,
    timezone: profile.timezone,
    locale: profile.locale,
    acceptLanguage: profile.acceptLanguage,
    startUrl: profile.startUrl,
    fingerprintSeed:
      profile.fingerprintSeed && /^[0-9a-f]{64}$/i.test(profile.fingerprintSeed.trim())
        ? profile.fingerprintSeed.trim().toLowerCase()
        : generateBrowserFingerprintSeedHex(),
    fingerprintIsolationEnabled: profile.fingerprintIsolationEnabled !== false,
    proxyUiTab: isChain ? 'chain' : 'single',
    proxyMode: isChain ? 'chain' : 'single',
    exitSource,
    exitNodeId: profile.proxy.exitNodeId ?? '',
    exitNodeName: profile.proxy.exitNodeName ?? '',
    exitNodeProtocol: profile.proxy.exitNodeProtocol ?? '',
    relaySource,
    relayNodeId: profile.proxy.relayNodeId ?? '',
    relayNodeName: profile.proxy.relayNodeName ?? '',
    relayNodeProtocol: profile.proxy.relayNodeProtocol ?? '',
    relayProtocol: relay?.protocol ?? 'socks5',
    relayHost: relay?.host ?? '127.0.0.1',
    relayPort: relay ? String(relay.port) : '7890',
    relayUsername: relay?.username ?? '',
    relayPassword: '',
    hasSavedRelayKeychainPassword: Boolean(
      profile.hasRelayProxyPassword ?? relay?.hasPassword
    ),
    clearSavedRelayPassword: false,
    protocol:
      (isChain || exitSource === 'pool') && profile.proxy.protocol === 'mock'
        ? 'socks5'
        : profile.proxy.protocol,
    mockRegion: isSupportedMockRegion(rawMock)
      ? rawMock
      : toMockRegionForCountry(profile.countryCode),
    host: isMock || exitSource === 'pool' ? '127.0.0.1' : profile.proxy.host,
    port: isMock || exitSource === 'pool' ? '1080' : String(profile.proxy.port),
    username: exitSource === 'manual' ? profile.proxy.username ?? '' : '',
    password: '',
    hasSavedKeychainPassword: exitSource === 'manual' ? profile.hasProxyPassword : false,
    clearSavedPassword: false,
    workspaceMounts: (profile.workspaceMounts ?? []).map((m) => ({ ...m }))
  };
}

export function App(): React.JSX.Element {
  const [state, setState] = useState<WorkbenchStateSnapshot | null>(null);
  const [themePreference, setThemePreference] = useState<ThemePreference>(
    readInitialThemePreference
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(readSystemPrefersDark);
  const theme: ThemeMode =
    themePreference === 'system'
      ? systemPrefersDark
        ? 'dark'
        : 'light'
      : themePreference;
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readInitialBoolean(STORAGE_KEY_SIDEBAR_COLLAPSED, false)
  );
  const [ipMasked, setIpMasked] = useState<boolean>(() =>
    readInitialBoolean(STORAGE_KEY_IP_MASKED, true)
  );
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());
  const [refreshingLatency, setRefreshingLatency] = useState<boolean>(false);
  const [dragTabIndex, setDragTabIndex] = useState<number | null>(null);

  const [addressInput, setAddressInput] = useState<string>('');
  const [addressFocused, setAddressFocused] = useState<boolean>(false);
  const [findVisible, setFindVisible] = useState<boolean>(false);
  const [findQuery, setFindQuery] = useState<string>('');

  const initialLayoutMetaRef = useRef(readInitialLayoutState());
  const [layout, setLayout] = useState<WorkbenchLayoutState>(
    () => initialLayoutMetaRef.current.state
  );
  const [splitStageWidth, setSplitStageWidth] = useState<number>(1138);
  const [splitStageHeight, setSplitStageHeight] = useState<number>(780);
  const [codeCenterHeight, setCodeCenterHeight] = useState<number>(780);
  const [activeDragKind, setActiveDragKind] = useState<ActiveSplitterDragKind>(null);
  const [mountingDirQuick, setMountingDirQuick] = useState<boolean>(false);
  const [selectedFilesByCage, setSelectedFilesByCage] = useState<
    Record<CageId, WorkspaceSelectedFile | null>
  >({});

  const [modalForm, setModalForm] = useState<ProfileFormState | null>(null);
  const [modalSaving, setModalSaving] = useState<boolean>(false);
  const [modalTesting, setModalTesting] = useState<boolean>(false);
  const [modalProbeResult, setModalProbeResult] = useState<PreflightResult | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalShowPrinciples, setModalShowPrinciples] = useState<boolean>(false);
  const [proxyPool, setProxyPool] = useState<ProxyPoolSnapshot>({
    sources: [],
    nodes: [],
    totalNodes: 0,
    updatedAt: ''
  });
  const [proxyPoolLoaded, setProxyPoolLoaded] = useState<boolean>(false);
  const [proxyPoolModalOpen, setProxyPoolModalOpen] = useState<boolean>(false);
  const [syncModalOpen, setSyncModalOpen] = useState<boolean>(false);
  const [syncModalFocusCageId, setSyncModalFocusCageId] = useState<CageId | null>(null);
  const [syncStatusSnapshot, setSyncStatusSnapshot] =
    useState<CageSyncStatusSnapshot | null>(null);
  const [guideModalOpen, setGuideModalOpen] = useState<boolean>(false);
  const [shieldPopoverOpen, setShieldPopoverOpen] = useState<boolean>(false);
  const [settingsPopoverOpen, setSettingsPopoverOpen] = useState<boolean>(false);
  const [updaterState, setUpdaterState] = useState<AppUpdaterStateSnapshot | null>(null);
  const [focusUpdaterTick, setFocusUpdaterTick] = useState<number>(0);
  const [visualizerCeremony, setVisualizerCeremony] =
    useState<VisualizerCeremonyState | null>(null);
  const [onboardingProgress, setOnboardingProgress] =
    useState<OnboardingProgressPayload | null>(null);
  const [retryingCageId, setRetryingCageId] = useState<string | null>(null);
  const [reconnectingCageId, setReconnectingCageId] = useState<string | null>(null);
  const [reloadOnReconnect, setReloadOnReconnect] = useState<boolean>(false);
  const [deleteCageConfirmState, setDeleteCageConfirmState] =
    useState<DeleteCageConfirmState | null>(null);
  const [deleteCageBusy, setDeleteCageBusy] = useState<boolean>(false);
  const [unsavedGuardState, setUnsavedGuardState] =
    useState<UnsavedDraftGuardState | null>(null);
  const [quitGuardAbortedNotice, setQuitGuardAbortedNotice] = useState<string | null>(
    null
  );
  const cancelledQuitRequestIdsRef = useRef<Set<string>>(new Set());
  const deleteCageCancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const unsavedGuardCancelBtnRef = useRef<HTMLButtonElement | null>(null);

  const onlineVisitedCagesRef = useRef<Set<CageId>>(new Set());
  const awaitingFreshPreflightCagesRef = useRef<Set<CageId>>(new Set());
  const ceremonySeededRef = useRef<boolean>(false);
  const ceremonyTimersRef = useRef<number[]>([]);

  const splitStageRef = useRef<HTMLDivElement | null>(null);
  const codeCenterColRef = useRef<HTMLDivElement | null>(null);
  const editorPanelRef = useRef<MonacoEditorPanelHandle | null>(null);
  const terminalPanelRef = useRef<TerminalSplitPanelHandle | null>(null);
  const pendingTerminalOpenActionRef = useRef<{
    cageId?: CageId;
    mode: 'ensure-bash' | 'new-tab';
    preset: TerminalTabPreset;
  } | null>(null);
  const layoutStateRef = useRef<WorkbenchLayoutState>(layout);
  layoutStateRef.current = layout;
  const activeCageIdRef = useRef<CageId>('');
  const lastCmdJTimestampRef = useRef<number>(0);
  const viewportSyncRafRef = useRef<number | null>(null);
  const lastSentBoundsRef = useRef<ViewportBounds | null>(null);
  const viewportRef = useRef<HTMLElement | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  // Track macOS system appearance changes in real time for 3-state 'system' | 'light' | 'dark' theme
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemPrefersDark(mql.matches);
    const onChange = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
    };
    mql.addEventListener('change', onChange);
    return () => {
      mql.removeEventListener('change', onChange);
    };
  }, []);

  // Sync resolved theme + preference to root HTML & native Electron window/view backgrounds
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.themePreference = themePreference;
    try {
      localStorage.setItem(STORAGE_KEY_THEME, themePreference);
    } catch {
      // Ignore
    }
    void window.gulugulu.setThemeBackground(themePreference).catch(() => {});
  }, [theme, themePreference]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_SIDEBAR_COLLAPSED, String(sidebarCollapsed));
    } catch {
      // Ignore
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_IP_MASKED, String(ipMasked));
    } catch {
      // Ignore
    }
  }, [ipMasked]);

  const commitLayoutPatch = useCallback(
    async (
      patch: Partial<WorkbenchLayoutState>,
      options?: { syncMain?: boolean }
    ): Promise<WorkbenchLayoutState> => {
      const next = sanitizeWorkbenchLayoutState(patch, layoutStateRef.current);
      layoutStateRef.current = next;
      setLayout(next);
      persistLocalLayoutState(next);
      if (options?.syncMain !== false) {
        try {
          const authoritative = await window.gulugulu.updateLayoutState(next);
          layoutStateRef.current = authoritative;
          setLayout(authoritative);
          persistLocalLayoutState(authoritative);
          return authoritative;
        } catch {
          // Ignore transient IPC errors during shutdown
        }
      }
      return next;
    },
    []
  );

  // Compute clamped pixel geometry for all 3 columns & vertical/horizontal editor/terminal panes
  const isCodeWorkspaceVisible = layout.layoutMode !== 'web';
  const isBrowserColumnVisible = layout.layoutMode !== 'code';
  const isCodeHorizontal =
    layout.layoutMode === 'code' && layout.codeModeOrientation === 'horizontal';
  const isTerminalFirst =
    layout.layoutMode === 'code'
      ? layout.codeModeOrder === 'terminal-first'
      : layout.codeStackOrder === 'terminal-top';

  const effectiveFileTreeWidth = useMemo(() => {
    if (!layout.fileTreeVisible) {
      return 0;
    }
    const desired = Math.min(
      MAX_FILE_TREE_WIDTH_PX,
      Math.max(MIN_FILE_TREE_WIDTH_PX, Math.round(layout.fileTreeWidth))
    );
    const reservedRight =
      layout.layoutMode === 'split'
        ? CODE_BROWSER_SPLITTER_PX + MIN_BROWSER_PANE_WIDTH
        : 0;
    const maxFitting = Math.max(
      140,
      splitStageWidth - reservedRight - MIN_MIDDLE_CODE_WIDTH - FILE_TREE_SPLITTER_PX
    );
    return Math.round(Math.min(desired, maxFitting));
  }, [layout.fileTreeVisible, layout.fileTreeWidth, layout.layoutMode, splitStageWidth]);

  const effectiveFileTreeWidthRef = useRef<number>(effectiveFileTreeWidth);
  effectiveFileTreeWidthRef.current = effectiveFileTreeWidth;

  const { effectiveBrowserWidth, effectiveCodeWorkspaceWidth, effectiveMiddleColumnWidth } =
    useMemo(() => {
      const treeFootprint = layout.fileTreeVisible
        ? effectiveFileTreeWidth + FILE_TREE_SPLITTER_PX
        : 0;

      if (layout.layoutMode === 'web') {
        return {
          effectiveBrowserWidth: splitStageWidth,
          effectiveCodeWorkspaceWidth: 0,
          effectiveMiddleColumnWidth: MIN_MIDDLE_CODE_WIDTH
        };
      }

      if (layout.layoutMode === 'code') {
        return {
          effectiveBrowserWidth: 0,
          effectiveCodeWorkspaceWidth: splitStageWidth,
          effectiveMiddleColumnWidth: Math.max(
            MIN_MIDDLE_CODE_WIDTH,
            splitStageWidth - treeFootprint
          )
        };
      }

      // 'split' mode: Left FileTree + Center Editor/Terminal + Right 120fps WebContentsView
      const minCodeWidth = Math.min(
        Math.max(260, splitStageWidth - CODE_BROWSER_SPLITTER_PX - 260),
        treeFootprint + MIN_MIDDLE_CODE_WIDTH
      );
      const minBrowserWidth = Math.min(
        MIN_BROWSER_PANE_WIDTH,
        Math.max(240, splitStageWidth - CODE_BROWSER_SPLITTER_PX - minCodeWidth)
      );
      const maxBrowserWidth = Math.max(
        minBrowserWidth,
        splitStageWidth - CODE_BROWSER_SPLITTER_PX - minCodeWidth
      );
      const desiredBrowserWidth = Math.round(splitStageWidth * layout.browserSplitRatio);
      const clampedBrowserWidth = Math.min(
        maxBrowserWidth,
        Math.max(minBrowserWidth, desiredBrowserWidth)
      );
      const codeWidth = Math.max(
        0,
        splitStageWidth - CODE_BROWSER_SPLITTER_PX - clampedBrowserWidth
      );
      const middleWidth = Math.max(MIN_MIDDLE_CODE_WIDTH, codeWidth - treeFootprint);

      return {
        effectiveBrowserWidth: clampedBrowserWidth,
        effectiveCodeWorkspaceWidth: codeWidth,
        effectiveMiddleColumnWidth: middleWidth
      };
    }, [
      layout.layoutMode,
      layout.fileTreeVisible,
      layout.browserSplitRatio,
      effectiveFileTreeWidth,
      splitStageWidth
    ]);

  const {
    effectiveEditorWidth,
    effectiveEditorHeight,
    effectiveTerminalWidth,
    effectiveTerminalHeight
  } = useMemo(() => {
    const totalH = codeCenterHeight > 60 ? codeCenterHeight : splitStageHeight;
    const totalW = effectiveMiddleColumnWidth;
    if (!layout.editorVisible) {
      return {
        effectiveEditorWidth: 0,
        effectiveEditorHeight: 0,
        effectiveTerminalWidth: totalW,
        effectiveTerminalHeight: Math.max(MIN_TERMINAL_PANE_HEIGHT, totalH)
      };
    }
    if (isCodeHorizontal) {
      const availW = Math.max(200, totalW - EDITOR_SPLITTER_PX);
      const minPaneW = Math.min(160, Math.floor(availW * 0.22));
      const minEditorW = Math.max(
        minPaneW,
        Math.min(Math.round(totalW * MIN_CODE_MODE_HORIZONTAL_RATIO), availW - minPaneW)
      );
      const maxEditorW = Math.max(
        minEditorW,
        Math.min(Math.round(totalW * MAX_CODE_MODE_HORIZONTAL_RATIO), availW - minPaneW)
      );
      const desiredEditorW = Math.round(totalW * layout.codeModeHorizontalRatio);
      const editorW = Math.min(maxEditorW, Math.max(minEditorW, desiredEditorW));
      const termW = Math.max(minPaneW, availW - editorW);
      return {
        effectiveEditorWidth: editorW,
        effectiveEditorHeight: totalH,
        effectiveTerminalWidth: termW,
        effectiveTerminalHeight: totalH
      };
    }
    const maxEditorH = Math.max(
      MIN_EDITOR_PANE_HEIGHT,
      totalH - EDITOR_SPLITTER_PX - MIN_TERMINAL_PANE_HEIGHT
    );
    const desiredEditorH = Math.round(totalH * layout.editorSplitRatio);
    const editorH = Math.min(maxEditorH, Math.max(MIN_EDITOR_PANE_HEIGHT, desiredEditorH));
    const termH = Math.max(
      MIN_TERMINAL_PANE_HEIGHT,
      totalH - EDITOR_SPLITTER_PX - editorH
    );
    return {
      effectiveEditorWidth: totalW,
      effectiveEditorHeight: editorH,
      effectiveTerminalWidth: totalW,
      effectiveTerminalHeight: termH
    };
  }, [
    isCodeHorizontal,
    layout.editorVisible,
    layout.editorSplitRatio,
    layout.codeModeHorizontalRatio,
    effectiveMiddleColumnWidth,
    codeCenterHeight,
    splitStageHeight
  ]);

  // 1-second ticker for real-time target country IANA clock in bottom status bar
  useEffect(() => {
    const timer = window.setInterval(() => {
      setClockNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const syncViewportBoundsNow = useCallback((force = false) => {
    if (viewportSyncRafRef.current !== null) {
      cancelAnimationFrame(viewportSyncRafRef.current);
      viewportSyncRafRef.current = null;
    }
    if (layoutStateRef.current.layoutMode === 'code') {
      return;
    }
    const el = viewportRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const winW = window.innerWidth;
    const winH = window.innerHeight;
    const x = Math.max(0, Math.round(rect.left));
    const y = Math.max(0, Math.round(rect.top));
    const width = Math.max(0, Math.round(rect.width));
    const height = Math.max(0, Math.round(rect.height));
    const rightInset = Math.max(0, Math.round(winW - (rect.left + rect.width)));
    const bottomInset = Math.max(0, Math.round(winH - (rect.top + rect.height)));

    const prev = lastSentBoundsRef.current;
    if (
      !force &&
      prev &&
      prev.x === x &&
      prev.y === y &&
      prev.width === width &&
      prev.height === height &&
      prev.rightInset === rightInset &&
      prev.bottomInset === bottomInset
    ) {
      return;
    }

    const nextBounds: ViewportBounds = {
      x,
      y,
      width,
      height,
      rightInset,
      bottomInset
    };
    lastSentBoundsRef.current = nextBounds;
    void window.gulugulu.setViewportBounds(nextBounds);
  }, []);

  const scheduleViewportBoundsSync = useCallback(() => {
    if (layoutStateRef.current.layoutMode === 'code') {
      return;
    }
    if (viewportSyncRafRef.current !== null) {
      return;
    }
    viewportSyncRafRef.current = requestAnimationFrame(() => {
      viewportSyncRafRef.current = null;
      syncViewportBoundsNow(false);
    });
  }, [syncViewportBoundsNow]);

  useEffect(() => {
    return () => {
      if (viewportSyncRafRef.current !== null) {
        cancelAnimationFrame(viewportSyncRafRef.current);
        viewportSyncRafRef.current = null;
      }
    };
  }, []);

  const switchLayoutMode = useCallback(
    async (targetMode: WorkspaceLayoutMode) => {
      const prevMode = layoutStateRef.current.layoutMode;
      await commitLayoutPatch({ layoutMode: targetMode });
      if (targetMode === 'web') {
        pendingTerminalOpenActionRef.current = null;
        window.gulugulu.setTerminalFocused(false, true);
        syncViewportBoundsNow(true);
      } else if (targetMode === 'code') {
        void window.gulugulu.focusMainRenderer(true);
        requestAnimationFrame(() => {
          terminalPanelRef.current?.focusActiveTerminal();
        });
      } else if (targetMode === 'split' && prevMode === 'code') {
        requestAnimationFrame(() => {
          syncViewportBoundsNow(true);
        });
      }
    },
    [commitLayoutPatch, syncViewportBoundsNow]
  );

  const openTerminalWithAction = useCallback(
    (
      cageId: CageId,
      mode: 'ensure-bash' | 'new-tab',
      preset: TerminalTabPreset = 'bash'
    ) => {
      if (!cageId) {
        return;
      }
      void window.gulugulu.focusMainRenderer(true);
      if (layoutStateRef.current.layoutMode === 'web') {
        pendingTerminalOpenActionRef.current = { cageId, mode, preset };
        void commitLayoutPatch({ layoutMode: 'split' });
        return;
      }
      requestAnimationFrame(() => {
        if (mode === 'ensure-bash') {
          void terminalPanelRef.current?.ensureTabForCage(cageId, preset);
        } else {
          void terminalPanelRef.current?.openTabForCage(cageId, preset);
        }
      });
    },
    [commitLayoutPatch]
  );

  const triggerCmdJShortcut = useCallback(() => {
    const now = performance.now();
    if (now - lastCmdJTimestampRef.current < 80) {
      return;
    }
    lastCmdJTimestampRef.current = now;

    const cid = activeCageIdRef.current;
    const currentMode = layoutStateRef.current.layoutMode;
    if (currentMode === 'web') {
      if (cid) {
        pendingTerminalOpenActionRef.current = {
          cageId: cid,
          mode: 'ensure-bash',
          preset: 'bash'
        };
      }
      void commitLayoutPatch({ layoutMode: 'split' });
      return;
    }

    if (currentMode === 'split') {
      pendingTerminalOpenActionRef.current = null;
      void commitLayoutPatch({ layoutMode: 'web' });
      window.gulugulu.setTerminalFocused(false, true);
      return;
    }

    // currentMode === 'code': keep pure code mode and focus / ensure terminal input
    void window.gulugulu.focusMainRenderer(true);
    if (cid) {
      requestAnimationFrame(() => {
        void terminalPanelRef.current?.ensureTabForCage(cid, 'bash');
      });
    }
  }, [commitLayoutPatch]);

  const handleToggleTerminalPanel = useCallback(
    (preset?: TerminalTabPreset, targetCageId?: CageId) => {
      const cid = targetCageId ?? activeCageIdRef.current;
      if (preset) {
        openTerminalWithAction(cid, 'new-tab', preset);
        return;
      }
      triggerCmdJShortcut();
    },
    [openTerminalWithAction, triggerCmdJShortcut]
  );

  const stateRef = useRef<WorkbenchStateSnapshot | null>(null);
  stateRef.current = state;

  const clearCeremonyTimers = useCallback(() => {
    for (const tid of ceremonyTimersRef.current) {
      window.clearTimeout(tid);
    }
    ceremonyTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      clearCeremonyTimers();
    };
  }, [clearCeremonyTimers]);

  const shouldPlayVisualizerCeremony = useCallback((): boolean => {
    if (typeof window !== 'undefined' && window.__guluForceVisualizerCeremony) {
      return true;
    }
    return !Boolean(stateRef.current?.verifyMode);
  }, []);

  const startVisualizerCeremony = useCallback(
    (cageId: CageId, options?: { awaitingFreshBackendCheck?: boolean }) => {
      if (!cageId || !shouldPlayVisualizerCeremony()) {
        return;
      }
      const awaiting = Boolean(options?.awaitingFreshBackendCheck);
      if (awaiting) {
        awaitingFreshPreflightCagesRef.current.add(cageId);
      } else {
        awaitingFreshPreflightCagesRef.current.delete(cageId);
      }
      clearCeremonyTimers();
      onlineVisitedCagesRef.current.delete(cageId);
      setVisualizerCeremony({
        cageId,
        phase: 'checking',
        revealedCount: 0,
        awaitingFreshBackendCheck: awaiting,
        revealScheduled: false,
        startedAtMs: performance.now(),
        holdRemainingSec: null
      });
    },
    [clearCeremonyTimers, shouldPlayVisualizerCeremony]
  );

  const releaseAwaitingBackendCheck = useCallback((cageId: CageId) => {
    awaitingFreshPreflightCagesRef.current.delete(cageId);
    setVisualizerCeremony((prev) =>
      prev && prev.cageId === cageId && prev.awaitingFreshBackendCheck
        ? { ...prev, awaitingFreshBackendCheck: false }
        : prev
    );
  }, []);

  const runSequentialRevealAndHold = useCallback(
    (cid: CageId) => {
      clearCeremonyTimers();
      awaitingFreshPreflightCagesRef.current.delete(cid);
      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (reducedMotion) {
        const holdMs = CEREMONY_PASSED_HOLD_REDUCED_MOTION_MS;
        setVisualizerCeremony({
          cageId: cid,
          phase: 'passed-hold',
          revealedCount: 6,
          awaitingFreshBackendCheck: false,
          revealScheduled: true,
          startedAtMs: performance.now(),
          holdRemainingSec: Math.max(1, Math.ceil(holdMs / 1000))
        });
        if (holdMs > 1000) {
          const tickTimer = window.setTimeout(() => {
            setVisualizerCeremony((prev) =>
              prev && prev.cageId === cid && prev.phase === 'passed-hold'
                ? { ...prev, holdRemainingSec: 1 }
                : prev
            );
          }, holdMs - 1000);
          ceremonyTimersRef.current.push(tickTimer);
        }
        const holdTimer = window.setTimeout(() => {
          onlineVisitedCagesRef.current.add(cid);
          setVisualizerCeremony((prev) => (prev?.cageId === cid ? null : prev));
        }, holdMs);
        ceremonyTimersRef.current.push(holdTimer);
        return;
      }

      const stepMs = CEREMONY_REVEAL_STEP_MS;
      const holdMs = CEREMONY_PASSED_HOLD_MS;
      const nowPerf = performance.now();

      setVisualizerCeremony({
        cageId: cid,
        phase: 'revealing',
        revealedCount: 1,
        awaitingFreshBackendCheck: false,
        revealScheduled: true,
        startedAtMs: nowPerf,
        holdRemainingSec: null
      });

      for (let step = 2; step <= 6; step++) {
        const timer = window.setTimeout(() => {
          setVisualizerCeremony((prev) =>
            prev && prev.cageId === cid
              ? {
                  ...prev,
                  phase: step === 6 ? 'passed-hold' : 'revealing',
                  revealedCount: step,
                  awaitingFreshBackendCheck: false,
                  revealScheduled: true,
                  holdRemainingSec: step === 6 ? 2 : null
                }
              : prev
          );
        }, (step - 1) * stepMs);
        ceremonyTimersRef.current.push(timer);
      }

      const holdStartDelayMs = 5 * stepMs;
      const countdownOneSecTimer = window.setTimeout(() => {
        setVisualizerCeremony((prev) =>
          prev && prev.cageId === cid && prev.phase === 'passed-hold'
            ? { ...prev, holdRemainingSec: 1 }
            : prev
        );
      }, holdStartDelayMs + 1000);
      ceremonyTimersRef.current.push(countdownOneSecTimer);

      const finishTimer = window.setTimeout(() => {
        onlineVisitedCagesRef.current.add(cid);
        setVisualizerCeremony((prev) => (prev?.cageId === cid ? null : prev));
      }, holdStartDelayMs + holdMs);
      ceremonyTimersRef.current.push(finishTimer);
    },
    [clearCeremonyTimers]
  );

  const skipVisualizerHold = useCallback(() => {
    clearCeremonyTimers();
    setVisualizerCeremony((prev) => {
      if (prev) {
        awaitingFreshPreflightCagesRef.current.delete(prev.cageId);
        onlineVisitedCagesRef.current.add(prev.cageId);
      }
      return null;
    });
  }, [clearCeremonyTimers]);

  useEffect(() => {
    let mounted = true;
    void window.gulugulu.getInitialState().then((initial) => {
      if (!mounted) {
        return;
      }
      activeCageIdRef.current = initial.activeCageId || '';
      if (!ceremonySeededRef.current) {
        ceremonySeededRef.current = true;
        const skipBootCeremony =
          Boolean(initial.verifyMode) &&
          !(typeof window !== 'undefined' && window.__guluForceVisualizerCeremony);
        for (const [cid, snap] of Object.entries(initial.cages ?? {})) {
          if (snap.preflightStatus === 'passed' && !snap.hibernated) {
            if (skipBootCeremony || cid !== initial.activeCageId) {
              onlineVisitedCagesRef.current.add(cid);
            }
          }
        }
        const bootActive = initial.activeCageId
          ? initial.cages?.[initial.activeCageId]
          : undefined;
        if (
          !skipBootCeremony &&
          !initial.onboarding?.onboardingActive &&
          bootActive &&
          !bootActive.hibernated
        ) {
          if (bootActive.preflightStatus === 'checking') {
            setVisualizerCeremony({
              cageId: bootActive.id,
              phase: 'checking',
              revealedCount: 0,
              awaitingFreshBackendCheck: false,
              revealScheduled: false,
              startedAtMs: performance.now(),
              holdRemainingSec: null
            });
          } else if (bootActive.preflightStatus === 'passed') {
            runSequentialRevealAndHold(bootActive.id);
          }
        }
      }
      setState(initial);
      void window.gulugulu
        .proxyPoolList()
        .then((poolSnap) => {
          if (mounted) {
            setProxyPool(poolSnap);
            setProxyPoolLoaded(true);
          }
        })
        .catch(() => {
          if (mounted) {
            setProxyPoolLoaded(true);
          }
        });
      if (initial.updater) {
        setUpdaterState(initial.updater);
      } else {
        void window.gulugulu
          .updaterGetState()
          .then((snap) => {
            if (mounted) {
              setUpdaterState(snap);
            }
          })
          .catch(() => {});
      }
      if (initial.layout) {
        const isMainDefault =
          JSON.stringify(initial.layout) === JSON.stringify(DEFAULT_WORKBENCH_LAYOUT_STATE);
        if (initialLayoutMetaRef.current.hadLocalSaved && isMainDefault) {
          void window.gulugulu.updateLayoutState(layoutStateRef.current).catch(() => {});
        } else {
          const synced = sanitizeWorkbenchLayoutState(initial.layout);
          layoutStateRef.current = synced;
          setLayout(synced);
          persistLocalLayoutState(synced);
        }
      }
    });

    const unsubState = window.gulugulu.onStateChanged((next) => {
      activeCageIdRef.current = next.activeCageId || '';
      for (const [cid, snap] of Object.entries(next.cages ?? {})) {
        const h = snap.networkHealth?.state ?? 'healthy';
        if (snap.preflightStatus === 'checking' || h === 'sleep_guard_revalidating') {
          awaitingFreshPreflightCagesRef.current.delete(cid);
        }
      }
      setState(next);
      if (next.updater) {
        setUpdaterState(next.updater);
      }
    });

    const unsubFocusUrl = window.gulugulu.onFocusAddressBar(() => {
      const input = addressInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });

    const unsubFind = window.gulugulu.onToggleFindBar((visible, source) => {
      if (
        visible &&
        source !== 'webview' &&
        layoutStateRef.current.layoutMode !== 'web' &&
        layoutStateRef.current.editorVisible &&
        editorPanelRef.current?.hasEditorFocus()
      ) {
        editorPanelRef.current.triggerFind();
        return;
      }
      setFindVisible(visible);
      if (visible) {
        requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
      }
    });

    const unsubSidebar = window.gulugulu.onToggleSidebar(() => {
      setSidebarCollapsed((prev) => !prev);
    });

    const unsubTerminal = window.gulugulu.onToggleTerminal((opts) => {
      const cid = activeCageIdRef.current;
      if (opts?.preset) {
        openTerminalWithAction(cid, 'new-tab', opts.preset);
        return;
      }
      if (opts?.forceOpen) {
        openTerminalWithAction(cid, 'ensure-bash', 'bash');
        return;
      }
      triggerCmdJShortcut();
    });

    const unsubSetLayoutMode = window.gulugulu.onSetLayoutMode((payload) => {
      const next = payload.layout
        ? sanitizeWorkbenchLayoutState(payload.layout, layoutStateRef.current)
        : sanitizeWorkbenchLayoutState({ layoutMode: payload.mode }, layoutStateRef.current);
      layoutStateRef.current = next;
      setLayout(next);
      persistLocalLayoutState(next);

      if (next.layoutMode === 'web') {
        pendingTerminalOpenActionRef.current = null;
        window.gulugulu.setTerminalFocused(false, true);
      } else if (next.layoutMode === 'code') {
        void window.gulugulu.focusMainRenderer(true);
        requestAnimationFrame(() => {
          terminalPanelRef.current?.focusActiveTerminal();
        });
      }
      requestAnimationFrame(() => {
        syncViewportBoundsNow(true);
      });
    });

    const unsubLayoutAction = window.gulugulu.onLayoutAction((action) => {
      if (action === 'toggle-file-tree') {
        void commitLayoutPatch({ fileTreeVisible: !layoutStateRef.current.fileTreeVisible });
      } else if (action === 'toggle-editor') {
        void commitLayoutPatch({ editorVisible: !layoutStateRef.current.editorVisible });
      } else if (action === 'toggle-suspend-web') {
        void commitLayoutPatch({
          suspendWebInCodeMode: !layoutStateRef.current.suspendWebInCodeMode
        });
      }
    });

    const unsubOnboardingProgress = window.gulugulu.onOnboardingProgress((p) => {
      setOnboardingProgress(p);
    });

    const unsubOpenGuide = window.gulugulu.onOnboardingOpenGuide(() => {
      setGuideModalOpen(true);
    });

    const unsubUpdaterState = window.gulugulu.onUpdaterStateChanged((snap) => {
      setUpdaterState(snap);
    });

    const unsubUpdaterProgress = window.gulugulu.onUpdaterProgress((progress) => {
      setUpdaterState((prev) => (prev ? { ...prev, progress } : prev));
    });

    const unsubUpdaterMenuCheck = window.gulugulu.onUpdaterMenuCheck(() => {
      setShieldPopoverOpen(false);
      setSettingsPopoverOpen(true);
      setFocusUpdaterTick((n) => n + 1);
    });

    const markQuitRequestCancelledAndUnlock = (rawReqId?: string | null) => {
      const cleanId =
        typeof rawReqId === 'string' && rawReqId.trim() ? rawReqId.trim() : '';
      if (cleanId) {
        if (cancelledQuitRequestIdsRef.current.size >= 512) {
          const oldest = cancelledQuitRequestIdsRef.current.values().next().value;
          if (oldest) {
            cancelledQuitRequestIdsRef.current.delete(oldest);
          }
        }
        cancelledQuitRequestIdsRef.current.add(cleanId);
      }
      editorPanelRef.current?.setQuitLocked(false, cleanId || undefined);
      if (cleanId) {
        setUnsavedGuardState((prev) =>
          prev?.quitRequestId === cleanId ? null : prev
        );
      }
    };

    const unsubQuitCheck = window.gulugulu.onCheckUnsavedBeforeQuit(
      ({ requestId, purpose, lockEditorOnProceed }) => {
        if (!requestId || cancelledQuitRequestIdsRef.current.has(requestId)) {
          editorPanelRef.current?.setQuitLocked(false, requestId);
          return;
        }
        setQuitGuardAbortedNotice(null);
        const allDirty = editorPanelRef.current?.listDirtyDrafts() ?? [];
        if (allDirty.length === 0) {
          if (cancelledQuitRequestIdsRef.current.has(requestId)) {
            editorPanelRef.current?.setQuitLocked(false, requestId);
            return;
          }
          if (lockEditorOnProceed) {
            editorPanelRef.current?.setQuitLocked(true, requestId);
          }
          window.gulugulu.respondUnsavedBeforeQuit({
            requestId,
            decision: 'proceed',
            reason: 'clean'
          });
          return;
        }
        window.gulugulu.ackUnsavedBeforeQuitPromptShown({
          requestId,
          dirtyCount: allDirty.length
        });
        setShieldPopoverOpen(false);
        setSettingsPopoverOpen(false);
        const isUpdateInstall = purpose === 'install-update';
        setUnsavedGuardState({
          kind: isUpdateInstall ? 'install-update' : 'quit-app',
          quitRequestId: requestId,
          lockEditorOnProceed: Boolean(lockEditorOnProceed),
          filter: undefined,
          title: isUpdateInstall
            ? '安装更新并重启前检测到未保存草稿'
            : '退出应用前检测到未保存草稿',
          description: isUpdateInstall
            ? `共检测到 ${allDirty.length} 个未保存文件（包含后台未选中笼子）。请选择保存全部后继续安装更新、放弃修改继续升级，或取消留在当前版本。`
            : `共检测到 ${allDirty.length} 个未保存文件（包含后台未选中笼子）。请选择保存全部后继续退出、放弃修改直接退出，或取消留在原处。`,
          drafts: allDirty,
          busy: false,
          errorMessage: null
        });
      }
    );

    const unsubQuitAborted = window.gulugulu.onQuitGuardAborted((payload) => {
      markQuitRequestCancelledAndUnlock(payload?.requestId);
      setQuitGuardAbortedNotice(payload.message);
    });

    const unsubQuitCancelled = window.gulugulu.onQuitGuardCancelled((payload) => {
      markQuitRequestCancelledAndUnlock(payload?.requestId);
    });

    const unsubEditorQuitLock = window.gulugulu.onSetEditorQuitLock(
      ({ locked, requestId }) => {
        if (!locked && requestId) {
          markQuitRequestCancelledAndUnlock(requestId);
          return;
        }
        editorPanelRef.current?.setQuitLocked(Boolean(locked), requestId);
      }
    );

    return () => {
      mounted = false;
      unsubState();
      unsubFocusUrl();
      unsubFind();
      unsubSidebar();
      unsubTerminal();
      unsubSetLayoutMode();
      unsubLayoutAction();
      unsubOnboardingProgress();
      unsubOpenGuide();
      unsubUpdaterState();
      unsubUpdaterProgress();
      unsubUpdaterMenuCheck();
      unsubQuitCheck();
      unsubQuitAborted();
      unsubQuitCancelled();
      unsubEditorQuitLock();
    };
  }, [
    commitLayoutPatch,
    openTerminalWithAction,
    runSequentialRevealAndHold,
    syncViewportBoundsNow,
    triggerCmdJShortcut
  ]);

  const isOnboardingActive = Boolean(state?.onboarding?.onboardingActive);

  // Global renderer keyboard shortcuts: ⌘⇧1 (web), ⌘⇧2 (split), ⌘⇧3 (code), ⌘J (smart terminal/split toggle), Esc (close popovers)
  useEffect(() => {
    if (isOnboardingActive) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (unsavedGuardState) {
          e.preventDefault();
          if (!unsavedGuardState.busy) {
            if (unsavedGuardState.kind === 'quit-app' && unsavedGuardState.quitRequestId) {
              window.gulugulu.respondUnsavedBeforeQuit({
                requestId: unsavedGuardState.quitRequestId,
                decision: 'cancel',
                reason: 'user_cancelled'
              });
            }
            setUnsavedGuardState(null);
          }
          return;
        }
        if (deleteCageConfirmState) {
          e.preventDefault();
          if (!deleteCageBusy) {
            setDeleteCageConfirmState(null);
          }
          return;
        }
        if (proxyPoolModalOpen) {
          e.preventDefault();
          setProxyPoolModalOpen(false);
          return;
        }
        if (shieldPopoverOpen || settingsPopoverOpen) {
          e.preventDefault();
          setShieldPopoverOpen(false);
          setSettingsPopoverOpen(false);
          return;
        }
      }
      if (!e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if (e.shiftKey) {
        if (e.code === 'Digit1' || e.key === '1' || e.key === '!') {
          e.preventDefault();
          void switchLayoutMode('web');
          return;
        }
        if (e.code === 'Digit2' || e.key === '2' || e.key === '@') {
          e.preventDefault();
          void switchLayoutMode('split');
          return;
        }
        if (e.code === 'Digit3' || e.key === '3' || e.key === '#') {
          e.preventDefault();
          void switchLayoutMode('code');
          return;
        }
        return;
      }

      if (e.key.toLowerCase() === 'j') {
        e.preventDefault();
        triggerCmdJShortcut();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    deleteCageBusy,
    deleteCageConfirmState,
    isOnboardingActive,
    proxyPoolModalOpen,
    settingsPopoverOpen,
    shieldPopoverOpen,
    switchLayoutMode,
    triggerCmdJShortcut,
    unsavedGuardState
  ]);

  const activeCage =
    state && state.activeCageId ? state.cages[state.activeCageId] ?? null : null;
  activeCageIdRef.current = activeCage?.id ?? '';
  const activeTab = activeCage
    ? activeCage.tabs.find((t) => t.id === activeCage.activeTabId) ?? activeCage.tabs[0] ?? null
    : null;

  // Coordinate 6-Dimensional Pre-flight Security Visualizer ceremony on cold boot, wake, and manual re-preflight
  useEffect(() => {
    if (!activeCage) {
      return;
    }
    const cid = activeCage.id;
    const pfStatus = activeCage.preflightStatus;
    const health = activeCage.networkHealth?.state ?? 'healthy';
    const isAwaitingFreshCheck =
      awaitingFreshPreflightCagesRef.current.has(cid) ||
      Boolean(
        visualizerCeremony?.cageId === cid &&
          visualizerCeremony.awaitingFreshBackendCheck
      );

    if (pfStatus === 'checking' || health === 'sleep_guard_revalidating') {
      awaitingFreshPreflightCagesRef.current.delete(cid);
      onlineVisitedCagesRef.current.delete(cid);
      if (!shouldPlayVisualizerCeremony()) {
        return;
      }
      if (
        !visualizerCeremony ||
        visualizerCeremony.cageId !== cid ||
        visualizerCeremony.phase !== 'checking'
      ) {
        startVisualizerCeremony(cid, { awaitingFreshBackendCheck: false });
      } else if (
        visualizerCeremony.awaitingFreshBackendCheck ||
        visualizerCeremony.revealScheduled
      ) {
        clearCeremonyTimers();
        setVisualizerCeremony((prev) =>
          prev && prev.cageId === cid
            ? {
                ...prev,
                awaitingFreshBackendCheck: false,
                revealScheduled: false
              }
            : prev
        );
      }
      return;
    }

    if (pfStatus === 'blocked' || activeCage.hibernated || pfStatus === 'idle') {
      if (isAwaitingFreshCheck) {
        return;
      }
      onlineVisitedCagesRef.current.delete(cid);
      if (visualizerCeremony?.cageId === cid) {
        clearCeremonyTimers();
        setVisualizerCeremony(null);
      }
      return;
    }

    if (pfStatus === 'passed' && health === 'healthy') {
      if (!shouldPlayVisualizerCeremony()) {
        awaitingFreshPreflightCagesRef.current.delete(cid);
        onlineVisitedCagesRef.current.add(cid);
        if (visualizerCeremony) {
          clearCeremonyTimers();
          setVisualizerCeremony(null);
        }
        return;
      }

      // Strictly block stale `pfStatus === 'passed'` from triggering instant green flash
      // before the fresh backend check has pushed `'checking'` or resolved its IPC promise!
      if (isAwaitingFreshCheck) {
        return;
      }

      if (visualizerCeremony?.cageId === cid && visualizerCeremony.phase === 'checking') {
        if (visualizerCeremony.revealScheduled) {
          return;
        }
        const reducedMotion =
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const elapsedMs = performance.now() - visualizerCeremony.startedAtMs;
        const remainingDwellMs = reducedMotion
          ? 0
          : Math.max(0, Math.round(CEREMONY_MIN_CHECKING_DWELL_MS - elapsedMs));

        if (remainingDwellMs <= 0) {
          runSequentialRevealAndHold(cid);
        } else {
          clearCeremonyTimers();
          setVisualizerCeremony((prev) =>
            prev && prev.cageId === cid ? { ...prev, revealScheduled: true } : prev
          );
          const dwellTimer = window.setTimeout(() => {
            runSequentialRevealAndHold(cid);
          }, remainingDwellMs);
          ceremonyTimersRef.current.push(dwellTimer);
        }
        return;
      }

      if (!onlineVisitedCagesRef.current.has(cid) && visualizerCeremony?.cageId !== cid) {
        runSequentialRevealAndHold(cid);
      }
    }
  }, [
    activeCage?.id,
    activeCage?.preflightStatus,
    activeCage?.hibernated,
    activeCage?.networkHealth?.state,
    clearCeremonyTimers,
    runSequentialRevealAndHold,
    shouldPlayVisualizerCeremony,
    startVisualizerCeremony,
    visualizerCeremony?.awaitingFreshBackendCheck,
    visualizerCeremony?.cageId,
    visualizerCeremony?.phase,
    visualizerCeremony?.revealScheduled,
    visualizerCeremony?.startedAtMs
  ]);

  const isCeremonyActiveForActiveCage = Boolean(
    activeCage &&
      visualizerCeremony &&
      visualizerCeremony.cageId === activeCage.id
  );

  const isVisualizerHoldingWebView = Boolean(
    isCeremonyActiveForActiveCage &&
      activeCage &&
      (visualizerCeremony!.awaitingFreshBackendCheck ||
        (activeCage.preflightStatus === 'passed' && !activeCage.hibernated))
  );

  const isModalOpen =
    modalForm !== null ||
    deleteCageConfirmState !== null ||
    unsavedGuardState !== null ||
    proxyPoolModalOpen ||
    syncModalOpen ||
    guideModalOpen ||
    isOnboardingActive ||
    shieldPopoverOpen ||
    settingsPopoverOpen ||
    isVisualizerHoldingWebView;

  const lastYieldedSnapshotRef = useRef<YieldedViewportSnapshot | null>(null);
  if (
    state?.yieldedViewportSnapshot &&
    activeCage &&
    state.yieldedViewportSnapshot.cageId === activeCage.id &&
    state.yieldedViewportSnapshot.dataUrl
  ) {
    lastYieldedSnapshotRef.current = state.yieldedViewportSnapshot;
  } else if (
    state?.webViewMounted ||
    !activeCage ||
    lastYieldedSnapshotRef.current?.cageId !== activeCage.id
  ) {
    lastYieldedSnapshotRef.current = null;
  }

  const activeYieldSnapshot =
    activeCage &&
    state?.yieldedViewportSnapshot?.cageId === activeCage.id &&
    state.yieldedViewportSnapshot.dataUrl
      ? state.yieldedViewportSnapshot
      : activeCage &&
          !state?.webViewMounted &&
          lastYieldedSnapshotRef.current?.cageId === activeCage.id
        ? lastYieldedSnapshotRef.current
        : null;

  useEffect(() => {
    void window.gulugulu.setModalOpen(isModalOpen);
  }, [isModalOpen]);

  useLayoutEffect(() => {
    if (!deleteCageConfirmState || deleteCageBusy) {
      return;
    }
    let cancelled = false;
    deleteCageCancelBtnRef.current?.focus();
    const raf = requestAnimationFrame(() => {
      if (!cancelled) {
        deleteCageCancelBtnRef.current?.focus();
      }
    });
    void Promise.all([
      window.gulugulu.setModalOpen(true),
      window.gulugulu.focusMainRenderer(false)
    ])
      .then(() => {
        if (!cancelled) {
          deleteCageCancelBtnRef.current?.focus();
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [deleteCageConfirmState?.cageId, deleteCageBusy]);

  useLayoutEffect(() => {
    if (!unsavedGuardState || unsavedGuardState.busy) {
      return;
    }
    let cancelled = false;
    unsavedGuardCancelBtnRef.current?.focus();
    const raf = requestAnimationFrame(() => {
      if (!cancelled) {
        unsavedGuardCancelBtnRef.current?.focus();
      }
    });
    void Promise.all([
      window.gulugulu.setModalOpen(true),
      window.gulugulu.focusMainRenderer(false)
    ])
      .then(() => {
        if (!cancelled) {
          unsavedGuardCancelBtnRef.current?.focus();
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [unsavedGuardState?.kind, unsavedGuardState?.quitRequestId, unsavedGuardState?.busy]);

  useEffect(() => {
    if (!addressFocused) {
      if (activeTab) {
        setAddressInput(activeTab.url);
      } else if (activeCage) {
        setAddressInput(activeCage.profile.startUrl);
      }
    }
  }, [activeTab?.id, activeTab?.url, activeCage?.id, addressFocused]);

  // Step 6.3.2: Restrained Passkey Degradation & Locked-Region Temporary Chrome Banner State
  const [dismissedPasskeyByTab, setDismissedPasskeyByTab] = useState<Record<string, string>>(
    {}
  );
  const [passkeyErrorByCage, setPasskeyErrorByCage] = useState<Record<CageId, string>>({});
  const [passkeySuccessByCage, setPasskeySuccessByCage] = useState<Record<CageId, string>>(
    {}
  );
  const [passkeyBusyByCage, setPasskeyBusyByCage] = useState<
    Record<CageId, 'launch' | 'sync' | 'close'>
  >({});
  const passkeySuccessTimersRef = useRef<Record<CageId, number>>({});

  const clearPasskeySuccessTimer = useCallback((cageId: CageId) => {
    const existingTimer = passkeySuccessTimersRef.current[cageId];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      delete passkeySuccessTimersRef.current[cageId];
    }
  }, []);

  useEffect(() => {
    return () => {
      for (const timerId of Object.values(passkeySuccessTimersRef.current)) {
        window.clearTimeout(timerId);
      }
      passkeySuccessTimersRef.current = {};
    };
  }, []);

  const activeTabUrl = activeTab?.url ?? '';
  const activeTabIsHttps = isStrictHttpsUrl(activeTabUrl);
  const activeTabHitsPasskeyUrl = isGooglePasskeyChallengeUrl(activeTabUrl);
  const activeTabPasskeySeq = activeTab?.passkeyChallengeSeq ?? 0;
  const activeTabHasRecentPasskeyChallenge = useMemo(() => {
    const detectedIso = activeTab?.passkeyChallengeDetectedAt;
    if (!detectedIso) {
      return false;
    }
    const detectedMs = Date.parse(detectedIso);
    return Number.isFinite(detectedMs) && Date.now() - detectedMs < 15 * 60 * 1000;
  }, [activeTab?.passkeyChallengeDetectedAt, activeTabPasskeySeq]);

  const currentPasskeyPromptToken = activeTab
    ? `${activeTab.id}::seq=${activeTabPasskeySeq}::url=${
        activeTabHitsPasskeyUrl ? activeTabUrl : ''
      }`
    : '';

  // Auto-reset per-tab dismissal & stale inline error when tab navigates to a non-challenge page
  useEffect(() => {
    if (!activeTab) {
      return;
    }
    if (!activeTabHitsPasskeyUrl && !activeTabHasRecentPasskeyChallenge) {
      setDismissedPasskeyByTab((prev) => {
        if (!(activeTab.id in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[activeTab.id];
        return next;
      });
      if (activeCage?.id && !activeCage.passkeyChromeSession) {
        const cid = activeCage.id;
        setPasskeyErrorByCage((prev) => {
          if (!(cid in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[cid];
          return next;
        });
      }
    }
  }, [
    activeCage?.id,
    activeCage?.passkeyChromeSession,
    activeTab?.id,
    activeTabUrl,
    activeTabHitsPasskeyUrl,
    activeTabHasRecentPasskeyChallenge
  ]);

  const activePasskeySession = activeCage?.passkeyChromeSession ?? null;
  const activePasskeyError = activeCage ? passkeyErrorByCage[activeCage.id] ?? null : null;
  const activePasskeySuccess = activeCage
    ? passkeySuccessByCage[activeCage.id] ?? null
    : null;
  const activePasskeyBusyAction = activeCage
    ? passkeyBusyByCage[activeCage.id] ?? null
    : null;
  const isPasskeyBusy = activePasskeyBusyAction !== null;
  const isSyncingPasskey = activePasskeyBusyAction === 'sync';

  const isPasskeyPromptTriggered =
    Boolean(activeCage) &&
    Boolean(activeTab) &&
    (activeTabHitsPasskeyUrl || activeTabHasRecentPasskeyChallenge) &&
    dismissedPasskeyByTab[activeTab!.id] !== currentPasskeyPromptToken;

  const isPasskeyBannerVisible = Boolean(
    activeCage &&
      (activePasskeySession !== null ||
        activePasskeySuccess !== null ||
        isPasskeyPromptTriggered ||
        activePasskeyError !== null)
  );

  const handleDismissPasskeyBanner = useCallback(() => {
    if (activeTab && currentPasskeyPromptToken) {
      setDismissedPasskeyByTab((prev) => ({
        ...prev,
        [activeTab.id]: currentPasskeyPromptToken
      }));
    }
    if (activeCage) {
      const cid = activeCage.id;
      clearPasskeySuccessTimer(cid);
      setPasskeyErrorByCage((prev) => {
        if (!(cid in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[cid];
        return next;
      });
      setPasskeySuccessByCage((prev) => {
        if (!(cid in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[cid];
        return next;
      });
    }
    scheduleViewportBoundsSync();
  }, [
    activeCage,
    activeTab,
    clearPasskeySuccessTimer,
    currentPasskeyPromptToken,
    scheduleViewportBoundsSync
  ]);

  const handleLaunchPasskeyChrome = useCallback(
    async (cageId: CageId, targetUrl: string, tabId?: string) => {
      if (!cageId || passkeyBusyByCage[cageId]) {
        return;
      }
      clearPasskeySuccessTimer(cageId);
      setPasskeyBusyByCage((prev) => ({ ...prev, [cageId]: 'launch' }));
      setPasskeySuccessByCage((prev) => {
        if (!(cageId in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[cageId];
        return next;
      });
      setPasskeyErrorByCage((prev) => {
        if (!(cageId in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[cageId];
        return next;
      });
      try {
        const res = await window.gulugulu.passkeyLaunchChrome({
          cageId,
          targetUrl,
          ...(tabId ? { tabId } : {})
        });
        if (res.state) {
          setState(res.state);
        }
        if (!res.ok) {
          setPasskeyErrorByCage((prev) => ({
            ...prev,
            [cageId]: res.error || '启动锁区 Chrome 失败'
          }));
        }
      } catch (err) {
        setPasskeyErrorByCage((prev) => ({
          ...prev,
          [cageId]: err instanceof Error ? err.message : String(err)
        }));
      } finally {
        setPasskeyBusyByCage((prev) => {
          if (!(cageId in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[cageId];
          return next;
        });
        scheduleViewportBoundsSync();
      }
    },
    [clearPasskeySuccessTimer, passkeyBusyByCage, scheduleViewportBoundsSync]
  );

  const handleSyncPasskeyCookies = useCallback(
    async (cageId: CageId) => {
      if (!cageId || passkeyBusyByCage[cageId]) {
        return;
      }
      const tabSnapId = activeTab?.id ?? '';
      const tokenSnap = currentPasskeyPromptToken;
      clearPasskeySuccessTimer(cageId);
      setPasskeyBusyByCage((prev) => ({ ...prev, [cageId]: 'sync' }));
      setPasskeyErrorByCage((prev) => {
        if (!(cageId in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[cageId];
        return next;
      });
      try {
        const res = await window.gulugulu.passkeySyncCookies(cageId);
        if (res.state) {
          setState(res.state);
        }
        if (!res.ok) {
          setPasskeyErrorByCage((prev) => ({
            ...prev,
            [cageId]: res.error || '同步登录态失败'
          }));
        } else {
          if (tabSnapId && tokenSnap) {
            setDismissedPasskeyByTab((prev) => ({
              ...prev,
              [tabSnapId]: tokenSnap
            }));
          }
          const successMsg = `已同步 ${res.importedCount} 条登录态到当前笼子并销毁临时 Chrome`;
          setPasskeySuccessByCage((prev) => ({
            ...prev,
            [cageId]: successMsg
          }));
          passkeySuccessTimersRef.current[cageId] = window.setTimeout(() => {
            delete passkeySuccessTimersRef.current[cageId];
            setPasskeySuccessByCage((prev) => {
              if (!(cageId in prev)) {
                return prev;
              }
              const next = { ...prev };
              delete next[cageId];
              return next;
            });
            scheduleViewportBoundsSync();
          }, 10000);
        }
      } catch (err) {
        setPasskeyErrorByCage((prev) => ({
          ...prev,
          [cageId]: err instanceof Error ? err.message : String(err)
        }));
      } finally {
        setPasskeyBusyByCage((prev) => {
          if (!(cageId in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[cageId];
          return next;
        });
        scheduleViewportBoundsSync();
      }
    },
    [
      activeTab?.id,
      clearPasskeySuccessTimer,
      currentPasskeyPromptToken,
      passkeyBusyByCage,
      scheduleViewportBoundsSync
    ]
  );

  const handleClosePasskeyChrome = useCallback(
    async (cageId: CageId) => {
      if (!cageId || passkeyBusyByCage[cageId]) {
        return;
      }
      setPasskeyBusyByCage((prev) => ({ ...prev, [cageId]: 'close' }));
      try {
        const res = await window.gulugulu.passkeyCloseChrome(cageId);
        if (res.state) {
          setState(res.state);
        }
        setPasskeyErrorByCage((prev) => {
          if (!(cageId in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[cageId];
          return next;
        });
      } catch (err) {
        setPasskeyErrorByCage((prev) => ({
          ...prev,
          [cageId]: err instanceof Error ? err.message : String(err)
        }));
      } finally {
        setPasskeyBusyByCage((prev) => {
          if (!(cageId in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[cageId];
          return next;
        });
        scheduleViewportBoundsSync();
      }
    },
    [passkeyBusyByCage, scheduleViewportBoundsSync]
  );

  // Immediate layout-phase viewport synchronization whenever 3-state mode, splitters, sidebar, findbar, or passkey banner changes
  useLayoutEffect(() => {
    const stageEl = splitStageRef.current;
    if (stageEl) {
      if (stageEl.clientWidth > 0) {
        setSplitStageWidth(stageEl.clientWidth);
      }
      if (stageEl.clientHeight > 0) {
        setSplitStageHeight(stageEl.clientHeight);
      }
    }
    const centerEl = codeCenterColRef.current;
    if (centerEl && centerEl.clientHeight > 0) {
      setCodeCenterHeight(centerEl.clientHeight);
    }
    syncViewportBoundsNow(true);
    scheduleViewportBoundsSync();
  }, [
    syncViewportBoundsNow,
    scheduleViewportBoundsSync,
    sidebarCollapsed,
    findVisible,
    isPasskeyBannerVisible,
    activePasskeySession?.sessionId,
    activePasskeyError,
    activePasskeySuccess,
    layout.layoutMode,
    layout.fileTreeVisible,
    layout.editorVisible,
    layout.splitBrowserPosition,
    layout.codeStackOrder,
    layout.codeModeOrientation,
    layout.codeModeOrder,
    effectiveFileTreeWidth,
    effectiveBrowserWidth,
    effectiveCodeWorkspaceWidth,
    effectiveEditorWidth,
    effectiveEditorHeight,
    Boolean(state),
    isOnboardingActive,
    activeCage?.id,
    activeCage?.networkHealth?.state
  ]);

  useEffect(() => {
    const stageEl = splitStageRef.current;
    const centerEl = codeCenterColRef.current;
    if (!stageEl) {
      return;
    }
    let rafId: number | null = null;
    const measureStage = () => {
      if (stageEl.clientWidth > 0) {
        setSplitStageWidth(stageEl.clientWidth);
      }
      if (stageEl.clientHeight > 0) {
        setSplitStageHeight(stageEl.clientHeight);
      }
      if (centerEl && centerEl.clientHeight > 0) {
        setCodeCenterHeight(centerEl.clientHeight);
      }
      scheduleViewportBoundsSync();
    };
    measureStage();
    const observer = new ResizeObserver(() => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      rafId = requestAnimationFrame(() => {
        rafId = null;
        measureStage();
      });
    });
    observer.observe(stageEl);
    if (centerEl) {
      observer.observe(centerEl);
    }
    return () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      observer.disconnect();
    };
  }, [scheduleViewportBoundsSync, isOnboardingActive]);

  // Coordinate pending PTY tab actions & native macOS focus when entering/leaving code workspace
  const prevCodeVisibleRef = useRef<boolean>(isCodeWorkspaceVisible);
  useEffect(() => {
    const justOpened = isCodeWorkspaceVisible && !prevCodeVisibleRef.current;
    const justClosed = !isCodeWorkspaceVisible && prevCodeVisibleRef.current;
    prevCodeVisibleRef.current = isCodeWorkspaceVisible;

    if (justClosed) {
      pendingTerminalOpenActionRef.current = null;
      window.gulugulu.setTerminalFocused(false, true);
      return;
    }

    if (justOpened) {
      const pending = pendingTerminalOpenActionRef.current;
      pendingTerminalOpenActionRef.current = null;
      if (pending) {
        void window.gulugulu.focusMainRenderer(true);
        const targetCid = pending.cageId || activeCage?.id || '';
        if (!targetCid) {
          return;
        }
        if (pending.mode === 'ensure-bash') {
          void terminalPanelRef.current?.ensureTabForCage(targetCid, pending.preset);
        } else {
          void terminalPanelRef.current?.openTabForCage(targetCid, pending.preset);
        }
      } else if (layout.layoutMode === 'code') {
        void window.gulugulu.focusMainRenderer(true);
        requestAnimationFrame(() => {
          terminalPanelRef.current?.focusActiveTerminal();
        });
      }
    }
  }, [isCodeWorkspaceVisible, layout.layoutMode, activeCage?.id]);

  const splitterCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      splitterCleanupRef.current?.();
      splitterCleanupRef.current = null;
    };
  }, []);

  const startManagedSplitterDrag = useCallback(
    (
      e: React.PointerEvent<HTMLDivElement>,
      kind: Exclude<ActiveSplitterDragKind, null>,
      onPointerMove: (ev: MouseEvent | PointerEvent) => void
    ) => {
      e.preventDefault();
      splitterCleanupRef.current?.();
      setActiveDragKind(kind);

      // Mount full-window transparent anti-swallow shield synchronously on frame 0 (zero React batch delay)
      const shieldEl = document.createElement('div');
      shieldEl.dataset.testid = 'splitter-drag-shield';
      shieldEl.className = `splitter-drag-shield ${
        kind === 'editor-row' ? 'row-cursor' : 'col-cursor'
      }`;
      document.body.appendChild(shieldEl);

      const cleanup = () => {
        shieldEl.remove();
        window.removeEventListener('pointermove', onPointerMove, true);
        window.removeEventListener('mousemove', onPointerMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('mouseup', onUp, true);
        window.removeEventListener('pointercancel', onUp, true);
        window.removeEventListener('blur', onUp);
        if (splitterCleanupRef.current === cleanup) {
          splitterCleanupRef.current = null;
        }
      };

      const onUp = () => {
        cleanup();
        setActiveDragKind(null);
        void window.gulugulu.updateLayoutState(layoutStateRef.current).catch(() => {});
        syncViewportBoundsNow(true);
      };

      // Capture-phase window listeners + full-window transparent shield prevent native WebContentsView
      // or child canvases from ever swallowing pointermove / pointerup events mid-drag.
      window.addEventListener('pointermove', onPointerMove, true);
      window.addEventListener('mousemove', onPointerMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('mouseup', onUp, true);
      window.addEventListener('pointercancel', onUp, true);
      window.addEventListener('blur', onUp);
      splitterCleanupRef.current = cleanup;

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic PointerEvents in automated verification may not register an active pointerId
      }
    },
    [syncViewportBoundsNow]
  );

  const handleFileTreeResizerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const startX = e.clientX;
      const startWidth = effectiveFileTreeWidthRef.current || layoutStateRef.current.fileTreeWidth;
      startManagedSplitterDrag(e, 'filetree', (ev) => {
        const raw = Math.round(startWidth + (ev.clientX - startX));
        const clamped = Math.min(
          MAX_FILE_TREE_WIDTH_PX,
          Math.max(MIN_FILE_TREE_WIDTH_PX, raw)
        );
        const next = sanitizeWorkbenchLayoutState(
          { fileTreeWidth: clamped },
          layoutStateRef.current
        );
        layoutStateRef.current = next;
        setLayout(next);
        persistLocalLayoutState(next);
      });
    },
    [startManagedSplitterDrag]
  );

  const handleBrowserResizerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const startX = e.clientX;
      const startCodeWidth = effectiveCodeWorkspaceWidth;
      const fallbackStageW = splitStageWidth;
      startManagedSplitterDrag(e, 'browser', (ev) => {
        const stageEl = splitStageRef.current;
        const stageW =
          stageEl && stageEl.clientWidth > 0 ? stageEl.clientWidth : fallbackStageW;
        const treeFootprint = layoutStateRef.current.fileTreeVisible
          ? effectiveFileTreeWidthRef.current + FILE_TREE_SPLITTER_PX
          : 0;
        const minCodeW = Math.min(
          Math.max(260, stageW - CODE_BROWSER_SPLITTER_PX - 260),
          treeFootprint + MIN_MIDDLE_CODE_WIDTH
        );
        const minBrowserW = Math.min(
          MIN_BROWSER_PANE_WIDTH,
          Math.max(240, stageW - CODE_BROWSER_SPLITTER_PX - minCodeW)
        );
        const maxCodeW = Math.max(
          minCodeW,
          stageW - CODE_BROWSER_SPLITTER_PX - minBrowserW
        );
        const signedDx =
          layoutStateRef.current.splitBrowserPosition === 'left'
            ? -(ev.clientX - startX)
            : ev.clientX - startX;
        const nextCodeW = Math.round(
          Math.min(maxCodeW, Math.max(minCodeW, startCodeWidth + signedDx))
        );
        const nextBrowserW = Math.max(
          minBrowserW,
          stageW - CODE_BROWSER_SPLITTER_PX - nextCodeW
        );
        const nextRatio = Number(
          Math.min(
            MAX_BROWSER_SPLIT_RATIO,
            Math.max(MIN_BROWSER_SPLIT_RATIO, nextBrowserW / Math.max(1, stageW))
          ).toFixed(4)
        );
        const next = sanitizeWorkbenchLayoutState(
          { browserSplitRatio: nextRatio },
          layoutStateRef.current
        );
        layoutStateRef.current = next;
        setLayout(next);
        persistLocalLayoutState(next);
      });
    },
    [effectiveCodeWorkspaceWidth, splitStageWidth, startManagedSplitterDrag]
  );

  const handleEditorResizerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const horizMode =
        layoutStateRef.current.layoutMode === 'code' &&
        layoutStateRef.current.codeModeOrientation === 'horizontal';

      if (horizMode) {
        const startX = e.clientX;
        const startEditorWidth = effectiveEditorWidth;
        const fallbackColW = effectiveMiddleColumnWidth;
        startManagedSplitterDrag(e, 'editor-col', (ev) => {
          const colEl = codeCenterColRef.current;
          const colW = colEl && colEl.clientWidth > 120 ? colEl.clientWidth : fallbackColW;
          const availW = Math.max(200, colW - EDITOR_SPLITTER_PX);
          const minPaneW = Math.min(160, Math.floor(availW * 0.22));
          const minEditorW = Math.max(
            minPaneW,
            Math.min(Math.round(colW * MIN_CODE_MODE_HORIZONTAL_RATIO), availW - minPaneW)
          );
          const maxEditorW = Math.max(
            minEditorW,
            Math.min(Math.round(colW * MAX_CODE_MODE_HORIZONTAL_RATIO), availW - minPaneW)
          );
          const signedDx =
            layoutStateRef.current.codeModeOrder === 'terminal-first'
              ? -(ev.clientX - startX)
              : ev.clientX - startX;
          const nextEditorW = Math.round(
            Math.min(maxEditorW, Math.max(minEditorW, startEditorWidth + signedDx))
          );
          const nextRatio = Number(
            Math.min(
              MAX_CODE_MODE_HORIZONTAL_RATIO,
              Math.max(MIN_CODE_MODE_HORIZONTAL_RATIO, nextEditorW / Math.max(1, colW))
            ).toFixed(4)
          );
          const next = sanitizeWorkbenchLayoutState(
            { codeModeHorizontalRatio: nextRatio },
            layoutStateRef.current
          );
          layoutStateRef.current = next;
          setLayout(next);
          persistLocalLayoutState(next);
        });
        return;
      }

      const startY = e.clientY;
      const startEditorHeight = effectiveEditorHeight;
      const fallbackColH = codeCenterHeight > 60 ? codeCenterHeight : splitStageHeight;
      startManagedSplitterDrag(e, 'editor-row', (ev) => {
        const colEl = codeCenterColRef.current;
        const colH = colEl && colEl.clientHeight > 60 ? colEl.clientHeight : fallbackColH;
        const maxEditorH = Math.max(
          MIN_EDITOR_PANE_HEIGHT,
          colH - EDITOR_SPLITTER_PX - MIN_TERMINAL_PANE_HEIGHT
        );
        const terminalOnTop =
          layoutStateRef.current.layoutMode === 'code'
            ? layoutStateRef.current.codeModeOrder === 'terminal-first'
            : layoutStateRef.current.codeStackOrder === 'terminal-top';
        const signedDy = terminalOnTop ? -(ev.clientY - startY) : ev.clientY - startY;
        const nextEditorH = Math.round(
          Math.min(
            maxEditorH,
            Math.max(MIN_EDITOR_PANE_HEIGHT, startEditorHeight + signedDy)
          )
        );
        const nextRatio = Number(
          Math.min(
            MAX_EDITOR_SPLIT_RATIO,
            Math.max(MIN_EDITOR_SPLIT_RATIO, nextEditorH / Math.max(1, colH))
          ).toFixed(4)
        );
        const next = sanitizeWorkbenchLayoutState(
          { editorSplitRatio: nextRatio },
          layoutStateRef.current
        );
        layoutStateRef.current = next;
        setLayout(next);
        persistLocalLayoutState(next);
      });
    },
    [
      effectiveEditorWidth,
      effectiveMiddleColumnWidth,
      effectiveEditorHeight,
      codeCenterHeight,
      splitStageHeight,
      startManagedSplitterDrag
    ]
  );

  const handleOpenLinkInSameCage = useCallback(
    (cageId: CageId, url: string) => {
      const trimmed = url.trim();
      if (!cageId || !/^https?:\/\//i.test(trimmed)) {
        return;
      }
      void (async () => {
        // Step 3.1 + Step 2.5 OAuth / OSC 8 Seamless Linkage:
        // Automatically switch from `code` -> `split` so newly opened OAuth / OSC 8 tab is immediately visible!
        if (layoutStateRef.current.layoutMode === 'code') {
          await commitLayoutPatch({ layoutMode: 'split' });
        }
        if (activeCageIdRef.current && activeCageIdRef.current !== cageId) {
          const switched = await window.gulugulu.switchCage(cageId);
          setState(switched.state);
        }
        const next = await window.gulugulu.createTab(trimmed, cageId);
        setState(next);
        requestAnimationFrame(() => {
          syncViewportBoundsNow(true);
        });
      })();
    },
    [commitLayoutPatch, syncViewportBoundsNow]
  );

  const handleQuickMountLocalDirectory = useCallback(async () => {
    if (!activeCage || mountingDirQuick) {
      return;
    }
    setMountingDirQuick(true);
    try {
      const picked = await window.gulugulu.pickWorkspaceDirectory();
      if (!picked) {
        return;
      }
      if (activeCage.profile.workspaceMounts.some((m) => m.hostPath === picked.hostPath)) {
        return;
      }
      const usedNames = new Set(activeCage.profile.workspaceMounts.map((m) => m.name));
      let mountName = picked.suggestedName || 'project';
      let suffix = 2;
      while (usedNames.has(mountName)) {
        mountName = `${picked.suggestedName}-${suffix++}`.slice(0, 64);
      }
      await window.gulugulu.addWorkspaceMount(activeCage.id, {
        name: mountName,
        hostPath: picked.hostPath,
        readOnly: false
      });
      const refreshed = await window.gulugulu.getInitialState();
      setState(refreshed);
    } finally {
      setMountingDirQuick(false);
    }
  }, [activeCage, mountingDirQuick]);

  const handleSelectWorkspaceFile = useCallback(
    (file: WorkspaceSelectedFile | null) => {
      const targetCid = file?.cageId ?? activeCageIdRef.current;
      if (!targetCid) {
        return;
      }
      setSelectedFilesByCage((prev) => {
        const cur = prev[targetCid] ?? null;
        if (cur === null && file === null) {
          return prev;
        }
        if (
          cur &&
          file &&
          cur.cageId === file.cageId &&
          cur.mountId === file.mountId &&
          cur.relativePath === file.relativePath &&
          cur.sizeBytes === file.sizeBytes &&
          cur.mtimeMs === file.mtimeMs &&
          cur.readOnly === file.readOnly &&
          cur.isSymlink === file.isSymlink
        ) {
          return prev;
        }
        return {
          ...prev,
          [targetCid]: file
        };
      });
    },
    []
  );

  const handleOpenWorkspaceFileInEditor = useCallback(
    (file: WorkspaceSelectedFile) => {
      handleSelectWorkspaceFile(file);
      if (!layoutStateRef.current.editorVisible) {
        void commitLayoutPatch({ editorVisible: true });
      }
      void editorPanelRef.current?.openFileTab(file);
    },
    [commitLayoutPatch, handleSelectWorkspaceFile]
  );

  const handleBeforeWorkspaceRename = useCallback(
    (cageId: CageId, mountId: string, oldRelativePath: string) => {
      editorPanelRef.current?.notifyBeforeRename(cageId, mountId, oldRelativePath);
    },
    []
  );

  const handleWorkspaceEntryRenamed = useCallback(
    (payload: {
      cageId: CageId;
      mountId: string;
      oldRelativePath: string;
      newRelativePath: string;
      kind: WorkspaceFsEntryKind;
    }) => {
      editorPanelRef.current?.renameOpenTabs(
        payload.cageId,
        payload.mountId,
        payload.oldRelativePath,
        payload.newRelativePath,
        payload.kind
      );
    },
    []
  );

  const performUnmountWorkspaceNow = useCallback(
    async (cageId: CageId, mountId: string) => {
      await window.gulugulu.removeWorkspaceMount(cageId, mountId);
      setSelectedFilesByCage((prev) => {
        const current = prev[cageId];
        if (current && current.mountId === mountId) {
          return { ...prev, [cageId]: null };
        }
        return prev;
      });
      const refreshed = await window.gulugulu.getInitialState();
      setState(refreshed);
    },
    []
  );

  const runActionWithUnsavedDraftGuard = useCallback(
    async (params: {
      kind: 'unmount-dir' | 'delete-cage';
      filter: DirtyDraftFilter;
      title: string;
      descriptionPrefix: string;
      onProceed: () => Promise<void>;
    }) => {
      const dirty = editorPanelRef.current?.listDirtyDrafts(params.filter) ?? [];
      if (dirty.length === 0) {
        await params.onProceed();
        return;
      }
      setShieldPopoverOpen(false);
      setSettingsPopoverOpen(false);
      setUnsavedGuardState({
        kind: params.kind,
        filter: params.filter,
        title: params.title,
        description: `${params.descriptionPrefix}检测到 ${dirty.length} 个未保存文件，请选择保存全部并继续、放弃修改并继续，或取消留在原处。`,
        drafts: dirty,
        busy: false,
        errorMessage: null,
        onProceed: params.onProceed
      });
    },
    []
  );

  const handleUnmountWorkspaceFromTree = useCallback(
    async (cageId: CageId, mountId: string) => {
      const cageSnap = stateRef.current?.cages[cageId];
      const mountObj = cageSnap?.profile.workspaceMounts.find((m) => m.id === mountId);
      const mountLabel = mountObj ? `「${mountObj.name}」` : '该项目目录';
      await runActionWithUnsavedDraftGuard({
        kind: 'unmount-dir',
        filter: { cageId, mountIds: [mountId] },
        title: `卸载项目目录 ${mountLabel} 前检测到未保存草稿`,
        descriptionPrefix: `从笼子「${cageSnap?.profile.name ?? cageId}」卸载项目目录 ${mountLabel} 前，`,
        onProceed: async () => {
          await performUnmountWorkspaceNow(cageId, mountId);
        }
      });
    },
    [performUnmountWorkspaceNow, runActionWithUnsavedDraftGuard]
  );

  const activeSelectedFile: WorkspaceSelectedFile | null = useMemo(() => {
    if (!activeCage) {
      return null;
    }
    const candidate = selectedFilesByCage[activeCage.id] ?? null;
    if (!candidate) {
      return null;
    }
    const mountStillAuthorized = activeCage.profile.workspaceMounts.some(
      (m) => m.id === candidate.mountId
    );
    return mountStillAuthorized ? candidate : null;
  }, [activeCage, selectedFilesByCage]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) {
      return;
    }
    syncViewportBoundsNow(false);
    const observer = new ResizeObserver(() => {
      scheduleViewportBoundsSync();
    });
    observer.observe(el);
    window.addEventListener('resize', scheduleViewportBoundsSync);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', scheduleViewportBoundsSync);
    };
  }, [syncViewportBoundsNow, scheduleViewportBoundsSync, isBrowserColumnVisible, isOnboardingActive]);

  const refreshProxyPoolSnapshot = useCallback(async () => {
    try {
      const snap = await window.gulugulu.proxyPoolList();
      setProxyPool(snap);
      setProxyPoolLoaded(true);
    } catch {
      setProxyPoolLoaded(true);
    }
  }, []);

  const openCreateModalWithNode = useCallback(
    (presetPoolNode?: ProxyNodeSummary) => {
      setShieldPopoverOpen(false);
      setSettingsPopoverOpen(false);
      setProxyPoolModalOpen(false);
      setModalError(null);
      setModalProbeResult(null);
      void refreshProxyPoolSnapshot();
      const existingSeeds = Object.values(state?.cages ?? {})
        .map((c) => c.profile.fingerprintSeed)
        .filter((s): s is string => Boolean(s));
      setModalForm(
        buildCreateFormState(Boolean(state?.liveMode), existingSeeds, presetPoolNode)
      );
    },
    [refreshProxyPoolSnapshot, state?.liveMode, state?.cages]
  );

  const openCreateModal = useCallback(() => {
    openCreateModalWithNode(undefined);
  }, [openCreateModalWithNode]);

  const openEditModal = useCallback(
    (profile: CageProfileDTO) => {
      setShieldPopoverOpen(false);
      setSettingsPopoverOpen(false);
      setProxyPoolModalOpen(false);
      setModalError(null);
      setModalProbeResult(null);
      void refreshProxyPoolSnapshot();
      setModalForm(buildEditFormState(profile));
    },
    [refreshProxyPoolSnapshot]
  );

  const openStandaloneProxyPoolModal = useCallback(() => {
    setShieldPopoverOpen(false);
    setSettingsPopoverOpen(false);
    void refreshProxyPoolSnapshot();
    setProxyPoolModalOpen(true);
  }, [refreshProxyPoolSnapshot]);

  const closeModal = () => {
    setModalForm(null);
    setModalError(null);
    setModalProbeResult(null);
  };

  const handleSelectPresetCountry = (countryCode: string) => {
    if (!modalForm) {
      return;
    }
    const preset = getRegionPreset(countryCode);
    if (!preset) {
      return;
    }
    setModalForm((prev) => {
      if (!prev) {
        return prev;
      }
      const nextMockRegion = toMockRegionForCountry(countryCode);
      const shouldUpdateName =
        prev.mode === 'create' && !prev.nameTouched;
      const nextStartUrl =
        prev.proxyMode === 'chain' || prev.protocol !== 'mock'
          ? prev.startUrl && !prev.startUrl.toLowerCase().includes('whoami.cage.test')
            ? prev.startUrl
            : preset.defaultStartUrl || DEFAULT_NURTURE_START_URL
          : prev.startUrl || MOCK_INSPECT_URL;
      return {
        ...prev,
        countryCode: preset.countryCode,
        customCountryMode: false,
        customCountryName: '',
        regionAutoMatched: false,
        name:
          shouldUpdateName && prev.name.trim()
            ? `${preset.countryNameZh}主力号`
            : prev.name,
        timezone: preset.defaultTimezone,
        locale: preset.locale,
        acceptLanguage: preset.acceptLanguage,
        startUrl: nextStartUrl,
        mockRegion:
          prev.proxyMode === 'single' && prev.protocol === 'mock'
            ? nextMockRegion
            : prev.mockRegion
      };
    });
  };

  const handleToggleCustomRegionMode = () => {
    setModalForm((prev) => {
      if (!prev) {
        return prev;
      }
      if (prev.customCountryMode) {
        return prev;
      }
      const defaultCustomCode = getRegionPreset(prev.countryCode) ? 'CA' : prev.countryCode;
      const inferred = inferRegionDefaultsFromCountry(defaultCustomCode);
      return {
        ...prev,
        countryCode: inferred.countryCode,
        customCountryMode: true,
        customCountryName: inferred.countryNameZh,
        regionAutoMatched: false,
        timezone: inferred.timezone,
        locale: inferred.locale,
        acceptLanguage: inferred.acceptLanguage
      };
    });
  };

  const handleCustomCountryCodeChange = (rawInput: string) => {
    const cleaned = rawInput.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
    setModalForm((prev) => {
      if (!prev) {
        return prev;
      }
      if (cleaned.length !== 2) {
        return {
          ...prev,
          countryCode: cleaned,
          customCountryMode: true,
          regionAutoMatched: false
        };
      }
      const inferred = inferRegionDefaultsFromCountry(cleaned);
      return {
        ...prev,
        countryCode: inferred.countryCode,
        customCountryMode: true,
        customCountryName: inferred.countryNameZh,
        regionAutoMatched: false,
        timezone: inferred.timezone,
        locale: inferred.locale,
        acceptLanguage: inferred.acceptLanguage
      };
    });
  };

  const handlePatchProxyForm = useCallback((patch: Partial<ProxyFormFields>) => {
    setModalProbeResult(null);
    setModalError(null);
    setModalForm((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const applyCountryHintFromExitNode = useCallback(
    (prev: ProfileFormState, node: ProxyNodeSummary): Partial<ProfileFormState> => {
      if (prev.mode !== 'create' || prev.regionAutoMatched) {
        return {};
      }
      const code = (node.countryCodeHint ?? '').trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(code)) {
        return {};
      }
      const inferred = inferRegionDefaultsFromCountry(code);
      const shouldFillName = !prev.nameTouched || prev.name.trim().length === 0;
      const suggested = suggestCageNameForRegion(
        inferred.countryCode,
        inferred.isBuiltinPreset ? undefined : inferred.countryNameZh
      );
      return {
        countryCode: inferred.countryCode,
        customCountryMode: !inferred.isBuiltinPreset,
        customCountryName: inferred.isBuiltinPreset ? '' : inferred.countryNameZh,
        timezone: inferred.timezone,
        locale: inferred.locale,
        acceptLanguage: inferred.acceptLanguage,
        ...(shouldFillName ? { name: suggested } : {})
      };
    },
    []
  );

  const handleSelectPoolSingleExit = useCallback(
    (node: ProxyNodeSummary) => {
      setModalProbeResult(null);
      setModalError(null);
      setModalForm((prev) => {
        if (!prev) {
          return prev;
        }
        const regionPatch = applyCountryHintFromExitNode(prev, node);
        const nextStartUrl = prev.startUrl.toLowerCase().includes('whoami.cage.test')
          ? DEFAULT_NURTURE_START_URL
          : prev.startUrl;
        return {
          ...prev,
          ...regionPatch,
          proxyMode: 'single',
          exitSource: 'pool',
          exitNodeId: node.id,
          exitNodeName: node.name,
          exitNodeProtocol: node.type,
          startUrl: nextStartUrl
        };
      });
    },
    [applyCountryHintFromExitNode]
  );

  const handleSetPoolChainRelay = useCallback((node: ProxyNodeSummary) => {
    setModalProbeResult(null);
    setModalError(null);
    setModalForm((prev) => {
      if (!prev) {
        return prev;
      }
      let nextExitSource = prev.exitSource;
      let nextExitNodeId = prev.exitNodeId;
      if (nextExitSource === 'pool' && nextExitNodeId === node.id) {
        nextExitSource = 'manual';
        nextExitNodeId = '';
      }
      let nextProtocol = prev.protocol;
      let nextStartUrl = prev.startUrl;
      if (nextProtocol === 'mock') {
        nextProtocol = 'socks5';
        if (nextStartUrl.toLowerCase().includes('whoami.cage.test')) {
          nextStartUrl = DEFAULT_NURTURE_START_URL;
        }
      }
      return {
        ...prev,
        proxyUiTab: 'chain',
        proxyMode: 'chain',
        relaySource: 'pool',
        relayNodeId: node.id,
        relayNodeName: node.name,
        relayNodeProtocol: node.type,
        exitSource: nextExitSource,
        exitNodeId: nextExitNodeId,
        protocol: nextProtocol,
        startUrl: nextStartUrl
      };
    });
  }, []);

  const handleSetPoolChainExit = useCallback(
    (node: ProxyNodeSummary) => {
      setModalProbeResult(null);
      setModalError(null);
      setModalForm((prev) => {
        if (!prev) {
          return prev;
        }
        const regionPatch = applyCountryHintFromExitNode(prev, node);
        let nextRelaySource = prev.relaySource;
        let nextRelayNodeId = prev.relayNodeId;
        if (nextRelaySource === 'pool' && nextRelayNodeId === node.id) {
          const otherRelay = proxyPool.nodes.find((n) => n.id !== node.id);
          if (otherRelay) {
            nextRelayNodeId = otherRelay.id;
          } else {
            nextRelaySource = 'manual';
            nextRelayNodeId = '';
          }
        }
        let nextProtocol = prev.protocol;
        let nextStartUrl = prev.startUrl;
        if (nextProtocol === 'mock') {
          nextProtocol = 'socks5';
          if (nextStartUrl.toLowerCase().includes('whoami.cage.test')) {
            nextStartUrl = DEFAULT_NURTURE_START_URL;
          }
        }
        return {
          ...prev,
          ...regionPatch,
          proxyUiTab: 'chain',
          proxyMode: 'chain',
          exitSource: 'pool',
          exitNodeId: node.id,
          exitNodeName: node.name,
          exitNodeProtocol: node.type,
          relaySource: nextRelaySource,
          relayNodeId: nextRelayNodeId,
          protocol: nextProtocol,
          startUrl: nextStartUrl
        };
      });
    },
    [applyCountryHintFromExitNode, proxyPool.nodes]
  );

  const handleAutoDetectProxyNode = async () => {
    if (!modalForm) {
      return;
    }
    setModalError(null);
    setModalTesting(true);
    setModalProbeResult(null);
    try {
      const proxyInput = buildProxyInputFromForm(modalForm);
      const res = await window.gulugulu.testProxyPreflight({
        cageId: modalForm.editId,
        expectedCountry: 'AUTO',
        proxy: proxyInput
      });
      setModalProbeResult(res);
      if (res.ok && !res.blocked && res.actualCountry) {
        const inferred = inferRegionDefaultsFromCountry(res.actualCountry, res.timezone);
        setModalForm((prev) => {
          if (!prev) {
            return prev;
          }
          const suggestedName = suggestCageNameForRegion(
            inferred.countryCode,
            inferred.isBuiltinPreset ? undefined : inferred.countryNameZh,
            res.city
          );
          const shouldFillName =
            prev.mode === 'create' && (!prev.nameTouched || prev.name.trim().length === 0);
          return {
            ...prev,
            name: shouldFillName ? suggestedName : prev.name,
            countryCode: inferred.countryCode,
            customCountryMode: !inferred.isBuiltinPreset,
            customCountryName: inferred.isBuiltinPreset ? '' : inferred.countryNameZh,
            regionAutoMatched: true,
            timezone: inferred.timezone,
            locale: inferred.locale,
            acceptLanguage: inferred.acceptLanguage
          };
        });
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalTesting(false);
    }
  };

  const handlePickWorkspaceDirectory = async () => {
    if (!modalForm) {
      return;
    }
    setModalError(null);
    try {
      const picked = await window.gulugulu.pickWorkspaceDirectory();
      if (!picked) {
        return;
      }
      setModalForm((prev) => {
        if (!prev) {
          return prev;
        }
        if (prev.workspaceMounts.some((m) => m.hostPath === picked.hostPath)) {
          return prev;
        }
        const usedNames = new Set(prev.workspaceMounts.map((m) => m.name));
        let mountName = picked.suggestedName || 'project';
        let suffix = 2;
        while (usedNames.has(mountName)) {
          mountName = `${picked.suggestedName}-${suffix++}`.slice(0, 64);
        }
        const nextMount: WorkspaceMount = {
          id: `ws-${Date.now().toString(36)}-${prev.workspaceMounts.length + 1}`,
          name: mountName,
          hostPath: picked.hostPath,
          readOnly: false
        };
        return {
          ...prev,
          workspaceMounts: [...prev.workspaceMounts, nextMount]
        };
      });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpdateWorkspaceMountInModal = (
    mountId: string,
    patch: Partial<Pick<WorkspaceMount, 'name' | 'readOnly'>>
  ) => {
    setModalForm((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        workspaceMounts: prev.workspaceMounts.map((m) =>
          m.id === mountId ? { ...m, ...patch } : m
        )
      };
    });
  };

  const handleRemoveWorkspaceMountInModal = (mountId: string) => {
    setModalForm((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        workspaceMounts: prev.workspaceMounts.filter((m) => m.id !== mountId)
      };
    });
  };

  const handleSaveProfileModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalForm) {
      return;
    }
    setModalError(null);
    setModalSaving(true);
    try {
      const cleanCountryCode = modalForm.countryCode.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(cleanCountryCode)) {
        throw new Error('请输入有效的 2 位大写 ISO 国家/地区代码（例如 US、IN、CA、DE）');
      }
      const resolvedName =
        modalForm.name.trim() ||
        suggestCageNameForRegion(
          cleanCountryCode,
          modalForm.customCountryMode ? modalForm.customCountryName : undefined,
          modalProbeResult?.actualCountry === cleanCountryCode ? modalProbeResult?.city : null
        );
      const customCountryName =
        modalForm.customCountryMode && modalForm.customCountryName.trim()
          ? modalForm.customCountryName.trim()
          : undefined;
      const proxyInput = buildProxyInputFromForm(modalForm);
      const workspaceMountsInput = modalForm.workspaceMounts.map((m) => ({
        id: m.id,
        name: m.name.trim(),
        hostPath: m.hostPath,
        readOnly: m.readOnly
      }));
      if (modalForm.mode === 'create') {
        const created = await window.gulugulu.createProfile({
          name: resolvedName,
          countryCode: cleanCountryCode,
          ...(customCountryName ? { countryName: customCountryName } : {}),
          timezone: modalForm.timezone,
          locale: modalForm.locale,
          acceptLanguage: modalForm.acceptLanguage,
          startUrl: modalForm.startUrl,
          fingerprintSeed: modalForm.fingerprintSeed,
          fingerprintIsolationEnabled: modalForm.fingerprintIsolationEnabled,
          proxy: proxyInput,
          workspaceMounts: workspaceMountsInput
        });
        setModalForm(null);
        const switched = await window.gulugulu.switchCage(created.id);
        setState(switched.state);
      } else if (modalForm.editId) {
        const targetId = modalForm.editId;
        const existingCage = state?.cages[targetId];
        const existingProfile = existingCage?.profile;
        const existingMode: ProxyRoutingMode =
          existingProfile?.proxy.mode === 'chain' ? 'chain' : 'single';
        const existingExitSource: ProxyHopSource =
          existingProfile?.proxy.exitSource === 'pool' &&
          Boolean(existingProfile.proxy.exitNodeId)
            ? 'pool'
            : 'manual';
        const existingRelaySource: ProxyHopSource =
          existingMode === 'chain' &&
          existingProfile?.proxy.relaySource === 'pool' &&
          Boolean(existingProfile.proxy.relayNodeId)
            ? 'pool'
            : 'manual';

        const exitUnchanged =
          existingProfile !== undefined &&
          modalForm.proxyMode === existingMode &&
          modalForm.exitSource === existingExitSource &&
          (modalForm.exitSource === 'pool'
            ? modalForm.exitNodeId.trim() ===
              (existingProfile.proxy.exitNodeId ?? '').trim()
            : modalForm.protocol === existingProfile.proxy.protocol &&
              (modalForm.proxyMode === 'single' && modalForm.protocol === 'mock'
                ? modalForm.mockRegion === existingProfile.proxy.host.toLowerCase()
                : modalForm.host.trim() === existingProfile.proxy.host &&
                  Number(modalForm.port.trim()) === existingProfile.proxy.port &&
                  (modalForm.username.trim() || undefined) ===
                    existingProfile.proxy.username &&
                  modalForm.password.length === 0 &&
                  !modalForm.clearSavedPassword));

        const relayUnchanged =
          modalForm.proxyMode === 'single'
            ? existingMode === 'single'
            : existingMode === 'chain' &&
              modalForm.relaySource === existingRelaySource &&
              (modalForm.relaySource === 'pool'
                ? modalForm.relayNodeId.trim() ===
                  (existingProfile?.proxy.relayNodeId ?? '').trim()
                : Boolean(
                    existingProfile?.proxy.relay &&
                      modalForm.relayProtocol ===
                        existingProfile.proxy.relay.protocol &&
                      modalForm.relayHost.trim() ===
                        existingProfile.proxy.relay.host &&
                      Number(modalForm.relayPort.trim()) ===
                        existingProfile.proxy.relay.port &&
                      (modalForm.relayUsername.trim() || undefined) ===
                        existingProfile.proxy.relay.username &&
                      modalForm.relayPassword.length === 0 &&
                      !modalForm.clearSavedRelayPassword
                  ));
        const proxyUnchanged = exitUnchanged && relayUnchanged;

        const nextMountIds = new Set(workspaceMountsInput.map((m) => m.id));
        const removedMountIds = (existingProfile?.workspaceMounts ?? [])
          .filter((m) => !nextMountIds.has(m.id))
          .map((m) => m.id);

        const applyEditProfileUpdate = async () => {
          setModalSaving(true);
          try {
            await window.gulugulu.updateProfile({
              id: targetId,
              name: resolvedName,
              countryCode: cleanCountryCode,
              countryName: customCountryName ?? '',
              timezone: modalForm.timezone,
              locale: modalForm.locale,
              acceptLanguage: modalForm.acceptLanguage,
              startUrl: modalForm.startUrl,
              fingerprintSeed: modalForm.fingerprintSeed,
              fingerprintIsolationEnabled: modalForm.fingerprintIsolationEnabled,
              ...(proxyUnchanged ? {} : { proxy: proxyInput }),
              workspaceMounts: workspaceMountsInput
            });
            setModalForm(null);
            if (
              proxyUnchanged &&
              existingCage?.networkHealth?.state &&
              existingCage.networkHealth.state !== 'healthy'
            ) {
              const recon = await window.gulugulu.reconnectCage({
                cageId: targetId,
                reloadActiveTab: reloadOnReconnect
              });
              setState(recon.state);
            } else {
              const refreshed = await window.gulugulu.getInitialState();
              setState(refreshed);
            }
          } catch (innerErr) {
            setModalError(
              innerErr instanceof Error ? innerErr.message : String(innerErr)
            );
          } finally {
            setModalSaving(false);
          }
        };

        if (removedMountIds.length > 0) {
          const removedDirty =
            editorPanelRef.current?.listDirtyDrafts({
              cageId: targetId,
              mountIds: removedMountIds
            }) ?? [];
          if (removedDirty.length > 0) {
            setModalSaving(false);
            await runActionWithUnsavedDraftGuard({
              kind: 'unmount-dir',
              filter: { cageId: targetId, mountIds: removedMountIds },
              title: '移除挂载项目目录前检测到未保存草稿',
              descriptionPrefix: `保存笼子「${resolvedName}」配置将卸载已修改的项目目录，`,
              onProceed: applyEditProfileUpdate
            });
            return;
          }
        }

        await applyEditProfileUpdate();
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalSaving(false);
    }
  };

  const performDeleteCageConfirmed = useCallback(
    async (cageId: CageId, fromEditModal = false) => {
      setDeleteCageBusy(true);
      try {
        await window.gulugulu.deleteProfile(cageId);
        setDeleteCageConfirmState(null);
        if (fromEditModal) {
          setModalForm(null);
        }
        const refreshed = await window.gulugulu.getInitialState();
        setState(refreshed);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setDeleteCageConfirmState({
          cageId,
          fromEditModal,
          errorMessage: errMsg
        });
      } finally {
        setDeleteCageBusy(false);
      }
    },
    []
  );

  const requestDeleteCageConfirmation = useCallback(
    (cageId: CageId, fromEditModal = false) => {
      setShieldPopoverOpen(false);
      setSettingsPopoverOpen(false);
      setDeleteCageConfirmState({
        cageId,
        fromEditModal,
        errorMessage: null
      });
    },
    []
  );

  const handleConfirmDeleteCageModal = async () => {
    if (!deleteCageConfirmState || deleteCageBusy) {
      return;
    }
    const { cageId, fromEditModal } = deleteCageConfirmState;
    const cageSnap = stateRef.current?.cages[cageId];
    const cageLabel = cageSnap
      ? `${cageSnap.profile.flag} ${stripLeadingFlagEmoji(cageSnap.profile.name)}`
      : cageId;
    setDeleteCageConfirmState((prev) =>
      prev ? { ...prev, errorMessage: null } : null
    );

    const dirtyForCage =
      editorPanelRef.current?.listDirtyDrafts({ cageId }) ?? [];
    if (dirtyForCage.length === 0) {
      await performDeleteCageConfirmed(cageId, fromEditModal);
      return;
    }

    setDeleteCageConfirmState(null);
    await runActionWithUnsavedDraftGuard({
      kind: 'delete-cage',
      filter: { cageId },
      title: `删除笼子「${cageLabel}」前检测到未保存草稿`,
      descriptionPrefix: `彻底删除笼子「${cageLabel}」前，`,
      onProceed: async () => {
        await performDeleteCageConfirmed(cageId, fromEditModal);
      }
    });
  };

  const handleUnsavedGuardSaveAllAndContinue = async () => {
    if (!unsavedGuardState || unsavedGuardState.busy) {
      return;
    }
    const current = unsavedGuardState;
    setUnsavedGuardState((prev) =>
      prev ? { ...prev, busy: true, errorMessage: null } : null
    );
    const res = await editorPanelRef.current?.saveDirtyDrafts(current.filter);
    if (!res || !res.ok) {
      const refreshedDrafts =
        editorPanelRef.current?.listDirtyDrafts(current.filter) ?? current.drafts;
      const detail =
        res && res.failedItems.length > 0
          ? res.failedItems
              .map((f) => `${f.relativePath}（${f.reason}）`)
              .join('；')
          : '保存未成功';
      const actionVerb =
        current.kind === 'quit-app'
          ? '退出应用'
          : current.kind === 'install-update'
            ? '安装更新并重启'
            : current.kind === 'unmount-dir'
              ? '卸载项目目录'
              : '删除笼子';
      setUnsavedGuardState((prev) =>
        prev
          ? {
              ...prev,
              busy: false,
              drafts: refreshedDrafts.length > 0 ? refreshedDrafts : prev.drafts,
              errorMessage: `部分草稿保存失败，已中止${actionVerb}并保留在原处：${detail}`
            }
          : null
      );
      return;
    }

    setUnsavedGuardState(null);
    if (
      (current.kind === 'quit-app' || current.kind === 'install-update') &&
      current.quitRequestId
    ) {
      if (cancelledQuitRequestIdsRef.current.has(current.quitRequestId)) {
        editorPanelRef.current?.setQuitLocked(false, current.quitRequestId);
        return;
      }
      if (current.lockEditorOnProceed) {
        editorPanelRef.current?.setQuitLocked(true, current.quitRequestId);
      }
      window.gulugulu.respondUnsavedBeforeQuit({
        requestId: current.quitRequestId,
        decision: 'proceed',
        reason: 'saved_all'
      });
      return;
    }
    await current.onProceed?.();
  };

  const handleUnsavedGuardDiscardAndContinue = async () => {
    if (!unsavedGuardState || unsavedGuardState.busy) {
      return;
    }
    const current = unsavedGuardState;
    editorPanelRef.current?.discardDirtyDrafts(current.filter);
    setUnsavedGuardState(null);
    if (
      (current.kind === 'quit-app' || current.kind === 'install-update') &&
      current.quitRequestId
    ) {
      if (cancelledQuitRequestIdsRef.current.has(current.quitRequestId)) {
        editorPanelRef.current?.setQuitLocked(false, current.quitRequestId);
        return;
      }
      if (current.lockEditorOnProceed) {
        editorPanelRef.current?.setQuitLocked(true, current.quitRequestId);
      }
      window.gulugulu.respondUnsavedBeforeQuit({
        requestId: current.quitRequestId,
        decision: 'proceed',
        reason: 'discarded_all'
      });
      return;
    }
    await current.onProceed?.();
  };

  const handleUnsavedGuardCancel = () => {
    if (!unsavedGuardState || unsavedGuardState.busy) {
      return;
    }
    const current = unsavedGuardState;
    setUnsavedGuardState(null);
    if (
      (current.kind === 'quit-app' || current.kind === 'install-update') &&
      current.quitRequestId
    ) {
      cancelledQuitRequestIdsRef.current.add(current.quitRequestId);
      editorPanelRef.current?.setQuitLocked(false, current.quitRequestId);
      window.gulugulu.respondUnsavedBeforeQuit({
        requestId: current.quitRequestId,
        decision: 'cancel',
        reason: 'user_cancelled'
      });
    }
  };

  const handleDeleteProfileInModal = () => {
    if (!modalForm || modalForm.mode !== 'edit' || !modalForm.editId) {
      return;
    }
    setModalError(null);
    requestDeleteCageConfirmation(modalForm.editId, true);
  };

  const handleCageSwitch = async (cageId: CageId) => {
    setShieldPopoverOpen(false);
    setSettingsPopoverOpen(false);
    const targetSnap = stateRef.current?.cages[cageId];
    const needsActivation = Boolean(
      targetSnap && (targetSnap.preflightStatus === 'idle' || targetSnap.hibernated)
    );
    if (needsActivation) {
      startVisualizerCeremony(cageId, { awaitingFreshBackendCheck: true });
    }
    try {
      const res = await window.gulugulu.switchCage(cageId);
      if (needsActivation) {
        releaseAwaitingBackendCheck(cageId);
      }
      setState(res.state);
    } catch (err) {
      if (needsActivation) {
        releaseAwaitingBackendCheck(cageId);
      }
      throw err;
    }
  };

  const handleRetryPreflight = useCallback(
    async (cageId: CageId) => {
      setRetryingCageId(cageId);
      startVisualizerCeremony(cageId, { awaitingFreshBackendCheck: true });
      try {
        const res = await window.gulugulu.retryPreflight(cageId);
        releaseAwaitingBackendCheck(cageId);
        setState(res.state);
      } catch (err) {
        releaseAwaitingBackendCheck(cageId);
        throw err;
      } finally {
        setRetryingCageId(null);
      }
    },
    [releaseAwaitingBackendCheck, startVisualizerCeremony]
  );

  const handleHotReconnect = useCallback(
    async (cageId: CageId, forceReloadTab?: boolean) => {
      setReconnectingCageId(cageId);
      try {
        const res = await window.gulugulu.reconnectCage({
          cageId,
          reloadActiveTab: forceReloadTab ?? reloadOnReconnect
        });
        setState(res.state);
      } finally {
        setReconnectingCageId(null);
      }
    },
    [reloadOnReconnect]
  );

  const handleHibernateToggle = useCallback(
    async (cage: CageStateSnapshot) => {
      if (cage.hibernated) {
        startVisualizerCeremony(cage.id, { awaitingFreshBackendCheck: true });
        try {
          const next = await window.gulugulu.wakeCage(cage.id);
          releaseAwaitingBackendCheck(cage.id);
          setState(next);
        } catch (err) {
          releaseAwaitingBackendCheck(cage.id);
          throw err;
        }
      } else if (cage.preflightStatus === 'passed') {
        onlineVisitedCagesRef.current.delete(cage.id);
        const next = await window.gulugulu.hibernateCage(cage.id);
        setState(next);
      }
    },
    [releaseAwaitingBackendCheck, startVisualizerCeremony]
  );

  const handleCageContextMenu = useCallback(
    async (e: React.MouseEvent, cage: CageStateSnapshot) => {
      e.preventDefault();
      e.stopPropagation();
      const action: CageContextAction | null = await window.gulugulu.showCageContextMenu(cage.id);
      if (!action) {
        return;
      }
      if (action === 'open-terminal') {
        if (state?.activeCageId !== cage.id) {
          const switched = await window.gulugulu.switchCage(cage.id);
          setState(switched.state);
        }
        openTerminalWithAction(cage.id, 'ensure-bash', 'bash');
      } else if (
        action === 'launch-agy' ||
        action === 'launch-claude' ||
        action === 'launch-codex'
      ) {
        const cliPreset: TerminalTabPreset =
          action === 'launch-claude'
            ? 'claude'
            : action === 'launch-codex'
              ? 'codex'
              : 'agy';
        if (state?.activeCageId !== cage.id) {
          const switched = await window.gulugulu.switchCage(cage.id);
          setState(switched.state);
        }
        openTerminalWithAction(cage.id, 'new-tab', cliPreset);
      } else if (action === 'sync-backup') {
        setSettingsPopoverOpen(false);
        setShieldPopoverOpen(false);
        setSyncModalFocusCageId(cage.id);
        setSyncModalOpen(true);
      } else if (action === 'edit') {
        openEditModal(cage.profile);
      } else if (action === 'retry-preflight') {
        await handleRetryPreflight(cage.id);
      } else if (action === 'hibernate') {
        const next = await window.gulugulu.hibernateCage(cage.id);
        setState(next);
      } else if (action === 'wake') {
        const next = await window.gulugulu.wakeCage(cage.id);
        setState(next);
      } else if (action === 'toggle-kill-switch') {
        const next = await window.gulugulu.setKillSwitch(
          cage.id,
          !cage.manualKillSwitchEngaged
        );
        setState(next);
      } else if (action === 'delete') {
        requestDeleteCageConfirmation(cage.id, false);
      }
    },
    [
      openEditModal,
      handleRetryPreflight,
      requestDeleteCageConfirmation,
      state?.activeCageId,
      openTerminalWithAction
    ]
  );

  const handleRefreshLatency = async () => {
    if (!activeCage || refreshingLatency) {
      return;
    }
    setRefreshingLatency(true);
    try {
      const res = await window.gulugulu.refreshLatency(activeCage.id);
      setState(res.state);
    } finally {
      setRefreshingLatency(false);
    }
  };

  const handleAddressSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addressInput.trim() || !activeCage) {
      return;
    }
    addressInputRef.current?.blur();
    const next = await window.gulugulu.navigate(addressInput);
    setState(next);
  };

  const handleBookmarkClick = async (url: string, openInNewTab: boolean) => {
    if (!activeCage) {
      return;
    }
    if (openInNewTab) {
      const next = await window.gulugulu.createTab(url);
      setState(next);
    } else {
      const next = await window.gulugulu.navigate(url);
      setState(next);
    }
  };

  const handleFindChange = (query: string) => {
    setFindQuery(query);
    void window.gulugulu.findInPage(query, true, false);
  };

  const handleCloseFind = () => {
    setFindVisible(false);
    setFindQuery('');
    void window.gulugulu.closeFindInPage();
  };

  const presets = state?.regionPresets?.length ? state.regionPresets : REGION_PRESETS;
  const activeInferredMeta = modalForm
    ? inferRegionDefaultsFromCountry(modalForm.countryCode, modalForm.timezone)
    : undefined;
  const poolNodeMap = useMemo(
    () => new Map(proxyPool.nodes.map((n) => [n.id, n])),
    [proxyPool.nodes]
  );

  const cageIds = state?.cageOrder ?? [];
  const isBrowserActive =
    activeCage?.preflightStatus === 'passed' && !activeCage.hibernated;
  const isActiveCageMock = activeCage
    ? activeCage.profile.proxy.exitSource === 'pool' ||
      activeCage.profile.proxy.mode === 'chain'
      ? false
      : typeof activeCage.lastPreflight?.isMock === 'boolean'
        ? activeCage.lastPreflight.isMock
        : activeCage.profile.proxy.protocol === 'mock'
    : !state?.liveMode;
  const activeModeBadgeLabel = !isActiveCageMock
    ? activeCage
      ? `LIVE PROXY · ${
          activeCage.profile.proxy.mode === 'chain'
            ? 'CHAIN'
            : activeCage.profile.proxy.exitSource === 'pool'
              ? formatShortProtocolCode(
                  (activeCage.profile.proxy.exitNodeId
                    ? poolNodeMap.get(activeCage.profile.proxy.exitNodeId)?.type
                    : undefined) || activeCage.profile.proxy.exitNodeProtocol
                )
              : formatShortProtocolCode(activeCage.profile.proxy.protocol)
        }`
      : 'LIVE PROXY'
    : 'OFFLINE MOCK';

  const rawExitIp = activeCage?.lastPreflight?.exitIp ?? null;
  const displayExitIp = useMemo(() => maskIpAddress(rawExitIp, ipMasked), [rawExitIp, ipMasked]);
  const targetClockText = useMemo(
    () =>
      activeCage
        ? formatTargetTimezoneClock(activeCage.profile.timezone, clockNowMs)
        : 'UTC --:--:--',
    [activeCage?.profile.timezone, clockNowMs]
  );

  const mem = state?.memoryFootprint ?? null;
  const memShortText = formatMemoryShort(mem);
  const memTooltip = formatMemoryTooltip(mem);
  const engineBaseMB = mem
    ? mem.daemonPhysFootprintMB + mem.vmServicePhysFootprintMB
    : null;

  const onlineCageCount = cageIds.filter((id) => {
    const c = state?.cages[id];
    const h = c?.networkHealth?.state ?? 'healthy';
    return (
      c &&
      c.preflightStatus === 'passed' &&
      !c.hibernated &&
      !c.killSwitchEngaged &&
      h === 'healthy'
    );
  }).length;

  const activeHealthState = activeCage?.networkHealth?.state ?? 'healthy';
  const isActiveRuntimeAlert =
    Boolean(activeCage) &&
    activeCage!.preflightStatus === 'passed' &&
    activeHealthState !== 'healthy';
  const isActiveReconnecting =
    Boolean(activeCage) &&
    (reconnectingCageId === activeCage!.id ||
      Boolean(activeCage!.networkHealth?.reconnecting) ||
      activeHealthState === 'sleep_guard_revalidating');

  const handleOnboardingPoolChange = useCallback((nextPool: ProxyPoolSnapshot) => {
    setProxyPool(nextPool);
    setProxyPoolLoaded(true);
  }, []);

  const handleOnboardingToggleTheme = useCallback(() => {
    setThemePreference(theme === 'dark' ? 'light' : 'dark');
  }, [theme]);

  const handleOnboardingCompleted = useCallback(
    (nextState: WorkbenchStateSnapshot) => {
      setOnboardingProgress(null);
      setState(nextState);
      void refreshProxyPoolSnapshot();
    },
    [refreshProxyPoolSnapshot]
  );

  if (isOnboardingActive && state?.onboarding) {
    return (
      <OnboardingWizard
        onboarding={state.onboarding}
        progress={onboardingProgress ?? state.onboarding.progress}
        liveMode={state.liveMode}
        theme={theme}
        pool={proxyPool}
        poolLoaded={proxyPoolLoaded}
        onPoolChange={handleOnboardingPoolChange}
        onToggleTheme={handleOnboardingToggleTheme}
        onCompleted={handleOnboardingCompleted}
      />
    );
  }

  return (
    <div className="workbench-shell" data-testid="workbench-shell">
      <div className={`workbench-layout ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {/* =====================================================================
          1. Left Multi-Account Cages Sidebar (Arc / Linear Minimalist Rail)
         ===================================================================== */}
      {!sidebarCollapsed && (
        <aside className="workbench-sidebar" data-testid="workbench-sidebar">
          <div className="sidebar-traffic-header">
            <div className="sidebar-brand">
              <span className="brand-wordmark">
                Gulugulu<span className="brand-wordmark-sub">Cage</span>
              </span>
            </div>
            <button
              type="button"
              data-testid="sidebar-toggle-btn"
              className="icon-ghost-btn"
              onClick={() => setSidebarCollapsed(true)}
              title="收起账号笼子侧边栏 (⌘B)"
              aria-label="收起侧边栏"
            >
              <IconSidebarLeft size={14.5} />
            </button>
          </div>

          <div className="sidebar-section-bar">
            <span className="sidebar-section-title">账号笼子</span>
            <span
              className="sidebar-section-count"
              data-testid="sidebar-online-cage-count"
              title="当前在线锁区笼子数（不含已休眠笼子） / 总配置数"
            >
              {onlineCageCount} / {cageIds.length}
            </span>
          </div>

          <div className="sidebar-cage-list" role="tablist" aria-label="Google Account Cages">
            {cageIds.map((cid, index) => {
              const cage = state?.cages[cid];
              if (!cage) {
                return null;
              }
              const isActive = state?.activeCageId === cid;
              const statusVis = resolveCageStatusVisual(cage);
              const shortcutNum = index < 9 ? `⌘${index + 1}` : null;

              return (
                <div
                  key={cid}
                  role="tab"
                  tabIndex={0}
                  aria-selected={isActive}
                  data-testid={`cage-switch-${cid}`}
                  className={`sidebar-cage-card ${isActive ? 'active' : ''} status-${statusVis.dotClass}`}
                  onClick={() => void handleCageSwitch(cid)}
                  onContextMenu={(e) => void handleCageContextMenu(e, cage)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void handleCageSwitch(cid);
                    }
                  }}
                  title={`${cage.profile.flag} ${stripLeadingFlagEmoji(cage.profile.name)} (${cage.profile.countryCode}) · ${statusVis.shortLabel}\n分区: ${cage.partition}\n代理: ${cage.profile.redactedProxyUrl}\n右键打开更多操作`}
                >
                  <div className="cage-card-top">
                    <span className={`cage-dot ${statusVis.dotClass}`} />
                    <span className="cage-card-flag">{cage.profile.flag}</span>
                    <span className="cage-card-name">{stripLeadingFlagEmoji(cage.profile.name)}</span>
                    <span className="cage-country-code mono-text">
                      {cage.profile.countryCode}
                    </span>
                    {shortcutNum && (
                      <span className="cage-card-shortcut mono-text">{shortcutNum}</span>
                    )}

                    <div
                      className="cage-card-quick-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        data-testid={`cage-hibernate-${cid}`}
                        className="card-mini-btn"
                        disabled={
                          !(cage.preflightStatus === 'passed' || cage.hibernated)
                        }
                        onClick={() => void handleHibernateToggle(cage)}
                        title={
                          cage.hibernated
                            ? '唤醒并恢复该笼浏览器视图'
                            : cage.preflightStatus === 'passed'
                              ? '休眠释放该笼浏览器视图（省内存，保留登录态）'
                              : '笼子激活在线后可休眠省内存'
                        }
                        aria-label={cage.hibernated ? '唤醒笼子' : '休眠笼子'}
                      >
                        {cage.hibernated ? <IconSun size={12} /> : <IconMoon size={12} />}
                      </button>
                      <button
                        type="button"
                        data-testid={`cage-edit-${cid}`}
                        className="card-mini-btn"
                        onClick={() => openEditModal(cage.profile)}
                        title="编辑此笼子代理节点、锁区与目录挂载配置"
                        aria-label="笼子设置"
                      >
                        <IconSettings size={12} />
                      </button>
                    </div>
                  </div>

                  <div className="cage-card-subline">
                    <span className="cage-status-text">{statusVis.shortLabel}</span>
                    <span
                      className="cage-proto-quiet mono-text"
                      data-testid={`cage-proto-badge-${cid}`}
                      title={cage.profile.redactedProxyUrl}
                    >
                      {formatSidebarProxyBadge(cage.profile.proxy, poolNodeMap)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="sidebar-footer" data-testid="sidebar-footer">
            <button
              type="button"
              data-testid="new-cage-btn"
              className="new-cage-primary-btn"
              onClick={openCreateModal}
              title="新建 Google 账号锁区笼子（国家预设模板 + Keychain 账密托管）"
            >
              <IconPlus size={12} />
              <span>新建谷歌笼子</span>
            </button>
          </div>
        </aside>
      )}

      {/* =====================================================================
          Right Main Column: Single-Line Unified macOS Topbar + Stage + Statusbar
         ===================================================================== */}
      <div className="workbench-main-col">
        <header
          className={`workbench-topbar ${sidebarCollapsed ? 'with-traffic-padding' : ''}`}
          data-testid="workbench-topbar"
        >
          {/* Left: Sidebar Toggle (when collapsed) + Unified Region Lock Shield Trigger */}
          <div className="topbar-left" data-testid="hud-row">
            {sidebarCollapsed && (
              <button
                type="button"
                data-testid="sidebar-expand-btn"
                className="icon-ghost-btn"
                onClick={() => setSidebarCollapsed(false)}
                title="展开账号笼子侧边栏 (⌘B)"
                aria-label="展开侧边栏"
              >
                <IconSidebarLeft size={14.5} />
              </button>
            )}

            {activeCage ? (
              <button
                type="button"
                data-testid="region-lock-hud"
                aria-expanded={shieldPopoverOpen}
                onClick={() => {
                  setSettingsPopoverOpen(false);
                  setShieldPopoverOpen((prev) => !prev);
                }}
                className={`hud-shield-pill ${
                  activeCage.preflightStatus === 'blocked' ||
                  activeHealthState === 'proxy_dropped' ||
                  activeHealthState === 'region_drift' ||
                  activeHealthState === 'sleep_guard_blocked'
                    ? 'danger'
                    : activeCage.preflightStatus === 'checking' ||
                        activeHealthState === 'sleep_guard_revalidating'
                      ? 'checking'
                      : activeCage.manualKillSwitchEngaged || activeCage.killSwitchEngaged
                        ? 'cut'
                        : activeCage.hibernated
                          ? 'hibernated'
                          : activeCage.preflightStatus === 'passed'
                            ? 'locked'
                            : 'idle'
                } ${shieldPopoverOpen ? 'popover-active' : ''}`}
                title={`点击展开实时六维锁区态势面板\n隔离分区: ${activeCage.partition} · 代理: ${activeCage.profile.redactedProxyUrl}`}
              >
                <span className="shield-status-dot" />
                {activeCage.preflightStatus === 'blocked' ||
                activeHealthState === 'proxy_dropped' ||
                activeHealthState === 'region_drift' ||
                activeHealthState === 'sleep_guard_blocked' ? (
                  <IconShieldAlert size={13.5} />
                ) : (
                  <IconShield size={13.5} />
                )}

                {activeCage.preflightStatus === 'blocked' ? (
                  <>
                    <span>锁区熔断</span>
                    <span className="hud-sep">·</span>
                    <span className="mono-text">
                      {activeCage.lastPreflight?.code ?? 'BLOCKED'}
                    </span>
                  </>
                ) : activeHealthState === 'proxy_dropped' ? (
                  <span>代理掉线 · 已断流保护</span>
                ) : activeHealthState === 'region_drift' ? (
                  <>
                    <span>出口国漂移 · 已拦截</span>
                    {activeCage.lastPreflight?.actualCountry && (
                      <>
                        <span className="hud-sep">·</span>
                        <span>{activeCage.lastPreflight.actualCountry}</span>
                      </>
                    )}
                  </>
                ) : activeHealthState === 'sleep_guard_revalidating' ? (
                  <span>唤醒复检中 · 0 泄漏锁定</span>
                ) : activeHealthState === 'sleep_guard_blocked' ? (
                  <span>唤醒未恢复 · 已断流保护</span>
                ) : activeCage.preflightStatus === 'checking' ? (
                  <span>锁区预检中…</span>
                ) : activeCage.manualKillSwitchEngaged || activeCage.killSwitchEngaged ? (
                  <>
                    <span>物理断流</span>
                    <span className="hud-sep">·</span>
                    <span>0 直连回退</span>
                  </>
                ) : activeCage.hibernated ? (
                  <>
                    <span>
                      {activeCage.profile.flag} {activeCage.profile.countryName}
                    </span>
                    <span className="hud-sep">·</span>
                    <span>视图已休眠</span>
                  </>
                ) : activeCage.preflightStatus === 'passed' ? (
                  <span className="hud-shield-label">
                    {activeCage.profile.flag} {activeCage.profile.countryName} Locked
                  </span>
                ) : (
                  <span className="hud-shield-label">
                    {activeCage.profile.flag} {activeCage.profile.countryName} 待激活
                  </span>
                )}
                <span className="shield-chevron" aria-hidden="true">
                  <IconChevronDown size={9} />
                </span>
              </button>
            ) : (
              <span className="hud-empty-title">Gulugulu Cage · 请新建或选择账号笼子</span>
            )}
          </div>

          {/* Center: Connected 3-State Workspace Segmented Control */}
          <div className="topbar-center">
            <div
              className="layout-segmented-control"
              role="tablist"
              aria-label="Workspace Layout Mode"
              data-testid="layout-mode-segmented"
            >
              <button
                type="button"
                role="tab"
                aria-selected={layout.layoutMode === 'web'}
                data-testid="layout-mode-web"
                className={`layout-seg-btn ${layout.layoutMode === 'web' ? 'active' : ''}`}
                onClick={() => void switchLayoutMode('web')}
                title="网页全屏 · 120fps 原生锁区浏览器铺满主区域 (⌘⇧1)"
              >
                <IconGlobe size={13} />
                <span>网页全屏</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={layout.layoutMode === 'split'}
                data-testid="layout-mode-split"
                className={`layout-seg-btn ${layout.layoutMode === 'split' ? 'active' : ''}`}
                onClick={() => void switchLayoutMode('split')}
                title="分屏工作台 · 左文件树 + 中代码与终端 + 右 120fps 锁区浏览器 (⌘⇧2)"
              >
                <IconSplitWorkspace size={13} />
                <span>分屏</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={layout.layoutMode === 'code'}
                data-testid="layout-mode-code"
                className={`layout-seg-btn ${layout.layoutMode === 'code' ? 'active' : ''}`}
                onClick={() => void switchLayoutMode('code')}
                title="纯代码开发 · 安全摘除右侧浏览器并保留会话，专注代码与 agy (⌘⇧3)"
              >
                <IconCodeTerminal size={13} />
                <span>纯代码</span>
              </button>
            </div>
          </div>

          {/* Right: Minimal High-Value Controls (Pane Toggles + Kill Switch + Settings) */}
          <div className="topbar-right">
            {isCodeWorkspaceVisible && (
              <div className="topbar-pane-toggles">
                <button
                  type="button"
                  data-testid="toggle-filetree-btn"
                  className={`topbar-icon-toggle ${layout.fileTreeVisible ? 'active' : ''}`}
                  onClick={() =>
                    void commitLayoutPatch({ fileTreeVisible: !layout.fileTreeVisible })
                  }
                  title={
                    layout.fileTreeVisible ? '收起项目文件树面板' : '展开项目文件树面板'
                  }
                  aria-label="切换项目文件树面板"
                >
                  <IconFileTree size={14} />
                </button>

                <button
                  type="button"
                  data-testid="toggle-editor-btn"
                  className={`topbar-icon-toggle ${layout.editorVisible ? 'active' : ''}`}
                  onClick={() =>
                    void commitLayoutPatch({ editorVisible: !layout.editorVisible })
                  }
                  title={
                    layout.editorVisible
                      ? isCodeHorizontal
                        ? '收起代码编辑器面板（让终端占满横向空间）'
                        : '收起代码编辑器面板（让终端占满纵高）'
                      : '展开代码编辑器面板'
                  }
                  aria-label="切换代码编辑器面板"
                >
                  <IconEditorPane size={14} />
                </button>
              </div>
            )}

            {activeCage && activeCage.preflightStatus === 'passed' && (
              <button
                type="button"
                data-testid="hud-kill-switch-btn"
                className={`hud-ks-btn ${activeCage.manualKillSwitchEngaged ? 'engaged' : ''}`}
                onClick={() =>
                  void window.gulugulu
                    .setKillSwitch(activeCage.id, !activeCage.manualKillSwitchEngaged)
                    .then(setState)
                }
                title="物理级手动 Kill Switch：一键切断或恢复当前笼子代理网关与全部活跃连接（0 直连回退）"
              >
                <IconKillSwitch size={12.5} />
                <span>{activeCage.manualKillSwitchEngaged ? '恢复联网' : 'Kill Switch'}</span>
              </button>
            )}

            <button
              type="button"
              data-testid="workbench-settings-btn"
              aria-expanded={settingsPopoverOpen}
              className={`topbar-icon-toggle ${settingsPopoverOpen ? 'active' : ''}`}
              onClick={() => {
                setShieldPopoverOpen(false);
                setSettingsPopoverOpen((prev) => {
                  const nextOpen = !prev;
                  if (
                    nextOpen &&
                    (updaterState?.appUpdateAvailable ||
                      updaterState?.engineUpdateAvailable)
                  ) {
                    setFocusUpdaterTick((n) => n + 1);
                  }
                  return nextOpen;
                });
              }}
              title={
                updaterState?.appUpdateAvailable && updaterState.remoteAppVersion
                  ? `发现新版本 v${updaterState.remoteAppVersion}`
                  : updaterState?.engineUpdateAvailable && updaterState.remoteEngineVersion
                    ? `发现新版本 v${updaterState.remoteEngineVersion}（无头引擎底座）`
                    : '全局工作台设置'
              }
              aria-label="全局工作台设置"
            >
              <IconSettings size={14.5} />
              {(updaterState?.appUpdateAvailable ||
                updaterState?.engineUpdateAvailable) && (
                <span
                  className="topbar-update-dot"
                  data-testid="topbar-update-dot"
                  aria-hidden="true"
                />
              )}
            </button>
            <button
              type="button"
              data-testid="toggle-terminal-btn"
              className="sr-only-compat"
              disabled={!activeCage}
              onClick={() => handleToggleTerminalPanel()}
              tabIndex={-1}
              aria-hidden="true"
            />
          </div>
        </header>

        {/* Zero-Occlusion Popovers (WebContentsView cleanly yields via setModalOpen while open) */}
        <ShieldPosturePopover
          open={shieldPopoverOpen}
          cage={activeCage}
          chromeVersion={state?.chromeVersion ?? '136'}
          ipMasked={ipMasked}
          displayExitIp={displayExitIp}
          isMockMode={isActiveCageMock}
          modeBadgeLabel={activeModeBadgeLabel}
          retrying={Boolean(activeCage && retryingCageId === activeCage.id)}
          onClose={() => setShieldPopoverOpen(false)}
          onToggleIpMask={() => setIpMasked((prev) => !prev)}
          onRerunPreflight={() => {
            if (activeCage) {
              void handleRetryPreflight(activeCage.id);
            }
          }}
          onToggleKillSwitch={() => {
            if (activeCage) {
              void window.gulugulu
                .setKillSwitch(activeCage.id, !activeCage.manualKillSwitchEngaged)
                .then(setState);
            }
          }}
          onEditCage={() => {
            if (activeCage) {
              openEditModal(activeCage.profile);
            }
          }}
        />

        <WorkbenchSettingsPopover
          open={settingsPopoverOpen}
          themePreference={themePreference}
          layout={layout}
          state={state}
          updater={updaterState}
          focusUpdaterTick={focusUpdaterTick}
          bookmarks={state?.bookmarks ?? PRESET_BOOKMARKS}
          poolNodeCount={proxyPool.totalNodes}
          syncStatus={syncStatusSnapshot}
          engineBaseMB={engineBaseMB}
          memShortText={memShortText}
          onClose={() => setSettingsPopoverOpen(false)}
          onSetThemePreference={(next) => setThemePreference(next)}
          onToggleTheme={() =>
            setThemePreference(theme === 'dark' ? 'light' : 'dark')
          }
          onUpdateLayout={(patch) => void commitLayoutPatch(patch)}
          onSaveBookmarks={async (next: BookmarkPreset[]) => {
            const updated = await window.gulugulu.saveBookmarks(next);
            setState(updated);
          }}
          onResetBookmarks={async () => {
            const updated = await window.gulugulu.resetBookmarks();
            setState(updated);
          }}
          onOpenProxyPoolModal={openStandaloneProxyPoolModal}
          onOpenSyncModal={() => {
            setSyncModalFocusCageId(null);
            setSyncModalOpen(true);
          }}
          onSyncStatusChange={(nextSync) => setSyncStatusSnapshot(nextSync)}
          onOpenFullGuideModal={() => setGuideModalOpen(true)}
          onUpdaterStateChange={(next) => setUpdaterState(next)}
        />

        {/* Step 4.2: Non-Blocking Runtime Network Fault & Sleep/Wake Recovery Action Bar */}
        {isActiveRuntimeAlert && activeCage && (
          <div
            className={`runtime-recovery-bar ${
              activeHealthState === 'sleep_guard_revalidating' ? 'revalidating' : 'danger'
            }`}
            data-testid="runtime-recovery-bar"
            data-health-state={activeHealthState}
          >
            <div className="recovery-bar-main">
              <span
                className="recovery-bar-badge mono-text"
                data-testid="recovery-bar-code"
              >
                {activeHealthState === 'sleep_guard_revalidating'
                  ? 'SLEEP_GUARD'
                  : activeCage.networkHealth.lastErrorCode ??
                    (activeHealthState === 'region_drift'
                      ? 'COUNTRY_MISMATCH'
                      : 'PROXY_UNREACHABLE')}
              </span>
              <span className="recovery-bar-title" data-testid="recovery-bar-title">
                {activeHealthState === 'proxy_dropped'
                  ? '代理掉线 · 已物理断流保护（Web + CLI 0 宿主机泄漏，标签页与登录态已完整保留）'
                  : activeHealthState === 'region_drift'
                    ? `出口国漂移 · 已拦截（期望 ${activeCage.profile.countryCode}，实测 ${
                        activeCage.lastPreflight?.actualCountry ?? '异常'
                      }，已死锁断流）`
                    : activeHealthState === 'sleep_guard_revalidating'
                      ? `唤醒复检中… 正在校准无头 VM 时钟并核验 ${activeCage.profile.countryCode} 出口一致性`
                      : '唤醒后代理未恢复 · 已保持物理断流保护（0 脏流量放行）'}
              </span>
              {activeCage.networkHealth.lastErrorReason &&
                activeHealthState !== 'sleep_guard_revalidating' && (
                  <span
                    className="recovery-bar-reason"
                    data-testid="recovery-bar-reason"
                    title={activeCage.networkHealth.lastErrorReason}
                  >
                    {activeCage.networkHealth.lastErrorReason}
                  </span>
                )}
            </div>

            <div className="recovery-bar-actions">
              <label
                className="recovery-reload-toggle"
                title="勾选后，一键热重连校验通过时自动顺手刷新当前浏览器标签页"
              >
                <input
                  type="checkbox"
                  data-testid="reconnect-reload-checkbox"
                  checked={reloadOnReconnect}
                  onChange={(e) => setReloadOnReconnect(e.target.checked)}
                />
                <span>重连后刷新网页</span>
              </label>

              <button
                type="button"
                data-testid="hot-reconnect-btn"
                className="recovery-reconnect-btn"
                disabled={isActiveReconnecting}
                onClick={() => void handleHotReconnect(activeCage.id)}
              >
                {isActiveReconnecting ? (
                  <>
                    <IconSpinner size={12} />
                    <span>热重连验区中…</span>
                  </>
                ) : (
                  <>
                    <IconZap size={12} />
                    <span>一键热重连</span>
                  </>
                )}
              </button>

              <button
                type="button"
                data-testid="change-proxy-node-btn"
                className="recovery-change-node-btn"
                onClick={() => openEditModal(activeCage.profile)}
              >
                更换代理节点
              </button>
            </div>
          </div>
        )}

        {/* ===================================================================
            Unified Three-State Workspace Stage (PRD v1.3 Chapter 6):
            - 'web'  : 100% Right 120fps WebContentsView Browser Column
            - 'split': Left FileTree + Center (Editor / xterm.js) + Right Browser Column
            - 'code' : 100% Code Workspace (WebContentsView safely detached)
           =================================================================== */}
        <div
          ref={splitStageRef}
          className={`workbench-split-stage mode-${layout.layoutMode} browser-${
            layout.splitBrowserPosition
          } stack-${layout.codeStackOrder} ${
            isCodeHorizontal ? 'code-orient-horizontal' : 'code-orient-vertical'
          } ${isTerminalFirst ? 'pane-terminal-first' : 'pane-editor-first'} ${
            activeDragKind ? `dragging-splitter dragging-${activeDragKind}` : ''
          }`}
          data-testid="workbench-split-stage"
          data-layout-mode={layout.layoutMode}
          data-browser-position={layout.splitBrowserPosition}
          data-code-stack-order={layout.codeStackOrder}
          data-code-mode-orientation={layout.codeModeOrientation}
          data-code-mode-order={layout.codeModeOrder}
        >
          {/* Left + Center Code Workspace (Always mounted in React so xterm.js PTY state NEVER drops) */}
          <div
            className={`code-workspace-shell ${!isCodeWorkspaceVisible ? 'hidden' : ''}`}
            style={
              layout.layoutMode === 'split'
                ? {
                    width: `${effectiveCodeWorkspaceWidth}px`,
                    flex: `0 0 ${effectiveCodeWorkspaceWidth}px`
                  }
                : layout.layoutMode === 'code'
                  ? { flex: '1 1 auto', width: '100%' }
                  : undefined
            }
            data-testid="code-workspace-shell"
          >
            {/* Column 1: Real-Time FSEvents Project File Tree Panel (Step 3.2) */}
            {layout.fileTreeVisible && (
              <>
                <WorkspaceFileTreePanel
                  widthPx={effectiveFileTreeWidth}
                  activeCage={activeCage}
                  mountingDirQuick={mountingDirQuick}
                  selectedFile={activeSelectedFile}
                  onSelectFile={handleSelectWorkspaceFile}
                  onOpenFile={handleOpenWorkspaceFileInEditor}
                  onBeforeRenameEntry={handleBeforeWorkspaceRename}
                  onEntryRenamed={handleWorkspaceEntryRenamed}
                  onCollapsePanel={() => void commitLayoutPatch({ fileTreeVisible: false })}
                  onQuickMountDirectory={() => void handleQuickMountLocalDirectory()}
                  onOpenManageMountsModal={openEditModal}
                  onUnmountWorkspace={handleUnmountWorkspaceFromTree}
                />

                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖拽调整项目文件树宽度"
                  data-testid="filetree-split-resizer"
                  className={`pane-resizer vertical ${
                    activeDragKind === 'filetree' ? 'dragging' : ''
                  }`}
                  onPointerDown={handleFileTreeResizerPointerDown}
                />
              </>
            )}

            {/* Column 2: Middle Code Column (Monaco Editor + Resizer + xterm.js, Vertical or Pure-Code Horizontal) */}
            <div
              ref={codeCenterColRef}
              className="code-center-column"
              data-testid="code-center-column"
            >
              <MonacoEditorPanel
                ref={editorPanelRef}
                visible={layout.editorVisible}
                codeWorkspaceVisible={isCodeWorkspaceVisible}
                heightPx={effectiveEditorHeight}
                widthPx={effectiveEditorWidth}
                orientation={isCodeHorizontal ? 'horizontal' : 'vertical'}
                paneOrder={isTerminalFirst ? 'terminal-first' : 'editor-first'}
                fileTreeVisible={layout.fileTreeVisible}
                theme={theme}
                activeCage={activeCage}
                cages={state?.cages ?? {}}
                onExpandFileTree={() => void commitLayoutPatch({ fileTreeVisible: true })}
                onCollapseEditor={() => void commitLayoutPatch({ editorVisible: false })}
                onActiveFileChange={handleSelectWorkspaceFile}
              />

              {layout.editorVisible && (
                <div
                  role="separator"
                  aria-orientation={isCodeHorizontal ? 'vertical' : 'horizontal'}
                  aria-label={
                    isCodeHorizontal
                      ? '拖拽调整代码编辑器与终端左右宽度比例'
                      : '拖拽调整代码编辑器与终端高度比例'
                  }
                  data-testid="editor-split-resizer"
                  data-resizer-axis={isCodeHorizontal ? 'horizontal' : 'vertical'}
                  className={`pane-resizer ${isCodeHorizontal ? 'code-col' : 'horizontal'} ${
                    activeDragKind === 'editor-row' || activeDragKind === 'editor-col'
                      ? 'dragging'
                      : ''
                  }`}
                  onPointerDown={handleEditorResizerPointerDown}
                />
              )}

              <TerminalSplitPanel
                ref={terminalPanelRef}
                visible={isCodeWorkspaceVisible}
                widthPx={effectiveTerminalWidth}
                heightPx={effectiveTerminalHeight}
                codeOrientation={isCodeHorizontal ? 'horizontal' : 'vertical'}
                paneOrder={isTerminalFirst ? 'terminal-first' : 'editor-first'}
                editorVisible={layout.editorVisible}
                onToggleEditor={() =>
                  void commitLayoutPatch({ editorVisible: !layout.editorVisible })
                }
                layoutMode={layout.layoutMode}
                theme={theme}
                activeCage={activeCage}
                cages={state?.cages ?? {}}
                onClosePanel={() => void switchLayoutMode('web')}
                onOpenLinkInSameCage={handleOpenLinkInSameCage}
              />
            </div>
          </div>

          {/* Horizontal Resizer between Code Workspace & Right 120fps WebContentsView Browser Column */}
          {layout.layoutMode === 'split' && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="拖拽调整代码工作区与浏览器分屏宽度"
              data-testid="terminal-split-resizer"
              className={`terminal-split-resizer ${
                activeDragKind === 'browser' ? 'dragging' : ''
              }`}
              onPointerDown={handleBrowserResizerPointerDown}
            />
          )}

          {/* Column 3: Right 120fps Native WebContentsView Browser Column (Strictly aligned with WebContentsView) */}
          <div
            className={`browser-column ${!isBrowserColumnVisible ? 'hidden' : ''}`}
            onPointerDownCapture={() => {
              window.gulugulu.setTerminalFocused(false, false);
            }}
            style={
              layout.layoutMode === 'split'
                ? {
                    width: `${effectiveBrowserWidth}px`,
                    flex: `0 0 ${effectiveBrowserWidth}px`
                  }
                : layout.layoutMode === 'web'
                  ? { flex: '1 1 auto', width: '100%' }
                  : undefined
            }
            data-testid="browser-column"
          >
            <div className="browser-chrome-header" data-testid="browser-chrome-header">
              {/* Multi-Tab Strip (Supports +, Close, Switch & Drag-to-Reorder) */}
              <div className="tabstrip-row" data-testid="browser-tabstrip">
                <div className="tabs-scroll">
                  {activeCage?.tabs.map((tab, idx) => {
                    const isTabActive = tab.id === activeCage.activeTabId;
                    return (
                      <div
                        key={tab.id}
                        draggable
                        data-testid={`browser-tab-${idx}`}
                        className={`tab-pill ${isTabActive ? 'active' : ''} ${
                          dragTabIndex === idx ? 'dragging' : ''
                        }`}
                        onDragStart={(e) => {
                          setDragTabIndex(idx);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragTabIndex !== null && dragTabIndex !== idx) {
                            void window.gulugulu.reorderTabs(dragTabIndex, idx).then(setState);
                          }
                          setDragTabIndex(null);
                        }}
                        onDragEnd={() => setDragTabIndex(null)}
                        onClick={() => void window.gulugulu.switchTab(tab.id).then(setState)}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            void window.gulugulu.closeTab(tab.id).then(setState);
                          }
                        }}
                        title={tab.url}
                      >
                        <span className={`tab-favicon ${tab.isLoading ? 'loading' : ''}`}>
                          {tab.isLoading ? <IconSpinner size={11} /> : activeCage.profile.flag}
                        </span>
                        <span className="tab-title">
                          {stripLeadingFlagEmoji(tab.title || tab.url || 'New Tab')}
                        </span>
                        <button
                          type="button"
                          className="tab-close-btn"
                          aria-label="Close Tab"
                          onClick={(e) => {
                            e.stopPropagation();
                            void window.gulugulu.closeTab(tab.id).then(setState);
                          }}
                        >
                          <IconCross size={10} />
                        </button>
                      </div>
                    );
                  })}

                  {isBrowserActive && (
                    <button
                      type="button"
                      data-testid="new-tab-btn"
                      className="new-tab-icon-btn"
                      title="在当前笼子内新建标签页 (⌘T)"
                      onClick={() => void window.gulugulu.createTab().then(setState)}
                      aria-label="新建标签页"
                    >
                      <IconPlus size={12} />
                    </button>
                  )}
                </div>
              </div>

              {/* Streamlined Navigation + Centered Omnibox + Compact 4 Nurture Bookmarks */}
              <div className="browser-control-row" data-testid="browser-control-row">
                <div className="nav-btn-group">
                  <button
                    type="button"
                    className="nav-icon-btn"
                    disabled={!isBrowserActive || !activeTab?.canGoBack}
                    onClick={() => void window.gulugulu.goBack().then(setState)}
                    title="后退 (⌘[)"
                    aria-label="后退"
                  >
                    <IconArrowLeft size={13} />
                  </button>
                  <button
                    type="button"
                    className="nav-icon-btn"
                    disabled={!isBrowserActive || !activeTab?.canGoForward}
                    onClick={() => void window.gulugulu.goForward().then(setState)}
                    title="前进 (⌘])"
                    aria-label="前进"
                  >
                    <IconArrowRight size={13} />
                  </button>
                  <button
                    type="button"
                    className="nav-icon-btn"
                    disabled={!isBrowserActive}
                    onClick={() => void window.gulugulu.reload().then(setState)}
                    title="刷新 (⌘R)"
                    aria-label="刷新"
                  >
                    <IconRefresh size={12.5} />
                  </button>
                </div>

                <form className="omnibox-capsule" onSubmit={(e) => void handleAddressSubmit(e)}>
                  <span
                    className="partition-lock-chip"
                    data-testid="omnibox-partition-badge"
                    title={`独立持久化会话分区: ${activeCage?.partition ?? 'persist:cage'}`}
                  >
                    <IconLock size={11} />
                    <span>{activeCage ? activeCage.id : 'isolated'}</span>
                  </span>
                  <input
                    ref={addressInputRef}
                    type="text"
                    data-testid="omnibox-input"
                    className="omnibox-input"
                    disabled={!isBrowserActive}
                    value={addressInput}
                    onChange={(e) => setAddressInput(e.target.value)}
                    onFocus={(e) => {
                      setAddressFocused(true);
                      e.currentTarget.select();
                    }}
                    onBlur={() => setAddressFocused(false)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.currentTarget.blur();
                      }
                    }}
                    placeholder={
                      isBrowserActive
                        ? '输入网址或搜索词 (⌘L)'
                        : '锁区预检通过并唤醒视图后可安全访问网页'
                    }
                    spellCheck={false}
                  />
                  {activeTab?.lastError && (
                    <span className="omnibox-err-tag" title={activeTab.lastError}>
                      {activeCage?.killSwitchEngaged === true ? '已断流' : '加载失败'}
                    </span>
                  )}
                </form>

                <div className="bookmarks-compact-bar" data-testid="preset-bookmarks-bar">
                  {(state?.bookmarks ?? []).map((bm) => (
                    <button
                      key={bm.id}
                      type="button"
                      data-testid={`bookmark-${bm.id}`}
                      data-bookmark-url={bm.url}
                      className="bookmark-link-btn"
                      disabled={!isBrowserActive}
                      onClick={(e) => void handleBookmarkClick(bm.url, e.metaKey)}
                      onAuxClick={(e) => {
                        if (e.button === 1 && isBrowserActive) {
                          e.preventDefault();
                          void handleBookmarkClick(bm.url, true);
                        }
                      }}
                      title={`${bm.label} · ${bm.url} (⌘+点击新标签页打开)`}
                    >
                      <span className="bm-icon"><BookmarkGlyph icon={bm.icon} size={12} /></span>
                      <span>{bm.label}</span>
                    </button>
                  ))}

                  {isActiveCageMock && (
                    <button
                      type="button"
                      data-testid="bookmark-mock-selftest"
                      className="bookmark-link-btn mock-link"
                      disabled={!isBrowserActive}
                      onClick={(e) => void handleBookmarkClick(MOCK_INSPECT_URL, e.metaKey)}
                      title={`${MOCK_INSPECT_URL} (离线六维锁区自检页)`}
                    >
                      <span>自检</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Step 6.3.2: Restrained Single-Row Passkey Degradation & Locked-Region Chrome Assistant Bar */}
              {isPasskeyBannerVisible && activeCage && (
                <div
                  className={`passkey-assistant-bar ${
                    activePasskeySession
                      ? 'is-running'
                      : activePasskeySuccess
                        ? 'is-synced'
                        : ''
                  }`}
                  data-testid="passkey-assistant-bar"
                  data-passkey-mode={
                    activePasskeySession
                      ? 'running'
                      : activePasskeySuccess
                        ? 'synced'
                        : 'prompt'
                  }
                >
                  {activePasskeySession ? (
                    <>
                      <div className="passkey-bar-main">
                        <span
                          className="passkey-status-dot"
                          data-testid="passkey-running-dot"
                          aria-hidden="true"
                        />
                        <span
                          className="passkey-bar-label"
                          data-testid="passkey-running-text"
                          title={`锁区 Chrome 运行中（${activePasskeySession.timezone} · 127.0.0.1:${activePasskeySession.localProxyPort}）`}
                        >
                          {`锁区 Chrome 运行中（${activePasskeySession.timezone} · 127.0.0.1:${activePasskeySession.localProxyPort}）`}
                        </span>
                        {activePasskeyError && (
                          <span
                            className="passkey-bar-error"
                            data-testid="passkey-banner-error"
                            title={activePasskeyError}
                          >
                            <IconAlertTriangle size={12} />
                            <span>{activePasskeyError}</span>
                          </span>
                        )}
                      </div>
                      <div className="passkey-bar-actions">
                        <button
                          type="button"
                          className="passkey-action-btn passkey-sync-primary-btn hold-width-btn"
                          data-testid="passkey-sync-cookies-btn"
                          disabled={isPasskeyBusy}
                          onClick={() => void handleSyncPasskeyCookies(activeCage.id)}
                          title="从锁区临时 Chrome 拉取已登录的会话 Cookie 写入当前笼子，并自动关闭清理临时 Chrome"
                        >
                          <span
                            className={`hold-width-cell ${isSyncingPasskey ? 'is-hidden' : ''}`}
                            aria-hidden={isSyncingPasskey || undefined}
                          >
                            <span>同步登录态回笼子并关闭</span>
                          </span>
                          {isSyncingPasskey && (
                            <span className="hold-width-cell">
                              <IconSpinner size={11} />
                              <span>同步中…</span>
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          className="passkey-action-btn"
                          data-testid="passkey-close-chrome-btn"
                          disabled={isPasskeyBusy}
                          onClick={() => void handleClosePasskeyChrome(activeCage.id)}
                          title="不同步 Cookie，直接关闭临时 Chrome 并彻底清理临时数据目录"
                        >
                          仅关闭并清理
                        </button>
                      </div>
                    </>
                  ) : activePasskeySuccess ? (
                    <>
                      <div className="passkey-bar-main">
                        <IconCheckCircle size={13} className="passkey-bar-ok-icon" />
                        <span
                          className="passkey-bar-label passkey-bar-success-text"
                          data-testid="passkey-sync-success-text"
                        >
                          {activePasskeySuccess}
                        </span>
                      </div>
                      <div className="passkey-bar-actions">
                        <button
                          type="button"
                          className="passkey-dismiss-btn"
                          data-testid="passkey-dismiss-btn"
                          onClick={handleDismissPasskeyBanner}
                          title="关闭提示"
                          aria-label="关闭同步成功提示"
                        >
                          <IconCross size={11} />
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="passkey-bar-main">
                        <IconKey size={12.5} className="passkey-bar-icon" />
                        <span
                          className="passkey-bar-label"
                          data-testid="passkey-banner-text"
                        >
                          内置内核无法直接唤起系统通行密钥
                        </span>
                        {activePasskeyError && (
                          <span
                            className="passkey-bar-error"
                            data-testid="passkey-banner-error"
                            title={activePasskeyError}
                          >
                            <IconAlertTriangle size={12} />
                            <span>{activePasskeyError}</span>
                          </span>
                        )}
                      </div>
                      <div className="passkey-bar-actions">
                        <button
                          type="button"
                          className="passkey-action-btn"
                          data-testid="passkey-open-security-btn"
                          disabled={isPasskeyBusy}
                          onClick={() =>
                            void handleLaunchPasskeyChrome(
                              activeCage.id,
                              DEFAULT_PASSKEY_SECURITY_SETTINGS_URL
                            )
                          }
                          title="使用当前笼子锁区代理与时区在独立临时 Chrome 中打开 Google 账号安全设置"
                        >
                          去安全设置添加 2FA
                        </button>
                        {activeTabIsHttps && activeTab && (
                          <button
                            type="button"
                            className="passkey-action-btn"
                            data-testid="passkey-open-current-btn"
                            disabled={isPasskeyBusy}
                            onClick={() =>
                              void handleLaunchPasskeyChrome(
                                activeCage.id,
                                activeTab.url,
                                activeTab.id
                              )
                            }
                            title="使用当前笼子锁区代理与时区在独立临时 Chrome 中打开干净入口页（自动剥离中间态一次性令牌防 400）"
                          >
                            在锁区 Chrome 打开当前页
                          </button>
                        )}
                        <button
                          type="button"
                          className="passkey-dismiss-btn"
                          data-testid="passkey-dismiss-btn"
                          onClick={handleDismissPasskeyBanner}
                          title="关闭提示"
                          aria-label="关闭通行密钥提示"
                        >
                          <IconCross size={11} />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Optional Find-in-Page Bar (Cmd+F) */}
              {findVisible && (
                <div className="findbar-row" data-testid="find-in-page-bar">
                  <span className="find-label">页内查找</span>
                  <input
                    ref={findInputRef}
                    type="text"
                    className="find-input"
                    value={findQuery}
                    onChange={(e) => handleFindChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void window.gulugulu.findInPage(findQuery, !e.shiftKey, true);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        handleCloseFind();
                      }
                    }}
                    placeholder="输入查找关键词（Enter 下一个，Shift+Enter 上一个，Esc 关闭）"
                  />
                  <span className="find-count">
                    {state?.findInPage.matches
                      ? `${state.findInPage.activeMatchOrdinal} / ${state.findInPage.matches}`
                      : findQuery
                        ? '0 / 0'
                        : ''}
                  </span>
                  <button
                    type="button"
                    className="nav-icon-btn small"
                    onClick={() => void window.gulugulu.findInPage(findQuery, false, true)}
                    title="上一个"
                    aria-label="上一个"
                  >
                    <IconArrowUp size={11} />
                  </button>
                  <button
                    type="button"
                    className="nav-icon-btn small"
                    onClick={() => void window.gulugulu.findInPage(findQuery, true, true)}
                    title="下一个"
                    aria-label="下一个"
                  >
                    <IconArrowDown size={11} />
                  </button>
                  <button
                    type="button"
                    className="nav-icon-btn small"
                    onClick={handleCloseFind}
                    title="关闭 (Esc)"
                    aria-label="关闭页内查找"
                  >
                    <IconCross size={11} />
                  </button>
                </div>
              )}
            </div>

            {/* Main 120fps WebContentsView Viewport Anchor */}
            <main
              ref={viewportRef}
              className="browser-viewport"
              data-testid="browser-viewport"
            >
              {!activeCage && state && (
                <div className="guard-stage">
                  <div className="guard-card neutral">
                    <h2>尚未配置任何 Google 锁区账号笼子</h2>
                    <p className="guard-desc">
                      点击左侧「新建谷歌笼子」或下方按钮选择目标国家预设模板（🇮🇳 印度 / 🇺🇸 美国 /
                      🇯🇵 日本 / 🇸🇬 新加坡等），自动锁定标准 IANA 时区、Locale 与独立持久化分区。
                    </p>
                    <div className="guard-actions">
                      <button type="button" className="btn-primary" onClick={openCreateModal}>
                        <IconPlus size={12} />
                        <span>新建首个谷歌笼子</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {activeCage &&
                activeCage.preflightStatus === 'idle' &&
                !isCeremonyActiveForActiveCage && (
                  <div className="guard-stage" data-testid="preflight-idle-panel">
                    <div className="guard-card neutral">
                      <h2>
                        {activeCage.profile.flag} {stripLeadingFlagEmoji(activeCage.profile.name)} 待启动锁区预检
                      </h2>
                      <p className="guard-desc">
                        目标国家 <strong>{activeCage.profile.countryCode}</strong> · 时区{' '}
                        <code>{activeCage.profile.timezone}</code> · 代理{' '}
                        <code>{activeCage.profile.redactedProxyUrl}</code>
                      </p>
                      <div className="guard-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => void handleRetryPreflight(activeCage.id)}
                        >
                          启动锁区预检并挂载浏览器
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => openEditModal(activeCage.profile)}
                        >
                          修改代理配置
                        </button>
                      </div>
                    </div>
                  </div>
                )}

              {activeCage &&
                activeCage.preflightStatus === 'passed' &&
                activeCage.hibernated &&
                !isCeremonyActiveForActiveCage && (
                  <div className="guard-stage" data-testid="cage-hibernated-panel">
                    <div className="guard-card neutral">
                      <h2>
                        「{activeCage.profile.flag} {stripLeadingFlagEmoji(activeCage.profile.name)}」浏览器视图已休眠省内存
                      </h2>
                      <p className="guard-desc">
                        已释放该笼 Chromium 渲染进程内存，独立会话分区{' '}
                        <code>{activeCage.partition}</code> 的登录态 Cookie、LocalStorage 与{' '}
                        <strong>{activeCage.hibernatedTabCount || 1} 个标签页上下文</strong>完整保留。
                      </p>
                      <div className="guard-actions">
                        <button
                          type="button"
                          data-testid="wake-hibernated-cage-btn"
                          className="btn-primary"
                          onClick={() => void handleHibernateToggle(activeCage)}
                        >
                          立即唤醒恢复浏览器视图
                        </button>
                      </div>
                    </div>
                  </div>
                )}

              {activeCage &&
                (activeCage.preflightStatus === 'checking' ||
                  activeCage.preflightStatus === 'blocked' ||
                  activeHealthState === 'sleep_guard_revalidating' ||
                  isCeremonyActiveForActiveCage) && (
                  <PreflightSecurityVisualizer
                    cage={activeCage}
                    chromeVersion={state?.chromeVersion ?? '136'}
                    displayExitIp={displayExitIp}
                    phase={
                      activeCage.preflightStatus === 'blocked' &&
                      !(
                        visualizerCeremony &&
                        visualizerCeremony.cageId === activeCage.id &&
                        visualizerCeremony.awaitingFreshBackendCheck
                      )
                        ? 'blocked'
                        : visualizerCeremony && visualizerCeremony.cageId === activeCage.id
                          ? visualizerCeremony.phase
                          : 'checking'
                    }
                    revealedCount={
                      visualizerCeremony && visualizerCeremony.cageId === activeCage.id
                        ? visualizerCeremony.revealedCount
                        : 0
                    }
                    holdRemainingSec={
                      visualizerCeremony && visualizerCeremony.cageId === activeCage.id
                        ? visualizerCeremony.holdRemainingSec
                        : null
                    }
                    retrying={retryingCageId === activeCage.id}
                    onSkipHold={skipVisualizerHold}
                    onEditProxy={() => openEditModal(activeCage.profile)}
                    onRetryPreflight={() => void handleRetryPreflight(activeCage.id)}
                  />
                )}

              {/* Seamless frozen webpage frame while native WebContentsView temporarily yields to Popovers or Modals */}
              {activeCage &&
                activeCage.preflightStatus === 'passed' &&
                !activeCage.hibernated &&
                isBrowserActive &&
                !isVisualizerHoldingWebView &&
                activeHealthState !== 'sleep_guard_revalidating' &&
                !isOnboardingActive &&
                (isModalOpen || Boolean(activeYieldSnapshot)) && (
                  <div className="viewport-yield-surface" data-testid="viewport-yield-surface">
                    {activeYieldSnapshot && (
                      <img
                        className="viewport-yield-snapshot"
                        data-testid="viewport-yield-snapshot"
                        src={activeYieldSnapshot.dataUrl}
                        alt=""
                        draggable={false}
                      />
                    )}
                  </div>
                )}
            </main>
          </div>
        </div>
      </div>
      </div>

      {/* ===================================================================
          3. Full-Width Integrated Bottom Status Bar (100% Window Width, 26px)
         =================================================================== */}
      <footer
        className={`workbench-statusbar ${
          activeHealthState === 'proxy_dropped' ||
          activeHealthState === 'region_drift' ||
          activeHealthState === 'sleep_guard_blocked'
            ? 'alert-danger'
            : activeHealthState === 'sleep_guard_revalidating'
              ? 'alert-revalidating'
              : ''
        }`}
        data-testid="workbench-statusbar"
      >
        <div className="statusbar-left">
          {/* Non-Clickable Read-Only Headless Engine Telemetry (Far Left) */}
          <span
            className="status-segment status-engine-readonly status-fixed"
            data-testid="status-engine-readonly"
          >
            <span
              className={`cage-dot ${state?.engineRuntime?.vmRunning ? 'online' : 'idle'}`}
            />
            <span>
              {state?.engineRuntime?.vmRunning
                ? `无头底座 ${engineBaseMB !== null ? `${Math.round(engineBaseMB)} MB` : '在线'}`
                : '无头底座离线'}
            </span>
          </span>

          <span className="status-divider" />

          <span className="status-segment status-fixed" data-testid="status-proxy-connection">
            {!activeCage ? (
              <>
                <span className="cage-dot idle" />
                <span>无活跃笼子</span>
              </>
            ) : activeCage.preflightStatus === 'blocked' ? (
              <>
                <span className="cage-dot blocked" />
                <span>熔断阻断 ({activeCage.lastPreflight?.code ?? 'BLOCKED'})</span>
              </>
            ) : activeHealthState === 'proxy_dropped' ? (
              <>
                <span className="cage-dot blocked" />
                <span>
                  代理掉线 · 已物理断流保护 (
                  {activeCage.networkHealth.lastErrorCode ?? 'PROXY_UNREACHABLE'})
                </span>
              </>
            ) : activeHealthState === 'region_drift' ? (
              <>
                <span className="cage-dot blocked" />
                <span>
                  出口国漂移 · 已拦截 ({activeCage.lastPreflight?.actualCountry ?? 'MISMATCH'} ≠{' '}
                  {activeCage.profile.countryCode})
                </span>
              </>
            ) : activeHealthState === 'sleep_guard_revalidating' ? (
              <>
                <span className="cage-dot checking" />
                <span>唤醒复检中… (sleep_guard 锁定)</span>
              </>
            ) : activeHealthState === 'sleep_guard_blocked' ? (
              <>
                <span className="cage-dot blocked" />
                <span>
                  唤醒未恢复 · 已物理断流保护 (
                  {activeCage.networkHealth.lastErrorCode ?? 'BLOCKED'})
                </span>
              </>
            ) : activeCage.preflightStatus === 'checking' ? (
              <>
                <span className="cage-dot checking" />
                <span>出口预检探测中…</span>
              </>
            ) : activeCage.manualKillSwitchEngaged || activeCage.killSwitchEngaged ? (
              <>
                <span className="cage-dot cut" />
                <span>Kill Switch 已物理断流</span>
              </>
            ) : activeCage.hibernated ? (
              <>
                <span className="cage-dot hibernated" />
                <span className="status-tunnel-text">
                  视图休眠省内存中 (
                  {formatStatusbarTunnelLabel(activeCage.profile.proxy, poolNodeMap)})
                </span>
              </>
            ) : activeCage.preflightStatus === 'passed' ? (
              <>
                <span className="cage-dot online" />
                <span className="status-tunnel-text">
                  隧道在线 (
                  {formatStatusbarTunnelLabel(activeCage.profile.proxy, poolNodeMap)} ·
                  127.0.0.1:{activeCage.localProxyPort})
                </span>
              </>
            ) : (
              <>
                <span className="cage-dot idle" />
                <span>待启动预检</span>
              </>
            )}
          </span>

          <span className="status-divider" />

          <button
            type="button"
            data-testid="status-exit-ip"
            className="status-segment interactive status-fixed"
            onClick={() => setIpMasked((prev) => !prev)}
            title="点击切换出口 IP 打码脱敏 / 完整显示"
          >
            {activeCage?.profile.flag ? (
              <span>{activeCage.profile.flag}</span>
            ) : (
              <IconGlobe size={12} />
            )}
            <span className="mono-text">{displayExitIp}</span>
          </button>

          {activeCage?.lastPreflight?.actualCountry && (
            <span
              className="status-geo-ellipsis"
              title={[
                activeCage.lastPreflight.city,
                activeCage.lastPreflight.actualCountry,
                activeCage.lastPreflight.asn
              ]
                .filter(Boolean)
                .join(', ')}
            >
              ·{' '}
              {[
                activeCage.lastPreflight.city,
                activeCage.lastPreflight.actualCountry,
                activeCage.lastPreflight.asn
              ]
                .filter(Boolean)
                .join(', ')}
            </span>
          )}

          <span className="status-divider" />

          <button
            type="button"
            data-testid="status-proxy-latency"
            className="status-segment interactive status-fixed"
            disabled={!activeCage || refreshingLatency}
            onClick={() => void handleRefreshLatency()}
            title="代理实测 RTT 延迟（点击实时重测延迟）"
          >
            <IconZap size={11.5} className="status-seg-icon" />
            <span className="mono-text">
              {refreshingLatency
                ? '测速中…'
                : activeCage?.lastPreflight?.latencyMs !== null &&
                    activeCage?.lastPreflight?.latencyMs !== undefined
                  ? `${Math.max(1, Math.round(activeCage.lastPreflight.latencyMs))} ms`
                  : '— ms'}
            </span>
          </button>
        </div>

        <div className="statusbar-right" data-testid="statusbar-right">
          <span
            className="status-segment status-fixed"
            data-testid="status-target-clock"
            title="按当前笼子锁定 IANA 时区实时跳动的目标国本地时钟"
          >
            <IconClock size={11.5} className="status-seg-icon" />
            <span className="mono-text">{targetClockText}</span>
          </span>

          <span className="status-divider" />

          <span
            className="status-segment status-fixed"
            data-testid="status-total-memory"
            title={memTooltip}
          >
            <IconCpu size={11.5} className="status-seg-icon" />
            <span>内存</span>
            <span className="mono-text">{memShortText}</span>
          </span>
        </div>
      </footer>

      {/* =====================================================================
          New / Edit CageProfile Modal (Node-First + 2-Hop Chain Proxy Wizard)
         ===================================================================== */}
      {modalForm && (
        <div className="modal-overlay" data-testid="profile-modal">
          <div className="modal-panel wizard-modal-panel">
            <div className="modal-header">
              <h3>
                {modalForm.mode === 'create'
                  ? '新建 Google 锁区养号笼子'
                  : `编辑笼子配置 · ${modalForm.name || modalForm.editId}`}
              </h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={closeModal}
                aria-label="关闭弹窗"
              >
                <IconCross size={12} />
              </button>
            </div>

            <form className="modal-body" onSubmit={(e) => void handleSaveProfileModal(e)}>
              <div className="modal-principles-collapse-wrap">
                <button
                  type="button"
                  className="modal-principles-toggle"
                  data-testid="modal-toggle-principles-btn"
                  onClick={() => setModalShowPrinciples((prev) => !prev)}
                >
                  <span className="gc-with-icon">
                    <IconShield size={13} className="gc-tone-ok" />
                    <span>Google 账号防改区三原则（严禁跨端混登 · 固定目标国 · 优选静态住宅代理）</span>
                  </span>
                  <span className="toggle-chevron gc-with-icon">
                    {modalShowPrinciples ? <IconChevronDown size={9} /> : <IconChevronRight size={9} />}
                    <span>{modalShowPrinciples ? '收起' : '展开查看'}</span>
                  </span>
                </button>
                {modalShowPrinciples && <AntiDriftPrinciplesCard compact />}
              </div>

              {/* Step 1: Basic Info */}
              <div className="form-section" data-testid="modal-step-basic">
                <div className="wizard-section-head">
                  <label className="form-label">1. 基本信息</label>
                  <span className="wizard-section-hint">名称可留空，检测节点后将自动建议</span>
                </div>
                <div className="form-row-2col">
                  <div className="form-field">
                    <label className="form-sublabel">账号笼子名称</label>
                    <input
                      type="text"
                      className="form-input"
                      data-testid="modal-name-input"
                      value={modalForm.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        setModalForm((prev) =>
                          prev
                            ? {
                                ...prev,
                                name: val,
                                nameTouched: val.trim().length > 0
                              }
                            : prev
                        );
                      }}
                      placeholder="如：印度主力号 / 美国-达拉斯号（留空自动生成）"
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-sublabel">默认启动页</label>
                    <input
                      type="text"
                      className="form-input"
                      data-testid="modal-start-url-input"
                      value={modalForm.startUrl}
                      onChange={(e) => {
                        const val = e.target.value;
                        setModalForm((prev) => (prev ? { ...prev, startUrl: val } : prev));
                      }}
                      placeholder="https://gemini.google.com/app"
                      required
                    />
                  </div>
                </div>
              </div>

              {/* Step 2: Upstream Proxy (Subscription Import | Single Node | 2-Hop Mixed Chain Proxy) */}
              <ProxyConfigSection
                form={modalForm}
                liveMode={Boolean(state?.liveMode)}
                pool={proxyPool}
                poolLoaded={proxyPoolLoaded}
                modalTesting={modalTesting}
                modalSaving={modalSaving}
                modalProbeResult={modalProbeResult}
                onPoolChange={(nextPool) => {
                  setProxyPool(nextPool);
                  setProxyPoolLoaded(true);
                }}
                onPatchForm={handlePatchProxyForm}
                onSelectPoolSingleExit={handleSelectPoolSingleExit}
                onSetPoolChainRelay={handleSetPoolChainRelay}
                onSetPoolChainExit={handleSetPoolChainExit}
                onAutoDetect={() => void handleAutoDetectProxyNode()}
              />

              {/* Step 3: Region Lock Environment (Auto-Matched + Presets + Custom Region) */}
              <div className="form-section proxy-box" data-testid="modal-step-region">
                <div className="proxy-box-header">
                  <label className="form-label">3. 锁区环境（国家 / 时区 / 语言）</label>
                  {activeInferredMeta && (
                    <div className="region-lock-summary" data-testid="modal-region-summary">
                      <span>{activeInferredMeta.flag}</span>
                      <span className="region-lock-summary-text">
                        {(modalForm.customCountryMode && modalForm.customCountryName.trim()) ||
                          activeInferredMeta.countryNameZh}{' '}
                        ({modalForm.countryCode || '??'}) · {modalForm.timezone} ·{' '}
                        {modalForm.locale}
                      </span>
                      {modalForm.regionAutoMatched && (
                        <span
                          className="region-auto-matched-note"
                          data-testid="modal-region-auto-matched-tag"
                        >
                          已按节点自动匹配
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="preset-grid">
                  {presets.map((p) => {
                    const selected =
                      !modalForm.customCountryMode && modalForm.countryCode === p.countryCode;
                    return (
                      <button
                        key={p.countryCode}
                        type="button"
                        data-testid={`modal-preset-${p.countryCode}`}
                        className={`preset-chip ${selected ? 'selected' : ''}`}
                        onClick={() => handleSelectPresetCountry(p.countryCode)}
                      >
                        <span className="preset-flag">{p.flag}</span>
                        <span>
                          {p.countryNameZh} ({p.countryCode})
                        </span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    data-testid="modal-custom-region-btn"
                    className={`preset-chip custom-region-chip ${
                      modalForm.customCountryMode ? 'selected' : ''
                    }`}
                    onClick={handleToggleCustomRegionMode}
                  >
                    <span>+ 自定义地区</span>
                  </button>
                </div>

                {modalForm.customCountryMode && (
                  <div className="form-row-2col" data-testid="modal-custom-region-fields">
                    <div className="form-field">
                      <label className="form-sublabel">
                        自定义 ISO-2 国家码（2 位大写字母，如 CA、AU、FR、HK）
                      </label>
                      <input
                        type="text"
                        maxLength={2}
                        className="form-input mono-text"
                        data-testid="modal-custom-country-code"
                        value={modalForm.countryCode}
                        onChange={(e) => handleCustomCountryCodeChange(e.target.value)}
                        placeholder="CA"
                        required
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-sublabel">地区显示名称（可选）</label>
                      <input
                        type="text"
                        className="form-input"
                        data-testid="modal-custom-country-name"
                        value={modalForm.customCountryName}
                        onChange={(e) =>
                          setModalForm({
                            ...modalForm,
                            customCountryName: e.target.value,
                            regionAutoMatched: false
                          })
                        }
                        placeholder={activeInferredMeta?.countryNameZh ?? '加拿大 / Canada'}
                      />
                    </div>
                  </div>
                )}

                {modalProbeResult?.ok &&
                  modalProbeResult.actualCountry &&
                  modalForm.countryCode.trim().toUpperCase() !== modalProbeResult.actualCountry && (
                    <div
                      className="probe-banner blocked"
                      data-testid="modal-region-mismatch-hint"
                    >
                      <IconAlertTriangle size={13} className="gc-tone-danger" /> 当前选定锁区国 <code>{modalForm.countryCode || '??'}</code> 与刚测得的节点出口国{' '}
                      <code>{modalProbeResult.actualCountry}</code> 不一致，正式激活笼子时将触发红灯防改区熔断。
                    </div>
                  )}

                <div className="form-row-2col">
                  <div className="form-field">
                    <label className="form-sublabel">
                      标准 IANA 时区（支持按出口城市微调，如 America/Chicago）
                    </label>
                    <input
                      type="text"
                      className="form-input mono-text"
                      data-testid="modal-timezone-input"
                      value={modalForm.timezone}
                      onChange={(e) =>
                        setModalForm({
                          ...modalForm,
                          timezone: e.target.value,
                          regionAutoMatched: false
                        })
                      }
                      placeholder="America/Los_Angeles"
                      required
                    />
                    {activeInferredMeta && activeInferredMeta.timezoneOptions.length > 1 && (
                      <div className="tz-quick-picks">
                        {activeInferredMeta.timezoneOptions.map((tz) => (
                          <button
                            key={tz}
                            type="button"
                            className={`tz-chip ${modalForm.timezone === tz ? 'active' : ''}`}
                            onClick={() =>
                              setModalForm({
                                ...modalForm,
                                timezone: tz,
                                regionAutoMatched: false
                              })
                            }
                          >
                            {tz}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="form-field">
                    <label className="form-sublabel">语言 Locale / Accept-Language</label>
                    <div className="locale-pair">
                      <input
                        type="text"
                        className="form-input locale-short mono-text"
                        data-testid="modal-locale-input"
                        value={modalForm.locale}
                        onChange={(e) => {
                          const nextLocale = e.target.value;
                          setModalForm({
                            ...modalForm,
                            locale: nextLocale,
                            acceptLanguage: nextLocale.trim()
                              ? buildAcceptLanguage(nextLocale)
                              : modalForm.acceptLanguage,
                            regionAutoMatched: false
                          });
                        }}
                        placeholder="en-US"
                        required
                      />
                      <input
                        type="text"
                        className="form-input mono-text"
                        data-testid="modal-accept-language-input"
                        value={modalForm.acceptLanguage}
                        onChange={(e) =>
                          setModalForm({
                            ...modalForm,
                            acceptLanguage: e.target.value,
                            regionAutoMatched: false
                          })
                        }
                        placeholder="en-US,en;q=0.9"
                        required
                      />
                    </div>
                  </div>
                </div>

                <div
                  className="fingerprint-tuning-bar"
                  data-testid="modal-fingerprint-section"
                >
                  <div className="fingerprint-tuning-meta">
                    <div className="fingerprint-tuning-title-row">
                      <span className="form-sublabel">
                        浏览器硬件指纹隔离（Canvas 2D · WebGL · AudioContext）
                      </span>
                      <span
                        className={`fingerprint-seed-badge mono-text ${
                          modalForm.fingerprintIsolationEnabled ? 'enabled' : 'disabled'
                        }`}
                        data-testid="modal-fingerprint-summary"
                        title={
                          modalForm.fingerprintIsolationEnabled
                            ? `持久化确定性指纹种子: ${modalForm.fingerprintSeed}`
                            : `指纹微扰已关闭（保留种子: ${modalForm.fingerprintSeed}）`
                        }
                      >
                        FP: {formatFingerprintSummary(modalForm.fingerprintSeed)}
                        {!modalForm.fingerprintIsolationEnabled ? ' (已关闭)' : ''}
                      </span>
                    </div>
                    <span className="fingerprint-tuning-hint">
                      主帧与 iframe 确定性微扰 · 同笼跨刷新跨重启永久恒定 · 保留真实 Apple Metal 显卡标识
                    </span>
                  </div>

                  <div className="fingerprint-tuning-controls">
                    <label className="fingerprint-enable-toggle">
                      <input
                        type="checkbox"
                        data-testid="modal-fingerprint-toggle"
                        checked={modalForm.fingerprintIsolationEnabled}
                        onChange={(e) =>
                          setModalForm({
                            ...modalForm,
                            fingerprintIsolationEnabled: e.target.checked
                          })
                        }
                      />
                      <span>启用独立指纹</span>
                    </label>
                    <button
                      type="button"
                      className="btn-probe fingerprint-reset-btn"
                      data-testid="modal-fingerprint-reset-btn"
                      disabled={modalSaving}
                      onClick={() =>
                        setModalForm((prev) => {
                          if (!prev) {
                            return prev;
                          }
                          const otherCageSeeds = Object.values(state?.cages ?? {})
                            .filter((c) => c.id !== prev.editId)
                            .map((c) => c.profile.fingerprintSeed)
                            .filter((s): s is string => Boolean(s));
                          return {
                            ...prev,
                            fingerprintSeed: generateBrowserFingerprintSeedHex([
                              ...otherCageSeeds,
                              prev.fingerprintSeed
                            ])
                          };
                        })
                      }
                      title="重新生成 64 位随机十六进制指纹种子（保存后立即对本笼生效）"
                    >
                      重置指纹种子
                    </button>
                  </div>
                </div>
              </div>

              {/* Step 4: VirtioFS Authorized Workspace Mounts */}
              <div className="form-section proxy-box" data-testid="modal-workspace-mounts-section">
                <div className="proxy-box-header">
                  <label className="form-label">
                    4. 授权本地项目目录挂载（VirtioFS 仅挂载至本笼 /workspace/&lt;名称&gt;，跨笼物理隔离）
                  </label>
                  <button
                    type="button"
                    data-testid="modal-add-workspace-btn"
                    className="btn-probe"
                    disabled={modalSaving}
                    onClick={() => void handlePickWorkspaceDirectory()}
                  >
                    + 选择本地项目目录…
                  </button>
                </div>

                {modalForm.workspaceMounts.length === 0 ? (
                  <div className="workspace-empty-hint" data-testid="modal-workspace-empty">
                    尚未授权任何宿主机目录（笼内 <code>/workspace</code> 为空，绝不暴露宿主机{' '}
                    <code>~</code> 或 <code>~/.ssh</code>）。
                  </div>
                ) : (
                  <div className="workspace-mount-list" data-testid="modal-workspace-list">
                    {modalForm.workspaceMounts.map((ws) => (
                      <div
                        key={ws.id}
                        className="workspace-mount-item"
                        data-testid={`workspace-mount-row-${ws.name}`}
                      >
                        <div className="workspace-mount-paths">
                          <div className="workspace-guest-row">
                            <span className="workspace-prefix mono-text">/workspace/</span>
                            <input
                              type="text"
                              className="form-input workspace-name-input mono-text"
                              value={ws.name}
                              onChange={(e) =>
                                handleUpdateWorkspaceMountInModal(ws.id, { name: e.target.value })
                              }
                              pattern="^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"
                              title="单级安全目录名（字母、数字、.、_、-）"
                              required
                            />
                          </div>
                          <div className="workspace-host-path mono-text" title={ws.hostPath}>
                            宿主机: {ws.hostPath}
                          </div>
                        </div>

                        <div className="workspace-mount-controls">
                          <label className="workspace-ro-toggle" title="双层强制只读（VZSharedDirectory + Guest RO bind-mount）">
                            <input
                              type="checkbox"
                              checked={ws.readOnly}
                              onChange={(e) =>
                                handleUpdateWorkspaceMountInModal(ws.id, {
                                  readOnly: e.target.checked
                                })
                              }
                            />
                            <span>只读</span>
                          </label>
                          <button
                            type="button"
                            data-testid={`workspace-remove-${ws.name}`}
                            className="workspace-remove-btn"
                            onClick={() => handleRemoveWorkspaceMountInModal(ws.id)}
                            title="移除并卸载此目录"
                          >
                            移除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {modalError &&
                (isKeychainLockedErrorMessage(modalError) ? (
                  <KeychainLockedGuideCard errorMessage={modalError} />
                ) : (
                  <div className="modal-error-banner" data-testid="modal-error-banner">
                    {modalError}
                  </div>
                ))}

              <div className="modal-footer">
                <div>
                  {modalForm.mode === 'edit' && modalForm.editId && (
                    <button
                      type="button"
                      data-testid="modal-delete-cage-btn"
                      className="btn-delete"
                      disabled={modalSaving || deleteCageBusy}
                      onClick={() => handleDeleteProfileInModal()}
                    >
                      <IconTrash size={12} />
                      <span>删除此笼子（含 Keychain 凭证）</span>
                    </button>
                  )}
                </div>
                <div className="modal-footer-right">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={modalSaving}
                    onClick={closeModal}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn-primary"
                    data-testid="modal-save-btn"
                    disabled={modalSaving}
                  >
                    {modalSaving
                      ? '正在保存…'
                      : modalForm.mode === 'create'
                        ? '保存并启动锁区预检'
                        : '保存配置并重新预检'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {proxyPoolModalOpen && (
        <ProxyPoolManagerModal
          open={proxyPoolModalOpen}
          pool={proxyPool}
          onPoolChange={(nextPool) => {
            setProxyPool(nextPool);
            setProxyPoolLoaded(true);
          }}
          onClose={() => setProxyPoolModalOpen(false)}
          onCreateCageWithNode={(node) => openCreateModalWithNode(node)}
        />
      )}

      {syncModalOpen && (
        <CageSyncModal
          open={syncModalOpen}
          focusCageId={syncModalFocusCageId}
          initialStatus={syncStatusSnapshot}
          onClose={() => {
            setSyncModalOpen(false);
            setSyncModalFocusCageId(null);
          }}
          onSyncStatusChange={(nextSync) => setSyncStatusSnapshot(nextSync)}
          onWorkbenchStateRestored={(nextWorkbench) => {
            setState(nextWorkbench);
            void window.gulugulu
              .proxyPoolList()
              .then((p) => {
                setProxyPool(p);
                setProxyPoolLoaded(true);
              })
              .catch(() => {});
          }}
        />
      )}

      {guideModalOpen && (
        <EngineAndGuideModal
          onboarding={state?.onboarding}
          onClose={() => setGuideModalOpen(false)}
        />
      )}

      {quitGuardAbortedNotice && (
        <div
          className="modal-error-banner"
          data-testid="quit-guard-aborted-banner"
          role="alert"
        >
          <span>{quitGuardAbortedNotice}</span>
          <button
            type="button"
            className="btn-secondary"
            data-testid="quit-guard-aborted-dismiss-btn"
            onClick={() => setQuitGuardAbortedNotice(null)}
          >
            知道了
          </button>
        </div>
      )}

      {/* =====================================================================
          Secondary Confirmation Modal for Deleting a Google Account Cage
         ===================================================================== */}
      {deleteCageConfirmState && (() => {
        const targetCage = state?.cages[deleteCageConfirmState.cageId] ?? null;
        const cleanTargetName = targetCage ? stripLeadingFlagEmoji(targetCage.profile.name) : '';
        const cageDisplayName = targetCage
          ? cleanTargetName.endsWith(`(${targetCage.profile.countryCode})`)
            ? `${targetCage.profile.flag} ${cleanTargetName}`
            : `${targetCage.profile.flag} ${cleanTargetName} (${targetCage.profile.countryCode})`
          : deleteCageConfirmState.cageId;
        const activePtyCount = (targetCage?.ptySessions ?? []).filter(
          (s) => !s.exited
        ).length;
        const dirtyDraftsForCage =
          editorPanelRef.current?.listDirtyDrafts({
            cageId: deleteCageConfirmState.cageId
          }) ?? [];
        const mountNames = (targetCage?.profile.workspaceMounts ?? []).map(
          (m) => m.name
        );

        return (
          <div
            className="modal-overlay confirm-modal-overlay"
            data-testid="delete-cage-confirm-modal"
            data-target-cage-id={deleteCageConfirmState.cageId}
          >
            <div
              className="modal-panel confirm-dialog-panel delete-cage-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="delete-cage-dialog-title"
            >
              <div className="modal-header confirm-dialog-header">
                <div className="confirm-dialog-heading">
                  <span className="confirm-dialog-badge danger" aria-hidden="true">
                    <IconTrash size={15} />
                  </span>
                  <div className="confirm-dialog-heading-text">
                    <h3 id="delete-cage-dialog-title">确认删除此谷歌笼子？</h3>
                    <p className="confirm-dialog-subtitle">
                      请核对下方影响范围清单，确认后此笼的隔离数据将无法找回。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  className="modal-close-btn"
                  disabled={deleteCageBusy}
                  onClick={() => setDeleteCageConfirmState(null)}
                  aria-label="取消并关闭"
                >
                  <IconCross size={12} />
                </button>
              </div>

              <div className="modal-body confirm-dialog-body">
                <dl className="confirm-facts-strip">
                  <div className="confirm-fact confirm-fact-name">
                    <dt>目标笼子</dt>
                    <dd data-testid="delete-cage-confirm-name">{cageDisplayName}</dd>
                  </div>
                  <div className="confirm-fact">
                    <dt>活跃终端会话</dt>
                    <dd className="mono-text" data-testid="delete-cage-active-pty-count">
                      {activePtyCount}
                    </dd>
                  </div>
                  <div className={`confirm-fact ${dirtyDraftsForCage.length > 0 ? 'warn' : ''}`}>
                    <dt>未保存代码草稿</dt>
                    <dd className="mono-text" data-testid="delete-cage-dirty-count">
                      {dirtyDraftsForCage.length}
                    </dd>
                  </div>
                </dl>

                <section className="delete-impact-panel" aria-label="删除影响范围清单">
                  <div className="delete-impact-head">删除影响范围清单</div>
                  <ul className="delete-impact-list">
                    <li
                      className="delete-impact-row keep"
                      data-testid="delete-cage-mac-mount-notice"
                    >
                      <span className="delete-impact-icon" aria-hidden="true">
                        <IconCheckCircle size={15} />
                      </span>
                      <div className="delete-impact-content">
                        <div className="delete-impact-title">
                          <span className="delete-impact-tag keep">不会删除</span>
                          <span>Mac 本地项目目录 · 仅卸载挂载，宿主机源码 100% 保留</span>
                        </div>
                        <p className="delete-impact-desc">
                          {mountNames.length > 0
                            ? `${mountNames.map((n) => `/workspace/${n}`).join('、')} 仅解除容器映射，Mac 上的项目源代码文件不会被触碰。`
                            : '此笼当前未挂载本地项目目录；即使存在挂载也只解除映射，绝不删除 Mac 上的任何文件。'}
                        </p>
                      </div>
                    </li>

                    <li
                      className="delete-impact-row purge"
                      data-testid="delete-cage-purge-warning"
                    >
                      <span className="delete-impact-icon" aria-hidden="true">
                        <IconAlertTriangle size={15} />
                      </span>
                      <div className="delete-impact-content">
                        <div className="delete-impact-title">
                          <span className="delete-impact-tag purge">永久销毁</span>
                          <span>彻底删除笼内数据（不可恢复）</span>
                        </div>
                        <ul className="delete-impact-bullets">
                          <li>浏览器分区 Cookie 与 Google 登录态</li>
                          <li>Linux 笼内持久化 Home</li>
                          <li>CLI 登录凭证</li>
                          <li>笼子配置</li>
                          <li>macOS Keychain 代理密码</li>
                        </ul>
                      </div>
                    </li>
                  </ul>
                </section>

                {deleteCageConfirmState.errorMessage && (
                  <div
                    className="modal-error-banner"
                    data-testid="delete-cage-error-banner"
                    role="alert"
                  >
                    笼内持久化数据清理未完成，已为您保留笼子配置以便安全重试：
                    {deleteCageConfirmState.errorMessage}
                  </div>
                )}

                <div className="modal-footer confirm-dialog-footer">
                  <button
                    ref={deleteCageCancelBtnRef}
                    type="button"
                    autoFocus
                    data-testid="delete-cage-cancel-btn"
                    className="btn-secondary"
                    disabled={deleteCageBusy}
                    onClick={() => setDeleteCageConfirmState(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    data-testid="delete-cage-confirm-btn"
                    className="btn-danger-primary"
                    disabled={deleteCageBusy}
                    onClick={() => void handleConfirmDeleteCageModal()}
                  >
                    {dirtyDraftsForCage.length > 0
                      ? `下一步：处理 ${dirtyDraftsForCage.length} 个未保存草稿…`
                      : '确认彻底删除笼子'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* =====================================================================
          Unified Unsaved Drafts Interception Modal (Before Quit / Unmount / Delete Cage)
         ===================================================================== */}
      {unsavedGuardState && (
        <div
          className="modal-overlay confirm-modal-overlay"
          data-testid="unsaved-drafts-guard-modal"
          data-guard-kind={unsavedGuardState.kind}
        >
          <div
            className="modal-panel confirm-dialog-panel unsaved-guard-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="unsaved-guard-dialog-title"
          >
            <div className="modal-header confirm-dialog-header">
              <div className="confirm-dialog-heading">
                <span className="confirm-dialog-badge warn" aria-hidden="true">
                  <IconAlertTriangle size={15} />
                </span>
                <div className="confirm-dialog-heading-text">
                  <h3 id="unsaved-guard-dialog-title">{unsavedGuardState.title}</h3>
                  <p className="confirm-dialog-subtitle">
                    {unsavedGuardState.drafts.length} 个文件尚有未保存修改
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                disabled={unsavedGuardState.busy}
                onClick={handleUnsavedGuardCancel}
                aria-label="取消"
              >
                <IconCross size={12} />
              </button>
            </div>

            <div className="modal-body confirm-dialog-body">
              <p className="confirm-lead-text">{unsavedGuardState.description}</p>

              <div
                className="unsaved-drafts-list"
                data-testid="unsaved-drafts-list"
              >
                {unsavedGuardState.drafts.map((item) => {
                  const isBackgroundCage =
                    Boolean(state?.activeCageId) &&
                    item.cageId !== state?.activeCageId;
                  return (
                    <div
                      key={item.tabKey}
                      className="unsaved-draft-row"
                      data-testid="unsaved-draft-item"
                      data-cage-id={item.cageId}
                      data-mount-id={item.mountId}
                      data-rel-path={item.relativePath}
                    >
                      <span className="unsaved-draft-cage">
                        {item.cageFlag} {item.cageName}
                        {isBackgroundCage ? ' (后台笼)' : ''}
                      </span>
                      <code className="unsaved-draft-path mono-text">
                        {item.mountName}/{item.relativePath}
                      </code>
                      {item.diskDeleted && (
                        <span className="unsaved-draft-tag danger">磁盘已删</span>
                      )}
                      {item.hasConflict && (
                        <span className="unsaved-draft-tag warn">外部冲突</span>
                      )}
                      {(item.readOnly || item.nonUtf8ReadOnly) && (
                        <span className="unsaved-draft-tag warn">只读保护</span>
                      )}
                    </div>
                  );
                })}
              </div>

              {unsavedGuardState.errorMessage && (
                <div
                  className="modal-error-banner"
                  data-testid="unsaved-guard-error-banner"
                >
                  {unsavedGuardState.errorMessage}
                </div>
              )}

              <div className="modal-footer confirm-dialog-footer">
                <button
                  ref={unsavedGuardCancelBtnRef}
                  type="button"
                  autoFocus
                  data-testid="unsaved-guard-cancel-btn"
                  className="btn-secondary"
                  disabled={unsavedGuardState.busy}
                  onClick={handleUnsavedGuardCancel}
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="unsaved-guard-discard-btn"
                  className="btn-delete"
                  disabled={unsavedGuardState.busy}
                  onClick={() => void handleUnsavedGuardDiscardAndContinue()}
                >
                  放弃修改并继续
                </button>
                <button
                  type="button"
                  data-testid="unsaved-guard-save-all-btn"
                  className="btn-primary"
                  disabled={unsavedGuardState.busy}
                  onClick={() => void handleUnsavedGuardSaveAllAndContinue()}
                >
                  {unsavedGuardState.busy ? '正在保存…' : '保存全部并继续'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
