import type { RegionPreset } from './regionPresets';

export type CageId = string;

export type ProxyProtocol = 'socks5' | 'http' | 'mock';

export type RelayProxyProtocol = 'socks5' | 'http';

export type ProxyRoutingMode = 'single' | 'chain';

export type ProxyHopSource = 'manual' | 'pool';

export type ProxySourceKind = 'client' | 'subscription' | 'file' | 'links';

export interface ProxySkippedIssue {
  nodeName?: string;
  protocol?: string;
  reason: string;
}

/**
 * Display-only metadata returned by `proxy-pool:scan-clients`.
 * NEVER contains local filesystem paths, subscription URLs, or proxy credentials/UUIDs/keys.
 */
export interface DiscoveredProxyConfig {
  id: string;
  sessionHandleId: string;
  client: string;
  name: string;
  current: boolean;
  nodeCount: number;
  skippedCount: number;
  refreshable: boolean;
  warning?: string;
  error?: string;
}

export interface ProxyClientScanResult {
  sessionHandleId: string;
  scannedAt: string;
  configs: DiscoveredProxyConfig[];
}

export interface ProxySourceSummary {
  id: string;
  kind: ProxySourceKind;
  name: string;
  clientName?: string;
  subscriptionHost?: string;
  refreshable: boolean;
  nodeCount: number;
  skippedCount: number;
  skippedIssues: ProxySkippedIssue[];
  createdAt: string;
  updatedAt: string;
  lastRefreshedAt?: string;
}

export type ProxySource = ProxySourceSummary;

/**
 * Redacted node summary exposed to the renderer process.
 * Strictly zero passwords, UUIDs, PSKs, private keys, or raw subscription URLs.
 */
export interface ProxyNodeSummary {
  id: string;
  sourceId: string;
  sourceName: string;
  clientName?: string;
  name: string;
  type: string;
  serverMasked: string;
  serverFingerprint?: string;
  usesVisionFlow?: boolean;
  port: number;
  countryCodeHint: string | null;
  hasImportedChain: boolean;
  latencyMs: number | null;
  lastTestedAt: string | null;
}

export interface ProxyPoolSnapshot {
  sources: ProxySourceSummary[];
  nodes: ProxyNodeSummary[];
  totalNodes: number;
  updatedAt: string;
}

export interface ProxyPoolImportDiscoveredInput {
  sessionHandleId?: string;
  configId: string;
  name?: string;
}

export interface ProxyPoolImportUrlInput {
  url: string;
  name?: string;
}

export interface ProxyPoolImportFileInput {
  filePath?: string;
  name?: string;
}

export interface ProxyPoolImportLinksInput {
  content: string;
  name?: string;
}

export interface ProxyPoolImportResult {
  ok: boolean;
  canceled?: boolean;
  source: ProxySourceSummary | null;
  importedNodes: ProxyNodeSummary[];
  importedCount: number;
  skippedCount: number;
  skippedIssues: ProxySkippedIssue[];
  warning?: string;
  pool: ProxyPoolSnapshot;
}

export interface ProxyPoolDeleteSourceResult {
  ok: boolean;
  deletedSourceId: string;
  removedNodeCount: number;
  pool: ProxyPoolSnapshot;
}

export interface ProxyLatencyTestInput {
  nodeIds?: string[];
  sourceId?: string;
  url?: string;
  timeoutMs?: number;
  concurrency?: number;
}

export interface ProxyNodeLatencyItem {
  nodeId: string;
  ok: boolean;
  latencyMs: number | null;
  error?: string;
  testedAt: string;
}

export interface ProxyLatencyTestResult {
  results: ProxyNodeLatencyItem[];
  pool: ProxyPoolSnapshot;
}

export interface HostPhysicalNicInfo {
  name: string;
  ipv4: string;
  mac?: string;
  isDefaultRoute: boolean;
  displayName: string;
}

export interface EgressNicSnapshot {
  configuredInterface: string;
  effectiveInterface: string | null;
  nicBindDisabledForTest: boolean;
  candidates: HostPhysicalNicInfo[];
}

export interface MihomoEngineStatusSnapshot {
  running: boolean;
  pid: number | null;
  mixedPort: number | null;
  binaryPath: string;
  binaryExists: boolean;
  version: string;
  activeRouteCount: number;
  activeCageIds: CageId[];
  configuredEgressInterface: string;
  effectiveEgressInterface: string | null;
  nicBindDisabledForTest: boolean;
  lastReloadedAt: string | null;
  lastError: string | null;
}

export type ResolvedThemeMode = 'dark' | 'light';

export type ThemePreference = 'system' | 'light' | 'dark';

export type ThemeMode = ResolvedThemeMode;

export type WorkspaceLayoutMode = 'web' | 'split' | 'code';

export type SplitBrowserPosition = 'right' | 'left';

export type CodeStackOrder = 'editor-top' | 'terminal-top';

export type CodeModeOrientation = 'vertical' | 'horizontal';

export type CodeModeOrder = 'editor-first' | 'terminal-first';

export type LayoutActionKind = 'toggle-file-tree' | 'toggle-editor' | 'toggle-suspend-web';

export interface WorkbenchLayoutState {
  layoutMode: WorkspaceLayoutMode;
  browserSplitRatio: number;
  fileTreeWidth: number;
  fileTreeVisible: boolean;
  editorSplitRatio: number;
  editorVisible: boolean;
  suspendWebInCodeMode: boolean;
  splitBrowserPosition: SplitBrowserPosition;
  codeStackOrder: CodeStackOrder;
  codeModeOrientation: CodeModeOrientation;
  codeModeOrder: CodeModeOrder;
  codeModeHorizontalRatio: number;
}

export const MIN_FILE_TREE_WIDTH_PX = 180;
export const MAX_FILE_TREE_WIDTH_PX = 380;
export const MIN_BROWSER_SPLIT_RATIO = 0.22;
export const MAX_BROWSER_SPLIT_RATIO = 0.72;
export const MIN_EDITOR_SPLIT_RATIO = 0.18;
export const MAX_EDITOR_SPLIT_RATIO = 0.75;
export const MIN_CODE_MODE_HORIZONTAL_RATIO = 0.25;
export const MAX_CODE_MODE_HORIZONTAL_RATIO = 0.75;

export const DEFAULT_WORKBENCH_LAYOUT_STATE: WorkbenchLayoutState = {
  layoutMode: 'web',
  browserSplitRatio: 0.42,
  fileTreeWidth: 200,
  fileTreeVisible: true,
  editorSplitRatio: 0.34,
  editorVisible: true,
  suspendWebInCodeMode: true,
  splitBrowserPosition: 'right',
  codeStackOrder: 'editor-top',
  codeModeOrientation: 'vertical',
  codeModeOrder: 'editor-first',
  codeModeHorizontalRatio: 0.55
};

