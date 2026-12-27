import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildAcceptLanguage,
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  inferRegionDefaultsFromCountry,
  REGION_PRESETS,
  type RegionPreset
} from '../shared/regionPresets';
import {
  MOCK_INSPECT_URL,
  type OnboardingEnvironmentCheck,
  type OnboardingProgressPayload,
  type OnboardingStateSnapshot,
  type OnboardingVerifyEngineResult,
  type PreflightResult,
  type ProxyNodeSummary,
  type ProxyPoolSnapshot,
  type ThemeMode,
  type WorkbenchStateSnapshot
} from '../shared/types';
import {
  IconAlertTriangle,
  IconArrowRight,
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
import {
  buildProxyInputFromForm,
  isKeychainLockedErrorMessage,
  KeychainLockedGuideCard,
  ProxyConfigSection,
  suggestCageNameForRegion,
  toMockRegionForCountry,
  validateProxyFormBeforeSubmit,
  type ProxyFormFields
} from './ProxyConfigSection';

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

function renderUnitSafeText(text: string): React.ReactNode {
  const parts = text.split(/(\d+(?:\.\d+)?\s+(?:B|KB|MB|GB|TB)\)?)/g);
  if (parts.length <= 1) {
    return text;
  }
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <span key={idx} className="u-nowrap">
        {part}
      </span>
    ) : (
      part
    )
  );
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
            <span className="gc-with-icon">
              <IconShield size={15} />
              <span>Google 账号防改区指南 &amp; 内置引擎状态</span>
            </span>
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
                  <span className="gc-with-icon">
                    <IconSpinner size={12} />
                    <span>正在校验 SHA-256…</span>
                  </span>
                ) : (
                  <span className="gc-with-icon">
                    <IconSearch size={12} />
                    <span>重新校验引擎完整性</span>
                  </span>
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
                    <IconCheckCircle size={13} className="gc-tone-ok" />{' '}
                    <strong>完整性校验 100% 通过：</strong>
                    <code>vmlinuz</code>、<code>initrd.img</code>、<code>rootfs.ext4</code> 全部
                    SHA-256 签名一致（耗时 {verifyResult.elapsedMs} ms）
                  </>
                ) : (
                  <>
                    <IconShieldAlert size={13} className="gc-tone-danger" />{' '}
                    <strong>完整性校验异常：</strong>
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

interface FirstCageFormState extends ProxyFormFields {
  name: string;
  nameTouched: boolean;
  customCountryMode: boolean;
  customCountryName: string;
  regionAutoMatched: boolean;
  timezone: string;
  locale: string;
  acceptLanguage: string;
}

function buildInitialFirstCageFormState(): FirstCageFormState {
  const defaultPreset = getRegionPreset('US') ?? REGION_PRESETS[0];
  return {
    name: '',
    nameTouched: false,
    countryCode: defaultPreset.countryCode,
    customCountryMode: false,
    customCountryName: '',
    regionAutoMatched: false,
    timezone: defaultPreset.defaultTimezone,
    locale: defaultPreset.locale,
    acceptLanguage: defaultPreset.acceptLanguage,
    startUrl: defaultPreset.defaultStartUrl || DEFAULT_NURTURE_START_URL,
    proxyUiTab: 'import',
    proxyMode: 'single',
    exitSource: 'manual',
    exitNodeId: '',
    exitNodeName: '',
    exitNodeProtocol: '',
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
    clearSavedPassword: false
  };
}

export interface OnboardingWizardProps {
  onboarding: OnboardingStateSnapshot;
  progress: OnboardingProgressPayload;
  liveMode: boolean;
  theme: ThemeMode;
  pool?: ProxyPoolSnapshot;
  poolLoaded?: boolean;
  onPoolChange?: (next: ProxyPoolSnapshot) => void;
  onToggleTheme: () => void;
  onCompleted: (nextState: WorkbenchStateSnapshot) => void;
}

export function OnboardingWizard({
  onboarding,
  progress,
  liveMode,
  theme,
  pool: externalPool,
  poolLoaded: externalPoolLoaded,
  onPoolChange: externalOnPoolChange,
  onToggleTheme,
  onCompleted
}: OnboardingWizardProps): React.JSX.Element {
  const presets: readonly RegionPreset[] = REGION_PRESETS;

  const [mirrorExpanded, setMirrorExpanded] = useState<boolean>(() =>
    Boolean(onboarding.customManifestUrl)
  );
  const [mirrorInput, setMirrorInput] = useState<string>(onboarding.customManifestUrl || '');
  const [mirrorNotice, setMirrorNotice] = useState<string | null>(null);
  const [recheckingEnv, setRecheckingEnv] = useState<boolean>(false);
  const [latestEnvCheck, setLatestEnvCheck] =
    useState<OnboardingEnvironmentCheck | null>(null);

  // Proxy Node Pool state (shared with App.tsx when passed, or standalone-loaded)
  const [localPool, setLocalPool] = useState<ProxyPoolSnapshot>({
    sources: [],
    nodes: [],
    totalNodes: 0,
    updatedAt: ''
  });
  const [localPoolLoaded, setLocalPoolLoaded] = useState<boolean>(false);
  const effectivePool = externalPool ?? localPool;
  const effectivePoolLoaded = externalPoolLoaded ?? localPoolLoaded;

  const externalOnPoolChangeRef = useRef(externalOnPoolChange);
  externalOnPoolChangeRef.current = externalOnPoolChange;

  const handlePoolChange = useCallback((nextPool: ProxyPoolSnapshot) => {
    const onPoolChange = externalOnPoolChangeRef.current;
    if (onPoolChange) {
      onPoolChange(nextPool);
    } else {
      setLocalPool(nextPool);
      setLocalPoolLoaded(true);
    }
  }, []);

  // Step 2: Create First Locked Cage state (100% aligned with ProxyConfigSection & App.tsx)
  const [cageForm, setCageForm] = useState<FirstCageFormState>(
    buildInitialFirstCageFormState
  );
  const [autoProbing, setAutoProbing] = useState<boolean>(false);
  const [autoProbeResult, setAutoProbeResult] = useState<PreflightResult | null>(null);
  const [testingProxy, setTestingProxy] = useState<boolean>(false);
  const [submittingCage, setSubmittingCage] = useState<boolean>(false);
  const [preflightResult, setPreflightResult] = useState<PreflightResult | null>(null);
  const [cageError, setCageError] = useState<string | null>(null);

  // Existing-user legacy engine upgrade fast-return state
  const [returningToWorkbench, setReturningToWorkbench] = useState<boolean>(false);
  const [autoReturnError, setAutoReturnError] = useState<string | null>(null);
  const autoReturnTriggeredRef = useRef<boolean>(false);

  useEffect(() => {
    if (onboarding.customManifestUrl && !mirrorInput) {
      setMirrorInput(onboarding.customManifestUrl);
    }
  }, [onboarding.customManifestUrl]);

  useEffect(() => {
    setLatestEnvCheck(onboarding.environmentCheck);
  }, [onboarding.environmentCheck]);

  const existingCageCount = onboarding.existingCageCount ?? 0;
  const isLegacyEngineUpgrade = Boolean(
    onboarding.legacyEngineUpgrade && existingCageCount > 0
  );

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

  const isEngineReadyForNextStage =
    onboarding.engineInstalled &&
    onboarding.engineReady !== false &&
    progress.phase !== 'files-verified' &&
    progress.phase !== 'starting-engine' &&
    progress.phase !== 'error';

  const envCheck = latestEnvCheck ?? onboarding.environmentCheck;

  // Brand-new users (0 cages) advance to Step 2 after engine boot;
  // Existing users upgrading a legacy engine auto-return directly to Workbench without Step 2.
  const activeStep: 1 | 2 =
    !isLegacyEngineUpgrade && isEngineReadyForNextStage ? 2 : 1;

  // Refresh proxy pool snapshot strictly once upon entering Step 2
  useEffect(() => {
    if (activeStep !== 2) {
      return;
    }
    let mounted = true;
    void window.gulugulu
      .proxyPoolList()
      .then((snap) => {
        if (!mounted) {
          return;
        }
        const onPoolChange = externalOnPoolChangeRef.current;
        if (onPoolChange) {
          onPoolChange(snap);
        } else {
          setLocalPool(snap);
          setLocalPoolLoaded(true);
        }
      })
      .catch(() => {
        if (mounted && !externalOnPoolChangeRef.current) {
          setLocalPoolLoaded(true);
        }
      });
    return () => {
      mounted = false;
    };
  }, [activeStep]);

  const handleReturnToWorkbench = useCallback(async () => {
    setAutoReturnError(null);
    setReturningToWorkbench(true);
    try {
      const res = await window.gulugulu.onboardingComplete({
        mode: 'skip-to-workbench'
      });
      if (!res.ok) {
        setAutoReturnError('恢复现有笼子未完成，请点击下方「进入工作台」按钮重试。');
        setReturningToWorkbench(false);
        return;
      }
      onCompleted(res.state);
    } catch (err) {
      setAutoReturnError(err instanceof Error ? err.message : String(err));
      setReturningToWorkbench(false);
    }
  }, [onCompleted]);

  useEffect(() => {
    if (!isLegacyEngineUpgrade || !isEngineReadyForNextStage) {
      autoReturnTriggeredRef.current = false;
      return;
    }
    if (autoReturnTriggeredRef.current) {
      return;
    }
    autoReturnTriggeredRef.current = true;
    void handleReturnToWorkbench();
  }, [handleReturnToWorkbench, isEngineReadyForNextStage, isLegacyEngineUpgrade]);

  const activeInferredMeta = useMemo(
    () => inferRegionDefaultsFromCountry(cageForm.countryCode, cageForm.timezone),
    [cageForm.countryCode, cageForm.timezone]
  );

  const handlePatchProxyForm = useCallback((patch: Partial<ProxyFormFields>) => {
    setAutoProbeResult(null);
    setPreflightResult(null);
    setCageError(null);
    setCageForm((prev) => ({ ...prev, ...patch }));
  }, []);

  const applyCountryHintFromExitNode = useCallback(
    (prev: FirstCageFormState, node: ProxyNodeSummary): Partial<FirstCageFormState> => {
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
        regionAutoMatched: false,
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
      setAutoProbeResult(null);
      setPreflightResult(null);
      setCageError(null);
      setCageForm((prev) => {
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
    setAutoProbeResult(null);
    setPreflightResult(null);
    setCageError(null);
    setCageForm((prev) => {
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
      setAutoProbeResult(null);
      setPreflightResult(null);
      setCageError(null);
      setCageForm((prev) => {
        const regionPatch = applyCountryHintFromExitNode(prev, node);
        let nextRelaySource = prev.relaySource;
        let nextRelayNodeId = prev.relayNodeId;
        if (nextRelaySource === 'pool' && nextRelayNodeId === node.id) {
          const otherRelay = effectivePool.nodes.find((n) => n.id !== node.id);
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
    [applyCountryHintFromExitNode, effectivePool.nodes]
  );

  const handleSelectCountry = (nextCode: string) => {
    const preset = getRegionPreset(nextCode);
    if (!preset) {
      return;
    }
    setPreflightResult(null);
    setCageError(null);
    setCageForm((prev) => {
      const nextMockRegion = toMockRegionForCountry(nextCode);
      const shouldUpdateName = !prev.nameTouched && prev.name.trim().length > 0;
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
        name: shouldUpdateName ? `${preset.countryNameZh}主力号` : prev.name,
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
    setPreflightResult(null);
    setCageError(null);
    setCageForm((prev) => {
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
    setPreflightResult(null);
    setCageError(null);
    setCageForm((prev) => {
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

  const handleAutoDetectProxyNode = async () => {
    setCageError(null);
    setPreflightResult(null);
    const validationErr = validateProxyFormBeforeSubmit(cageForm);
    if (validationErr) {
      setCageError(validationErr);
      return;
    }
    setAutoProbing(true);
    setAutoProbeResult(null);
    try {
      const proxyInput = buildProxyInputFromForm(cageForm);
      const res = await window.gulugulu.testProxyPreflight({
        expectedCountry: 'AUTO',
        proxy: proxyInput
      });
      setAutoProbeResult(res);
      if (res.ok && !res.blocked && res.actualCountry) {
        const inferred = inferRegionDefaultsFromCountry(res.actualCountry, res.timezone);
        setCageForm((prev) => {
          const suggestedName = suggestCageNameForRegion(
            inferred.countryCode,
            inferred.isBuiltinPreset ? undefined : inferred.countryNameZh,
            res.city
          );
          const shouldFillName = !prev.nameTouched || prev.name.trim().length === 0;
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
      setCageError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoProbing(false);
    }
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
    const cleanCountryCode = cageForm.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(cleanCountryCode)) {
      setCageError('请输入有效的 2 位大写 ISO 国家/地区代码（例如 US、IN、CA、DE）');
      return;
    }
    const validationErr = validateProxyFormBeforeSubmit(cageForm);
    if (validationErr) {
      setCageError(validationErr);
      return;
    }
    setTestingProxy(true);
    try {
      const res = await window.gulugulu.testProxyPreflight({
        expectedCountry: cleanCountryCode,
        proxy: buildProxyInputFromForm(cageForm)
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
    const cleanCountryCode = cageForm.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(cleanCountryCode)) {
      setCageError('请输入有效的 2 位大写 ISO 国家/地区代码（例如 US、IN、CA、DE）');
      return;
    }
    const validationErr = validateProxyFormBeforeSubmit(cageForm);
    if (validationErr) {
      setCageError(validationErr);
      return;
    }

    setSubmittingCage(true);
    try {
      const proxyInput = buildProxyInputFromForm(cageForm);
      const presetMeta = getRegionPreset(cleanCountryCode);
      const startUrl =
        proxyInput.mode !== 'chain' &&
        proxyInput.exitSource !== 'pool' &&
        proxyInput.protocol === 'mock'
          ? MOCK_INSPECT_URL
          : cageForm.startUrl.trim() &&
              !cageForm.startUrl.toLowerCase().includes('whoami.cage.test')
            ? cageForm.startUrl.trim()
            : presetMeta?.defaultStartUrl || DEFAULT_NURTURE_START_URL;
      const customCountryName =
        cageForm.customCountryMode && cageForm.customCountryName.trim()
          ? cageForm.customCountryName.trim()
          : undefined;
      const resolvedName =
        cageForm.name.trim() ||
        suggestCageNameForRegion(
          cleanCountryCode,
          customCountryName,
          autoProbeResult?.actualCountry === cleanCountryCode
            ? autoProbeResult?.city
            : null
        );

      const res = await window.gulugulu.onboardingComplete({
        mode: 'create-cage',
        profile: {
          name: resolvedName,
          countryCode: cleanCountryCode,
          ...(customCountryName ? { countryName: customCountryName } : {}),
          timezone: cageForm.timezone,
          locale: cageForm.locale,
          acceptLanguage: cageForm.acceptLanguage,
          startUrl,
          fingerprintIsolationEnabled: true,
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
    (progress.phase !== 'idle' && progress.phase !== 'error') ||
    progress.downloadedBytes > 0;

  const isProxyBusy = autoProbing || testingProxy || submittingCage;

  return (
    <div className="onboarding-shell" data-testid="onboarding-wizard">
      {/* Native macOS hiddenInset Draggable Window Titlebar */}
      <header className="onboarding-titlebar">
        <div className="onboarding-brand">
          <IconBrandMark size={20} className="brand-glyph" />
          <span className="brand-wordmark">Gulugulu Cage</span>
        </div>

        <div className="onboarding-stepper" data-testid="onboarding-stepper">
          {isLegacyEngineUpgrade ? (
            <>
              <div
                className={`step-pill ${isEngineReadyForNextStage ? 'done' : 'active'}`}
              >
                <span className="step-num">
                  {isEngineReadyForNextStage ? <IconCheck size={11} /> : '1'}
                </span>
                <span>升级安全持久化引擎</span>
              </div>
              <span className="step-arrow">
                <IconChevronRight size={10} />
              </span>
              <div className={`step-pill ${isEngineReadyForNextStage ? 'active' : ''}`}>
                <span className="step-num">2</span>
                <span>自动返回工作台（保留 {existingCageCount} 个笼子）</span>
              </div>
            </>
          ) : (
            <>
              <div className={`step-pill ${activeStep === 1 ? 'active' : 'done'}`}>
                <span className="step-num">
                  {activeStep > 1 ? <IconCheck size={11} /> : '1'}
                </span>
                <span>部署内置隔离引擎</span>
              </div>
              <span className="step-arrow">
                <IconChevronRight size={10} />
              </span>
              <div className={`step-pill ${activeStep === 2 ? 'active' : ''}`}>
                <span className="step-num">2</span>
                <span>防改区三原则与首个笼子</span>
              </div>
            </>
          )}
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
          <div
            className="onboarding-container"
            data-testid="onboarding-engine-stage"
            data-legacy-upgrade={String(isLegacyEngineUpgrade)}
          >
            {isLegacyEngineUpgrade ? (
              <div className="onboarding-hero" data-testid="onboarding-legacy-upgrade-hero">
                <h1 className="onboarding-hero-title">
                  正在为现有笼子升级至安全持久化引擎
                </h1>
                <p className="onboarding-hero-desc">
                  您原有的 <strong>{existingCageCount} 个笼子</strong>、Cookie 与代理配置均完整保留，升级至{' '}
                  <code>v0.2.2+</code> 独立数据盘安全底座完成后将<strong>自动返回工作台</strong>（无需重复创建新笼子）。
                </p>
              </div>
            ) : (
              <div className="onboarding-hero">
                <h1 className="onboarding-hero-title">
                  开箱即用的跨区 Google 养号与 AI 开发工作台
                </h1>
                <p className="onboarding-hero-desc">
                  复用苹果系统原生虚拟化底座，<strong>无需安装 Docker、Xcode 或命令行工具</strong>。一键拉取约{' '}
                  <strong className="u-nowrap">230 MB</strong> 隔离环境包（内置 <code>agy</code>、Node.js、Python 3 与 Git），同步锁定网页与终端归属地。
                </p>
              </div>
            )}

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
                  disabled={recheckingEnv || isBusyInstalling || returningToWorkbench}
                  onClick={() => void handleRecheckEnv()}
                >
                  {recheckingEnv ? (
                    '检测中…'
                  ) : (
                    <span className="gc-with-icon">
                      <IconRefresh size={12} />
                      <span>重新检测</span>
                    </span>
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
                      <div className="env-check-summary">{renderUnitSafeText(item.summary)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* 2. Resumable One-Click Engine Downloader + Custom Mirror + Offline Import */}
            <section className="onboarding-card" data-testid="onboarding-download-card">
              <div className="onboarding-card-header">
                <div>
                  <h2 className="onboarding-card-title">
                    {isLegacyEngineUpgrade
                      ? '2. 一键升级至 v0.2.2+ 安全持久化引擎'
                      : '2. 一键获取安全隔离引擎包'}
                  </h2>
                  <p className="onboarding-card-sub">
                    {isLegacyEngineUpgrade
                      ? '升级过程绝不触碰现有笼子配置与 Cookie，支持断点续传与 SHA-256 四重完整性核验'
                      : '支持随时暂停与断点续传，自动执行 SHA-256 防篡改校验并流式安装至本机个人空间'}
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

              {isLegacyEngineUpgrade && isEngineReadyForNextStage && (
                <div
                  className="engine-ready-banner"
                  data-testid="onboarding-upgrade-ready-banner"
                >
                  <span className="ready-check">
                    <IconCheckCircle size={18} className="gc-tone-ok" />
                  </span>
                  <div>
                    <strong>
                      安全持久化隔离引擎已升级就绪（v
                      {onboarding.installedManifest?.imageVersion ?? '0.2.2'}）
                    </strong>
                    <span>
                      {returningToWorkbench
                        ? `正在自动恢复您原有的 ${existingCageCount} 个笼子并返回主工作台…`
                        : `您原有的 ${existingCageCount} 个笼子已准备就绪，点击下方「进入工作台」即可立即恢复使用。`}
                    </span>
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

              {autoReturnError && (
                <div
                  className="onboarding-error-banner"
                  data-testid="onboarding-auto-return-error"
                >
                  <div className="err-title">
                    <IconAlertTriangle size={13} className="gc-tone-warn" /> {autoReturnError}
                  </div>
                </div>
              )}

              {/* Primary Download / Pause / Resume / Cancel / Fast-Return Actions */}
              <div className="onboarding-primary-actions">
                {isLegacyEngineUpgrade && isEngineReadyForNextStage ? (
                  <button
                    type="button"
                    className="btn-primary onboarding-cta-btn"
                    data-testid="onboarding-enter-workbench-btn"
                    disabled={returningToWorkbench}
                    onClick={() => void handleReturnToWorkbench()}
                  >
                    {returningToWorkbench ? (
                      <span className="gc-with-icon">
                        <IconSpinner size={13} />
                        <span>正在恢复原有笼子并进入工作台…</span>
                      </span>
                    ) : (
                      <span className="gc-with-icon">
                        <IconArrowRight size={13} />
                        <span>进入工作台</span>
                      </span>
                    )}
                  </button>
                ) : progress.phase === 'downloading' ? (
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
                      <span className="gc-with-icon">
                        <IconCross size={12} />
                        <span>取消并清理</span>
                      </span>
                    </button>
                  </>
                ) : isCommittingOrBootingEngine ? (
                  <button
                    type="button"
                    className="btn-primary onboarding-cta-btn"
                    disabled
                    data-testid="onboarding-starting-engine-busy-btn"
                  >
                    <span className="gc-with-icon">
                      <IconSpinner size={13} />
                      <span>引擎文件已校验，正在启动虚拟化底座…</span>
                    </span>
                  </button>
                ) : isCancellableVerifyOrExtract ? (
                  <>
                    <button
                      type="button"
                      className="btn-primary onboarding-cta-btn"
                      disabled
                      data-testid="onboarding-installing-busy-btn"
                    >
                      <span className="gc-with-icon">
                        <IconSpinner size={13} />
                        <span>正在自动校验并解压引擎，请稍候…</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn-ghost-danger"
                      data-testid="onboarding-cancel-download-btn"
                      onClick={handleCancelDownload}
                    >
                      <span className="gc-with-icon">
                        <IconCross size={12} />
                        <span>取消并清理</span>
                      </span>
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
                      <span className="gc-with-icon">
                        <IconRefresh size={13} />
                        <span>重试启动虚拟化引擎（免重新下载）</span>
                      </span>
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
                      <span className="gc-with-icon">
                        <IconPlay size={12} />
                        <span>继续下载（断点续传）</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn-ghost-danger"
                      data-testid="onboarding-cancel-download-btn"
                      onClick={handleCancelDownload}
                    >
                      <span className="gc-with-icon">
                        <IconCross size={12} />
                        <span>取消并重新开始</span>
                      </span>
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
                        {progress.errorCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' ||
                        isLegacyEngineUpgrade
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
                    <span className="gc-with-icon">
                      <IconDownload size={14} />
                      <span>
                        {isLegacyEngineUpgrade
                          ? '一键升级至安全持久化引擎（~230 MB）'
                          : '一键下载并部署隔离引擎（~230 MB）'}
                      </span>
                    </span>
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
                    disabled={isBusyInstalling || returningToWorkbench}
                    onClick={() => void handlePickAndImportArchive()}
                  >
                    <span className="gc-with-icon">
                      <IconPackage size={12} />
                      <span>导入本地离线包 (.tar.zst)</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary small"
                    data-testid="onboarding-import-dir-btn"
                    disabled={isBusyInstalling || returningToWorkbench}
                    onClick={() => void handlePickAndImportDirectory()}
                  >
                    <span className="gc-with-icon">
                      <IconFolder open size={12} />
                      <span>选择本地引擎目录</span>
                    </span>
                  </button>
                </div>

                <button
                  type="button"
                  className="mirror-collapse-toggle"
                  data-testid="onboarding-custom-mirror-toggle"
                  onClick={() => setMirrorExpanded((prev) => !prev)}
                >
                  {mirrorExpanded ? (
                    <span className="gc-with-icon">
                      <IconChevronDown size={10} />
                      <span>收起自定义下载源</span>
                    </span>
                  ) : (
                    <span className="gc-with-icon">
                      <IconChevronRight size={10} />
                      <span>自定义下载源 / 国内加速镜像地址</span>
                    </span>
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
                      disabled={isBusyInstalling || returningToWorkbench}
                      onChange={(e) => setMirrorInput(e.target.value)}
                      placeholder={onboarding.defaultManifestUrl}
                    />
                    <button
                      type="button"
                      className="btn-secondary small"
                      data-testid="onboarding-save-manifest-url-btn"
                      disabled={isBusyInstalling || returningToWorkbench}
                      onClick={() => void handleSaveMirrorUrl()}
                    >
                      保存源地址
                    </button>
                    {onboarding.customManifestUrl && (
                      <button
                        type="button"
                        className="btn-secondary small"
                        data-testid="onboarding-reset-manifest-url-btn"
                        disabled={isBusyInstalling || returningToWorkbench}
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
             (Full ProxyConfigSection reuse: Clash Scanner / Node Pool / 2-Hop Chain / Manual)
             ================================================================= */
          <div className="onboarding-container" data-testid="onboarding-first-cage-stage">
            <div className="engine-ready-banner" data-testid="onboarding-engine-ready-banner">
              <span className="ready-check">
                <IconCheckCircle size={18} className="gc-tone-ok" />
              </span>
              <div>
                <strong>
                  内置无头隔离引擎已部署并自动启动就绪（v
                  {onboarding.installedManifest?.imageVersion ?? '0.2.2'}，无需重启软件）
                </strong>
                <span>
                  请先阅读下方防改区三原则，随后完成首个锁区笼子配置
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
                    每个笼子拥有独立的代理路由、目标国时区语言与持久化 Cookie 分区
                  </p>
                </div>
              </div>

              <form
                className="onboarding-cage-form"
                onSubmit={(e) => void handleCreateFirstCage(e)}
              >
                {/* Section 1: Basic Info */}
                <div className="form-section" data-testid="onboarding-step-basic">
                  <div className="wizard-section-head">
                    <label className="form-label">1. 基本信息</label>
                    <span className="wizard-section-hint">
                      名称可留空，选中或检测节点后将按目标地区自动命名
                    </span>
                  </div>
                  <div className="form-row-2col">
                    <div className="form-field">
                      <label className="form-sublabel">账号笼子名称（方便左侧边栏识别）</label>
                      <input
                        type="text"
                        className="form-input"
                        data-testid="onboarding-cage-name-input"
                        value={cageForm.name}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCageForm((prev) => ({
                            ...prev,
                            name: val,
                            nameTouched: val.trim().length > 0
                          }));
                        }}
                        placeholder="如：美国主力号 / 印度-孟买号（留空自动生成）"
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-sublabel">默认启动页</label>
                      <input
                        type="text"
                        className="form-input"
                        data-testid="onboarding-start-url-input"
                        value={cageForm.startUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCageForm((prev) => ({ ...prev, startUrl: val }));
                        }}
                        placeholder="https://gemini.google.com/app"
                        required
                      />
                    </div>
                  </div>
                </div>

                {/* Section 2: Shared ProxyConfigSection (100% consistent with New Cage modal) */}
                <ProxyConfigSection
                  form={cageForm}
                  liveMode={liveMode}
                  pool={effectivePool}
                  poolLoaded={effectivePoolLoaded}
                  modalTesting={autoProbing}
                  modalSaving={submittingCage || testingProxy}
                  modalProbeResult={autoProbeResult}
                  onPoolChange={handlePoolChange}
                  onPatchForm={handlePatchProxyForm}
                  onSelectPoolSingleExit={handleSelectPoolSingleExit}
                  onSetPoolChainRelay={handleSetPoolChainRelay}
                  onSetPoolChainExit={handleSetPoolChainExit}
                  onAutoDetect={() => void handleAutoDetectProxyNode()}
                />

                {/* Section 3: Region Lock Environment (Country / Timezone / Locale) */}
                <div className="form-section proxy-box" data-testid="onboarding-step-region">
                  <div className="proxy-box-header">
                    <label className="form-label">3. 锁区环境（国家 / 时区 / 语言）</label>
                    {activeInferredMeta && (
                      <div
                        className="region-lock-summary"
                        data-testid="onboarding-region-summary"
                      >
                        <span>{activeInferredMeta.flag}</span>
                        <span className="region-lock-summary-text">
                          {(cageForm.customCountryMode &&
                            cageForm.customCountryName.trim()) ||
                            activeInferredMeta.countryNameZh}{' '}
                          ({cageForm.countryCode || '??'}) · {cageForm.timezone} ·{' '}
                          {cageForm.locale}
                        </span>
                        {cageForm.regionAutoMatched && (
                          <span
                            className="region-auto-matched-note"
                            data-testid="onboarding-region-auto-matched-tag"
                          >
                            已按节点自动匹配
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="preset-grid" data-testid="onboarding-preset-grid">
                    {presets.map((p) => {
                      const selected =
                        !cageForm.customCountryMode &&
                        cageForm.countryCode === p.countryCode;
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
                    <button
                      type="button"
                      data-testid="onboarding-custom-region-btn"
                      className={`preset-chip custom-region-chip ${
                        cageForm.customCountryMode ? 'selected' : ''
                      }`}
                      onClick={handleToggleCustomRegionMode}
                    >
                      <span>+ 自定义地区</span>
                    </button>
                  </div>

                  {cageForm.customCountryMode && (
                    <div
                      className="form-row-2col"
                      data-testid="onboarding-custom-region-fields"
                    >
                      <div className="form-field">
                        <label className="form-sublabel">
                          自定义 ISO-2 国家码（2 位大写字母，如 CA、AU、FR、HK）
                        </label>
                        <input
                          type="text"
                          maxLength={2}
                          className="form-input mono-text"
                          data-testid="onboarding-custom-country-code"
                          value={cageForm.countryCode}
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
                          data-testid="onboarding-custom-country-name"
                          value={cageForm.customCountryName}
                          onChange={(e) =>
                            setCageForm((prev) => ({
                              ...prev,
                              customCountryName: e.target.value,
                              regionAutoMatched: false
                            }))
                          }
                          placeholder={activeInferredMeta?.countryNameZh ?? '加拿大 / Canada'}
                        />
                      </div>
                    </div>
                  )}

                  {autoProbeResult?.ok &&
                    autoProbeResult.actualCountry &&
                    cageForm.countryCode.trim().toUpperCase() !==
                      autoProbeResult.actualCountry && (
                      <div
                        className="probe-banner blocked"
                        data-testid="onboarding-region-mismatch-hint"
                      >
                        <IconAlertTriangle size={13} className="gc-tone-danger" /> 当前选定锁区国{' '}
                        <code>{cageForm.countryCode || '??'}</code> 与刚测得的节点出口国{' '}
                        <code>{autoProbeResult.actualCountry}</code>{' '}
                        不一致，激活笼子时将触发红灯防改区熔断。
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
                        data-testid="onboarding-timezone-input"
                        value={cageForm.timezone}
                        onChange={(e) =>
                          setCageForm((prev) => ({
                            ...prev,
                            timezone: e.target.value,
                            regionAutoMatched: false
                          }))
                        }
                        placeholder="America/Los_Angeles"
                        required
                      />
                      {activeInferredMeta &&
                        activeInferredMeta.timezoneOptions.length > 1 && (
                          <div className="tz-quick-picks">
                            {activeInferredMeta.timezoneOptions.map((tz) => (
                              <button
                                key={tz}
                                type="button"
                                className={`tz-chip ${cageForm.timezone === tz ? 'active' : ''}`}
                                onClick={() =>
                                  setCageForm((prev) => ({
                                    ...prev,
                                    timezone: tz,
                                    regionAutoMatched: false
                                  }))
                                }
                              >
                                {tz}
                              </button>
                            ))}
                          </div>
                        )}
                    </div>

                    <div className="form-field">
                      <label className="form-sublabel">
                        语言 Locale / Accept-Language
                      </label>
                      <div className="locale-pair">
                        <input
                          type="text"
                          className="form-input locale-short mono-text"
                          data-testid="onboarding-locale-input"
                          value={cageForm.locale}
                          onChange={(e) => {
                            const nextLocale = e.target.value;
                            setCageForm((prev) => ({
                              ...prev,
                              locale: nextLocale,
                              acceptLanguage: nextLocale.trim()
                                ? buildAcceptLanguage(nextLocale)
                                : prev.acceptLanguage,
                              regionAutoMatched: false
                            }));
                          }}
                          placeholder="en-US"
                          required
                        />
                        <input
                          type="text"
                          className="form-input mono-text"
                          data-testid="onboarding-accept-language-input"
                          value={cageForm.acceptLanguage}
                          onChange={(e) =>
                            setCageForm((prev) => ({
                              ...prev,
                              acceptLanguage: e.target.value,
                              regionAutoMatched: false
                            }))
                          }
                          placeholder="en-US,en;q=0.9"
                          required
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {preflightResult && (
                  <div
                    className={`probe-banner ${preflightResult.ok ? 'ok' : 'blocked'}`}
                    data-testid="onboarding-preflight-banner"
                  >
                    {preflightResult.ok ? (
                      <>
                        <IconCheckCircle size={13} className="gc-tone-ok" />{' '}
                        <strong>锁区预检通过：</strong>出口国家{' '}
                        <code>{preflightResult.actualCountry}</code> 与目标国{' '}
                        <code>{preflightResult.expectedCountry}</code> 一致 · 出口 IP{' '}
                        <code>{preflightResult.exitIp}</code> · <IconZap size={11} />{' '}
                        {preflightResult.latencyMs?.toFixed(1)} ms
                      </>
                    ) : (
                      <>
                        <IconShieldAlert size={13} className="gc-tone-danger" />{' '}
                        <strong>锁区熔断拦截（{preflightResult.code}）：</strong>
                        {preflightResult.reason}
                      </>
                    )}
                  </div>
                )}

                {cageError &&
                  (isKeychainLockedErrorMessage(cageError) ? (
                    <div data-testid="onboarding-cage-error">
                      <KeychainLockedGuideCard errorMessage={cageError} />
                    </div>
                  ) : (
                    <div className="modal-error-banner" data-testid="onboarding-cage-error">
                      {cageError}
                    </div>
                  ))}

                <div className="onboarding-final-actions">
                  {!liveMode && (
                    <button
                      type="button"
                      className="btn-secondary"
                      data-testid="onboarding-demo-cages-btn"
                      disabled={isProxyBusy}
                      onClick={() => void handleStartWithDemoCages()}
                    >
                      <span className="gc-with-icon">
                        <IconSparkle size={12} />
                        <span>暂未准备代理？先体验离线演示笼子</span>
                      </span>
                    </button>
                  )}

                  <div className="onboarding-final-actions-right">
                    <button
                      type="button"
                      className="btn-secondary onboarding-test-cta-btn"
                      data-testid="onboarding-test-proxy-btn"
                      disabled={isProxyBusy}
                      onClick={() => void handleTestFirstCageProxy()}
                    >
                      {testingProxy ? (
                        <span className="gc-with-icon">
                          <IconSpinner size={12} />
                          <span>测速验区中…</span>
                        </span>
                      ) : (
                        <span className="gc-with-icon">
                          <IconZap size={12} />
                          <span>先测速 &amp; 验证出口国家</span>
                        </span>
                      )}
                    </button>

                    <button
                      type="submit"
                      className="btn-primary onboarding-cta-btn"
                      data-testid="onboarding-create-first-cage-btn"
                      disabled={isProxyBusy}
                    >
                      {submittingCage ? (
                        <span className="gc-with-icon">
                          <IconSpinner size={13} />
                          <span>正在校验出口并启动锁区笼子…</span>
                        </span>
                      ) : (
                        <span className="gc-with-icon">
                          <IconShield size={13} />
                          <span>创建首个锁区笼子</span>
                        </span>
                      )}
                    </button>
                  </div>
                </div>
              </form>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
