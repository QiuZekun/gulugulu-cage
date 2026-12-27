import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  countryCodeToFlag,
  inferRegionDefaultsFromCountry
} from '../shared/regionPresets';
import type {
  DiscoveredProxyConfig,
  ProxyNodeSummary,
  ProxyPoolSnapshot
} from '../shared/types';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCross,
  IconGlobe,
  IconRefresh,
  IconTrash,
  IconZap
} from './Icons';

export type ProxyUiTab = 'import' | 'single' | 'chain';

const SHORT_COUNTRY_NAMES_ZH: Readonly<Record<string, string>> = {
  IN: '印度',
  US: '美国',
  JP: '日本',
  HK: '香港',
  MO: '澳门',
  TW: '台湾',
  SG: '新加坡',
  GB: '英国',
  KR: '韩国',
  DE: '德国',
  TR: '土耳其',
  CA: '加拿大',
  AU: '澳大利亚',
  FR: '法国',
  NL: '荷兰',
  MY: '马来西亚',
  TH: '泰国',
  VN: '越南',
  PH: '菲律宾',
  ID: '印尼',
  BR: '巴西',
  RU: '俄罗斯',
  CH: '瑞士',
  SE: '瑞典',
  AE: '阿联酋'
};

export function getShortCountryNameZh(countryCode: string | null | undefined): string {
  const clean = (countryCode ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(clean)) {
    return '其他';
  }
  const direct = SHORT_COUNTRY_NAMES_ZH[clean];
  if (direct) {
    return direct;
  }
  const inferred = inferRegionDefaultsFromCountry(clean).countryNameZh;
  return inferred.replace(/^中国/, '') || clean;
}

export function formatProtocolDisplay(rawType?: string | null): string {
  const lower = (rawType ?? '').trim().toLowerCase();
  switch (lower) {
    case 'vless':
      return 'VLESS';
    case 'vmess':
      return 'VMess';
    case 'trojan':
      return 'Trojan';
    case 'ss':
    case 'shadowsocks':
      return 'SS';
    case 'hysteria2':
    case 'hy2':
    case 'hysteria':
      return 'Hy2';
    case 'tuic':
      return 'TUIC';
    case 'wireguard':
    case 'wg':
      return 'WireGuard';
    case 'socks5':
    case 'socks5h':
      return 'SOCKS5';
    case 'http':
    case 'https':
      return 'HTTP';
    case 'mock':
      return 'MOCK';
    default:
      return lower ? lower.toUpperCase() : 'PROXY';
  }
}

export function formatShortProtocolCode(rawType?: string | null): string {
  const lower = (rawType ?? '').trim().toLowerCase();
  switch (lower) {
    case 'vless':
      return 'VLESS';
    case 'vmess':
      return 'VMESS';
    case 'trojan':
      return 'TROJAN';
    case 'ss':
    case 'shadowsocks':
      return 'SS';
    case 'hysteria2':
    case 'hy2':
    case 'hysteria':
      return 'HY2';
    case 'tuic':
      return 'TUIC';
    case 'wireguard':
    case 'wg':
      return 'WG';
    case 'socks5':
    case 'socks5h':
      return 'SOCKS5';
    case 'http':
    case 'https':
      return 'HTTP';
    case 'mock':
      return 'MOCK';
    default:
      return lower ? lower.toUpperCase() : 'PROXY';
  }
}

export function stripLeadingFlagEmoji(name: string): string {
  const trimmed = (name ?? '').trim();
  const stripped = trimmed.replace(/^(?:[\u{1F1E6}-\u{1F1FF}]{2}\s*)+/u, '').trim();
  return stripped || trimmed;
}

export type LatencyTier = 'fast' | 'medium' | 'slow' | 'timeout' | 'untested';

export function classifyNodeLatency(
  node: Pick<ProxyNodeSummary, 'latencyMs' | 'lastTestedAt'>
): { tier: LatencyTier; label: string } {
  if (
    typeof node.latencyMs === 'number' &&
    Number.isFinite(node.latencyMs) &&
    node.latencyMs >= 0
  ) {
    const ms = Math.max(1, Math.round(node.latencyMs));
    if (ms < 150) {
      return { tier: 'fast', label: `${ms} ms` };
    }
    if (ms <= 400) {
      return { tier: 'medium', label: `${ms} ms` };
    }
    return { tier: 'slow', label: `${ms} ms` };
  }
  if (node.lastTestedAt) {
    return { tier: 'timeout', label: '超时' };
  }
  return { tier: 'untested', label: '未测速' };
}

type AddSourceTab = 'url' | 'file' | 'links';

