import React, { useMemo, useState } from 'react';
import {
  countryCodeToFlag,
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  inferRegionDefaultsFromCountry,
  REGION_PRESETS,
  type SupportedMockRegion
} from '../shared/regionPresets';
import {
  MOCK_INSPECT_URL,
  type CageProfileProxyDTO,
  PreflightResult,
  ProxyHopSource,
  ProxyNodeSummary,
  ProxyPoolSnapshot,
  ProxyProtocol,
  ProxyRoutingMode,
  RelayProxyProtocol
} from '../shared/types';
import {
  classifyNodeLatency,
  formatProtocolDisplay,
  formatShortProtocolCode,
  ProxyNodePoolPanel,
  stripLeadingFlagEmoji,
  type ProxyUiTab
} from './ProxyNodePoolPanel';

export const KEYCHAIN_UNLOCK_COMMAND =
  'security unlock-keychain ~/Library/Keychains/login.keychain-db';

export function isKeychainLockedErrorMessage(message: string | null | undefined): boolean {
  if (!message) {
    return false;
  }
  const lower = message.toLowerCase();
  return (
    lower.includes('-25308') ||
    message.includes('钥匙串当前处于锁定状态') ||
    message.includes('钥匙串当前处于已锁定') ||
    lower.includes('user interaction is not allowed') ||
    lower.includes('errsecinteractionnotallowed')
  );
}

function compactNodeDisplayName(rawName: string, maxChars = 14): string {
  const clean = stripLeadingFlagEmoji(rawName);
  if (clean.length <= maxChars) {
    return clean;
  }
  return `${clean.slice(0, Math.max(4, maxChars - 1))}…`;
}

export function formatSidebarProxyBadge(
  proxy: CageProfileProxyDTO,
  poolNodeMap?: ReadonlyMap<string, ProxyNodeSummary>
): string {
  const isPoolExit = proxy.exitSource === 'pool' && Boolean(proxy.exitNodeId);
  const isChain =
    proxy.mode === 'chain' &&
    Boolean((proxy.relaySource === 'pool' && proxy.relayNodeId) || proxy.relay);
  const isPoolRelay =
    isChain && proxy.relaySource === 'pool' && Boolean(proxy.relayNodeId);

  const liveExit =
    isPoolExit && proxy.exitNodeId ? poolNodeMap?.get(proxy.exitNodeId) : undefined;
  const liveRelay =
    isPoolRelay && proxy.relayNodeId ? poolNodeMap?.get(proxy.relayNodeId) : undefined;

  if (isChain) {
    if (isPoolExit || isPoolRelay) {
      const targetName = isPoolExit
        ? compactNodeDisplayName(liveExit?.name || proxy.exitNodeName || '', 13)
        : compactNodeDisplayName(liveRelay?.name || proxy.relayNodeName || '', 13);
      return targetName ? `CHAIN · ${targetName}` : 'CHAIN';
    }
    return `CHAIN · ${formatShortProtocolCode(proxy.protocol)}`;
  }

  if (isPoolExit) {
    const proto = formatShortProtocolCode(liveExit?.type || proxy.exitNodeProtocol);
    const cleanName = compactNodeDisplayName(liveExit?.name || proxy.exitNodeName || '', 13);
    return cleanName ? `${proto} · ${cleanName}` : proto;
  }

  return formatShortProtocolCode(proxy.protocol);
}

export function formatStatusbarTunnelLabel(
  proxy: CageProfileProxyDTO,
  poolNodeMap?: ReadonlyMap<string, ProxyNodeSummary>
): string {
  const isPoolExit = proxy.exitSource === 'pool' && Boolean(proxy.exitNodeId);
  const isChain =
    proxy.mode === 'chain' &&
    Boolean((proxy.relaySource === 'pool' && proxy.relayNodeId) || proxy.relay);
  const isPoolRelay =
    isChain && proxy.relaySource === 'pool' && Boolean(proxy.relayNodeId);

  const liveExit =
    isPoolExit && proxy.exitNodeId ? poolNodeMap?.get(proxy.exitNodeId) : undefined;
  const liveRelay =
    isPoolRelay && proxy.relayNodeId ? poolNodeMap?.get(proxy.relayNodeId) : undefined;

  if (isChain) {
    const relayPart = isPoolRelay
      ? compactNodeDisplayName(liveRelay?.name || proxy.relayNodeName || 'Pool', 12)
      : formatShortProtocolCode(proxy.relay?.protocol || 'socks5');
    const exitPart = isPoolExit
      ? compactNodeDisplayName(liveExit?.name || proxy.exitNodeName || 'Pool', 12)
      : formatShortProtocolCode(proxy.protocol);
    return `CHAIN · ${relayPart}→${exitPart}`;
  }

  if (isPoolExit) {
    const proto = formatShortProtocolCode(liveExit?.type || proxy.exitNodeProtocol);
    const cleanName = compactNodeDisplayName(liveExit?.name || proxy.exitNodeName || '', 14);
    return cleanName ? `${proto} · ${cleanName}` : proto;
  }

  return formatShortProtocolCode(proxy.protocol);
}

