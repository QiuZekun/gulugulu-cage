import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  countryCodeToFlag,
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  isSupportedMockRegion,
  REGION_PRESETS,
  type SupportedMockRegion
} from '../shared/regionPresets';
import {
  MOCK_INSPECT_URL,
  type CageContextAction,
  type CageId,
  type CageProfileDTO,
  type CageStateSnapshot,
  type HostMemoryFootprintSnapshot,
  type PreflightResult,
  type ProxyConfigInput,
  type ProxyProtocol,
  type TerminalTabPreset,
  type ThemeMode,
  type WorkbenchStateSnapshot,
  type WorkspaceMount
} from '../shared/types';
import {
  TerminalSplitPanel,
  type TerminalSplitPanelHandle
} from './TerminalSplitPanel';

const STORAGE_KEY_THEME = 'gulugulu.theme';
const STORAGE_KEY_SIDEBAR_COLLAPSED = 'gulugulu.sidebarCollapsed';
const STORAGE_KEY_IP_MASKED = 'gulugulu.ipMasked';
const STORAGE_KEY_TERMINAL_WIDTH = 'gulugulu.terminalSplitWidth';
const MIN_TERMINAL_PANE_WIDTH = 300;
const MIN_BROWSER_PANE_WIDTH = 340;
const SPLITTER_WIDTH_PX = 5;
const DEFAULT_TERMINAL_PANE_WIDTH = 500;

interface ProfileFormState {
  mode: 'create' | 'edit';
  editId?: CageId;
  name: string;
  countryCode: string;
  timezone: string;
  locale: string;
  acceptLanguage: string;
  startUrl: string;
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
    `整机总物理内存 (phys_footprint): ${mem.totalPhysFootprintMB.toFixed(1)} MB (${mem.totalPhysFootprintGB.toFixed(2)} GB / 2.50 GB 红线)`,
    `Electron 进程树 (${mem.electronProcessCount} 进程): ${mem.electronPhysFootprintMB.toFixed(1)} MB`,
    `gulugulu-engine-host 守护进程: ${mem.daemonPhysFootprintMB.toFixed(1)} MB`,
    vmPart
  ].join(' · ');
}

function resolveCageStatusVisual(cage: CageStateSnapshot): {
  dotClass: 'online' | 'hibernated' | 'blocked' | 'cut' | 'checking' | 'idle';
  badgeIcon: string;
  shortLabel: string;
} {
  if (cage.preflightStatus === 'blocked') {
    return { dotClass: 'blocked', badgeIcon: '🔴', shortLabel: '熔断阻断' };
  }
  if (cage.preflightStatus === 'checking') {
    return { dotClass: 'checking', badgeIcon: '🟡', shortLabel: '预检中…' };
  }
  if (cage.preflightStatus === 'passed') {
    if (cage.killSwitchEngaged) {
      return { dotClass: 'cut', badgeIcon: '✂️', shortLabel: '已断流' };
    }
    if (cage.hibernated) {
      return cage.containerFrozen
        ? { dotClass: 'hibernated', badgeIcon: '❄️', shortLabel: '已冷冻' }
        : { dotClass: 'hibernated', badgeIcon: '🌙', shortLabel: '已休眠' };
    }
    return { dotClass: 'online', badgeIcon: '🟢', shortLabel: '已锁定在线' };
  }
  return { dotClass: 'idle', badgeIcon: '⚪', shortLabel: '未启动' };
}

function readInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_THEME);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return 'dark';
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

function toMockRegionForCountry(countryCode: string): SupportedMockRegion {
  const lower = countryCode.trim().toLowerCase();
  return isSupportedMockRegion(lower) ? lower : 'in';
}

function buildCreateFormState(liveMode: boolean): ProfileFormState {
  const inPreset = getRegionPreset('IN') ?? REGION_PRESETS[0];
  return {
    mode: 'create',
    name: `${inPreset.countryNameZh}主力号`,
    countryCode: inPreset.countryCode,
    timezone: inPreset.defaultTimezone,
    locale: inPreset.locale,
    acceptLanguage: inPreset.acceptLanguage,
    startUrl: liveMode ? inPreset.defaultStartUrl : MOCK_INSPECT_URL,
    protocol: liveMode ? 'socks5' : 'mock',
    mockRegion: 'in',
    host: '127.0.0.1',
    port: '1080',
    username: '',
    password: '',
    hasSavedKeychainPassword: false,
    clearSavedPassword: false,
    workspaceMounts: []
  };
}

function buildEditFormState(profile: CageProfileDTO): ProfileFormState {
  const isMock = profile.proxy.protocol === 'mock';
  const rawMock = profile.proxy.host.toLowerCase();
  return {
    mode: 'edit',
    editId: profile.id,
    name: profile.name,
    countryCode: profile.countryCode,
    timezone: profile.timezone,
    locale: profile.locale,
    acceptLanguage: profile.acceptLanguage,
    startUrl: profile.startUrl,
    protocol: profile.proxy.protocol,
    mockRegion: isSupportedMockRegion(rawMock)
      ? rawMock
      : toMockRegionForCountry(profile.countryCode),
    host: isMock ? '127.0.0.1' : profile.proxy.host,
    port: isMock ? '1080' : String(profile.proxy.port),
    username: profile.proxy.username ?? '',
    password: '',
    hasSavedKeychainPassword: profile.hasProxyPassword,
    clearSavedPassword: false,
    workspaceMounts: (profile.workspaceMounts ?? []).map((m) => ({ ...m }))
  };
}

function buildProxyInputFromForm(form: ProfileFormState): ProxyConfigInput {
  if (form.protocol === 'mock') {
    return {
      protocol: 'mock',
      host: form.mockRegion,
      port: 0,
      clearPassword: true
    };
  }
  const parsedPort = Number(form.port.trim());
  const out: ProxyConfigInput = {
    protocol: form.protocol,
    host: form.host.trim(),
    port: parsedPort,
    username: form.username.trim() || undefined
  };
  if (form.clearSavedPassword) {
    out.clearPassword = true;
  } else if (form.password.length > 0) {
    out.password = form.password;
  }
  return out;
}

