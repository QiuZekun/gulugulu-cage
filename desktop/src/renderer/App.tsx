import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  MOCK_INSPECT_URL,
  type CageId,
  type WorkbenchStateSnapshot
} from '../shared/types';

export function App(): React.JSX.Element {
  const [state, setState] = useState<WorkbenchStateSnapshot | null>(null);
  const [addressInput, setAddressInput] = useState<string>('');
  const [addressFocused, setAddressFocused] = useState<boolean>(false);
  const [findVisible, setFindVisible] = useState<boolean>(false);
  const [findQuery, setFindQuery] = useState<string>('');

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

  // Keep external address bar input synced with active tab URL whenever the user is not actively typing.
  const activeCage = state ? state.cages[state.activeCageId] : null;
  const activeTab = activeCage
    ? activeCage.tabs.find((t) => t.id === activeCage.activeTabId) ?? activeCage.tabs[0] ?? null
    : null;

  useEffect(() => {
    if (!addressFocused && activeTab) {
      setAddressInput(activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url, addressFocused]);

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

  const handleCageSwitch = async (cageId: CageId) => {
    const res = await window.gulugulu.switchCage(cageId);
    setState(res.state);
  };

  const handleAddressSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addressInput.trim()) {
      return;
    }
    addressInputRef.current?.blur();
    const next = await window.gulugulu.navigate(addressInput);
    setState(next);
  };

  const handleBookmarkClick = async (url: string, openInNewTab: boolean) => {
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

  const cageA = state?.cages['cage-a'];
  const cageB = state?.cages['cage-b'];

  return (
    <div className="workbench-shell">
      <header className="workbench-chrome">
        {/* Row 1: macOS Titlebar + Instant Cage Switcher + Region Lock HUD + Kill Switch A/B */}
        <div className="titlebar-row">
          <div className="titlebar-left">
            <span className="brand-title">Gulugulu Cage</span>
            <span className={`mode-badge ${state?.liveMode ? 'live' : 'mock'}`}>
              {state?.liveMode ? 'LIVE PROXY' : 'OFFLINE MOCK'}
            </span>
          </div>

          <div className="cage-switcher" role="tablist" aria-label="Account Cages">
            {(['cage-a', 'cage-b'] as const).map((cid) => {
              const cage = state?.cages[cid];
              const isActive = state?.activeCageId === cid;
              const isKilled = cage?.killSwitchEngaged ?? false;
              return (
                <button
                  key={cid}
                  type="button"
                  className={`cage-btn ${isActive ? 'active' : ''} ${isKilled ? 'killed' : ''}`}
                  onClick={() => void handleCageSwitch(cid)}
                  title={`${cage?.preset.flag ?? ''} ${cage?.preset.name ?? cid} · ${cage?.partition ?? ''}`}
                >
                  <span className="cage-flag">{cage?.preset.flag ?? (cid === 'cage-a' ? '🇮🇳' : '🇺🇸')}</span>
                  <span className="cage-label">{cage?.preset.name ?? cid}</span>
                  <span className={`status-dot ${isKilled ? 'danger' : 'ok'}`} />
                </button>
              );
            })}
            {state?.lastSwitchLatencyMs !== null && state?.lastSwitchLatencyMs !== undefined && (
              <span className="switch-latency" title="Last native WebContentsView switch latency">
                ⚡ {state.lastSwitchLatencyMs.toFixed(2)}ms
              </span>
            )}
          </div>

          <div className="hud-and-kill">
            {activeCage && (
              <div
                className={`region-hud-pill ${activeCage.killSwitchEngaged ? 'danger' : 'locked'}`}
                title={`Partition: ${activeCage.partition} | Proxy: ${activeCage.proxyRules}`}
              >
                {activeCage.killSwitchEngaged ? (
                  <>
                    <span>⛔ Kill Switch 断网熔断中</span>
                    <span className="hud-sep">·</span>
                    <span>0 直连回退</span>
                  </>
                ) : (
                  <>
                    <span>
                      🛡️ {activeCage.preset.flag} {activeCage.preset.countryCode} Locked
                    </span>
                    <span className="hud-sep">·</span>
                    <span>:{activeCage.localProxyPort}</span>
                    <span className="hud-sep">·</span>
                    <span>{activeCage.preset.timezone}</span>
                    <span className="hud-sep">·</span>
                    <span>{activeCage.preset.locale}</span>
                  </>
                )}
              </div>
            )}

            <div className="kill-switch-group">
              <button
                type="button"
                className={`ks-btn ${cageA?.killSwitchEngaged ? 'engaged' : ''}`}
                onClick={() =>
                  cageA && void window.gulugulu.setKillSwitch('cage-a', !cageA.killSwitchEngaged)
                }
                title="物理级切断/恢复 Cage A (IN) 本地代理网关与浏览器连接池"
              >
                {cageA?.killSwitchEngaged ? '🔌 恢复 A' : '✂️ 断流 A'}
              </button>
              <button
                type="button"
                className={`ks-btn ${cageB?.killSwitchEngaged ? 'engaged' : ''}`}
                onClick={() =>
                  cageB && void window.gulugulu.setKillSwitch('cage-b', !cageB.killSwitchEngaged)
                }
                title="物理级切断/恢复 Cage B (US) 本地代理网关与浏览器连接池"
              >
                {cageB?.killSwitchEngaged ? '🔌 恢复 B' : '✂️ 断流 B'}
              </button>
            </div>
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
                    {tab.isLoading ? '◌' : activeCage.preset.flag}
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
            <button
              type="button"
              className="new-tab-btn"
              title="在当前笼子内新建标签页 (Cmd+T)"
              onClick={() => void window.gulugulu.createTab()}
            >
              +
            </button>
          </div>
        </div>

        {/* Row 3: Navigation Controls + Omnibox Address Bar */}
        <div className="navbar-row">
          <div className="nav-buttons">
            <button
              type="button"
              className="nav-icon-btn"
              disabled={!activeTab?.canGoBack}
              onClick={() => void window.gulugulu.goBack()}
              title="后退 (Cmd+[ / Cmd+Left)"
            >
              ←
            </button>
            <button
              type="button"
              className="nav-icon-btn"
              disabled={!activeTab?.canGoForward}
              onClick={() => void window.gulugulu.goForward()}
              title="前进 (Cmd+] / Cmd+Right)"
            >
              →
            </button>
            <button
              type="button"
              className="nav-icon-btn"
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
              placeholder="输入网址或搜索词（支持 macOS 原生中文输入法，Cmd+L 聚焦）"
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
                onClick={(e) => void handleBookmarkClick(bm.url, e.metaKey)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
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

            {!state?.liveMode && (
              <>
                <span className="bookmarks-divider" />
                <button
                  type="button"
                  className="bookmark-chip mock-chip"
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

      {/* Native 120fps Metal WebContentsView mounts directly onto these exact coordinates */}
      <main ref={viewportRef} className="browser-viewport" />
    </div>
  );
}