export interface KeychainLockedGuideCardProps {
  errorMessage: string;
}

export function KeychainLockedGuideCard({
  errorMessage
}: KeychainLockedGuideCardProps): React.JSX.Element {
  const [copied, setCopied] = useState<boolean>(false);

  const handleCopyCommand = async () => {
    try {
      await window.gulugulu.writeClipboardText(KEYCHAIN_UNLOCK_COMMAND);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      try {
        await navigator.clipboard.writeText(KEYCHAIN_UNLOCK_COMMAND);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2200);
      } catch {
        // Ignore fallback error
      }
    }
  };

  return (
    <div
      className="keychain-locked-guide-card"
      data-testid="modal-keychain-locked-card"
      role="alert"
    >
      <div className="keychain-guide-head">
        <span className="keychain-guide-title">
          🔐 macOS 登录钥匙串当前处于锁定状态（错误码 -25308）
        </span>
      </div>
      <p className="keychain-guide-desc">
        系统钥匙串拒绝后台写入代理密钥（Gulugulu 坚持密码零明文落盘）。请打开系统「钥匙串访问」解锁“登录（login）”钥匙串，或在终端执行下方命令解锁后重新点击保存：
      </p>
      <div className="keychain-cmd-row">
        <code
          className="keychain-cmd-code mono-text"
          data-testid="modal-keychain-unlock-cmd"
        >
          {KEYCHAIN_UNLOCK_COMMAND}
        </code>
        <button
          type="button"
          className="popover-chip-btn primary keychain-copy-btn"
          data-testid="modal-keychain-copy-cmd-btn"
          onClick={() => void handleCopyCommand()}
        >
          {copied ? '✓ 已复制命令' : '复制解锁命令'}
        </button>
      </div>
      <div className="keychain-raw-detail mono-text">{errorMessage}</div>
    </div>
  );
}

interface HopPoolNodeSelectorProps {
  nodes: ProxyNodeSummary[];
  selectedNodeId: string;
  savedNodeName?: string;
  savedNodeProtocol?: string;
  poolLoaded: boolean;
  excludeNodeId?: string;
  searchPlaceholder: string;
  searchTestId: string;
  selectTestId: string;
  summaryTestId: string;
  deletedWarningTestId: string;
  deletedWarningMessage: string;
  gotoImportTestId: string;
  gotoImportLabel: string;
  onSelectNode: (node: ProxyNodeSummary) => void;
  onGotoImportTab: () => void;
}