export function App(): React.JSX.Element {
  const [state, setState] = useState<WorkbenchStateSnapshot | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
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

  const [terminalOpen, setTerminalOpen] = useState<boolean>(false);
  const [terminalWidthPx, setTerminalWidthPx] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(STORAGE_KEY_TERMINAL_WIDTH));
      if (Number.isFinite(saved) && saved >= MIN_TERMINAL_PANE_WIDTH && saved <= 1400) {
        return Math.round(saved);
      }
    } catch {
      // Ignore
    }
    return DEFAULT_TERMINAL_PANE_WIDTH;
  });
  const [splitStageWidth, setSplitStageWidth] = useState<number>(1138);
  const [isDraggingSplitter, setIsDraggingSplitter] = useState<boolean>(false);

  const [modalForm, setModalForm] = useState<ProfileFormState | null>(null);
  const [modalSaving, setModalSaving] = useState<boolean>(false);
  const [modalTesting, setModalTesting] = useState<boolean>(false);
  const [modalProbeResult, setModalProbeResult] = useState<PreflightResult | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [retryingCageId, setRetryingCageId] = useState<string | null>(null);

  const splitStageRef = useRef<HTMLDivElement | null>(null);
  const terminalPanelRef = useRef<TerminalSplitPanelHandle | null>(null);
  const pendingTerminalOpenActionRef = useRef<{
    cageId?: CageId;
    mode: 'ensure-bash' | 'new-tab';
    preset: TerminalTabPreset;
  } | null>(null);
  const splitterDragOriginRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const viewportRef = useRef<HTMLElement | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  // Sync theme attribute to root HTML & native Electron window/view backgrounds
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(STORAGE_KEY_THEME, theme);
    } catch {
      // Ignore
    }
    void window.gulugulu.setThemeBackground(theme).catch(() => {});
  }, [theme]);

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

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_TERMINAL_WIDTH, String(Math.round(terminalWidthPx)));
    } catch {
      // Ignore
    }
  }, [terminalWidthPx]);

  const effectiveTerminalWidth = useMemo(() => {
    const maxAllowed = Math.max(
      MIN_TERMINAL_PANE_WIDTH,
      splitStageWidth - MIN_BROWSER_PANE_WIDTH - SPLITTER_WIDTH_PX
    );
    return Math.round(Math.min(maxAllowed, Math.max(MIN_TERMINAL_PANE_WIDTH, terminalWidthPx)));
  }, [terminalWidthPx, splitStageWidth]);

  // 1-second ticker for real-time target country IANA clock in bottom status bar
  useEffect(() => {
    const timer = window.setInterval(() => {
      setClockNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const syncViewportBounds = useCallback(() => {
    const el = viewportRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const winW = window.innerWidth;
    const winH = window.innerHeight;
    const x = Math.max(0, Math.round(rect.left));
    const y = Math.max(0, Math.round(rect.top));
    const width = Math.max(0, Math.round(rect.width));
    const height = Math.max(0, Math.round(rect.height));
    const rightInset = Math.max(0, Math.round(winW - (rect.left + rect.width)));
    const bottomInset = Math.max(0, Math.round(winH - (rect.top + rect.height)));

    void window.gulugulu.setViewportBounds({
      x,
      y,
      width,
      height,
      rightInset,
      bottomInset
    });
  }, []);

  useEffect(() => {
    let mounted = true;
    void window.gulugulu.getInitialState().then((initial) => {
      if (mounted) {
        setState(initial);
      }
    });

    const unsubState = window.gulugulu.onStateChanged((next) => {
      setState(next);
    });

    const unsubFocusUrl = window.gulugulu.onFocusAddressBar(() => {
      const input = addressInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });

    const unsubFind = window.gulugulu.onToggleFindBar((visible) => {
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
      if (opts?.preset) {
        pendingTerminalOpenActionRef.current = {
          mode: 'new-tab',
          preset: opts.preset
        };
        setTerminalOpen(true);
        return;
      }
      if (opts?.forceOpen) {
        setTerminalOpen(true);
        return;
      }
      setTerminalOpen((prev) => !prev);
    });

    return () => {
      mounted = false;
      unsubState();
      unsubFocusUrl();
      unsubFind();
      unsubSidebar();
      unsubTerminal();
    };
  }, []);

  const isModalOpen = modalForm !== null;
  useEffect(() => {
    void window.gulugulu.setModalOpen(isModalOpen);
  }, [isModalOpen]);

  const activeCage =
    state && state.activeCageId ? state.cages[state.activeCageId] ?? null : null;
  const activeTab = activeCage
    ? activeCage.tabs.find((t) => t.id === activeCage.activeTabId) ?? activeCage.tabs[0] ?? null
    : null;

  useEffect(() => {
    if (!addressFocused) {
      if (activeTab) {
        setAddressInput(activeTab.url);
      } else if (activeCage) {
        setAddressInput(activeCage.profile.startUrl);
      }
    }
  }, [activeTab?.id, activeTab?.url, activeCage?.id, addressFocused]);

  // Immediate layout-phase viewport synchronization whenever sidebar/findbar/terminal split/state changes
  useLayoutEffect(() => {
    const stageEl = splitStageRef.current;
    if (stageEl && stageEl.clientWidth > 0) {
      setSplitStageWidth(stageEl.clientWidth);
    }
    syncViewportBounds();
  }, [
    syncViewportBounds,
    sidebarCollapsed,
    findVisible,
    terminalOpen,
    effectiveTerminalWidth,
    Boolean(state),
    activeCage?.id
  ]);

  useEffect(() => {
    const stageEl = splitStageRef.current;
    if (!stageEl) {
      return;
    }
    const updateStageWidth = () => {
      if (stageEl.clientWidth > 0) {
        setSplitStageWidth(stageEl.clientWidth);
      }
    };
    updateStageWidth();
    const stageObserver = new ResizeObserver(updateStageWidth);
    stageObserver.observe(stageEl);
    return () => {
      stageObserver.disconnect();
    };
  }, []);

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
      if (!terminalOpen) {
        pendingTerminalOpenActionRef.current = { cageId, mode, preset };
        setTerminalOpen(true);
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
    [terminalOpen]
  );

  const handleToggleTerminalPanel = useCallback(
    (preset?: TerminalTabPreset, targetCageId?: CageId) => {
      const cid = targetCageId ?? activeCage?.id ?? '';
      if (preset) {
        openTerminalWithAction(cid, 'new-tab', preset);
        return;
      }
      setTerminalOpen((prev) => !prev);
    },
    [activeCage?.id, openTerminalWithAction]
  );

  // Coordinate initial tab spawn & native macOS focus pull-back / release when opening or closing the terminal panel
  const prevTerminalOpenRef = useRef<boolean>(false);
  useEffect(() => {
    const justOpened = terminalOpen && !prevTerminalOpenRef.current;
    const justClosed = !terminalOpen && prevTerminalOpenRef.current;
    prevTerminalOpenRef.current = terminalOpen;

    if (justClosed) {
      pendingTerminalOpenActionRef.current = null;
      window.gulugulu.setTerminalFocused(false, true);
      return;
    }

    if (justOpened) {
      void window.gulugulu.focusMainRenderer(true);
      const pending = pendingTerminalOpenActionRef.current;
      pendingTerminalOpenActionRef.current = null;
      const targetCid = pending?.cageId || activeCage?.id || '';
      if (!targetCid) {
        return;
      }
      if (pending) {
        if (pending.mode === 'ensure-bash') {
          void terminalPanelRef.current?.ensureTabForCage(targetCid, pending.preset);
        } else {
          void terminalPanelRef.current?.openTabForCage(targetCid, pending.preset);
        }
        return;
      }
      const existingCount = activeCage?.ptySessions?.length ?? 0;
      if (existingCount === 0) {
        void terminalPanelRef.current?.ensureTabForCage(targetCid, 'bash');
      } else {
        requestAnimationFrame(() => {
          terminalPanelRef.current?.focusActiveTerminal();
        });
      }
    }
  }, [terminalOpen, activeCage?.id, activeCage?.ptySessions?.length]);

  const applySplitterDragClientX = useCallback((clientX: number) => {
    const origin = splitterDragOriginRef.current;
    const stageEl = splitStageRef.current;
    if (!origin) {
      return;
    }
    const stageW = stageEl && stageEl.clientWidth > 0 ? stageEl.clientWidth : window.innerWidth;
    const maxW = Math.max(
      MIN_TERMINAL_PANE_WIDTH,
      stageW - MIN_BROWSER_PANE_WIDTH - SPLITTER_WIDTH_PX
    );
    const delta = clientX - origin.startX;
    const clamped = Math.round(
      Math.min(maxW, Math.max(MIN_TERMINAL_PANE_WIDTH, origin.startWidth + delta))
    );
    setTerminalWidthPx(clamped);
  }, []);

  const splitterCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      splitterCleanupRef.current?.();
      splitterCleanupRef.current = null;
    };
  }, []);

  const handleSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      splitterCleanupRef.current?.();

      splitterDragOriginRef.current = {
        startX: e.clientX,
        startWidth: effectiveTerminalWidth
      };
      setIsDraggingSplitter(true);

      const onMove = (ev: MouseEvent | PointerEvent) => {
        applySplitterDragClientX(ev.clientX);
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (splitterCleanupRef.current === cleanup) {
          splitterCleanupRef.current = null;
        }
      };
      const onUp = () => {
        cleanup();
        splitterDragOriginRef.current = null;
        setIsDraggingSplitter(false);
      };

      // Attach synchronously on pointerdown so zero frame-0 pointermove events are missed
      window.addEventListener('pointermove', onMove);
      window.addEventListener('mousemove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('pointercancel', onUp);
      splitterCleanupRef.current = cleanup;

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic PointerEvents in automated verification may not register an active pointerId
      }
    },
    [effectiveTerminalWidth, applySplitterDragClientX]
  );

  const handleOpenLinkInSameCage = useCallback((cageId: CageId, url: string) => {
    const trimmed = url.trim();
    if (!cageId || !/^https?:\/\//i.test(trimmed)) {
      return;
    }
    void window.gulugulu.createTab(trimmed, cageId).then(setState);
  }, []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) {
      return;
    }
    syncViewportBounds();
    const observer = new ResizeObserver(() => {
      syncViewportBounds();
    });
    observer.observe(el);
    window.addEventListener('resize', syncViewportBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncViewportBounds);
    };
  }, [syncViewportBounds]);

  const openCreateModal = useCallback(() => {
    setModalError(null);
    setModalProbeResult(null);
    setModalForm(buildCreateFormState(Boolean(state?.liveMode)));
  }, [state?.liveMode]);

  const openEditModal = useCallback((profile: CageProfileDTO) => {
    setModalError(null);
    setModalProbeResult(null);
    setModalForm(buildEditFormState(profile));
  }, []);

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
    setModalProbeResult(null);
    setModalForm((prev) => {
      if (!prev) {
        return prev;
      }
      const nextMockRegion = toMockRegionForCountry(countryCode);
      const shouldUpdateName =
        prev.mode === 'create' &&
        (prev.name.endsWith('主力号') ||
          prev.name.endsWith('养号笼') ||
          prev.name.trim() === '');
      const nextStartUrl =
        prev.protocol !== 'mock'
          ? prev.startUrl && !prev.startUrl.toLowerCase().includes('whoami.cage.test')
            ? prev.startUrl
            : preset.defaultStartUrl || DEFAULT_NURTURE_START_URL
          : prev.startUrl || MOCK_INSPECT_URL;
      return {
        ...prev,
        countryCode: preset.countryCode,
        name: shouldUpdateName ? `${preset.countryNameZh}主力号` : prev.name,
        timezone: preset.defaultTimezone,
        locale: preset.locale,
        acceptLanguage: preset.acceptLanguage,
        startUrl: nextStartUrl,
        mockRegion: nextMockRegion
      };
    });
  };

  const handleTestDraftProxy = async () => {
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
        expectedCountry: modalForm.countryCode,
        proxy: proxyInput
      });
      setModalProbeResult(res);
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
      const proxyInput = buildProxyInputFromForm(modalForm);
      const workspaceMountsInput = modalForm.workspaceMounts.map((m) => ({
        id: m.id,
        name: m.name.trim(),
        hostPath: m.hostPath,
        readOnly: m.readOnly
      }));
      if (modalForm.mode === 'create') {
        const created = await window.gulugulu.createProfile({
          name: modalForm.name,
          countryCode: modalForm.countryCode,
          timezone: modalForm.timezone,
          locale: modalForm.locale,
          acceptLanguage: modalForm.acceptLanguage,
          startUrl: modalForm.startUrl,
          proxy: proxyInput,
          workspaceMounts: workspaceMountsInput
        });
        setModalForm(null);
        const switched = await window.gulugulu.switchCage(created.id);
        setState(switched.state);
      } else if (modalForm.editId) {
        const targetId = modalForm.editId;
        const existingProfile = state?.cages[targetId]?.profile;
        const proxyUnchanged =
          existingProfile !== undefined &&
          modalForm.protocol === existingProfile.proxy.protocol &&
          (modalForm.protocol === 'mock'
            ? modalForm.mockRegion === existingProfile.proxy.host.toLowerCase()
            : modalForm.host.trim() === existingProfile.proxy.host &&
              Number(modalForm.port.trim()) === existingProfile.proxy.port &&
              (modalForm.username.trim() || undefined) === existingProfile.proxy.username &&
              modalForm.password.length === 0 &&
              !modalForm.clearSavedPassword);

        await window.gulugulu.updateProfile({
          id: targetId,
          name: modalForm.name,
          countryCode: modalForm.countryCode,
          timezone: modalForm.timezone,
          locale: modalForm.locale,
          acceptLanguage: modalForm.acceptLanguage,
          startUrl: modalForm.startUrl,
          ...(proxyUnchanged ? {} : { proxy: proxyInput }),
          workspaceMounts: workspaceMountsInput
        });
        setModalForm(null);
        const refreshed = await window.gulugulu.getInitialState();
        setState(refreshed);
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalSaving(false);
    }
  };

  const handleDeleteCage = useCallback(async (cageId: CageId) => {
    await window.gulugulu.deleteProfile(cageId);
    const refreshed = await window.gulugulu.getInitialState();
    setState(refreshed);
  }, []);

  const handleDeleteProfileInModal = async () => {
    if (!modalForm || modalForm.mode !== 'edit' || !modalForm.editId) {
      return;
    }
    setModalError(null);
    setModalSaving(true);
    try {
      await handleDeleteCage(modalForm.editId);
      setModalForm(null);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalSaving(false);
    }
  };

  const handleCageSwitch = async (cageId: CageId) => {
    const res = await window.gulugulu.switchCage(cageId);
    setState(res.state);
  };

  const handleRetryPreflight = useCallback(async (cageId: CageId) => {
    setRetryingCageId(cageId);
    try {
      const res = await window.gulugulu.retryPreflight(cageId);
      setState(res.state);
    } finally {
      setRetryingCageId(null);
    }
  }, []);

  const handleHibernateToggle = useCallback(async (cage: CageStateSnapshot) => {
    if (cage.hibernated) {
      const next = await window.gulugulu.wakeCage(cage.id);
      setState(next);
    } else if (cage.preflightStatus === 'passed') {
      const next = await window.gulugulu.hibernateCage(cage.id);
      setState(next);
    }
  }, []);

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
      } else if (action === 'launch-agy') {
        if (state?.activeCageId !== cage.id) {
          const switched = await window.gulugulu.switchCage(cage.id);
          setState(switched.state);
        }
        openTerminalWithAction(cage.id, 'new-tab', 'agy');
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
        const next = await window.gulugulu.setKillSwitch(cage.id, !cage.killSwitchEngaged);
        setState(next);
      } else if (action === 'delete') {
        await handleDeleteCage(cage.id);
      }
    },
    [openEditModal, handleRetryPreflight, handleDeleteCage, state?.activeCageId, openTerminalWithAction]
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
  const activePresetMeta = modalForm ? getRegionPreset(modalForm.countryCode) : undefined;
  const cageIds = state?.cageOrder ?? [];
  const isBrowserActive =
    activeCage?.preflightStatus === 'passed' && !activeCage.hibernated;
  const isActiveCageMock = activeCage
    ? typeof activeCage.lastPreflight?.isMock === 'boolean'
      ? activeCage.lastPreflight.isMock
      : activeCage.profile.proxy.protocol === 'mock'
    : !state?.liveMode;
  const activeModeBadgeLabel = !isActiveCageMock
    ? activeCage
      ? `LIVE PROXY · ${activeCage.profile.proxy.protocol.toUpperCase()}`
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
    return c && c.preflightStatus === 'passed' && !c.killSwitchEngaged;
  }).length;

  return (
    <div className={`workbench-layout ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {/* =====================================================================
          1. Left Multi-Account Cages Sidebar (Arc / Linear Minimalist Rail)
         ===================================================================== */}
      {!sidebarCollapsed && (
        <aside className="workbench-sidebar" data-testid="workbench-sidebar">
          <div className="sidebar-traffic-header">
            <div className="sidebar-brand">
              <span className="brand-glyph">◈</span>
              <span className="brand-wordmark">Gulugulu</span>
            </div>
            <button
              type="button"
              data-testid="sidebar-toggle-btn"
              className="icon-ghost-btn"
              onClick={() => setSidebarCollapsed(true)}
              title="收起账号笼子侧边栏 (⌘B)"
              aria-label="收起侧边栏"
            >
              ⇤
            </button>
          </div>

          <div className="sidebar-section-bar">
            <span className="sidebar-section-title">账号笼子</span>
            <span className="sidebar-section-count" title="当前在线锁区笼子数 / 总配置数">
              {onlineCageCount} / {cageIds.length} 在线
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
                  title={`${cage.profile.flag} ${cage.profile.name} (${cage.profile.countryCode}) · ${statusVis.shortLabel}\n分区: ${cage.partition}\n代理: ${cage.profile.redactedProxyUrl}\n右键打开更多操作`}
                >
                  <div className="cage-card-top">
                    <span className="cage-card-flag">{cage.profile.flag}</span>
                    <span className="cage-card-name">{cage.profile.name}</span>
                    {shortcutNum && <span className="cage-card-shortcut">{shortcutNum}</span>}

                    <div
                      className="cage-card-quick-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        data-testid={`cage-terminal-${cid}`}
                        className="card-mini-btn"
                        onClick={() => {
                          void (async () => {
                            if (state?.activeCageId !== cid) {
                              const switched = await window.gulugulu.switchCage(cid);
                              setState(switched.state);
                            }
                            openTerminalWithAction(cid, 'ensure-bash', 'bash');
                          })();
                        }}
                        title="打开此笼隔离终端 / agy 分屏面板 (⌘J)"
                      >
                        💻
                      </button>
                      {(cage.preflightStatus === 'passed' || cage.hibernated) && (
                        <button
                          type="button"
                          data-testid={`cage-hibernate-${cid}`}
                          className="card-mini-btn"
                          onClick={() => void handleHibernateToggle(cage)}
                          title={
                            cage.hibernated
                              ? '唤醒并恢复该笼浏览器视图'
                              : '一键释放休眠该笼浏览器视图（省内存，保留登录态）'
                          }
                        >
                          {cage.hibernated ? '⚡' : '🌙'}
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid={`cage-preflight-${cid}`}
                        className="card-mini-btn"
                        onClick={() => void handleRetryPreflight(cid)}
                        title="重新执行锁区预检"
                      >
                        ↻
                      </button>
                      <button
                        type="button"
                        data-testid={`cage-edit-${cid}`}
                        className="card-mini-btn"
                        onClick={() => openEditModal(cage.profile)}
                        title="编辑代理与锁区配置"
                      >
                        ⚙
                      </button>
                    </div>
                  </div>

                  <div className="cage-card-meta">
                    <span className="cage-status-inline">
                      <span className={`cage-dot ${statusVis.dotClass}`} />
                      <span className="cage-status-text">{statusVis.shortLabel}</span>
                    </span>
                    <span className="cage-proto-tags">
                      <span className="cage-tag">{cage.profile.countryCode}</span>
                      <span className="cage-tag subtle">
                        {cage.profile.proxy.protocol.toUpperCase()}
                      </span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="sidebar-footer">
            <button
              type="button"
              data-testid="new-cage-btn"
              className="new-cage-primary-btn"
              onClick={openCreateModal}
              title="新建 Google 账号锁区笼子（国家预设模板 + Keychain 账密托管）"
            >
              <span>＋</span>
              <span>新建谷歌笼子</span>
            </button>

            <div
              className="engine-mini-card"
              data-testid="engine-status-card"
              title={memTooltip}
            >
              <div className="engine-mini-row">
                <span className="engine-mini-title">
                  <span
                    className={`cage-dot ${state?.engineRuntime?.vmRunning ? 'online' : 'checking'}`}
                  />
                  <span>
                    {state?.engineRuntime?.vmRunning
                      ? '无头微内核底座在线'
                      : '宿主机零泄漏网关就绪'}
                  </span>
                </span>
                <span className="engine-mini-val">
                  {engineBaseMB !== null ? `${Math.round(engineBaseMB)} MB` : '—'}
                </span>
              </div>
              <div className="engine-mini-sub">
                <span>
                  {state?.engineRuntime?.activeGatewayCount ?? 0} 独立隧道
                </span>
                {state?.lastSwitchLatencyMs !== null &&
                  state?.lastSwitchLatencyMs !== undefined && (
                    <span>瞬切 {state.lastSwitchLatencyMs.toFixed(1)}ms</span>
                  )}
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* =====================================================================
          Right Main Column: Top HUD & Browser Chrome + 120fps Viewport + Statusbar
         ===================================================================== */}
      <div className="workbench-main-col">
        <header className="workbench-topbar" data-testid="workbench-topbar">
          {/* Row 1: Region Lock HUD (Security Posture Bar) */}
          <div
            className={`hud-row ${sidebarCollapsed ? 'with-traffic-padding' : ''}`}
            data-testid="hud-row"
          >
            <div className="hud-left">
              {sidebarCollapsed && (
                <button
                  type="button"
                  data-testid="sidebar-expand-btn"
                  className="icon-ghost-btn"
                  onClick={() => setSidebarCollapsed(false)}
                  title="展开账号笼子侧边栏 (⌘B)"
                  aria-label="展开侧边栏"
                >
                  ⇥
                </button>
              )}

              {activeCage ? (
                <>
                  <div
                    data-testid="region-lock-hud"
                    className={`hud-shield-pill ${
                      activeCage.preflightStatus === 'blocked'
                        ? 'danger'
                        : activeCage.killSwitchEngaged
                          ? 'cut'
                          : activeCage.preflightStatus === 'checking'
                            ? 'checking'
                            : activeCage.hibernated
                              ? 'hibernated'
                              : activeCage.preflightStatus === 'passed'
                                ? 'locked'
                                : 'idle'
                    }`}
                    title={`隔离分区: ${activeCage.partition} | 绑定代理: ${activeCage.profile.redactedProxyUrl}`}
                  >
                    {activeCage.preflightStatus === 'blocked' ? (
                      <>
                        <span>🚨 锁区熔断红盾</span>
                        <span className="hud-sep">·</span>
                        <span>{activeCage.lastPreflight?.code ?? 'BLOCKED'}</span>
                      </>
                    ) : activeCage.preflightStatus === 'checking' ? (
                      <span>🔄 Pre-flight 出口预检中…</span>
                    ) : activeCage.killSwitchEngaged ? (
                      <>
                        <span>✂️ 断流警示</span>
                        <span className="hud-sep">·</span>
                        <span>0 直连回退</span>
                      </>
                    ) : activeCage.hibernated ? (
                      <>
                        <span>
                          🌙 {activeCage.profile.flag} {activeCage.profile.countryName}
                        </span>
                        <span className="hud-sep">·</span>
                        <span>视图已休眠</span>
                      </>
                    ) : activeCage.preflightStatus === 'passed' ? (
                      <span>
                        🛡️ {activeCage.profile.flag} {activeCage.profile.countryName} Locked
                      </span>
                    ) : (
                      <span>
                        ⚪ {activeCage.profile.flag} {activeCage.profile.countryName} 待激活
                      </span>
                    )}
                  </div>

                  {rawExitIp && (
                    <button
                      type="button"
                      data-testid="hud-ip-mask-btn"
                      className="hud-meta-pill interactive"
                      onClick={() => setIpMasked((prev) => !prev)}
                      title={
                        ipMasked
                          ? '当前已脱敏打码（方便录屏/截图分享），点击切换显示完整出口 IP'
                          : '当前显示完整出口 IP，点击一键打码脱敏'
                      }
                    >
                      <span className="mono-text" data-testid="hud-exit-ip-text">
                        {displayExitIp}
                      </span>
                      <span className="mask-eye-tag">{ipMasked ? '打码' : '完整'}</span>
                    </button>
                  )}

                  <span
                    className="hud-meta-pill"
                    data-testid="hud-timezone"
                    title={`CDP & 会话锁定 IANA 时区 (${activeCage.profile.locale})`}
                  >
                    <span>🕒</span>
                    <span className="mono-text">{activeCage.profile.timezone}</span>
                  </span>

                  <span
                    data-testid="active-cage-mode-badge"
                    className={`mode-badge ${!isActiveCageMock ? 'live' : 'mock'}`}
                    title={
                      !isActiveCageMock
                        ? '真实外部代理模式'
                        : '内置离线回环 Mock 代理模式（0 外网连接）'
                    }
                  >
                    {activeModeBadgeLabel}
                  </span>
                </>
              ) : (
                <span className="hud-empty-title">Gulugulu Cage · 请新建或选择账号笼子</span>
              )}
            </div>

            <div className="hud-right">
              <button
                type="button"
                data-testid="toggle-terminal-btn"
                className={`hud-terminal-btn ${terminalOpen ? 'active' : ''}`}
                disabled={!activeCage}
                onClick={() => handleToggleTerminalPanel()}
                title="展开/收起当前笼子的五重 Namespace 隔离终端与 agy 分屏面板 (⌘J)"
              >
                <span>💻 终端 / agy</span>
                {activeCage && (activeCage.ptySessions?.length ?? 0) > 0 && (
                  <span className="terminal-count-badge mono-text">
                    {activeCage.ptySessions.length}
                  </span>
                )}
              </button>

              <div
                className={`hud-meta-pill memory-pill ${
                  mem && !mem.withinBudget ? 'over-budget' : ''
                }`}
                data-testid="hud-total-memory"
                title={memTooltip}
              >
                <span className="mem-label">RAM</span>
                <span className="mono-text">{memShortText}</span>
              </div>

              {activeCage && activeCage.preflightStatus === 'passed' && (
                <button
                  type="button"
                  data-testid="hud-kill-switch-btn"
                  className={`hud-ks-btn ${activeCage.killSwitchEngaged ? 'engaged' : ''}`}
                  onClick={() =>
                    void window.gulugulu
                      .setKillSwitch(activeCage.id, !activeCage.killSwitchEngaged)
                      .then(setState)
                  }
                  title="物理级 Kill Switch：一键切断/恢复当前笼子代理网关与全部活跃连接（0 直连回退）"
                >
                  {activeCage.killSwitchEngaged ? '🔌 恢复联网' : '✂️ Kill Switch'}
                </button>
              )}

              {activeCage && (
                <button
                  type="button"
                  data-testid="edit-active-cage-btn"
                  className="icon-ghost-btn"
                  onClick={() => openEditModal(activeCage.profile)}
                  title="编辑当前笼子代理与时区配置"
                  aria-label="编辑当前笼子配置"
                >
                  ⚙
                </button>
              )}

              <button
                type="button"
                data-testid="theme-toggle-btn"
                className="icon-ghost-btn"
                onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                title={theme === 'dark' ? '切换至极简亮色主题' : '切换至极简暗色主题'}
                aria-label="切换亮暗主题"
              >
                {theme === 'dark' ? '☀' : '☾'}
              </button>
            </div>
          </div>

          {/* Row 2: Multi-Tab Strip (Supports +, Close, Switch & Drag-to-Reorder) */}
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
                      {tab.isLoading ? '◌' : activeCage.profile.flag}
                    </span>
                    <span className="tab-title">{tab.title || tab.url || 'New Tab'}</span>
                    <button
                      type="button"
                      className="tab-close-btn"
                      aria-label="Close Tab"
                      onClick={(e) => {
                        e.stopPropagation();
                        void window.gulugulu.closeTab(tab.id).then(setState);
                      }}
                    >
                      ×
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
                >
                  +
                </button>
              )}
            </div>
          </div>

          {/* Row 3: Streamlined Navigation + Centered Omnibox + Compact 4 Nurture Bookmarks */}
          <div className="browser-control-row" data-testid="browser-control-row">
            <div className="nav-btn-group">
              <button
                type="button"
                className="nav-icon-btn"
                disabled={!isBrowserActive || !activeTab?.canGoBack}
                onClick={() => void window.gulugulu.goBack().then(setState)}
                title="后退 (⌘[)"
              >
                ←
              </button>
              <button
                type="button"
                className="nav-icon-btn"
                disabled={!isBrowserActive || !activeTab?.canGoForward}
                onClick={() => void window.gulugulu.goForward().then(setState)}
                title="前进 (⌘])"
              >
                →
              </button>
              <button
                type="button"
                className="nav-icon-btn"
                disabled={!isBrowserActive}
                onClick={() => void window.gulugulu.reload().then(setState)}
                title="刷新 (⌘R)"
              >
                ↻
              </button>
            </div>

            <form className="omnibox-capsule" onSubmit={(e) => void handleAddressSubmit(e)}>
              <span
                className="partition-lock-chip"
                data-testid="omnibox-partition-badge"
                title={`独立持久化会话分区: ${activeCage?.partition ?? 'persist:cage'}`}
              >
                🔒 {activeCage ? activeCage.id : 'isolated'}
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
                    ? '输入网址或搜索词（120fps Metal · macOS 原生输入法 · ⌘L）'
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
                  className="bookmark-pill"
                  disabled={!isBrowserActive}
                  onClick={(e) => void handleBookmarkClick(bm.url, e.metaKey)}
                  onAuxClick={(e) => {
                    if (e.button === 1 && isBrowserActive) {
                      e.preventDefault();
                      void handleBookmarkClick(bm.url, true);
                    }
                  }}
                  title={`${bm.label} — ${bm.url}（⌘+点击在新标签页打开）`}
                >
                  <span className="bm-icon">{bm.icon}</span>
                  <span>{bm.label}</span>
                </button>
              ))}

              {isActiveCageMock && (
                <button
                  type="button"
                  data-testid="bookmark-mock-selftest"
                  className="bookmark-pill mock-pill"
                  disabled={!isBrowserActive}
                  onClick={(e) => void handleBookmarkClick(MOCK_INSPECT_URL, e.metaKey)}
                  title={`${MOCK_INSPECT_URL}（离线六维锁区自检页）`}
                >
                  <span>🧪</span>
                  <span>自检</span>
                </button>
              )}
            </div>
          </div>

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
              >
                ↑
              </button>
              <button
                type="button"
                className="nav-icon-btn small"
                onClick={() => void window.gulugulu.findInPage(findQuery, true, true)}
                title="下一个"
              >
                ↓
              </button>
              <button
                type="button"
                className="nav-icon-btn small"
                onClick={handleCloseFind}
                title="关闭 (Esc)"
              >
                ×
              </button>
            </div>
          )}
        </header>

        {/* ===================================================================
            Split Workspace Stage: Left Isolated xterm.js Panel + Right 120fps WebContentsView
           =================================================================== */}
        <div
          ref={splitStageRef}
          className={`workbench-split-stage ${isDraggingSplitter ? 'dragging-splitter' : ''}`}
          data-testid="workbench-split-stage"
        >
          <TerminalSplitPanel
            ref={terminalPanelRef}
            visible={terminalOpen}
            widthPx={effectiveTerminalWidth}
            theme={theme}
            activeCage={activeCage}
            cages={state?.cages ?? {}}
            onClosePanel={() => setTerminalOpen(false)}
            onOpenLinkInSameCage={handleOpenLinkInSameCage}
          />

          {terminalOpen && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="拖拽调整终端与浏览器分屏宽度"
              data-testid="terminal-split-resizer"
              className={`terminal-split-resizer ${isDraggingSplitter ? 'dragging' : ''}`}
              onPointerDown={handleSplitterPointerDown}
            />
          )}

          {/* Main 120fps WebContentsView Viewport Anchor */}
          <main
            ref={viewportRef}
            className="browser-viewport"
            data-testid="browser-viewport"
          >
          {!activeCage && state && (
            <div className="guard-stage">
              <div className="guard-card neutral">
                <div className="guard-badge neutral">READY TO CREATE</div>
                <h2>尚未配置任何 Google 锁区账号笼子</h2>
                <p className="guard-desc">
                  点击左侧「＋ 新建谷歌笼子」或下方按钮选择目标国家预设模板（🇮🇳 印度 / 🇺🇸 美国 /
                  🇯🇵 日本 / 🇸🇬 新加坡等），自动锁定标准 IANA 时区、Locale 与独立持久化分区。
                </p>
                <div className="guard-actions">
                  <button type="button" className="btn-primary" onClick={openCreateModal}>
                    ＋ 新建首个谷歌笼子
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeCage && activeCage.preflightStatus === 'checking' && (
            <div className="guard-stage" data-testid="preflight-checking-panel">
              <div className="guard-card checking">
                <div className="guard-badge checking">PRE-FLIGHT REGION GUARD · CHECKING</div>
                <h2>
                  🔄 正在对「{activeCage.profile.flag} {activeCage.profile.name}」执行锁区预检…
                </h2>
                <p className="guard-desc">
                  正在经绑定代理（<code>{activeCage.profile.redactedProxyUrl}</code>）实测出口
                  IP、国家代码、ASN 与延迟。校验通过前目标业务网页{' '}
                  <strong>0 字节请求发出</strong>。
                </p>
              </div>
            </div>
          )}

          {activeCage && activeCage.preflightStatus === 'idle' && (
            <div className="guard-stage" data-testid="preflight-idle-panel">
              <div className="guard-card neutral">
                <div className="guard-badge neutral">GATE-BEFORE-MOUNT · STANDBY</div>
                <h2>
                  {activeCage.profile.flag} {activeCage.profile.name} 待启动锁区预检
                </h2>
                <p className="guard-desc">
                  目标国家：<strong>{activeCage.profile.countryCode}</strong> · 时区{' '}
                  <code>{activeCage.profile.timezone}</code> · 代理{' '}
                  <code>{activeCage.profile.redactedProxyUrl}</code>
                </p>
                <div className="guard-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void handleRetryPreflight(activeCage.id)}
                  >
                    🛡️ 启动锁区预检并挂载浏览器
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => openEditModal(activeCage.profile)}
                  >
                    ⚙ 修改代理配置
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeCage &&
            activeCage.preflightStatus === 'passed' &&
            activeCage.hibernated && (
              <div className="guard-stage" data-testid="cage-hibernated-panel">
                <div className="guard-card neutral">
                  <div className="guard-badge neutral">MEMORY SAVER · HIBERNATED</div>
                  <h2>
                    🌙 「{activeCage.profile.flag} {activeCage.profile.name}」浏览器视图已休眠省内存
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
                      onClick={() =>
                        void window.gulugulu.wakeCage(activeCage.id).then(setState)
                      }
                    >
                      ⚡ 立即唤醒恢复浏览器视图
                    </button>
                  </div>
                </div>
              </div>
            )}

          {activeCage && activeCage.preflightStatus === 'blocked' && (
            <div className="guard-stage blocked-backdrop" data-testid="preflight-circuit-breaker">
              <div className="circuit-breaker-card">
                <div className="cb-header">
                  <div className="cb-icon">🚨</div>
                  <div className="cb-title-block">
                    <div className="cb-pill-row">
                      <span className="cb-code-badge" data-testid="cb-error-code">
                        {activeCage.lastPreflight?.code ?? 'BLOCKED'}
                      </span>
                      <span className="cb-shield-tag">
                        Pre-flight Region Guard · 启动前锁区一致性熔断器已触发
                      </span>
                    </div>
                    <h2 className="cb-heading">
                      已紧急拦截「{activeCage.profile.flag} {activeCage.profile.name}」启动，严禁脏流量出网！
                    </h2>
                  </div>
                </div>

                <div className="cb-reason-box" data-testid="cb-failure-reason">
                  {activeCage.lastPreflight?.reason ??
                    '代理出口国家与目标锁区国不一致或代理无法连接，已立即熔断阻断。'}
                </div>

                <div className="cb-compare-grid">
                  <div className="cb-compare-box expected">
                    <div className="cb-box-label">期望锁区目标（Expected Target Lock）</div>
                    <div className="cb-country-main" data-testid="cb-expected-country">
                      <span className="cb-big-flag">{activeCage.profile.flag}</span>
                      <span>
                        {activeCage.profile.countryName} ({activeCage.profile.countryCode})
                      </span>
                    </div>
                    <div className="cb-meta-list">
                      <div>
                        <span>锁定 IANA 时区：</span>
                        <code>{activeCage.profile.timezone}</code>
                      </div>
                      <div>
                        <span>锁定语言 / Locale：</span>
                        <code>{activeCage.profile.locale}</code>
                      </div>
                      <div>
                        <span>隔离浏览器分区：</span>
                        <code>{activeCage.partition}</code>
                      </div>
                    </div>
                  </div>

                  <div className="cb-compare-box actual">
                    <div className="cb-box-label">代理实测出口（Measured Proxy Exit）</div>
                    <div className="cb-country-main danger-text" data-testid="cb-actual-country">
                      {activeCage.lastPreflight?.actualCountry ? (
                        <>
                          <span className="cb-big-flag">
                            {countryCodeToFlag(activeCage.lastPreflight.actualCountry)}
                          </span>
                          <span>
                            实测出口国：{activeCage.lastPreflight.actualCountry}（与{' '}
                            {activeCage.profile.countryCode} 冲突）
                          </span>
                        </>
                      ) : (
                        <span>❌ 未能建立有效代理出口连接</span>
                      )}
                    </div>
                    <div className="cb-meta-list">
                      <div>
                        <span>实测出口 IP：</span>
                        <code data-testid="cb-exit-ip">
                          {activeCage.lastPreflight?.exitIp ?? 'N/A（代理不可达/认证失败）'}
                        </code>
                      </div>
                      <div>
                        <span>ASN / 运营商组织：</span>
                        <code data-testid="cb-exit-asn">
                          {activeCage.lastPreflight?.org ||
                            activeCage.lastPreflight?.asn ||
                            (activeCage.lastPreflight?.city ?? 'N/A')}
                        </code>
                      </div>
                      <div>
                        <span>绑定代理 / 探测 RTT：</span>
                        <code>
                          {activeCage.lastPreflight?.redactedProxy ||
                            activeCage.profile.redactedProxyUrl}
                          {activeCage.lastPreflight?.latencyMs !== null &&
                          activeCage.lastPreflight?.latencyMs !== undefined
                            ? ` (${activeCage.lastPreflight.latencyMs.toFixed(1)} ms)`
                            : ''}
                        </code>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="cb-zero-leak-banner">
                  🔒 <strong>零泄漏铁律保护已确认：</strong>
                  本笼网关已保持物理阻断（<code>Kill Switch = ON</code>），未挂载任何{' '}
                  <code>WebContentsView</code>，目标业务网页 <strong>0 请求发出</strong>，0 宿主机直连回退。
                </div>

                <div className="cb-actions">
                  <button
                    type="button"
                    data-testid="circuit-breaker-edit-btn"
                    className="btn-danger-primary"
                    onClick={() => openEditModal(activeCage.profile)}
                  >
                    ⚙ 修改代理配置
                  </button>
                  <button
                    type="button"
                    data-testid="circuit-breaker-retry-btn"
                    className="btn-secondary"
                    disabled={retryingCageId === activeCage.id}
                    onClick={() => void handleRetryPreflight(activeCage.id)}
                  >
                    {retryingCageId === activeCage.id ? '🔄 正在重新预检…' : '🔄 重新预检'}
                  </button>
                </div>
              </div>
            </div>
          )}
          </main>
        </div>

        {/* ===================================================================
            3. Bottom Real-Time Status Bar (28px Slim Telemetry Strip)
           =================================================================== */}
        <footer className="workbench-statusbar" data-testid="workbench-statusbar">
          <div className="statusbar-left">
            <span className="status-segment" data-testid="status-proxy-connection">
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
              ) : activeCage.preflightStatus === 'checking' ? (
                <>
                  <span className="cage-dot checking" />
                  <span>出口预检探测中…</span>
                </>
              ) : activeCage.killSwitchEngaged ? (
                <>
                  <span className="cage-dot cut" />
                  <span>Kill Switch 已物理断流</span>
                </>
              ) : activeCage.hibernated ? (
                <>
                  <span className="cage-dot hibernated" />
                  <span>视图休眠省内存中 ({activeCage.profile.proxy.protocol.toUpperCase()})</span>
                </>
              ) : activeCage.preflightStatus === 'passed' ? (
                <>
                  <span className="cage-dot online" />
                  <span>
                    隧道在线 ({activeCage.profile.proxy.protocol.toUpperCase()} · 127.0.0.1:
                    {activeCage.localProxyPort})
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
              className="status-segment interactive"
              onClick={() => setIpMasked((prev) => !prev)}
              title="点击切换出口 IP 打码脱敏 / 完整显示"
            >
              <span>{activeCage?.profile.flag ?? '🌐'}</span>
              <span className="mono-text">{displayExitIp}</span>
              {activeCage?.lastPreflight?.actualCountry && (
                <span className="status-muted">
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
            </button>

            <span className="status-divider" />

            <button
              type="button"
              data-testid="status-proxy-latency"
              className="status-segment interactive"
              disabled={!activeCage || refreshingLatency}
              onClick={() => void handleRefreshLatency()}
              title="代理实测 RTT 延迟（点击实时重测延迟）"
            >
              <span>⚡</span>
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

          <div className="statusbar-right">
            <span
              className="status-segment"
              data-testid="status-target-clock"
              title="按当前笼子锁定 IANA 时区实时跳动的目标国本地时钟"
            >
              <span>🕒</span>
              <span className="mono-text">{targetClockText}</span>
            </span>

            <span className="status-divider" />

            <span
              className={`status-segment ${mem && !mem.withinBudget ? 'danger-text' : ''}`}
              data-testid="status-total-memory"
              title={memTooltip}
            >
              <span>内存</span>
              <span className="mono-text">{memShortText}</span>
              <span className="status-muted">/ 2.5 GB</span>
            </span>
          </div>
        </footer>
      </div>

      {/* =====================================================================
          New / Edit CageProfile Modal (Hides WebContentsView while open)
         ===================================================================== */}
      {modalForm && (
        <div className="modal-overlay" data-testid="profile-modal">
          <div className="modal-panel">
            <div className="modal-header">
              <h3>
                {modalForm.mode === 'create'
                  ? '✨ 新建 Google 锁区养号笼子'
                  : `⚙ 编辑笼子配置 — ${modalForm.name}`}
              </h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={closeModal}
                aria-label="关闭弹窗"
              >
                ×
              </button>
            </div>

            <form className="modal-body" onSubmit={(e) => void handleSaveProfileModal(e)}>
              <div className="form-section">
                <label className="form-label">
                  1. 选择目标锁区国家/地区预设模板（自动匹配标准 IANA 时区与 Locale）
                </label>
                <div className="preset-grid">
                  {presets.map((p) => {
                    const selected = modalForm.countryCode === p.countryCode;
                    return (
                      <button
                        key={p.countryCode}
                        type="button"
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
                </div>
              </div>

              <div className="form-row-2col">
                <div className="form-field">
                  <label className="form-label">账号笼子名称</label>
                  <input
                    type="text"
                    className="form-input"
                    value={modalForm.name}
                    onChange={(e) => setModalForm({ ...modalForm, name: e.target.value })}
                    placeholder="如：印度 Gemini Ultra 主力号"
                    required
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">默认启动页</label>
                  <input
                    type="text"
                    className="form-input"
                    value={modalForm.startUrl}
                    onChange={(e) => setModalForm({ ...modalForm, startUrl: e.target.value })}
                    placeholder="https://gemini.google.com/app"
                    required
                  />
                </div>
              </div>

              <div className="form-row-2col">
                <div className="form-field">
                  <label className="form-label">
                    标准 IANA 时区（支持微调，如美东 America/New_York）
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    value={modalForm.timezone}
                    onChange={(e) => setModalForm({ ...modalForm, timezone: e.target.value })}
                    placeholder="Asia/Kolkata"
                    required
                  />
                  {activePresetMeta && activePresetMeta.timezoneOptions.length > 1 && (
                    <div className="tz-quick-picks">
                      {activePresetMeta.timezoneOptions.map((tz) => (
                        <button
                          key={tz}
                          type="button"
                          className={`tz-chip ${modalForm.timezone === tz ? 'active' : ''}`}
                          onClick={() => setModalForm({ ...modalForm, timezone: tz })}
                        >
                          {tz}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="form-field">
                  <label className="form-label">语言 Locale / Accept-Language</label>
                  <div className="locale-pair">
                    <input
                      type="text"
                      className="form-input locale-short"
                      value={modalForm.locale}
                      onChange={(e) => setModalForm({ ...modalForm, locale: e.target.value })}
                      placeholder="en-IN"
                      required
                    />
                    <input
                      type="text"
                      className="form-input"
                      value={modalForm.acceptLanguage}
                      onChange={(e) =>
                        setModalForm({ ...modalForm, acceptLanguage: e.target.value })
                      }
                      placeholder="en-IN,en;q=0.9"
                      required
                    />
                  </div>
                </div>
              </div>

              <div className="form-section proxy-box">
                <div className="proxy-box-header">
                  <label className="form-label">
                    2. 独立上游代理绑定（密码严格托管至 macOS Keychain，磁盘 0 明文）
                  </label>
                  <button
                    type="button"
                    className="btn-probe"
                    disabled={modalTesting}
                    onClick={() => void handleTestDraftProxy()}
                  >
                    {modalTesting ? '🔄 测速验区中…' : '⚡ 一键测速 & 验区'}
                  </button>
                </div>

                <div className="form-row-proxy">
                  <div className="form-field proto-col">
                    <label className="form-sublabel">协议</label>
                    <select
                      className="form-select"
                      value={modalForm.protocol}
                      onChange={(e) => {
                        const nextProto = e.target.value as ProxyProtocol;
                        setModalProbeResult(null);
                        setModalForm((prev) => {
                          if (!prev) {
                            return prev;
                          }
                          const presetDefaultUrl =
                            getRegionPreset(prev.countryCode)?.defaultStartUrl ||
                            DEFAULT_NURTURE_START_URL;
                          let nextStartUrl = prev.startUrl;
                          if (
                            nextProto !== 'mock' &&
                            prev.startUrl.toLowerCase().includes('whoami.cage.test')
                          ) {
                            nextStartUrl = presetDefaultUrl;
                          } else if (
                            nextProto === 'mock' &&
                            (!prev.startUrl || prev.startUrl === presetDefaultUrl)
                          ) {
                            nextStartUrl = MOCK_INSPECT_URL;
                          }
                          return {
                            ...prev,
                            protocol: nextProto,
                            startUrl: nextStartUrl
                          };
                        });
                      }}
                    >
                      <option value="socks5">SOCKS5</option>
                      <option value="http">HTTP</option>
                      {!state?.liveMode && <option value="mock">内置离线 Mock</option>}
                    </select>
                  </div>

                  {modalForm.protocol === 'mock' ? (
                    <div className="form-field host-col">
                      <label className="form-sublabel">
                        内置离线 Mock 节点（支持多国并发自检，选异国可测试红灯熔断）
                      </label>
                      <select
                        className="form-select"
                        value={modalForm.mockRegion}
                        onChange={(e) => {
                          setModalProbeResult(null);
                          setModalForm({
                            ...modalForm,
                            mockRegion: e.target.value as SupportedMockRegion
                          });
                        }}
                      >
                        {REGION_PRESETS.map((p) => {
                          const code = p.countryCode.toLowerCase();
                          return (
                            <option key={code} value={code}>
                              {p.flag} mock://{code} — {p.countryNameZh} ({p.expectedMockIp ?? 'Mock'})
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  ) : (
                    <>
                      <div className="form-field host-col">
                        <label className="form-sublabel">代理主机 / IP</label>
                        <input
                          type="text"
                          className="form-input"
                          value={modalForm.host}
                          onChange={(e) => {
                            setModalProbeResult(null);
                            setModalForm({ ...modalForm, host: e.target.value });
                          }}
                          placeholder="127.0.0.1 或 isp.proxy.example.com"
                          required
                        />
                      </div>
                      <div className="form-field port-col">
                        <label className="form-sublabel">端口</label>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          className="form-input"
                          value={modalForm.port}
                          onChange={(e) => {
                            setModalProbeResult(null);
                            setModalForm({ ...modalForm, port: e.target.value });
                          }}
                          placeholder="1080"
                          required
                        />
                      </div>
                    </>
                  )}
                </div>

                {modalForm.protocol !== 'mock' && (
                  <div className="form-row-2col">
                    <div className="form-field">
                      <label className="form-sublabel">代理用户名（可选）</label>
                      <input
                        type="text"
                        className="form-input"
                        value={modalForm.username}
                        onChange={(e) =>
                          setModalForm({ ...modalForm, username: e.target.value })
                        }
                        placeholder="留空表示免密代理"
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-sublabel">代理密码（🔐 macOS Keychain 加密托管）</label>
                      <input
                        type="password"
                        className="form-input"
                        value={modalForm.password}
                        disabled={modalForm.clearSavedPassword}
                        onChange={(e) =>
                          setModalForm({ ...modalForm, password: e.target.value })
                        }
                        placeholder={
                          modalForm.hasSavedKeychainPassword
                            ? '🔐 已托管于 macOS Keychain（留空保持原密码）'
                            : '输入代理密码（永不写入 profiles.json）'
                        }
                      />
                      {modalForm.hasSavedKeychainPassword && (
                        <label className="clear-pw-check">
                          <input
                            type="checkbox"
                            checked={modalForm.clearSavedPassword}
                            onChange={(e) =>
                              setModalForm({
                                ...modalForm,
                                clearSavedPassword: e.target.checked,
                                password: e.target.checked ? '' : modalForm.password
                              })
                            }
                          />
                          <span>从 macOS Keychain 清除已保存密码</span>
                        </label>
                      )}
                    </div>
                  </div>
                )}

                {modalProbeResult && (
                  <div
                    className={`probe-banner ${modalProbeResult.ok ? 'ok' : 'blocked'}`}
                    data-testid="modal-probe-result"
                  >
                    {modalProbeResult.ok ? (
                      <>
                        ✅ <strong>预检通过：</strong>出口国{' '}
                        <code>{modalProbeResult.actualCountry}</code> 与目标国{' '}
                        <code>{modalProbeResult.expectedCountry}</code> 一致 · IP{' '}
                        <code>{modalProbeResult.exitIp}</code> ·{' '}
                        {modalProbeResult.org || modalProbeResult.asn || 'Verified'} · ⚡{' '}
                        {modalProbeResult.latencyMs?.toFixed(1)} ms
                      </>
                    ) : (
                      <>
                        🚨 <strong>预检将触发熔断（{modalProbeResult.code}）：</strong>
                        {modalProbeResult.reason}
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="form-section proxy-box" data-testid="modal-workspace-mounts-section">
                <div className="proxy-box-header">
                  <label className="form-label">
                    3. 授权本地项目目录挂载（VirtioFS 仅挂载至本笼 /workspace/&lt;名称&gt;，跨笼物理隔离）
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

              {modalError && <div className="modal-error-banner">{modalError}</div>}

              <div className="modal-footer">
                <div>
                  {modalForm.mode === 'edit' && modalForm.editId && (
                    <button
                      type="button"
                      className="btn-delete"
                      disabled={modalSaving}
                      onClick={() => void handleDeleteProfileInModal()}
                    >
                      🗑 删除此笼子（含 Keychain 凭证）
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
                  <button type="submit" className="btn-primary" disabled={modalSaving}>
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
    </div>
  );
}