export function isWorkspaceLayoutMode(value: unknown): value is WorkspaceLayoutMode {
  return value === 'web' || value === 'split' || value === 'code';
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function sanitizeWorkbenchLayoutState(
  raw?: Partial<WorkbenchLayoutState> | null,
  base: WorkbenchLayoutState = DEFAULT_WORKBENCH_LAYOUT_STATE
): WorkbenchLayoutState {
  if (!raw || typeof raw !== 'object') {
    return { ...base };
  }
  const layoutMode: WorkspaceLayoutMode = isWorkspaceLayoutMode(raw.layoutMode)
    ? raw.layoutMode
    : base.layoutMode;

  const rawBrowserRatio = Number(raw.browserSplitRatio);
  const browserSplitRatio = Number.isFinite(rawBrowserRatio)
    ? Number(
        Math.min(
          MAX_BROWSER_SPLIT_RATIO,
          Math.max(MIN_BROWSER_SPLIT_RATIO, rawBrowserRatio)
        ).toFixed(4)
      )
    : base.browserSplitRatio;

  const rawTreeWidth = Number(raw.fileTreeWidth);
  const fileTreeWidth = Number.isFinite(rawTreeWidth)
    ? Math.round(
        Math.min(MAX_FILE_TREE_WIDTH_PX, Math.max(MIN_FILE_TREE_WIDTH_PX, rawTreeWidth))
      )
    : base.fileTreeWidth;

  const fileTreeVisible =
    typeof raw.fileTreeVisible === 'boolean' ? raw.fileTreeVisible : base.fileTreeVisible;

  const rawEditorRatio = Number(raw.editorSplitRatio);
  const editorSplitRatio = Number.isFinite(rawEditorRatio)
    ? Number(
        Math.min(
          MAX_EDITOR_SPLIT_RATIO,
          Math.max(MIN_EDITOR_SPLIT_RATIO, rawEditorRatio)
        ).toFixed(4)
      )
    : base.editorSplitRatio;

  const editorVisible =
    typeof raw.editorVisible === 'boolean' ? raw.editorVisible : base.editorVisible;

  const suspendWebInCodeMode =
    typeof raw.suspendWebInCodeMode === 'boolean'
      ? raw.suspendWebInCodeMode
      : base.suspendWebInCodeMode;

  const splitBrowserPosition: SplitBrowserPosition =
    raw.splitBrowserPosition === 'left' || raw.splitBrowserPosition === 'right'
      ? raw.splitBrowserPosition
      : base.splitBrowserPosition;

  const codeStackOrder: CodeStackOrder =
    raw.codeStackOrder === 'terminal-top' || raw.codeStackOrder === 'editor-top'
      ? raw.codeStackOrder
      : base.codeStackOrder;

  const codeModeOrientation: CodeModeOrientation =
    raw.codeModeOrientation === 'horizontal' || raw.codeModeOrientation === 'vertical'
      ? raw.codeModeOrientation
      : base.codeModeOrientation;

  const codeModeOrder: CodeModeOrder =
    raw.codeModeOrder === 'terminal-first' || raw.codeModeOrder === 'editor-first'
      ? raw.codeModeOrder
      : base.codeModeOrder;

  const rawCodeHorizRatio = Number(raw.codeModeHorizontalRatio);
  const codeModeHorizontalRatio = Number.isFinite(rawCodeHorizRatio)
    ? Number(
        Math.min(
          MAX_CODE_MODE_HORIZONTAL_RATIO,
          Math.max(MIN_CODE_MODE_HORIZONTAL_RATIO, rawCodeHorizRatio)
        ).toFixed(4)
      )
    : base.codeModeHorizontalRatio;

  return {
    layoutMode,
    browserSplitRatio,
    fileTreeWidth,
    fileTreeVisible,
    editorSplitRatio,
    editorVisible,
    suspendWebInCodeMode,
    splitBrowserPosition,
    codeStackOrder,
    codeModeOrientation,
    codeModeOrder,
    codeModeHorizontalRatio
  };
}

export type CageContextAction =
  | 'open-terminal'
  | 'launch-agy'
  | 'launch-claude'
  | 'launch-codex'
  | 'sync-backup'
  | 'edit'
  | 'retry-preflight'
  | 'hibernate'
  | 'wake'
  | 'toggle-kill-switch'
  | 'delete';

export type AiCliToolId = 'agy' | 'claude' | 'codex';

export const AI_CLI_TOOL_IDS: readonly AiCliToolId[] = [
  'agy',
  'claude',
  'codex'
] as const;

export function isAiCliToolId(value: unknown): value is AiCliToolId {
  return value === 'agy' || value === 'claude' || value === 'codex';
}

export interface AiCliToolDefinition {
  readonly id: AiCliToolId;
  readonly name: string;
  readonly tabTitle: string;
  readonly icon: string;
  readonly preinstalled: boolean;
  readonly binaryName: string;
  readonly preinstalledBinaryPath: string | null;
  readonly npmPackage: string | null;
  readonly credentialPaths: readonly string[];
  readonly loginDomain: string;
}

export const AI_CLI_TOOLS: readonly AiCliToolDefinition[] = [
  {
    id: 'agy',
    name: 'Antigravity',
    tabTitle: '✦ Antigravity',
    icon: '✦',
    preinstalled: true,
    binaryName: 'agy',
    preinstalledBinaryPath: '/usr/local/bin/agy',
    npmPackage: null,
    credentialPaths: ['~/.gemini/antigravity-cli'],
    loginDomain: 'accounts.google.com'
  },
  {
    id: 'claude',
    name: 'Claude Code',
    tabTitle: 'Claude',
    icon: '◈',
    preinstalled: false,
    binaryName: 'claude',
    preinstalledBinaryPath: null,
    npmPackage: '@anthropic-ai/claude-code',
    credentialPaths: ['~/.claude', '~/.claude.json'],
    loginDomain: 'claude.ai'
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    tabTitle: 'Codex',
    icon: '⌘',
    preinstalled: false,
    binaryName: 'codex',
    preinstalledBinaryPath: null,
    npmPackage: '@openai/codex',
    credentialPaths: ['~/.codex'],
    loginDomain: 'auth.openai.com'
  }
] as const;

export const AI_CLI_TOOLS_BY_ID: Readonly<Record<AiCliToolId, AiCliToolDefinition>> = {
  agy: AI_CLI_TOOLS[0],
  claude: AI_CLI_TOOLS[1],
  codex: AI_CLI_TOOLS[2]
};

export interface CageCliToolStatus {
  id: AiCliToolId;
  name: string;
  tabTitle: string;
  icon: string;
  preinstalled: boolean;
  binaryName: string;
  npmPackage: string | null;
  credentialPaths: string[];
  loginDomain: string;
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  pathConfigured: boolean;
}

export type PtyCliAction = 'launch' | 'install' | 'upgrade';

export type TerminalTabPreset = 'agy' | 'claude' | 'codex' | 'bash' | 'custom';

export interface PtySessionSnapshot {
  sessionId: string;
  cageId: CageId;
  title: string;
  preset: TerminalTabPreset;
  cwd: string;
  guestPid: number;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
  createdAt: string;
}

export interface CreatePtySessionInput {
  cageId?: CageId;
  preset?: TerminalTabPreset;
  cliAction?: PtyCliAction;
  action?: PtyCliAction;
  title?: string;
  cols?: number;
  rows?: number;
  cwd?: string;
  argv?: string[];
  env?: Record<string, string>;
}

export interface PtyDataEvent {
  sessionId: string;
  cageId: CageId;
  data: Uint8Array;
}

export interface PtyExitEvent {
  sessionId: string;
  cageId: CageId;
  exitCode: number;
}

export interface HostMemoryFootprintSnapshot {
  electronPids: number[];
  electronProcessCount: number;
  electronPhysFootprintBytes: number;
  electronPhysFootprintMB: number;
  electronResidentBytes: number;
  electronResidentMB: number;
  daemonPid: number;
  daemonPhysFootprintBytes: number;
  daemonPhysFootprintMB: number;
  vmServicePid: number | null;
  vmServicePhysFootprintBytes: number;
  vmServicePhysFootprintMB: number;
  vmRunning: boolean;
  vmState: string;
  totalPhysFootprintBytes: number;
  totalPhysFootprintMB: number;
  totalPhysFootprintGB: number;
  totalResidentBytes: number;
  totalResidentMB: number;
  budgetLimitMB: number;
  withinBudget: boolean;
  sampledAt: string;
}

export interface EngineRuntimeStatus {
  daemonPid: number | null;
  vmState: string;
  vmRunning: boolean;
  coldBootSeconds: number | null;
  activeGatewayCount: number;
}

export type OnboardingPhase =
  | 'idle'
  | 'checking'
  | 'fetching-manifest'
  | 'downloading'
  | 'paused'
  | 'verifying-archive'
  | 'extracting'
  | 'verifying-artifacts'
  | 'files-verified'
  | 'starting-engine'
  | 'ready'
  | 'error';

export type EngineResolutionSource =
  | 'explicit-cli'
  | 'userdata-engine'
  | 'dev-repo'
  | 'download'
  | 'offline-archive'
  | 'offline-directory'
  | 'none';

export interface OnboardingHardwareCheckItem {
  id: 'apple-silicon' | 'macos-version' | 'builtin-virtualization' | 'disk-space';
  ok: boolean;
  title: string;
  summary: string;
  detail: string;
}

export interface OnboardingEnvironmentCheck {
  allPassed: boolean;
  arch: string;
  cpuModel: string;
  isAppleSilicon: boolean;
  darwinRelease: string;
  darwinMajor: number;
  macosVersion: string;
  isMacosSupported: boolean;
  engineHostBinaryPath: string;
  engineHostExists: boolean;
  hasVirtualizationEntitlement: boolean;
  targetDiskPath: string;
  availableDiskBytes: number;
  availableDiskGB: number;
  recommendedDiskBytes: number;
  recommendedDiskGB: number;
  hasEnoughDiskSpace: boolean;
  items: OnboardingHardwareCheckItem[];
  checkedAt: string;
}

export interface EngineArtifactManifestEntry {
  filename: string;
  sizeBytes: number;
  sha256: string;
  compression?: string;
  downloadUrl?: string;
}

export interface EngineManifestSummary {
  schemaVersion: number;
  name: string;
  imageVersion: string;
  headless: boolean;
  architecture: string;
  kernelVersion: string;
  sourceDigest?: string;
  builtAtUTC?: string;
  archive: EngineArtifactManifestEntry;
  artifacts: {
    vmlinuz: EngineArtifactManifestEntry;
    initrd: EngineArtifactManifestEntry;
    rootfs: EngineArtifactManifestEntry;
  };
  components: Record<string, string>;
}

export interface OnboardingProgressPayload {
  phase: OnboardingPhase;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  resumedFromBytes: number;
  canResume: boolean;
  canRetryBoot?: boolean;
  message: string;
  error: string | null;
  errorCode?: string | null;
  archiveFilename?: string | null;
  imageVersion?: string | null;
  manifestUrl?: string | null;
  archiveUrl?: string | null;
  httpStatusCode?: number | null;
  usedHttpRange206?: boolean;
  updatedAt: string;
}

export interface OnboardingStateSnapshot {
  onboardingRequired: boolean;
  onboardingActive: boolean;
  onboardingCompleted: boolean;
  completedAt: string | null;
  simulateFreshInstall: boolean;
  existingCageCount?: number;
  legacyEngineUpgrade?: boolean;
  engineInstalled: boolean;
  engineFilesVerified?: boolean;
  engineReady?: boolean;
  engineSource: EngineResolutionSource;
  activeEngineDir: string | null;
  userDataEngineDir: string;
  stagingDir: string;
  defaultManifestUrl: string;
  effectiveManifestUrl: string;
  customManifestUrl: string;
  installedManifest: EngineManifestSummary | null;
  environmentCheck: OnboardingEnvironmentCheck;
  progress: OnboardingProgressPayload;
}

export interface OnboardingStartDownloadInput {
  manifestUrl?: string;
}

export interface OnboardingPickedOfflineSource {
  kind: 'archive' | 'directory';
  archivePath?: string;
  manifestPath: string;
  directoryPath?: string;
}

export interface OnboardingOfflineImportInput {
  archivePath?: string;
  manifestPath?: string;
  directoryPath?: string;
}

export interface OnboardingVerifyEngineResult {
  ok: boolean;
  engineDir: string | null;
  manifest: EngineManifestSummary | null;
  elapsedMs: number;
  error: string | null;
}

export interface OnboardingCompleteInput {
  mode: 'create-cage' | 'demo-cages' | 'skip-to-workbench';
  profile?: CreateCageProfileInput;
}

export interface OnboardingCompleteResult {
  ok: boolean;
  activeCageId: CageId;
  preflight: PreflightResult | null;
  onboarding: OnboardingStateSnapshot;
  state: WorkbenchStateSnapshot;
}

export interface BookmarkPreset {
  id: string;
  label: string;
  url: string;
  icon: string;
}

export const DEFAULT_REAL_NEW_TAB_URL = 'https://www.google.com/';

export const PRESET_BOOKMARKS: BookmarkPreset[] = [
  {
    id: 'gemini',
    label: 'Gemini',
    url: 'https://gemini.google.com/app',
    icon: '✦'
  },
  {
    id: 'google-terms',
    label: '查账号归属地',
    url: 'https://policies.google.com/terms',
    icon: '🛡️'
  },
  {
    id: 'ip-purity',
    label: 'IP 纯净度检测',
    url: 'https://ip.net.coffee/claude/',
    icon: '🔍'
  }
];

export function sanitizeBookmarksList(raw: unknown): BookmarkPreset[] {
  if (!Array.isArray(raw)) {
    return PRESET_BOOKMARKS.map((b) => ({ ...b }));
  }
  const out: BookmarkPreset[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Partial<BookmarkPreset>;
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 40) : '';
    let url = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (!label || !url) {
      continue;
    }
    if (!/^https?:\/\//i.test(url)) {
      url = `https://${url}`;
    }
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 64)
        : `bm-${i + 1}-${Date.now().toString(36)}`;
    const icon =
      typeof rec.icon === 'string' && rec.icon.trim()
        ? rec.icon.trim().slice(0, 8)
        : '🔖';
    out.push({ id, label, url, icon });
  }
  return out;
}

