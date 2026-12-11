export type CageId = 'cage-a' | 'cage-b';

export interface BookmarkPreset {
  id: string;
  label: string;
  url: string;
  icon: string;
}

export const PRESET_BOOKMARKS: BookmarkPreset[] = [
  {
    id: 'gemini',
    label: 'Gemini',
    url: 'https://gemini.google.com/app',
    icon: '✦'
  },
  {
    id: 'ai-studio',
    label: 'AI Studio',
    url: 'https://aistudio.google.com',
    icon: '⚡'
  },
  {
    id: 'google-terms',
    label: '查账号归属地',
    url: 'https://policies.google.com/terms',
    icon: '🛡️'
  },
  {
    id: 'browserleaks-ip',
    label: 'IP/DNS 泄漏自检',
    url: 'https://browserleaks.com/ip',
    icon: '🔍'
  }
];

export const MOCK_INSPECT_URL = 'http://whoami.cage.test/inspect';
export const MOCK_JSON_URL = 'http://whoami.cage.test/json';

export interface CageRegionPreset {
  id: CageId;
  name: string;
  flag: string;
  countryCode: 'IN' | 'US';
  countryName: string;
  timezone: string;
  locale: string;
  cdpLocale: string;
  acceptLanguage: string;
  defaultMockProxy: string;
  expectedMockIp: string;
  expectedMockDnsPop: string;
}

export const CAGE_PRESETS: Record<CageId, CageRegionPreset> = {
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

export interface TabSnapshot {
  id: string;
  cageId: CageId;
  title: string;
  url: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  lastError: string | null;
}

export interface GateAuditRecord {
  proxyBoundAtMs: number;
  sessionProxySetAtMs: number;
  geolocationDeniedHandlerAtMs: number;
  cdpAttachedAndLockedAtMs: number;
  firstNavigateAtMs: number;
  gateBeforeNavigateSatisfied: boolean;
}

export interface CageStateSnapshot {
  id: CageId;
  preset: CageRegionPreset;
  partition: string;
  localProxyHost: string;
  localProxyPort: number;
  proxyRules: string;
  upstreamScheme: string;
  upstreamEndpoint: string;
  killSwitchEngaged: boolean;
  sessionLocked: boolean;
  activeTabId: string;
  tabs: TabSnapshot[];
  lastObservedAcceptLanguage: string | null;
  lastObservedUserAgent: string | null;
}

export interface ViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FindInPageState {
  visible: boolean;
  query: string;
  activeMatchOrdinal: number;
  matches: number;
}

export interface WorkbenchStateSnapshot {
  liveMode: boolean;
  daemonPid: number | null;
  socketPath: string;
  activeCageId: CageId;
  lastSwitchLatencyMs: number | null;
  chromeVersion: string;
  spoofedUserAgent: string;
  bookmarks: BookmarkPreset[];
  findInPage: FindInPageState;
  cages: Record<CageId, CageStateSnapshot>;
}

export interface GuluguluWorkbenchAPI {
  getInitialState: () => Promise<WorkbenchStateSnapshot>;
  switchCage: (cageId: CageId) => Promise<{ state: WorkbenchStateSnapshot; elapsedMs: number }>;
  createTab: (url?: string, cageId?: CageId) => Promise<WorkbenchStateSnapshot>;
  switchTab: (tabId: string, cageId?: CageId) => Promise<WorkbenchStateSnapshot>;
  closeTab: (tabId: string, cageId?: CageId) => Promise<WorkbenchStateSnapshot>;
  navigate: (url: string) => Promise<WorkbenchStateSnapshot>;
  goBack: () => Promise<WorkbenchStateSnapshot>;
  goForward: () => Promise<WorkbenchStateSnapshot>;
  reload: () => Promise<WorkbenchStateSnapshot>;
  setKillSwitch: (cageId: CageId, engaged: boolean) => Promise<WorkbenchStateSnapshot>;
  setViewportBounds: (bounds: ViewportBounds) => Promise<void>;
  findInPage: (query: string, forward?: boolean, findNext?: boolean) => Promise<void>;
  closeFindInPage: () => Promise<void>;
  onStateChanged: (callback: (state: WorkbenchStateSnapshot) => void) => () => void;
  onFocusAddressBar: (callback: () => void) => () => void;
  onToggleFindBar: (callback: (visible: boolean) => void) => () => void;
}
