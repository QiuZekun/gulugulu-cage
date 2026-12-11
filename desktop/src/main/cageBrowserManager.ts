import {
  BrowserWindow,
  session,
  WebContentsView,
  type Session
} from 'electron';
import { performance } from 'node:perf_hooks';
import {
  CAGE_PRESETS,
  MOCK_INSPECT_URL,
  PRESET_BOOKMARKS,
  type CageId,
  type CageRegionPreset,
  type CageStateSnapshot,
  type FindInPageState,
  type GateAuditRecord,
  type TabSnapshot,
  type ViewportBounds,
  type WorkbenchStateSnapshot
} from '../shared/types';
import type { CageGatewayEndpointInfo, EngineHostClient } from './engineHostClient';

interface ManagedTab {
  id: string;
  cageId: CageId;
  view: WebContentsView;
  title: string;
  url: string;
  isLoading: boolean;
  lastError: string | null;
  gateAudit: GateAuditRecord;
}

interface ManagedCage {
  id: CageId;
  preset: CageRegionPreset;
  partition: string;
  session: Session | null;
  gateway: CageGatewayEndpointInfo | null;
  proxyRules: string;
  killSwitchEngaged: boolean;
  sessionLocked: boolean;
  proxyBoundAtMs: number;
  sessionProxySetAtMs: number;
  geolocationDeniedHandlerAtMs: number;
  lockPromise: Promise<void> | null;
  tabs: ManagedTab[];
  activeTabId: string;
  lastObservedAcceptLanguage: string | null;
  lastObservedUserAgent: string | null;
}

export interface CageBrowserManagerOptions {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  liveMode: boolean;
  onStateChanged: (snapshot: WorkbenchStateSnapshot) => void;
}

const ISOLATED_SHORTCUT_WORLD_ID = 999;

export class CageBrowserManager {
  private readonly mainWindow: BrowserWindow;
  private readonly engineClient: EngineHostClient;
  public readonly liveMode: boolean;
  private readonly onStateChanged: (snapshot: WorkbenchStateSnapshot) => void;

  public readonly chromeVersion: string;
  public readonly chromeMajor: string;
  public readonly spoofedUserAgent: string;

  private readonly cages: Record<CageId, ManagedCage>;
  private activeCageId: CageId = 'cage-a';
  private mountedView: WebContentsView | null = null;
  private lastSwitchLatencyMs: number | null = null;
  private nextTabSeq = 1;