export const MOCK_INSPECT_URL = 'http://whoami.cage.test/inspect';
export const MOCK_JSON_URL = 'http://whoami.cage.test/json';

export interface CageRegionPreset {
  id: CageId;
  name: string;
  flag: string;
  countryCode: string;
  countryName: string;
  timezone: string;
  locale: string;
  cdpLocale: string;
  acceptLanguage: string;
  defaultMockProxy: string;
  expectedMockIp: string;
  expectedMockDnsPop: string;
}

export const CAGE_PRESETS: Record<'cage-a' | 'cage-b', CageRegionPreset> = {
  'cage-a': {
    id: 'cage-a',
    name: 'Cage A (IN)',
    flag: '🇮🇳',
    countryCode: 'IN',
    countryName: 'India',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    cdpLocale: 'en_IN',
    acceptLanguage: 'en-IN,en;q=0.9',
    defaultMockProxy: 'mock://in',
    expectedMockIp: '103.21.244.10',
    expectedMockDnsPop: 'BOM-India'
  },
  'cage-b': {
    id: 'cage-b',
    name: 'Cage B (US)',
    flag: '🇺🇸',
    countryCode: 'US',
    countryName: 'United States',
    timezone: 'America/Los_Angeles',
    locale: 'en-US',
    cdpLocale: 'en_US',
    acceptLanguage: 'en-US,en;q=0.9',
    defaultMockProxy: 'mock://us',
    expectedMockIp: '104.28.14.20',
    expectedMockDnsPop: 'LAX-UnitedStates'
  }
};

/**
 * Authorized macOS local project directory mounted exclusively into a specific cage's
 * isolated `mntns` at `/workspace/<name>` via VirtioFS (`tag: "gulugulu-ws"`).
 */
export interface WorkspaceMount {
  id: string;
  name: string;
  hostPath: string;
  readOnly: boolean;
}

export interface WorkspaceMountInput {
  id?: string;
  name?: string;
  hostPath: string;
  readOnly?: boolean;
}

export type WorkspaceFsEntryKind = 'directory' | 'file';

export interface WorkspaceFsEntry {
  name: string;
  relativePath: string;
  kind: WorkspaceFsEntryKind;
  sizeBytes: number;
  mtimeMs: number;
  isSymlink: boolean;
}

/**
 * Real-time debounced macOS FSEvents change payload pushed from Electron main process
 * (`workspace-fs:changed`), driving both Step 3.2 partial tree refresh and Step 3.3
 * Monaco Editor external modification hot-reload / conflict detection.
 */
export interface WorkspaceFsChangedEvent {
  cageId: CageId;
  mountId: string;
  changedRelativePaths: string[];
  affectedDirs: string[];
  eventAtMs: number;
}

export interface WorkspaceSelectedFile {
  cageId: CageId;
  mountId: string;
  mountName: string;
  guestMountPath: string;
  relativePath: string;
  guestFullPath: string;
  name: string;
  sizeBytes: number;
  mtimeMs: number;
  readOnly: boolean;
  isSymlink: boolean;
}

export type WorkspaceTreeContextTargetKind = 'mount' | 'directory' | 'file';

export type WorkspaceTreeContextAction =
  | 'new-file'
  | 'new-folder'
  | 'rename'
  | 'reveal-in-finder'
  | 'refresh'
  | 'delete'
  | 'unmount';

export interface WorkspaceTreeContextMenuInput {
  cageId: CageId;
  mountId: string;
  mountName: string;
  relativePath: string;
  targetKind: WorkspaceTreeContextTargetKind;
  readOnly: boolean;
}

export interface WorkspaceFsListDirInput {
  cageId: CageId;
  mountId: string;
  relativePath?: string;
}

export interface WorkspaceFsCreateInput {
  cageId: CageId;
  mountId: string;
  relativePath: string;
}

export interface WorkspaceFsRenameInput {
  cageId: CageId;
  mountId: string;
  relativePath: string;
  newName?: string;
  newRelativePath?: string;
}

export interface WorkspaceFsDeleteInput {
  cageId: CageId;
  mountId: string;
  relativePath: string;
  permanentDeleteConfirmed?: boolean;
}

export interface WorkspaceFsDeleteResult {
  ok: boolean;
  deletedRelativePath: string;
  method?: 'trash' | 'rm';
  trashFailed?: boolean;
  trashError?: string;
  error?: string;
}

export interface WorkspaceFsRevealInput {
  cageId: CageId;
  mountId: string;
  relativePath?: string;
}

export interface WorkspaceFsRevealResult {
  ok: boolean;
  revealedHostPath: string;
  intercepted: boolean;
}

export const MAX_WORKSPACE_READ_FILE_BYTES = 5 * 1024 * 1024;
export const WORKSPACE_BINARY_SNIFF_BYTES = 8192;

export interface WorkspaceFsReadFileInput {
  cageId: CageId;
  mountId: string;
  relativePath: string;
  maxBytes?: number;
}

export interface WorkspaceFsReadFileResult {
  content: string;
  mtimeMs: number;
  sizeBytes: number;
  sha256: string;
  isBinary: boolean;
  tooLarge: boolean;
  detectedEncoding?: string;
  nonUtf8ReadOnly?: boolean;
  encodingWarning?: string;
}

export interface WorkspaceFsWriteFileInput {
  cageId: CageId;
  mountId: string;
  relativePath: string;
  content: string;
  expectedSha256?: string;
  /**
   * P0-04 Exclusive Restore Mode (`O_CREAT | O_EXCL` / `'wx'`):
   * Used when saving a tab previously marked `diskDeleted=true` (including batch "Save All & Continue").
   * If a same-named file has been recreated on disk by an external process, immediately returns
   * `{ ok: false, conflict: true, code: 'EEXIST', recreatedOnDisk: true, ... }` WITHOUT touching disk bytes!
   */
  createIfMissing?: boolean;
  /**
   * Explicit user-confirmed overwrite after reviewing an external modification/recreation conflict banner.
   */
  forceOverwrite?: boolean;
  force?: boolean;
  allowNonUtf8Overwrite?: boolean;
}

export type WorkspaceFsWriteFileResult =
  | {
      ok: true;
      conflict?: false;
      mtimeMs: number;
      sizeBytes: number;
      sha256: string;
    }
  | {
      ok: false;
      conflict: true;
      code?: 'EEXIST' | 'SHA256_MISMATCH' | 'DISK_DELETED';
      recreatedOnDisk?: boolean;
      diskDeleted?: boolean;
      diskContent: string;
      diskMtimeMs: number;
      diskSizeBytes?: number;
      diskSha256: string;
      diskIsBinary?: boolean;
      diskTooLarge?: boolean;
      diskDetectedEncoding?: string;
      diskNonUtf8ReadOnly?: boolean;
      error?: string;
    }
  | {
      ok: false;
      conflict?: false;
      nonUtf8ReadOnly: true;
      detectedEncoding: string;
      error: string;
    }
  | {
      ok: false;
      conflict?: false;
      nonUtf8ReadOnly?: false;
      editorLocked?: boolean;
      error: string;
    };

