import React, { useEffect, useRef, useState } from 'react';
import { countryCodeToFlag } from '../shared/regionPresets';
import { stripLeadingFlagEmoji } from './ProxyNodePoolPanel';
import type {
  AppUpdaterStateSnapshot,
  BookmarkPreset,
  CageStateSnapshot,
  CageSyncStatusSnapshot,
  EgressNicSnapshot,
  EngineReclaimMemoryResult,
  MihomoEngineStatusSnapshot,
  OnboardingVerifyEngineResult,
  ThemePreference,
  WorkbenchLayoutState,
  WorkbenchStateSnapshot
} from '../shared/types';
import {
  BookmarkGlyph,
  IconBroom,
  IconCheck,
  IconCheckCircle,
  IconChevronDown,
  IconChevronRight,
  IconCross,
  IconEdit,
  IconKillSwitch,
  IconRefresh,
  IconShield,
  IconShieldAlert,
  IconSpinner,
  IconTrash,
  IconXCircle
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
      detail: `Chrome/${chromeVersion.split('.')[0] || chromeVersion} 标准指纹${
        cage.profile.fingerprintIsolationEnabled !== false && cage.profile.fingerprintSeed
          ? ` · FP:${cage.profile.fingerprintSeed.slice(0, 6)}`
          : ''
      } · 隐藏 Automation · 0 直连回退`,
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
  holdRemainingSec?: number | null;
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
  holdRemainingSec = null,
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
        data-revealed-count={revealedCount}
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
                ? `已拦截「${cage.profile.flag} ${stripLeadingFlagEmoji(cage.profile.name)}」启动 · 0 脏流量出网`
                : isPassedHold
                  ? '锁区校验通过 · 安全放行'
                  : `正在核验「${cage.profile.flag} ${stripLeadingFlagEmoji(cage.profile.name)}」六维锁区安全态势`}
            </h2>
            <p className="pfv-subtitle">
              {isBlocked
                ? '启动前锁区一致性熔断器已死锁网关，WebContentsView 未挂载，目标业务网页 0 请求发出'
                : isPassedHold
                  ? `六维防泄漏护盾已锁定（${cage.profile.countryName} · ${cage.profile.timezone}），即将挂载原生视口`
                  : `Gate-before-Mount 零信任核验中（代理 ${cage.profile.redactedProxyUrl}），通过前严禁挂载网页视口`}
            </p>
          </div>

          {isPassedHold && (
            <button
              type="button"
              data-testid="preflight-skip-btn"
              data-countdown-sec={
                typeof holdRemainingSec === 'number' && holdRemainingSec > 0
                  ? holdRemainingSec
                  : undefined
              }
              className="pfv-skip-btn"
              onClick={onSkipHold}
            >
              {typeof holdRemainingSec === 'number' && holdRemainingSec > 0
                ? `立即进入 (${holdRemainingSec}s)`
                : '立即进入'}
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
                    ? `${countryCodeToFlag(pf.actualCountry)} ${pf.actualCountry}（冲突）`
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
    revealedCount: isChecking ? 0 : 6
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
              <h3 className="popover-heading">{stripLeadingFlagEmoji(cage.profile.name)} · 六维锁区态势</h3>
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
            <span data-testid="hud-exit-ip-text">{displayExitIp}</span>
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
  themePreference: ThemePreference;
  layout: WorkbenchLayoutState;
  state: WorkbenchStateSnapshot | null;
  updater: AppUpdaterStateSnapshot | null;
  focusUpdaterTick?: number;
  bookmarks: BookmarkPreset[];
  poolNodeCount: number;
  syncStatus: CageSyncStatusSnapshot | null;
  engineBaseMB: number | null;
  memShortText: string;
  onClose: () => void;
  onSetThemePreference: (next: ThemePreference) => void;
  onToggleTheme: () => void;
  onUpdateLayout: (patch: Partial<WorkbenchLayoutState>) => void;
  onSaveBookmarks: (next: BookmarkPreset[]) => Promise<void>;
  onResetBookmarks: () => Promise<void>;
  onOpenProxyPoolModal: () => void;
  onOpenSyncModal: () => void;
  onSyncStatusChange?: (next: CageSyncStatusSnapshot) => void;
  onOpenFullGuideModal: () => void;
  onUpdaterStateChange: (next: AppUpdaterStateSnapshot) => void;
}

function formatUpdaterBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '';
  }
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatUpdaterSpeed(speedBytesPerSec: number): string {
  if (!Number.isFinite(speedBytesPerSec) || speedBytesPerSec <= 0) {
    return '';
  }
  if (speedBytesPerSec >= 1024 * 1024) {
    return `${(speedBytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(speedBytesPerSec / 1024))} KB/s`;
}

function normalizeBookmarkUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

export function WorkbenchSettingsPopover({
  open,
  themePreference,
  layout,
  state,
  updater,
  focusUpdaterTick = 0,
  bookmarks,
  poolNodeCount,
  syncStatus,
  engineBaseMB,
  memShortText,
  onClose,
  onSetThemePreference,
  onToggleTheme,
  onUpdateLayout,
  onSaveBookmarks,
  onResetBookmarks,
  onOpenProxyPoolModal,
  onOpenSyncModal,
  onSyncStatusChange,
  onOpenFullGuideModal,
  onUpdaterStateChange
}: WorkbenchSettingsPopoverProps): React.JSX.Element {
  const [verifyingEngine, setVerifyingEngine] = useState(false);
  const [verifyResult, setVerifyResult] = useState<OnboardingVerifyEngineResult | null>(null);
  const [reclaimingMemory, setReclaimingMemory] = useState(false);
  const [reclaimResult, setReclaimResult] = useState<EngineReclaimMemoryResult | null>(null);

  const [mihomoStatus, setMihomoStatus] = useState<MihomoEngineStatusSnapshot | null>(null);
  const [egressNics, setEgressNics] = useState<EgressNicSnapshot | null>(null);
  const [livePoolCount, setLivePoolCount] = useState<number>(poolNodeCount);
  const [liveSyncStatus, setLiveSyncStatus] = useState<CageSyncStatusSnapshot | null>(
    syncStatus
  );
  const onSyncStatusChangeRef = useRef(onSyncStatusChange);
  onSyncStatusChangeRef.current = onSyncStatusChange;
  const onUpdaterStateChangeRef = useRef(onUpdaterStateChange);
  onUpdaterStateChangeRef.current = onUpdaterStateChange;
  const [switchingNic, setSwitchingNic] = useState<boolean>(false);
  const [nicError, setNicError] = useState<string | null>(null);

  const [addingBookmark, setAddingBookmark] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newUrl, setNewUrl] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editUrl, setEditUrl] = useState('');

  const [feedSectionExpanded, setFeedSectionExpanded] = useState(false);
  const [feedUrlDraft, setFeedUrlDraft] = useState('');
  const [feedEditError, setFeedEditError] = useState<string | null>(null);
  const updaterSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLivePoolCount(poolNodeCount);
  }, [poolNodeCount]);

  useEffect(() => {
    setLiveSyncStatus(syncStatus);
  }, [syncStatus]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let active = true;
    setNicError(null);
    void Promise.all([
      window.gulugulu.proxyPoolGetEngineStatus(),
      window.gulugulu.proxyPoolListNics(),
      window.gulugulu.proxyPoolList(),
      window.gulugulu.syncGetStatus(),
      window.gulugulu.updaterGetState()
    ])
      .then(([engineSnap, nicSnap, poolSnap, syncSnap, updaterSnap]) => {
        if (!active) {
          return;
        }
        setMihomoStatus(engineSnap);
        setEgressNics(nicSnap);
        setLivePoolCount(poolSnap.totalNodes);
        setLiveSyncStatus(syncSnap);
        onSyncStatusChangeRef.current?.(syncSnap);
        if (updaterSnap) {
          onUpdaterStateChangeRef.current(updaterSnap);
        }
      })
      .catch(() => {
        // Ignore transient IPC refresh error while closing
      });
    return () => {
      active = false;
    };
  }, [open, state?.activeCageId]);

  const handleSelectEgressNic = async (interfaceName: string) => {
    setNicError(null);
    setSwitchingNic(true);
    try {
      const res = await window.gulugulu.proxyPoolSetEgressNic(interfaceName);
      setEgressNics(res.nics);
      setMihomoStatus(res.engine);
    } catch (err) {
      setNicError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingNic(false);
    }
  };

  useEffect(() => {
    setFeedUrlDraft(updater?.customFeedUrl ?? '');
  }, [updater?.customFeedUrl]);

  useEffect(() => {
    if (open && focusUpdaterTick > 0) {
      updaterSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [open, focusUpdaterTick]);

  const updaterPhase = updater?.progress.phase ?? 'idle';
  const isUpdaterBusy =
    updaterPhase === 'checking' ||
    updaterPhase === 'downloading' ||
    updaterPhase === 'verifying-sha256' ||
    updaterPhase === 'auditing-dmg' ||
    updaterPhase === 'installing' ||
    updaterPhase === 'restarting' ||
    updaterPhase === 'updating-engine';

  const isUpdaterTransferActive =
    updaterPhase === 'downloading' ||
    updaterPhase === 'verifying-sha256' ||
    updaterPhase === 'auditing-dmg' ||
    updaterPhase === 'installing' ||
    updaterPhase === 'restarting' ||
    updaterPhase === 'updating-engine';

  const isUpdaterCancellable =
    updaterPhase === 'downloading' ||
    updaterPhase === 'verifying-sha256' ||
    updaterPhase === 'updating-engine';

  const handleCheckForUpdates = async () => {
    if (isUpdaterBusy) {
      return;
    }
    try {
      const next = await window.gulugulu.updaterCheckForUpdates({ silent: false });
      onUpdaterStateChange(next);
    } catch {
      // Errors are surfaced in updater.progress
    }
  };

  const handleToggleAutoCheck = async () => {
    const currentAuto = updater?.autoCheckOnStartup ?? true;
    try {
      const next = await window.gulugulu.updaterUpdateSettings({
        autoCheckOnStartup: !currentAuto
      });
      onUpdaterStateChange(next);
    } catch {
      // Ignore transient IPC error
    }
  };

  const handleSaveCustomFeedUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedEditError(null);
    try {
      const next = await window.gulugulu.updaterUpdateSettings({
        customFeedUrl: feedUrlDraft.trim()
      });
      onUpdaterStateChange(next);
      setFeedSectionExpanded(false);
    } catch (err) {
      setFeedEditError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleResetCustomFeedUrl = async () => {
    setFeedEditError(null);
    setFeedUrlDraft('');
    try {
      const next = await window.gulugulu.updaterUpdateSettings({ customFeedUrl: '' });
      onUpdaterStateChange(next);
    } catch (err) {
      setFeedEditError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstallAppUpdate = async () => {
    if (isUpdaterBusy) {
      return;
    }
    try {
      const next = await window.gulugulu.updaterDownloadAndInstallApp();
      onUpdaterStateChange(next);
    } catch {
      // Surfaced via updater.progress
    }
  };

  const handleInstallEngineUpdate = async () => {
    if (isUpdaterBusy) {
      return;
    }
    try {
      const next = await window.gulugulu.updaterInstallEngineUpdate();
      onUpdaterStateChange(next);
    } catch {
      // Surfaced via updater.progress
    }
  };

  const handleCancelUpdaterDownload = async () => {
    try {
      const next = await window.gulugulu.updaterCancelDownload();
      onUpdaterStateChange(next);
    } catch {
      // Ignore
    }
  };

  const handleOpenVerifiedDmg = async () => {
    await window.gulugulu.updaterOpenVerifiedDmg().catch(() => {});
  };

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

  const handleReclaimEngineMemory = async () => {
    if (reclaimingMemory) {
      return;
    }
    setReclaimingMemory(true);
    setReclaimResult(null);
    try {
      const res = await window.gulugulu.reclaimEngineMemory();
      setReclaimResult(res);
    } catch (err) {
      setReclaimResult({
        ok: false,
        vmRunning: Boolean(state?.engineRuntime?.vmRunning),
        reclaimed: false,
        beforeMB: engineBaseMB ?? 0,
        afterMB: engineBaseMB ?? 0,
        reclaimedMB: 0,
        reclaimedCachedMB: 0,
        balloonPulsed: false,
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setReclaimingMemory(false);
    }
  };

  const handleCommitAddBookmark = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newLabel.trim();
    const url = normalizeBookmarkUrlInput(newUrl);
    if (!label || !url) {
      return;
    }
    const created: BookmarkPreset = {
      id: `custom-${Date.now().toString(36)}`,
      label,
      url,
      icon: '🔖'
    };
    await onSaveBookmarks([...bookmarks, created]);
    setNewLabel('');
    setNewUrl('');
    setAddingBookmark(false);
  };

  const handleStartEditBookmark = (bm: BookmarkPreset) => {
    setAddingBookmark(false);
    setEditingId(bm.id);
    setEditLabel(bm.label);
    setEditUrl(bm.url);
  };

  const handleCommitEditBookmark = async (e: React.FormEvent, bm: BookmarkPreset) => {
    e.preventDefault();
    const label = editLabel.trim();
    const url = normalizeBookmarkUrlInput(editUrl);
    if (!label || !url) {
      return;
    }
    const next = bookmarks.map((item) =>
      item.id === bm.id ? { ...item, label, url } : item
    );
    await onSaveBookmarks(next);
    setEditingId(null);
  };

  const handleDeleteBookmark = async (targetId: string) => {
    const next = bookmarks.filter((item) => item.id !== targetId);
    await onSaveBookmarks(next);
    if (editingId === targetId) {
      setEditingId(null);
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
          <h3 className="popover-heading">全局工作台设置</h3>
          <button
            type="button"
            className="icon-ghost-btn"
            onClick={onClose}
            title="关闭全局设置"
            aria-label="关闭全局设置"
          >
            <IconCross size={11} />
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

        {/* 1. 3-State Theme Segmented Selector */}
        <div className="settings-section">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-label">外观主题</span>
            </div>
            <div className="theme-segmented" role="radiogroup" aria-label="外观主题">
              <button
                type="button"
                role="radio"
                aria-checked={themePreference === 'system'}
                data-testid="settings-theme-system"
                className={`theme-seg-option ${themePreference === 'system' ? 'active' : ''}`}
                onClick={() => onSetThemePreference('system')}
              >
                跟随系统
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={themePreference === 'light'}
                data-testid="settings-theme-light"
                className={`theme-seg-option ${themePreference === 'light' ? 'active' : ''}`}
                onClick={() => onSetThemePreference('light')}
              >
                浅色
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={themePreference === 'dark'}
                data-testid="settings-theme-dark"
                className={`theme-seg-option ${themePreference === 'dark' ? 'active' : ''}`}
                onClick={() => onSetThemePreference('dark')}
              >
                深色
              </button>
            </div>
          </div>
        </div>

        <div className="popover-divider" />

        {/* 2. Pure-Code Mode Memory Saver */}
        <div className="settings-section">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-label">纯代码模式省内存挂起</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={layout.suspendWebInCodeMode}
              data-testid="toggle-suspend-web-btn"
              className={`macos-switch ${layout.suspendWebInCodeMode ? 'on' : 'off'}`}
              onClick={() =>
                onUpdateLayout({ suspendWebInCodeMode: !layout.suspendWebInCodeMode })
              }
            >
              <span className="macos-switch-track">
                <span className="macos-switch-thumb" />
              </span>
              <span className="macos-switch-state mono-text">
                {layout.suspendWebInCodeMode ? 'ON' : 'OFF'}
              </span>
            </button>
          </div>
        </div>

        {/* 3. Context-Aware Workspace Layout Preferences (`split` vs `code`; hidden in `web`) */}
        {layout.layoutMode === 'split' && (
          <>
            <div className="popover-divider" />

            <div className="settings-section" data-testid="settings-split-layout-section">
              <div className="settings-section-heading">分屏布局偏好</div>

              <div className="settings-row compact">
                <span className="settings-sublabel">浏览器视口位置</span>
                <div className="theme-segmented" role="radiogroup" aria-label="浏览器视口位置">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout.splitBrowserPosition === 'right'}
                    data-testid="settings-browser-pos-right"
                    className={`theme-seg-option ${
                      layout.splitBrowserPosition === 'right' ? 'active' : ''
                    }`}
                    onClick={() => onUpdateLayout({ splitBrowserPosition: 'right' })}
                  >
                    右侧
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout.splitBrowserPosition === 'left'}
                    data-testid="settings-browser-pos-left"
                    className={`theme-seg-option ${
                      layout.splitBrowserPosition === 'left' ? 'active' : ''
                    }`}
                    onClick={() => onUpdateLayout({ splitBrowserPosition: 'left' })}
                  >
                    左侧
                  </button>
                </div>
              </div>

              <div className="settings-row compact">
                <span className="settings-sublabel">代码区上下顺序</span>
                <div className="theme-segmented" role="radiogroup" aria-label="代码区上下顺序">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout.codeStackOrder === 'editor-top'}
                    data-testid="settings-code-order-editor-top"
                    className={`theme-seg-option ${
                      layout.codeStackOrder === 'editor-top' ? 'active' : ''
                    }`}
                    onClick={() => onUpdateLayout({ codeStackOrder: 'editor-top' })}
                  >
                    编辑器在上
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout.codeStackOrder === 'terminal-top'}
                    data-testid="settings-code-order-terminal-top"
                    className={`theme-seg-option ${
                      layout.codeStackOrder === 'terminal-top' ? 'active' : ''
                    }`}
                    onClick={() => onUpdateLayout({ codeStackOrder: 'terminal-top' })}
                  >
                    终端在上
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {layout.layoutMode === 'code' && (
          <>
            <div className="popover-divider" />

            <div className="settings-section" data-testid="settings-code-layout-section">
              <div className="settings-section-heading">纯代码布局偏好</div>

              <div className="settings-row compact">
                <span className="settings-sublabel">代码区排列方向</span>
                <div className="theme-segmented" role="radiogroup" aria-label="代码区排列方向">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout.codeModeOrientation === 'vertical'}
                    data-testid="settings-codemode-orient-vertical"
                    className={`theme-seg-option ${
                      layout.codeModeOrientation === 'vertical' ? 'active' : ''
                    }`}
                    onClick={() => onUpdateLayout({ codeModeOrientation: 'vertical' })}
                  >
                    上下分布
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout.codeModeOrientation === 'horizontal'}
                    data-testid="settings-codemode-orient-horizontal"
                    className={`theme-seg-option ${
                      layout.codeModeOrientation === 'horizontal' ? 'active' : ''
                    }`}
                    onClick={() => onUpdateLayout({ codeModeOrientation: 'horizontal' })}
                  >
                    左右分布
                  </button>
                </div>
              </div>

              <div className="settings-row compact">
                <span className="settings-sublabel">编辑与终端顺序</span>
                <div className="theme-segmented" role="radiogroup" aria-label="编辑与终端顺序">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout.codeModeOrder === 'editor-first'}
                    data-testid="settings-codemode-order-editor-first"
                    className={`theme-seg-option ${
                      layout.codeModeOrder === 'editor-first' ? 'active' : ''
                    }`}
                    onClick={() => onUpdateLayout({ codeModeOrder: 'editor-first' })}
                  >
                    {layout.codeModeOrientation === 'horizontal' ? '编辑器在左' : '编辑器在上'}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout.codeModeOrder === 'terminal-first'}
                    data-testid="settings-codemode-order-terminal-first"
                    className={`theme-seg-option ${
                      layout.codeModeOrder === 'terminal-first' ? 'active' : ''
                    }`}
                    onClick={() => onUpdateLayout({ codeModeOrder: 'terminal-first' })}
                  >
                    {layout.codeModeOrientation === 'horizontal' ? '终端在左' : '终端在上'}
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        <div className="popover-divider" />

        {/* 3B. Built-in Managed mihomo Core & Anti-TUN Egress NIC + Node Pool Entry */}
        <div className="settings-section" data-testid="settings-mihomo-section">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-label">
                <span
                  className={`cage-dot ${mihomoStatus?.running ? 'online' : 'idle'}`}
                  data-testid="settings-mihomo-dot"
                />
                <span>内置代理与防套娃</span>
              </span>
              <span
                className="settings-hint mono-text"
                data-testid="settings-mihomo-status-text"
              >
                {mihomoStatus?.running
                  ? `运行中 · 独立端口 ${mihomoStatus.mixedPort ?? '—'} · ${
                      mihomoStatus.activeRouteCount
                    } 条活跃路由`
                  : `mihomo ${mihomoStatus?.version || 'v1.19.35'} · 按需休眠 (0 MB)`}
              </span>
            </div>
          </div>

          <div className="settings-row compact" data-testid="settings-egress-nic-row">
            <span className="settings-sublabel">物理出口网卡</span>
            <select
              className="form-select settings-nic-select mono-text"
              data-testid="settings-egress-nic-select"
              disabled={switchingNic}
              value={egressNics?.configuredInterface ?? ''}
              onChange={(e) => void handleSelectEgressNic(e.target.value)}
              aria-label="选择内置 mihomo 绑定的宿主机物理出口网卡"
            >
              <option value="">
                {(() => {
                  const autoNic =
                    (egressNics?.configuredInterface
                      ? egressNics.candidates[0]?.name
                      : egressNics?.effectiveInterface) ||
                    egressNics?.candidates[0]?.name ||
                    mihomoStatus?.effectiveEgressInterface ||
                    null;
                  return autoNic
                    ? `自动绕过宿主机 TUN (${autoNic})`
                    : '自动绕过宿主机 TUN';
                })()}
              </option>
              {(egressNics?.candidates ?? []).map((nic) => (
                <option key={nic.name} value={nic.name}>
                  {nic.displayName}
                </option>
              ))}
              {Boolean(
                egressNics?.configuredInterface &&
                  !(egressNics.candidates ?? []).some(
                    (c) => c.name === egressNics.configuredInterface
                  )
              ) && (
                <option value={egressNics!.configuredInterface}>
                  {egressNics!.configuredInterface} (当前指定)
                </option>
              )}
            </select>
          </div>

          {nicError && (
            <div
              className="settings-verify-toast err mono-text"
              data-testid="settings-egress-nic-error"
            >
              <IconXCircle size={12.5} className="gc-tone-danger" /> {nicError}
            </div>
          )}

          <button
            type="button"
            className="popover-action-btn settings-pool-open-btn"
            data-testid="settings-open-proxy-pool-btn"
            onClick={() => {
              onClose();
              onOpenProxyPoolModal();
            }}
          >
            <span>管理订阅与节点池 (已导入 {livePoolCount} 个节点)</span>
          </button>
        </div>

        <div className="popover-divider" />

        {/* 3C. Step 6.2: iCloud Drive Sync & Cross-Mac Encrypted Migration Entry */}
        <div className="settings-section" data-testid="settings-icloud-sync-section">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-label">
                <span
                  className={`cage-dot ${
                    liveSyncStatus?.syncMode === 'custom' ||
                    liveSyncStatus?.iCloudAvailable
                      ? 'online'
                      : 'idle'
                  }`}
                  data-testid="settings-sync-ready-dot"
                />
                <span>iCloud 同步与跨机迁移</span>
              </span>
              <span
                className="settings-hint"
                data-testid="settings-sync-status-text"
              >
                {liveSyncStatus?.syncMode === 'custom'
                  ? '自定义目录已启用'
                  : liveSyncStatus?.iCloudAvailable
                    ? 'iCloud Drive 已就绪'
                    : ''}
              </span>
            </div>

            {liveSyncStatus && liveSyncStatus.actionableCount > 0 && (
              <span
                className={`settings-sync-badge ${
                  liveSyncStatus.conflictCount > 0
                    ? 'conflict'
                    : liveSyncStatus.cloudOnlyCount + liveSyncStatus.pendingPullCount > 0
                      ? 'cloud'
                      : 'pending'
                }`}
                data-testid="settings-sync-actionable-badge"
              >
                {liveSyncStatus.conflictCount > 0
                  ? `冲突 ${liveSyncStatus.conflictCount}`
                  : liveSyncStatus.cloudOnlyCount > 0
                    ? `云端新增 ${liveSyncStatus.cloudOnlyCount}`
                    : liveSyncStatus.pendingPullCount > 0
                      ? `云端较新 ${liveSyncStatus.pendingPullCount}`
                      : `待同步 ${liveSyncStatus.pendingPushCount}`}
              </span>
            )}
          </div>

          <button
            type="button"
            className="popover-action-btn settings-pool-open-btn"
            data-testid="settings-open-sync-modal-btn"
            onClick={() => {
              onClose();
              onOpenSyncModal();
            }}
          >
            <span>管理云端同步与备份</span>
          </button>
        </div>

        <div className="popover-divider" />

        {/* 4. Quick Bookmarks Customization */}
        <div className="settings-section" data-testid="settings-bookmarks-section">
          <div className="settings-bookmarks-header">
            <span className="settings-section-heading">快捷书签管理</span>
            <div className="settings-bookmarks-header-btns">
              <button
                type="button"
                data-testid="bookmarks-add-open-btn"
                className="popover-chip-btn"
                onClick={() => {
                  setEditingId(null);
                  setAddingBookmark((prev) => !prev);
                }}
              >
                + 新增书签
              </button>
              <button
                type="button"
                data-testid="bookmarks-reset-btn"
                className="popover-chip-btn"
                onClick={() => {
                  setAddingBookmark(false);
                  setEditingId(null);
                  void onResetBookmarks();
                }}
                title="恢复默认 3 项快捷书签"
              >
                恢复默认
              </button>
            </div>
          </div>

          {addingBookmark && (
            <form
              className="bookmark-inline-editor"
              data-testid="bookmark-add-form"
              onSubmit={(e) => void handleCommitAddBookmark(e)}
            >
              <input
                type="text"
                data-testid="bookmark-add-label-input"
                className="bookmark-mini-input label-col"
                placeholder="书签名称"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                required
              />
              <input
                type="text"
                data-testid="bookmark-add-url-input"
                className="bookmark-mini-input url-col mono-text"
                placeholder="https://example.com"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                required
              />
              <button
                type="submit"
                data-testid="bookmark-add-save-btn"
                className="popover-chip-btn primary"
              >
                添加
              </button>
              <button
                type="button"
                data-testid="bookmark-add-cancel-btn"
                className="popover-chip-btn"
                onClick={() => setAddingBookmark(false)}
              >
                取消
              </button>
            </form>
          )}

          <div className="settings-bookmarks-list" data-testid="settings-bookmarks-list">
            {bookmarks.length === 0 ? (
              <div className="settings-bookmarks-empty">暂无快捷书签</div>
            ) : (
              bookmarks.map((bm) =>
                editingId === bm.id ? (
                  <form
                    key={bm.id}
                    className="bookmark-inline-editor"
                    data-testid={`bookmark-edit-form-${bm.id}`}
                    onSubmit={(e) => void handleCommitEditBookmark(e, bm)}
                  >
                    <input
                      type="text"
                      data-testid="bookmark-edit-label-input"
                      className="bookmark-mini-input label-col"
                      value={editLabel}
                      onChange={(e) => setEditLabel(e.target.value)}
                      required
                    />
                    <input
                      type="text"
                      data-testid="bookmark-edit-url-input"
                      className="bookmark-mini-input url-col mono-text"
                      value={editUrl}
                      onChange={(e) => setEditUrl(e.target.value)}
                      required
                    />
                    <button
                      type="submit"
                      data-testid="bookmark-edit-save-btn"
                      className="popover-chip-btn primary"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      data-testid="bookmark-edit-cancel-btn"
                      className="popover-chip-btn"
                      onClick={() => setEditingId(null)}
                    >
                      取消
                    </button>
                  </form>
                ) : (
                  <div
                    key={bm.id}
                    className="settings-bookmark-row"
                    data-testid={`settings-bookmark-item-${bm.id}`}
                  >
                    <div className="settings-bookmark-info">
                      <span className="settings-bookmark-icon"><BookmarkGlyph icon={bm.icon} size={12} /></span>
                      <span className="settings-bookmark-label">{bm.label}</span>
                      <span className="settings-bookmark-url mono-text" title={bm.url}>
                        {bm.url}
                      </span>
                    </div>
                    <div className="settings-bookmark-actions">
                      <button
                        type="button"
                        data-testid={`settings-bookmark-edit-${bm.id}`}
                        className="card-mini-btn"
                        onClick={() => handleStartEditBookmark(bm)}
                        title="编辑此快捷书签"
                        aria-label={`编辑 ${bm.label}`}
                      >
                        <IconEdit size={11.5} />
                      </button>
                      <button
                        type="button"
                        data-testid={`settings-bookmark-delete-${bm.id}`}
                        className="card-mini-btn danger"
                        onClick={() => void handleDeleteBookmark(bm.id)}
                        title="删除此快捷书签"
                        aria-label={`删除 ${bm.label}`}
                      >
                        <IconTrash size={11.5} />
                      </button>
                    </div>
                  </div>
                )
              )
            )}
          </div>
        </div>

        <div className="popover-divider" />

        {/* 5. Headless Micro-VM Engine Details, SHA-256 Verification & 3-Principles Entry */}
        <div className="settings-section" data-testid="settings-engine-section">
          <div className="settings-engine-header">
            <div className="settings-row-info">
              <span className="settings-label">
                <span
                  className={`cage-dot ${state?.engineRuntime?.vmRunning ? 'online' : 'idle'}`}
                />
                <span>
                  {state?.engineRuntime?.vmRunning
                    ? '无头微内核底座在线'
                    : '宿主机零泄漏网关就绪'}
                </span>
              </span>
              <span className="settings-hint mono-text">
                {manifest ? `v${manifest.imageVersion} (${manifest.kernelVersion})` : 'Apple Virtualization'}{' '}
                ·{' '}
                <span className="u-nowrap">
                  底座 {engineBaseMB !== null ? `${Math.round(engineBaseMB)} MB` : '待命'}
                </span>{' '}
                · <span className="u-nowrap">总内存 {memShortText}</span>
              </span>
            </div>

            <div className="settings-engine-btns">
              <button
                type="button"
                data-testid="settings-reclaim-memory-btn"
                className="popover-chip-btn hold-width-btn"
                disabled={reclaimingMemory}
                onClick={() => void handleReclaimEngineMemory()}
                title={
                  state?.engineRuntime?.vmRunning
                    ? '立即释放无头微内核 Linux 页缓存并通过 Virtio-Balloon 交还 macOS 物理内存'
                    : '无头底座当前待命，暂无闲置缓存需要释放'
                }
              >
                <span
                  className={`hold-width-cell ${reclaimingMemory ? 'is-hidden' : ''}`}
                  aria-hidden={reclaimingMemory || undefined}
                >
                  <IconBroom size={12.5} />
                  <span>一键释放闲置缓存</span>
                </span>
                {reclaimingMemory && (
                  <span className="hold-width-cell">
                    <IconSpinner size={11.5} />
                    <span>释放中…</span>
                  </span>
                )}
              </button>
              <button
                type="button"
                data-testid="settings-verify-engine-btn"
                className="popover-chip-btn hold-width-btn"
                disabled={verifyingEngine}
                onClick={() => void handleQuickVerifySha256()}
              >
                <span
                  className={`hold-width-cell ${verifyingEngine ? 'is-hidden' : ''}`}
                  aria-hidden={verifyingEngine || undefined}
                >
                  <span>SHA-256 校验</span>
                </span>
                {verifyingEngine && (
                  <span className="hold-width-cell">
                    <IconSpinner size={11.5} />
                    <span>校验中…</span>
                  </span>
                )}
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
                <span className="gc-with-icon">
                  <IconShield size={12.5} />
                  <span>防改区三原则</span>
                </span>
              </button>
            </div>
          </div>

          {reclaimResult && (
            <div
              className={`settings-verify-toast mono-text ${
                !reclaimResult.ok || reclaimResult.error
                  ? 'err'
                  : !reclaimResult.vmRunning
                    ? 'neutral'
                    : 'ok'
              }`}
              data-testid="settings-reclaim-result"
            >
              {(() => {
                if (!reclaimResult.ok || reclaimResult.error) {
                  return `✕ 释放闲置缓存异常: ${reclaimResult.error ?? '未知错误'}`;
                }
                if (!reclaimResult.vmRunning) {
                  return '无头底座当前待命，暂无闲置缓存需要释放';
                }
                const beforeRounded = Math.round(reclaimResult.beforeMB);
                const afterRounded = Math.round(reclaimResult.afterMB);
                const releasedRounded = Math.max(
                  Math.round(reclaimResult.reclaimedMB),
                  beforeRounded - afterRounded
                );
                if (reclaimResult.reclaimedMB >= 8 && releasedRounded >= 8) {
                  return `✓ 已释放 ${releasedRounded} MB 闲置缓存 · 底座 ${beforeRounded} MB → ${afterRounded} MB`;
                }
                const currentRounded =
                  afterRounded > 0
                    ? afterRounded
                    : engineBaseMB !== null
                      ? Math.round(engineBaseMB)
                      : 0;
                return `✓ 底座内存已处于紧凑状态（当前 ${currentRounded} MB）`;
              })()}
            </div>
          )}

          {verifyResult && (
            <div
              className={`settings-verify-toast mono-text ${verifyResult.ok ? 'ok' : 'err'}`}
              data-testid="settings-verify-result"
            >
              {verifyResult.ok ? (
                <IconCheckCircle size={12.5} className="gc-tone-ok" />
              ) : (
                <IconXCircle size={12.5} className="gc-tone-danger" />
              )}{' '}
              {verifyResult.ok
                ? `SHA-256 校验通过 · vmlinuz / initrd / rootfs 签名完整 (${verifyResult.elapsedMs} ms)`
                : `校验异常: ${verifyResult.error ?? '未知错误'}`}
            </div>
          )}
        </div>

        <div className="popover-divider" />

        {/* 6. Dual-Layer Software & Headless Engine In-App Atomic Updater */}
        <div
          ref={updaterSectionRef}
          className="settings-section"
          data-testid="settings-updater-section"
        >
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-label">软件更新</span>
              <span
                className="settings-hint mono-text updater-tabular"
                data-testid="updater-current-versions"
              >
                应用 v{updater?.currentAppVersion ?? '1.1.0'} · 引擎底座{' '}
                {updater?.currentEngineVersion
                  ? `v${updater.currentEngineVersion}`
                  : manifest
                    ? `v${manifest.imageVersion}`
                    : '未部署'}
              </span>
            </div>

            <button
              type="button"
              data-testid="updater-check-btn"
              className="popover-chip-btn hold-width-btn"
              disabled={isUpdaterBusy}
              onClick={() => void handleCheckForUpdates()}
            >
              <span
                className={`hold-width-cell ${updaterPhase === 'checking' ? 'is-hidden' : ''}`}
                aria-hidden={updaterPhase === 'checking' || undefined}
              >
                <IconRefresh size={11.5} />
                <span>检查更新</span>
              </span>
              {updaterPhase === 'checking' && (
                <span className="hold-width-cell">
                  <IconSpinner size={11.5} />
                  <span>检查中…</span>
                </span>
              )}
            </button>
          </div>

          <div className="settings-row compact">
            <span className="settings-sublabel">启动时自动检查更新</span>
            <button
              type="button"
              role="switch"
              aria-checked={updater?.autoCheckOnStartup ?? true}
              data-testid="updater-auto-check-switch"
              className={`macos-switch ${(updater?.autoCheckOnStartup ?? true) ? 'on' : 'off'}`}
              onClick={() => void handleToggleAutoCheck()}
            >
              <span className="macos-switch-track">
                <span className="macos-switch-thumb" />
              </span>
              <span className="macos-switch-state mono-text">
                {(updater?.autoCheckOnStartup ?? true) ? 'ON' : 'OFF'}
              </span>
            </button>
          </div>

          <div className="updater-feed-collapsible">
            <button
              type="button"
              data-testid="updater-feed-toggle-btn"
              aria-expanded={feedSectionExpanded}
              className="updater-feed-disclosure"
              onClick={() => {
                setFeedEditError(null);
                setFeedSectionExpanded((prev) => !prev);
              }}
            >
              <span>
                自定义更新源 / 镜像地址
                {updater?.customFeedUrl ? '（已启用自定义源）' : ''}
              </span>
              <span className="updater-disclosure-chevron">
                {feedSectionExpanded ? (
                  <IconChevronDown size={10} />
                ) : (
                  <IconChevronRight size={10} />
                )}
              </span>
            </button>

            {feedSectionExpanded && (
              <form
                className="updater-feed-editor"
                data-testid="updater-feed-form"
                onSubmit={(e) => void handleSaveCustomFeedUrl(e)}
              >
                <input
                  type="text"
                  data-testid="updater-feed-input"
                  className="bookmark-mini-input url-col mono-text"
                  placeholder={
                    updater?.defaultFeedUrl ??
                    'https://api.github.com/repos/QiuZekun/gulugulu-cage/releases/latest'
                  }
                  value={feedUrlDraft}
                  onChange={(e) => setFeedUrlDraft(e.target.value)}
                />
                <div className="updater-feed-actions">
                  <button
                    type="submit"
                    data-testid="updater-feed-save-btn"
                    className="popover-chip-btn primary"
                  >
                    保存
                  </button>
                  {updater?.customFeedUrl && (
                    <button
                      type="button"
                      data-testid="updater-feed-reset-btn"
                      className="popover-chip-btn"
                      onClick={() => void handleResetCustomFeedUrl()}
                    >
                      恢复默认
                    </button>
                  )}
                </div>
                {feedEditError && (
                  <div className="settings-verify-toast err mono-text">{feedEditError}</div>
                )}
              </form>
            )}
          </div>

          {isUpdaterTransferActive && updater && (
            <div className="updater-surface-panel" data-testid="updater-progress-panel">
              <div className="updater-progress-meta">
                <span className="updater-progress-msg">{updater.progress.message}</span>
                <span className="updater-progress-stats mono-text updater-tabular">
                  {[
                    `${Math.min(100, Math.max(0, Math.round(updater.progress.percent)))}%`,
                    formatUpdaterSpeed(updater.progress.speedBytesPerSec),
                    updater.progress.etaSeconds !== null && updater.progress.etaSeconds > 0
                      ? `剩余 ${updater.progress.etaSeconds}s`
                      : ''
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              <div className="updater-progress-track">
                <div
                  className="updater-progress-fill"
                  data-testid="updater-progress-bar"
                  style={{
                    width: `${Math.min(100, Math.max(2, updater.progress.percent))}%`
                  }}
                />
              </div>
              {isUpdaterCancellable && (
                <div className="updater-inline-actions">
                  <button
                    type="button"
                    data-testid="updater-cancel-btn"
                    className="popover-chip-btn"
                    onClick={() => void handleCancelUpdaterDownload()}
                  >
                    取消下载
                  </button>
                </div>
              )}
            </div>
          )}

          {!isUpdaterTransferActive && updaterPhase === 'ready-to-open-dmg' && updater && (
            <div
              className="updater-surface-panel ready"
              data-testid="updater-ready-dmg-panel"
            >
              <div className="updater-ready-msg">{updater.progress.message}</div>
              {updater.canOpenDmg && (
                <div className="updater-inline-actions">
                  <button
                    type="button"
                    data-testid="updater-open-dmg-btn"
                    className="updater-primary-cta"
                    onClick={() => void handleOpenVerifiedDmg()}
                  >
                    打开已校验 DMG
                  </button>
                </div>
              )}
            </div>
          )}

          {!isUpdaterTransferActive &&
            updaterPhase !== 'ready-to-open-dmg' &&
            updater?.appUpdateAvailable &&
            updater.remoteRelease && (
              <div
                className="updater-surface-panel available"
                data-testid="updater-app-available-panel"
              >
                <div className="updater-release-header">
                  <strong className="updater-release-title updater-tabular">
                    新版本 v{updater.remoteRelease.version}
                  </strong>
                  {updater.remoteRelease.dmgSizeBytes > 0 && (
                    <span className="updater-release-size mono-text updater-tabular">
                      {formatUpdaterBytes(updater.remoteRelease.dmgSizeBytes)}
                    </span>
                  )}
                </div>
                {updater.remoteRelease.releaseNotes && (
                  <div
                    className="updater-release-notes"
                    data-testid="updater-release-notes"
                  >
                    {updater.remoteRelease.releaseNotes}
                  </div>
                )}
                <button
                  type="button"
                  data-testid="updater-install-app-btn"
                  className="updater-primary-cta"
                  disabled={isUpdaterBusy}
                  onClick={() => void handleInstallAppUpdate()}
                >
                  一键下载并安装更新
                </button>
              </div>
            )}

          {!isUpdaterTransferActive && updater?.engineUpdateAvailable && (
            <div
              className="updater-surface-panel available"
              data-testid="updater-engine-available-panel"
            >
              <div className="updater-release-header">
                <strong className="updater-release-title updater-tabular">
                  无头引擎底座新版本 v{updater.remoteEngineVersion ?? 'latest'}
                </strong>
                {updater.remoteEngineSizeBytes > 0 && (
                  <span className="updater-release-size mono-text updater-tabular">
                    {formatUpdaterBytes(updater.remoteEngineSizeBytes)}
                  </span>
                )}
              </div>
              <button
                type="button"
                data-testid="updater-install-engine-btn"
                className={
                  updater.appUpdateAvailable
                    ? 'popover-action-btn updater-secondary-wide'
                    : 'updater-primary-cta'
                }
                disabled={isUpdaterBusy}
                onClick={() => void handleInstallEngineUpdate()}
              >
                一键更新引擎底座
              </button>
            </div>
          )}

          {!isUpdaterTransferActive &&
            updaterPhase === 'up-to-date' &&
            !updater?.appUpdateAvailable &&
            !updater?.engineUpdateAvailable && (
              <div
                className="settings-verify-toast ok mono-text"
                data-testid="updater-status-toast"
              >
                <IconCheckCircle size={12.5} className="gc-tone-ok" />{' '}
                {updater?.progress.message}
              </div>
            )}

          {!isUpdaterTransferActive && updaterPhase === 'error' && updater?.progress.error && (
            <div
              className="settings-verify-toast err mono-text"
              data-testid="updater-status-toast"
            >
              <IconXCircle size={12.5} className="gc-tone-danger" />{' '}
              {updater.progress.message}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