  private viewportBounds: ViewportBounds = {
    x: 0,
    y: 148,
    width: 1280,
    height: 752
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
    this.liveMode = options.liveMode;
    this.onStateChanged = options.onStateChanged;

    this.chromeVersion = process.versions.chrome;
    this.chromeMajor = this.chromeVersion.split('.')[0] || '136';
    this.spoofedUserAgent = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${this.chromeVersion} Safari/537.36`;

    this.cages = {
      'cage-a': this.createInitialCageEntry('cage-a'),
      'cage-b': this.createInitialCageEntry('cage-b')
    };

    // Keep WebContentsView pixel-aligned on every native macOS NSWindow resize tick.
    this.mainWindow.on('resize', () => {
      this.reclampViewportToWindow();
    });
  }

  private createInitialCageEntry(cageId: CageId): ManagedCage {
    return {
      id: cageId,
      preset: CAGE_PRESETS[cageId],
      partition: `persist:cage-${cageId}`,
      session: null,
      gateway: null,
      proxyRules: '',
      killSwitchEngaged: false,
      sessionLocked: false,
      proxyBoundAtMs: 0,
      sessionProxySetAtMs: 0,
      geolocationDeniedHandlerAtMs: 0,
      lockPromise: null,
      tabs: [],
      activeTabId: '',
      lastObservedAcceptLanguage: null,
      lastObservedUserAgent: null
    };
  }

  public getDefaultHomeUrl(): string {
    return this.liveMode ? 'https://browserleaks.com/ip' : MOCK_INSPECT_URL;
  }

  public async initializeAllCages(initialUrl?: string): Promise<void> {
    const startUrl = initialUrl ?? this.getDefaultHomeUrl();
    // Lock both cages and open an initial tab in each so switching is instantaneous (<1ms).
    await Promise.all([
      this.ensureCageSessionLocked('cage-a'),
      this.ensureCageSessionLocked('cage-b')
    ]);
    await Promise.all([
      this.createTab('cage-a', startUrl, true),
      this.createTab('cage-b', startUrl, true)
    ]);
    this.mountActiveTabView();
    this.emitState();
  }

  private resolveUpstreamProxyConfig(cageId: CageId): string {
    if (!this.liveMode) {
      return CAGE_PRESETS[cageId].defaultMockProxy;
    }
    const envVar = cageId === 'cage-a' ? 'CAGE_A_PROXY' : 'CAGE_B_PROXY';
    const raw = process.env[envVar]?.trim();
    if (!raw) {
      throw new Error(
        `--live mode requires environment variable ${envVar} (e.g. socks5://user:pass@host:port or http://user:pass@host:port)`
      );
    }
    return raw;
  }

  /**
   * Gate-before-Navigate Phase 1 (Session Level):
   * 1. Bind cage gateway via gulugulu-engine-host -> 127.0.0.1:<local_proxy_port>
   * 2. Lock persist:cage-<id> session proxy to socks5://127.0.0.1:<port> with <-loopback> (zero DIRECT fallback, remote SOCKS5 DNS)
   * 3. Enforce spoofed Chrome UA + target Accept-Language headers
   * 4. Permanently & unconditionally deny geolocation permission checks and requests
   */
  public async ensureCageSessionLocked(cageId: CageId): Promise<void> {
    const cage = this.cages[cageId];
    if (cage.sessionLocked) {
      return;
    }
    if (cage.lockPromise) {
      return cage.lockPromise;
    }

    cage.lockPromise = (async () => {
      const upstreamProxy = this.resolveUpstreamProxyConfig(cageId);
      const gw = await this.engineClient.bindGateway({
        cage_id: cageId,
        upstream_proxy: upstreamProxy
      });
      cage.gateway = gw;
      cage.killSwitchEngaged = gw.kill_switch_engaged;
      cage.proxyBoundAtMs = performance.now();

      const ses = session.fromPartition(cage.partition);
      cage.session = ses;

      const proxyRules = `socks5://127.0.0.1:${gw.local_proxy_port}`;
      await ses.setProxy({
        mode: 'fixed_servers',
        proxyRules,
        proxyBypassRules: '<-loopback>'
      });
      await ses.closeAllConnections();

      const resolved = await ses.resolveProxy('https://gemini.google.com/app');
      if (!resolved.startsWith(`SOCKS5 127.0.0.1:${gw.local_proxy_port}`) || resolved.includes('DIRECT')) {
        throw new Error(
          `Gate-before-Navigate proxy verification failed for ${cageId}: expected SOCKS5 127.0.0.1:${gw.local_proxy_port} without DIRECT, got '${resolved}'`
        );
      }
      cage.proxyRules = proxyRules;
      cage.sessionProxySetAtMs = performance.now();

      const acceptLangList = `${cage.preset.locale},en`;
      ses.setUserAgent(this.spoofedUserAgent, acceptLangList);

      ses.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };
        // Normalize header keys case-insensitively before setting canonical values.
        for (const key of Object.keys(headers)) {
          const lower = key.toLowerCase();
          if (lower === 'accept-language' || lower === 'user-agent') {
            delete headers[key];
          }
        }
        headers['User-Agent'] = this.spoofedUserAgent;
        headers['Accept-Language'] = cage.preset.acceptLanguage;

        cage.lastObservedUserAgent = headers['User-Agent'];
        cage.lastObservedAcceptLanguage = headers['Accept-Language'];
        callback({ requestHeaders: headers });
      });

      // Unconditionally and permanently deny HTML5 Geolocation so macOS CoreLocation / Wi-Fi BSSID is NEVER touched.
      ses.setPermissionCheckHandler((_webContents, permission) => {
        if (permission === 'geolocation') {
          return false;
        }
        return true;
      });
      ses.setPermissionRequestHandler((_webContents, permission, callback) => {
        if (permission === 'geolocation') {
          callback(false);
          return;
        }
        callback(true);
      });
      cage.geolocationDeniedHandlerAtMs = performance.now();

      cage.sessionLocked = true;
    })();

    try {
      await cage.lockPromise;
    } catch (err) {
      cage.lockPromise = null;
      throw err;
    }
  }

  private buildUserAgentMetadata() {
    return {
      brands: [
        { brand: 'Not:A-Brand', version: '99' },
        { brand: 'Google Chrome', version: this.chromeMajor },
        { brand: 'Chromium', version: this.chromeMajor }
      ],
      fullVersionList: [
        { brand: 'Not:A-Brand', version: '99.0.0.0' },
        { brand: 'Google Chrome', version: this.chromeVersion },
        { brand: 'Chromium', version: this.chromeVersion }
      ],
      fullVersion: this.chromeVersion,
      platform: 'macOS',
      platformVersion: '15.0.0',
      architecture: 'arm',
      model: '',
      mobile: false,
      bitness: '64',
      wow64: false
    };
  }

  private async applyCdpLocks(
    dbg: Electron.Debugger,
    preset: CageRegionPreset,
    sessionId?: string
  ): Promise<void> {
    await dbg.sendCommand(
      'Emulation.setTimezoneOverride',
      { timezoneId: preset.timezone },
      sessionId
    );
    await dbg.sendCommand(
      'Emulation.setLocaleOverride',
      { locale: preset.cdpLocale },
      sessionId
    );
    await dbg.sendCommand(
      'Emulation.setUserAgentOverride',
      {
        userAgent: this.spoofedUserAgent,
        acceptLanguage: `${preset.locale},en`,
        platform: 'MacIntel',
        userAgentMetadata: this.buildUserAgentMetadata()
      },
      sessionId
    );
  }

  /**
   * Gate-before-Navigate Phase 2 (Per-Tab WebContentsView Level):
   * Attaches CDP 1.3 and locks Timezone, Locale, Chrome UA + Client Hints, WebRTC policy,
   * and same-cage windowOpenHandler strictly BEFORE calling loadURL().
   */
  public async createTab(
    cageId: CageId = this.activeCageId,
    rawUrl?: string,
    makeActive = true
  ): Promise<ManagedTab> {
    await this.ensureCageSessionLocked(cageId);
    const cage = this.cages[cageId];
    if (!cage.session || !cage.sessionLocked) {
      throw new Error(`Cage ${cageId} session lock invariant violated before createTab`);
    }

    const targetUrl = this.normalizeInputUrl(rawUrl ?? this.getDefaultHomeUrl());
    const tabId = `${cageId}-tab-${this.nextTabSeq++}`;

    const view = new WebContentsView({
      webPreferences: {
        session: cage.session,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false
      }
    });

    view.setBackgroundColor('#0d1117');
    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setUserAgent(this.spoofedUserAgent);

    // Initialize local in-memory blank frame (0 network I/O; session proxy is already locked)
    // so the RenderFrameHost DevTools target is live before attaching CDP 1.3.
    await wc.loadURL('about:blank');

    const dbg = wc.debugger;
    dbg.attach('1.3');
    await this.applyCdpLocks(dbg, cage.preset);
    const cdpLockedAtMs = performance.now();

    // Force target="_blank" / window.open() into a new tab inside the EXACT SAME CAGE.
    wc.setWindowOpenHandler(({ url }) => {
      const normalized = this.normalizePopupUrl(url);
      if (normalized) {
        void this.createTab(cageId, normalized, true).catch(() => {});
      }
      return { action: 'deny' };
    });

    const firstNavigateAtMs = performance.now();
    const gateSatisfied =
      cage.proxyBoundAtMs > 0 &&
      cage.proxyBoundAtMs <= cage.sessionProxySetAtMs &&
      cage.sessionProxySetAtMs <= cage.geolocationDeniedHandlerAtMs &&
      cage.geolocationDeniedHandlerAtMs <= cdpLockedAtMs &&
      cdpLockedAtMs <= firstNavigateAtMs;

    if (!gateSatisfied) {
      throw new Error(`Gate-before-Navigate timestamp ordering assertion failed for ${tabId}`);
    }

    const tab: ManagedTab = {
      id: tabId,
      cageId,
      view,
      title: 'New Tab',
      url: targetUrl,
      isLoading: true,
      lastError: null,
      gateAudit: {
        proxyBoundAtMs: cage.proxyBoundAtMs,
        sessionProxySetAtMs: cage.sessionProxySetAtMs,
        geolocationDeniedHandlerAtMs: cage.geolocationDeniedHandlerAtMs,
        cdpAttachedAndLockedAtMs: cdpLockedAtMs,
        firstNavigateAtMs,
        gateBeforeNavigateSatisfied: gateSatisfied
      }
    };

    this.installWebContentsListeners(cage, tab);

    cage.tabs.push(tab);
    if (makeActive || !cage.activeTabId) {
      cage.activeTabId = tab.id;
      if (cageId === this.activeCageId) {
        this.mountActiveTabView();
      }
    }
    this.emitState();

    // Only initiate network navigation AFTER all proxy, geolocation, and CDP locks have resolved.
    void wc.loadURL(targetUrl).catch((err: Error) => {
      // ERR_ABORTED (-3) is normal on rapid redirects / user navigation overrides.
      if (!String(err?.message ?? '').includes('ERR_ABORTED')) {
        tab.lastError = err.message;
        tab.isLoading = false;
        this.emitState();
      }
    });

    return tab;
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

    wc.on('did-navigate', (_event, url) => {
      tab.url = url;
      // Re-assert CDP overrides across cross-site RenderFrameHost swaps.
      if (wc.debugger.isAttached()) {
        void this.applyCdpLocks(wc.debugger, cage.preset).catch(() => {});
      }
      this.emitState();
    });

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) {
        tab.url = url;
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

    // Support macOS Cmd+Left / Cmd+Right history navigation when focus is NOT inside an editable field.
    wc.on('before-input-event', (_event, input) => {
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

  public switchCage(cageId: CageId): number {
    const t0 = performance.now();
    if (this.activeCageId !== cageId) {
      this.stopFindInActiveTab(false);
      this.activeCageId = cageId;
    }
    this.mountActiveTabView();
    const elapsedMs = performance.now() - t0;
    this.lastSwitchLatencyMs = Number(elapsedMs.toFixed(3));
    this.emitState();
    return elapsedMs;
  }

  public switchTab(tabId: string, cageId: CageId = this.activeCageId): void {
    const cage = this.cages[cageId];
    const target = cage.tabs.find((t) => t.id === tabId);
    if (!target) {
      return;
    }
    if (cage.activeTabId !== tabId) {
      this.stopFindInActiveTab(false);
      cage.activeTabId = tabId;
    }
    if (cageId === this.activeCageId) {
      this.mountActiveTabView();
    }
    this.emitState();
  }

  public async closeTab(tabId?: string, cageId: CageId = this.activeCageId): Promise<void> {
    const cage = this.cages[cageId];
    const targetId = tabId ?? cage.activeTabId;
    const idx = cage.tabs.findIndex((t) => t.id === targetId);
    if (idx === -1) {
      return;
    }

    // Never close the entire workbench window on Cmd+W; if closing the last tab in a cage, open a fresh tab first.
    if (cage.tabs.length === 1) {
      const replacement = await this.createTab(cageId, this.getDefaultHomeUrl(), true);
      const [removed] = cage.tabs.splice(idx, 1);
      cage.activeTabId = replacement.id;
      this.destroyTabView(removed);
      if (cageId === this.activeCageId) {
        this.mountActiveTabView();
      }
      this.emitState();
      return;
    }

    const [removed] = cage.tabs.splice(idx, 1);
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
      try {
        this.mainWindow.contentView.removeChildView(tab.view);
      } catch {
        // Ignore if window already closing
      }
      this.mountedView = null;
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
    const tab = this.getActiveTab(cageId);
    if (!tab) {
      await this.createTab(cageId, rawUrl, true);
      return;
    }
    const targetUrl = this.normalizeInputUrl(rawUrl);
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

  /**
   * Synchronously toggles CageProxyMultiplexer Kill Switch AND flushes Chromium's socket pool
   * via session.closeAllConnections() so keep-alive HTTP/1.1 & HTTP/2 connections sever instantaneously.
   */
  public async setKillSwitch(cageId: CageId, engaged: boolean): Promise<void> {
    await this.ensureCageSessionLocked(cageId);
    const cage = this.cages[cageId];
    const res = await this.engineClient.setKillSwitch(cageId, engaged);
    cage.killSwitchEngaged = res.kill_switch_engaged;
    if (cage.session) {
      await cage.session.closeAllConnections();
    }
    this.emitState();
  }

  public setViewportBounds(bounds: ViewportBounds): void {
    const clean: ViewportBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height))
    };
    this.viewportBounds = clean;
    if (this.mountedView) {
      this.mountedView.setBounds(clean);
    }
  }

  private reclampViewportToWindow(): void {
    if (this.mainWindow.isDestroyed()) {
      return;
    }
    const contentBounds = this.mainWindow.getContentBounds();
    const x = this.viewportBounds.x;
    const y = this.viewportBounds.y;
    const width = Math.max(0, contentBounds.width - x);
    const height = Math.max(0, contentBounds.height - y);
    this.viewportBounds = { x, y, width, height };
    if (this.mountedView) {
      this.mountedView.setBounds(this.viewportBounds);
    }
  }

  private mountActiveTabView(): void {
    if (this.mainWindow.isDestroyed()) {
      return;
    }
    const nextTab = this.getActiveTab(this.activeCageId);
    const nextView = nextTab?.view ?? null;

    if (this.mountedView && this.mountedView !== nextView) {
      try {
        this.mainWindow.contentView.removeChildView(this.mountedView);
      } catch {
        // Ignore
      }
      this.mountedView = null;
    }

    if (nextView) {
      nextView.setBounds(this.viewportBounds);
      if (this.mountedView !== nextView) {
        this.mainWindow.contentView.addChildView(nextView);
        this.mountedView = nextView;
      }
      if (!nextView.webContents.isDestroyed()) {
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

  public getActiveTab(cageId: CageId = this.activeCageId): ManagedTab | null {
    const cage = this.cages[cageId];
    return cage.tabs.find((t) => t.id === cage.activeTabId) ?? cage.tabs[0] ?? null;
  }

  public getManagedCage(cageId: CageId): ManagedCage {
    return this.cages[cageId];
  }

  public getMountedView(): WebContentsView | null {
    return this.mountedView;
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

  public getSnapshot(): WorkbenchStateSnapshot {
    return {
      liveMode: this.liveMode,
      daemonPid: this.engineClient.daemonPid,
      socketPath: this.engineClient.socketPath,
      activeCageId: this.activeCageId,
      lastSwitchLatencyMs: this.lastSwitchLatencyMs,
      chromeVersion: this.chromeVersion,
      spoofedUserAgent: this.spoofedUserAgent,
      bookmarks: PRESET_BOOKMARKS,
      findInPage: { ...this.findInPageState },
      cages: {
        'cage-a': this.serializeCage('cage-a'),
        'cage-b': this.serializeCage('cage-b')
      }
    };
  }

  private serializeCage(cageId: CageId): CageStateSnapshot {
    const cage = this.cages[cageId];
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
        lastError: tab.lastError
      };
    });

    return {
      id: cage.id,
      preset: cage.preset,
      partition: cage.partition,
      localProxyHost: cage.gateway?.local_proxy_host ?? '127.0.0.1',
      localProxyPort: cage.gateway?.local_proxy_port ?? 0,
      proxyRules: cage.proxyRules,
      upstreamScheme: cage.gateway?.upstream_proxy.split('://')[0] ?? 'socks5',
      upstreamEndpoint: cage.gateway?.upstream_proxy ?? '',
      killSwitchEngaged: cage.killSwitchEngaged,
      sessionLocked: cage.sessionLocked,
      activeTabId: cage.activeTabId,
      tabs,
      lastObservedAcceptLanguage: cage.lastObservedAcceptLanguage,
      lastObservedUserAgent: cage.lastObservedUserAgent
    };
  }

  private emitState(): void {
    if (!this.mainWindow.isDestroyed()) {
      this.onStateChanged(this.getSnapshot());
    }
  }

  public dispose(): void {
    for (const cageId of ['cage-a', 'cage-b'] as const) {
      const cage = this.cages[cageId];
      for (const tab of [...cage.tabs]) {
        this.destroyTabView(tab);
      }
      cage.tabs = [];
    }
  }
}