export interface UnsavedBeforeQuitCheckEvent {
  requestId: string;
  purpose?: 'quit-app' | 'install-update';
  lockEditorOnProceed?: boolean;
}

export interface UnsavedQuitGuardAbortedEvent {
  requestId: string;
  purpose: 'quit-app' | 'install-update';
  reason: string;
  message: string;
}

export interface UnsavedQuitGuardCancelledEvent {
  requestId: string;
  purpose?: 'quit-app' | 'install-update';
  reason?: string;
}

export interface UnsavedBeforeQuitAckPayload {
  requestId: string;
  dirtyCount: number;
}

export interface UnsavedBeforeQuitResponsePayload {
  requestId: string;
  decision: 'proceed' | 'cancel';
  reason?: string;
}

export interface CageRelayProxyDTO {
  protocol: RelayProxyProtocol;
  host: string;
  port: number;
  username?: string;
  hasPassword?: boolean;
}

/**
 * Redacted proxy configuration DTO returned to renderer / IPC callers.
 * NEVER contains a plaintext proxy password or credential-bearing full URL.
 */
export interface CageProfileProxyDTO {
  mode?: ProxyRoutingMode;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  relay?: CageRelayProxyDTO;
  exitSource?: ProxyHopSource;
  exitNodeId?: string;
  exitNodeName?: string;
  exitNodeProtocol?: string;
  relaySource?: ProxyHopSource;
  relayNodeId?: string;
  relayNodeName?: string;
  relayNodeProtocol?: string;
}

export type CageProxyConfig = CageProfileProxyDTO;

export const FINGERPRINT_SEED_HEX_REGEX = /^[0-9a-f]{64}$/i;

export function isValidFingerprintSeed(value: unknown): value is string {
  return typeof value === 'string' && FINGERPRINT_SEED_HEX_REGEX.test(value.trim());
}

export interface AppleSiliconHardwareProfile {
  readonly chip: string;
  readonly angleRenderer: string;
  readonly unmaskedVendor: string;
  readonly hardwareConcurrency: number;
}

export const APPLE_SILICON_UNMASKED_VENDOR = 'Google Inc. (Apple)';

/**
 * Authentic macOS Apple Silicon ANGLE Metal Renderer & matching CPU core-count pool.
 * Every entry is a real, mainstream Apple Silicon Mac configuration (zero fake NVIDIA/AMD/Intel GPUs),
 * ensuring 100% consistency with macOS Chrome UA & BotGuard while differentiating WebGL metadata
 * fingerprints (`UNMASKED_VENDOR_WEBGL ~ UNMASKED_RENDERER_WEBGL ~ VERSION ~ SHADING_LANGUAGE_VERSION`).
 */
export const APPLE_SILICON_HARDWARE_PROFILES: readonly AppleSiliconHardwareProfile[] = [
  {
    chip: 'Apple M1',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 8
  },
  {
    chip: 'Apple M1 Pro',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 10
  },
  {
    chip: 'Apple M1 Max',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 10
  },
  {
    chip: 'Apple M2',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 8
  },
  {
    chip: 'Apple M2 Pro',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 12
  },
  {
    chip: 'Apple M2 Max',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 12
  },
  {
    chip: 'Apple M3',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 8
  },
  {
    chip: 'Apple M3 Pro',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 12
  },
  {
    chip: 'Apple M3 Max',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 14
  },
  {
    chip: 'Apple M4',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 10
  },
  {
    chip: 'Apple M4 Pro',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 14
  },
  {
    chip: 'Apple M4 Max',
    angleRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)',
    unmaskedVendor: APPLE_SILICON_UNMASKED_VENDOR,
    hardwareConcurrency: 16
  }
] as const;

export function computeFingerprintSeedHashU32(seedHex: string): number {
  const clean = seedHex.trim().toLowerCase();
  const fmix32 = (h: number): number => {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  };
  let acc = 0x9e3779b9;
  for (let i = 0; i + 8 <= clean.length && i < 64; i += 8) {
    const word = parseInt(clean.slice(i, i + 8), 16) >>> 0;
    acc = fmix32(acc ^ word);
  }
  return acc >>> 0;
}

export function resolveFingerprintHardwareSlotIndex(seedHex: string): number {
  if (!isValidFingerprintSeed(seedHex)) {
    return 0;
  }
  return computeFingerprintSeedHashU32(seedHex) % APPLE_SILICON_HARDWARE_PROFILES.length;
}

export function resolveFingerprintHardwareProfile(seedHex: string): AppleSiliconHardwareProfile {
  return APPLE_SILICON_HARDWARE_PROFILES[resolveFingerprintHardwareSlotIndex(seedHex)];
}

export interface CageProfileDTO {
  id: CageId;
  name: string;
  countryCode: string;
  countryName: string;
  flag: string;
  timezone: string;
  locale: string;
  cdpLocale: string;
  acceptLanguage: string;
  startUrl: string;
  fingerprintSeed?: string;
  fingerprintIsolationEnabled?: boolean;
  bookmarks?: BookmarkPreset[];
  proxy: CageProfileProxyDTO;
  hasProxyPassword: boolean;
  hasRelayProxyPassword?: boolean;
  redactedProxyUrl: string;
  workspaceMounts: WorkspaceMount[];
  createdAt: string;
  updatedAt: string;
}

export type CageProfile = CageProfileDTO;

export interface RelayProxyConfigInput {
  protocol?: RelayProxyProtocol;
  host?: string;
  port?: number;
  username?: string;
  /**
   * Write-only secret field: stored directly into macOS Keychain (`cage:<id>:relay`)
   * in the main process and immediately discarded; NEVER written to profiles.json or echoed back.
   */
  password?: string;
  clearPassword?: boolean;
  proxyUrl?: string;
}

export interface ProxyConfigInput {
  mode?: ProxyRoutingMode;
  protocol?: ProxyProtocol;
  host?: string;
  port?: number;
  username?: string;
  /**
   * Write-only secret field: stored directly into macOS Keychain in the main process
   * and immediately discarded; NEVER written to profiles.json or echoed back.
   */
  password?: string;
  clearPassword?: boolean;
  /**
   * Optional convenience proxy URL (e.g. socks5://user:pass@host:port, http://host:port, mock://in).
   * Parsed in memory so password goes exclusively to macOS Keychain.
   */
  proxyUrl?: string;
  /**
   * Optional first-hop relay proxy configuration when `mode === 'chain'` (`Relay -> Exit -> Target`).
   */
  relay?: RelayProxyConfigInput | null;
  /**
   * Step 5.1 v1.1 Node Pool & Hybrid Chain hop sources (`'manual'` by default for 100% backward compatibility).
   */
  exitSource?: ProxyHopSource;
  exitNodeId?: string;
  exitNodeName?: string;
  exitNodeProtocol?: string;
  relaySource?: ProxyHopSource;
  relayNodeId?: string;
  relayNodeName?: string;
  relayNodeProtocol?: string;
}

export interface CreateCageProfileInput {
  id?: string;
  name: string;
  countryCode: string;
  countryName?: string;
  timezone?: string;
  locale?: string;
  acceptLanguage?: string;
  startUrl?: string;
  fingerprintSeed?: string;
  fingerprintIsolationEnabled?: boolean;
  proxy: ProxyConfigInput;
  workspaceMounts?: WorkspaceMountInput[];
}

export interface UpdateCageProfileInput {
  id: CageId;
  name?: string;
  countryCode?: string;
  countryName?: string;
  timezone?: string;
  locale?: string;
  acceptLanguage?: string;
  startUrl?: string;
  fingerprintSeed?: string;
  regenerateFingerprintSeed?: boolean;
  fingerprintIsolationEnabled?: boolean;
  proxy?: ProxyConfigInput;
  workspaceMounts?: WorkspaceMountInput[];
}

export interface DraftProxyProbeInput {
  cageId?: CageId;
  expectedCountry: string;
  proxy: ProxyConfigInput;
}

export type PreflightStatus = 'idle' | 'checking' | 'passed' | 'blocked';

export type PreflightFailureCode =
  | 'COUNTRY_MISMATCH'
  | 'PROXY_UNREACHABLE'
  | 'PROXY_AUTH_FAILED'
  | 'INVALID_PROXY_CONFIG'
  | 'PROBE_FAILED';

export type KillSwitchLockReason =
  | 'manual'
  | 'proxy_dropped'
  | 'region_drift'
  | 'sleep_guard';

export type CageNetworkHealthState =
  | 'healthy'
  | 'proxy_dropped'
  | 'region_drift'
  | 'sleep_guard_revalidating'
  | 'sleep_guard_blocked';

export type EnginePowerEventKind = 'suspend' | 'resume' | 'network_change';

export interface GuestClockSyncSnapshot {
  ok: boolean;
  synced: boolean;
  elapsedMs: number;
  vsockRttMs?: number | null;
  driftMs: number;
  absDriftMs: number;
  unixSeconds: number;
  unixNanos: number;
  utcIso: string | null;
  error: string | null;
}

export interface PowerStateSnapshot {
  seq: number;
  suspended: boolean;
  revalidating: boolean;
  lastEvent: EnginePowerEventKind | null;
  lastEventSource: string | null;
  lastEventAt: string | null;
  lastClockSync: GuestClockSyncSnapshot | null;
}

