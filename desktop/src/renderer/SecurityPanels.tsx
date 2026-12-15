import React, { useState } from 'react';
import { countryCodeToFlag } from '../shared/regionPresets';
import type {
  CageStateSnapshot,
  OnboardingVerifyEngineResult,
  ThemeMode,
  WorkbenchLayoutState,
  WorkbenchStateSnapshot
} from '../shared/types';
import {
  IconCheck,
  IconCross,
  IconKillSwitch,
  IconRefresh,
  IconShield,
  IconShieldAlert
} from './Icons';

export type SixDimItemStatus = 'pending' | 'checking' | 'passed' | 'failed';

export interface SixDimensionCheckItem {
  id:
    | 'proxy-tunnel'
    | 'country-match'
    | 'timezone-locale'
    | 'anti-leak-shield'
    | 'dual-isolation'
    | 'fingerprint-clock';
  title: string;
  detail: string;
  status: SixDimItemStatus;
}

export function buildSixDimensionChecks(params: {
  cage: CageStateSnapshot;
  chromeVersion: string;
  displayExitIp: string;
  phase: 'checking' | 'revealing' | 'passed' | 'blocked';
  revealedCount?: number;
}): SixDimensionCheckItem[] {
  const { cage, chromeVersion, displayExitIp, phase, revealedCount = 6 } = params;
  const pf = cage.lastPreflight;
  const healthState = cage.networkHealth?.state ?? 'healthy';
  const expectedFlag = cage.profile.flag || countryCodeToFlag(cage.profile.countryCode);
  const actualCountry = pf?.actualCountry ?? null;
  const actualFlag = actualCountry ? countryCodeToFlag(actualCountry) : '';

  const locationMeta = [pf?.city, actualCountry, pf?.asn || pf?.org]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(', ');
  const latencyPart =
    pf?.latencyMs !== null && pf?.latencyMs !== undefined
      ? `${Math.max(1, Math.round(pf.latencyMs))} ms`
      : null;

  const isCountryMismatch =
    pf?.code === 'COUNTRY_MISMATCH' || healthState === 'region_drift';
  const isProxyFailure =
    phase === 'blocked' && !isCountryMismatch;

  const resolveSequentialStatus = (index: number): SixDimItemStatus => {
    if (phase === 'passed') {
      if (healthState === 'proxy_dropped' || healthState === 'sleep_guard_blocked') {
        return index === 0 ? 'failed' : index === 1 ? 'pending' : 'passed';
      }
      if (healthState === 'region_drift') {
        return index === 0 ? 'passed' : index === 1 ? 'failed' : 'passed';
      }
      return 'passed';
    }
    if (phase === 'blocked') {
      if (isProxyFailure) {
        return index === 0 ? 'failed' : 'pending';
      }
      if (isCountryMismatch) {
        if (index === 0) {
          return 'passed';
        }
        if (index === 1) {
          return 'failed';
        }
        return 'pending';
      }
      return index === 0 ? 'failed' : 'pending';
    }
    // 'checking' or 'revealing'
    if (index < revealedCount) {
      return 'passed';
    }
    if (index === revealedCount) {
      return 'checking';
    }
    return 'pending';
  };

  const proxyStatus = resolveSequentialStatus(0);
  const countryStatus = resolveSequentialStatus(1);

  const proxyDetail =
    proxyStatus === 'failed'
      ? pf?.reason ||
        cage.networkHealth?.lastErrorReason ||
        `代理连接不可达 (${cage.profile.redactedProxyUrl})`
      : proxyStatus === 'passed' && pf?.exitIp
        ? [displayExitIp, locationMeta, latencyPart].filter(Boolean).join(' · ')
        : `正在经 ${cage.profile.redactedProxyUrl} 探测出口连通性与延迟…`;

  const countryDetail =
    countryStatus === 'failed'
      ? actualCountry
        ? `目标锁区 ${expectedFlag} ${cage.profile.countryCode} ≠ 实测出口 ${actualFlag} ${actualCountry}`
        : `目标锁区 ${expectedFlag} ${cage.profile.countryCode} 校验未通过`
      : countryStatus === 'passed'
        ? `目标锁区 ${expectedFlag} ${cage.profile.countryCode} == 实测出口 ${
            actualFlag || expectedFlag
          } ${actualCountry || cage.profile.countryCode}`
        : `核验目标锁区 ${expectedFlag} ${cage.profile.countryCode} 与代理实测出口一致性`;

  return [
    {
      id: 'proxy-tunnel',
      title: '代理隧道连通与实测延迟',
      detail: proxyDetail,
      status: proxyStatus
    },
    {
      id: 'country-match',
      title: '出口国家一致性校验',
      detail: countryDetail,
      status: countryStatus
    },
    {
      id: 'timezone-locale',
      title: '目标国时区与全量 Locale 锁',
      detail: `${cage.profile.timezone} · ${cage.profile.locale} · 0 宿主机语言泄漏`,
      status: resolveSequentialStatus(2)
    },
    {
      id: 'anti-leak-shield',
      title: '防泄漏护盾就绪',
      detail: '禁 Geolocation · 禁 WebRTC 非代理 UDP · 禁 QUIC & DoH',
      status: resolveSequentialStatus(3)
    },
    {
      id: 'dual-isolation',
      title: '双端同源隔离分区',
      detail: `${cage.partition} + Web/CLI 同源物理 Kill Switch`,
      status: resolveSequentialStatus(4)
    },
    {
      id: 'fingerprint-clock',
      title: '原生浏览器指纹与时钟同步',
      detail: `Chrome/${chromeVersion.split('.')[0] || chromeVersion} 标准指纹 · 隐藏 Automation · 0 直连回退`,
      status: resolveSequentialStatus(5)
    }
  ];
}