function HopPoolNodeSelector({
  nodes,
  selectedNodeId,
  savedNodeName,
  savedNodeProtocol,
  poolLoaded,
  excludeNodeId,
  searchPlaceholder,
  searchTestId,
  selectTestId,
  summaryTestId,
  deletedWarningTestId,
  deletedWarningMessage,
  gotoImportTestId,
  gotoImportLabel,
  onSelectNode,
  onGotoImportTab
}: HopPoolNodeSelectorProps): React.JSX.Element {
  const [filterText, setFilterText] = useState<string>('');

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );

  const isDeletedStaleNode = Boolean(
    poolLoaded && selectedNodeId && !selectedNode
  );

  const candidateNodes = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return nodes.filter((n) => {
      if (excludeNodeId && n.id === excludeNodeId && n.id !== selectedNodeId) {
        return false;
      }
      if (!q) {
        return true;
      }
      const haystack = `${n.name} ${n.sourceName} ${n.type} ${n.countryCodeHint ?? ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [nodes, excludeNodeId, selectedNodeId, filterText]);

  return (
    <div className="hop-pool-selector">
      {isDeletedStaleNode && (
        <div
          className="hop-deleted-node-warning"
          data-testid={deletedWarningTestId}
          role="alert"
        >
          <span>
            ⚠️ {deletedWarningMessage}
            {savedNodeName
              ? `（原记录：${savedNodeName}${
                  savedNodeProtocol ? ` · ${formatProtocolDisplay(savedNodeProtocol)}` : ''
                }）`
              : ''}
          </span>
        </div>
      )}

      {nodes.length === 0 ? (
        <div className="hop-pool-empty-bar">
          <span>当前节点池暂无已导入节点，请先从本机客户端或订阅链接导入。</span>
          <button
            type="button"
            className="popover-chip-btn primary"
            data-testid={gotoImportTestId}
            onClick={onGotoImportTab}
          >
            {gotoImportLabel}
          </button>
        </div>
      ) : (
        <>
          {selectedNode && (
            <div className="hop-selected-summary" data-testid={summaryTestId}>
              <div className="hop-selected-left">
                <span className="pool-node-flag">
                  {countryCodeToFlag(selectedNode.countryCodeHint)}
                </span>
                <span className="hop-selected-name">
                  {stripLeadingFlagEmoji(selectedNode.name)}
                </span>
                <span className="hop-selected-meta">
                  {selectedNode.sourceName} ·{' '}
                  <span className="mono-text">
                    {formatProtocolDisplay(selectedNode.type)}
                  </span>
                </span>
              </div>
              <div className="hop-selected-right">
                <span
                  className={`pool-latency-pill tier-${
                    classifyNodeLatency(selectedNode).tier
                  } mono-text`}
                >
                  {classifyNodeLatency(selectedNode).label}
                </span>
                <button
                  type="button"
                  className="popover-chip-btn"
                  data-testid={gotoImportTestId}
                  onClick={onGotoImportTab}
                >
                  {gotoImportLabel}
                </button>
              </div>
            </div>
          )}

          <div className="hop-pool-picker-row">
            <input
              type="text"
              className="form-input hop-pool-search-input"
              data-testid={searchTestId}
              placeholder={searchPlaceholder}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                }
              }}
            />

            <select
              className="form-select hop-pool-select"
              data-testid={selectTestId}
              value={selectedNode ? selectedNode.id : ''}
              onChange={(e) => {
                const hit = nodes.find((n) => n.id === e.target.value);
                if (hit) {
                  onSelectNode(hit);
                }
              }}
            >
              <option value="" disabled>
                {candidateNodes.length === 0
                  ? '无匹配节点（请修改搜索词）'
                  : `从节点池选择节点（共 ${candidateNodes.length} 项）…`}
              </option>
              {candidateNodes.map((n) => {
                const flag = countryCodeToFlag(n.countryCodeHint);
                const clean = stripLeadingFlagEmoji(n.name);
                const proto = formatProtocolDisplay(n.type);
                const lat = classifyNodeLatency(n);
                return (
                  <option key={n.id} value={n.id}>
                    {flag} {clean} · {proto} ({n.sourceName}
                    {lat.tier !== 'untested' ? ` · ${lat.label}` : ''})
                  </option>
                );
              })}
            </select>

            {!selectedNode && (
              <button
                type="button"
                className="popover-chip-btn"
                data-testid={gotoImportTestId}
                onClick={onGotoImportTab}
              >
                {gotoImportLabel}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export interface ProxyFormFields {
  proxyUiTab: ProxyUiTab;
  proxyMode: ProxyRoutingMode;
  exitSource: ProxyHopSource;
  exitNodeId: string;
  exitNodeName: string;
  exitNodeProtocol: string;
  relaySource: ProxyHopSource;
  relayNodeId: string;
  relayNodeName: string;
  relayNodeProtocol: string;
  relayProtocol: RelayProxyProtocol;
  relayHost: string;
  relayPort: string;
  relayUsername: string;
  relayPassword: string;
  hasSavedRelayKeychainPassword: boolean;
  clearSavedRelayPassword: boolean;
  protocol: ProxyProtocol;
  mockRegion: SupportedMockRegion;
  host: string;
  port: string;
  username: string;
  password: string;
  hasSavedKeychainPassword: boolean;
  clearSavedPassword: boolean;
  countryCode: string;
  startUrl: string;
}

export interface ProxyConfigSectionProps {
  form: ProxyFormFields;
  liveMode: boolean;
  pool: ProxyPoolSnapshot;
  poolLoaded: boolean;
  modalTesting: boolean;
  modalSaving: boolean;
  modalProbeResult: PreflightResult | null;
  onPoolChange: (next: ProxyPoolSnapshot) => void;
  onPatchForm: (patch: Partial<ProxyFormFields>) => void;
  onSelectPoolSingleExit: (node: ProxyNodeSummary) => void;
  onSetPoolChainRelay: (node: ProxyNodeSummary) => void;
  onSetPoolChainExit: (node: ProxyNodeSummary) => void;
  onAutoDetect: () => void;
}

export function ProxyConfigSection({
  form,
  liveMode,
  pool,
  poolLoaded,
  modalTesting,
  modalSaving,
  modalProbeResult,
  onPoolChange,
  onPatchForm,
  onSelectPoolSingleExit,
  onSetPoolChainRelay,
  onSetPoolChainExit,
  onAutoDetect
}: ProxyConfigSectionProps): React.JSX.Element {
  const poolNodeMap = useMemo(
    () => new Map(pool.nodes.map((n) => [n.id, n])),
    [pool.nodes]
  );

  const selectedExitNode = form.exitNodeId
    ? poolNodeMap.get(form.exitNodeId) ?? null
    : null;
  const selectedRelayNode = form.relayNodeId
    ? poolNodeMap.get(form.relayNodeId) ?? null
    : null;

  const handleSwitchUiTab = (targetTab: ProxyUiTab) => {
    if (form.proxyUiTab === targetTab) {
      return;
    }
    if (targetTab === 'import') {
      onPatchForm({
        proxyUiTab: 'import',
        proxyMode: 'single'
      });
      return;
    }
    if (targetTab === 'single') {
      onPatchForm({
        proxyUiTab: 'single',
        proxyMode: 'single'
      });
      return;
    }
    // targetTab === 'chain'
    let nextProtocol = form.protocol;
    let nextStartUrl = form.startUrl;
    if (nextProtocol === 'mock') {
      nextProtocol = 'socks5';
      if (nextStartUrl.toLowerCase().includes('whoami.cage.test')) {
        nextStartUrl = DEFAULT_NURTURE_START_URL;
      }
    }
    onPatchForm({
      proxyUiTab: 'chain',
      proxyMode: 'chain',
      protocol: nextProtocol,
      startUrl: nextStartUrl
    });
  };

  // Build crisp topology preview nodes for Single & all 4 Chain combinations
  const renderExitPreviewToken = (): string => {
    if (form.exitSource === 'pool') {
      if (selectedExitNode) {
        const flag = countryCodeToFlag(selectedExitNode.countryCodeHint);
        const clean = stripLeadingFlagEmoji(selectedExitNode.name);
        const proto = formatProtocolDisplay(selectedExitNode.type);
        return form.proxyMode === 'chain'
          ? `[${flag} ${clean} (${proto})]`
          : `[${flag} ${clean} · ${proto}]`;
      }
      if (form.exitNodeName) {
        const proto = formatProtocolDisplay(form.exitNodeProtocol);
        return `[⚠️ ${stripLeadingFlagEmoji(form.exitNodeName)} (${proto})]`;
      }
      return '[请从节点池选择出口]';
    }

    if (form.proxyMode === 'single' && form.protocol === 'mock') {
      return `[mock://${form.mockRegion}]`;
    }

    const exitProto = (form.protocol === 'mock' ? 'socks5' : form.protocol).toUpperCase();
    const detectedFlag =
      modalProbeResult?.ok && modalProbeResult.actualCountry
        ? `${countryCodeToFlag(modalProbeResult.actualCountry)} `
        : '';
    const hostLabel = form.host.trim() || (form.proxyMode === 'chain' ? 'exit' : '出口主机');
    const portLabel = form.port.trim() || (form.proxyMode === 'chain' ? 'port' : '端口');
    return `[${detectedFlag}${hostLabel}:${portLabel} (${exitProto})]`;
  };

  const renderRelayPreviewToken = (): string => {
    if (form.relaySource === 'pool') {
      if (selectedRelayNode) {
        const flag = countryCodeToFlag(selectedRelayNode.countryCodeHint);
        const clean = stripLeadingFlagEmoji(selectedRelayNode.name);
        const proto = formatProtocolDisplay(selectedRelayNode.type);
        return `[${flag} ${clean} (${proto})]`;
      }
      if (form.relayNodeName) {
        const proto = formatProtocolDisplay(form.relayNodeProtocol);
        return `[⚠️ ${stripLeadingFlagEmoji(form.relayNodeName)} (${proto})]`;
      }
      return '[请选择中转节点]';
    }
    const relayHostLabel = form.relayHost.trim() || 'relay';
    const relayPortLabel = form.relayPort.trim() || 'port';
    return `[${relayHostLabel}:${relayPortLabel} (${form.relayProtocol.toUpperCase()})]`;
  };

  return (
    <div className="form-section proxy-box" data-testid="modal-step-proxy">
      <div className="proxy-box-header">
        <div className="wizard-title-stack">
          <label className="form-label">2. 上游代理配置</label>
          <span className="wizard-section-hint">
            支持本机客户端一键导入、单节点直绑与「机场节点中转 × 静态住宅出口」自由混搭
          </span>
        </div>

        <div
          className="proxy-mode-segmented"
          role="tablist"
          aria-label="代理配置模式"
          data-testid="modal-proxy-mode-toggle"
        >
          <button
            type="button"
            role="tab"
            aria-selected={form.proxyUiTab === 'import'}
            data-testid="modal-proxy-mode-import"
            className={`proxy-mode-seg-item ${
              form.proxyUiTab === 'import' ? 'active' : ''
            }`}
            onClick={() => handleSwitchUiTab('import')}
          >
            订阅导入
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={form.proxyUiTab === 'single'}
            data-testid="modal-proxy-mode-single"
            className={`proxy-mode-seg-item ${
              form.proxyUiTab === 'single' ? 'active' : ''
            }`}
            onClick={() => handleSwitchUiTab('single')}
          >
            单节点
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={form.proxyUiTab === 'chain'}
            data-testid="modal-proxy-mode-chain"
            className={`proxy-mode-seg-item ${
              form.proxyUiTab === 'chain' ? 'active' : ''
            }`}
            onClick={() => handleSwitchUiTab('chain')}
          >
            链式代理
          </button>
        </div>
      </div>

      {/* =====================================================================
          Tab 1: 订阅导入 (Client Auto-Scanner + Sources + Node Pool Browser)
         ===================================================================== */}
      {form.proxyUiTab === 'import' && (
        <ProxyNodePoolPanel
          mode="picker"
          pool={pool}
          onPoolChange={onPoolChange}
          selectedExitNodeId={
            form.exitSource === 'pool' ? form.exitNodeId : undefined
          }
          selectedRelayNodeId={
            form.proxyMode === 'chain' && form.relaySource === 'pool'
              ? form.relayNodeId
              : undefined
          }
          onSelectAsSingleExit={onSelectPoolSingleExit}
          onSetAsChainRelay={onSetPoolChainRelay}
          onSetAsChainExit={onSetPoolChainExit}
        />
      )}

      {/* =====================================================================
          Tab 2: 单节点 (Manual SOCKS5/HTTP | Pick from Node Pool)
         ===================================================================== */}
      {form.proxyUiTab === 'single' && (
        <div className="single-hop-block" data-testid="modal-exit-hop">
          <div className="hop-source-bar">
            <span className="hop-source-caption">出口节点来源</span>
            <div
              className="theme-segmented"
              role="radiogroup"
              aria-label="单节点出口来源"
              data-testid="modal-single-source-toggle"
            >
              <button
                type="button"
                role="radio"
                aria-checked={form.exitSource === 'manual'}
                data-testid="modal-single-source-manual"
                className={`theme-seg-option ${
                  form.exitSource === 'manual' ? 'active' : ''
                }`}
                onClick={() => onPatchForm({ exitSource: 'manual' })}
              >
                手动填写 (SOCKS5 / HTTP)
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={form.exitSource === 'pool'}
                data-testid="modal-single-source-pool"
                className={`theme-seg-option ${
                  form.exitSource === 'pool' ? 'active' : ''
                }`}
                onClick={() => {
                  if (!form.exitNodeId && pool.nodes.length > 0) {
                    const first = pool.nodes[0];
                    onSelectPoolSingleExit(first);
                    onPatchForm({ proxyUiTab: 'single', exitSource: 'pool' });
                  } else {
                    onPatchForm({ exitSource: 'pool' });
                  }
                }}
              >
                从节点池选择 ({pool.totalNodes})
              </button>
            </div>
          </div>

          {form.exitSource === 'pool' ? (
            <HopPoolNodeSelector
              nodes={pool.nodes}
              selectedNodeId={form.exitNodeId}
              savedNodeName={form.exitNodeName}
              savedNodeProtocol={form.exitNodeProtocol}
              poolLoaded={poolLoaded}
              searchPlaceholder="快速筛选已导入节点…"
              searchTestId="modal-single-pool-search"
              selectTestId="modal-single-pool-select"
              summaryTestId="modal-single-pool-summary"
              deletedWarningTestId="modal-deleted-exit-node-warning"
              deletedWarningMessage="原节点已从节点池移除，请重新选择或改用手动填写"
              gotoImportTestId="modal-single-goto-import-btn"
              gotoImportLabel="从节点池更换节点"
              onSelectNode={(node) => {
                onSelectPoolSingleExit(node);
                onPatchForm({ proxyUiTab: 'single', exitSource: 'pool' });
              }}
              onGotoImportTab={() => handleSwitchUiTab('import')}
            />
          ) : (
            <>
              <div className="form-row-proxy">
                <div className="form-field proto-col">
                  <label className="form-sublabel">协议</label>
                  <select
                    className="form-select"
                    data-testid="modal-exit-protocol"
                    value={form.protocol}
                    onChange={(e) => {
                      const nextProto = e.target.value as ProxyProtocol;
                      const presetDefaultUrl =
                        getRegionPreset(form.countryCode)?.defaultStartUrl ||
                        DEFAULT_NURTURE_START_URL;
                      let nextStartUrl = form.startUrl;
                      if (
                        nextProto !== 'mock' &&
                        form.startUrl.toLowerCase().includes('whoami.cage.test')
                      ) {
                        nextStartUrl = presetDefaultUrl;
                      } else if (
                        nextProto === 'mock' &&
                        (!form.startUrl || form.startUrl === presetDefaultUrl)
                      ) {
                        nextStartUrl = MOCK_INSPECT_URL;
                      }
                      onPatchForm({
                        protocol: nextProto,
                        startUrl: nextStartUrl
                      });
                    }}
                  >
                    <option value="socks5">SOCKS5</option>
                    <option value="http">HTTP</option>
                    {!liveMode && <option value="mock">离线演示 Mock</option>}
                  </select>
                </div>

                {form.protocol === 'mock' ? (
                  <div className="form-field host-col">
                    <label className="form-sublabel">
                      内置离线演示出口（支持自动探测国家与精确 IANA 时区）
                    </label>
                    <select
                      className="form-select"
                      data-testid="modal-mock-region"
                      value={form.mockRegion}
                      onChange={(e) =>
                        onPatchForm({
                          mockRegion: e.target.value as SupportedMockRegion
                        })
                      }
                    >
                      {REGION_PRESETS.map((p) => {
                        const code = p.countryCode.toLowerCase();
                        return (
                          <option key={code} value={code}>
                            {p.flag} mock://{code} · {p.countryNameZh} (
                            {p.expectedMockIp ?? 'Mock'})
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
                        data-testid="modal-exit-host"
                        value={form.host}
                        onChange={(e) => onPatchForm({ host: e.target.value })}
                        placeholder="如 isp.proxy.example.com 或出口 IP"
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
                        data-testid="modal-exit-port"
                        value={form.port}
                        onChange={(e) => onPatchForm({ port: e.target.value })}
                        placeholder="1080"
                        required
                      />
                    </div>
                  </>
                )}
              </div>

              {form.protocol !== 'mock' && (
                <div className="form-row-2col">
                  <div className="form-field">
                    <label className="form-sublabel">出口用户名（可选）</label>
                    <input
                      type="text"
                      className="form-input"
                      data-testid="modal-exit-username"
                      value={form.username}
                      onChange={(e) => onPatchForm({ username: e.target.value })}
                      placeholder="留空表示免密代理"
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-sublabel">
                      出口密码（🔐 macOS Keychain 加密托管）
                    </label>
                    <input
                      type="password"
                      className="form-input"
                      data-testid="modal-exit-password"
                      value={form.password}
                      disabled={form.clearSavedPassword}
                      onChange={(e) => onPatchForm({ password: e.target.value })}
                      placeholder={
                        form.hasSavedKeychainPassword
                          ? '🔐 已托管于 macOS Keychain（留空保持原密码）'
                          : '输入出口密码（永不写入 profiles.json）'
                      }
                    />
                    {form.hasSavedKeychainPassword && (
                      <label className="clear-pw-check">
                        <input
                          type="checkbox"
                          checked={form.clearSavedPassword}
                          onChange={(e) =>
                            onPatchForm({
                              clearSavedPassword: e.target.checked,
                              password: e.target.checked ? '' : form.password
                            })
                          }
                        />
                        <span>从 macOS Keychain 清除已保存密码</span>
                      </label>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* =====================================================================
          Tab 3: 链式代理 (Hop 1 Relay [Pool|Manual] -> Hop 2 Exit [Pool|Manual])
         ===================================================================== */}
      {form.proxyUiTab === 'chain' && (
        <>
          <div className="chain-hop-block" data-testid="modal-relay-hop">
            <div className="chain-hop-header">
              <div className="chain-hop-title-group">
                <span className="chain-hop-title">
                  ① 中转节点（Relay，机场节点或前置加速代理）
                </span>
                <span className="chain-hop-meta mono-text">第 1 跳</span>
              </div>

              <div
                className="theme-segmented"
                role="radiogroup"
                aria-label="第 1 跳中转来源"
                data-testid="modal-relay-source-toggle"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={form.relaySource === 'pool'}
                  data-testid="modal-relay-source-pool"
                  className={`theme-seg-option ${
                    form.relaySource === 'pool' ? 'active' : ''
                  }`}
                  onClick={() => {
                    if (!form.relayNodeId && pool.nodes.length > 0) {
                      const candidate =
                        pool.nodes.find((n) => n.id !== form.exitNodeId) ??
                        pool.nodes[0];
                      onPatchForm({
                        relaySource: 'pool',
                        relayNodeId: candidate.id,
                        relayNodeName: candidate.name,
                        relayNodeProtocol: candidate.type
                      });
                    } else {
                      onPatchForm({ relaySource: 'pool' });
                    }
                  }}
                >
                  节点池
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={form.relaySource === 'manual'}
                  data-testid="modal-relay-source-manual"
                  className={`theme-seg-option ${
                    form.relaySource === 'manual' ? 'active' : ''
                  }`}
                  onClick={() => onPatchForm({ relaySource: 'manual' })}
                >
                  手动填写
                </button>
              </div>
            </div>

            {form.relaySource === 'pool' ? (
              <HopPoolNodeSelector
                nodes={pool.nodes}
                selectedNodeId={form.relayNodeId}
                savedNodeName={form.relayNodeName}
                savedNodeProtocol={form.relayNodeProtocol}
                poolLoaded={poolLoaded}
                excludeNodeId={
                  form.exitSource === 'pool' ? form.exitNodeId : undefined
                }
                searchPlaceholder="筛选中转节点 (HK / VLESS)"
                searchTestId="modal-relay-pool-search"
                selectTestId="modal-relay-pool-select"
                summaryTestId="modal-relay-pool-summary"
                deletedWarningTestId="modal-deleted-relay-node-warning"
                deletedWarningMessage="原中转节点已从节点池移除，请重新选择或改用手动填写"
                gotoImportTestId="modal-relay-goto-import-btn"
                gotoImportLabel="去订阅导入挑选"
                onSelectNode={(node) =>
                  onPatchForm({
                    relaySource: 'pool',
                    relayNodeId: node.id,
                    relayNodeName: node.name,
                    relayNodeProtocol: node.type
                  })
                }
                onGotoImportTab={() => handleSwitchUiTab('import')}
              />
            ) : (
              <>
                <div className="form-row-proxy">
                  <div className="form-field proto-col">
                    <label className="form-sublabel">协议</label>
                    <select
                      className="form-select"
                      data-testid="modal-relay-protocol"
                      value={form.relayProtocol}
                      onChange={(e) =>
                        onPatchForm({
                          relayProtocol: e.target.value as RelayProxyProtocol
                        })
                      }
                    >
                      <option value="socks5">SOCKS5</option>
                      <option value="http">HTTP</option>
                    </select>
                  </div>
                  <div className="form-field host-col">
                    <label className="form-sublabel">中转主机 / IP</label>
                    <input
                      type="text"
                      className="form-input"
                      data-testid="modal-relay-host"
                      value={form.relayHost}
                      onChange={(e) => onPatchForm({ relayHost: e.target.value })}
                      placeholder="127.0.0.1 或 relay.example.com"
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
                      data-testid="modal-relay-port"
                      value={form.relayPort}
                      onChange={(e) => onPatchForm({ relayPort: e.target.value })}
                      placeholder="7890"
                      required
                    />
                  </div>
                </div>

                <div className="form-row-2col">
                  <div className="form-field">
                    <label className="form-sublabel">中转用户名（可选）</label>
                    <input
                      type="text"
                      className="form-input"
                      data-testid="modal-relay-username"
                      value={form.relayUsername}
                      onChange={(e) =>
                        onPatchForm({ relayUsername: e.target.value })
                      }
                      placeholder="本机免密中转留空即可"
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-sublabel">
                      中转密码（🔐 独立 Keychain 托管）
                    </label>
                    <input
                      type="password"
                      className="form-input"
                      data-testid="modal-relay-password"
                      value={form.relayPassword}
                      disabled={form.clearSavedRelayPassword}
                      onChange={(e) =>
                        onPatchForm({ relayPassword: e.target.value })
                      }
                      placeholder={
                        form.hasSavedRelayKeychainPassword
                          ? '🔐 已托管于 Keychain（留空保持原密码）'
                          : '免密留空，有密仅写 Keychain'
                      }
                    />
                    {form.hasSavedRelayKeychainPassword && (
                      <label className="clear-pw-check">
                        <input
                          type="checkbox"
                          checked={form.clearSavedRelayPassword}
                          onChange={(e) =>
                            onPatchForm({
                              clearSavedRelayPassword: e.target.checked,
                              relayPassword: e.target.checked
                                ? ''
                                : form.relayPassword
                            })
                          }
                        />
                        <span>清除已保存的中转密码</span>
                      </label>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="chain-hop-connector" aria-hidden="true">
            <span>↓ 经第 1 跳加密隧道拨号至最终出口</span>
          </div>

          <div className="chain-hop-block" data-testid="modal-exit-hop">
            <div className="chain-hop-header">
              <div className="chain-hop-title-group">
                <span className="chain-hop-title">
                  ② 最终出口（Exit，静态住宅 ISP 或目标国落点）
                </span>
                <span className="chain-hop-meta mono-text">第 2 跳 · 锁区落点</span>
              </div>

              <div
                className="theme-segmented"
                role="radiogroup"
                aria-label="第 2 跳出口来源"
                data-testid="modal-exit-source-toggle"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={form.exitSource === 'pool'}
                  data-testid="modal-exit-source-pool"
                  className={`theme-seg-option ${
                    form.exitSource === 'pool' ? 'active' : ''
                  }`}
                  onClick={() => {
                    if (!form.exitNodeId && pool.nodes.length > 0) {
                      const candidate =
                        pool.nodes.find((n) => n.id !== form.relayNodeId) ??
                        pool.nodes[0];
                      onPatchForm({
                        exitSource: 'pool',
                        exitNodeId: candidate.id,
                        exitNodeName: candidate.name,
                        exitNodeProtocol: candidate.type
                      });
                    } else {
                      onPatchForm({ exitSource: 'pool' });
                    }
                  }}
                >
                  节点池
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={form.exitSource === 'manual'}
                  data-testid="modal-exit-source-manual"
                  className={`theme-seg-option ${
                    form.exitSource === 'manual' ? 'active' : ''
                  }`}
                  onClick={() => onPatchForm({ exitSource: 'manual' })}
                >
                  手动填写
                </button>
              </div>
            </div>

            {form.exitSource === 'pool' ? (
              <HopPoolNodeSelector
                nodes={pool.nodes}
                selectedNodeId={form.exitNodeId}
                savedNodeName={form.exitNodeName}
                savedNodeProtocol={form.exitNodeProtocol}
                poolLoaded={poolLoaded}
                excludeNodeId={
                  form.relaySource === 'pool' ? form.relayNodeId : undefined
                }
                searchPlaceholder="筛选出口节点 (IN / 住宅)"
                searchTestId="modal-exit-pool-search"
                selectTestId="modal-exit-pool-select"
                summaryTestId="modal-exit-pool-summary"
                deletedWarningTestId="modal-deleted-exit-node-warning"
                deletedWarningMessage="原节点已从节点池移除，请重新选择或改用手动填写"
                gotoImportTestId="modal-exit-goto-import-btn"
                gotoImportLabel="去订阅导入挑选"
                onSelectNode={(node) =>
                  onPatchForm({
                    exitSource: 'pool',
                    exitNodeId: node.id,
                    exitNodeName: node.name,
                    exitNodeProtocol: node.type
                  })
                }
                onGotoImportTab={() => handleSwitchUiTab('import')}
              />
            ) : (
              <>
                <div className="form-row-proxy">
                  <div className="form-field proto-col">
                    <label className="form-sublabel">协议</label>
                    <select
                      className="form-select"
                      data-testid="modal-exit-protocol"
                      value={form.protocol === 'mock' ? 'socks5' : form.protocol}
                      onChange={(e) =>
                        onPatchForm({
                          protocol: e.target.value as ProxyProtocol
                        })
                      }
                    >
                      <option value="socks5">SOCKS5</option>
                      <option value="http">HTTP</option>
                    </select>
                  </div>

                  <div className="form-field host-col">
                    <label className="form-sublabel">住宅出口主机 / IP</label>
                    <input
                      type="text"
                      className="form-input"
                      data-testid="modal-exit-host"
                      value={form.host}
                      onChange={(e) => onPatchForm({ host: e.target.value })}
                      placeholder="如 isp.proxy.example.com 或出口 IP"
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
                      data-testid="modal-exit-port"
                      value={form.port}
                      onChange={(e) => onPatchForm({ port: e.target.value })}
                      placeholder="1080"
                      required
                    />
                  </div>
                </div>

                <div className="form-row-2col">
                  <div className="form-field">
                    <label className="form-sublabel">出口用户名（可选）</label>
                    <input
                      type="text"
                      className="form-input"
                      data-testid="modal-exit-username"
                      value={form.username}
                      onChange={(e) => onPatchForm({ username: e.target.value })}
                      placeholder="留空表示免密代理"
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-sublabel">
                      出口密码（🔐 macOS Keychain 加密托管）
                    </label>
                    <input
                      type="password"
                      className="form-input"
                      data-testid="modal-exit-password"
                      value={form.password}
                      disabled={form.clearSavedPassword}
                      onChange={(e) => onPatchForm({ password: e.target.value })}
                      placeholder={
                        form.hasSavedKeychainPassword
                          ? '🔐 已托管于 macOS Keychain（留空保持原密码）'
                          : '输入出口密码（永不写入 profiles.json）'
                      }
                    />
                    {form.hasSavedKeychainPassword && (
                      <label className="clear-pw-check">
                        <input
                          type="checkbox"
                          checked={form.clearSavedPassword}
                          onChange={(e) =>
                            onPatchForm({
                              clearSavedPassword: e.target.checked,
                              password: e.target.checked ? '' : form.password
                            })
                          }
                        />
                        <span>从 macOS Keychain 清除已保存密码</span>
                      </label>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      )}

      {/* =====================================================================
          Real-time Route Topology Preview & Auto-Match Trigger
         ===================================================================== */}
      <div className="topology-action-bar">
        <div
          className="topology-preview mono-text"
          data-testid="modal-topology-preview"
        >
          {form.proxyMode === 'chain' ? (
            <>
              <span className="topo-node">Cage</span>
              <span className="topo-arrow">→</span>
              <span className="topo-node">{renderRelayPreviewToken()}</span>
              <span className="topo-arrow">→</span>
              <span className="topo-node topo-node-exit">
                {renderExitPreviewToken()}
              </span>
              <span className="topo-arrow">→</span>
              <span className="topo-node">目标网站</span>
            </>
          ) : (
            <>
              <span className="topo-node">Cage</span>
              <span className="topo-arrow">→</span>
              <span className="topo-node topo-node-exit">
                {renderExitPreviewToken()}
              </span>
              <span className="topo-arrow">→</span>
              <span className="topo-node">目标网站</span>
            </>
          )}
        </div>

        <button
          type="button"
          className="btn-auto-probe"
          data-testid="modal-auto-probe-btn"
          disabled={modalTesting || modalSaving}
          onClick={onAutoDetect}
        >
          {modalTesting
            ? '🔄 正在探测节点与时区…'
            : '⚡ 检测节点并自动匹配地区与时区'}
        </button>
      </div>

      {modalProbeResult && (
        <div
          className={`probe-banner ${modalProbeResult.ok ? 'ok' : 'blocked'}`}
          data-testid="modal-probe-result"
        >
          {modalProbeResult.ok ? (
            <>
              ✅ <strong>节点连通正常：</strong>出口 IP{' '}
              <code>{modalProbeResult.exitIp}</code> ·{' '}
              {countryCodeToFlag(modalProbeResult.actualCountry)}{' '}
              <code>{modalProbeResult.actualCountry}</code>
              {modalProbeResult.city ? ` (${modalProbeResult.city})` : ''} · 时区{' '}
              <code>
                {modalProbeResult.timezone ||
                  inferRegionDefaultsFromCountry(
                    modalProbeResult.actualCountry ?? 'US'
                  ).timezone}
              </code>{' '}
              · {modalProbeResult.org || modalProbeResult.asn || 'Verified'} · ⚡{' '}
              {modalProbeResult.latencyMs?.toFixed(1)} ms
            </>
          ) : (
            <>
              🚨 <strong>节点检测未通过（{modalProbeResult.code}）：</strong>
              {modalProbeResult.reason}
            </>
          )}
        </div>
      )}
    </div>
  );
}