export interface CageHealthSnapshot {
  state: CageNetworkHealthState;
  consecutiveFailures: number;
  lastHealthyAt: string | null;
  lastCheckedAt: string | null;
  lastErrorReason: string | null;
  lastErrorCode: PreflightFailureCode | null;
  reconnecting: boolean;
}

export interface CageReconnectInput {
  cageId: CageId;
  proxy?: ProxyConfigInput;
  reloadActiveTab?: boolean;
  timeoutMs?: number;
}

export interface CageReconnectResult {
  ok: boolean;
  reconnected: boolean;
  cageId: CageId;
  protectiveLockReason: KillSwitchLockReason | null;
  manualKillSwitchPreserved: boolean;
  preflight: PreflightResult;
  elapsedMs: number;
  state: WorkbenchStateSnapshot;
}

export interface CageSingleHealthCheckResult {
  cageId: CageId;
  checked: boolean;
  skippedReason?: string;
  healthState: CageNetworkHealthState;
  consecutiveFailures: number;
  preflight: PreflightResult | null;
}

export interface CageCheckHealthResult {
  results: CageSingleHealthCheckResult[];
  state: WorkbenchStateSnapshot;
}

export interface PreflightResult {
  cageId: CageId;
  ok: boolean;
  blocked: boolean;
  isMock?: boolean;
  code: 'OK' | PreflightFailureCode;
  expectedCountry: string;
  actualCountry: string | null;
  exitIp: string | null;
  city: string | null;
  timezone?: string | null;
  asn: string | null;
  org: string | null;
  dnsPop: string | null;
  latencyMs: number | null;
  probeSource: string | null;
  redactedProxy: string;
  reason: string;
  checkedAt: string;
}

export interface TabSnapshot {
  id: string;
  cageId: CageId;
  title: string;
  url: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  lastError: string | null;
  backgroundThrottling?: boolean;
  lastCleanEntryUrl?: string | null;
  passkeyChallengeDetectedAt?: string | null;
  passkeyChallengeUrl?: string | null;
  passkeyChallengeSeq?: number;
}

export interface GateAuditRecord {
  preflightPassedAtMs?: number;
  proxyBoundAtMs: number;
  sessionProxySetAtMs: number;
  geolocationDeniedHandlerAtMs: number;
  cdpAttachedAndLockedAtMs: number;
  preloadLockedAtMs?: number;
  debuggerAttached?: boolean;
  firstNavigateAtMs: number;
  gateBeforeNavigateSatisfied: boolean;
}

export interface CageStateSnapshot {
  id: CageId;
  profile: CageProfileDTO;
  preset: CageRegionPreset;
  partition: string;
  localProxyHost: string;
  localProxyPort: number;
  proxyRules: string;
  upstreamScheme: string;
  upstreamEndpoint: string;
  killSwitchEngaged: boolean;
  manualKillSwitchEngaged: boolean;
  killSwitchReasons: KillSwitchLockReason[];
  networkHealth: CageHealthSnapshot;
  sessionLocked: boolean;
  hibernated: boolean;
  hibernatedTabCount: number;
  containerRunning: boolean;
  containerFrozen: boolean;
  containerAnchorPid: number | null;
  containerCgroupPath: string | null;
  containerMachineId: string | null;
  preflightStatus: PreflightStatus;
  lastPreflight: PreflightResult | null;
  activeTabId: string;
  tabs: TabSnapshot[];
  ptySessions: PtySessionSnapshot[];
  lastObservedAcceptLanguage: string | null;
  lastObservedUserAgent: string | null;
  lastObservedSecChUa?: string | null;
  lastObservedSecChUaFullVersionList?: string | null;
  passkeyChallengeDetectedAt?: string | null;
  passkeyChallengeUrl?: string | null;
  passkeyChallengeTabId?: string | null;
  passkeyChallengeSeq?: number;
  passkeyChromeSession?: PasskeyChromeSessionSnapshot | null;
}

export interface ViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  rightInset?: number;
  bottomInset?: number;
}

export interface FindInPageState {
  visible: boolean;
  query: string;
  activeMatchOrdinal: number;
  matches: number;
}

export interface YieldedViewportSnapshot {
  cageId: CageId;
  tabId: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface WorkbenchStateSnapshot {
  liveMode: boolean;
  verifyMode?: boolean;
  daemonPid: number | null;
  socketPath: string;
  ptySocketPath: string;
  activeCageId: CageId;
  cageOrder: CageId[];
  lastSwitchLatencyMs: number | null;
  chromeVersion: string;
  spoofedUserAgent: string;
  bookmarks: BookmarkPreset[];
  regionPresets: RegionPreset[];
  findInPage: FindInPageState;
  layout: WorkbenchLayoutState;
  webViewMounted: boolean;
  yieldedViewportSnapshot?: YieldedViewportSnapshot | null;
  engineRuntime: EngineRuntimeStatus;
  memoryFootprint: HostMemoryFootprintSnapshot | null;
  powerState?: PowerStateSnapshot;
  healthMonitorIntervalMs?: number;
  onboarding?: OnboardingStateSnapshot;
  updater?: AppUpdaterStateSnapshot;
  cages: Record<CageId, CageStateSnapshot>;
}

export type AppUpdaterPhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'verifying-sha256'
  | 'auditing-dmg'
  | 'installing'
  | 'ready-to-open-dmg'
  | 'restarting'
  | 'updating-engine'
  | 'error';

export interface AppUpdateProgressPayload {
  phase: AppUpdaterPhase;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  message: string;
  error: string | null;
  errorCode: string | null;
  updatedAt: string;
}

export interface RemoteAppReleaseInfo {
  tagName: string;
  version: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string | null;
  htmlUrl: string | null;
  dmgFilename: string | null;
  dmgDownloadUrl: string | null;
  dmgSizeBytes: number;
  sha256SumsUrl: string | null;
  inlineDmgSha256: string | null;
  engineManifestUrl: string | null;
}

export interface AppUpdaterStateSnapshot {
  isPackaged: boolean;
  appBundlePath: string | null;
  currentAppVersion: string;
  currentEngineVersion: string | null;
  currentEngineSha256: string | null;
  autoCheckOnStartup: boolean;
  defaultFeedUrl: string;
  customFeedUrl: string;
  effectiveFeedUrl: string;
  lastCheckedAt: string | null;
  appUpdateAvailable: boolean;
  remoteAppVersion: string | null;
  remoteRelease: RemoteAppReleaseInfo | null;
  engineUpdateAvailable: boolean;
  engineUpdateReason: 'none' | 'version-bump' | 'sha256-changed';
  remoteEngineVersion: string | null;
  remoteEngineSha256: string | null;
  remoteEngineSizeBytes: number;
  remoteEngineManifestUrl: string | null;
  downloadedDmgPath: string | null;
  verifiedDmgSha256: string | null;
  canOpenDmg: boolean;
  progress: AppUpdateProgressPayload;
}

export interface AppUpdaterCheckOptions {
  silent?: boolean;
  feedUrl?: string;
}

export interface AppUpdaterSettingsPatch {
  autoCheckOnStartup?: boolean;
  customFeedUrl?: string;
}

export interface AppUpdaterOpenDmgResult {
  ok: boolean;
  path: string | null;
  error?: string;
}

export interface GuluguluWorkbenchAPI {
  getInitialState: () => Promise<WorkbenchStateSnapshot>;
  switchCage: (cageId: CageId) => Promise<{ state: WorkbenchStateSnapshot; elapsedMs: number }>;
  activateCage: (
    cageId: CageId,
    targetUrl?: string
  ) => Promise<{ preflight: PreflightResult; state: WorkbenchStateSnapshot }>;
  retryPreflight: (
    cageId: CageId
  ) => Promise<{ preflight: PreflightResult; state: WorkbenchStateSnapshot }>;
  createTab: (url?: string, cageId?: CageId) => Promise<WorkbenchStateSnapshot>;
  switchTab: (tabId: string, cageId?: CageId) => Promise<WorkbenchStateSnapshot>;
  closeTab: (tabId?: string, cageId?: CageId) => Promise<WorkbenchStateSnapshot>;
  navigate: (url: string) => Promise<WorkbenchStateSnapshot>;
  goBack: () => Promise<WorkbenchStateSnapshot>;
  goForward: () => Promise<WorkbenchStateSnapshot>;
  reload: () => Promise<WorkbenchStateSnapshot>;
  setKillSwitch: (cageId: CageId, engaged: boolean) => Promise<WorkbenchStateSnapshot>;
  setViewportBounds: (bounds: ViewportBounds) => Promise<void>;
  setModalOpen: (open: boolean) => Promise<void>;
  findInPage: (query: string, forward?: boolean, findNext?: boolean) => Promise<void>;
  closeFindInPage: () => Promise<void>;

  // Step 1.5: Multi-cage view hibernation, tab reordering, telemetry & theme polish IPCs
  hibernateCage: (cageId: CageId) => Promise<WorkbenchStateSnapshot>;
  wakeCage: (cageId: CageId) => Promise<WorkbenchStateSnapshot>;
  reorderTabs: (
    fromIndex: number,
    toIndex: number,
    cageId?: CageId
  ) => Promise<WorkbenchStateSnapshot>;
  refreshLatency: (
    cageId?: CageId
  ) => Promise<{ latencyMs: number | null; state: WorkbenchStateSnapshot }>;
  getMemoryFootprint: () => Promise<HostMemoryFootprintSnapshot>;
  setThemeBackground: (theme: ThemePreference) => Promise<void>;
  saveBookmarks: (bookmarks: BookmarkPreset[]) => Promise<WorkbenchStateSnapshot>;
  resetBookmarks: () => Promise<WorkbenchStateSnapshot>;
  showCageContextMenu: (cageId: CageId) => Promise<CageContextAction | null>;

