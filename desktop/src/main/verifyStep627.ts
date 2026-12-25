import { session, shell, type BrowserWindow, type WebContents } from 'electron';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { MOCK_INSPECT_URL, MOCK_JSON_URL } from '../shared/types';
import {
  DETACHED_ATOMIC_SWAP_SCRIPT,
  type AppUpdateService
} from './appUpdateService';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import {
  coordinateQuitWithRendererDraftGuard,
  getLastQuitGuardOutcome,
  isQuitGuardRequestCancelledForVerify,
  queueNextCageContextMenuActionForVerify,
  queueNextWorkspaceContextMenuActionForVerify,
  setEditorAndWorkspaceQuitLock,
  setQuitGuardAckTimeoutMsForVerify,
  setSimulateQuitGuardSendFailureForVerify,
  setSuppressQuitExitForVerifyTest
} from './index';
import { collectIpSocketsForPid } from './verifyStep44';

export interface Step627VerificationReport {
  ok: boolean;
  timestamp: string;
  trashFailureGuard: {
    rmCallsOnServiceTrashFail: number;
    serviceReturnedTrashFailed: boolean;
    serviceChineseError: string;
    dirIntactAfterServiceFail: boolean;
    rmCallsOnUiTrashFail: number;
    uiEscalatedToPermanentConfirm: boolean;
    uiCancelDefaultFocused: boolean;
    dirIntactAfterUiCancel: boolean;
    explicitPermanentDeleteSucceeded: boolean;
  };
  nonUtf8EncodingGuard: {
    gbkOriginalHex: string;
    gbkReadContent: string;
    gbkDetectedEncoding: string;
    gbkNonUtf8ReadOnly: boolean;
    gbkServiceWriteBlocked: boolean;
    gbkForceWriteBlocked: boolean;
    gbkHexAfterServiceWriteAttempts: string;
    gbkUiBannerShown: boolean;
    gbkUiEditBlocked: boolean;
    gbkHexAfterUiAttempts: string;
    utf16NonUtf8ReadOnly: boolean;
    utf16BytesPreserved100Pct: boolean;
    utf8RoundTripLossless: boolean;
  };
  switchCageClearsPendingDelete: {
    confirmBarShownInCageA: boolean;
    confirmBarIncludedCageAndMountAndPath: boolean;
    confirmBarClearedImmediatelyOnSwitchToB: boolean;
    cageANotesIntact: boolean;
    cageBNotesIntact: boolean;
  };
  deleteCageAndUnsavedDraftGuards: {
    rightClickDeleteDidNotDeleteDirectly: boolean;
    confirmModalShowedNamePtyAndDraftCounts: boolean;
    confirmModalWebViewYieldedZeroOcclusion: boolean;
    confirmModalDefaultCancelFocused: boolean;
    cageSurvivedCancel: boolean;
    quitInterceptedBackgroundCageDirtyDraft: boolean;
    quitSaveFailureStayedOpenWithoutQuitting: boolean;
    quitCancelKeptAppOpenAndDraftAlive: boolean;
    unmountInterceptedAndSavedBeforeUnmount: boolean;
    deleteCageInterceptedAndSavedToMacDirBeforePurge: boolean;
  };
  monacoThreeEdgeCases: {
    externalDeleteTabCloseKeptDraft: boolean;
    externalDeleteBannerCloseKeptDraft: boolean;
    externalDeleteResaveAndCloseRestoredToDisk: boolean;
    renameAToBThenNewANoModelCrossTalk: boolean;
    finalDiskAContent: string;
    finalDiskBContent: string;
    typingDuringSaveAndCloseKeptTabOpenAndDirty: boolean;
    typingDuringSavePreservedNewLine: boolean;
  };
  hibernationCreateTabAndOnlineCount: {
    tabsBeforeHibernate: number;
    onlineCountBothAwake: string;
    onlineCountWithOneHibernated: string;
    tabsAfterCreateTabWhileHibernated: number;
    restoredAndAppendedUrlsOrdered: boolean;
  };
  hibernateSuspendResumeAndFaultIsolation: {
    injectedFaultOnCageACaughtWithoutAbort: boolean;
    powerStateRevalidatingResetToFalse: boolean;
    healthMonitorNotStuckPaused: boolean;
    hibernatedCageBAutoClearedSleepGuardOnWake: boolean;
    cageBWebFetchAfterWakeOk: boolean;
    cageBCliCurlAfterWakeOk: boolean;
    manualKillSwitchStrictlyPreservedAcrossHibernateAndSleep: boolean;
  };
  exitedBashReuseSkip: {
    firstSessionId: string;
    firstSessionExited: boolean;
    secondSessionId: string;
    oldExitedTabPreservedWithHistory: boolean;
    freshSessionSpawnedAndDistinct: boolean;
    freshSessionEchoVerified: boolean;
  };
  socketAuditTriStateSelfTest: {
    nullPidRejected: boolean;
    deadPidRejected: boolean;
    missingBinaryRejected: boolean;
    liveDaemonSocketsCollected: boolean;
    liveHypervisorZeroSocketsVerified: boolean;
    vanishedDuringSecondPassReturnedPidMissing: boolean;
    stderrDuringSecondPassReturnedCollectionFailed: boolean;
  };
  p003AppUpdateAndQuitTimeoutGuards: {
    updateClickInterceptedFgAndBgDrafts: boolean;
    updateSaveFailureBlockedSwapAndZeroDmgDownloads: boolean;
    updateCancelAbortedWithZeroSwapHelperScripts: boolean;
    quitAckTimeoutFailedClosedWithoutQuitting: boolean;
    quitSendFailureFailedClosedWithoutQuitting: boolean;
    quitAbortedBannerRenderedInUi: boolean;
    lsregisterAsyncBackgroundSubshellVerified: boolean;
    lateQuitCheckAfterTimeoutUnlockedAndEditableAndSavable: boolean;
  };
  p004SaveAllExternalRecreatedFile: {
    serviceCreateIfMissingReturnedEexist: boolean;
    quitSaveAllAbortedOnExternalRecreatedFile: boolean;
    cmdSShortcutBlockedOnExternalRecreatedFile: boolean;
    statusBarSaveBtnBlockedOnExternalRecreatedFile: boolean;
    externalRecreatedFileBytesPreserved100Pct: boolean;
    editorDraftPreservedAndMarkedConflict: boolean;
  };
  p105DeleteCageFullPurgeAndMacSafety: {
    guestPurgeFailureBlockedSilentProfileDeletion: boolean;
    pendingPurgeRetryRecordPersistedOnFailure: boolean;
    missingHomeDeletedVerifiedBlockedAndRetainedPendingPurge: boolean;
    macWorkspaceSourceFilePreserved100Pct: boolean;
    partitionDirAndCookiesPurgedZeroRemaining: boolean;
    linuxHomeMarkerPurgedOnReopen: boolean;
  };
  p106HibernatedProxyEditPreservesTabs: {
    hibernatedWithThreeTabsAndSecondActive: boolean;
    badProxyWakeBlockedWhilePreservingHibernatedContext: boolean;
    validProxyRetryRestoredAllThreeTabsInOrder: boolean;
    originalSecondActiveTabRestored: boolean;
  };
  errors: string[];
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition<T>(
  probe: () => Promise<T | null | undefined | false>,
  timeoutMs = 12000,
  label = 'condition'
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    try {
      const val = await probe();
      if (val !== null && val !== undefined && val !== false) {
        return val;
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(35);
  }
  const suffix =
    lastErr instanceof Error ? ` (lastErr=${lastErr.message})` : '';
  throw new Error(`Timed out (${timeoutMs}ms) waiting for ${label}${suffix}`);
}

async function waitForWebContentsLoaded(
  wc: WebContents,
  timeoutMs = 15000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (wc.isDestroyed()) {
      throw new Error('WebContents destroyed while waiting for load');
    }
    const u = wc.getURL();
    if (!wc.isLoadingMainFrame() && u && u !== 'about:blank') {
      const rs = await wc.executeJavaScript('document.readyState', true).catch(() => '');
      if (rs === 'complete' || rs === 'interactive') {
        return;
      }
    }
    await sleep(35);
  }
  throw new Error(`Timed out waiting for WebContents (${wc.getURL()})`);
}

export async function runStep627Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  appUpdateService: AppUpdateService;
  userDataDir: string;
  outputPath?: string;
}): Promise<Step627VerificationReport> {
  const {
    mainWindow,
    engineClient,
    manager,
    profileStore,
    appUpdateService,
    userDataDir,
    outputPath
  } = params;
  const errors: string[] = [];

  const report: Step627VerificationReport = {
    ok: false,
    timestamp: new Date().toISOString(),
    trashFailureGuard: {
      rmCallsOnServiceTrashFail: -1,
      serviceReturnedTrashFailed: false,
      serviceChineseError: '',
      dirIntactAfterServiceFail: false,
      rmCallsOnUiTrashFail: -1,
      uiEscalatedToPermanentConfirm: false,
      uiCancelDefaultFocused: false,
      dirIntactAfterUiCancel: false,
      explicitPermanentDeleteSucceeded: false
    },
    nonUtf8EncodingGuard: {
      gbkOriginalHex: 'd6d0cec40a',
      gbkReadContent: '',
      gbkDetectedEncoding: '',
      gbkNonUtf8ReadOnly: false,
      gbkServiceWriteBlocked: false,
      gbkForceWriteBlocked: false,
      gbkHexAfterServiceWriteAttempts: '',
      gbkUiBannerShown: false,
      gbkUiEditBlocked: false,
      gbkHexAfterUiAttempts: '',
      utf16NonUtf8ReadOnly: false,
      utf16BytesPreserved100Pct: false,
      utf8RoundTripLossless: false
    },
    switchCageClearsPendingDelete: {
      confirmBarShownInCageA: false,
      confirmBarIncludedCageAndMountAndPath: false,
      confirmBarClearedImmediatelyOnSwitchToB: false,
      cageANotesIntact: false,
      cageBNotesIntact: false
    },
    deleteCageAndUnsavedDraftGuards: {
      rightClickDeleteDidNotDeleteDirectly: false,
      confirmModalShowedNamePtyAndDraftCounts: false,
      confirmModalWebViewYieldedZeroOcclusion: false,
      confirmModalDefaultCancelFocused: false,
      cageSurvivedCancel: false,
      quitInterceptedBackgroundCageDirtyDraft: false,
      quitSaveFailureStayedOpenWithoutQuitting: false,
      quitCancelKeptAppOpenAndDraftAlive: false,
      unmountInterceptedAndSavedBeforeUnmount: false,
      deleteCageInterceptedAndSavedToMacDirBeforePurge: false
    },
    monacoThreeEdgeCases: {
      externalDeleteTabCloseKeptDraft: false,
      externalDeleteBannerCloseKeptDraft: false,
      externalDeleteResaveAndCloseRestoredToDisk: false,
      renameAToBThenNewANoModelCrossTalk: false,
      finalDiskAContent: '',
      finalDiskBContent: '',
      typingDuringSaveAndCloseKeptTabOpenAndDirty: false,
      typingDuringSavePreservedNewLine: false
    },
    hibernationCreateTabAndOnlineCount: {
      tabsBeforeHibernate: 0,
      onlineCountBothAwake: '',
      onlineCountWithOneHibernated: '',
      tabsAfterCreateTabWhileHibernated: 0,
      restoredAndAppendedUrlsOrdered: false
    },
    hibernateSuspendResumeAndFaultIsolation: {
      injectedFaultOnCageACaughtWithoutAbort: false,
      powerStateRevalidatingResetToFalse: false,
      healthMonitorNotStuckPaused: false,
      hibernatedCageBAutoClearedSleepGuardOnWake: false,
      cageBWebFetchAfterWakeOk: false,
      cageBCliCurlAfterWakeOk: false,
      manualKillSwitchStrictlyPreservedAcrossHibernateAndSleep: false
    },
    exitedBashReuseSkip: {
      firstSessionId: '',
      firstSessionExited: false,
      secondSessionId: '',
      oldExitedTabPreservedWithHistory: false,
      freshSessionSpawnedAndDistinct: false,
      freshSessionEchoVerified: false
    },
    socketAuditTriStateSelfTest: {
      nullPidRejected: false,
      deadPidRejected: false,
      missingBinaryRejected: false,
      liveDaemonSocketsCollected: false,
      liveHypervisorZeroSocketsVerified: false,
      vanishedDuringSecondPassReturnedPidMissing: false,
      stderrDuringSecondPassReturnedCollectionFailed: false
    },
    p003AppUpdateAndQuitTimeoutGuards: {
      updateClickInterceptedFgAndBgDrafts: false,
      updateSaveFailureBlockedSwapAndZeroDmgDownloads: false,
      updateCancelAbortedWithZeroSwapHelperScripts: false,
      quitAckTimeoutFailedClosedWithoutQuitting: false,
      quitSendFailureFailedClosedWithoutQuitting: false,
      quitAbortedBannerRenderedInUi: false,
      lsregisterAsyncBackgroundSubshellVerified: false,
      lateQuitCheckAfterTimeoutUnlockedAndEditableAndSavable: false
    },
    p004SaveAllExternalRecreatedFile: {
      serviceCreateIfMissingReturnedEexist: false,
      quitSaveAllAbortedOnExternalRecreatedFile: false,
      cmdSShortcutBlockedOnExternalRecreatedFile: false,
      statusBarSaveBtnBlockedOnExternalRecreatedFile: false,
      externalRecreatedFileBytesPreserved100Pct: false,
      editorDraftPreservedAndMarkedConflict: false
    },
    p105DeleteCageFullPurgeAndMacSafety: {
      guestPurgeFailureBlockedSilentProfileDeletion: false,
      pendingPurgeRetryRecordPersistedOnFailure: false,
      missingHomeDeletedVerifiedBlockedAndRetainedPendingPurge: false,
      macWorkspaceSourceFilePreserved100Pct: false,
      partitionDirAndCookiesPurgedZeroRemaining: false,
      linuxHomeMarkerPurgedOnReopen: false
    },
    p106HibernatedProxyEditPreservesTabs: {
      hibernatedWithThreeTabsAndSecondActive: false,
      badProxyWakeBlockedWhilePreservingHibernatedContext: false,
      validProxyRetryRestoredAllThreeTabsInOrder: false,
      originalSecondActiveTabRestored: false
    },
    errors
  };

  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-step627-ws-'));
  const dirA = path.join(wsRoot, 'proj-a');
  const dirB = path.join(wsRoot, 'proj-b');
  const dirC = path.join(wsRoot, 'proj-c');
  fs.mkdirSync(dirA, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirB, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirC, { recursive: true, mode: 0o700 });

  const originalShellTrashItem = shell.trashItem;
  const originalFsPromisesRm = fs.promises.rm;
  const originalWriteFile = manager.workspaceFileService.writeFile.bind(
    manager.workspaceFileService
  );
  const originalReconnectGateway = engineClient.reconnectGateway.bind(engineClient);

  try {
    // Clean default demo cages and create two deterministic cages A (IN) and B (US)
    for (const existing of [...profileStore.listProfiles()]) {
      await manager.deleteCageProfile(existing.id, { autoActivateNext: false }).catch(() => {});
    }

    const cageAId = 'cage-a-627';
    const cageBId = 'cage-b-627';

    await manager.createCageProfile({
      id: cageAId,
      name: 'India Alpha',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      acceptLanguage: 'en-IN,en;q=0.9',
      startUrl: MOCK_INSPECT_URL,
      proxy: { mode: 'single', protocol: 'mock', host: 'in', port: 0 },
      workspaceMounts: [{ name: 'proj-a', hostPath: dirA, readOnly: false }]
    });

    await manager.createCageProfile({
      id: cageBId,
      name: 'US Beta',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      acceptLanguage: 'en-US,en;q=0.9',
      startUrl: MOCK_INSPECT_URL,
      proxy: { mode: 'single', protocol: 'mock', host: 'us', port: 0 },
      workspaceMounts: [{ name: 'proj-b', hostPath: dirB, readOnly: false }]
    });

    const pfA = await manager.activateCage(cageAId, MOCK_INSPECT_URL);
    const pfB = await manager.activateCage(cageBId, MOCK_INSPECT_URL);
    if (!pfA.ok || pfA.blocked || !pfB.ok || pfB.blocked) {
      throw new Error(`Failed activating test cages: A=${pfA.code}, B=${pfB.code}`);
    }

    manager.switchCage(cageAId);
    manager.updateLayoutState(
      { layoutMode: 'split', fileTreeVisible: true, editorVisible: true },
      { notifyRendererMode: true }
    );

    const mountAId = profileStore.getProfile(cageAId)!.workspaceMounts[0].id;
    const mountBId = profileStore.getProfile(cageBId)!.workspaceMounts[0].id;

    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-slot-pane"]') && window.__guluMonacoDiagnostics)`,
        true
      )) as boolean;
    }, 10000, 'split workbench & Monaco diagnostics ready');

    // =========================================================================
    // 1. P0: Trash Failure NEVER Silently Falls Back to Recursive `fs.promises.rm`
    // =========================================================================
    const preciousDir = path.join(dirA, 'precious-dir');
    const preciousFile = path.join(preciousDir, 'keep.txt');
    const tempPermFile = path.join(dirA, 'disposable-perm.txt');
    fs.mkdirSync(preciousDir, { recursive: true });
    fs.writeFileSync(preciousFile, 'PRECIOUS_USER_SOURCE_CODE\n', 'utf8');
    fs.writeFileSync(tempPermFile, 'DISPOSABLE\n', 'utf8');

    let rmCallCount = 0;
    (fs.promises as { rm: typeof fs.promises.rm }).rm = (async (...args: Parameters<typeof fs.promises.rm>) => {
      rmCallCount += 1;
      return originalFsPromisesRm(...args);
    }) as typeof fs.promises.rm;

    (shell as { trashItem: typeof shell.trashItem }).trashItem = async () => {
      throw new Error('Mock Finder Trash volume unavailable (-43)');
    };

    const svcDelRes = await manager.workspaceFileService.deleteEntry({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'precious-dir'
    });

    report.trashFailureGuard.rmCallsOnServiceTrashFail = rmCallCount;
    report.trashFailureGuard.serviceReturnedTrashFailed =
      svcDelRes.ok === false && svcDelRes.trashFailed === true;
    report.trashFailureGuard.serviceChineseError = svcDelRes.error ?? '';
    report.trashFailureGuard.dirIntactAfterServiceFail =
      fs.existsSync(preciousFile) &&
      fs.readFileSync(preciousFile, 'utf8') === 'PRECIOUS_USER_SOURCE_CODE\n';

    if (
      rmCallCount !== 0 ||
      !report.trashFailureGuard.serviceReturnedTrashFailed ||
      !report.trashFailureGuard.serviceChineseError.includes('废纸篓') ||
      !report.trashFailureGuard.serviceChineseError.includes('-43') ||
      !report.trashFailureGuard.dirIntactAfterServiceFail
    ) {
      errors.push(
        `P0 Trash failure service guard failed: rmCalls=${rmCallCount}, res=${JSON.stringify(svcDelRes)}`
      );
    }

    // Refresh Cage A file tree & trigger UI delete while `shell.trashItem` still throws
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="precious-dir"]'))`,
        true
      )) as boolean;
    }, 5000, 'precious-dir rendered in filetree');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="precious-dir"] [data-testid="filetree-action-delete"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-delete-confirm-btn"]'))`,
        true
      )) as boolean;
    }, 4000, 'initial trash confirm button');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-delete-confirm-btn"]')?.click(); true;`,
      true
    );

    const permConfirmDom = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const bar = document.querySelector('[data-testid="filetree-delete-confirm-bar"]');
          const permBtn = document.querySelector('[data-testid="filetree-permanent-delete-confirm-btn"]');
          const cancelBtn = document.querySelector('[data-testid="filetree-delete-cancel-btn"]');
          if (!bar || bar.getAttribute('data-permanent-confirm') !== 'true' || !permBtn || !cancelBtn || cancelBtn.disabled) {
            return null;
          }
          const txt = bar.textContent || '';
          return {
            text: txt,
            hasCageName: txt.includes('India Alpha'),
            hasMountName: txt.includes('proj-a'),
            hasRelPath: txt.includes('precious-dir'),
            hasUnrecoverableWarn: txt.includes('不可恢复'),
            cancelFocused: document.activeElement === cancelBtn
          };
        })()`,
        true
      )) as {
        text: string;
        hasCageName: boolean;
        hasMountName: boolean;
        hasRelPath: boolean;
        hasUnrecoverableWarn: boolean;
        cancelFocused: boolean;
      } | null;
    }, 5000, 'UI escalation to permanent delete confirmation after trash failure');

    report.trashFailureGuard.rmCallsOnUiTrashFail = rmCallCount;
    report.trashFailureGuard.uiEscalatedToPermanentConfirm = Boolean(
      permConfirmDom.hasCageName &&
        permConfirmDom.hasMountName &&
        permConfirmDom.hasRelPath &&
        permConfirmDom.hasUnrecoverableWarn
    );
    report.trashFailureGuard.uiCancelDefaultFocused = permConfirmDom.cancelFocused;

    // Click default Cancel button -> `precious-dir` remains 100% untouched & `rmCallCount === 0`!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-delete-cancel-btn"]')?.click(); true;`,
      true
    );
    report.trashFailureGuard.dirIntactAfterUiCancel =
      rmCallCount === 0 &&
      fs.existsSync(preciousFile) &&
      fs.readFileSync(preciousFile, 'utf8') === 'PRECIOUS_USER_SOURCE_CODE\n';

    // Verify explicit `permanentDeleteConfirmed: true` works ONLY when explicitly confirmed
    const explicitPermRes = await manager.workspaceFileService.deleteEntry({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'disposable-perm.txt',
      permanentDeleteConfirmed: true
    });
    report.trashFailureGuard.explicitPermanentDeleteSucceeded =
      explicitPermRes.ok === true &&
      explicitPermRes.method === 'rm' &&
      rmCallCount === 1 &&
      !fs.existsSync(tempPermFile);

    if (
      report.trashFailureGuard.rmCallsOnUiTrashFail !== 0 ||
      !report.trashFailureGuard.uiEscalatedToPermanentConfirm ||
      !report.trashFailureGuard.uiCancelDefaultFocused ||
      !report.trashFailureGuard.dirIntactAfterUiCancel ||
      !report.trashFailureGuard.explicitPermanentDeleteSucceeded
    ) {
      errors.push(
        `P0 UI trash failure / permanent confirmation check failed: ${JSON.stringify(
          report.trashFailureGuard
        )}`
      );
    }

    // Restore original `shell.trashItem` and `fs.promises.rm`
    (shell as { trashItem: typeof shell.trashItem }).trashItem = originalShellTrashItem;
    (fs.promises as { rm: typeof fs.promises.rm }).rm = originalFsPromisesRm;

    // =========================================================================
    // 2. P1: Non-UTF-8 (GBK `d6d0cec40a` & UTF-16LE) Lossless Encoding Protection
    // =========================================================================
    const gbkBytes = Buffer.from('d6d0cec40a', 'hex'); // "中文\n" in GBK
    const gbkPath = path.join(dirA, 'gbk-legacy.txt');
    fs.writeFileSync(gbkPath, gbkBytes);

    const utf16Bytes = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('你好UTF16\n', 'utf16le')
    ]);
    const utf16Path = path.join(dirA, 'utf16-legacy.txt');
    fs.writeFileSync(utf16Path, utf16Bytes);

    const utf8Path = path.join(dirA, 'utf8-modern.txt');
    fs.writeFileSync(utf8Path, '正常UTF-8内容 🚀\n', 'utf8');

    const gbkRead = manager.workspaceFileService.readFile({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'gbk-legacy.txt'
    });
    report.nonUtf8EncodingGuard.gbkReadContent = gbkRead.content;
    report.nonUtf8EncodingGuard.gbkDetectedEncoding = gbkRead.detectedEncoding ?? '';
    report.nonUtf8EncodingGuard.gbkNonUtf8ReadOnly = Boolean(gbkRead.nonUtf8ReadOnly);

    const gbkWriteNormal = manager.workspaceFileService.writeFile({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'gbk-legacy.txt',
      content: `${gbkRead.content}x`,
      expectedSha256: gbkRead.sha256
    });
    const gbkWriteForce = manager.workspaceFileService.writeFile({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'gbk-legacy.txt',
      content: `${gbkRead.content}x`,
      force: true
    });
    report.nonUtf8EncodingGuard.gbkServiceWriteBlocked =
      !gbkWriteNormal.ok &&
      'nonUtf8ReadOnly' in gbkWriteNormal &&
      gbkWriteNormal.nonUtf8ReadOnly === true;
    report.nonUtf8EncodingGuard.gbkForceWriteBlocked =
      !gbkWriteForce.ok &&
      'nonUtf8ReadOnly' in gbkWriteForce &&
      gbkWriteForce.nonUtf8ReadOnly === true;
    report.nonUtf8EncodingGuard.gbkHexAfterServiceWriteAttempts = fs
      .readFileSync(gbkPath)
      .toString('hex');

    // Open `gbk-legacy.txt` in Monaco UI and verify read-only protection banner + zero byte corruption
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="gbk-legacy.txt"]'))`,
        true
      )) as boolean;
    }, 4000, 'gbk-legacy.txt in file tree');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="gbk-legacy.txt"]')?.click(); true;`,
      true
    );

    const gbkUiAudit = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const api = window.__guluMonacoDiagnostics;
          const d = api ? api.getActiveDiagnostic() : null;
          if (!d || d.activeRelativePath !== 'gbk-legacy.txt' || d.contentKind !== 'text') {
            return null;
          }
          const banner = document.querySelector('[data-testid="monaco-encoding-banner"]');
          const editAttempt = api.replaceLineText(1, d.value + 'x');
          return {
            bannerShown: Boolean(banner && (banner.textContent || '').includes('非 UTF-8')),
            nonUtf8ReadOnly: Boolean(d.nonUtf8ReadOnly),
            value: d.value,
            editAttempt
          };
        })()`,
        true
      )) as {
        bannerShown: boolean;
        nonUtf8ReadOnly: boolean;
        value: string;
        editAttempt: boolean;
      } | null;
    }, 5000, 'gbk-legacy.txt opened in Monaco read-only encoding guard');

    const uiSaveGbkOk = (await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.saveActiveTab(true)`,
      true
    )) as boolean;

    report.nonUtf8EncodingGuard.gbkUiBannerShown = gbkUiAudit.bannerShown;
    report.nonUtf8EncodingGuard.gbkUiEditBlocked =
      gbkUiAudit.nonUtf8ReadOnly && gbkUiAudit.editAttempt === false && uiSaveGbkOk === false;
    report.nonUtf8EncodingGuard.gbkHexAfterUiAttempts = fs
      .readFileSync(gbkPath)
      .toString('hex');

    // UTF-16LE verification
    const utf16Read = manager.workspaceFileService.readFile({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'utf16-legacy.txt'
    });
    const utf16Write = manager.workspaceFileService.writeFile({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'utf16-legacy.txt',
      content: `${utf16Read.content}x`,
      expectedSha256: utf16Read.sha256
    });
    report.nonUtf8EncodingGuard.utf16NonUtf8ReadOnly =
      !utf16Read.isBinary &&
      Boolean(utf16Read.nonUtf8ReadOnly) &&
      utf16Read.content === '你好UTF16\n' &&
      !utf16Write.ok;
    report.nonUtf8EncodingGuard.utf16BytesPreserved100Pct = fs
      .readFileSync(utf16Path)
      .equals(utf16Bytes);

    // UTF-8 normal read/write lossless verification
    const utf8Read = manager.workspaceFileService.readFile({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'utf8-modern.txt'
    });
    const utf8Write = manager.workspaceFileService.writeFile({
      cageId: cageAId,
      mountId: mountAId,
      relativePath: 'utf8-modern.txt',
      content: `${utf8Read.content}追加行x\n`,
      expectedSha256: utf8Read.sha256
    });
    report.nonUtf8EncodingGuard.utf8RoundTripLossless =
      !utf8Read.nonUtf8ReadOnly &&
      utf8Write.ok === true &&
      fs.readFileSync(utf8Path, 'utf8') === '正常UTF-8内容 🚀\n追加行x\n';

    if (
      report.nonUtf8EncodingGuard.gbkReadContent !== '中文\n' ||
      report.nonUtf8EncodingGuard.gbkReadContent.includes('\ufffd') ||
      !report.nonUtf8EncodingGuard.gbkNonUtf8ReadOnly ||
      !report.nonUtf8EncodingGuard.gbkServiceWriteBlocked ||
      !report.nonUtf8EncodingGuard.gbkForceWriteBlocked ||
      report.nonUtf8EncodingGuard.gbkHexAfterServiceWriteAttempts !== 'd6d0cec40a' ||
      report.nonUtf8EncodingGuard.gbkHexAfterUiAttempts !== 'd6d0cec40a' ||
      report.nonUtf8EncodingGuard.gbkHexAfterUiAttempts.includes('efbfbd') ||
      !report.nonUtf8EncodingGuard.gbkUiBannerShown ||
      !report.nonUtf8EncodingGuard.gbkUiEditBlocked ||
      !report.nonUtf8EncodingGuard.utf16NonUtf8ReadOnly ||
      !report.nonUtf8EncodingGuard.utf16BytesPreserved100Pct ||
      !report.nonUtf8EncodingGuard.utf8RoundTripLossless
    ) {
      errors.push(
        `P1 Non-UTF-8 encoding protection failed: ${JSON.stringify(
          report.nonUtf8EncodingGuard
        )}`
      );
    }

    // =========================================================================
    // 3. P1: Switching Cages Clears `pendingDelete` & Prevents Deleting Wrong Cage's File
    // =========================================================================
    const notesAPath = path.join(dirA, 'notes.txt');
    const notesBPath = path.join(dirB, 'notes.txt');
    fs.writeFileSync(notesAPath, 'NOTES_BELONGING_TO_CAGE_A\n', 'utf8');
    fs.writeFileSync(notesBPath, 'NOTES_BELONGING_TO_CAGE_B\n', 'utf8');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="notes.txt"]'))`,
        true
      )) as boolean;
    }, 4000, 'Cage A notes.txt visible');

    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const row = document.querySelector('[data-testid="filetree-node"][data-rel-path="notes.txt"]');
        row?.querySelector('[data-testid="filetree-action-delete"]')?.click();
        return true;
      })()`,
      true
    );

    const confirmBarA = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const bar = document.querySelector('[data-testid="filetree-delete-confirm-bar"]');
          const btn = document.querySelector('[data-testid="filetree-delete-confirm-btn"]');
          if (!bar || !btn) return null;
          window.__guluCapturedStaleDeleteBtn = btn;
          const txt = bar.textContent || '';
          return {
            txt,
            includesMeta:
              txt.includes('India Alpha') &&
              txt.includes('proj-a') &&
              txt.includes('notes.txt')
          };
        })()`,
        true
      )) as { txt: string; includesMeta: boolean } | null;
    }, 4000, 'Cage A notes.txt delete confirmation bar');

    report.switchCageClearsPendingDelete.confirmBarShownInCageA = true;
    report.switchCageClearsPendingDelete.confirmBarIncludedCageAndMountAndPath =
      confirmBarA.includesMeta;

    // Switch to Cage B while delete confirm bar was open on Cage A, and even invoke click on the captured button ref!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="cage-switch-${cageBId}"]')?.click();
        return true;
      })()`,
      true
    );

    const clearedAfterSwitch = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const active = document.querySelector('[data-testid="cage-switch-${cageBId}"]')?.getAttribute('aria-selected') === 'true';
          if (!active) return null;
          const barExists = Boolean(document.querySelector('[data-testid="filetree-delete-confirm-bar"]'));
          if (window.__guluCapturedStaleDeleteBtn) {
            try { window.__guluCapturedStaleDeleteBtn.click(); } catch (_) {}
            delete window.__guluCapturedStaleDeleteBtn;
          }
          return { barCleared: !barExists };
        })()`,
        true
      )) as { barCleared: boolean } | null;
    }, 5000, 'switch to Cage B & clear pendingDelete');

    await sleep(120);
    report.switchCageClearsPendingDelete.confirmBarClearedImmediatelyOnSwitchToB =
      clearedAfterSwitch.barCleared;
    report.switchCageClearsPendingDelete.cageANotesIntact =
      fs.existsSync(notesAPath) &&
      fs.readFileSync(notesAPath, 'utf8') === 'NOTES_BELONGING_TO_CAGE_A\n';
    report.switchCageClearsPendingDelete.cageBNotesIntact =
      fs.existsSync(notesBPath) &&
      fs.readFileSync(notesBPath, 'utf8') === 'NOTES_BELONGING_TO_CAGE_B\n';

    if (
      !report.switchCageClearsPendingDelete.confirmBarIncludedCageAndMountAndPath ||
      !report.switchCageClearsPendingDelete.confirmBarClearedImmediatelyOnSwitchToB ||
      !report.switchCageClearsPendingDelete.cageANotesIntact ||
      !report.switchCageClearsPendingDelete.cageBNotesIntact
    ) {
      errors.push(
        `Switch-cage pendingDelete guard failed: ${JSON.stringify(
          report.switchCageClearsPendingDelete
        )}`
      );
    }

    // =========================================================================
    // 4. Right-Click Delete Cage Confirmation & Quit / Unmount / Delete Draft Guards
    // =========================================================================
    // On Cage B, open `bg-draft.ts`, make it dirty in Monaco, and spawn 1 live PTY session
    const bgDraftPath = path.join(dirB, 'bg-draft.ts');
    fs.writeFileSync(bgDraftPath, 'export const v = 1;\n', 'utf8');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-b"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="bg-draft.ts"]'))`,
        true
      )) as boolean;
    }, 4000, 'bg-draft.ts visible in Cage B');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="bg-draft.ts"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
          return Boolean(d && d.activeRelativePath === 'bg-draft.ts' && d.contentKind === 'text' && d.mounted && d.lineCount > 0);
        })()`,
        true
      )) as boolean;
    }, 4000, 'bg-draft.ts loaded in Monaco');

    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const v = "UNSAVED_IN_BG_CAGE_B";'); true;`,
      true
    );
    const ptyB = await manager.ptyManager.createSession({
      cageId: cageBId,
      preset: 'bash',
      cols: 80,
      rows: 24
    });
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(
          ptyB.sessionId
        )}))`,
        true
      )) as boolean;
    }, 5000, 'ptyB mounted in Cage B before right-click delete');

    // 4A. Right-click Cage B -> choose 'delete' -> MUST show secondary confirmation modal & NOT delete directly!
    queueNextCageContextMenuActionForVerify('delete');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="cage-switch-${cageBId}"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); true;`,
      true
    );

    const delModalAudit = await waitForCondition(async () => {
      if (manager.getMountedView() !== null) {
        return null;
      }
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const modal = document.querySelector('[data-testid="delete-cage-confirm-modal"]');
          if (!modal) return null;
          const nameTxt = document.querySelector('[data-testid="delete-cage-confirm-name"]')?.textContent || '';
          const ptyTxt = document.querySelector('[data-testid="delete-cage-active-pty-count"]')?.textContent || '';
          const dirtyTxt = document.querySelector('[data-testid="delete-cage-dirty-count"]')?.textContent || '';
          const macNotice = document.querySelector('[data-testid="delete-cage-mac-mount-notice"]')?.textContent || '';
          const purgeWarn = document.querySelector('[data-testid="delete-cage-purge-warning"]')?.textContent || '';
          const cancelBtn = document.querySelector('[data-testid="delete-cage-cancel-btn"]');
          return {
            nameOk: nameTxt.includes('US Beta'),
            ptyCount: Number(ptyTxt.trim()),
            dirtyCount: Number(dirtyTxt.trim()),
            hasDistinction: macNotice.includes('仅卸载') && purgeWarn.includes('彻底删除'),
            cancelFocused: Boolean(cancelBtn && document.activeElement === cancelBtn)
          };
        })()`,
        true
      )) as {
        nameOk: boolean;
        ptyCount: number;
        dirtyCount: number;
        hasDistinction: boolean;
        cancelFocused: boolean;
      } | null;
    }, 5000, 'delete-cage-confirm-modal opened');

    report.deleteCageAndUnsavedDraftGuards.rightClickDeleteDidNotDeleteDirectly =
      Boolean(profileStore.getProfile(cageBId));
    report.deleteCageAndUnsavedDraftGuards.confirmModalShowedNamePtyAndDraftCounts =
      delModalAudit.nameOk &&
      delModalAudit.ptyCount >= 1 &&
      delModalAudit.dirtyCount === 1 &&
      delModalAudit.hasDistinction;
    report.deleteCageAndUnsavedDraftGuards.confirmModalWebViewYieldedZeroOcclusion =
      manager.getMountedView() === null;
    report.deleteCageAndUnsavedDraftGuards.confirmModalDefaultCancelFocused =
      delModalAudit.cancelFocused;

    // Click Cancel on delete cage confirmation
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="delete-cage-cancel-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `!document.querySelector('[data-testid="delete-cage-confirm-modal"]')`,
        true
      )) as boolean;
    }, 3000, 'delete-cage-confirm-modal dismissed');
    report.deleteCageAndUnsavedDraftGuards.cageSurvivedCancel = Boolean(
      profileStore.getProfile(cageBId)
    );
    await manager.ptyManager.closeSessionAsync(ptyB.sessionId).catch(() => {});

    // 4B. Switch back to Cage A so Cage B is now a BACKGROUND unselected cage with dirty `bg-draft.ts`!
    // Trigger `mainWindow.close()` -> verify quit interception catches background Cage B's dirty draft,
    // stays open when Save fails due to conflict, and stays open when Cancelled!
    manager.switchCage(cageAId);
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="cage-switch-${cageAId}"]')?.getAttribute('aria-selected') === 'true'`,
        true
      )) as boolean;
    }, 3000, 'switched back to Cage A');

    // Modify `bg-draft.ts` externally on disk so "Save All & Continue" encounters a conflict & fails
    fs.writeFileSync(bgDraftPath, 'export const v = "EXTERNAL_DISK_CONFLICT";\n', 'utf8');

    setSuppressQuitExitForVerifyTest(true);
    try {
      mainWindow.close();

      const quitModalShown = await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `(() => {
            const m = document.querySelector('[data-testid="unsaved-drafts-guard-modal"][data-guard-kind="quit-app"]');
            if (!m) return null;
            const item = m.querySelector('[data-testid="unsaved-draft-item"][data-cage-id="${cageBId}"][data-rel-path="bg-draft.ts"]');
            return item ? { text: item.textContent || '' } : null;
          })()`,
          true
        )) as { text: string } | null;
      }, 5000, 'quit-app unsaved drafts guard modal showing background Cage B draft');

      report.deleteCageAndUnsavedDraftGuards.quitInterceptedBackgroundCageDirtyDraft =
        !mainWindow.isDestroyed() && quitModalShown.text.includes('后台笼');

      // Click "保存全部并继续" -> must fail because of external conflict and STAY OPEN!
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="unsaved-guard-save-all-btn"]')?.click(); true;`,
        true
      );

      const saveFailedBanner = await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `(() => {
            const errEl = document.querySelector('[data-testid="unsaved-guard-error-banner"]');
            return errEl ? (errEl.textContent || '') : null;
          })()`,
          true
        )) as string | null;
      }, 5000, 'unsaved-guard-error-banner after failed save on quit');

      report.deleteCageAndUnsavedDraftGuards.quitSaveFailureStayedOpenWithoutQuitting =
        !mainWindow.isDestroyed() && saveFailedBanner.includes('bg-draft.ts');

      // Click "取消" -> settles quit guard with `proceed: false` and keeps Cage B's draft alive!
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="unsaved-guard-cancel-btn"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        const outcome = getLastQuitGuardOutcome();
        return outcome && outcome.proceed === false ? outcome : null;
      }, 4000, 'quit guard cancelled outcome');

      const bgDraftStillDirty = (await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.listDirtyDrafts({ cageId: ${JSON.stringify(cageBId)} }).length === 1`,
        true
      )) as boolean;
      report.deleteCageAndUnsavedDraftGuards.quitCancelKeptAppOpenAndDraftAlive =
        !mainWindow.isDestroyed() && bgDraftStillDirty;
    } finally {
      setSuppressQuitExitForVerifyTest(false);
    }

    // Discard Cage B's conflicted draft cleanly now that 4B is verified
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        window.__guluMonacoDiagnostics.requestCloseTabByKey(${JSON.stringify(
          `${cageBId}::${mountBId}::bg-draft.ts`
        )});
        return true;
      })()`,
      true
    );
    manager.switchCage(cageBId);
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-close-discard-btn"]'))`,
        true
      )) as boolean;
    }, 3000, 'Cage B close discard btn');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-close-discard-btn"]')?.click(); true;`,
      true
    );
    manager.switchCage(cageAId);

    // 4C. Unmount Directory Interception ("保存全部并继续" saves dirty draft before unmounting!)
    const unmountDraftPath = path.join(dirA, 'unmount-guard.ts');
    fs.writeFileSync(unmountDraftPath, 'export const saved = false;\n', 'utf8');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="unmount-guard.ts"]'))`,
        true
      )) as boolean;
    }, 4000, 'unmount-guard.ts in filetree');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="unmount-guard.ts"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
          return Boolean(d && d.activeRelativePath === 'unmount-guard.ts' && d.contentKind === 'text' && d.mounted && d.lineCount > 0);
        })()`,
        true
      )) as boolean;
    }, 4000, 'unmount-guard.ts open');
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const saved = true;'); true;`,
      true
    );

    queueNextWorkspaceContextMenuActionForVerify('unmount');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-mount-header-proj-a"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); true;`,
      true
    );

    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="unsaved-drafts-guard-modal"][data-guard-kind="unmount-dir"]'))`,
        true
      )) as boolean;
    }, 4000, 'unmount-dir unsaved drafts guard modal');

    // Assert mount is STILL mounted while modal is intercepting
    const stillMountedDuringGuard =
      (profileStore.getProfile(cageAId)?.workspaceMounts.length ?? 0) === 1;

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="unsaved-guard-save-all-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (profileStore.getProfile(cageAId)?.workspaceMounts.length ?? 1) === 0
        ? true
        : null;
    }, 5000, 'proj-a unmounted after Save All & Continue');

    report.deleteCageAndUnsavedDraftGuards.unmountInterceptedAndSavedBeforeUnmount =
      stillMountedDuringGuard &&
      fs.readFileSync(unmountDraftPath, 'utf8') === 'export const saved = true;\n';

    // Re-mount `proj-a` back onto Cage A for subsequent tests
    const remountedProfileA = await manager.addCageWorkspaceMount(cageAId, {
      id: mountAId,
      name: 'proj-a',
      hostPath: dirA,
      readOnly: false
    });
    if (remountedProfileA.workspaceMounts.length !== 1) {
      throw new Error('Failed re-mounting proj-a');
    }

    // 4D. Delete Cage Unsaved Draft Interception (temp Cage C -> saves dirty file to Mac folder before deleting cage)
    const cageCId = 'cage-c-627';
    const cDraftPath = path.join(dirC, 'c-draft.ts');
    fs.writeFileSync(cDraftPath, 'export const c = 0;\n', 'utf8');
    await manager.createCageProfile({
      id: cageCId,
      name: 'JP Temp',
      countryCode: 'JP',
      timezone: 'Asia/Tokyo',
      locale: 'ja-JP',
      acceptLanguage: 'ja-JP,ja;q=0.9',
      startUrl: MOCK_INSPECT_URL,
      proxy: { mode: 'single', protocol: 'mock', host: 'jp', port: 0 },
      workspaceMounts: [{ name: 'proj-c', hostPath: dirC, readOnly: false }]
    });
    await manager.activateCage(cageCId, MOCK_INSPECT_URL);
    manager.switchCage(cageCId);

    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="c-draft.ts"]'))`,
        true
      )) as boolean;
    }, 5000, 'c-draft.ts in Cage C filetree');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="c-draft.ts"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
          return Boolean(d && d.activeRelativePath === 'c-draft.ts' && d.contentKind === 'text' && d.mounted && d.lineCount > 0);
        })()`,
        true
      )) as boolean;
    }, 4000, 'c-draft.ts open');
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const c = 777;'); true;`,
      true
    );

    queueNextCageContextMenuActionForVerify('delete');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="cage-switch-${cageCId}"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="delete-cage-confirm-btn"]'))`,
        true
      )) as boolean;
    }, 4000, 'Cage C delete confirm btn');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="delete-cage-confirm-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="unsaved-drafts-guard-modal"][data-guard-kind="delete-cage"]'))`,
        true
      )) as boolean;
    }, 4000, 'Cage C delete-cage unsaved draft guard modal');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="unsaved-guard-save-all-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      const guardErr = (await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="unsaved-guard-error-banner"]')?.textContent || null`,
        true
      )) as string | null;
      if (guardErr) {
        throw new Error(`Unsaved guard save failed unexpectedly: ${guardErr}`);
      }
      return profileStore.getProfile(cageCId) === null ? true : null;
    }, 8000, 'Cage C deleted after saving draft');

    report.deleteCageAndUnsavedDraftGuards.deleteCageInterceptedAndSavedToMacDirBeforePurge =
      !profileStore.getProfile(cageCId) &&
      fs.existsSync(cDraftPath) &&
      fs.readFileSync(cDraftPath, 'utf8') === 'export const c = 777;\n';

    if (
      !report.deleteCageAndUnsavedDraftGuards.rightClickDeleteDidNotDeleteDirectly ||
      !report.deleteCageAndUnsavedDraftGuards.confirmModalShowedNamePtyAndDraftCounts ||
      !report.deleteCageAndUnsavedDraftGuards.confirmModalWebViewYieldedZeroOcclusion ||
      !report.deleteCageAndUnsavedDraftGuards.confirmModalDefaultCancelFocused ||
      !report.deleteCageAndUnsavedDraftGuards.cageSurvivedCancel ||
      !report.deleteCageAndUnsavedDraftGuards.quitInterceptedBackgroundCageDirtyDraft ||
      !report.deleteCageAndUnsavedDraftGuards.quitSaveFailureStayedOpenWithoutQuitting ||
      !report.deleteCageAndUnsavedDraftGuards.quitCancelKeptAppOpenAndDraftAlive ||
      !report.deleteCageAndUnsavedDraftGuards.unmountInterceptedAndSavedBeforeUnmount ||
      !report.deleteCageAndUnsavedDraftGuards.deleteCageInterceptedAndSavedToMacDirBeforePurge
    ) {
      errors.push(
        `Delete-cage & unsaved-draft guards failed: ${JSON.stringify(
          report.deleteCageAndUnsavedDraftGuards
        )}`
      );
    }

    manager.switchCage(cageAId);

    // =========================================================================
    // 5. Monaco 3 High-Risk Edge Cases
    // =========================================================================
    // Edge Case ①: External delete on unsaved dirty file -> clicking `×` or banner close MUST NOT drop draft!
    const extDelPath = path.join(dirA, 'ext-del-draft.ts');
    fs.writeFileSync(extDelPath, 'export const draft = "initial";\n', 'utf8');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="ext-del-draft.ts"]'))`,
        true
      )) as boolean;
    }, 4000, 'ext-del-draft.ts in filetree');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="ext-del-draft.ts"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
          return Boolean(d && d.activeRelativePath === 'ext-del-draft.ts' && d.contentKind === 'text' && d.mounted && d.lineCount > 0);
        })()`,
        true
      )) as boolean;
    }, 4000, 'ext-del-draft.ts opened');
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const draft = "PRECIOUS_MEMORY_DRAFT";'); true;`,
      true
    );

    // Delete file externally on host disk
    fs.unlinkSync(extDelPath);
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-deleted-banner"]') && window.__guluMonacoDiagnostics.getActiveDiagnostic().diskDeleted)`,
        true
      )) as boolean;
    }, 5000, 'monaco-deleted-banner shown on dirty file');

    // Click tab `×` -> MUST show close confirm bar & preserve draft
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-file-tab"][data-rel-path="ext-del-draft.ts"] [data-testid="monaco-tab-close-btn"]')?.click(); true;`,
      true
    );
    const tabCloseProtected = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const bar = document.querySelector('[data-testid="monaco-close-confirm-bar"]');
          const d = window.__guluMonacoDiagnostics.getActiveDiagnostic();
          return Boolean(bar && d.activeRelativePath === 'ext-del-draft.ts' && d.value.includes('PRECIOUS_MEMORY_DRAFT'));
        })()`,
        true
      )) as boolean;
    }, 3000, 'tab close intercepted on externally deleted dirty file');
    report.monacoThreeEdgeCases.externalDeleteTabCloseKeptDraft = tabCloseProtected;

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-close-cancel-btn"]')?.click(); true;`,
      true
    );

    // Click deleted banner's close button -> MUST ALSO show close confirm bar & preserve draft!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-deleted-close-btn"]')?.click(); true;`,
      true
    );
    const bannerCloseProtected = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const bar = document.querySelector('[data-testid="monaco-close-confirm-bar"]');
          const d = window.__guluMonacoDiagnostics.getActiveDiagnostic();
          return Boolean(bar && d.activeRelativePath === 'ext-del-draft.ts' && d.value.includes('PRECIOUS_MEMORY_DRAFT'));
        })()`,
        true
      )) as boolean;
    }, 3000, 'deleted banner close intercepted on dirty file');
    report.monacoThreeEdgeCases.externalDeleteBannerCloseKeptDraft = bannerCloseProtected;

    // Click "恢复写入磁盘并关闭" -> restores precious draft back onto disk & closes tab!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-close-save-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      const openTabs = (await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.listOpenTabs(${JSON.stringify(cageAId)})`,
        true
      )) as Array<{ relativePath: string }>;
      return !openTabs.some((t) => t.relativePath === 'ext-del-draft.ts') ? true : null;
    }, 4000, 'ext-del-draft.ts restored and closed');
    report.monacoThreeEdgeCases.externalDeleteResaveAndCloseRestoredToDisk =
      fs.existsSync(extDelPath) &&
      fs.readFileSync(extDelPath, 'utf8') ===
        'export const draft = "PRECIOUS_MEMORY_DRAFT";\n';

    // Edge Case ②: Rename `a.ts -> b.ts`, then create brand-new `a.ts` -> zero model disposal / cross-talk!
    const fileAPath = path.join(dirA, 'a.ts');
    const fileBPath = path.join(dirA, 'b.ts');
    fs.writeFileSync(fileAPath, 'export const origin = "first-a";\n', 'utf8');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="a.ts"]'))`,
        true
      )) as boolean;
    }, 4000, 'initial a.ts in filetree');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="a.ts"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
          return Boolean(d && d.activeRelativePath === 'a.ts' && d.contentKind === 'text' && d.mounted && d.lineCount > 0);
        })()`,
        true
      )) as boolean;
    }, 4000, 'initial a.ts opened');
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const movedToB = "unsaved-before-rename";'); true;`,
      true
    );

    // Rename `a.ts -> b.ts` via FileTree UI inline rename
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="a.ts"] [data-testid="filetree-action-rename"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-inline-rename-input"]'))`,
        true
      )) as boolean;
    }, 3000, 'rename input for a.ts');
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const inp = document.querySelector('[data-testid="filetree-inline-rename-input"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'b.ts');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
      true
    );
    await sleep(40);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-inline-rename-submit"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics?.getActiveDiagnostic()?.activeRelativePath === 'b.ts'`,
        true
      )) as boolean;
    }, 4000, 'tab renamed to b.ts');

    // Create brand-new `a.ts` and open it in Monaco
    fs.writeFileSync(fileAPath, 'export const brandNewA = 1;\n', 'utf8');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="a.ts"]'))`,
        true
      )) as boolean;
    }, 4000, 'brand new a.ts in filetree');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="a.ts"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
          return Boolean(d && d.activeRelativePath === 'a.ts' && d.contentKind === 'text' && d.mounted && d.lineCount > 0);
        })()`,
        true
      )) as boolean;
    }, 4000, 'brand new a.ts opened');

    // Edit & save new `a.ts`
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const brandNewA = 2027;');`,
      true
    );
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.saveActiveTab()`,
      true
    );

    // Switch back to `b.ts` tab, verify its buffer survived 100% intact, append a line & save `b.ts`!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-file-tab"][data-rel-path="b.ts"]')?.click(); true;`,
      true
    );
    const bDiagAfterNewA = await waitForCondition(async () => {
      const d = (await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.getActiveDiagnostic()`,
        true
      )) as { activeRelativePath: string; value: string; isDirty: boolean };
      return d.activeRelativePath === 'b.ts' ? d : null;
    }, 3000, 'switched back to b.ts');

    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.appendTextToTab(${JSON.stringify(
        `${cageAId}::${mountAId}::b.ts`
      )}, 'export const secondLineB = true;\\n');`,
      true
    );
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.saveActiveTab()`,
      true
    );

    report.monacoThreeEdgeCases.finalDiskAContent = fs.readFileSync(fileAPath, 'utf8');
    report.monacoThreeEdgeCases.finalDiskBContent = fs.readFileSync(fileBPath, 'utf8');
    report.monacoThreeEdgeCases.renameAToBThenNewANoModelCrossTalk =
      bDiagAfterNewA.value === 'export const movedToB = "unsaved-before-rename";\n' &&
      bDiagAfterNewA.isDirty === true &&
      report.monacoThreeEdgeCases.finalDiskAContent === 'export const brandNewA = 2027;\n' &&
      report.monacoThreeEdgeCases.finalDiskBContent ===
        'export const movedToB = "unsaved-before-rename";\nexport const secondLineB = true;\n';

    // Edge Case ③: Continue typing during async "Save & Close" -> MUST keep tab open & dirty without losing new line!
    const racePath = path.join(dirA, 'race-save.ts');
    fs.writeFileSync(racePath, 'line0\n', 'utf8');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="race-save.ts"]'))`,
        true
      )) as boolean;
    }, 4000, 'race-save.ts in filetree');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="race-save.ts"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
          return Boolean(d && d.activeRelativePath === 'race-save.ts' && d.contentKind === 'text' && d.mounted && d.lineCount > 0);
        })()`,
        true
      )) as boolean;
    }, 4000, 'race-save.ts opened');
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.replaceLineText(1, 'line1_saved_snapshot'); true;`,
      true
    );

    const raceTabKey = `${cageAId}::${mountAId}::race-save.ts`;
    let interceptedDelayedWrite = false;
    (
      manager.workspaceFileService as unknown as {
        writeFile: typeof manager.workspaceFileService.writeFile;
      }
    ).writeFile = ((input) => {
      if (!interceptedDelayedWrite && input.relativePath === 'race-save.ts') {
        interceptedDelayedWrite = true;
        return new Promise((resolve) => {
          setTimeout(() => {
            void mainWindow.webContents
              .executeJavaScript(
                `window.__guluMonacoDiagnostics.appendTextToTab(${JSON.stringify(
                  raceTabKey
                )}, 'line2_typed_mid_save\\n')`,
                true
              )
              .then(() => {
                resolve(originalWriteFile(input));
              });
          }, 80);
        }) as unknown as ReturnType<typeof manager.workspaceFileService.writeFile>;
      }
      return originalWriteFile(input);
    }) as typeof manager.workspaceFileService.writeFile;

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-file-tab"][data-rel-path="race-save.ts"] [data-testid="monaco-tab-close-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="monaco-close-save-btn"]'))`,
        true
      )) as boolean;
    }, 3000, 'race-save close-save-btn');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="monaco-close-save-btn"]')?.click(); true;`,
      true
    );

    const afterMidSaveType = await waitForCondition(async () => {
      if (!interceptedDelayedWrite) return null;
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const barStillOpen = Boolean(document.querySelector('[data-testid="monaco-close-confirm-bar"]'));
          if (barStillOpen) return null;
          const tabs = window.__guluMonacoDiagnostics.listOpenTabs(${JSON.stringify(cageAId)});
          const t = tabs.find((x) => x.relativePath === 'race-save.ts');
          if (!t) return { stayedOpen: false, isDirty: false, value: '' };
          return { stayedOpen: true, isDirty: t.isDirty, value: t.value };
        })()`,
        true
      )) as { stayedOpen: boolean; isDirty: boolean; value: string } | null;
    }, 5000, 'race-save write completed while user typed mid-save');

    (
      manager.workspaceFileService as unknown as {
        writeFile: typeof manager.workspaceFileService.writeFile;
      }
    ).writeFile = originalWriteFile;

    report.monacoThreeEdgeCases.typingDuringSaveAndCloseKeptTabOpenAndDirty =
      afterMidSaveType.stayedOpen && afterMidSaveType.isDirty;
    report.monacoThreeEdgeCases.typingDuringSavePreservedNewLine =
      afterMidSaveType.value === 'line1_saved_snapshot\nline2_typed_mid_save\n';

    // Save the remaining dirty line so all tabs are clean
    await mainWindow.webContents.executeJavaScript(
      `window.__guluMonacoDiagnostics.saveActiveTab()`,
      true
    );

    if (
      !report.monacoThreeEdgeCases.externalDeleteTabCloseKeptDraft ||
      !report.monacoThreeEdgeCases.externalDeleteBannerCloseKeptDraft ||
      !report.monacoThreeEdgeCases.externalDeleteResaveAndCloseRestoredToDisk ||
      !report.monacoThreeEdgeCases.renameAToBThenNewANoModelCrossTalk ||
      !report.monacoThreeEdgeCases.typingDuringSaveAndCloseKeptTabOpenAndDirty ||
      !report.monacoThreeEdgeCases.typingDuringSavePreservedNewLine
    ) {
      errors.push(
        `Monaco 3 edge-case verification failed: ${JSON.stringify(
          report.monacoThreeEdgeCases
        )}`
      );
    }

    // =========================================================================
    // 6. Hibernation (3 Tabs) -> Direct `⌘T` / `createTab` -> All 4 Tabs Preserved
    //    + Sidebar Online Count Excludes Hibernated Cages
    // =========================================================================
    // Open 2 additional tabs on Cage A (total 3 tabs: tab1, tab2, tab3)
    await manager.navigateActiveTab(`${MOCK_INSPECT_URL}?p=1`, cageAId);
    await manager.createTab(cageAId, `${MOCK_INSPECT_URL}?p=2`, true);
    await manager.createTab(cageAId, `${MOCK_INSPECT_URL}?p=3`, true);

    report.hibernationCreateTabAndOnlineCount.tabsBeforeHibernate =
      manager.getManagedCage(cageAId).tabs.length;

    const countBothAwake = await waitForCondition(async () => {
      const txt = (await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="sidebar-online-cage-count"]')?.textContent?.trim() || ''`,
        true
      )) as string;
      return txt === '2 / 2' ? txt : null;
    }, 4000, 'sidebar online count 2 / 2');
    report.hibernationCreateTabAndOnlineCount.onlineCountBothAwake = countBothAwake;

    // Hibernate Cage A -> verify sidebar online count drops to `1 / 2`!
    await manager.hibernateCage(cageAId);
    const countOneHibernated = await waitForCondition(async () => {
      const txt = (await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="sidebar-online-cage-count"]')?.textContent?.trim() || ''`,
        true
      )) as string;
      return txt === '1 / 2' ? txt : null;
    }, 4000, 'sidebar online count 1 / 2 when Cage A hibernated');
    report.hibernationCreateTabAndOnlineCount.onlineCountWithOneHibernated =
      countOneHibernated;

    // Directly trigger `createTab` while Cage A is hibernated (exact `⌘T` path)!
    await manager.createTab(cageAId, `${MOCK_INSPECT_URL}?p=4`, true);
    const cageAAfterCreate = manager.getManagedCage(cageAId);
    const urlsAfterCreate = cageAAfterCreate.tabs.map((t) => t.url);
    report.hibernationCreateTabAndOnlineCount.tabsAfterCreateTabWhileHibernated =
      urlsAfterCreate.length;
    report.hibernationCreateTabAndOnlineCount.restoredAndAppendedUrlsOrdered =
      urlsAfterCreate.length === 4 &&
      urlsAfterCreate[0].endsWith('?p=1') &&
      urlsAfterCreate[1].endsWith('?p=2') &&
      urlsAfterCreate[2].endsWith('?p=3') &&
      urlsAfterCreate[3].endsWith('?p=4');

    if (
      report.hibernationCreateTabAndOnlineCount.tabsBeforeHibernate !== 3 ||
      report.hibernationCreateTabAndOnlineCount.onlineCountBothAwake !== '2 / 2' ||
      report.hibernationCreateTabAndOnlineCount.onlineCountWithOneHibernated !== '1 / 2' ||
      report.hibernationCreateTabAndOnlineCount.tabsAfterCreateTabWhileHibernated !== 4 ||
      !report.hibernationCreateTabAndOnlineCount.restoredAndAppendedUrlsOrdered
    ) {
      errors.push(
        `Hibernation + createTab / sidebar online count check failed: ${JSON.stringify(
          report.hibernationCreateTabAndOnlineCount
        )}`
      );
    }

    // =========================================================================
    // 7. Hibernate Cage B + System `suspend/resume` + Injected Single-Cage Fault on Cage A
    //    + Manual Kill Switch Preservation Across Hibernate + Sleep/Wake
    // =========================================================================
    // Ensure Cage B container is started before hibernating so both Web & CLI wake cleanly
    await manager.startCageContainer(cageBId);
    await manager.hibernateCage(cageBId);

    let injectedCageAFaultCount = 0;
    (
      engineClient as unknown as {
        reconnectGateway: typeof engineClient.reconnectGateway;
      }
    ).reconnectGateway = (async (req) => {
      if (req.cage_id === cageAId && injectedCageAFaultCount < 2) {
        injectedCageAFaultCount += 1;
        throw new Error('Injected single-cage RPC fault on Cage A during resume');
      }
      return originalReconnectGateway(req);
    }) as typeof engineClient.reconnectGateway;

    await manager.handlePowerEvent('suspend', { source: 'verify-627' });
    await manager.handlePowerEvent('resume', { source: 'verify-627' });

    // Restore original `reconnectGateway`
    (
      engineClient as unknown as {
        reconnectGateway: typeof engineClient.reconnectGateway;
      }
    ).reconnectGateway = originalReconnectGateway;

    const snapAfterFaultyResume = manager.getSnapshot();
    report.hibernateSuspendResumeAndFaultIsolation.injectedFaultOnCageACaughtWithoutAbort =
      injectedCageAFaultCount >= 1 &&
      snapAfterFaultyResume.cages[cageAId]?.networkHealth.state === 'sleep_guard_blocked';
    report.hibernateSuspendResumeAndFaultIsolation.powerStateRevalidatingResetToFalse =
      snapAfterFaultyResume.powerState?.revalidating === false &&
      snapAfterFaultyResume.powerState?.suspended === false;
    report.hibernateSuspendResumeAndFaultIsolation.healthMonitorNotStuckPaused =
      manager.healthMonitor.isPaused() === false;

    // Recover Cage A via hot-reconnect, confirm `checkAllEligibleCages()` actually executes (>0 checked, NOT paused!),
    // then switch/wake Cage B and assert `sleep_guard` auto-clears!
    await manager.reconnectCage({ cageId: cageAId });
    const postResumePeriodicChecks = await manager.healthMonitor.checkAllEligibleCages();
    report.hibernateSuspendResumeAndFaultIsolation.healthMonitorNotStuckPaused =
      manager.healthMonitor.isPaused() === false &&
      postResumePeriodicChecks.some((r) => r.cageId === cageAId && r.checked === true);
    await manager.switchCageAndActivateIfIdle(cageBId);

    const cageBAfterWake = manager.getManagedCage(cageBId);
    report.hibernateSuspendResumeAndFaultIsolation.hibernatedCageBAutoClearedSleepGuardOnWake =
      !cageBAfterWake.hibernated &&
      !cageBAfterWake.killSwitchEngaged &&
      !cageBAfterWake.killSwitchReasons.includes('sleep_guard') &&
      cageBAfterWake.networkHealth.state === 'healthy';

    if (cageBAfterWake.tabs.length > 0) {
      const wcB = cageBAfterWake.tabs[0].view.webContents;
      await waitForWebContentsLoaded(wcB);
      const webProbeB = (await wcB.executeJavaScript(
        `(async () => {
          const r = await fetch(${JSON.stringify(MOCK_JSON_URL)}, { cache: 'no-store' });
          if (!r.ok) return null;
          return r.json();
        })()`,
        true
      )) as { country?: string } | null;
      report.hibernateSuspendResumeAndFaultIsolation.cageBWebFetchAfterWakeOk =
        webProbeB?.country === 'US';
    }

    const cliProbeB = await engineClient.execInCage({
      cage_id: cageBId,
      argv: ['curl', '-fsS', '--connect-timeout', '4', '--max-time', '6', MOCK_JSON_URL],
      timeout_s: 8
    });
    report.hibernateSuspendResumeAndFaultIsolation.cageBCliCurlAfterWakeOk =
      cliProbeB.exit_code === 0 && cliProbeB.stdout.includes('"US"');

    // Also verify manual Kill Switch strictly survives `hibernate -> suspend -> resume -> wake`!
    await manager.setKillSwitch(cageBId, true);
    await manager.hibernateCage(cageBId);
    await manager.handlePowerEvent('suspend', { source: 'verify-627-manual-ks' });
    await manager.handlePowerEvent('resume', { source: 'verify-627-manual-ks' });
    await manager.wakeCage(cageBId);
    const cageBManualCheck = manager.getManagedCage(cageBId);
    report.hibernateSuspendResumeAndFaultIsolation.manualKillSwitchStrictlyPreservedAcrossHibernateAndSleep =
      cageBManualCheck.manualKillSwitchEngaged === true &&
      cageBManualCheck.killSwitchEngaged === true &&
      !cageBManualCheck.killSwitchReasons.includes('sleep_guard') &&
      cageBManualCheck.killSwitchReasons.includes('manual');
    await manager.setKillSwitch(cageBId, false);

    if (
      !report.hibernateSuspendResumeAndFaultIsolation.injectedFaultOnCageACaughtWithoutAbort ||
      !report.hibernateSuspendResumeAndFaultIsolation.powerStateRevalidatingResetToFalse ||
      !report.hibernateSuspendResumeAndFaultIsolation.healthMonitorNotStuckPaused ||
      !report.hibernateSuspendResumeAndFaultIsolation.hibernatedCageBAutoClearedSleepGuardOnWake ||
      !report.hibernateSuspendResumeAndFaultIsolation.cageBWebFetchAfterWakeOk ||
      !report.hibernateSuspendResumeAndFaultIsolation.cageBCliCurlAfterWakeOk ||
      !report.hibernateSuspendResumeAndFaultIsolation
        .manualKillSwitchStrictlyPreservedAcrossHibernateAndSleep
    ) {
      errors.push(
        `Hibernate + suspend/resume + fault isolation check failed: ${JSON.stringify(
          report.hibernateSuspendResumeAndFaultIsolation
        )}`
      );
    }

    // =========================================================================
    // 8. Exited Bash Session Reuse Skip: Preserve Exited History & Spawn Fresh Live Bash
    // =========================================================================
    manager.switchCage(cageAId);
    queueNextCageContextMenuActionForVerify('open-terminal');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="cage-switch-${cageAId}"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); true;`,
      true
    );

    const firstBash = await waitForCondition(async () => {
      const list = manager.ptyManager.listSessions(cageAId);
      if (list.length === 0) return null;
      const mounted = (await mainWindow.webContents.executeJavaScript(
        `Boolean(window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(
          list[0].sessionId
        )}))`,
        true
      )) as boolean;
      return mounted ? list[0] : null;
    }, 15000, 'first Bash PTY session mounted');

    report.exitedBashReuseSkip.firstSessionId = firstBash.sessionId;

    // Echo a history marker and exit the only Bash session
    const historyToken = `HIST_${crypto.randomBytes(4).toString('hex')}`;
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyWrite(${JSON.stringify(
        firstBash.sessionId
      )}, ${JSON.stringify(`printf 'OLD_%s\\n' '${historyToken}' && exit\r`)})`,
      true
    );

    await waitForCondition(async () => {
      const s = manager.ptyManager
        .listSessions(cageAId)
        .find((x) => x.sessionId === firstBash.sessionId);
      return s && s.exited ? true : null;
    }, 10000, 'first Bash session exited');
    report.exitedBashReuseSkip.firstSessionExited = true;

    // Right-click Cage A -> 'open-terminal' again -> MUST NOT reuse exited session; MUST spawn fresh session!
    queueNextCageContextMenuActionForVerify('open-terminal');
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="cage-switch-${cageAId}"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); true;`,
      true
    );

    const secondBash = await waitForCondition(async () => {
      const list = manager.ptyManager.listSessions(cageAId);
      const live = list.find(
        (x) => x.sessionId !== firstBash.sessionId && !x.exited && x.preset === 'bash'
      );
      if (!live) return null;
      const mounted = (await mainWindow.webContents.executeJavaScript(
        `Boolean(window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(
          live.sessionId
        )}))`,
        true
      )) as boolean;
      return mounted ? live : null;
    }, 15000, 'fresh live second Bash PTY session spawned');

    report.exitedBashReuseSkip.secondSessionId = secondBash.sessionId;
    report.exitedBashReuseSkip.freshSessionSpawnedAndDistinct =
      secondBash.sessionId !== firstBash.sessionId && !secondBash.exited;

    const freshNonce = crypto.randomBytes(5).toString('hex');
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyWrite(${JSON.stringify(
        secondBash.sessionId
      )}, ${JSON.stringify(`printf 'NEW_LIVE_%s\\n' '${freshNonce}'\r`)})`,
      true
    );

    const bothTabsAudit = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const oldDiag = window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(
            firstBash.sessionId
          )});
          const newDiag = window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(
            secondBash.sessionId
          )});
          if (!oldDiag || !newDiag) return null;
          const oldHasHistory = (oldDiag.bufferText || '').includes(${JSON.stringify(
            `OLD_${historyToken}`
          )});
          const newHasEcho = (newDiag.bufferText || '').includes(${JSON.stringify(
            `NEW_LIVE_${freshNonce}`
          )});
          return oldHasHistory && newHasEcho ? { oldHasHistory, newHasEcho } : null;
        })()`,
        true
      )) as { oldHasHistory: boolean; newHasEcho: boolean } | null;
    }, 10000, 'fresh Bash session echoed random marker while old exited tab preserved');

    report.exitedBashReuseSkip.oldExitedTabPreservedWithHistory =
      bothTabsAudit.oldHasHistory;
    report.exitedBashReuseSkip.freshSessionEchoVerified = bothTabsAudit.newHasEcho;

    if (
      !report.exitedBashReuseSkip.firstSessionExited ||
      !report.exitedBashReuseSkip.freshSessionSpawnedAndDistinct ||
      !report.exitedBashReuseSkip.oldExitedTabPreservedWithHistory ||
      !report.exitedBashReuseSkip.freshSessionEchoVerified
    ) {
      errors.push(
        `Exited Bash reuse skip check failed: ${JSON.stringify(
          report.exitedBashReuseSkip
        )}`
      );
    }

    // =========================================================================
    // 9. Socket Collector 3-State Self-Test (`pid_missing` / `collection_failed` / `sockets_found` / `collected_zero_leak`)
    // =========================================================================
    const nullPidRes = collectIpSocketsForPid(null, 'test:null');
    const deadPidRes = collectIpSocketsForPid(999999, 'test:dead');
    const badBinRes = collectIpSocketsForPid(process.pid, 'test:bad-lsof', {
      lsofPath: '/nonexistent/sbin/lsof-missing'
    });
    const memSnap = await manager.sampleMemoryFootprint(true);
    const liveDaemonRes = collectIpSocketsForPid(
      engineClient.daemonPid,
      'test:live-daemon'
    );
    const liveVmRes = collectIpSocketsForPid(
      memSnap.vmServicePid,
      'test:live-hypervisor'
    );

    report.socketAuditTriStateSelfTest = {
      nullPidRejected: !nullPidRes.ok && nullPidRes.outcome === 'pid_missing',
      deadPidRejected: !deadPidRes.ok && deadPidRes.outcome === 'pid_missing',
      missingBinaryRejected:
        !badBinRes.ok && badBinRes.outcome === 'collection_failed',
      liveDaemonSocketsCollected:
        liveDaemonRes.ok &&
        liveDaemonRes.outcome === 'sockets_found' &&
        liveDaemonRes.sockets.length >= 1,
      liveHypervisorZeroSocketsVerified:
        liveVmRes.ok &&
        liveVmRes.outcome === 'collected_zero_leak' &&
        liveVmRes.sockets.length === 0,
      vanishedDuringSecondPassReturnedPidMissing: false,
      stderrDuringSecondPassReturnedCollectionFailed: false
    };

    // P1-07a: Simulate Step 1 FD probe succeeding on a real live PID, then PID vanishing during Step 2 `lsof -i`!
    const lsofKillWrapperPath = path.join(wsRoot, 'lsof-kill-on-second-pass.sh');
    const victimPid = Number(
      execFileSync(
        '/bin/sh',
        ['-c', '/bin/sleep 20 </dev/null >/dev/null 2>&1 & echo $!'],
        { encoding: 'utf8' }
      ).trim()
    );
    try {
      fs.writeFileSync(
        lsofKillWrapperPath,
        [
          '#!/bin/sh',
          'for arg in "$@"; do',
          '  if [ "$arg" = "-i" ]; then',
          `    kill -9 ${victimPid} 2>/dev/null || true`,
          '    /bin/sleep 0.05',
          '    exec /usr/sbin/lsof "$@"',
          '  fi',
          'done',
          'exec /usr/sbin/lsof "$@"'
        ].join('\n') + '\n',
        { encoding: 'utf8', mode: 0o755 }
      );
      const vanishRes = collectIpSocketsForPid(
        victimPid,
        'test:p107-vanished-second-pass',
        { lsofPath: lsofKillWrapperPath }
      );
      report.socketAuditTriStateSelfTest.vanishedDuringSecondPassReturnedPidMissing =
        vanishRes.ok === false && vanishRes.outcome === 'pid_missing';
    } finally {
      try {
        process.kill(victimPid, 'SIGKILL');
      } catch {
        // Already reaped
      }
    }

    // P1-07b: Simulate Step 1 FD probe succeeding, then Step 2 `lsof -i` exiting 1 with stderr error on a live PID!
    const lsofStderrWrapperPath = path.join(wsRoot, 'lsof-stderr-on-second-pass.sh');
    fs.writeFileSync(
      lsofStderrWrapperPath,
      [
        '#!/bin/sh',
        'for arg in "$@"; do',
        '  if [ "$arg" = "-i" ]; then',
        '    echo "lsof: status error on socket table: Permission denied" >&2',
        '    exit 1',
        '  fi',
        'done',
        'exec /usr/sbin/lsof "$@"'
      ].join('\n') + '\n',
      { encoding: 'utf8', mode: 0o755 }
    );
    const stderrSecondPassRes = collectIpSocketsForPid(
      process.pid,
      'test:p107-stderr-second-pass',
      { lsofPath: lsofStderrWrapperPath }
    );
    report.socketAuditTriStateSelfTest.stderrDuringSecondPassReturnedCollectionFailed =
      stderrSecondPassRes.ok === false &&
      stderrSecondPassRes.outcome === 'collection_failed';

    if (!Object.values(report.socketAuditTriStateSelfTest).every(Boolean)) {
      errors.push(
        `Socket audit 3-state + P1-07 self-test failed: ${JSON.stringify(
          report.socketAuditTriStateSelfTest
        )}`
      );
    }

    // =========================================================================
    // 10. P0-03 & lsregister Guard: In-Place App Update Unsaved-Draft Interception
    //     + Fail-Closed Quit Timeout / IPC Send Error Protection
    // =========================================================================
    {
      // Verify lsregister is placed inside an asynchronous detached subshell `&` before `/usr/bin/open`
      const lsregIdx = DETACHED_ATOMIC_SWAP_SCRIPT.indexOf('lsregister -f "$TARGET_APP"');
      const openIdx = DETACHED_ATOMIC_SWAP_SCRIPT.indexOf('/usr/bin/open $OPEN_FLAGS "$TARGET_APP"');
      const lsregLine =
        DETACHED_ATOMIC_SWAP_SCRIPT.split('\n').find((ln) =>
          ln.includes('lsregister -f "$TARGET_APP"')
        ) ?? '';
      report.p003AppUpdateAndQuitTimeoutGuards.lsregisterAsyncBackgroundSubshellVerified =
        lsregIdx > 0 &&
        openIdx > lsregIdx &&
        lsregLine.trim().startsWith('(') &&
        lsregLine.trim().endsWith('&');

      // Prepare foreground Cage A dirty draft + background Cage B dirty draft
      const fgUpdPath = path.join(dirA, 'p003-fg-draft.ts');
      const bgUpdPath = path.join(dirB, 'p003-bg-draft.ts');
      fs.writeFileSync(fgUpdPath, 'export const fg = 1;\n', 'utf8');
      fs.writeFileSync(bgUpdPath, 'export const bg = 1;\n', 'utf8');

      // Open & dirty background Cage B file first
      manager.switchCage(cageBId);
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="cage-switch-${cageBId}"][aria-selected="true"]') && document.querySelector('[data-testid="filetree-root-refresh-proj-b"]'))`,
          true
        )) as boolean;
      }, 4000, 'Cage B filetree mounted for p003');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-root-refresh-proj-b"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="p003-bg-draft.ts"]'))`,
          true
        )) as boolean;
      }, 4000, 'p003-bg-draft.ts in Cage B');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-node"][data-rel-path="p003-bg-draft.ts"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `(() => {
            const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
            return Boolean(d && d.activeRelativePath === 'p003-bg-draft.ts' && d.contentKind === 'text' && d.lineCount > 0);
          })()`,
          true
        )) as boolean;
      }, 4000, 'p003-bg-draft.ts open');
      await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const bg = "DIRTY_BG_P003";'); true;`,
        true
      );
      // Create external conflict on `p003-bg-draft.ts` so Save All fails
      fs.writeFileSync(bgUpdPath, 'export const bg = "EXTERNAL_CONFLICT_P003";\n', 'utf8');

      // Switch to Cage A (foreground) and open & dirty `p003-fg-draft.ts`
      manager.switchCage(cageAId);
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="cage-switch-${cageAId}"][aria-selected="true"]') && document.querySelector('[data-testid="filetree-root-refresh-proj-a"]'))`,
          true
        )) as boolean;
      }, 4000, 'Cage A filetree mounted for p003');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="p003-fg-draft.ts"]'))`,
          true
        )) as boolean;
      }, 4000, 'p003-fg-draft.ts in Cage A');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-node"][data-rel-path="p003-fg-draft.ts"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `(() => {
            const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
            return Boolean(d && d.activeRelativePath === 'p003-fg-draft.ts' && d.contentKind === 'text' && d.lineCount > 0);
          })()`,
          true
        )) as boolean;
      }, 4000, 'p003-fg-draft.ts open');
      await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const fg = "DIRTY_FG_P003";'); true;`,
        true
      );

      // Start tiny local App Update feed server serving v9.9.9
      let dmgDownloadHits = 0;
      const updSockets = new Set<net.Socket>();
      const fakeDmgPayload = Buffer.from('FAKE_DMG_PAYLOAD_SHOULD_NEVER_DOWNLOAD');
      const fakeDmgSha = crypto.createHash('sha256').update(fakeDmgPayload).digest('hex');
      const updServer = http.createServer((req, res) => {
        const u = (req.url || '/').split('?')[0];
        const host = req.headers.host || '127.0.0.1';
        if (u === '/releases/latest') {
          const body = JSON.stringify({
            tag_name: 'v9.9.9',
            name: 'Gulugulu Cage v9.9.9',
            body: 'P0-03 Draft Guard Verification Release',
            published_at: '2026-12-25T00:00:00Z',
            assets: [
              {
                name: 'Gulugulu-Cage-9.9.9-arm64.dmg',
                size: fakeDmgPayload.length,
                browser_download_url: `http://${host}/assets/Gulugulu-Cage-9.9.9-arm64.dmg`
              },
              {
                name: 'SHA256SUMS.txt',
                size: 128,
                browser_download_url: `http://${host}/assets/SHA256SUMS.txt`
              }
            ]
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(body);
          return;
        }
        if (u === '/assets/Gulugulu-Cage-9.9.9-arm64.dmg') {
          dmgDownloadHits += 1;
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(fakeDmgPayload);
          return;
        }
        if (u === '/assets/SHA256SUMS.txt') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(`${fakeDmgSha}  Gulugulu-Cage-9.9.9-arm64.dmg\n`);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      updServer.on('connection', (s) => {
        updSockets.add(s);
        s.on('close', () => updSockets.delete(s));
      });
      await new Promise<void>((resolve) => updServer.listen(0, '127.0.0.1', () => resolve()));
      const updPort = (updServer.address() as net.AddressInfo).port;

      try {
        appUpdateService.updateSettings({
          customFeedUrl: `http://127.0.0.1:${updPort}/releases/latest`
        });
        await appUpdateService.checkForUpdates({ silent: false });

        // Open Settings popover & click real `[data-testid="updater-install-app-btn"]` button!
        mainWindow.webContents.send('updater:menu-check-for-updates');
        await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="updater-install-app-btn"]'))`,
            true
          )) as boolean;
        }, 4000, 'updater-install-app-btn visible');

        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="updater-install-app-btn"]')?.click(); true;`,
          true
        );

        const installModalInfo = await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `(() => {
              const m = document.querySelector('[data-testid="unsaved-drafts-guard-modal"][data-guard-kind="install-update"]');
              if (!m) return null;
              const fgRow = m.querySelector('[data-testid="unsaved-draft-item"][data-rel-path="p003-fg-draft.ts"]');
              const bgRow = m.querySelector('[data-testid="unsaved-draft-item"][data-rel-path="p003-bg-draft.ts"]');
              return fgRow && bgRow ? { hasBoth: true, bgText: bgRow.textContent || '' } : null;
            })()`,
            true
          )) as { hasBoth: boolean; bgText: string } | null;
        }, 5000, 'install-update unsaved drafts guard modal');

        report.p003AppUpdateAndQuitTimeoutGuards.updateClickInterceptedFgAndBgDrafts =
          installModalInfo.hasBoth && installModalInfo.bgText.includes('后台笼');

        // Click "保存全部并继续" -> must fail on background conflict, spawn 0 swap scripts & 0 DMG downloads!
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="unsaved-guard-save-all-btn"]')?.click(); true;`,
          true
        );
        const updSaveErr = await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="unsaved-guard-error-banner"]')?.textContent || null`,
            true
          )) as string | null;
        }, 5000, 'install-update save failure error banner');

        const countSwapScripts = (): number => {
          const updDir = path.join(userDataDir, 'updates');
          if (!fs.existsSync(updDir)) return 0;
          return fs
            .readdirSync(updDir)
            .filter((n) => n.startsWith('apply-update-') && n.endsWith('.sh')).length;
        };

        report.p003AppUpdateAndQuitTimeoutGuards.updateSaveFailureBlockedSwapAndZeroDmgDownloads =
          updSaveErr.includes('p003-bg-draft.ts') &&
          dmgDownloadHits === 0 &&
          countSwapScripts() === 0 &&
          !mainWindow.isDestroyed();

        // Click "取消" -> aborts app update cleanly without downloading or spawning helper
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="unsaved-guard-cancel-btn"]')?.click(); true;`,
          true
        );
        await waitForCondition(async () => {
          const st = appUpdateService.getStateSnapshot();
          return st.progress.errorCode === 'UPDATE_ABORTED_UNSAVED_DRAFTS' ? true : null;
        }, 4000, 'updater aborted on unsaved drafts');

        report.p003AppUpdateAndQuitTimeoutGuards.updateCancelAbortedWithZeroSwapHelperScripts =
          dmgDownloadHits === 0 && countSwapScripts() === 0 && !mainWindow.isDestroyed();
      } finally {
        appUpdateService.updateSettings({ customFeedUrl: '' });
        for (const s of updSockets) {
          try {
            s.destroy();
          } catch {
            // Ignore
          }
        }
        await new Promise<void>((resolve) => updServer.close(() => resolve()));
      }

      // Now test Fail-Closed `⌘Q` when Renderer Ack Times Out & when IPC Send Fails!
      setSuppressQuitExitForVerifyTest(true);
      const origWcSend = mainWindow.webContents.send.bind(mainWindow.webContents);
      try {
        // (1) Simulate hung/unresponsive renderer ignoring `workbench:check-unsaved-before-quit`
        setQuitGuardAckTimeoutMsForVerify(120);
        mainWindow.webContents.send = ((channel: string, ...args: unknown[]) => {
          if (channel === 'workbench:check-unsaved-before-quit') {
            return; // Drop check message so renderer never acks within timeout!
          }
          return origWcSend(channel, ...args);
        }) as typeof mainWindow.webContents.send;

        const timeoutOutcome = await coordinateQuitWithRendererDraftGuard({
          dryRunNoExit: true
        });
        mainWindow.webContents.send = origWcSend;

        const bannerVisible = await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="quit-guard-aborted-banner"]'))`,
            true
          )) as boolean;
        }, 3000, 'quit-guard-aborted-banner shown on fail-closed timeout');

        // Dismiss banner
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="quit-guard-aborted-dismiss-btn"]')?.click(); true;`,
          true
        );

        // (2) Simulate IPC `webContents.send` throwing an exception
        setSimulateQuitGuardSendFailureForVerify(true);
        const sendFailOutcome = await coordinateQuitWithRendererDraftGuard({
          dryRunNoExit: true
        });
        setSimulateQuitGuardSendFailureForVerify(false);

        const dirtyCountStillAlive = (await mainWindow.webContents.executeJavaScript(
          `window.__guluMonacoDiagnostics.listDirtyDrafts().length`,
          true
        )) as number;

        report.p003AppUpdateAndQuitTimeoutGuards.quitAckTimeoutFailedClosedWithoutQuitting =
          timeoutOutcome.proceed === false &&
          timeoutOutcome.reason === 'renderer_ack_timeout' &&
          !mainWindow.isDestroyed();
        report.p003AppUpdateAndQuitTimeoutGuards.quitSendFailureFailedClosedWithoutQuitting =
          sendFailOutcome.proceed === false &&
          sendFailOutcome.reason === 'renderer_send_failed' &&
          dirtyCountStillAlive >= 1 &&
          !mainWindow.isDestroyed();
        report.p003AppUpdateAndQuitTimeoutGuards.quitAbortedBannerRenderedInUi =
          bannerVisible;
      } finally {
        mainWindow.webContents.send = origWcSend;
        setQuitGuardAckTimeoutMsForVerify(3500);
        setSimulateQuitGuardSendFailureForVerify(false);
        setSuppressQuitExitForVerifyTest(false);
      }

      // Clean up P0-03 dirty drafts before P0-04 test
      await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.saveActiveTab()`,
        true
      );
      manager.switchCage(cageBId);
      await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.requestCloseTabByKey(${JSON.stringify(
          `${cageBId}::${mountBId}::p003-bg-draft.ts`
        )}); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="monaco-close-discard-btn"]'))`,
          true
        )) as boolean;
      }, 3000, 'discard p003-bg-draft.ts');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="monaco-close-discard-btn"]')?.click(); true;`,
        true
      );

      // RC2 Seal #4 (P0-03 Late Quit-Check IPC After Timeout MUST NOT Lock Editor):
      //With 0 dirty drafts open (clean editor state where `lockEditorOnProceed: true` previously
      // locked Monaco permanently when a delayed `check-unsaved-before-quit` arrived after main timeout!),
      // capture the check event, let main timeout & emit `quit-guard-cancelled`, then deliver the late check event
      // and verify the editor remains unlocked, editable, and savable!
      manager.switchCage(cageAId);
      const lateIpcPath = path.join(dirA, 'p003-late-ipc.ts');
      fs.writeFileSync(lateIpcPath, 'export const lateIpc = "v1";\n', 'utf8');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-root-refresh-proj-a"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="p003-late-ipc.ts"]'))`,
          true
        )) as boolean;
      }, 4000, 'p003-late-ipc.ts in file tree');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-node"][data-rel-path="p003-late-ipc.ts"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `window.__guluMonacoDiagnostics?.getActiveDiagnostic?.()?.activeRelativePath === 'p003-late-ipc.ts'`,
          true
        )) as boolean;
      }, 4000, 'p003-late-ipc.ts opened clean');

      interface CapturedQuitCheckPayload {
        requestId: string;
        purpose?: string;
        lockEditorOnProceed?: boolean;
      }
      setSuppressQuitExitForVerifyTest(true);
      try {
        let capturedLatePayload: CapturedQuitCheckPayload | null = null;
        setQuitGuardAckTimeoutMsForVerify(100);
        mainWindow.webContents.send = ((channel: string, ...args: unknown[]) => {
          if (channel === 'workbench:check-unsaved-before-quit') {
            capturedLatePayload = args[0] as CapturedQuitCheckPayload;
            return;
          }
          return origWcSend(channel, ...args);
        }) as typeof mainWindow.webContents.send;

        const lateTimeoutRes = await coordinateQuitWithRendererDraftGuard({
          dryRunNoExit: true,
          lockEditorOnProceed: true
        });
        mainWindow.webContents.send = origWcSend;

        const lateSnapshot = capturedLatePayload as CapturedQuitCheckPayload | null;
        const expiredReqId = lateSnapshot?.requestId ?? '';
        const recordedCancelled = Boolean(
          expiredReqId && isQuitGuardRequestCancelledForVerify(expiredReqId)
        );

        // Now deliver the delayed `workbench:check-unsaved-before-quit` with the expired `requestId`!
        if (lateSnapshot) {
          origWcSend('workbench:check-unsaved-before-quit', lateSnapshot);
        }
        await sleep(120);

        // Also test optimistic lock release when `setEditorAndWorkspaceQuitLock(false, reqId)` / `quit-guard-cancelled` fires
        const secondReqId = 'p003-second-expired-req';
        setEditorAndWorkspaceQuitLock(true, secondReqId);
        await sleep(40);
        origWcSend('workbench:quit-guard-cancelled', {
          requestId: secondReqId,
          purpose: 'quit-app',
          reason: 'renderer_ack_timeout'
        });
        setEditorAndWorkspaceQuitLock(false, secondReqId);
        await sleep(60);

        // Dismiss quit-guard-aborted banner if visible
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="quit-guard-aborted-dismiss-btn"]')?.click(); true;`,
          true
        );

        const expectedSavedLine =
          'export const lateIpc = "EDITED_AND_SAVED_AFTER_LATE_QUIT_IPC";';
        const editAndSaveRes = (await mainWindow.webContents.executeJavaScript(
          `(async () => {
            const locked = window.__guluMonacoDiagnostics.isQuitLocked();
            const modalOpen = Boolean(document.querySelector('[data-testid="unsaved-drafts-guard-modal"]'));
            const edited = window.__guluMonacoDiagnostics.replaceLineText(1, ${JSON.stringify(
              expectedSavedLine
            )});
            const saved = await window.__guluMonacoDiagnostics.saveActiveTab();
            return { locked, modalOpen, edited, saved };
          })()`,
          true
        )) as {
          locked: boolean;
          modalOpen: boolean;
          edited: boolean;
          saved: boolean;
        };

        report.p003AppUpdateAndQuitTimeoutGuards.lateQuitCheckAfterTimeoutUnlockedAndEditableAndSavable =
          lateTimeoutRes.proceed === false &&
          lateTimeoutRes.reason === 'renderer_ack_timeout' &&
          recordedCancelled &&
          editAndSaveRes.locked === false &&
          editAndSaveRes.modalOpen === false &&
          editAndSaveRes.edited === true &&
          editAndSaveRes.saved === true &&
          fs.readFileSync(lateIpcPath, 'utf8') === `${expectedSavedLine}\n`;
      } finally {
        mainWindow.webContents.send = origWcSend;
        setQuitGuardAckTimeoutMsForVerify(3500);
        setSuppressQuitExitForVerifyTest(false);
      }

      if (!Object.values(report.p003AppUpdateAndQuitTimeoutGuards).every(Boolean)) {
        errors.push(
          `P0-03 App update & quit timeout draft guards failed: ${JSON.stringify(
            report.p003AppUpdateAndQuitTimeoutGuards
          )}`
        );
      }
    }

    // =========================================================================
    // 11. P0-04 Regression: 4-Step "Save All & Continue" on `diskDeleted=true` Tab
    //     When External Process Recreated a Same-Name File (`O_CREAT | O_EXCL` / `EEXIST`)
    // =========================================================================
    {
      // Direct service test: `createIfMissing: true` against an existing file MUST return `EEXIST` without overwriting
      const svcDirectPath = path.join(dirB, 'p004-svc-direct.ts');
      const externalProtectedContent =
        'export const externalNew = "EXTERNAL_RECREATED_NEW_FILE_BYTES_100PCT_INTACT";\n';
      fs.writeFileSync(svcDirectPath, externalProtectedContent, 'utf8');
      const svcCreateRes = manager.workspaceFileService.writeFile({
        cageId: cageBId,
        mountId: mountBId,
        relativePath: 'p004-svc-direct.ts',
        content: 'SHOULD_NEVER_OVERWRITE\n',
        createIfMissing: true
      });
      report.p004SaveAllExternalRecreatedFile.serviceCreateIfMissingReturnedEexist =
        !svcCreateRes.ok &&
        'conflict' in svcCreateRes &&
        svcCreateRes.conflict === true &&
        svcCreateRes.code === 'EEXIST' &&
        fs.readFileSync(svcDirectPath, 'utf8') === externalProtectedContent;

      // Full 4-Step UI Combination Reproduction:
      // Step 1: Open `p004-recreated.ts` in Cage B & edit to unsaved draft
      const p004Path = path.join(dirB, 'p004-recreated.ts');
      fs.writeFileSync(p004Path, 'export const step = "v1-original";\n', 'utf8');
      manager.switchCage(cageBId);
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="cage-switch-${cageBId}"][aria-selected="true"]') && document.querySelector('[data-testid="filetree-root-refresh-proj-b"]'))`,
          true
        )) as boolean;
      }, 4000, 'Cage B filetree mounted for p004');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-root-refresh-proj-b"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="p004-recreated.ts"]'))`,
          true
        )) as boolean;
      }, 4000, 'p004-recreated.ts in Cage B');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-node"][data-rel-path="p004-recreated.ts"]')?.click(); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `(() => {
            const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
            return Boolean(d && d.activeRelativePath === 'p004-recreated.ts' && d.contentKind === 'text' && d.lineCount > 0);
          })()`,
          true
        )) as boolean;
      }, 4000, 'p004-recreated.ts open');
      await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const step = "v2-unsaved-editor-draft";'); true;`,
        true
      );

      // Step 2: Externally delete `p004-recreated.ts` so tab is marked `diskDeleted = true`, then switch to Cage A (backgrounding Cage B!)
      fs.unlinkSync(p004Path);
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(window.__guluMonacoDiagnostics?.getActiveDiagnostic?.()?.diskDeleted)`,
          true
        )) as boolean;
      }, 5000, 'p004-recreated.ts marked diskDeleted=true');
      manager.switchCage(cageAId);
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="cage-switch-${cageAId}"]')?.getAttribute('aria-selected') === 'true'`,
          true
        )) as boolean;
      }, 3000, 'switched to Cage A so Cage B watcher paused');

      // Step 3: External process recreates `p004-recreated.ts` on disk with brand-new content while Cage B is in background (`diskDeleted=true` still held on Cage B tab!)
      fs.writeFileSync(p004Path, externalProtectedContent, 'utf8');

      // Step 4: Trigger `⌘Q` (`mainWindow.close()`) and click "保存全部并继续" -> MUST hit `EEXIST`, keep external bytes 100%, keep editor draft, and abort quit!
      setSuppressQuitExitForVerifyTest(true);
      try {
        mainWindow.close();
        await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="unsaved-drafts-guard-modal"][data-guard-kind="quit-app"]'))`,
            true
          )) as boolean;
        }, 4000, 'quit-app modal for P0-04');

        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="unsaved-guard-save-all-btn"]')?.click(); true;`,
          true
        );

        const p004ErrText = await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="unsaved-guard-error-banner"]')?.textContent || null`,
            true
          )) as string | null;
        }, 5000, 'EEXIST error banner in unsaved-guard modal');

        report.p004SaveAllExternalRecreatedFile.quitSaveAllAbortedOnExternalRecreatedFile =
          !mainWindow.isDestroyed() &&
          p004ErrText.includes('p004-recreated.ts') &&
          p004ErrText.includes('EEXIST');
        report.p004SaveAllExternalRecreatedFile.externalRecreatedFileBytesPreserved100Pct =
          fs.readFileSync(p004Path, 'utf8') === externalProtectedContent;

        // Cancel quit modal and inspect Cage B tab state
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="unsaved-guard-cancel-btn"]')?.click(); true;`,
          true
        );
        await waitForCondition(async () => {
          const out = getLastQuitGuardOutcome();
          return out && out.proceed === false ? true : null;
        }, 4000, 'quit aborted after P0-04 conflict');

        const tabInspect = (await mainWindow.webContents.executeJavaScript(
          `(() => {
            const tabs = window.__guluMonacoDiagnostics.listOpenTabs(${JSON.stringify(
              cageBId
            )});
            const t = tabs.find((x) => x.relativePath === 'p004-recreated.ts');
            return t ? { value: t.value, hasConflict: Boolean(t.hasConflict), isDirty: Boolean(t.isDirty) } : null;
          })()`,
          true
        )) as { value: string; hasConflict: boolean; isDirty: boolean } | null;

        report.p004SaveAllExternalRecreatedFile.editorDraftPreservedAndMarkedConflict =
          Boolean(
            tabInspect &&
              tabInspect.hasConflict &&
              tabInspect.isDirty &&
              tabInspect.value.includes('v2-unsaved-editor-draft')
          );
      } finally {
        setSuppressQuitExitForVerifyTest(false);
      }

      // Discard P0-04 test tab cleanly
      manager.switchCage(cageBId);
      await mainWindow.webContents.executeJavaScript(
        `window.__guluMonacoDiagnostics.requestCloseTabByKey(${JSON.stringify(
          `${cageBId}::${mountBId}::p004-recreated.ts`
        )}); true;`,
        true
      );
      await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="monaco-close-discard-btn"]'))`,
          true
        )) as boolean;
      }, 3000, 'discard p004-recreated.ts');
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="monaco-close-discard-btn"]')?.click(); true;`,
        true
      );

      // RC2 Seal #2 (P0-04 All 3 UI Save Entry Points Enforce `createIfMissing` -> `EEXIST`):
      // Entry 2 (`⌘S` keyboard shortcut) & Entry 3 (`[data-testid="monaco-save-btn"]` statusbar button)
      // facing an externally deleted -> externally recreated same-name file MUST BOTH hit `EEXIST`
      // and preserve 100% of the external file's bytes!
      const testSingleTabSaveEntryPointAgainstRecreated = async (
        relName: string,
        triggerSaveJs: string
      ): Promise<boolean> => {
        const targetPath = path.join(dirB, relName);
        fs.writeFileSync(targetPath, 'export const v = "v1-init";\n', 'utf8');
        manager.switchCage(cageBId);
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="filetree-root-refresh-proj-b"]')?.click(); true;`,
          true
        );
        await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="${relName}"]'))`,
            true
          )) as boolean;
        }, 4000, `${relName} in Cage B tree`);
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="filetree-node"][data-rel-path="${relName}"]')?.click(); true;`,
          true
        );
        await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `window.__guluMonacoDiagnostics?.getActiveDiagnostic?.()?.activeRelativePath === ${JSON.stringify(
              relName
            )}`,
            true
          )) as boolean;
        }, 4000, `${relName} opened`);
        await mainWindow.webContents.executeJavaScript(
          `window.__guluMonacoDiagnostics.replaceLineText(1, 'export const v = "v2-dirty-draft-should-not-overwrite";'); true;`,
          true
        );
        fs.unlinkSync(targetPath);
        await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `Boolean(window.__guluMonacoDiagnostics?.getActiveDiagnostic?.()?.diskDeleted)`,
            true
          )) as boolean;
        }, 5000, `${relName} marked diskDeleted=true`);

        // Recreate external file on disk while temporarily holding `workspace-fs:changed`
        // so `activeTab.diskDeleted` stays `true` at the exact instant `⌘S` / `monaco-save-btn` fires,
        // and spy on `workspaceFileService.writeFile` to assert `createIfMissing: true` -> `code: 'EEXIST'`!
        let capturedWriteCalls: Array<{
          createIfMissing: boolean;
          force: boolean;
          code: string | null;
        }> = [];
        const origWcSendForP004 = mainWindow.webContents.send.bind(
          mainWindow.webContents
        );
        mainWindow.webContents.send = ((channel: string, ...args: unknown[]) => {
          if (channel === 'workspace-fs:changed') {
            return;
          }
          return origWcSendForP004(channel, ...args);
        }) as typeof mainWindow.webContents.send;

        (
          manager.workspaceFileService as unknown as {
            writeFile: typeof manager.workspaceFileService.writeFile;
          }
        ).writeFile = ((input) => {
          const res = originalWriteFile(input);
          if (input.relativePath === relName) {
            capturedWriteCalls.push({
              createIfMissing: input.createIfMissing === true,
              force: Boolean(input.force || input.forceOverwrite),
              code: !res.ok && 'code' in res && res.code ? res.code : null
            });
          }
          return res;
        }) as typeof manager.workspaceFileService.writeFile;

        let hitConflict: boolean | null = null;
        try {
          fs.writeFileSync(targetPath, externalProtectedContent, 'utf8');
          await mainWindow.webContents.executeJavaScript(triggerSaveJs, true);

          hitConflict = await waitForCondition(async () => {
            return (await mainWindow.webContents.executeJavaScript(
              `(() => {
                const d = window.__guluMonacoDiagnostics?.getActiveDiagnostic?.();
                const hasBanner = Boolean(document.querySelector('[data-testid="monaco-conflict-banner"]'));
                if (d?.hasConflict && !d.diskDeleted && hasBanner) {
                  return true;
                }
                return null;
              })()`,
              true
            )) as boolean | null;
          }, 5000, `${relName} EEXIST conflict banner`);
        } finally {
          mainWindow.webContents.send = origWcSendForP004;
          (
            manager.workspaceFileService as unknown as {
              writeFile: typeof manager.workspaceFileService.writeFile;
            }
          ).writeFile = originalWriteFile;
        }

        const returnedEexist =
          capturedWriteCalls.length === 1 &&
          capturedWriteCalls[0].createIfMissing === true &&
          capturedWriteCalls[0].force === false &&
          capturedWriteCalls[0].code === 'EEXIST';
        const diskBytesIntact =
          fs.readFileSync(targetPath, 'utf8') === externalProtectedContent;

        // Cleanly discard test tab
        await mainWindow.webContents.executeJavaScript(
          `window.__guluMonacoDiagnostics.requestCloseTabByKey(${JSON.stringify(
            `${cageBId}::${mountBId}::${relName}`
          )}); true;`,
          true
        );
        await waitForCondition(async () => {
          return (await mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="monaco-close-discard-btn"]'))`,
            true
          )) as boolean;
        }, 3000, `discard ${relName}`);
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="monaco-close-discard-btn"]')?.click(); true;`,
          true
        );

        return Boolean(hitConflict && returnedEexist && diskBytesIntact);
      };

      report.p004SaveAllExternalRecreatedFile.cmdSShortcutBlockedOnExternalRecreatedFile =
        await testSingleTabSaveEntryPointAgainstRecreated(
          'p004-cmd-s.ts',
          `(() => {
            const pane = document.querySelector('[data-testid="editor-slot-pane"]');
            pane?.dispatchEvent(new KeyboardEvent('keydown', {
              key: 's',
              code: 'KeyS',
              metaKey: true,
              bubbles: true,
              cancelable: true
            }));
            return true;
          })()`
        );

      report.p004SaveAllExternalRecreatedFile.statusBarSaveBtnBlockedOnExternalRecreatedFile =
        await testSingleTabSaveEntryPointAgainstRecreated(
          'p004-statusbar-btn.ts',
          `(() => {
            const btn = document.querySelector('[data-testid="monaco-save-btn"]');
            if (!btn || btn.disabled) throw new Error('monaco-save-btn missing or disabled');
            btn.click();
            return true;
          })()`
        );

      if (!report.p004SaveAllExternalRecreatedFile.cmdSShortcutBlockedOnExternalRecreatedFile ||
          !report.p004SaveAllExternalRecreatedFile.statusBarSaveBtnBlockedOnExternalRecreatedFile) {
        report.p004SaveAllExternalRecreatedFile.externalRecreatedFileBytesPreserved100Pct =
          false;
      }

      manager.switchCage(cageAId);

      if (!Object.values(report.p004SaveAllExternalRecreatedFile).every(Boolean)) {
        errors.push(
          `P0-04 Save-All external recreated file guard failed: ${JSON.stringify(
            report.p004SaveAllExternalRecreatedFile
          )}`
        );
      }
    }

    // =========================================================================
    // 12. P1-05 Regression: Delete Cage Permanently Destroys Browser Partition Cookies
    //     & Linux Persistent HOME Marker While Preserving Host Mac Workspace Files 100%
    // =========================================================================
    {
      const purgeCageId = 'cage-purge-627';
      const dirPurgeMac = path.join(wsRoot, 'proj-purge-mac');
      fs.mkdirSync(dirPurgeMac, { recursive: true, mode: 0o700 });
      const macKeepFile = path.join(dirPurgeMac, 'precious-mac-source.ts');
      const macKeepContent = 'export const keepOnMacForever = 2026;\n';
      fs.writeFileSync(macKeepFile, macKeepContent, 'utf8');

      await manager.createCageProfile({
        id: purgeCageId,
        name: 'Purge Audit Cage',
        countryCode: 'IN',
        timezone: 'Asia/Kolkata',
        locale: 'en-IN',
        acceptLanguage: 'en-IN,en;q=0.9',
        startUrl: MOCK_INSPECT_URL,
        proxy: { mode: 'single', protocol: 'mock', host: 'in', port: 0 },
        workspaceMounts: [{ name: 'proj-purge', hostPath: dirPurgeMac, readOnly: false }]
      });
      await manager.activateCage(purgeCageId, MOCK_INSPECT_URL);

      const purgePartition = `persist:cage-${purgeCageId}`;
      const purgeSes = session.fromPartition(purgePartition);
      await purgeSes.cookies.set({
        url: 'http://whoami.cage.test/',
        name: 'SID_GOOGLE_AUTH_627',
        value: 'SUPER_SECRET_SESSION_COOKIE_627',
        path: '/',
        expirationDate: Math.floor(Date.now() / 1000) + 86400
      });
      purgeSes.flushStorageData();
      const cookiesBeforePurge = await purgeSes.cookies.get({
        name: 'SID_GOOGLE_AUTH_627'
      });
      if (cookiesBeforePurge.length !== 1) {
        throw new Error('Failed seeding test cookie in persist:cage-cage-purge-627');
      }

      // Boot Linux container & write secret marker inside `/data/cages/cage-purge-627/home`
      await manager.ensureCageReadyForPty(purgeCageId);
      const writeMarkerRes = await engineClient.execInCage({
        cage_id: purgeCageId,
        argv: [
          '/bin/sh',
          '-c',
          'printf "LINUX_HOME_SECRET_MARKER_627\\n" > "$HOME/.cage-home-secret-627" && sync'
        ],
        timeout_s: 8
      });
      if (!writeMarkerRes.ok || writeMarkerRes.exit_code !== 0) {
        throw new Error('Failed writing Linux HOME marker before cage deletion');
      }

      // First verify Guest HOME deletion failure blocks silent profile removal & records retry ledger!
      manager.setDestroyContainerOverrideForTesting(async () => {
        throw new Error('Simulated Guest /data/cages EBUSY purge failure');
      });
      let purgeFailureCaught = false;
      try {
        await manager.deleteCageProfile(purgeCageId, { autoActivateNext: false });
      } catch (err) {
        purgeFailureCaught = String(err).includes('CAGE_PURGE_FAILED');
      } finally {
        manager.setDestroyContainerOverrideForTesting(null);
      }

      const pendingAfterFail = manager.getPendingCagePurges();
      report.p105DeleteCageFullPurgeAndMacSafety.guestPurgeFailureBlockedSilentProfileDeletion =
        purgeFailureCaught && Boolean(profileStore.getProfile(purgeCageId));
      report.p105DeleteCageFullPurgeAndMacSafety.pendingPurgeRetryRecordPersistedOnFailure =
        pendingAfterFail.some(
          (r) => r.cageId === purgeCageId && r.phase === 'failed'
        );

      // RC2 Seal #8 (P1-05 Missing `home_deleted_verified` MUST Block Profile Deletion):
      // Simulate Guest returning `ok: true, purged_data: true, data_preserved: false` while omitting `home_deleted_verified`!
      manager.setDestroyContainerOverrideForTesting(async (cid) => ({
        ok: true,
        cage_id: cid,
        destroyed: true,
        purged_data: true,
        data_preserved: false
      }));
      let missingVerifiedCaught = false;
      try {
        await manager.deleteCageProfile(purgeCageId, { autoActivateNext: false });
      } catch (err) {
        missingVerifiedCaught = String(err).includes('CAGE_PURGE_FAILED');
      } finally {
        manager.setDestroyContainerOverrideForTesting(null);
      }
      const pendingPurgeDiskFile = path.join(userDataDir, 'pending-cage-purges.json');
      const pendingDiskRecords = fs.existsSync(pendingPurgeDiskFile)
        ? (JSON.parse(fs.readFileSync(pendingPurgeDiskFile, 'utf8')) as Array<{
            cageId?: string;
            phase?: string;
          }>)
        : [];
      report.p105DeleteCageFullPurgeAndMacSafety.missingHomeDeletedVerifiedBlockedAndRetainedPendingPurge =
        missingVerifiedCaught &&
        Boolean(profileStore.getProfile(purgeCageId)) &&
        pendingDiskRecords.some(
          (r) => r.cageId === purgeCageId && r.phase === 'failed'
        );

      // Now execute real permanent deletion of `cage-purge-627`!
      await manager.deleteCageProfile(purgeCageId, { autoActivateNext: false });

      const partitionDiskDir = path.join(
        userDataDir,
        'Partitions',
        `cage-${purgeCageId}`
      );
      const partitionDirRemoved = !fs.existsSync(partitionDiskDir);
      const pendingCleared = !manager
        .getPendingCagePurges()
        .some((r) => r.cageId === purgeCageId);

      report.p105DeleteCageFullPurgeAndMacSafety.macWorkspaceSourceFilePreserved100Pct =
        fs.existsSync(macKeepFile) &&
        fs.readFileSync(macKeepFile, 'utf8') === macKeepContent;

      // Recreate & reopen a cage with the EXACT SAME ID `cage-purge-627` to verify 0 leftover cookies & 0 leftover Linux HOME marker!
      await manager.createCageProfile({
        id: purgeCageId,
        name: 'Purge Audit Reopened',
        countryCode: 'IN',
        timezone: 'Asia/Kolkata',
        locale: 'en-IN',
        acceptLanguage: 'en-IN,en;q=0.9',
        startUrl: MOCK_INSPECT_URL,
        proxy: { mode: 'single', protocol: 'mock', host: 'in', port: 0 }
      });
      await manager.activateCage(purgeCageId, MOCK_INSPECT_URL);
      const reopenedSes = session.fromPartition(purgePartition);
      const cookiesAfterReopen = await reopenedSes.cookies.get({
        name: 'SID_GOOGLE_AUTH_627'
      });

      await manager.ensureCageReadyForPty(purgeCageId);
      const checkMarkerAfterReopen = await engineClient.execInCage({
        cage_id: purgeCageId,
        argv: [
          '/bin/sh',
          '-c',
          'test ! -e "$HOME/.cage-home-secret-627" && echo "PURGED_CLEAN"'
        ],
        timeout_s: 8
      });

      report.p105DeleteCageFullPurgeAndMacSafety.partitionDirAndCookiesPurgedZeroRemaining =
        partitionDirRemoved && pendingCleared && cookiesAfterReopen.length === 0;
      report.p105DeleteCageFullPurgeAndMacSafety.linuxHomeMarkerPurgedOnReopen =
        checkMarkerAfterReopen.exit_code === 0 &&
        checkMarkerAfterReopen.stdout.trim() === 'PURGED_CLEAN';

      await manager.deleteCageProfile(purgeCageId, { autoActivateNext: false });

      if (!Object.values(report.p105DeleteCageFullPurgeAndMacSafety).every(Boolean)) {
        errors.push(
          `P1-05 Delete-cage full partition & Linux HOME purge failed: ${JSON.stringify(
            report.p105DeleteCageFullPurgeAndMacSafety
          )}`
        );
      }
    }

    // =========================================================================
    // 13. P1-06 Regression: Hibernated Cage (3 Tabs, Tab #2 Active) -> Edit to Bad Proxy ->
    //     Preflight Fails -> Edit Back to Valid Proxy & Retry -> 100% of 3 Tabs & Active Tab #2 Restored!
    // =========================================================================
    {
      const hibProxyCageId = 'cage-hib-proxy-627';
      await manager.createCageProfile({
        id: hibProxyCageId,
        name: 'Hibernated Proxy Guard',
        countryCode: 'IN',
        timezone: 'Asia/Kolkata',
        locale: 'en-IN',
        acceptLanguage: 'en-IN,en;q=0.9',
        startUrl: `${MOCK_INSPECT_URL}?tab=alpha`,
        proxy: { mode: 'single', protocol: 'mock', host: 'in', port: 0 }
      });
      await manager.activateCage(hibProxyCageId, `${MOCK_INSPECT_URL}?tab=alpha`);
      manager.switchCage(hibProxyCageId);

      const tabBeta = await manager.createTab(
        hibProxyCageId,
        `${MOCK_INSPECT_URL}?tab=beta`,
        true
      );
      await manager.createTab(
        hibProxyCageId,
        `${MOCK_INSPECT_URL}?tab=gamma`,
        false
      );
      // Explicitly ensure Tab #2 (`?tab=beta`, index 1) is the active tab before hibernating!
      manager.switchTab(tabBeta.id, hibProxyCageId);

      await manager.hibernateCage(hibProxyCageId);
      const snapAfterHib = manager.getSnapshot().cages[hibProxyCageId];
      report.p106HibernatedProxyEditPreservesTabs.hibernatedWithThreeTabsAndSecondActive =
        Boolean(
          snapAfterHib &&
            snapAfterHib.hibernated === true &&
            snapAfterHib.hibernatedTabCount === 3 &&
            manager.getManagedCage(hibProxyCageId).hibernatedActiveIndex === 1
        );

      // Edit hibernated cage proxy to a mismatched/broken proxy (`mock://us` on `IN` cage) -> triggers preflight failure!
      await manager.updateCageProfile(
        {
          id: hibProxyCageId,
          proxy: { mode: 'single', protocol: 'mock', host: 'us', port: 0 }
        },
        { reactivateIfActive: true }
      );
      const snapAfterBadProxy = manager.getSnapshot().cages[hibProxyCageId];
      report.p106HibernatedProxyEditPreservesTabs.badProxyWakeBlockedWhilePreservingHibernatedContext =
        Boolean(
          snapAfterBadProxy &&
            snapAfterBadProxy.preflightStatus === 'blocked' &&
            snapAfterBadProxy.hibernated === true &&
            snapAfterBadProxy.hibernatedTabCount === 3 &&
            manager.getManagedCage(hibProxyCageId).hibernatedActiveIndex === 1
        );

      // Also test editing to unreachable `socks5://127.0.0.1:1` and calling `wakeCage` directly -> still preserves 3 tabs!
      await manager.updateCageProfile(
        {
          id: hibProxyCageId,
          proxy: { mode: 'single', protocol: 'socks5', host: '127.0.0.1', port: 1 }
        },
        { reactivateIfActive: false }
      );
      await manager.wakeCage(hibProxyCageId);
      const snapAfterUnreachableWake = manager.getSnapshot().cages[hibProxyCageId];
      if (
        !snapAfterUnreachableWake ||
        snapAfterUnreachableWake.preflightStatus !== 'blocked' ||
        snapAfterUnreachableWake.hibernated !== true ||
        snapAfterUnreachableWake.hibernatedTabCount !== 3
      ) {
        report.p106HibernatedProxyEditPreservesTabs.badProxyWakeBlockedWhilePreservingHibernatedContext =
          false;
      }

      // Now edit proxy back to valid India proxy (`mock://in`) and retry preflight!
      await manager.updateCageProfile(
        {
          id: hibProxyCageId,
          proxy: { mode: 'single', protocol: 'mock', host: 'in', port: 0 }
        },
        { reactivateIfActive: false }
      );
      await manager.activateCage(hibProxyCageId);

      const snapRestored = manager.getSnapshot().cages[hibProxyCageId];
      const restoredUrls = (snapRestored?.tabs ?? []).map((t) => t.url);
      const activeRestoredTab = (snapRestored?.tabs ?? []).find(
        (t) => t.id === snapRestored?.activeTabId
      );

      report.p106HibernatedProxyEditPreservesTabs.validProxyRetryRestoredAllThreeTabsInOrder =
        Boolean(
          snapRestored &&
            snapRestored.preflightStatus === 'passed' &&
            snapRestored.hibernated === false &&
            restoredUrls.length === 3 &&
            restoredUrls[0].endsWith('?tab=alpha') &&
            restoredUrls[1].endsWith('?tab=beta') &&
            restoredUrls[2].endsWith('?tab=gamma')
        );
      report.p106HibernatedProxyEditPreservesTabs.originalSecondActiveTabRestored =
        Boolean(activeRestoredTab && activeRestoredTab.url.endsWith('?tab=beta'));

      await manager.deleteCageProfile(hibProxyCageId, { autoActivateNext: false });

      if (!Object.values(report.p106HibernatedProxyEditPreservesTabs).every(Boolean)) {
        errors.push(
          `P1-06 Hibernated proxy edit tab preservation failed: ${JSON.stringify(
            report.p106HibernatedProxyEditPreservesTabs
          )}`
        );
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
  } finally {
    setSuppressQuitExitForVerifyTest(false);
    (shell as { trashItem: typeof shell.trashItem }).trashItem = originalShellTrashItem;
    (fs.promises as { rm: typeof fs.promises.rm }).rm = originalFsPromisesRm;
    (
      manager.workspaceFileService as unknown as {
        writeFile: typeof manager.workspaceFileService.writeFile;
      }
    ).writeFile = originalWriteFile;
    (
      engineClient as unknown as {
        reconnectGateway: typeof engineClient.reconnectGateway;
      }
    ).reconnectGateway = originalReconnectGateway;
    for (const s of manager.ptyManager.listSessions()) {
      await manager.ptyManager.closeSessionAsync(s.sessionId).catch(() => {});
    }
    fs.rmSync(wsRoot, { recursive: true, force: true });
  }

  report.ok = errors.length === 0;
  if (outputPath) {
    const outAbs = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true, mode: 0o700 });
    fs.writeFileSync(outAbs, JSON.stringify(report, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
  }
  return report;
}
