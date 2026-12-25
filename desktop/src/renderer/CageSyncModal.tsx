import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CageId,
  CageSyncImportFilePreview,
  CageSyncItemSummary,
  CageSyncStatusKind,
  CageSyncStatusSnapshot,
  WorkbenchStateSnapshot
} from '../shared/types';
import {
  IconCloud,
  IconCross,
  IconPackage
} from './Icons';

export interface CageSyncModalProps {
  open: boolean;
  focusCageId: CageId | null;
  initialStatus: CageSyncStatusSnapshot | null;
  onClose: () => void;
  onSyncStatusChange: (next: CageSyncStatusSnapshot) => void;
  onWorkbenchStateRestored: (nextState: WorkbenchStateSnapshot) => void;
}

const STATUS_LABELS: Record<CageSyncStatusKind, string> = {
  synced: '已同步',
  local_newer: '本地较新',
  cloud_newer: '云端较新',
  cloud_only: '仅在云端',
  conflict: '存在冲突'
};

function formatSyncTimestamp(iso: string | null): string {
  if (!iso) {
    return '暂无记录';
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return iso;
  }
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatSnapshotBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return '0 KB';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function CageSyncModal({
  open,
  focusCageId,
  initialStatus,
  onClose,
  onSyncStatusChange,
  onWorkbenchStateRestored
}: CageSyncModalProps): React.JSX.Element | null {
  const [status, setStatus] = useState<CageSyncStatusSnapshot | null>(initialStatus);
  const [loadingStatus, setLoadingStatus] = useState<boolean>(false);
  const [passphraseInput, setPassphraseInput] = useState<string>('');
  const [rememberPassphrase, setRememberPassphrase] = useState<boolean>(
    initialStatus?.rememberPassphraseInKeychain ?? true
  );
  const [includeProxySecrets, setIncludeProxySecrets] = useState<boolean>(
    initialStatus?.includeProxySecretsDefault ?? true
  );
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [activeConflictMap, setActiveConflictMap] = useState<
    Record<CageId, CageSyncItemSummary>
  >({});
  const [offlinePreview, setOfflinePreview] = useState<CageSyncImportFilePreview | null>(
    null
  );
  const [confirmOfflineOverwrite, setConfirmOfflineOverwrite] = useState<boolean>(false);

  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const onSyncStatusChangeRef = useRef(onSyncStatusChange);
  onSyncStatusChangeRef.current = onSyncStatusChange;

  const applyNewStatus = useCallback((next: CageSyncStatusSnapshot) => {
    setStatus(next);
    setRememberPassphrase(next.rememberPassphraseInKeychain);
    setIncludeProxySecrets(next.includeProxySecretsDefault);
    onSyncStatusChangeRef.current(next);
  }, []);

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const snap = await window.gulugulu.syncGetStatus();
      applyNewStatus(snap);
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setLoadingStatus(false);
    }
  }, [applyNewStatus]);

  useEffect(() => {
    if (!open) {
      return;
    }
    setBannerMessage(null);
    setOfflinePreview(null);
    setConfirmOfflineOverwrite(false);
    void refreshStatus();
  }, [open, refreshStatus]);

  useEffect(() => {
    if (!open || !focusCageId) {
      return;
    }
    const targetEl = rowRefs.current[focusCageId];
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [open, focusCageId, status?.items.length]);

  if (!open) {
    return null;
  }

  const handlePickCustomDirectory = async () => {
    setBannerMessage(null);
    setBusyActionKey('pick-dir');
    try {
      const picked = await window.gulugulu.syncPickDirectory();
      if (picked) {
        applyNewStatus(picked.status);
        setBannerMessage({
          tone: 'ok',
          text: `同步目录已切换至：${picked.directoryPath}`
        });
      }
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleResetToICloudDefault = async () => {
    setBannerMessage(null);
    setBusyActionKey('reset-dir');
    try {
      const next = await window.gulugulu.syncUpdateSettings({ syncMode: 'icloud' });
      applyNewStatus(next);
      setBannerMessage({
        tone: 'ok',
        text: '已恢复默认 iCloud Drive 同步目录'
      });
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleSavePassphraseExplicitly = async () => {
    if (!passphraseInput) {
      return;
    }
    setBannerMessage(null);
    setBusyActionKey('save-passphrase');
    try {
      const next = await window.gulugulu.syncUpdateSettings({
        passphrase: passphraseInput,
        rememberPassphraseInKeychain: true
      });
      setPassphraseInput('');
      applyNewStatus(next);
      setBannerMessage({
        tone: 'ok',
        text: '同步口令已安全加密保存至本机 macOS Keychain'
      });
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleClearSavedPassphrase = async () => {
    setBannerMessage(null);
    setBusyActionKey('clear-passphrase');
    try {
      const next = await window.gulugulu.syncUpdateSettings({
        clearSavedPassphrase: true
      });
      applyNewStatus(next);
      setBannerMessage({
        tone: 'ok',
        text: '已从本机 Keychain 移除已保存的同步口令'
      });
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleToggleRememberPassphrase = async (checked: boolean) => {
    setRememberPassphrase(checked);
    try {
      const next = await window.gulugulu.syncUpdateSettings({
        rememberPassphraseInKeychain: checked
      });
      applyNewStatus(next);
    } catch {
      // Keep local toggle responsive
    }
  };

  const handleToggleIncludeProxySecrets = async (checked: boolean) => {
    setIncludeProxySecrets(checked);
    try {
      const next = await window.gulugulu.syncUpdateSettings({
        includeProxySecretsDefault: checked
      });
      applyNewStatus(next);
    } catch {
      // Keep local toggle responsive
    }
  };

  const handlePushCage = async (cageId: CageId, forceOverwriteConflict = false) => {
    setBannerMessage(null);
    setBusyActionKey(`push:${cageId}`);
    try {
      const res = await window.gulugulu.syncPushCage({
        cageId,
        ...(passphraseInput ? { passphrase: passphraseInput } : {}),
        rememberPassphrase,
        includeProxySecrets,
        forceOverwriteConflict
      });
      applyNewStatus(res.status);

      if (!res.ok && res.conflict && res.conflictItem) {
        setActiveConflictMap((prev) => ({
          ...prev,
          [cageId]: res.conflictItem!
        }));
        setBannerMessage({
          tone: 'err',
          text: res.error || '检测到版本冲突，请在对比卡片中确认覆盖方向'
        });
        return;
      }

      if (!res.ok) {
        setBannerMessage({
          tone: 'err',
          text: res.error || '加密推送失败'
        });
        return;
      }

      if (rememberPassphrase && passphraseInput) {
        setPassphraseInput('');
      }
      setActiveConflictMap((prev) => {
        const next = { ...prev };
        delete next[cageId];
        return next;
      });
      setBannerMessage({
        tone: 'ok',
        text: `笼子已端到端加密推送至同步目录（Cookie ${res.cookieCount ?? 0} 条 · CLI 凭证 ${
          res.cliFileCount ?? 0
        } 项 · ${formatSnapshotBytes(res.sizeBytes)}）`
      });
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handlePullCage = async (cageId: CageId, forceOverwriteConflict = false) => {
    setBannerMessage(null);
    setBusyActionKey(`pull:${cageId}`);
    try {
      const res = await window.gulugulu.syncPullCage({
        cageId,
        ...(passphraseInput ? { passphrase: passphraseInput } : {}),
        rememberPassphrase,
        forceOverwriteConflict
      });
      applyNewStatus(res.status);

      if (!res.ok && res.conflict && res.conflictItem) {
        setActiveConflictMap((prev) => ({
          ...prev,
          [cageId]: res.conflictItem!
        }));
        setBannerMessage({
          tone: 'err',
          text: res.error || '检测到本地与云端版本冲突，请先确认覆盖方向'
        });
        return;
      }

      if (!res.ok) {
        setBannerMessage({
          tone: 'err',
          text: res.error || '从云端解密恢复失败'
        });
        return;
      }

      if (res.workbenchState) {
        onWorkbenchStateRestored(res.workbenchState);
      }
      if (rememberPassphrase && passphraseInput) {
        setPassphraseInput('');
      }
      setActiveConflictMap((prev) => {
        const next = { ...prev };
        delete next[cageId];
        return next;
      });

      const poolExtra =
        res.syncedPoolNodeCount && res.syncedPoolNodeCount > 0
          ? ` · 自动补入云端同步节点 ${res.syncedPoolNodeCount} 个`
          : '';
      setBannerMessage({
        tone: 'ok',
        text: `已校验解密并恢复至本机（重加密 Cookie ${
          res.restoredCookieCount ?? 0
        } 条 · CLI 凭证 ${res.restoredCliFileCount ?? 0} 项${poolExtra}）`
      });
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleDeleteCloudCage = async (cageId: CageId) => {
    setBannerMessage(null);
    setBusyActionKey(`del:${cageId}`);
    try {
      const res = await window.gulugulu.syncDeleteCloudCage(cageId);
      applyNewStatus(res.status);
      setActiveConflictMap((prev) => {
        const next = { ...prev };
        delete next[cageId];
        return next;
      });
      setBannerMessage({
        tone: 'ok',
        text: res.deleted ? '已移除该笼子的云端加密副本（本机笼子不受影响）' : '云端副本不存在'
      });
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleExportOfflineFile = async (cageId: CageId) => {
    setBannerMessage(null);
    setBusyActionKey(`export:${cageId}`);
    try {
      const res = await window.gulugulu.syncExportFile({
        cageId,
        ...(passphraseInput ? { passphrase: passphraseInput } : {}),
        rememberPassphrase,
        includeProxySecrets
      });
      applyNewStatus(res.status);
      if (res.canceled) {
        return;
      }
      if (rememberPassphrase && passphraseInput) {
        setPassphraseInput('');
      }
      setBannerMessage({
        tone: 'ok',
        text: `已离线导出加密备份：${res.filePath}（${formatSnapshotBytes(res.sizeBytes)}）`
      });
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleOpenOfflineImportDialog = async () => {
    setBannerMessage(null);
    setBusyActionKey('import-pick');
    try {
      const res = await window.gulugulu.syncImportFile({});
      applyNewStatus(res.status);
      if (res.canceled) {
        return;
      }
      if (res.preview) {
        setOfflinePreview(res.preview);
        setConfirmOfflineOverwrite(!res.preview.localExists);
      }
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleCommitOfflineImport = async () => {
    if (!offlinePreview) {
      return;
    }
    setBannerMessage(null);
    setBusyActionKey('import-commit');
    try {
      const res = await window.gulugulu.syncImportFile({
        filePath: offlinePreview.filePath,
        previewOnly: false,
        ...(passphraseInput ? { passphrase: passphraseInput } : {}),
        rememberPassphrase,
        forceOverwriteExisting: confirmOfflineOverwrite
      });
      applyNewStatus(res.status);
      if (!res.ok) {
        setBannerMessage({
          tone: 'err',
          text: res.error || '离线导入未通过校验'
        });
        return;
      }
      if (res.workbenchState) {
        onWorkbenchStateRestored(res.workbenchState);
      }
      if (rememberPassphrase && passphraseInput) {
        setPassphraseInput('');
      }
      setOfflinePreview(null);
      setBannerMessage({
        tone: 'ok',
        text: `已从离线 .gulucage 备份恢复「${offlinePreview.header.cageName}」（Cookie ${
          res.restoredCookieCount ?? 0
        } 条 · CLI 凭证 ${res.restoredCliFileCount ?? 0} 项）`
      });
    } catch (err) {
      setBannerMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  const isCustomDir = status?.syncMode === 'custom' && Boolean(status?.customSyncDir);
  const syncTargetLabel = isCustomDir
    ? status?.customSyncDir ?? ''
    : 'iCloud Drive · Gulugulu Cage Sync';

  return (
    <div
      className="modal-overlay"
      data-testid="cage-sync-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busyActionKey) {
          onClose();
        }
      }}
    >
      <div className="modal-panel wizard-modal-panel cage-sync-modal-panel">
        <div className="modal-header">
          <div className="cage-sync-header-title-wrap">
            <h3>云端同步与备份迁移</h3>
            <div className="cage-sync-header-sub">
              <span
                className="cage-sync-security-pill"
                data-testid="cage-sync-e2ee-badge"
              >
                AES-256-GCM 端到端加密 · 云端零明文
              </span>
              {status && (
                <span className="cage-sync-device-meta" data-testid="cage-sync-device-name">
                  本机: {status.deviceName}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            className="modal-close-btn"
            data-testid="close-cage-sync-modal-btn"
            disabled={Boolean(busyActionKey)}
            onClick={onClose}
            aria-label="关闭云端同步与备份迁移弹窗"
          >
            <IconCross size={11} />
          </button>
        </div>

        <div className="modal-body cage-sync-modal-body">
          {/* 1. Sync Directory & Passphrase Bar */}
          <div className="cage-sync-config-sheet" data-testid="cage-sync-config-sheet">
            <div className="cage-sync-target-row">
              <div className="cage-sync-target-info">
                <span className="cage-sync-field-label">同步目标</span>
                <span
                  className="cage-sync-target-path"
                  data-testid="cage-sync-target-label"
                  title={status?.activeSyncDir ?? ''}
                >
                  {!isCustomDir && (
                    <>
                      <IconCloud size={12} />{' '}
                    </>
                  )}
                  {syncTargetLabel}
                </span>
                {status && status.syncMode === 'icloud' && !status.iCloudAvailable && (
                  <span
                    className="cage-sync-icloud-warn"
                    data-testid="cage-sync-icloud-unavailable"
                  >
                    未检测到 iCloud 云盘，请自选同步文件夹或使用离线导入导出
                  </span>
                )}
              </div>

              <div className="cage-sync-target-actions">
                <button
                  type="button"
                  className="btn-secondary cage-sync-sm-btn"
                  data-testid="cage-sync-pick-dir-btn"
                  disabled={Boolean(busyActionKey)}
                  onClick={() => void handlePickCustomDirectory()}
                >
                  更换目录
                </button>
                {isCustomDir && (
                  <button
                    type="button"
                    className="btn-secondary cage-sync-sm-btn"
                    data-testid="cage-sync-reset-icloud-btn"
                    disabled={Boolean(busyActionKey)}
                    onClick={() => void handleResetToICloudDefault()}
                  >
                    恢复 iCloud 默认
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary cage-sync-sm-btn"
                  data-testid="cage-sync-refresh-btn"
                  disabled={loadingStatus || Boolean(busyActionKey)}
                  onClick={() => void refreshStatus()}
                >
                  {loadingStatus ? '刷新中…' : '刷新'}
                </button>
              </div>
            </div>

            <div className="cage-sync-divider" />

            <div className="cage-sync-passphrase-row">
              <div className="cage-sync-passphrase-input-group">
                <label className="cage-sync-field-label" htmlFor="cage-sync-passphrase-input">
                  同步口令
                </label>
                <input
                  id="cage-sync-passphrase-input"
                  type="password"
                  className="form-input cage-sync-passphrase-input"
                  data-testid="cage-sync-passphrase-input"
                  value={passphraseInput}
                  onChange={(e) => setPassphraseInput(e.target.value)}
                  placeholder={
                    status?.hasSavedPassphrase
                      ? '已托管至本机 Keychain（留空直接复用，输入可更新）'
                      : '输入至少 6 位同步口令（scrypt 派生密钥）'
                  }
                  autoComplete="off"
                />
                {passphraseInput.length >= 6 && rememberPassphrase && (
                  <button
                    type="button"
                    className="btn-secondary cage-sync-sm-btn"
                    data-testid="cage-sync-save-passphrase-btn"
                    disabled={Boolean(busyActionKey)}
                    onClick={() => void handleSavePassphraseExplicitly()}
                  >
                    保存口令
                  </button>
                )}
                {status?.hasSavedPassphrase && !passphraseInput && (
                  <button
                    type="button"
                    className="cage-sync-text-btn"
                    data-testid="cage-sync-clear-passphrase-btn"
                    disabled={Boolean(busyActionKey)}
                    onClick={() => void handleClearSavedPassphrase()}
                  >
                    清除已存口令
                  </button>
                )}
              </div>

              <div className="cage-sync-checkbox-row">
                <label className="cage-sync-checkbox-label">
                  <input
                    type="checkbox"
                    data-testid="cage-sync-remember-keychain-checkbox"
                    checked={rememberPassphrase}
                    onChange={(e) => void handleToggleRememberPassphrase(e.target.checked)}
                  />
                  <span>记住到本机 Keychain</span>
                </label>

                <label className="cage-sync-checkbox-label">
                  <input
                    type="checkbox"
                    data-testid="cage-sync-include-proxy-secrets-checkbox"
                    checked={includeProxySecrets}
                    onChange={(e) => void handleToggleIncludeProxySecrets(e.target.checked)}
                  />
                  <span>包含代理密码与绑定的节点池节点配置</span>
                </label>
              </div>
            </div>
          </div>

          {bannerMessage && (
            <div
              className={`cage-sync-banner ${bannerMessage.tone}`}
              data-testid="cage-sync-banner"
            >
              {bannerMessage.text}
            </div>
          )}

          {/* Offline `.gulucage` Redacted Header Preview Panel */}
          {offlinePreview && (
            <div
              className="cage-sync-offline-preview"
              data-testid="cage-sync-offline-preview"
            >
              <div className="cage-sync-offline-head">
                <div>
                  <strong>
                    离线快照预览：{offlinePreview.header.flag}{' '}
                    {offlinePreview.header.cageName} ({offlinePreview.header.countryCode})
                  </strong>
                  <div className="cage-sync-meta-line">
                    来源设备: {offlinePreview.header.sourceDeviceName} · 导出时间:{' '}
                    {formatSyncTimestamp(offlinePreview.header.updatedAt)} · 体积:{' '}
                    {formatSnapshotBytes(offlinePreview.sizeBytes)} · Cookie{' '}
                    {offlinePreview.header.cookieCount ?? 0} 条 / CLI 凭证{' '}
                    {offlinePreview.header.cliFileCount ?? 0} 项
                  </div>
                </div>
                <button
                  type="button"
                  className="cage-sync-text-btn"
                  onClick={() => setOfflinePreview(null)}
                >
                  取消预览
                </button>
              </div>

              {offlinePreview.localExists && (
                <label
                  className="cage-sync-overwrite-confirm"
                  data-testid="cage-sync-offline-overwrite-label"
                >
                  <input
                    type="checkbox"
                    data-testid="cage-sync-offline-overwrite-checkbox"
                    checked={confirmOfflineOverwrite}
                    onChange={(e) => setConfirmOfflineOverwrite(e.target.checked)}
                  />
                  <span>
                    本机已存在同 ID 笼子「{offlinePreview.localCageName}」（本地更新于{' '}
                    {formatSyncTimestamp(offlinePreview.localUpdatedAt)}），确认用此备份文件覆盖
                  </span>
                </label>
              )}

              <div className="cage-sync-offline-actions">
                <span className="cage-sync-file-path mono-text" title={offlinePreview.filePath}>
                  {offlinePreview.filePath}
                </span>
                <button
                  type="button"
                  className="btn-primary cage-sync-sm-btn"
                  data-testid="cage-sync-offline-commit-btn"
                  disabled={
                    Boolean(busyActionKey) ||
                    (offlinePreview.localExists && !confirmOfflineOverwrite)
                  }
                  onClick={() => void handleCommitOfflineImport()}
                >
                  {busyActionKey === 'import-commit' ? '正在解密导入…' : '解密并导入到本机'}
                </button>
              </div>
            </div>
          )}

          {/* 2. Merged Local + Cloud Per-Cage Sync List */}
          <div className="cage-sync-list-section" data-testid="cage-sync-list">
            {!status || status.items.length === 0 ? (
              <div className="cage-sync-empty" data-testid="cage-sync-empty">
                当前本机与同步目录均暂无账号笼子，可点击下方「离线导入 .gulucage 文件」从备份恢复。
              </div>
            ) : (
              status.items.map((item) => {
                const effectiveConflict =
                  item.status === 'conflict'
                    ? item
                    : activeConflictMap[item.cageId] ?? null;
                const displayStatus: CageSyncStatusKind = effectiveConflict
                  ? 'conflict'
                  : item.status;
                const isFocused = focusCageId === item.cageId;
                const isPushing = busyActionKey === `push:${item.cageId}`;
                const isPulling = busyActionKey === `pull:${item.cageId}`;

                return (
                  <div
                    key={item.cageId}
                    ref={(el) => {
                      rowRefs.current[item.cageId] = el;
                    }}
                    className={`cage-sync-item ${isFocused ? 'is-focused' : ''} ${
                      effectiveConflict ? 'has-conflict' : ''
                    }`}
                    data-testid={`cage-sync-row-${item.cageId}`}
                    data-sync-status={displayStatus}
                  >
                    <div className="cage-sync-item-main">
                      <div className="cage-sync-item-identity">
                        <div className="cage-sync-title-line">
                          <span className="cage-sync-flag">{item.flag}</span>
                          <span className="cage-sync-name">{item.cageName}</span>
                          <span className="cage-sync-region">
                            {item.countryCode} · {item.countryName}
                          </span>
                          <span
                            className={`cage-sync-status-capsule status-${displayStatus}`}
                            data-testid={`cage-sync-status-${item.cageId}`}
                          >
                            {STATUS_LABELS[displayStatus]}
                          </span>
                        </div>

                        <div className="cage-sync-meta-line">
                          <span>
                            本机:{' '}
                            {item.hasLocal
                              ? formatSyncTimestamp(item.localUpdatedAt)
                              : '尚未导入本机'}
                          </span>
                        </div>

                        <div className="cage-sync-meta-line">
                          <span>
                            云端:{' '}
                            {item.hasCloud
                              ? `${formatSyncTimestamp(item.cloudUpdatedAt)}（来自 ${
                                  item.cloudSourceDeviceName ?? 'Mac'
                                }）`
                              : '尚未推送'}
                          </span>
                        </div>

                        {item.hasCloud && (
                          <div className="cage-sync-meta-line subtle">
                            <span>
                              快照摘要: Cookie {item.cloudCookieCount ?? 0} 条 · CLI 凭证{' '}
                              {item.cloudCliFileCount ?? 0} 项 ·{' '}
                              {item.cloudHasProxySecrets ? '含代理密钥' : '不含代理密钥'} ·{' '}
                              {formatSnapshotBytes(item.cloudSizeBytes)}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="cage-sync-item-actions">
                        {item.hasLocal && (
                          <button
                            type="button"
                            className={
                              displayStatus === 'local_newer'
                                ? 'btn-primary cage-sync-sm-btn'
                                : 'btn-secondary cage-sync-sm-btn'
                            }
                            data-testid={`sync-push-btn-${item.cageId}`}
                            disabled={Boolean(busyActionKey)}
                            onClick={() => void handlePushCage(item.cageId, false)}
                          >
                            {isPushing ? '加密推送中…' : '推送至云端'}
                          </button>
                        )}

                        {item.hasCloud && (
                          <button
                            type="button"
                            className={
                              displayStatus === 'cloud_only' ||
                              displayStatus === 'cloud_newer'
                                ? 'btn-primary cage-sync-sm-btn'
                                : 'btn-secondary cage-sync-sm-btn'
                            }
                            data-testid={`sync-pull-btn-${item.cageId}`}
                            disabled={Boolean(busyActionKey)}
                            onClick={() => void handlePullCage(item.cageId, false)}
                          >
                            {isPulling
                              ? '解密恢复中…'
                              : item.hasLocal
                                ? '从云端恢复'
                                : '导入到本机'}
                          </button>
                        )}

                        {item.hasLocal && (
                          <button
                            type="button"
                            className="btn-secondary cage-sync-sm-btn"
                            data-testid={`sync-export-btn-${item.cageId}`}
                            disabled={Boolean(busyActionKey)}
                            onClick={() => void handleExportOfflineFile(item.cageId)}
                          >
                            导出文件
                          </button>
                        )}

                        {item.hasCloud && (
                          <button
                            type="button"
                            className="cage-sync-danger-ghost-btn"
                            data-testid={`sync-delete-cloud-btn-${item.cageId}`}
                            disabled={Boolean(busyActionKey)}
                            onClick={() => void handleDeleteCloudCage(item.cageId)}
                            title="仅删除同步目录中的云端加密副本，不删除本机笼子"
                          >
                            删除云端副本
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Explicit Conflict Comparison Card (Zero Silent Overwrite) */}
                    {effectiveConflict && (
                      <div
                        className="cage-sync-conflict-panel"
                        data-testid={`cage-sync-conflict-card-${item.cageId}`}
                      >
                        <div className="cage-sync-conflict-reason">
                          {effectiveConflict.conflictReason ||
                            '本机与云端版本同时存在独立更改，请核对下方对比信息后明确选择保留哪一方：'}
                        </div>

                        <div className="cage-sync-conflict-grid">
                          <div className="cage-sync-conflict-col">
                            <div className="cage-sync-conflict-col-head">
                              本机版本（{status.deviceName}）
                            </div>
                            <div className="cage-sync-conflict-detail">
                              名称: {item.localCageName ?? item.cageName}
                            </div>
                            <div className="cage-sync-conflict-detail">
                              更新时间: {formatSyncTimestamp(item.localUpdatedAt)}
                            </div>
                            <div className="cage-sync-conflict-detail mono-text">
                              代理: {item.localRedactedProxy ?? '—'}
                              {item.localFingerprintPrefix
                                ? ` · FP:${item.localFingerprintPrefix}`
                                : ''}
                            </div>
                          </div>

                          <div className="cage-sync-conflict-col">
                            <div className="cage-sync-conflict-col-head">
                              云端版本（{item.cloudSourceDeviceName ?? '其他 Mac'}）
                            </div>
                            <div className="cage-sync-conflict-detail">
                              名称: {item.cloudCageName ?? item.cageName}
                            </div>
                            <div className="cage-sync-conflict-detail">
                              更新时间: {formatSyncTimestamp(item.cloudUpdatedAt)}
                            </div>
                            <div className="cage-sync-conflict-detail mono-text">
                              Cookie {item.cloudCookieCount ?? 0} 条 · CLI{' '}
                              {item.cloudCliFileCount ?? 0} 项 · SHA256:
                              {(item.cloudCiphertextSha256 ?? '').slice(0, 10)}
                            </div>
                          </div>
                        </div>

                        <div className="cage-sync-conflict-actions">
                          {item.hasLocal && (
                            <button
                              type="button"
                              className="btn-secondary cage-sync-sm-btn"
                              data-testid={`sync-conflict-use-local-btn-${item.cageId}`}
                              disabled={Boolean(busyActionKey)}
                              onClick={() => void handlePushCage(item.cageId, true)}
                            >
                              确认用本机覆盖云端
                            </button>
                          )}
                          {item.hasCloud && (
                            <button
                              type="button"
                              className="btn-primary cage-sync-sm-btn"
                              data-testid={`sync-conflict-use-cloud-btn-${item.cageId}`}
                              disabled={Boolean(busyActionKey)}
                              onClick={() => void handlePullCage(item.cageId, true)}
                            >
                              确认用云端覆盖本机
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* 3. Modal Footer */}
          <div className="modal-footer cage-sync-modal-footer">
            <button
              type="button"
              className="btn-secondary"
              data-testid="sync-import-offline-btn"
              disabled={Boolean(busyActionKey)}
              onClick={() => void handleOpenOfflineImportDialog()}
            >
              <span className="gc-with-icon">
                <IconPackage size={12} />
                <span>离线导入 .gulucage 文件</span>
              </span>
            </button>

            <div className="modal-footer-right">
              <button
                type="button"
                className="btn-primary"
                data-testid="cage-sync-done-btn"
                disabled={Boolean(busyActionKey)}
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