  // CageProfile CRUD & Region Presets IPCs (Step 1.4)
  listRegionPresets: () => Promise<RegionPreset[]>;
  listProfiles: () => Promise<CageProfileDTO[]>;
  createProfile: (input: CreateCageProfileInput) => Promise<CageProfileDTO>;
  updateProfile: (input: UpdateCageProfileInput) => Promise<CageProfileDTO>;
  resetFingerprintSeed: (cageId: CageId) => Promise<CageProfileDTO>;
  deleteProfile: (cageId: CageId) => Promise<{ deletedId: CageId; ok: boolean }>;
  testProxyPreflight: (input: DraftProxyProbeInput) => Promise<PreflightResult>;

  // Step 2.3: Native Authorized Workspace Directory Picker & Per-Cage VirtioFS Mount Sync IPCs
  pickWorkspaceDirectory: () => Promise<{ hostPath: string; suggestedName: string } | null>;
  addWorkspaceMount: (
    cageId: CageId,
    mount: WorkspaceMountInput
  ) => Promise<CageProfileDTO>;
  removeWorkspaceMount: (cageId: CageId, mountNameOrId: string) => Promise<CageProfileDTO>;

  // Step 2.4: Per-Cage Multi-Tab PTY Stream & xterm.js Split Panel IPCs
  ptyCreate: (input?: CreatePtySessionInput) => Promise<PtySessionSnapshot>;
  ptyWrite: (sessionId: string, data: string | Uint8Array) => Promise<void>;
  ptyResize: (sessionId: string, cols: number, rows: number) => Promise<void>;
  ptyClose: (sessionId: string) => Promise<void>;
  ptyList: (cageId?: CageId) => Promise<PtySessionSnapshot[]>;
  focusMainRenderer: (terminalFocused?: boolean) => Promise<void>;
  setTerminalFocused: (focused: boolean, restoreWebViewFocusWhenUnfocused?: boolean) => void;
  readClipboardText: () => Promise<string>;
  writeClipboardText: (text: string) => Promise<void>;
  onPtyData: (callback: (event: PtyDataEvent) => void) => () => void;
  onPtyExit: (callback: (event: PtyExitEvent) => void) => () => void;
  onToggleTerminal: (
    callback: (options?: { preset?: TerminalTabPreset; forceOpen?: boolean }) => void
  ) => () => void;

  onStateChanged: (callback: (state: WorkbenchStateSnapshot) => void) => () => void;
  onFocusAddressBar: (callback: () => void) => () => void;
  onToggleFindBar: (
    callback: (visible: boolean, source?: 'webview' | 'workbench') => void
  ) => () => void;
  onToggleSidebar: (callback: () => void) => () => void;

  // Step 3.1: Three-state workspace layout, splitter persistence & background web throttling IPCs
  getLayoutState: () => Promise<WorkbenchLayoutState>;
  updateLayoutState: (patch: Partial<WorkbenchLayoutState>) => Promise<WorkbenchLayoutState>;
  onSetLayoutMode: (
    callback: (payload: {
      mode: WorkspaceLayoutMode;
      reason?: 'shortcut' | 'menu' | 'oauth' | 'ipc';
      layout?: WorkbenchLayoutState;
    }) => void
  ) => () => void;
  onLayoutAction: (callback: (action: LayoutActionKind) => void) => () => void;

  // Step 3.2: Per-cage isolated Workspace File Tree CRUD, Finder integration & FSEvents real-time watch IPCs
  workspaceListDir: (input: WorkspaceFsListDirInput) => Promise<WorkspaceFsEntry[]>;
  workspaceCreateFile: (input: WorkspaceFsCreateInput) => Promise<WorkspaceFsEntry>;
  workspaceCreateDir: (input: WorkspaceFsCreateInput) => Promise<WorkspaceFsEntry>;
  workspaceRename: (input: WorkspaceFsRenameInput) => Promise<WorkspaceFsEntry>;
  workspaceDelete: (input: WorkspaceFsDeleteInput) => Promise<WorkspaceFsDeleteResult>;
  workspaceRevealInFinder: (input: WorkspaceFsRevealInput) => Promise<WorkspaceFsRevealResult>;
  showWorkspaceContextMenu: (
    input: WorkspaceTreeContextMenuInput
  ) => Promise<WorkspaceTreeContextAction | null>;
  onWorkspaceFsChanged: (callback: (event: WorkspaceFsChangedEvent) => void) => () => void;

  // Step 3.3: Safe host file read/write with binary/size guards & SHA-256 optimistic concurrency lock IPCs
  workspaceReadFile: (input: WorkspaceFsReadFileInput) => Promise<WorkspaceFsReadFileResult>;
  workspaceWriteFile: (input: WorkspaceFsWriteFileInput) => Promise<WorkspaceFsWriteFileResult>;

  // Step 4.1: Zero-threshold Onboarding Engine Downloader, Zero-Dep Extractor & Anti-Drift Guide IPCs
  onboardingGetState: () => Promise<OnboardingStateSnapshot>;
  onboardingRunEnvCheck: () => Promise<OnboardingEnvironmentCheck>;
  onboardingSetCustomManifestUrl: (manifestUrl: string) => Promise<OnboardingStateSnapshot>;
  onboardingStartDownload: (
    input?: OnboardingStartDownloadInput
  ) => Promise<OnboardingStateSnapshot>;
  onboardingRetryBoot: () => Promise<OnboardingStateSnapshot>;
  onboardingPauseDownload: () => Promise<OnboardingStateSnapshot>;
  onboardingCancelDownload: () => Promise<OnboardingStateSnapshot>;
  onboardingPickOfflineArchive: () => Promise<OnboardingPickedOfflineSource | null>;
  onboardingPickOfflineDirectory: () => Promise<OnboardingPickedOfflineSource | null>;
  onboardingImportOffline: (
    input: OnboardingOfflineImportInput
  ) => Promise<OnboardingStateSnapshot>;
  onboardingVerifyInstalledEngine: () => Promise<OnboardingVerifyEngineResult>;
  onboardingComplete: (input: OnboardingCompleteInput) => Promise<OnboardingCompleteResult>;
  onOnboardingProgress: (callback: (progress: OnboardingProgressPayload) => void) => () => void;
  onOnboardingOpenGuide: (callback: () => void) => () => void;

  // Step 4.2: Runtime Proxy Health Monitor, Zero-Restart Hot-Reconnect & Sleep/Wake Shield IPCs
  reconnectCage: (input: CageReconnectInput) => Promise<CageReconnectResult>;
  checkHealthNow: (cageId?: CageId) => Promise<CageCheckHealthResult>;
  setHealthCheckInterval: (
    intervalMs: number
  ) => Promise<{ intervalMs: number; state: WorkbenchStateSnapshot }>;
  simulatePowerEvent: (event: EnginePowerEventKind) => Promise<WorkbenchStateSnapshot>;

  // Dual-Layer In-App & Headless Engine Atomic Updater IPCs
  updaterGetState: () => Promise<AppUpdaterStateSnapshot>;
  updaterCheckForUpdates: (
    options?: AppUpdaterCheckOptions
  ) => Promise<AppUpdaterStateSnapshot>;
  updaterUpdateSettings: (
    patch: AppUpdaterSettingsPatch
  ) => Promise<AppUpdaterStateSnapshot>;
  updaterDownloadAndInstallApp: () => Promise<AppUpdaterStateSnapshot>;
  updaterInstallEngineUpdate: () => Promise<AppUpdaterStateSnapshot>;
  updaterCancelDownload: () => Promise<AppUpdaterStateSnapshot>;
  updaterOpenVerifiedDmg: () => Promise<AppUpdaterOpenDmgResult>;
  onUpdaterProgress: (callback: (progress: AppUpdateProgressPayload) => void) => () => void;
  onUpdaterStateChanged: (
    callback: (state: AppUpdaterStateSnapshot) => void
  ) => () => void;
  onUpdaterMenuCheck: (callback: () => void) => () => void;

  // Step 5.1: Read-Only Proxy Client Scanner, Multi-Format Node Pool & Managed Single-Instance mihomo IPCs
  proxyPoolScanClients: () => Promise<ProxyClientScanResult>;
  proxyPoolImportDiscovered: (
    input: ProxyPoolImportDiscoveredInput
  ) => Promise<ProxyPoolImportResult>;
  proxyPoolImportUrl: (input: ProxyPoolImportUrlInput) => Promise<ProxyPoolImportResult>;
  proxyPoolImportFile: (input?: ProxyPoolImportFileInput) => Promise<ProxyPoolImportResult>;
  proxyPoolImportLinks: (input: ProxyPoolImportLinksInput) => Promise<ProxyPoolImportResult>;
  proxyPoolRefreshSource: (sourceId: string) => Promise<ProxyPoolImportResult>;
  proxyPoolDeleteSource: (sourceId: string) => Promise<ProxyPoolDeleteSourceResult>;
  proxyPoolList: () => Promise<ProxyPoolSnapshot>;
  proxyPoolTestLatency: (input?: ProxyLatencyTestInput) => Promise<ProxyLatencyTestResult>;
  proxyPoolGetEngineStatus: () => Promise<MihomoEngineStatusSnapshot>;
  proxyPoolListNics: () => Promise<EgressNicSnapshot>;
  proxyPoolSetEgressNic: (interfaceName: string) => Promise<{
    nics: EgressNicSnapshot;
    engine: MihomoEngineStatusSnapshot;
  }>;