function StepStatusGlyph({ status }: { status: SixDimItemStatus }): React.JSX.Element {
  if (status === 'passed') {
    return (
      <span className="sixdim-status-icon passed" aria-label="通过">
        <IconCheck size={12} />
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="sixdim-status-icon failed" aria-label="未通过">
        <IconCross size={12} />
      </span>
    );
  }
  if (status === 'checking') {
    return (
      <span className="sixdim-status-icon checking" aria-label="检测中">
        <span className="sixdim-spinner" />
      </span>
    );
  }
  return <span className="sixdim-status-icon pending" aria-label="待检" />;
}

export interface PreflightSecurityVisualizerProps {
  cage: CageStateSnapshot;
  chromeVersion: string;
  displayExitIp: string;
  phase: 'checking' | 'revealing' | 'passed-hold' | 'blocked';
  revealedCount: number;
  retrying: boolean;
  onSkipHold: () => void;
  onEditProxy: () => void;
  onRetryPreflight: () => void;
}

export function PreflightSecurityVisualizer({
  cage,
  chromeVersion,
  displayExitIp,
  phase,
  revealedCount,
  retrying,
  onSkipHold,
  onEditProxy,
  onRetryPreflight
}: PreflightSecurityVisualizerProps): React.JSX.Element {
  const isBlocked = phase === 'blocked';
  const isPassedHold = phase === 'passed-hold';
  const items = buildSixDimensionChecks({
    cage,
    chromeVersion,
    displayExitIp,
    phase: isPassedHold ? 'passed' : phase,
    revealedCount
  });

  const pf = cage.lastPreflight;

  return (
    <div
      className={`guard-stage preflight-visualizer-stage ${
        isBlocked ? 'blocked-backdrop' : isPassedHold ? 'passed-backdrop' : ''
      }`}
      data-testid={isBlocked ? 'preflight-circuit-breaker' : 'preflight-checking-panel'}
      data-visualizer-root="true"
    >
      <div
        className={`preflight-visualizer-card state-${phase}`}
        data-testid="preflight-visualizer"
        data-visualizer-state={phase}
      >
        <div className="pfv-header">
          <div
            className={`pfv-shield-emblem ${
              isBlocked ? 'danger' : isPassedHold ? 'passed' : 'checking'
            }`}
          >
            {isBlocked ? <IconShieldAlert size={20} /> : <IconShield size={20} />}
          </div>

          <div className="pfv-title-col">
            <h2 className="pfv-heading" data-testid="preflight-visualizer-heading">
              {isBlocked
                ? `已拦截「${cage.profile.flag} ${cage.profile.name}」启动 · 0 脏流量出网`
                : isPassedHold
                  ? '🛡️ 锁区校验通过 · 安全放行'
                  : `正在核验「${cage.profile.flag} ${cage.profile.name}」六维锁区安全态势`}
            </h2>
            <p className="pfv-subtitle">
              {isBlocked
                ? '启动前锁区一致性熔断器已死锁网关，WebContentsView 未挂载，目标业务网页 0 请求发出。'
                : isPassedHold
                  ? `六维防泄漏护盾已锁定（${cage.profile.countryName} · ${cage.profile.timezone}），即将挂载原生视口`
                  : `Gate-before-Mount 零信任核验中（代理 ${cage.profile.redactedProxyUrl}），通过前严禁挂载网页视口。`}
            </p>
          </div>

          {isPassedHold && (
            <button
              type="button"
              data-testid="preflight-skip-btn"
              className="pfv-skip-btn"
              onClick={onSkipHold}
            >
              立即进入
            </button>
          )}
        </div>

        <div className="sixdim-checklist" data-testid="preflight-sixdim-list">
          {items.map((item) => (
            <div
              key={item.id}
              className={`sixdim-row status-${item.status}`}
              data-testid={`preflight-item-${item.id}`}
              data-item-status={item.status}
            >
              <StepStatusGlyph status={item.status} />
              <div className="sixdim-row-body">
                <span className="sixdim-row-title">{item.title}</span>
                <span className="sixdim-row-detail mono-text">{item.detail}</span>
              </div>
            </div>
          ))}
        </div>

        {isBlocked && (
          <div className="pfv-breaker-detail">
            <div className="pfv-breaker-reason" data-testid="cb-failure-reason">
              <span className="pfv-error-code mono-text" data-testid="cb-error-code">
                {pf?.code ?? 'BLOCKED'}
              </span>
              <span>
                {pf?.reason ?? '代理出口国家与目标锁区国不一致或代理节点无法连接。'}
              </span>
            </div>

            <div className="pfv-compare-strip">
              <div className="pfv-compare-cell">
                <span className="pfv-compare-label">目标锁区</span>
                <strong data-testid="cb-expected-country">
                  {cage.profile.flag} {cage.profile.countryName} ({cage.profile.countryCode})
                </strong>
              </div>
              <div className="pfv-compare-cell danger">
                <span className="pfv-compare-label">实测出口</span>
                <strong data-testid="cb-actual-country">
                  {pf?.actualCountry
                    ? `${countryCodeToFlag(pf.actualCountry)} 实测出口国 ${pf.actualCountry}（冲突）`
                    : '未建立有效代理连接'}
                </strong>
              </div>
              <div className="pfv-compare-cell">
                <span className="pfv-compare-label">出口 IP / ASN</span>
                <span className="mono-text">
                  <code data-testid="cb-exit-ip">{pf?.exitIp ?? 'N/A'}</code>
                  {' · '}
                  <span data-testid="cb-exit-asn">
                    {pf?.org || pf?.asn || pf?.city || 'N/A'}
                  </span>
                </span>
              </div>
            </div>

            <div className="pfv-breaker-actions">
              <button
                type="button"
                data-testid="circuit-breaker-edit-btn"
                className="btn-danger-primary"
                onClick={onEditProxy}
              >
                更换代理节点
              </button>
              <button
                type="button"
                data-testid="circuit-breaker-retry-btn"
                className="btn-secondary"
                disabled={retrying}
                onClick={onRetryPreflight}
              >
                {retrying ? '重新检测中…' : '重新检测'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export interface ShieldPosturePopoverProps {
  open: boolean;
  cage: CageStateSnapshot | null;
  chromeVersion: string;
  ipMasked: boolean;
  displayExitIp: string;
  isMockMode: boolean;
  modeBadgeLabel: string;
  retrying: boolean;
  onClose: () => void;
  onToggleIpMask: () => void;
  onRerunPreflight: () => void;
  onToggleKillSwitch: () => void;
  onEditCage: () => void;
}

export function ShieldPosturePopover({
  open,
  cage,
  chromeVersion,
  ipMasked,
  displayExitIp,
  isMockMode,
  modeBadgeLabel,
  retrying,
  onClose,
  onToggleIpMask,
  onRerunPreflight,
  onToggleKillSwitch,
  onEditCage
}: ShieldPosturePopoverProps): React.JSX.Element | null {
  if (!cage) {
    return null;
  }

  const healthState = cage.networkHealth?.state ?? 'healthy';
  const isBlocked = cage.preflightStatus === 'blocked';
  const isChecking =
    cage.preflightStatus === 'checking' || healthState === 'sleep_guard_revalidating';

  const items = buildSixDimensionChecks({
    cage,
    chromeVersion,
    displayExitIp,
    phase: isBlocked ? 'blocked' : isChecking ? 'checking' : 'passed',
    revealedCount: isChecking ? 1 : 6
  });

  return (
    <>
      {open && (
        <div
          className="popover-backdrop"
          data-testid="shield-popover-backdrop"
          onClick={onClose}
        />
      )}
      <section
        className={`workbench-popover shield-popover ${open ? 'is-open' : ''}`}
        data-testid="shield-posture-popover"
        aria-hidden={!open}
      >
        <div className="popover-header">
          <div className="popover-title-row">
            <span className="popover-flag">{cage.profile.flag}</span>
            <div>
              <h3 className="popover-heading">{cage.profile.name} · 六维锁区态势</h3>
              <div className="popover-submeta">
                <span className="mono-text" data-testid="hud-timezone">
                  {cage.profile.timezone}
                </span>
                <span>·</span>
                <span
                  data-testid="active-cage-mode-badge"
                  className={`popover-mode-text ${!isMockMode ? 'live' : 'mock'}`}
                >
                  {modeBadgeLabel}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            data-testid="hud-ip-mask-btn"
            className="popover-chip-btn mono-text"
            onClick={onToggleIpMask}
            title="切换出口 IP 打码脱敏或显示完整地址"
          >
            <span>{displayExitIp}</span>
            <span className="popover-chip-tag">{ipMasked ? '打码' : '完整'}</span>
          </button>
        </div>

        <div className="popover-divider" />

        <div className="sixdim-checklist compact">
          {items.map((item) => (
            <div
              key={item.id}
              className={`sixdim-row status-${item.status}`}
              data-testid={`shield-item-${item.id}`}
            >
              <StepStatusGlyph status={item.status} />
              <div className="sixdim-row-body">
                <span className="sixdim-row-title">{item.title}</span>
                <span className="sixdim-row-detail mono-text">{item.detail}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="popover-divider" />

        <div className="popover-actions-footer">
          <button
            type="button"
            data-testid="shield-rerun-preflight-btn"
            className="popover-action-btn"
            disabled={retrying}
            onClick={() => {
              onClose();
              onRerunPreflight();
            }}
          >
            <IconRefresh size={12.5} />
            <span>{retrying ? '预检中…' : '重新预检'}</span>
          </button>

          <button
            type="button"
            className="popover-action-btn"
            onClick={() => {
              onClose();
              onEditCage();
            }}
          >
            <span>代理与挂载配置</span>
          </button>

          {cage.preflightStatus === 'passed' && (
            <button
              type="button"
              data-testid="shield-kill-switch-btn"
              className={`popover-action-btn ${
                cage.manualKillSwitchEngaged ? 'danger-solid' : 'danger-outline'
              }`}
              onClick={onToggleKillSwitch}
            >
              <IconKillSwitch size={12.5} />
              <span>{cage.manualKillSwitchEngaged ? '恢复联网' : '物理断流'}</span>
            </button>
          )}
        </div>
      </section>
    </>
  );
}

export interface WorkbenchSettingsPopoverProps {
  open: boolean;
  theme: ThemeMode;
  layout: WorkbenchLayoutState;
  state: WorkbenchStateSnapshot | null;
  activeCage: CageStateSnapshot | null;
  engineBaseMB: number | null;
  memShortText: string;
  isCodeWorkspaceVisible: boolean;
  onClose: () => void;
  onSetTheme: (next: ThemeMode) => void;
  onToggleTheme: () => void;
  onToggleSuspendWeb: () => void;
  onToggleTerminal: () => void;
  onEditActiveCage: () => void;
  onOpenFullGuideModal: () => void;
}

export function WorkbenchSettingsPopover({
  open,
  theme,
  layout,
  state,
  activeCage,
  engineBaseMB,
  memShortText,
  isCodeWorkspaceVisible,
  onClose,
  onSetTheme,
  onToggleTheme,
  onToggleSuspendWeb,
  onToggleTerminal,
  onEditActiveCage,
  onOpenFullGuideModal
}: WorkbenchSettingsPopoverProps): React.JSX.Element {
  const [verifyingEngine, setVerifyingEngine] = useState(false);
  const [verifyResult, setVerifyResult] = useState<OnboardingVerifyEngineResult | null>(null);

  const handleQuickVerifySha256 = async () => {
    setVerifyingEngine(true);
    setVerifyResult(null);
    try {
      const res = await window.gulugulu.onboardingVerifyInstalledEngine();
      setVerifyResult(res);
    } catch (err) {
      setVerifyResult({
        ok: false,
        engineDir: state?.onboarding?.activeEngineDir ?? null,
        manifest: null,
        elapsedMs: 0,
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setVerifyingEngine(false);
    }
  };

  const manifest = verifyResult?.manifest ?? state?.onboarding?.installedManifest ?? null;

  return (
    <>
      {open && (
        <div
          className="popover-backdrop"
          data-testid="settings-popover-backdrop"
          onClick={onClose}
        />
      )}
      <section
        className={`workbench-popover settings-popover ${open ? 'is-open' : ''}`}
        data-testid="workbench-settings-popover"
        aria-hidden={!open}
      >
        <div className="popover-header">
          <div>
            <h3 className="popover-heading">工作台设置</h3>
            <div className="popover-submeta">
              <span>外观主题 · 后台节流省内存 · 引擎底座校验 · 防改区守则</span>
            </div>
          </div>
          <button
            type="button"
            className="icon-ghost-btn"
            onClick={onClose}
            title="关闭工作台设置"
            aria-label="关闭工作台设置"
          >
            ×
          </button>
          <button
            type="button"
            data-testid="theme-toggle-btn"
            className="sr-only-compat"
            onClick={onToggleTheme}
            tabIndex={-1}
            aria-hidden="true"
          />
        </div>

        <div className="popover-divider" />

        {/* 1. Theme Segmented Selector */}
        <div className="settings-section">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-label">外观主题</span>
              <span className="settings-hint">同步主窗口、Monaco 编辑器与 xterm.js 终端配色</span>
            </div>
            <div className="theme-segmented" role="radiogroup" aria-label="外观主题">
              <button
                type="button"
                role="radio"
                aria-checked={theme === 'dark'}
                data-testid="settings-theme-dark"
                className={`theme-seg-option ${theme === 'dark' ? 'active' : ''}`}
                onClick={() => onSetTheme('dark')}
              >
                Obsidian 深色
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={theme === 'light'}
                data-testid="settings-theme-light"
                className={`theme-seg-option ${theme === 'light' ? 'active' : ''}`}
                onClick={() => onSetTheme('light')}
              >
                Daylight 浅色
              </button>
            </div>
          </div>
        </div>

        <div className="popover-divider" />

        {/* 2. Pure-Code Memory Saver & Quick Controls */}
        <div className="settings-section">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-label">纯代码模式省内存挂起</span>
              <span className="settings-hint">
                切换至「纯代码」隐藏网页时自动启用后台渲染节流，切回 0 刷新秒回
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={layout.suspendWebInCodeMode}
              data-testid="toggle-suspend-web-btn"
              className={`macos-switch ${layout.suspendWebInCodeMode ? 'on' : 'off'}`}
              onClick={onToggleSuspendWeb}
            >
              <span className="macos-switch-track">
                <span className="macos-switch-thumb" />
              </span>
              <span className="macos-switch-state mono-text">
                {layout.suspendWebInCodeMode ? 'ON' : 'OFF'}
              </span>
            </button>
          </div>

          <div className="settings-quick-links">
            <button
              type="button"
              data-testid="toggle-terminal-btn"
              className={`popover-action-btn ${isCodeWorkspaceVisible ? 'active' : ''}`}
              disabled={!activeCage}
              onClick={() => {
                onClose();
                onToggleTerminal();
              }}
            >
              <span>隔离终端 / agy (⌘J)</span>
              {activeCage && (activeCage.ptySessions?.length ?? 0) > 0 && (
                <span className="mono-text">· {activeCage.ptySessions.length}</span>
              )}
            </button>

            {activeCage && (
              <button
                type="button"
                data-testid="edit-active-cage-btn"
                className="popover-action-btn"
                onClick={() => {
                  onClose();
                  onEditActiveCage();
                }}
              >
                <span>编辑当前笼子配置</span>
              </button>
            )}
          </div>
        </div>

        <div className="popover-divider" />

        {/* 3. Headless Micro-VM Engine Status & SHA-256 Verification */}
        <div className="settings-section" data-testid="settings-engine-section">
          <div className="settings-engine-header">
            <div className="settings-row-info">
              <span className="settings-label">
                <span
                  className={`cage-dot ${state?.engineRuntime?.vmRunning ? 'online' : 'checking'}`}
                />
                <span>
                  {state?.engineRuntime?.vmRunning
                    ? '无头微内核底座在线'
                    : '宿主机零泄漏网关就绪'}
                </span>
              </span>
              <span className="settings-hint mono-text">
                {manifest ? `v${manifest.imageVersion} (${manifest.kernelVersion})` : 'Apple Virtualization'}{' '}
                · 底座 {engineBaseMB !== null ? `${Math.round(engineBaseMB)} MB` : '待命'} · 总内存{' '}
                {memShortText}
              </span>
            </div>

            <div className="settings-engine-btns">
              <button
                type="button"
                data-testid="settings-verify-engine-btn"
                className="popover-chip-btn"
                disabled={verifyingEngine}
                onClick={() => void handleQuickVerifySha256()}
              >
                {verifyingEngine ? '校验中…' : 'SHA-256 校验'}
              </button>
              <button
                type="button"
                data-testid="open-guide-modal-btn"
                className="popover-chip-btn"
                onClick={() => {
                  onClose();
                  onOpenFullGuideModal();
                }}
              >
                引擎详情
              </button>
            </div>
          </div>

          {verifyResult && (
            <div
              className={`settings-verify-toast mono-text ${verifyResult.ok ? 'ok' : 'err'}`}
              data-testid="settings-verify-result"
            >
              {verifyResult.ok
                ? `✓ SHA-256 校验通过 · vmlinuz / initrd / rootfs 签名完整 (${verifyResult.elapsedMs} ms)`
                : `✕ 校验异常: ${verifyResult.error ?? '未知错误'}`}
            </div>
          )}
        </div>

        <div className="popover-divider" />

        {/* 4. Compact Anti-Region-Drift 3 Principles Reminder */}
        <div className="settings-principles" data-testid="settings-principles-card">
          <div className="settings-principles-title">🛡️ Google 账号防改区三原则</div>
          <ul className="settings-principles-list">
            <li>
              <strong>严禁跨端混登：</strong>勿在未隔离的手机 Gmail / YouTube App 或本地浏览器混登该号。
            </li>
            <li>
              <strong>固定目标国节点：</strong>单笼长期绑定单一国家，依赖启动前熔断器与 Kill Switch 兜底。
            </li>
            <li>
              <strong>优选静态住宅代理：</strong>避免廉价机房万人骑 IP，网页与 agy CLI 始终同源同出口。
            </li>
          </ul>
        </div>
      </section>
    </>
  );
}
