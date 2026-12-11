import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  countryCodeToFlag,
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  REGION_PRESETS
} from '../shared/regionPresets';
import {
  MOCK_INSPECT_URL,
  type CageId,
  type CageProfileDTO,
  type PreflightResult,
  type ProxyConfigInput,
  type ProxyProtocol,
  type WorkbenchStateSnapshot
} from '../shared/types';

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
  mockRegion: 'in' | 'us';
  host: string;
  port: string;
  username: string;
  password: string;
  hasSavedKeychainPassword: boolean;
  clearSavedPassword: boolean;
}

function buildCreateFormState(liveMode: boolean): ProfileFormState {
  const inPreset = getRegionPreset('IN') ?? REGION_PRESETS[0];
  return {
    mode: 'create',
    name: `${inPreset.flag} ${inPreset.countryNameZh}养号笼`,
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
    clearSavedPassword: false
  };
}

function buildEditFormState(profile: CageProfileDTO): ProfileFormState {
  const isMock = profile.proxy.protocol === 'mock';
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
    mockRegion: profile.proxy.host.toLowerCase() === 'us' ? 'us' : 'in',
    host: isMock ? '127.0.0.1' : profile.proxy.host,
    port: isMock ? '1080' : String(profile.proxy.port),
    username: profile.proxy.username ?? '',
    password: '',
    hasSavedKeychainPassword: profile.hasProxyPassword,
    clearSavedPassword: false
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
  const [addressInput, setAddressInput] = useState<string>('');
  const [addressFocused, setAddressFocused] = useState<boolean>(false);
  const [findVisible, setFindVisible] = useState<boolean>(false);
  const [findQuery, setFindQuery] = useState<string>('');

  const [modalForm, setModalForm] = useState<ProfileFormState | null>(null);
  const [modalSaving, setModalSaving] = useState<boolean>(false);
  const [modalTesting, setModalTesting] = useState<boolean>(false);
  const [modalProbeResult, setModalProbeResult] = useState<PreflightResult | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [retryingCageId, setRetryingCageId] = useState<string | null>(null);

  const viewportRef = useRef<HTMLElement | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  const syncViewportBounds = useCallback(() => {
    const el = viewportRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    void window.gulugulu.setViewportBounds({
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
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

    return () => {
      mounted = false;
      unsubState();
      unsubFocusUrl();
      unsubFind();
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
  }, [syncViewportBounds, findVisible, Boolean(state)]);

  const openCreateModal = () => {
    setModalError(null);
    setModalProbeResult(null);
    setModalForm(buildCreateFormState(Boolean(state?.liveMode)));
  };

  const openEditModal = (profile: CageProfileDTO) => {
    setModalError(null);
    setModalProbeResult(null);
    setModalForm(buildEditFormState(profile));
  };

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
      const nextMockRegion: 'in' | 'us' = countryCode === 'US' ? 'us' : 'in';
      const shouldUpdateName =
        prev.mode === 'create' &&
        (prev.name.endsWith('养号笼') || prev.name.trim() === '');
      const nextStartUrl =
        prev.protocol !== 'mock'
          ? prev.startUrl && !prev.startUrl.toLowerCase().includes('whoami.cage.test')
            ? prev.startUrl
            : preset.defaultStartUrl || DEFAULT_NURTURE_START_URL
          : prev.startUrl || MOCK_INSPECT_URL;
      return {
        ...prev,
        countryCode: preset.countryCode,
        name: shouldUpdateName
          ? `${preset.flag} ${preset.countryNameZh}养号笼`
          : prev.name,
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

  const handleSaveProfileModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalForm) {
      return;
    }
    setModalError(null);
    setModalSaving(true);
    try {
      const proxyInput = buildProxyInputFromForm(modalForm);
      if (modalForm.mode === 'create') {
        const created = await window.gulugulu.createProfile({
          name: modalForm.name,
          countryCode: modalForm.countryCode,
          timezone: modalForm.timezone,
          locale: modalForm.locale,
          acceptLanguage: modalForm.acceptLanguage,
          startUrl: modalForm.startUrl,
          proxy: proxyInput
        });
        setModalForm(null);
        const switched = await window.gulugulu.switchCage(created.id);
        setState(switched.state);
      } else if (modalForm.editId) {
        const targetId = modalForm.editId;
        await window.gulugulu.updateProfile({
          id: targetId,
          name: modalForm.name,
          countryCode: modalForm.countryCode,
          timezone: modalForm.timezone,
          locale: modalForm.locale,
          acceptLanguage: modalForm.acceptLanguage,
          startUrl: modalForm.startUrl,
          proxy: proxyInput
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

  const handleDeleteProfileInModal = async () => {
    if (!modalForm || modalForm.mode !== 'edit' || !modalForm.editId) {
      return;
    }
    setModalError(null);
    setModalSaving(true);
    try {
      await window.gulugulu.deleteProfile(modalForm.editId);
      setModalForm(null);
      const refreshed = await window.gulugulu.getInitialState();
      setState(refreshed);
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

  const handleRetryPreflight = async (cageId: CageId) => {
    setRetryingCageId(cageId);
    try {
      const res = await window.gulugulu.retryPreflight(cageId);
      setState(res.state);
    } finally {
      setRetryingCageId(null);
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
  const isBrowserActive = activeCage?.preflightStatus === 'passed';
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

  return (
    <div className="workbench-shell">
      <header className="workbench-chrome">
        {/* Row 1: macOS Titlebar + Dynamic Cage Switcher + Profile Actions + Region Lock HUD */}
        <div className="titlebar-row">
          <div className="titlebar-left">
            <span className="brand-title">Gulugulu Cage</span>
            <span
              data-testid="active-cage-mode-badge"
              className={`mode-badge ${!isActiveCageMock ? 'live' : 'mock'}`}
              title={
                !isActiveCageMock
                  ? '当前笼子已绑定真实外部代理（走真实公网 GeoIP 预检与真实启动页）'
                  : '当前笼子使用内置离线回环 Mock 代理（0 外网连接）'
              }
            >
              {activeModeBadgeLabel}
            </span>
          </div>

          <div className="cage-switcher-wrap">
            <div className="cage-switcher" role="tablist" aria-label="Account Cages">
              {cageIds.map((cid) => {
                const cage = state?.cages[cid];
                if (!cage) {
                  return null;
                }
                const isActive = state?.activeCageId === cid;
                const pfStatus = cage.preflightStatus;
                const isDanger = pfStatus === 'blocked' || cage.killSwitchEngaged;
                const dotClass = isDanger
                  ? 'danger'
                  : pfStatus === 'checking'
                    ? 'checking'
                    : pfStatus === 'passed'
                      ? 'ok'
                      : 'idle';

                return (
                  <button
                    key={cid}
                    type="button"
                    data-testid={`cage-switch-${cid}`}
                    className={`cage-btn ${isActive ? 'active' : ''} ${isDanger ? 'killed' : ''}`}
                    onClick={() => void handleCageSwitch(cid)}
                    title={`${cage.profile.flag} ${cage.profile.name} (${cage.profile.countryCode}) · ${cage.partition} · ${cage.profile.redactedProxyUrl}`}
                  >
                    <span className="cage-flag">{cage.profile.flag}</span>
                    <span className="cage-label">{cage.profile.name}</span>
                    <span className={`status-dot ${dotClass}`} />
                  </button>
                );
              })}

              <button
                type="button"
                data-testid="new-cage-btn"
                className="cage-action-btn"
                onClick={openCreateModal}
                title="新建 Google 账号锁区笼子（内置国家预设 + Keychain 账密托管）"
              >
                + 新建
              </button>

              {activeCage && (
                <button
                  type="button"
                  data-testid="edit-active-cage-btn"
                  className="cage-action-btn"
                  onClick={() => openEditModal(activeCage.profile)}
                  title="编辑当前笼子代理配置、时区与 Keychain 账密"
                >
                  ⚙️ 配置
                </button>
              )}
            </div>

            {state?.lastSwitchLatencyMs !== null && state?.lastSwitchLatencyMs !== undefined && (
              <span className="switch-latency" title="Last native WebContentsView switch latency">
                ⚡ {state.lastSwitchLatencyMs.toFixed(2)}ms
              </span>
            )}
          </div>

          <div className="hud-and-kill">
            {activeCage && (
              <div
                data-testid="region-lock-hud"
                className={`region-hud-pill ${
                  activeCage.preflightStatus === 'blocked' || activeCage.killSwitchEngaged
                    ? 'danger'
                    : activeCage.preflightStatus === 'checking'
                      ? 'checking'
                      : 'locked'
                }`}
                title={`Partition: ${activeCage.partition} | Proxy: ${activeCage.profile.redactedProxyUrl}`}
              >
                {activeCage.preflightStatus === 'blocked' ? (
                  <>
                    <span>🚨 锁区熔断拦截</span>
                    <span className="hud-sep">·</span>
                    <span>{activeCage.lastPreflight?.code ?? 'BLOCKED'}</span>
                  </>
                ) : activeCage.preflightStatus === 'checking' ? (
                  <>
                    <span>🔄 Pre-flight 出口预检中…</span>
                  </>
                ) : activeCage.killSwitchEngaged ? (
                  <>
                    <span>⛔ Kill Switch 断网熔断中</span>
                    <span className="hud-sep">·</span>
                    <span>0 直连回退</span>
                  </>
                ) : (
                  <>
                    <span>
                      🛡️ {activeCage.profile.flag} {activeCage.profile.countryCode} Locked
                    </span>
                    {activeCage.lastPreflight?.exitIp && (
                      <>
                        <span className="hud-sep">·</span>
                        <span>{activeCage.lastPreflight.exitIp}</span>
                      </>
                    )}
                    {activeCage.lastPreflight?.latencyMs !== null &&
                      activeCage.lastPreflight?.latencyMs !== undefined && (
                        <>
                          <span className="hud-sep">·</span>
                          <span>⚡ {activeCage.lastPreflight.latencyMs.toFixed(0)}ms</span>
                        </>
                      )}
                    <span className="hud-sep">·</span>
                    <span>{activeCage.profile.timezone}</span>
                  </>
                )}
              </div>
            )}

            {activeCage && activeCage.preflightStatus === 'passed' && (
              <div className="kill-switch-group">
                <button
                  type="button"
                  className={`ks-btn ${activeCage.killSwitchEngaged ? 'engaged' : ''}`}
                  onClick={() =>
                    void window.gulugulu.setKillSwitch(
                      activeCage.id,
                      !activeCage.killSwitchEngaged
                    )
                  }
                  title="物理级切断/恢复当前笼子本地代理网关与浏览器连接池"
                >
                  {activeCage.killSwitchEngaged ? '🔌 恢复联网' : '✂️ 物理断流'}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Row 2: Active Cage Multi-Tab Strip */}
        <div className="tabstrip-row">
          <div className="tabs-scroll">
            {activeCage?.tabs.map((tab) => {
              const isTabActive = tab.id === activeCage.activeTabId;
              return (
                <div
                  key={tab.id}
                  className={`tab-item ${isTabActive ? 'active' : ''}`}
                  onClick={() => void window.gulugulu.switchTab(tab.id)}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      void window.gulugulu.closeTab(tab.id);
                    }
                  }}
                  title={tab.url}
                >
                  <span className={`tab-indicator ${tab.isLoading ? 'loading' : ''}`}>
                    {tab.isLoading ? '◌' : activeCage.profile.flag}
                  </span>
                  <span className="tab-title">{tab.title || tab.url || 'New Tab'}</span>
                  <button
                    type="button"
                    className="tab-close"
                    aria-label="Close Tab"
                    onClick={(e) => {
                      e.stopPropagation();
                      void window.gulugulu.closeTab(tab.id);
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
                className="new-tab-btn"
                title="在当前笼子内新建标签页 (Cmd+T)"
                onClick={() => void window.gulugulu.createTab()}
              >
                +
              </button>
            )}
          </div>
        </div>

        {/* Row 3: Navigation Controls + Omnibox Address Bar */}
        <div className="navbar-row">
          <div className="nav-buttons">
            <button
              type="button"
              className="nav-icon-btn"
              disabled={!isBrowserActive || !activeTab?.canGoBack}
              onClick={() => void window.gulugulu.goBack()}
              title="后退 (Cmd+[ / Cmd+Left)"
            >
              ←
            </button>
            <button
              type="button"
              className="nav-icon-btn"
              disabled={!isBrowserActive || !activeTab?.canGoForward}
              onClick={() => void window.gulugulu.goForward()}
              title="前进 (Cmd+] / Cmd+Right)"
            >
              →
            </button>
            <button
              type="button"
              className="nav-icon-btn"
              disabled={!isBrowserActive}
              onClick={() => void window.gulugulu.reload()}
              title="刷新 (Cmd+R)"
            >
              ↻
            </button>
          </div>

          <form className="omnibox-form" onSubmit={(e) => void handleAddressSubmit(e)}>
            <span className="partition-tag" title="独立持久化浏览器会话分区">
              🔒 {activeCage?.partition ?? 'persist:cage'}
            </span>
            <input
              ref={addressInputRef}
              type="text"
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
                  ? '输入网址或搜索词（支持 macOS 原生中文输入法，Cmd+L 聚焦）'
                  : 'Pre-flight 锁区预检通过前已锁定浏览器导航（目标网页 0 请求发出）'
              }
              spellCheck={false}
            />
            {activeTab?.lastError && (
              <span className="nav-error-pill" title={activeTab.lastError}>
                已阻断 / 连接失败
              </span>
            )}
          </form>
        </div>

        {/* Row 4: 4 Preset Anti-Drift Bookmarks Bar */}
        <div className="bookmarks-row">
          <span className="bookmarks-caption">养号快捷栏</span>
          <div className="bookmarks-list">
            {(state?.bookmarks ?? []).map((bm) => (
              <button
                key={bm.id}
                type="button"
                className="bookmark-chip"
                disabled={!isBrowserActive}
                onClick={(e) => void handleBookmarkClick(bm.url, e.metaKey)}
                onAuxClick={(e) => {
                  if (e.button === 1 && isBrowserActive) {
                    e.preventDefault();
                    void handleBookmarkClick(bm.url, true);
                  }
                }}
                title={`${bm.url}（点击打开，Cmd+点击在同笼新标签页打开）`}
              >
                <span className="bm-icon">{bm.icon}</span>
                <span>{bm.label}</span>
              </button>
            ))}

            {isActiveCageMock && (
              <>
                <span className="bookmarks-divider" />
                <button
                  type="button"
                  className="bookmark-chip mock-chip"
                  disabled={!isBrowserActive}
                  onClick={(e) => void handleBookmarkClick(MOCK_INSPECT_URL, e.metaKey)}
                  title={`${MOCK_INSPECT_URL}（离线 Mock 模式内置六维锁区自检页）`}
                >
                  <span className="bm-icon">🧪</span>
                  <span>离线锁区自检页</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Optional Row 5: Cmd+F Find-in-Page Bar */}
        {findVisible && (
          <div className="findbar-row">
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
              placeholder="输入查找内容（Enter 下一个，Shift+Enter 上一个，Esc 关闭）"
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
              title="上一个匹配"
            >
              ↑
            </button>
            <button
              type="button"
              className="nav-icon-btn small"
              onClick={() => void window.gulugulu.findInPage(findQuery, true, true)}
              title="下一个匹配"
            >
              ↓
            </button>
            <button
              type="button"
              className="nav-icon-btn small"
              onClick={handleCloseFind}
              title="关闭查找 (Esc)"
            >
              ×
            </button>
          </div>
        )}
      </header>

      {/* Main Viewport Anchor: hosts native WebContentsView when PASSED, or Pre-flight Guard UI when checking/blocked */}
      <main ref={viewportRef} className="browser-viewport">
        {!activeCage && state && (
          <div className="guard-stage">
            <div className="guard-card neutral">
              <div className="guard-badge neutral">READY TO CREATE</div>
              <h2>尚未配置任何 Google 锁区账号笼子</h2>
              <p className="guard-desc">
                点击下方按钮选择目标国家模板（🇮🇳 印度 / 🇺🇸 美国 / 🇯🇵 日本等），自动锁定标准 IANA
                时区、语言与独立会话分区。
              </p>
              <div className="guard-actions">
                <button type="button" className="btn-primary" onClick={openCreateModal}>
                  + 新建首个 Google 锁区笼子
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
                🔄 正在对「{activeCage.profile.flag} {activeCage.profile.name}」执行启动前锁区预检…
              </h2>
              <p className="guard-desc">
                正在纯经绑定代理（<code>{activeCage.profile.redactedProxyUrl}</code>）实测出口
                IP、归属国家 ISO-2、ASN 类型与 RTT 延迟。校验通过前保持网关阻断，目标网页{' '}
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
                {activeCage.profile.flag} {activeCage.profile.name} 待启动预检
              </h2>
              <p className="guard-desc">
                目标锁区国家：<strong>{activeCage.profile.countryCode}</strong> · 时区{' '}
                <code>{activeCage.profile.timezone}</code> · 代理{' '}
                <code>{activeCage.profile.redactedProxyUrl}</code>
              </p>
              <div className="guard-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void handleRetryPreflight(activeCage.id)}
                >
                  🛡️ 启动锁区一致性预检并打开浏览器
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => openEditModal(activeCage.profile)}
                >
                  ⚙️ 修改代理配置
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
                  ⚙️ 修改代理配置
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

      {/* New / Edit CageProfile Modal */}
      {modalForm && (
        <div className="modal-overlay" data-testid="profile-modal">
          <div className="modal-panel">
            <div className="modal-header">
              <h3>
                {modalForm.mode === 'create'
                  ? '✨ 新建 Google 锁区养号笼子'
                  : `⚙️ 编辑笼子配置 — ${modalForm.name}`}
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
                <label className="form-label">1. 选择目标锁区国家/地区预设模板（自动匹配时区与 Locale）</label>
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
                  <label className="form-label">笼子名称</label>
                  <input
                    type="text"
                    className="form-input"
                    value={modalForm.name}
                    onChange={(e) =>
                      setModalForm({ ...modalForm, name: e.target.value })
                    }
                    placeholder="如：🇮🇳 印度 Gemini Ultra 主力号"
                    required
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">默认启动页</label>
                  <input
                    type="text"
                    className="form-input"
                    value={modalForm.startUrl}
                    onChange={(e) =>
                      setModalForm({ ...modalForm, startUrl: e.target.value })
                    }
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
                    onChange={(e) =>
                      setModalForm({ ...modalForm, timezone: e.target.value })
                    }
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
                      onChange={(e) =>
                        setModalForm({ ...modalForm, locale: e.target.value })
                      }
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
                      <label className="form-sublabel">内置离线 Mock 节点（可故意选错国测试红灯熔断）</label>
                      <select
                        className="form-select"
                        value={modalForm.mockRegion}
                        onChange={(e) => {
                          setModalProbeResult(null);
                          setModalForm({
                            ...modalForm,
                            mockRegion: e.target.value as 'in' | 'us'
                          });
                        }}
                      >
                        <option value="in">🇮🇳 mock://in — 印度孟买 (103.21.244.10 · AS45609)</option>
                        <option value="us">🇺🇸 mock://us — 美国洛杉矶 (104.28.14.20 · AS13335)</option>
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
                      <label className="form-sublabel">
                        代理密码（🔐 macOS Keychain 加密存储）
                      </label>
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
                      🗑️ 删除此笼子（含 Keychain 凭证）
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