  // Step 6.1: Per-Cage Isolated Multi-AI CLI Registry, Probe & Lifecycle Management IPCs
  cliToolsList: (cageId: CageId) => Promise<CageCliToolStatus[]>;
  cliToolsUninstall: (cageId: CageId, toolId: AiCliToolId) => Promise<CageCliToolStatus[]>;
  cliToolsReclaimMemory: () => Promise<{
    ok: boolean;
    vm_running: boolean;
    reclaimed: boolean;
    reclaimed_cached_kb?: number;
    balloon_pulsed?: boolean;
    balloon_pulse_target_mb?: number;
    before_phys_footprint_mb?: number;
    after_phys_footprint_mb?: number;
  }>;

  // Step 6.2: AES-256-GCM End-to-End Encrypted `.gulucage` Backup, Cross-Mac Cookie Re-Encryption & iCloud Drive Sync IPCs
  syncGetStatus: () => Promise<CageSyncStatusSnapshot>;
  syncUpdateSettings: (patch: CageSyncSettingsPatch) => Promise<CageSyncStatusSnapshot>;
  syncPickDirectory: () => Promise<{ directoryPath: string; status: CageSyncStatusSnapshot } | null>;
  syncPushCage: (input: CageSyncPushInput) => Promise<CageSyncPushResult>;
  syncPullCage: (input: CageSyncPullInput) => Promise<CageSyncPullResult>;
  syncDeleteCloudCage: (cageId: CageId) => Promise<CageSyncDeleteCloudResult>;
  syncExportFile: (input: CageSyncExportFileInput) => Promise<CageSyncExportFileResult>;
  syncImportFile: (input?: CageSyncImportFileInput) => Promise<CageSyncImportFileResult>;

  // Step 6.2.5: Headless Engine Idle Page-Cache Auto-Reclaim & Manual One-Click Cache Release IPC
  reclaimEngineMemory: () => Promise<EngineReclaimMemoryResult>;

  // Step 6.2.7 + P0-03: Unified Unsaved Draft Interception Before App Quit / Window Close / In-Place Update
  onCheckUnsavedBeforeQuit: (
    callback: (payload: UnsavedBeforeQuitCheckEvent) => void
  ) => () => void;
  ackUnsavedBeforeQuitPromptShown: (payload: UnsavedBeforeQuitAckPayload) => void;
  respondUnsavedBeforeQuit: (payload: UnsavedBeforeQuitResponsePayload) => void;
  onQuitGuardAborted: (
    callback: (payload: UnsavedQuitGuardAbortedEvent) => void
  ) => () => void;
  onQuitGuardCancelled: (
    callback: (payload: UnsavedQuitGuardCancelledEvent) => void
  ) => () => void;
  onSetEditorQuitLock: (
    callback: (payload: { locked: boolean; requestId?: string }) => void
  ) => () => void;

  // Step 6.3.2: Passkey Graceful Degradation & Locked-Region Temporary Chrome Assistant IPCs
  passkeyLaunchChrome: (
    input: PasskeyAssistantLaunchInput
  ) => Promise<PasskeyAssistantLaunchResult>;
  passkeySyncCookies: (cageId: CageId) => Promise<PasskeyAssistantSyncResult>;
  passkeyCloseChrome: (cageId: CageId) => Promise<PasskeyAssistantCloseResult>;
}

// =============================================================================
// Step 6.3.2: Passkey Graceful Degradation & Locked-Region Temporary Chrome Assistant
// =============================================================================

export const DEFAULT_PASSKEY_SECURITY_SETTINGS_URL =
  'https://myaccount.google.com/security';

export const DEFAULT_CLEAN_GOOGLE_SIGNIN_FALLBACK_URL =
  'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmyaccount.google.com%2F';

export const DEFAULT_POST_PASSKEY_SYNC_FALLBACK_URL =
  'https://myaccount.google.com/';

export type PasskeyAssistantErrorCode =
  | 'CAGE_NOT_FOUND'
  | 'CAGE_NOT_ACTIVATED'
  | 'CAGE_HIBERNATED'
  | 'KILL_SWITCH_ENGAGED'
  | 'PROXY_GATEWAY_UNAVAILABLE'
  | 'INVALID_TARGET_URL'
  | 'CHROME_NOT_FOUND'
  | 'SPAWN_FAILED'
  | 'NO_RUNNING_SESSION'
  | 'CDP_CONNECT_FAILED'
  | 'NO_COOKIES_TO_SYNC'
  | 'COOKIE_IMPORT_FAILED';

export interface PasskeyChromeSessionSnapshot {
  sessionId: string;
  cageId: CageId;
  pid: number;
  browserName: string;
  localProxyPort: number;
  timezone: string;
  locale: string;
  targetUrl: string;
  startedAt: string;
}

export interface PasskeyAssistantLaunchInput {
  cageId: CageId;
  targetUrl?: string;
  tabId?: string;
  replaceExisting?: boolean;
}

export interface PasskeyAssistantLaunchResult {
  ok: boolean;
  alreadyRunning?: boolean;
  session: PasskeyChromeSessionSnapshot | null;
  errorCode?: PasskeyAssistantErrorCode;
  error?: string;
  state: WorkbenchStateSnapshot;
}

export interface PasskeyAssistantCloseResult {
  ok: boolean;
  closed: boolean;
  cageId: CageId;
  state: WorkbenchStateSnapshot;
}

export interface PasskeyAssistantSyncResult {
  ok: boolean;
  cageId: CageId;
  importedCount: number;
  googleCookieCount: number;
  closedChrome: boolean;
  errorCode?: PasskeyAssistantErrorCode;
  error?: string;
  state: WorkbenchStateSnapshot;
}

/**
 * Strictly validates that `rawUrl` is a well-formed `https://` URL with a non-empty host
 * and zero CLI flag / whitespace / control-character injection vectors.
 */
export function isStrictHttpsUrl(rawUrl: string | undefined | null): boolean {
  if (typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('-') || /[\s\r\n\0]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Matches Google Sign-In Passkey / Security Key challenge routes (`/challenge/pk`, `/challenge/sk`,
 * `/signin/v2/challenge/pk`, `/v3/signin/challenge/pk`, etc.) on `accounts.google.com` /
 * `*.accounts.google.com` / `accounts.youtube.com` as well as loopback/offline mock challenge routes.
 */
export function isGooglePasskeyChallengeUrl(rawUrl: string | undefined | null): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    const isGoogleHost =
      host === 'accounts.google.com' ||
      host.endsWith('.accounts.google.com') ||
      host === 'accounts.youtube.com';
    const isMockOrLoopbackHost =
      host === '127.0.0.1' ||
      host === 'localhost' ||
      host === 'whoami.cage.test' ||
      host.endsWith('.cage.test');
    if (!isGoogleHost && !isMockOrLoopbackHost) {
      return false;
    }
    const p = (parsed.pathname || '/').toLowerCase();
    return /\/challenge\/(?:pk|sk|fido|webauthn)(?:\/|$)/.test(p);
  } catch {
    return false;
  }
}

const GOOGLE_SESSION_BOUND_QUERY_KEYS = new Set([
  'tl',
  'part',
  'dsh',
  'rapt',
  'ifkv'
]);

/**
 * Identifies Google Sign-In / OAuth intermediate URLs on `accounts.google.com` that carry
 * session-bound `__Host-GAPS` state tokens (`TL=`, `part=`, `dsh=`, `rapt=`, `flowName=`)
 * or intermediate challenge / consent / identifier routes (`/signin/challenge/`,
 * `/v3/signin/challenge/`, `/signin/v2/challenge/`, `/signin/oauth/v3/consent`,
 * `/signin/oauth/consent`, etc.) which trigger `400 Bad Request` if opened directly
 * in a fresh browser session.
 */
export function isGoogleSessionIntermediateUrl(
  rawUrl: string | undefined | null
): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    const isGoogleAuthHost =
      host === 'accounts.google.com' ||
      host.endsWith('.accounts.google.com') ||
      host === 'accounts.youtube.com';
    if (!isGoogleAuthHost) {
      return false;
    }

    const p = (parsed.pathname || '/').toLowerCase();
    if (
      p.includes('/signin/challenge/') ||
      p.endsWith('/signin/challenge') ||
      p.includes('/v3/signin/challenge/') ||
      p.endsWith('/v3/signin/challenge') ||
      p.includes('/signin/v2/challenge/') ||
      p.endsWith('/signin/v2/challenge') ||
      /\/challenge\/(?:pk|sk|fido|webauthn|pwd|totp|ipp|iap|dp|az|selection)(?:\/|$)/.test(
        p
      ) ||
      p.includes('/signin/oauth/v3/consent') ||
      p.includes('/signin/oauth/consent') ||
      p.includes('/signin/oauth/identifier') ||
      p.includes('/signin/oauth/error') ||
      p.includes('/signin/identifier') ||
      p.includes('/v3/signin/identifier') ||
      p.includes('/signin/v2/identifier') ||
      p.includes('/signin/rejected') ||
      p.includes('/oauthchooseaccount') ||
      p.includes('/checkcookie')
    ) {
      return true;
    }