export interface ProxyNodePoolPanelProps {
  mode: 'picker' | 'standalone';
  pool: ProxyPoolSnapshot;
  onPoolChange: (next: ProxyPoolSnapshot) => void;
  selectedExitNodeId?: string;
  selectedRelayNodeId?: string;
  onSelectAsSingleExit?: (node: ProxyNodeSummary) => void;
  onSetAsChainRelay?: (node: ProxyNodeSummary) => void;
  onSetAsChainExit?: (node: ProxyNodeSummary) => void;
  onCreateCageWithNode?: (node: ProxyNodeSummary) => void;
}

export function ProxyNodePoolPanel({
  mode,
  pool,
  onPoolChange,
  selectedExitNodeId,
  selectedRelayNodeId,
  onSelectAsSingleExit,
  onSetAsChainRelay,
  onSetAsChainExit,
  onCreateCageWithNode
}: ProxyNodePoolPanelProps): React.JSX.Element {
  const [scannerExpanded, setScannerExpanded] = useState<boolean>(() => pool.totalNodes === 0);
  const userToggledScannerRef = useRef<boolean>(false);

  const [scanning, setScanning] = useState<boolean>(false);
  const [scanSessionId, setScanSessionId] = useState<string>('');
  const [discoveredConfigs, setDiscoveredConfigs] = useState<DiscoveredProxyConfig[]>([]);
  const [importingConfigId, setImportingConfigId] = useState<string | null>(null);

  const [addSourceOpen, setAddSourceOpen] = useState<boolean>(false);
  const [addSourceTab, setAddSourceTab] = useState<AddSourceTab>('url');
  const [subUrlInput, setSubUrlInput] = useState<string>('');
  const [subNameInput, setSubNameInput] = useState<string>('');
  const [fileNameInput, setFileNameInput] = useState<string>('');
  const [linksNameInput, setLinksNameInput] = useState<string>('');
  const [linksTextInput, setLinksTextInput] = useState<string>('');
  const [sourceSubmitting, setSourceSubmitting] = useState<boolean>(false);

  const [refreshingSourceId, setRefreshingSourceId] = useState<string | null>(null);
  const [confirmDeleteSourceId, setConfirmDeleteSourceId] = useState<string | null>(null);
  const [deletingSourceId, setDeletingSourceId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');
  const [countryFilter, setCountryFilter] = useState<string>('ALL');

  const [batchTesting, setBatchTesting] = useState<boolean>(false);
  const [testingSingleNodeId, setTestingSingleNodeId] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    kind: 'ok' | 'warn' | 'err';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!userToggledScannerRef.current) {
      setScannerExpanded(pool.totalNodes === 0);
    }
  }, [pool.totalNodes]);

  const runClientScan = useCallback(async () => {
    setScanning(true);
    try {
      const res = await window.gulugulu.proxyPoolScanClients();
      setScanSessionId(res.sessionHandleId);
      setDiscoveredConfigs(res.configs);
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    void runClientScan();
  }, [runClientScan]);

  // Keep sourceFilter valid if a filtered source was deleted
  useEffect(() => {
    if (
      sourceFilter !== 'ALL' &&
      !pool.sources.some((s) => s.id === sourceFilter)
    ) {
      setSourceFilter('ALL');
    }
  }, [pool.sources, sourceFilter]);

  const handleImportDiscovered = async (cfg: DiscoveredProxyConfig) => {
    if (cfg.error || cfg.nodeCount <= 0 || importingConfigId) {
      return;
    }
    setFeedbackBanner(null);
    setImportingConfigId(cfg.id);
    try {
      const res = await window.gulugulu.proxyPoolImportDiscovered({
        sessionHandleId: cfg.sessionHandleId || scanSessionId || undefined,
        configId: cfg.id
      });
      onPoolChange(res.pool);
      setFeedbackBanner({
        kind: res.warning ? 'warn' : 'ok',
        text: res.warning
          ? `已从「${cfg.client} · ${cfg.name}」导入 ${res.importedCount} 个节点（${res.warning}）`
          : `已从「${cfg.client} · ${cfg.name}」导入 ${res.importedCount} 个节点`
      });
      if (!userToggledScannerRef.current && res.pool.totalNodes > 0) {
        setScannerExpanded(false);
      }
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setImportingConfigId(null);
    }
  };

  const handleImportUrl = async () => {
    const cleanUrl = subUrlInput.trim();
    if (!cleanUrl || sourceSubmitting) {
      return;
    }
    setFeedbackBanner(null);
    setSourceSubmitting(true);
    try {
      const res = await window.gulugulu.proxyPoolImportUrl({
        url: cleanUrl,
        name: subNameInput.trim() || undefined
      });
      onPoolChange(res.pool);
      setSubUrlInput('');
      setSubNameInput('');
      setAddSourceOpen(false);
      setFeedbackBanner({
        kind: res.warning ? 'warn' : 'ok',
        text: `订阅导入成功：共新增/更新 ${res.importedCount} 个节点${
          res.skippedCount > 0 ? `（已过滤 ${res.skippedCount} 个受限项）` : ''
        }`
      });
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setSourceSubmitting(false);
    }
  };

  const handleImportLocalFile = async () => {
    if (sourceSubmitting) {
      return;
    }
    setFeedbackBanner(null);
    setSourceSubmitting(true);
    try {
      const res = await window.gulugulu.proxyPoolImportFile({
        name: fileNameInput.trim() || undefined
      });
      if (res.canceled) {
        return;
      }
      onPoolChange(res.pool);
      setFileNameInput('');
      setAddSourceOpen(false);
      setFeedbackBanner({
        kind: res.warning ? 'warn' : 'ok',
        text: `配置文件导入成功：共提取 ${res.importedCount} 个节点`
      });
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setSourceSubmitting(false);
    }
  };

  const handleImportShareLinks = async () => {
    const cleanContent = linksTextInput.trim();
    if (!cleanContent || sourceSubmitting) {
      return;
    }
    setFeedbackBanner(null);
    setSourceSubmitting(true);
    try {
      const res = await window.gulugulu.proxyPoolImportLinks({
        content: cleanContent,
        name: linksNameInput.trim() || undefined
      });
      onPoolChange(res.pool);
      setLinksTextInput('');
      setLinksNameInput('');
      setAddSourceOpen(false);
      setFeedbackBanner({
        kind: res.warning ? 'warn' : 'ok',
        text: `分享链接解析成功：共导入 ${res.importedCount} 个节点`
      });
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setSourceSubmitting(false);
    }
  };

  const handleRefreshSource = async (sourceId: string, sourceName: string) => {
    if (refreshingSourceId) {
      return;
    }
    setFeedbackBanner(null);
    setRefreshingSourceId(sourceId);
    try {
      const res = await window.gulugulu.proxyPoolRefreshSource(sourceId);
      onPoolChange(res.pool);
      setFeedbackBanner({
        kind: 'ok',
        text: `已刷新「${sourceName}」：当前共 ${res.importedCount} 个可用节点`
      });
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setRefreshingSourceId(null);
    }
  };

  const handleConfirmDeleteSource = async (sourceId: string, sourceName: string) => {
    if (deletingSourceId) {
      return;
    }
    setFeedbackBanner(null);
    setDeletingSourceId(sourceId);
    try {
      const res = await window.gulugulu.proxyPoolDeleteSource(sourceId);
      onPoolChange(res.pool);
      setConfirmDeleteSourceId(null);
      setFeedbackBanner({
        kind: 'ok',
        text: `已移除来源「${sourceName}」（共清理 ${res.removedNodeCount} 个节点）`
      });
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setDeletingSourceId(null);
    }
  };

  const sourceFilteredNodes = useMemo(() => {
    if (sourceFilter === 'ALL') {
      return pool.nodes;
    }
    return pool.nodes.filter((n) => n.sourceId === sourceFilter);
  }, [pool.nodes, sourceFilter]);

  const countryGroups = useMemo(() => {
    const counts = new Map<string, number>();
    let otherCount = 0;
    for (const node of sourceFilteredNodes) {
      const code = (node.countryCodeHint ?? '').trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(code)) {
        counts.set(code, (counts.get(code) ?? 0) + 1);
      } else {
        otherCount += 1;
      }
    }
    const sorted = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([code, count]) => ({
        code,
        flag: countryCodeToFlag(code),
        label: getShortCountryNameZh(code),
        count
      }));
    return { sorted, otherCount };
  }, [sourceFilteredNodes]);

  useEffect(() => {
    if (countryFilter === 'ALL') {
      return;
    }
    if (countryFilter === 'OTHER') {
      if (countryGroups.otherCount === 0) {
        setCountryFilter('ALL');
      }
      return;
    }
    if (!countryGroups.sorted.some((g) => g.code === countryFilter)) {
      setCountryFilter('ALL');
    }
  }, [countryFilter, countryGroups]);

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sourceFilteredNodes.filter((node) => {
      const code = (node.countryCodeHint ?? '').trim().toUpperCase();
      if (countryFilter === 'OTHER') {
        if (/^[A-Z]{2}$/.test(code)) {
          return false;
        }
      } else if (countryFilter !== 'ALL') {
        if (code !== countryFilter) {
          return false;
        }
      }

      if (!q) {
        return true;
      }
      const countryZh = code ? getShortCountryNameZh(code).toLowerCase() : '';
      const protoDisp = formatProtocolDisplay(node.type).toLowerCase();
      const haystack = [
        node.name,
        node.sourceName,
        node.clientName ?? '',
        node.type,
        protoDisp,
        code,
        countryZh,
        node.serverMasked
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [sourceFilteredNodes, countryFilter, searchQuery]);

  const handleBatchLatencyTest = async () => {
    if (batchTesting || filteredNodes.length === 0) {
      return;
    }
    setFeedbackBanner(null);
    setBatchTesting(true);
    const targetIds = filteredNodes.map((n) => n.id);
    try {
      const res = await window.gulugulu.proxyPoolTestLatency({
        nodeIds: targetIds
      });
      onPoolChange(res.pool);
      const okCount = res.results.filter((r) => r.ok && r.latencyMs !== null).length;
      setFeedbackBanner({
        kind: okCount > 0 ? 'ok' : 'warn',
        text: `批量测速完成：${okCount} / ${res.results.length} 个节点连通可用`
      });
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBatchTesting(false);
    }
  };

  const handleSingleNodeLatencyTest = async (
    e: React.MouseEvent,
    node: ProxyNodeSummary
  ) => {
    e.stopPropagation();
    if (batchTesting || testingSingleNodeId) {
      return;
    }
    setTestingSingleNodeId(node.id);
    try {
      const res = await window.gulugulu.proxyPoolTestLatency({
        nodeIds: [node.id]
      });
      onPoolChange(res.pool);
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setTestingSingleNodeId(null);
    }
  };

  const importableClientCount = discoveredConfigs.filter(
    (c) => !c.error && c.nodeCount > 0
  ).length;

  return (
    <div
      className={`proxy-pool-panel mode-${mode}`}
      data-testid={`proxy-pool-panel-${mode}`}
    >
      {/* =====================================================================
          Block A: One-Click Read-Only Local Proxy Client Scanner
         ===================================================================== */}
      <div
        className={`pool-scanner-block ${scannerExpanded ? 'expanded' : 'collapsed'}`}
        data-testid="pool-client-scanner-section"
      >
        <div className="pool-scanner-header">
          <button
            type="button"
            className="pool-scanner-disclosure"
            data-testid="pool-scanner-toggle-btn"
            aria-expanded={scannerExpanded}
            onClick={() => {
              userToggledScannerRef.current = true;
              setScannerExpanded((prev) => !prev);
            }}
          >
            <span className="pool-scanner-title">从本机代理软件一键导入</span>
            <span className="pool-scanner-summary">
              {scanning
                ? '正在检测…'
                : discoveredConfigs.length > 0
                  ? `检测到 ${discoveredConfigs.length} 份配置${
                      importableClientCount > 0 ? `（${importableClientCount} 份可直接导入）` : ''
                    }`
                  : '未检测到已知客户端目录'}
            </span>
            <span className="pool-disclosure-chevron">
              {scannerExpanded ? <IconChevronDown size={9} /> : <IconChevronRight size={9} />}
            </span>
          </button>

          <button
            type="button"
            className="popover-chip-btn"
            data-testid="pool-scan-clients-btn"
            disabled={scanning}
            onClick={() => {
              userToggledScannerRef.current = true;
              setScannerExpanded(true);
              void runClientScan();
            }}
          >
            <IconRefresh size={11.5} />
            <span>{scanning ? '检测中…' : '重新检测'}</span>
          </button>
        </div>

        {scannerExpanded && (
          <div className="pool-scanner-body">
            {discoveredConfigs.length === 0 ? (
              <div className="pool-scanner-empty" data-testid="pool-discovered-empty">
                {scanning
                  ? '正在只读扫描 Clash Verge Rev / ClashX / Clash Party / FlClash / Surge 配置目录…'
                  : '未在本机标准目录发现可导入的客户端配置，可使用下方「+ 添加来源」导入订阅链接、YAML/Surge 文件或分享链接。'}
              </div>
            ) : (
              <div className="pool-discovered-list" data-testid="pool-discovered-list">
                {discoveredConfigs.map((cfg) => {
                  const isError = Boolean(cfg.error) || cfg.nodeCount <= 0;
                  const isImporting = importingConfigId === cfg.id;
                  const isAlreadyImported =
                    !isError &&
                    pool.sources.some(
                      (s) =>
                        s.kind === 'client' &&
                        (s.name === `${cfg.client} · ${cfg.name}` || s.name === cfg.name)
                    );
                  const configTitle = cfg.current
                    ? cfg.name.includes('当前生效')
                      ? `${cfg.client} · ${cfg.name}`
                      : `${cfg.client} · 当前生效配置 (${cfg.name})`
                    : `${cfg.client} · ${cfg.name}`;

                  return (
                    <div
                      key={cfg.id}
                      className={`pool-discovered-row ${isError ? 'is-disabled' : ''}`}
                      data-testid={`pool-discovered-item-${cfg.id}`}
                      data-client-name={cfg.client}
                    >
                      <div className="pool-discovered-meta">
                        <div className="pool-discovered-name-row">
                          <span className="pool-discovered-title">{configTitle}</span>
                          {!isError && (
                            <span className="pool-discovered-count mono-text">
                              可导入 {cfg.nodeCount} 个节点
                            </span>
                          )}
                        </div>
                        {cfg.error ? (
                          <div
                            className="pool-discovered-err"
                            data-testid={`pool-discovered-error-${cfg.id}`}
                          >
                            {cfg.error}
                          </div>
                        ) : (
                          <div className="pool-discovered-sub">
                            <span>
                              {cfg.refreshable
                                ? '保留订阅链接，可手动更新'
                                : '本地静态节点配置'}
                            </span>
                            {cfg.warning && (
                              <span className="pool-discovered-warn"> · {cfg.warning}</span>
                            )}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        className={`popover-chip-btn pool-import-btn ${
                          isAlreadyImported ? 'is-imported' : ''
                        }`}
                        data-testid={`pool-import-client-${cfg.id}`}
                        disabled={isError || importingConfigId !== null}
                        onClick={() => void handleImportDiscovered(cfg)}
                      >
                        {isImporting
                          ? '导入中…'
                          : isError
                            ? '暂不可导入'
                            : isAlreadyImported
                              ? '已导入 · 更新'
                              : '导入此配置'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="pool-readonly-note">
              只读提取节点并由 Gulugulu 内置受控 <code>mihomo</code>{' '}
              独立连接，原软件的配置、分流规则与本地端口不受任何影响。
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          Block B: + Add Source & Imported Sources Management
         ===================================================================== */}
      <div className="pool-sources-block" data-testid="pool-sources-section">
        <div className="pool-sources-bar">
          <div className="pool-sources-list-wrap" data-testid="pool-imported-sources-list">
            <span className="pool-sources-label">
              已导入来源 ({pool.sources.length})
            </span>
            {pool.sources.length === 0 ? (
              <span className="pool-sources-none">尚未导入任何订阅或客户端来源</span>
            ) : (
              <div className="pool-source-tags">
                {pool.sources.map((src) => {
                  const isRefreshing = refreshingSourceId === src.id;
                  const isConfirmingDelete = confirmDeleteSourceId === src.id;
                  const isDeleting = deletingSourceId === src.id;

                  return (
                    <div
                      key={src.id}
                      className={`pool-source-pill ${isConfirmingDelete ? 'confirming' : ''}`}
                      data-testid={`pool-source-item-${src.id}`}
                    >
                      <span className="pool-source-name" title={src.name}>
                        {src.name}
                      </span>
                      <span className="pool-source-count mono-text">{src.nodeCount}</span>

                      {isConfirmingDelete ? (
                        <div className="pool-source-confirm-inline">
                          <button
                            type="button"
                            className="pool-source-mini-btn danger-solid"
                            data-testid={`pool-confirm-delete-source-${src.id}`}
                            disabled={isDeleting}
                            onClick={() => void handleConfirmDeleteSource(src.id, src.name)}
                            title="确认删除此来源及其全部节点"
                          >
                            <IconCheck size={10.5} />
                            <span>确认</span>
                          </button>
                          <button
                            type="button"
                            className="pool-source-mini-btn"
                            data-testid={`pool-cancel-delete-source-${src.id}`}
                            disabled={isDeleting}
                            onClick={() => setConfirmDeleteSourceId(null)}
                            title="取消删除"
                          >
                            <IconCross size={10.5} />
                          </button>
                        </div>
                      ) : (
                        <div className="pool-source-actions">
                          {src.refreshable && (
                            <button
                              type="button"
                              className="pool-source-mini-btn"
                              data-testid={`pool-refresh-source-${src.id}`}
                              disabled={isRefreshing}
                              onClick={() => void handleRefreshSource(src.id, src.name)}
                              title="拉取最新远程订阅并更新节点列表"
                              aria-label={`刷新来源 ${src.name}`}
                            >
                              <IconRefresh size={11} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="pool-source-mini-btn danger"
                            data-testid={`pool-delete-source-${src.id}`}
                            onClick={() => setConfirmDeleteSourceId(src.id)}
                            title="删除此来源"
                            aria-label={`删除来源 ${src.name}`}
                          >
                            <IconTrash size={11} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            className={`popover-chip-btn ${addSourceOpen ? 'active' : ''}`}
            data-testid="pool-add-source-btn"
            onClick={() => setAddSourceOpen((prev) => !prev)}
          >
            {addSourceOpen ? '收起添加' : '+ 添加来源'}
          </button>
        </div>

        {addSourceOpen && (
          <div className="pool-add-drawer" data-testid="pool-add-source-drawer">
            <div className="pool-add-drawer-head">
              <div className="theme-segmented" role="tablist" aria-label="添加节点来源方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={addSourceTab === 'url'}
                  data-testid="pool-add-tab-url"
                  className={`theme-seg-option ${addSourceTab === 'url' ? 'active' : ''}`}
                  onClick={() => setAddSourceTab('url')}
                >
                  订阅链接 URL
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={addSourceTab === 'file'}
                  data-testid="pool-add-tab-file"
                  className={`theme-seg-option ${addSourceTab === 'file' ? 'active' : ''}`}
                  onClick={() => setAddSourceTab('file')}
                >
                  本地 YAML / Surge 文件
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={addSourceTab === 'links'}
                  data-testid="pool-add-tab-links"
                  className={`theme-seg-option ${addSourceTab === 'links' ? 'active' : ''}`}
                  onClick={() => setAddSourceTab('links')}
                >
                  粘贴分享链接
                </button>
              </div>
            </div>

            {addSourceTab === 'url' && (
              <div
                className="pool-add-form-row"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleImportUrl();
                  }
                }}
              >
                <input
                  type="text"
                  className="form-input pool-name-opt-input"
                  data-testid="pool-import-url-name"
                  placeholder="备注名（可选，如 主力机场）"
                  value={subNameInput}
                  onChange={(e) => setSubNameInput(e.target.value)}
                />
                <input
                  type="url"
                  className="form-input pool-url-main-input mono-text"
                  data-testid="pool-import-url-input"
                  placeholder="https://sub.example.com/api/v1/client/subscribe?token=..."
                  value={subUrlInput}
                  onChange={(e) => setSubUrlInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-primary small"
                  data-testid="pool-import-url-submit"
                  disabled={!subUrlInput.trim() || sourceSubmitting}
                  onClick={() => void handleImportUrl()}
                >
                  {sourceSubmitting ? '拉取中…' : '拉取订阅'}
                </button>
              </div>
            )}

            {addSourceTab === 'file' && (
              <div className="pool-add-form-row">
                <input
                  type="text"
                  className="form-input pool-name-opt-input"
                  data-testid="pool-import-file-name"
                  placeholder="来源名称（可选，留空按文件名）"
                  value={fileNameInput}
                  onChange={(e) => setFileNameInput(e.target.value)}
                />
                <span className="pool-file-hint">
                  支持 Clash / Mihomo <code>.yaml</code> 与 Surge <code>.conf</code>，自动剔除危险路径与回环项
                </span>
                <button
                  type="button"
                  className="btn-primary small"
                  data-testid="pool-import-file-btn"
                  disabled={sourceSubmitting}
                  onClick={() => void handleImportLocalFile()}
                >
                  {sourceSubmitting ? '解析中…' : '选择本地文件…'}
                </button>
              </div>
            )}

            {addSourceTab === 'links' && (
              <div className="pool-add-links-col">
                <div className="pool-add-links-top">
                  <input
                    type="text"
                    className="form-input pool-name-opt-input"
                    data-testid="pool-import-links-name"
                    placeholder="来源名称（可选，如 自建节点组）"
                    value={linksNameInput}
                    onChange={(e) => setLinksNameInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-primary small"
                    data-testid="pool-import-links-submit"
                    disabled={!linksTextInput.trim() || sourceSubmitting}
                    onClick={() => void handleImportShareLinks()}
                  >
                    {sourceSubmitting ? '解析中…' : '解析并导入'}
                  </button>
                </div>
                <textarea
                  className="form-input pool-links-textarea mono-text"
                  data-testid="pool-import-links-textarea"
                  rows={3}
                  placeholder="粘贴一行或多行分享链接（支持 Base64 订阅内容及 vless:// vmess:// trojan:// ss:// hy2:// tuic://）"
                  value={linksTextInput}
                  onChange={(e) => setLinksTextInput(e.target.value)}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {feedbackBanner && (
        <div
          className={`pool-feedback-bar ${feedbackBanner.kind}`}
          data-testid="pool-feedback-banner"
        >
          <span>{feedbackBanner.text}</span>
          <button
            type="button"
            className="pool-feedback-close"
            onClick={() => setFeedbackBanner(null)}
            aria-label="关闭提示"
          >
            <IconCross size={11} />
          </button>
        </div>
      )}

      {/* =====================================================================
          Block C: Node Pool Browser (Search + Source Filter + Speed Test + Flags)
         ===================================================================== */}
      <div className="pool-browser-block" data-testid="pool-browser-section">
        <div className="pool-browser-toolbar">
          <div className="pool-search-box">
            <input
              type="text"
              className="form-input pool-search-input"
              data-testid="pool-search-input"
              placeholder="搜索节点名、来源、国家或协议（如 VLESS / HK / 印度）"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="pool-search-clear-btn"
                data-testid="pool-search-clear-btn"
                onClick={() => setSearchQuery('')}
                aria-label="清空搜索"
              >
                <IconCross size={11} />
              </button>
            )}
          </div>

          <select
            className="form-select pool-source-select"
            data-testid="pool-source-filter"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            aria-label="按来源筛选节点"
          >
            <option value="ALL">全部来源 ({pool.totalNodes})</option>
            {pool.sources.map((src) => (
              <option key={src.id} value={src.id}>
                {src.name} ({src.nodeCount})
              </option>
            ))}
          </select>

          <button
            type="button"
            className="popover-chip-btn pool-speedtest-btn"
            data-testid="pool-batch-latency-btn"
            disabled={batchTesting || filteredNodes.length === 0}
            onClick={() => void handleBatchLatencyTest()}
            title="拉起受控单实例 mihomo 并发测试当前列表节点真实统一延迟"
          >
            <span className="gc-with-icon">
              <IconZap size={12} />
              <span>{batchTesting ? '测速中…' : '批量测速'}</span>
            </span>
          </button>
        </div>

        {sourceFilteredNodes.length > 0 && (
          <div
            className="pool-country-capsules"
            role="tablist"
            aria-label="按国家或地区筛选节点"
            data-testid="pool-country-capsules"
          >
            <button
              type="button"
              role="tab"
              aria-selected={countryFilter === 'ALL'}
              data-testid="pool-country-ALL"
              className={`pool-country-chip ${countryFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setCountryFilter('ALL')}
            >
              <span>全部</span>
              <span className="pool-country-count mono-text">
                {sourceFilteredNodes.length}
              </span>
            </button>

            {countryGroups.sorted.map((grp) => (
              <button
                key={grp.code}
                type="button"
                role="tab"
                aria-selected={countryFilter === grp.code}
                data-testid={`pool-country-${grp.code}`}
                className={`pool-country-chip ${
                  countryFilter === grp.code ? 'active' : ''
                }`}
                onClick={() => setCountryFilter(grp.code)}
              >
                <span>{grp.flag}</span>
                <span>{grp.label}</span>
                <span className="pool-country-count mono-text">{grp.count}</span>
              </button>
            ))}

            {countryGroups.otherCount > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={countryFilter === 'OTHER'}
                data-testid="pool-country-OTHER"
                className={`pool-country-chip ${countryFilter === 'OTHER' ? 'active' : ''}`}
                onClick={() => setCountryFilter('OTHER')}
              >
                <span>
                  <IconGlobe size={12} />
                </span>
                <span>其他</span>
                <span className="pool-country-count mono-text">
                  {countryGroups.otherCount}
                </span>
              </button>
            )}
          </div>
        )}

        <div className="pool-node-list" data-testid="pool-node-list">
          {pool.nodes.length === 0 ? (
            <div className="pool-node-empty" data-testid="pool-node-empty">
              节点池为空。在上方一键导入本机 Clash Verge / ClashX / Surge 配置，或点击「+ 添加来源」导入订阅后，即可在此直接点选节点或组合成「机场中转 × 静态住宅出口」链式代理。
            </div>
          ) : filteredNodes.length === 0 ? (
            <div className="pool-node-empty" data-testid="pool-node-no-match">
              未找到匹配的代理节点，请调整搜索词或国家筛选条件。
            </div>
          ) : (
            filteredNodes.map((node) => {
              const isSelectedExit = selectedExitNodeId === node.id;
              const isSelectedRelay = selectedRelayNodeId === node.id;
              const flag = countryCodeToFlag(node.countryCodeHint);
              const cleanName = stripLeadingFlagEmoji(node.name);
              const protoBadge = formatProtocolDisplay(node.type);
              const lat = classifyNodeLatency(node);
              const isTestingThis = testingSingleNodeId === node.id;

              return (
                <div
                  key={node.id}
                  role={mode === 'picker' ? 'option' : undefined}
                  aria-selected={mode === 'picker' ? isSelectedExit : undefined}
                  tabIndex={0}
                  data-testid={`pool-node-item-${node.id}`}
                  data-node-country={node.countryCodeHint ?? 'OTHER'}
                  data-node-proto={node.type}
                  className={`pool-node-row ${isSelectedExit ? 'selected' : ''} ${
                    mode === 'picker' ? 'interactive' : ''
                  }`}
                  onClick={() => {
                    if (mode === 'picker') {
                      onSelectAsSingleExit?.(node);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (mode === 'picker' && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      onSelectAsSingleExit?.(node);
                    }
                  }}
                >
                  <span className="pool-node-flag" aria-hidden="true">
                    {flag}
                  </span>

                  <div className="pool-node-main">
                    <div className="pool-node-title-row">
                      <span className="pool-node-title" title={node.name}>
                        {cleanName}
                      </span>
                      {isSelectedExit && (
                        <span className="pool-role-note exit">当前出口</span>
                      )}
                      {isSelectedRelay && (
                        <span className="pool-role-note relay">当前中转</span>
                      )}
                    </div>
                    <div className="pool-node-meta">
                      <span>{node.sourceName}</span>
                      <span>·</span>
                      <span className="pool-proto-text mono-text">{protoBadge}</span>
                      <span>·</span>
                      <span className="mono-text">
                        {node.serverMasked}:{node.port}
                      </span>
                    </div>
                  </div>

                  <div
                    className="pool-node-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {mode === 'picker' && (
                      <div className="pool-node-quick-actions">
                        <button
                          type="button"
                          className="pool-hop-quick-btn"
                          data-testid={`pool-node-set-relay-${node.id}`}
                          onClick={() => onSetAsChainRelay?.(node)}
                          title="切换到「链式代理」并将此节点填入第 1 跳中转（Relay）"
                        >
                          设为中转
                        </button>
                        <button
                          type="button"
                          className="pool-hop-quick-btn"
                          data-testid={`pool-node-set-exit-${node.id}`}
                          onClick={() => onSetAsChainExit?.(node)}
                          title="切换到「链式代理」并将此节点填入第 2 跳出口（Exit）"
                        >
                          设为出口
                        </button>
                      </div>
                    )}

                    {mode === 'standalone' && onCreateCageWithNode && (
                      <div className="pool-node-quick-actions">
                        <button
                          type="button"
                          className="pool-hop-quick-btn"
                          data-testid={`pool-node-create-cage-${node.id}`}
                          onClick={() => onCreateCageWithNode(node)}
                          title="以此节点作为出口新建 Google 锁区笼子"
                        >
                          新建笼子
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      className={`pool-latency-pill tier-${lat.tier} mono-text`}
                      data-testid={`pool-node-latency-${node.id}`}
                      disabled={batchTesting || isTestingThis}
                      onClick={(e) => void handleSingleNodeLatencyTest(e, node)}
                      title="点击单测此节点真实延迟"
                    >
                      {isTestingThis ? '测速…' : lat.label}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export interface ProxyPoolManagerModalProps {
  open: boolean;
  pool: ProxyPoolSnapshot;
  onPoolChange: (next: ProxyPoolSnapshot) => void;
  onClose: () => void;
  onCreateCageWithNode?: (node: ProxyNodeSummary) => void;
}

export function ProxyPoolManagerModal({
  open,
  pool,
  onPoolChange,
  onClose,
  onCreateCageWithNode
}: ProxyPoolManagerModalProps): React.JSX.Element | null {
  if (!open) {
    return null;
  }

  return (
    <div
      className="modal-overlay"
      data-testid="proxy-pool-manager-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="modal-panel wizard-modal-panel pool-manager-modal-panel">
        <div className="modal-header">
          <div>
            <h3>订阅与节点池管理</h3>
            <div className="wizard-section-hint">
              已导入 {pool.sources.length} 个来源 · 共 {pool.totalNodes} 个节点（敏感凭证独立{' '}
              <code>0600</code> 托管，IPC 零明文）
            </div>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            data-testid="close-proxy-pool-modal-btn"
            onClick={onClose}
            aria-label="关闭订阅与节点池管理弹窗"
          >
            <IconCross size={11} />
          </button>
        </div>

        <div className="modal-body">
          <ProxyNodePoolPanel
            mode="standalone"
            pool={pool}
            onPoolChange={onPoolChange}
            onCreateCageWithNode={onCreateCageWithNode}
          />

          <div className="modal-footer">
            <div className="wizard-section-hint">
              节点可供任意笼子作为「单节点出口」或「链式代理第 1 跳中转 / 第 2 跳出口」独立绑定
            </div>
            <div className="modal-footer-right">
              <button
                type="button"
                className="btn-secondary"
                data-testid="done-proxy-pool-modal-btn"
                onClick={onClose}
              >
                完成
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
