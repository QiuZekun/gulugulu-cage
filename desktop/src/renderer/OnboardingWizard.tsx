import React, { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  isSupportedMockRegion,
  REGION_PRESETS,
  type RegionPreset,
  type SupportedMockRegion
} from '../shared/regionPresets';
import {
  MOCK_INSPECT_URL,
  type OnboardingEnvironmentCheck,
  type OnboardingProgressPayload,
  type OnboardingStateSnapshot,
  type OnboardingVerifyEngineResult,
  type PreflightResult,
  type ProxyConfigInput,
  type ProxyProtocol,
  type ThemeMode,
  type WorkbenchStateSnapshot
} from '../shared/types';
import {
  IconAlertTriangle,
  IconBrandMark,
  IconCheck,
  IconCheckCircle,
  IconChevronDown,
  IconChevronRight,
  IconCross,
  IconDownload,
  IconFolder,
  IconMoon,
  IconPackage,
  IconPause,
  IconPlay,
  IconRefresh,
  IconSearch,
  IconShield,
  IconShieldAlert,
  IconSparkle,
  IconSpinner,
  IconSun,
  IconXCircle,
  IconZap
} from './Icons';

export function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
}

export function formatEtaHuman(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '计算中…';
  }
  if (seconds === 0) {
    return '即将完成';
  }
  if (seconds < 60) {
    return `预计剩余 ${Math.ceil(seconds)} 秒`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  return `预计剩余 ${mins} 分 ${secs} 秒`;
}

function describePhaseLabel(progress: OnboardingProgressPayload): string {
  switch (progress.phase) {
    case 'idle':
      return '待部署';
    case 'checking':
      return '环境检测中';
    case 'fetching-manifest':
      return '获取版本清单';
    case 'downloading':
      return '高速下载中';
    case 'paused':
      return '已暂停（支持续传）';
    case 'verifying-archive':
      return 'SHA-256 防篡改校验';
    case 'extracting':
      return '零依赖流式解压中';
    case 'verifying-artifacts':
      return '核心镜像签名核验';
    case 'files-verified':
      return '文件已校验';
    case 'starting-engine':
      return '引擎启动中';
    case 'ready':
      return '启动就绪';
    case 'error':
      if (progress.errorCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED') {
        return '需升级兼容引擎 (v0.2.2+)';
      }
      if (progress.errorCode === 'DATA_DISK_NOT_MOUNTED') {
        return '数据盘挂载故障（已阻断降级）';
      }
      return progress.canRetryBoot || progress.errorCode === 'ENGINE_BOOT_FAILED'
        ? '启动失败（可原地重试）'
        : '操作受阻';
  }
}

export interface AntiDriftPrinciplesCardProps {
  compact?: boolean;
}

export function AntiDriftPrinciplesCard({
  compact = false
}: AntiDriftPrinciplesCardProps): React.JSX.Element {
  return (
    <section
      className={`anti-drift-card ${compact ? 'compact' : ''}`}
      data-testid="anti-drift-principles-card"
    >
      <div className="anti-drift-header">
        <div className="anti-drift-title-row">
          <span className="anti-drift-shield">
            <IconShield size={18} />
          </span>
          <div>
            <h3 className="anti-drift-heading">Google 账号防改区三原则（新手必读）</h3>
            <p className="anti-drift-subtitle">
              一旦被 Google 判定常驻地异常而强制改区，账号归属地将被锁定 365 天无法改回。遵循以下三点即可长期稳稳养号：
            </p>
          </div>
        </div>
      </div>

      <div className="anti-drift-grid">
        <div className="anti-drift-item" data-testid="principle-no-mixed-login">
          <div className="anti-drift-item-title">1. 严禁跨端混登</div>
          <p className="anti-drift-item-desc">
            不要在开着定位或本地网络的手机 Gmail / YouTube App 或宿主机普通浏览器里混登同一个跨区
            Google 号：手机 GPS 与周边 Wi-Fi 定位会直接暴露真实所在地。
          </p>
        </div>

        <div className="anti-drift-item" data-testid="principle-fixed-country">
          <div className="anti-drift-item-title">2. 固定目标国家节点</div>
          <p className="anti-drift-item-desc">
            每个笼子长期锁定单一目标国家，切勿频繁跨国切换代理。本软件已内置
            <strong>启动前国家一致性熔断器</strong>与<strong>物理级断流保护（Kill Switch）</strong>
            兜底防手滑。
          </p>
        </div>

        <div className="anti-drift-item" data-testid="principle-static-isp">
          <div className="anti-drift-item-title">3. 优选静态住宅 / ISP 代理</div>
          <p className="anti-drift-item-desc">
            避免万人骑廉价机房 IP；本软件保证 Gemini 网页版与内置 <code>agy</code> CLI{' '}
            <strong>100% 共用同一出口</strong>，并已内置住宅代理域名透传优化。
          </p>
        </div>
      </div>
    </section>
  );
}

export interface EngineAndGuideModalProps {
  onboarding: OnboardingStateSnapshot | undefined;
  onClose: () => void;
}