    const isDirectOAuthEntryPath =
      p === '/o/oauth2/auth' || p === '/o/oauth2/v2/auth';

    for (const [key] of parsed.searchParams) {
      const lowerKey = key.toLowerCase();
      if (GOOGLE_SESSION_BOUND_QUERY_KEYS.has(lowerKey)) {
        return true;
      }
      if (lowerKey === 'flowname' && !isDirectOAuthEntryPath) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Returns `true` iff `rawUrl` is a strict `https://` URL and NOT a Google session-bound
 * intermediate challenge / consent / `TL=` / `part=` URL.
 */
export function isCleanPasskeyEntryUrl(rawUrl: string | undefined | null): boolean {
  return isStrictHttpsUrl(rawUrl) && !isGoogleSessionIntermediateUrl(rawUrl);
}

/**
 * Sanitizes an `https://` target URL before launching temporary Chrome so stale Electron
 * session-bound Google intermediate URLs (`TL=`, `part=`, `/challenge/pk`, `/consent`) are
 * never passed to a blank Chrome profile (avoiding Google `400. That's an error.`).
 */
export function resolveCleanPasskeyLaunchUrl(
  rawTargetUrl: string,
  fallbackCleanEntryUrl?: string | null
): string {
  if (!isStrictHttpsUrl(rawTargetUrl)) {
    return rawTargetUrl;
  }
  const normalizedTarget = new URL(rawTargetUrl.trim()).toString();
  if (!isGoogleSessionIntermediateUrl(normalizedTarget)) {
    return normalizedTarget;
  }
  if (isCleanPasskeyEntryUrl(fallbackCleanEntryUrl)) {
    return new URL(fallbackCleanEntryUrl!.trim()).toString();
  }
  return DEFAULT_CLEAN_GOOGLE_SIGNIN_FALLBACK_URL;
}

// =============================================================================
// Step 6.2.5: Headless Engine Idle Page-Cache & Virtio-Balloon Reclaim DTOs
// =============================================================================

export type EngineReclaimTrigger =
  | 'manual'
  | 'all_pty_closed'
  | 'pty_idle_60s'
  | 'cli_install_completed';

export interface EngineReclaimMemoryResult {
  ok: boolean;
  vmRunning: boolean;
  reclaimed: boolean;
  beforeMB: number;
  afterMB: number;
  reclaimedMB: number;
  reclaimedCachedMB: number;
  balloonPulsed: boolean;
  trigger?: EngineReclaimTrigger;
  skippedReason?: string;
  error?: string;
}

// =============================================================================
// Step 6.2: AES-256-GCM `.gulucage` Snapshot Envelope & iCloud Drive Sync Types
// =============================================================================

export type CageSyncStatusKind =
  | 'synced'
  | 'local_newer'
  | 'cloud_newer'
  | 'cloud_only'
  | 'conflict';

export type CageSyncDirectoryMode = 'icloud' | 'custom';

export interface GulucageKdfSpec {
  alg: 'scrypt';
  N: number;
  r: number;
  p: number;
  saltB64: string;
  keyLen: number;
}

/**
 * Redacted plaintext JSON header of a `.gulucage` v1 snapshot file.
 * Contains ZERO sensitive credentials, cookies, tokens, or raw proxy servers;
 * bound as AES-256-GCM AAD so any tampering of header metadata fails authentication.
 */
export interface GulucageEnvelopeHeader {
  magic: 'GULUCAGE_V1';
  schemaVersion: 1;
  cageId: CageId;
  cageName: string;
  countryCode: string;
  flag: string;
  updatedAt: string;
  sourceDeviceName: string;
  sourceDeviceId?: string;
  hasProxySecrets?: boolean;
  cookieCount?: number;
  cliFileCount?: number;
  kdf: GulucageKdfSpec;
  cipher: 'aes-256-gcm';
  ivB64: string;
  authTagB64: string;
  ciphertextSha256: string;
}

export interface CageSyncManifestEntry {
  cageId: CageId;
  cageName: string;
  countryCode: string;
  flag: string;
  updatedAt: string;
  sourceDeviceName: string;
  sourceDeviceId?: string;
  ciphertextSha256: string;
  sizeBytes: number;
  hasProxySecrets: boolean;
  cookieCount: number;
  cliFileCount: number;
}

export interface CageSyncManifestFile {
  schemaVersion: 1;
  updatedAt: string;
  cages: Record<CageId, CageSyncManifestEntry>;
}

export interface CageSyncItemSummary {
  cageId: CageId;
  cageName: string;
  countryCode: string;
  countryName: string;
  flag: string;
  status: CageSyncStatusKind;
  hasLocal: boolean;
  hasCloud: boolean;
  neverSyncedToCloud: boolean;
  localUpdatedAt: string | null;
  localCageName: string | null;
  localRedactedProxy: string | null;
  localFingerprintPrefix: string | null;
  cloudUpdatedAt: string | null;
  cloudCageName: string | null;
  cloudSourceDeviceName: string | null;
  cloudSourceDeviceId: string | null;
  cloudCiphertextSha256: string | null;
  cloudSizeBytes: number | null;
  cloudHasProxySecrets: boolean | null;
  cloudCookieCount: number | null;
  cloudCliFileCount: number | null;
  cloudPlaceholderOnly?: boolean;
  lastSyncedAt: string | null;
  conflictReason: string | null;
}

export interface CageSyncStatusSnapshot {
  iCloudAvailable: boolean;
  defaultICloudSyncDir: string;
  syncMode: CageSyncDirectoryMode;
  customSyncDir: string | null;
  activeSyncDir: string;
  activeSyncDirExists: boolean;
  deviceName: string;
  deviceId: string;
  hasSavedPassphrase: boolean;
  rememberPassphraseInKeychain: boolean;
  includeProxySecretsDefault: boolean;
  pendingPushCount: number;
  pendingPullCount: number;
  cloudOnlyCount: number;
  conflictCount: number;
  actionableCount: number;
  items: CageSyncItemSummary[];
  checkedAt: string;
}

export interface CageSyncSettingsPatch {
  syncMode?: CageSyncDirectoryMode;
  customSyncDir?: string | null;
  passphrase?: string;
  clearSavedPassphrase?: boolean;
  rememberPassphraseInKeychain?: boolean;
  includeProxySecretsDefault?: boolean;
}

export interface CageSyncPushInput {
  cageId: CageId;
  passphrase?: string;
  rememberPassphrase?: boolean;
  includeProxySecrets?: boolean;
  forceOverwriteConflict?: boolean;
}

export interface CageSyncPushResult {
  ok: boolean;
  conflict?: boolean;
  conflictItem?: CageSyncItemSummary;
  cageId: CageId;
  filePath?: string;
  ciphertextSha256?: string;
  sizeBytes?: number;
  cookieCount?: number;
  cliFileCount?: number;
  hasProxySecrets?: boolean;
  status: CageSyncStatusSnapshot;
  error?: string;
}

export interface CageSyncPullInput {
  cageId: CageId;
  passphrase?: string;
  rememberPassphrase?: boolean;
  forceOverwriteConflict?: boolean;
}

export interface CageSyncPullResult {
  ok: boolean;
  conflict?: boolean;
  conflictItem?: CageSyncItemSummary;
  cageId: CageId;
  restoredCookieCount?: number;
  restoredCliFileCount?: number;
  restoredMachineId?: string | null;
  syncedPoolNodeCount?: number;
  skippedWorkspaceMounts?: string[];
  status: CageSyncStatusSnapshot;
  workbenchState?: WorkbenchStateSnapshot;
  error?: string;
}

export interface CageSyncDeleteCloudResult {
  ok: boolean;
  deleted: boolean;
  cageId: CageId;
  status: CageSyncStatusSnapshot;
}

export interface CageSyncExportFileInput {
  cageId: CageId;
  filePath?: string;
  passphrase?: string;
  rememberPassphrase?: boolean;
  includeProxySecrets?: boolean;
}

export interface CageSyncExportFileResult {
  ok: boolean;
  canceled?: boolean;
  cageId: CageId;
  filePath: string | null;
  ciphertextSha256?: string;
  sizeBytes?: number;
  cookieCount?: number;
  cliFileCount?: number;
  hasProxySecrets?: boolean;
  status: CageSyncStatusSnapshot;
}

export interface CageSyncImportFilePreview {
  filePath: string;
  sizeBytes: number;
  header: GulucageEnvelopeHeader;
  localExists: boolean;
  localUpdatedAt: string | null;
  localCageName: string | null;
  localRedactedProxy: string | null;
}

export interface CageSyncImportFileInput {
  filePath?: string;
  previewOnly?: boolean;
  passphrase?: string;
  rememberPassphrase?: boolean;
  forceOverwriteExisting?: boolean;
}

export interface CageSyncImportFileResult {
  ok: boolean;
  canceled?: boolean;
  previewOnly?: boolean;
  preview?: CageSyncImportFilePreview;
  conflict?: boolean;
  cageId?: CageId;
  restoredCookieCount?: number;
  restoredCliFileCount?: number;
  restoredMachineId?: string | null;
  syncedPoolNodeCount?: number;
  skippedWorkspaceMounts?: string[];
  status: CageSyncStatusSnapshot;
  workbenchState?: WorkbenchStateSnapshot;
  error?: string;
}