export function EngineAndGuideModal({
  onboarding,
  onClose
}: EngineAndGuideModalProps): React.JSX.Element {
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<OnboardingVerifyEngineResult | null>(null);

  const handleReverify = async () => {
    setVerifying(true);
    setVerifyResult(null);
    try {
      const res = await window.gulugulu.onboardingVerifyInstalledEngine();
      setVerifyResult(res);
    } catch (err) {
      setVerifyResult({
        ok: false,
        engineDir: onboarding?.activeEngineDir ?? null,
        manifest: null,
        elapsedMs: 0,
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setVerifying(false);
    }
  };

  const manifest = verifyResult?.manifest ?? onboarding?.installedManifest ?? null;
  const comps = manifest?.components ?? {};

  return (
    <div className="modal-overlay" data-testid="engine-and-guide-modal" onClick={onClose}>
      <div
        className="modal-panel guide-modal-panel"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        <div className="modal-header">
          <h3>
            <span className="gc-with-icon"><IconShield size={15} /><span>Google 账号防改区指南 & 内置引擎状态</span></span>
          </h3>
          <button
            type="button"
            className="modal-close-btn"
            data-testid="close-guide-modal-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            <IconCross size={11} />
          </button>
        </div>

        <div className="modal-body">
          <AntiDriftPrinciplesCard />

          <div className="engine-inspect-box" data-testid="engine-inspect-box">
            <div className="engine-inspect-header">
              <div>
                <div className="engine-inspect-title">
                  内置 Apple 原生无头隔离引擎（零外部依赖）
                </div>
                <div className="engine-inspect-sub">
                  无需安装 Docker、Xcode 或 Homebrew，全部核心工具链已在隔离容器内开箱预装
                </div>
              </div>
              <button
                type="button"
                className="btn-probe"
                data-testid="reverify-engine-btn"
                disabled={verifying}
                onClick={() => void handleReverify()}
              >
                {verifying ? (
                  <span className="gc-with-icon"><IconSpinner size={12} /><span>正在校验 SHA-256…</span></span>
                ) : (
                  <span className="gc-with-icon"><IconSearch size={12} /><span>重新校验引擎完整性</span></span>
                )}
              </button>
            </div>

            <div className="engine-inspect-meta-grid">
              <div>
                <span className="meta-k">引擎版本：</span>
                <code className="mono-text">
                  {manifest ? `v${manifest.imageVersion} (${manifest.kernelVersion})` : '已就绪'}
                </code>
              </div>
              <div>
                <span className="meta-k">加载来源：</span>
                <code className="mono-text">{onboarding?.engineSource ?? 'auto'}</code>
              </div>
              <div className="span-2">
                <span className="meta-k">引擎目录：</span>
                <code className="mono-text">
                  {onboarding?.activeEngineDir ?? onboarding?.userDataEngineDir ?? '—'}
                </code>
              </div>
              {Object.keys(comps).length > 0 && (
                <div className="span-2">
                  <span className="meta-k">内置工具链：</span>
                  <code className="mono-text">
                    {[
                      comps.agy ? `agy ${comps.agy}` : null,
                      comps.nodejs ? `Node.js ${comps.nodejs}` : null,
                      comps.python3 ? `Python ${comps.python3}` : null,
                      comps.git ? `Git ${comps.git}` : null,
                      comps.ripgrep ? `rg ${comps.ripgrep}` : null
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </code>
                </div>
              )}
            </div>

            {verifyResult && (
              <div
                className={`probe-banner ${verifyResult.ok ? 'ok' : 'blocked'}`}
                data-testid="engine-reverify-banner"
              >
                {verifyResult.ok ? (
                  <>
                    <IconCheckCircle size={13} className="gc-tone-ok" /> <strong>完整性校验 100% 通过：</strong>
                    <code>vmlinuz</code>、<code>initrd.img</code>、<code>rootfs.ext4</code> 全部
                    SHA-256 签名一致（耗时 {verifyResult.elapsedMs} ms）
                  </>
                ) : (
                  <>
                    <IconShieldAlert size={13} className="gc-tone-danger" /> <strong>完整性校验异常：</strong>
                    {verifyResult.error ?? '未知错误'}
                  </>
                )}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <div />
            <div className="modal-footer-right">
              <button type="button" className="btn-primary" onClick={onClose}>
                我知道了
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface OnboardingWizardProps {
  onboarding: OnboardingStateSnapshot;
  progress: OnboardingProgressPayload;
  liveMode: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onCompleted: (nextState: WorkbenchStateSnapshot) => void;
}

export function OnboardingWizard({
  onboarding,
  progress,
  liveMode,
  theme,
  onToggleTheme,
  onCompleted
}: OnboardingWizardProps): React.JSX.Element {
  const presets: readonly RegionPreset[] = REGION_PRESETS;
  const defaultPreset = getRegionPreset('IN') ?? presets[0];

  const [mirrorExpanded, setMirrorExpanded] = useState<boolean>(() =>
    Boolean(onboarding.customManifestUrl)
  );
  const [mirrorInput, setMirrorInput] = useState<string>(onboarding.customManifestUrl || '');
  const [mirrorNotice, setMirrorNotice] = useState<string | null>(null);
  const [recheckingEnv, setRecheckingEnv] = useState<boolean>(false);
  const [latestEnvCheck, setLatestEnvCheck] =
    useState<OnboardingEnvironmentCheck | null>(null);

  // Step 2: Create First Locked Cage state
  const [countryCode, setCountryCode] = useState<string>(defaultPreset.countryCode);
  const [cageName, setCageName] = useState<string>(`${defaultPreset.countryNameZh}主力号`);
  const [timezone, setTimezone] = useState<string>(defaultPreset.defaultTimezone);
  const [locale, setLocale] = useState<string>(defaultPreset.locale);
  const [acceptLanguage, setAcceptLanguage] = useState<string>(defaultPreset.acceptLanguage);
  const [protocol, setProtocol] = useState<ProxyProtocol>(liveMode ? 'socks5' : 'socks5');
  const [mockRegion, setMockRegion] = useState<SupportedMockRegion>('in');
  const [host, setHost] = useState<string>('127.0.0.1');
  const [port, setPort] = useState<string>('1080');
  const [username, setUsername] = useState<string>('');
  const [password, setPassword] = useState<string>('');

  const [testingProxy, setTestingProxy] = useState<boolean>(false);
  const [submittingCage, setSubmittingCage] = useState<boolean>(false);
  const [preflightResult, setPreflightResult] = useState<PreflightResult | null>(null);
  const [cageError, setCageError] = useState<string | null>(null);

  useEffect(() => {
    if (onboarding.customManifestUrl && !mirrorInput) {
      setMirrorInput(onboarding.customManifestUrl);
    }
  }, [onboarding.customManifestUrl]);

  useEffect(() => {
    setLatestEnvCheck(onboarding.environmentCheck);
  }, [onboarding.environmentCheck]);

  const isCommittingOrBootingEngine =
    progress.phase === 'files-verified' || progress.phase === 'starting-engine';

  const isCancellableVerifyOrExtract =
    progress.phase === 'checking' ||
    progress.phase === 'fetching-manifest' ||
    progress.phase === 'verifying-archive' ||
    progress.phase === 'extracting' ||
    progress.phase === 'verifying-artifacts';

  const isBusyInstalling =
    progress.phase === 'downloading' ||
    isCancellableVerifyOrExtract ||
    isCommittingOrBootingEngine;

  const canRetryBootInPlace = Boolean(
    progress.canRetryBoot ||
      (progress.phase === 'error' && progress.errorCode === 'ENGINE_BOOT_FAILED') ||
      (onboarding.engineFilesVerified &&
        onboarding.engineReady === false &&
        progress.phase === 'error')
  );

  const envCheck = latestEnvCheck ?? onboarding.environmentCheck;
  const activeStep: 1 | 2 =
    onboarding.engineInstalled &&
    onboarding.engineReady !== false &&
    progress.phase !== 'files-verified' &&
    progress.phase !== 'starting-engine' &&
    progress.phase !== 'error'
      ? 2
      : 1;

  const activePresetMeta = useMemo(() => getRegionPreset(countryCode), [countryCode]);

  const handleSelectCountry = (nextCode: string) => {
    const preset = getRegionPreset(nextCode);
    if (!preset) {
      return;
    }
    setPreflightResult(null);
    setCageError(null);
    const shouldAutoRename =
      cageName.trim() === '' || cageName.endsWith('主力号') || cageName.endsWith('养号笼');
    setCountryCode(preset.countryCode);
    if (shouldAutoRename) {
      setCageName(`${preset.countryNameZh}主力号`);
    }
    setTimezone(preset.defaultTimezone);
    setLocale(preset.locale);
    setAcceptLanguage(preset.acceptLanguage);
    const lower = preset.countryCode.toLowerCase();
    if (isSupportedMockRegion(lower)) {
      setMockRegion(lower);
    }
  };

  const buildProxyInput = (): ProxyConfigInput => {
    if (protocol === 'mock') {
      return {
        protocol: 'mock',
        host: mockRegion,
        port: 0,
        clearPassword: true
      };
    }
    return {
      protocol,
      host: host.trim(),
      port: Number(port.trim()),
      username: username.trim() || undefined,
      ...(password.length > 0 ? { password } : {})
    };
  };

  const handleRecheckEnv = async () => {
    setRecheckingEnv(true);
    try {
      const refreshed = await window.gulugulu.onboardingRunEnvCheck();
      if (refreshed) {
        setLatestEnvCheck(refreshed);
      }
    } finally {
      setRecheckingEnv(false);
    }
  };

  const handleSaveMirrorUrl = async () => {
    setMirrorNotice(null);
    try {
      const snap = await window.gulugulu.onboardingSetCustomManifestUrl(mirrorInput.trim());
      setMirrorNotice(
        snap.customManifestUrl
          ? `已切换自定义下载源：${snap.effectiveManifestUrl}`
          : '已恢复 GitHub 官方默认下载源'
      );
    } catch (err) {
      setMirrorNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleResetMirrorUrl = async () => {
    setMirrorInput('');
    setMirrorNotice(null);
    await window.gulugulu.onboardingSetCustomManifestUrl('');
    setMirrorNotice('已恢复 GitHub 官方默认下载源');
  };

  const handleStartOrResumeDownload = () => {
    setMirrorNotice(null);
    const desiredUrl = mirrorExpanded ? mirrorInput.trim() : onboarding.customManifestUrl;
    void window.gulugulu.onboardingStartDownload({
      manifestUrl: desiredUrl
    });
  };

  const handleRetryBootInPlace = () => {
    setMirrorNotice(null);
    void window.gulugulu.onboardingRetryBoot();
  };

  const handleForceRedownload = () => {
    setMirrorNotice(null);
    const desiredUrl =
      (mirrorExpanded ? mirrorInput.trim() : onboarding.customManifestUrl) ||
      onboarding.effectiveManifestUrl;
    void window.gulugulu.onboardingStartDownload({
      manifestUrl: desiredUrl
    });
  };

  const handlePauseDownload = () => {
    void window.gulugulu.onboardingPauseDownload();
  };

  const handleCancelDownload = () => {
    void window.gulugulu.onboardingCancelDownload();
  };

  const handlePickAndImportArchive = async () => {
    setMirrorNotice(null);
    try {
      const picked = await window.gulugulu.onboardingPickOfflineArchive();
      if (!picked || !picked.archivePath) {
        return;
      }
      await window.gulugulu.onboardingImportOffline({
        archivePath: picked.archivePath,
        manifestPath: picked.manifestPath
      });
    } catch (err) {
      setMirrorNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePickAndImportDirectory = async () => {
    setMirrorNotice(null);
    try {
      const picked = await window.gulugulu.onboardingPickOfflineDirectory();
      if (!picked || !picked.directoryPath) {
        return;
      }
      await window.gulugulu.onboardingImportOffline({
        directoryPath: picked.directoryPath,
        manifestPath: picked.manifestPath
      });
    } catch (err) {
      setMirrorNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestFirstCageProxy = async () => {
    setCageError(null);
    setPreflightResult(null);
    setTestingProxy(true);
    try {
      const res = await window.gulugulu.testProxyPreflight({
        expectedCountry: countryCode,
        proxy: buildProxyInput()
      });
      setPreflightResult(res);
    } catch (err) {
      setCageError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingProxy(false);
    }
  };

  const handleCreateFirstCage = async (e: React.FormEvent) => {
    e.preventDefault();
    setCageError(null);
    setSubmittingCage(true);
    try {
      const proxyInput = buildProxyInput();
      const startUrl =
        proxyInput.protocol === 'mock'
          ? MOCK_INSPECT_URL
          : activePresetMeta?.defaultStartUrl || DEFAULT_NURTURE_START_URL;
      const res = await window.gulugulu.onboardingComplete({
        mode: 'create-cage',
        profile: {
          name: cageName.trim() || `${activePresetMeta?.countryNameZh ?? countryCode}主力号`,
          countryCode,
          timezone,
          locale,
          acceptLanguage,
          startUrl,
          proxy: proxyInput
        }
      });
      setPreflightResult(res.preflight);
      if (!res.ok) {
        setCageError(
          res.preflight?.reason ||
            '代理预检未通过（出口国家与目标国不一致或无法连接），请修正代理或先体验离线演示笼子。'
        );
        return;
      }
      onCompleted(res.state);
    } catch (err) {
      setCageError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingCage(false);
    }
  };

  const handleStartWithDemoCages = async () => {
    setCageError(null);
    setSubmittingCage(true);
    try {
      const res = await window.gulugulu.onboardingComplete({
        mode: 'demo-cages'
      });
      if (res.ok) {
        onCompleted(res.state);
      }
    } catch (err) {
      setCageError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingCage(false);
    }
  };

  const showProgressBox =
    progress.phase !== 'idle' || progress.downloadedBytes > 0 || Boolean(progress.error);

  return (
    <div className="onboarding-shell" data-testid="onboarding-wizard">
      {/* Native macOS hiddenInset Draggable Window Titlebar */}
      <header className="onboarding-titlebar">
        <div className="onboarding-brand">
          <IconBrandMark size={20} className="brand-glyph" />
          <span className="brand-wordmark">Gulugulu Cage</span>
        </div>

        <div className="onboarding-stepper" data-testid="onboarding-stepper">
          <div className={`step-pill ${activeStep === 1 ? 'active' : 'done'}`}>
            <span className="step-num">{activeStep > 1 ? <IconCheck size={11} /> : '1'}</span>
            <span>部署内置隔离引擎</span>
          </div>
          <span className="step-arrow"><IconChevronRight size={10} /></span>
          <div className={`step-pill ${activeStep === 2 ? 'active' : ''}`}>
            <span className="step-num">2</span>
            <span>防改区三原则与首个笼子</span>
          </div>
        </div>

        <div className="onboarding-titlebar-actions">
          <button
            type="button"
            data-testid="theme-toggle-btn"
            className="icon-ghost-btn"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换至亮色主题' : '切换至暗色主题'}
            aria-label="切换主题"
          >
            {theme === 'dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
          </button>
        </div>
      </header>

      <main className="onboarding-scroll-main">
        {activeStep === 1 ? (
          <div className="onboarding-container" data-testid="onboarding-engine-stage">
            <div className="onboarding-hero">
              <h1 className="onboarding-hero-title">
                开箱即用的跨区 Google 养号与 AI 开发工作台
              </h1>
              <p className="onboarding-hero-desc">
                复用苹果系统原生虚拟化底座，<strong>无需安装 Docker、Xcode 或命令行工具</strong>。一键拉取约{' '}
                <strong>230 MB</strong> 隔离环境包（内置 <code>agy</code>、Node.js、Python 3 与 Git），同步锁定网页与终端归属地。
              </p>
            </div>

            {/* 1. Beginner-friendly Zero-Jargon Hardware & Environment Self-Check Cards */}
            <section className="onboarding-card" data-testid="onboarding-env-card">
              <div className="onboarding-card-header">
                <div>
                  <h2 className="onboarding-card-title">1. 本机运行环境自动检测</h2>
                  <p className="onboarding-card-sub">
                    自动确认你的 Mac 芯片、系统版本、内置苹果虚拟化底座与剩余空间
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-probe"
                  data-testid="onboarding-recheck-env-btn"
                  disabled={recheckingEnv || isBusyInstalling}
                  onClick={() => void handleRecheckEnv()}
                >
                  {recheckingEnv ? (
                    '检测中…'
                  ) : (
                    <span className="gc-with-icon"><IconRefresh size={12} /><span>重新检测</span></span>
                  )}
                </button>
              </div>

              <div className="env-check-grid" data-testid="onboarding-env-check-grid">
                {envCheck.items.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`env-check-${item.id}`}
                    data-check-ok={String(item.ok)}
                    className={`env-check-item ${item.ok ? 'ok' : 'fail'}`}
                  >
                    <div className="env-check-icon">
                      {item.ok ? (
                        <IconCheckCircle size={16} className="gc-tone-ok" />
                      ) : (
                        <IconXCircle size={16} className="gc-tone-danger" />
                      )}
                    </div>
                    <div className="env-check-body">
                      <div className="env-check-title">{item.title}</div>
                      <div className="env-check-summary">{item.summary}</div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* 2. Resumable One-Click Engine Downloader + Custom Mirror + Offline Import */}
            <section className="onboarding-card" data-testid="onboarding-download-card">
              <div className="onboarding-card-header">
                <div>
                  <h2 className="onboarding-card-title">2. 一键获取安全隔离引擎包</h2>
                  <p className="onboarding-card-sub">
                    支持随时暂停与断点续传，自动执行 SHA-256 防篡改校验并流式安装至本机个人空间
                  </p>
                </div>
                <span
                  className={`onboarding-phase-chip phase-${progress.phase}`}
                  data-testid="onboarding-phase-badge"
                >
                  {describePhaseLabel(progress)}
                </span>
              </div>

              {showProgressBox && (
                <div className="onboarding-progress-box" data-testid="onboarding-progress-box">
                  <div className="progress-top-row">
                    <span
                      className="progress-message"
                      data-testid="onboarding-progress-message"
                    >
                      {progress.message}
                    </span>
                    <span className="progress-pct mono-text" data-testid="onboarding-progress-pct">
                      {progress.percent}%
                    </span>
                  </div>

                  <div className="progress-track">
                    <div
                      className={`progress-fill phase-${progress.phase}`}
                      data-testid="onboarding-progress-bar"
                      style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
                    />
                  </div>

                  <div
                    className="progress-stats-row mono-text"
                    data-testid="onboarding-progress-stats"
                  >
                    <span>
                      {progress.totalBytes > 0
                        ? `${formatBytesHuman(progress.downloadedBytes)} / ${formatBytesHuman(
                            progress.totalBytes
                          )}`
                        : progress.downloadedBytes > 0
                          ? `已缓存 ${formatBytesHuman(progress.downloadedBytes)}`
                          : '等待连接…'}
                    </span>

                    {progress.resumedFromBytes > 0 && (
                      <span
                        className="resume-tag"
                        data-testid="onboarding-resumed-badge"
                      >
                        <IconZap size={11} /> 已从 {formatBytesHuman(progress.resumedFromBytes)} 处断点续传
                      </span>
                    )}

                    {progress.phase === 'downloading' && (
                      <span>
                        {progress.speedBytesPerSec > 0
                          ? `${formatBytesHuman(progress.speedBytesPerSec)}/s · ${formatEtaHuman(
                              progress.etaSeconds
                            )}`
                          : '正在建立高速连接…'}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {progress.phase === 'error' && progress.error && (
                <div
                  className="onboarding-error-banner"
                  data-testid="onboarding-error-banner"
                >
                  <div className="err-title">
                    <IconAlertTriangle size={13} className="gc-tone-warn" /> {progress.message}
                  </div>
                  {progress.error !== progress.message && (
                    <div className="err-detail mono-text">{progress.error}</div>
                  )}
                </div>
              )}

              {/* Primary Download / Pause / Resume / Cancel Actions */}
              <div className="onboarding-primary-actions">
                {progress.phase === 'downloading' ? (
                  <>
                    <button
                      type="button"
                      className="btn-secondary onboarding-cta-btn"
                      data-testid="onboarding-pause-download-btn"
                      onClick={handlePauseDownload}
                    >
                      <IconPause size={12} />
                      <span>暂停下载（保留进度）</span>
                    </button>
                    <button
                      type="button"
                      className="btn-ghost-danger"
                      data-testid="onboarding-cancel-download-btn"
                      onClick={handleCancelDownload}
                    >
                      <span className="gc-with-icon"><IconCross size={12} /><span>取消并清理</span></span>
                    </button>
                  </>
                ) : isCommittingOrBootingEngine ? (
                  <button
                    type="button"
                    className="btn-primary onboarding-cta-btn"
                    disabled
                    data-testid="onboarding-starting-engine-busy-btn"
                  >
                    <span className="gc-with-icon"><IconSpinner size={13} /><span>引擎文件已校验，正在启动虚拟化底座…</span></span>
                  </button>
                ) : isCancellableVerifyOrExtract ? (
                  <>
                    <button
                      type="button"
                      className="btn-primary onboarding-cta-btn"
                      disabled
                      data-testid="onboarding-installing-busy-btn"
                    >
                      <span className="gc-with-icon"><IconSpinner size={13} /><span>正在自动校验并解压引擎，请稍候…</span></span>
                    </button>
                    <button
                      type="button"
                      className="btn-ghost-danger"
                      data-testid="onboarding-cancel-download-btn"
                      onClick={handleCancelDownload}
                    >
                      <span className="gc-with-icon"><IconCross size={12} /><span>取消并清理</span></span>
                    </button>
                  </>
                ) : canRetryBootInPlace ? (
                  <>
                    <button
                      type="button"
                      className="btn-primary onboarding-cta-btn"
                      data-testid="onboarding-retry-boot-btn"
                      disabled={!envCheck.allPassed}
                      onClick={handleRetryBootInPlace}
                    >
                      <span className="gc-with-icon"><IconRefresh size={13} /><span>重试启动虚拟化引擎（免重新下载）</span></span>
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      data-testid="onboarding-redownload-btn"
                      disabled={!envCheck.allPassed}
                      onClick={handleForceRedownload}
                    >
                      重新下载引擎包
                    </button>
                  </>
                ) : progress.canResume || progress.phase === 'paused' ? (
                  <>
                    <button
                      type="button"
                      className="btn-primary onboarding-cta-btn"
                      data-testid="onboarding-resume-download-btn"
                      disabled={!envCheck.allPassed}
                      onClick={handleStartOrResumeDownload}
                    >
                      <span className="gc-with-icon"><IconPlay size={12} /><span>继续下载（断点续传）</span></span>
                    </button>
                    <button
                      type="button"
                      className="btn-ghost-danger"
                      data-testid="onboarding-cancel-download-btn"
                      onClick={handleCancelDownload}
                    >
                      <span className="gc-with-icon"><IconCross size={12} /><span>取消并重新开始</span></span>
                    </button>
                  </>
                ) : progress.phase === 'error' ? (
                  <button
                    type="button"
                    className="btn-primary onboarding-cta-btn"
                    data-testid="onboarding-retry-download-btn"
                    disabled={!envCheck.allPassed}
                    onClick={handleStartOrResumeDownload}
                  >
                    <span className="gc-with-icon">
                      <IconRefresh size={13} />
                      <span>
                        {progress.errorCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
                          ? '一键升级兼容隔离引擎 (v0.2.2+)'
                          : '重新下载并安全校验'}
                      </span>
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-primary onboarding-cta-btn"
                    data-testid="onboarding-start-download-btn"
                    disabled={!envCheck.allPassed}
                    onClick={handleStartOrResumeDownload}
                  >
                    <span className="gc-with-icon"><IconDownload size={14} /><span>一键下载并部署隔离引擎（~230 MB）</span></span>
                  </button>
                )}
              </div>

              {/* Offline Package Manual Import & Custom Mirror Collapsible Footer */}
              <div className="onboarding-aux-bar">
                <div
                  className="offline-import-group"
                  data-testid="onboarding-offline-import-box"
                >
                  <span className="aux-label">网络受限？手动离线导入：</span>
                  <button
                    type="button"
                    className="btn-secondary small"
                    data-testid="onboarding-import-archive-btn"
                    disabled={isBusyInstalling}
                    onClick={() => void handlePickAndImportArchive()}
                  >
                    <span className="gc-with-icon"><IconPackage size={12} /><span>导入本地离线包 (.tar.zst)</span></span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary small"
                    data-testid="onboarding-import-dir-btn"
                    disabled={isBusyInstalling}
                    onClick={() => void handlePickAndImportDirectory()}
                  >
                    <span className="gc-with-icon"><IconFolder open size={12} /><span>选择本地引擎目录</span></span>
                  </button>
                </div>

                <button
                  type="button"
                  className="mirror-collapse-toggle"
                  data-testid="onboarding-custom-mirror-toggle"
                  onClick={() => setMirrorExpanded((prev) => !prev)}
                >
                  {mirrorExpanded ? (
                    <span className="gc-with-icon"><IconChevronDown size={10} /><span>收起自定义下载源</span></span>
                  ) : (
                    <span className="gc-with-icon"><IconChevronRight size={10} /><span>自定义下载源 / 国内加速镜像地址</span></span>
                  )}
                </button>
              </div>

              {mirrorExpanded && (
                <div className="mirror-config-drawer" data-testid="onboarding-mirror-drawer">
                  <label className="form-sublabel">
                    引擎清单地址（支持填写国内镜像加速 URL 或自定义私有源 manifest.json 地址，留空默认使用
                    GitHub Releases 官方源）
                  </label>
                  <div className="mirror-input-row">
                    <input
                      type="text"
                      className="form-input mono-text"
                      data-testid="onboarding-manifest-url-input"
                      value={mirrorInput}
                      disabled={isBusyInstalling}
                      onChange={(e) => setMirrorInput(e.target.value)}
                      placeholder={onboarding.defaultManifestUrl}
                    />
                    <button
                      type="button"
                      className="btn-secondary small"
                      data-testid="onboarding-save-manifest-url-btn"
                      disabled={isBusyInstalling}
                      onClick={() => void handleSaveMirrorUrl()}
                    >
                      保存源地址
                    </button>
                    {onboarding.customManifestUrl && (
                      <button
                        type="button"
                        className="btn-secondary small"
                        data-testid="onboarding-reset-manifest-url-btn"
                        disabled={isBusyInstalling}
                        onClick={() => void handleResetMirrorUrl()}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                </div>
              )}

              {mirrorNotice && (
                <div className="mirror-notice-text" data-testid="onboarding-mirror-notice">
                  {mirrorNotice}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* =================================================================
             Step 2: Engine Ready -> Anti-Drift 3 Principles + First Locked Cage
             ================================================================= */
          <div className="onboarding-container" data-testid="onboarding-first-cage-stage">
            <div className="engine-ready-banner" data-testid="onboarding-engine-ready-banner">
              <span className="ready-check">
                <IconCheckCircle size={18} className="gc-tone-ok" />
              </span>
              <div>
                <strong>
                  内置无头隔离引擎已部署并自动启动就绪（v
                  {onboarding.installedManifest?.imageVersion ?? '0.2.2'}，无需重启软件）！
                </strong>
                <span>
                  下面先花 15 秒了解防改区铁律，随后一键创建你的第一个专属锁区笼子。
                </span>
              </div>
            </div>

            {/* Prominent Google Account Anti-Region-Drift 3 Principles Card */}
            <AntiDriftPrinciplesCard />

            {/* Create First Locked Cage Form */}
            <section className="onboarding-card" data-testid="onboarding-first-cage-card">
              <div className="onboarding-card-header">
                <div>
                  <h2 className="onboarding-card-title">创建你的第一个锁区 Google 笼子</h2>
                  <p className="onboarding-card-sub">
                    选择目标国家模板，软件会自动为你锁定该国时区、语言、独立 Cookie 分区与防泄漏网关
                  </p>
                </div>
              </div>

              <form
                className="onboarding-cage-form"
                onSubmit={(e) => void handleCreateFirstCage(e)}
              >
                <div className="form-section">
                  <label className="form-label">1. 选择你的 Google 账号目标国家/地区</label>
                  <div className="preset-grid" data-testid="onboarding-preset-grid">
                    {presets.map((p) => {
                      const selected = countryCode === p.countryCode;
                      return (
                        <button
                          key={p.countryCode}
                          type="button"
                          data-testid={`onboarding-preset-${p.countryCode}`}
                          className={`preset-chip ${selected ? 'selected' : ''}`}
                          onClick={() => handleSelectCountry(p.countryCode)}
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
                    <label className="form-label">笼子名称（方便左侧边栏识别）</label>
                    <input
                      type="text"
                      className="form-input"
                      data-testid="onboarding-cage-name-input"
                      value={cageName}
                      onChange={(e) => setCageName(e.target.value)}
                      placeholder="例如：印度 Gemini Pro 主力号"
                      required
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">自动匹配的锁定系统时区与语言</label>
                    <div className="locale-pair">
                      <input
                        type="text"
                        className="form-input mono-text"
                        data-testid="onboarding-timezone-input"
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        required
                      />
                      <input
                        type="text"
                        className="form-input locale-short mono-text"
                        data-testid="onboarding-locale-input"
                        value={locale}
                        onChange={(e) => setLocale(e.target.value)}
                        required
                      />
                    </div>
                  </div>
                </div>

                <div className="form-section proxy-box">
                  <div className="proxy-box-header">
                    <label className="form-label">
                      2. 填写该国家代理节点（密码自动加密存入 macOS 钥匙串，磁盘零明文）
                    </label>
                    <button
                      type="button"
                      className="btn-probe"
                      data-testid="onboarding-test-proxy-btn"
                      disabled={testingProxy || submittingCage}
                      onClick={() => void handleTestFirstCageProxy()}
                    >
                      {testingProxy ? (
                        <span className="gc-with-icon"><IconSpinner size={12} /><span>测速验区中…</span></span>
                      ) : (
                        <span className="gc-with-icon"><IconZap size={12} /><span>先测速 &amp; 验证出口国家</span></span>
                      )}
                    </button>
                  </div>

                  <div className="form-row-proxy">
                    <div className="form-field proto-col">
                      <label className="form-sublabel">代理类型</label>
                      <select
                        className="form-select"
                        data-testid="onboarding-proxy-protocol-select"
                        value={protocol}
                        onChange={(e) => {
                          setPreflightResult(null);
                          setCageError(null);
                          setProtocol(e.target.value as ProxyProtocol);
                        }}
                      >
                        <option value="socks5">SOCKS5 代理</option>
                        <option value="http">HTTP 代理</option>
                        {!liveMode && <option value="mock">内置离线演示节点 (Mock)</option>}
                      </select>
                    </div>

                    {protocol === 'mock' ? (
                      <div className="form-field host-col">
                        <label className="form-sublabel">内置离线演示节点（仅供离线体验功能）</label>
                        <select
                          className="form-select"
                          data-testid="onboarding-mock-region-select"
                          value={mockRegion}
                          onChange={(e) => {
                            setPreflightResult(null);
                            setCageError(null);
                            setMockRegion(e.target.value as SupportedMockRegion);
                          }}
                        >
                          {presets.map((p) => {
                            const code = p.countryCode.toLowerCase();
                            return (
                              <option key={code} value={code}>
                                {p.flag} mock://{code} · {p.countryNameZh}离线演示出口
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    ) : (
                      <>
                        <div className="form-field host-col">
                          <label className="form-sublabel">代理服务器地址 / IP</label>
                          <input
                            type="text"
                            className="form-input"
                            data-testid="onboarding-proxy-host-input"
                            value={host}
                            onChange={(e) => {
                              setPreflightResult(null);
                              setHost(e.target.value);
                            }}
                            placeholder="127.0.0.1 或住宅代理域名"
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
                            data-testid="onboarding-proxy-port-input"
                            value={port}
                            onChange={(e) => {
                              setPreflightResult(null);
                              setPort(e.target.value);
                            }}
                            placeholder="1080"
                            required
                          />
                        </div>
                      </>
                    )}
                  </div>

                  {protocol !== 'mock' && (
                    <div className="form-row-2col">
                      <div className="form-field">
                        <label className="form-sublabel">代理用户名（免密代理留空）</label>
                        <input
                          type="text"
                          className="form-input"
                          data-testid="onboarding-proxy-user-input"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          placeholder="可选"
                        />
                      </div>
                      <div className="form-field">
                        <label className="form-sublabel">代理密码（macOS 钥匙串安全托管）</label>
                        <input
                          type="password"
                          className="form-input"
                          data-testid="onboarding-proxy-pass-input"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="可选（永不明文落盘）"
                        />
                      </div>
                    </div>
                  )}

                  {preflightResult && (
                    <div
                      className={`probe-banner ${preflightResult.ok ? 'ok' : 'blocked'}`}
                      data-testid="onboarding-preflight-banner"
                    >
                      {preflightResult.ok ? (
                        <>
                          <IconCheckCircle size={13} className="gc-tone-ok" /> <strong>锁区预检通过：</strong>出口国家{' '}
                          <code>{preflightResult.actualCountry}</code> 与目标国{' '}
                          <code>{preflightResult.expectedCountry}</code> 一致 · 出口 IP{' '}
                          <code>{preflightResult.exitIp}</code> · <IconZap size={11} />{' '}
                          {preflightResult.latencyMs?.toFixed(1)} ms
                        </>
                      ) : (
                        <>
                          <IconShieldAlert size={13} className="gc-tone-danger" /> <strong>锁区熔断拦截（{preflightResult.code}）：</strong>
                          {preflightResult.reason}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {cageError && (
                  <div className="modal-error-banner" data-testid="onboarding-cage-error">
                    {cageError}
                  </div>
                )}

                <div className="onboarding-final-actions">
                  {!liveMode && (
                    <button
                      type="button"
                      className="btn-secondary"
                      data-testid="onboarding-demo-cages-btn"
                      disabled={submittingCage}
                      onClick={() => void handleStartWithDemoCages()}
                    >
                      <span className="gc-with-icon"><IconSparkle size={12} /><span>暂未准备代理？先体验离线演示笼子</span></span>
                    </button>
                  )}

                  <button
                    type="submit"
                    className="btn-primary onboarding-cta-btn"
                    data-testid="onboarding-create-first-cage-btn"
                    disabled={submittingCage}
                  >
                    {submittingCage ? (
                      <span className="gc-with-icon"><IconSpinner size={13} /><span>正在校验出口并启动锁区笼子…</span></span>
                    ) : (
                      <span className="gc-with-icon"><IconShield size={13} /><span>测试代理 &amp; 创建首个锁区笼子</span></span>
                    )}
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
