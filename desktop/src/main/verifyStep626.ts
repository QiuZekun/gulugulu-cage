import { app, type BrowserWindow } from 'electron';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import type { AppUpdateService } from './appUpdateService';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import {
  assertGuestPersistentDataDiskMounted,
  EngineHostClient,
  HEADLESS_IDLE_BALLOON_TARGET_MB
} from './engineHostClient';
import {
  computeEngineDirectoryArtifactsSha256,
  computeStreamingSha256,
  EngineOnboardingService,
  parseEngineManifest,
  readTrustedEngineIdentities,
  resolveVerifiedEngineArtifactDigests,
  TRUSTED_ENGINE_IDENTITIES_FILENAME,
  TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION,
  verifyEngineDirectoryIntegrity
} from './engineOnboardingService';
import type { ManagedMihomoService } from './managedMihomoService';
import type { ProxyClientScanner } from './proxyClientScanner';
import type { ProxyNodePoolService } from './proxyNodePoolService';
import type {
  EgressNicSnapshot,
  EngineManifestSummary,
  MihomoEngineStatusSnapshot,
  OnboardingPhase,
  OnboardingProgressPayload,
  ProxyClientScanResult,
  ProxyPoolImportResult,
  ProxyPoolSnapshot
} from '../shared/types';

// Anti-Hang Hard Rule #2: Top-level uncaughtException / unhandledRejection / 180s hard exit timer
// strictly active whenever Electron is launched with `--verify-step-6.2.6`.
if (
  process.argv.includes('--verify-step-6.2.6') ||
  process.argv.includes('--verify-step-6.2.6-electron')
) {
  process.on('uncaughtException', (err) => {
    console.error('[verify-step-6.2.6] uncaughtException:', err);
    app.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[verify-step-6.2.6] unhandledRejection:', reason);
    app.exit(1);
  });
  const hardTimeoutMs = Math.max(
    60000,
    Number(process.env.GULUGULU_VERIFY_TIMEOUT_MS || 240000)
  );
  const topLevelHardTimer = setTimeout(() => {
    console.error('TIMEOUT');
    app.exit(1);
  }, hardTimeoutMs);
  topLevelHardTimer.unref();
}

export type Step626VerifyPhase = 'pass1' | 'pass2' | 'onboarding';

export interface Step626VerifyContext {
  phase: Step626VerifyPhase;
  mainWindow: BrowserWindow;
  onboardingService: EngineOnboardingService;
  appUpdateService: AppUpdateService;
  getEngineClient: () => EngineHostClient | null;
  getBrowserManager: () => CageBrowserManager | null;
  getProfileStore: () => CageProfileStore | null;
  getPoolService: () => ProxyNodePoolService | null;
  getScanner: () => ProxyClientScanner | null;
  getMihomoService: () => ManagedMihomoService | null;
  engineHostBinaryPath: string;
  repoRoot: string;
  userDataDir: string;
  handoffFilePath?: string;
  outputPath?: string;
}

interface PersistedCageExpectation {
  cageId: string;
  machineId: string;
  claudeCredJson: string;
  codexAuthJson: string;
  geminiOauthJson: string;
  demoCliOutput: string;
}

interface Pass1ToPass2Handoff {
  dataDiskPath: string;
  sourceRootfsPath: string;
  sourceRootfsSha256: string;
  userEngineRootfsPath: string;
  userEngineRootfsSha256: string;
  pass1FinalDaemonPid: number | null;
  pass1FinalVmServicePid: number | null;
  pass1FinalEphemeralRootfsPath: string | null;
  cageA: PersistedCageExpectation;
  cageB: PersistedCageExpectation;
  seededPoolNodeCount: number;
}

interface NodePoolHealthAudit {
  ok: boolean;
  poolNodeCount: number;
  scannerOk: boolean;
  mihomoStatusOk: boolean;
  nicsListedOk: boolean;
  error: string | null;
}

export interface Step626Pass1Report {
  ok: boolean;
  phase: 'pass1';
  errors: string[];
  dataDiskInit: {
    dataDiskPath: string;
    exists: boolean;
    modeOctal: string;
    logicalSizeBytes: number;
    allocatedBytes: number;
    configuredStorageDevices: number;
    dataDiskAttached: boolean;
    dataDiskMounted: boolean;
    dataDiskFormattedOnBoot: boolean;
    cageAMachineId: string;
    cageBMachineId: string;
    corruptDataDiskFailClosedVerified: boolean;
    corruptDataDiskError: string | null;
  };
  cancelAtomicityDuringVerify: {
    triggeredInVerifyingArtifacts: boolean;
    bootHookCallsForCancelled021: number;
    diskVersionAfterCancel: string | null;
    onboardingPhaseAfterCancel: string;
    updaterCurrentEngineVersionAfterCancel: string | null;
    uiMatchesDisk100Pct: boolean;
  };
  artifactMismatchCachePurge: {
    firstAttemptErrorCode: string | null;
    firstAttemptUpdaterErrorCode: string | null;
    firstAttemptCanResume: boolean;
    partDeletedAfterMismatch: boolean;
    partMetaDeletedAfterMismatch: boolean;
    stagingCleanedAfterMismatch: boolean;
    retryHttpArchiveRequests: number;
    secondAttemptErrorCode: string | null;
  };
  bootFailureTransactionalRollback: {
    prevBackupExistedDuringNewBoot: boolean;
    persistedStateUncommittedDuringNewBoot: boolean;
    updaterErrorCode: string | null;
    rolledBackDiskVersion: string | null;
    leftoverBackupOrBrokenDirs: string[];
    oldEngineRebootedAndRunning: boolean;
    dataDiskMountedAfterRollback: boolean;
    cageADataSurvivedRollback: boolean;
    cageBDataSurvivedRollback: boolean;
  };
  hotUpgradeTo021: {
    upgradedDiskVersion: string | null;
    vmRunningAfterUpgrade: boolean;
    dataDiskMountedAfterUpgrade: boolean;
    cageADataSurvivedUpgrade: boolean;
    cageBDataSurvivedUpgrade: boolean;
  };
  p001LegacyGuestBlocked: {
    legacy020ManifestRejectedOnResolve: boolean;
    legacy020OnboardingErrorCode: string | null;
    legacyGuestEnsurePtyBlocked: boolean;
    legacyGuestManagerPtyBlocked: boolean;
    legacyGuestCliContainerBlocked: boolean;
    legacyGuestExportBlocked: boolean;
    legacyGuestImportBlocked: boolean;
    zeroEphemeralRootfsFallbackWrites: boolean;
    attachedTrueMountedUndefinedClassifiedUnsupported: boolean;
    attachedUndefinedMountedTrueClassifiedUnsupported: boolean;
    bothMissingClassifiedUnsupported: boolean;
    attachedTrueMountedFalseClassifiedMountFault: boolean;
  };
  p002HeadZeroTailSentinelProtected: {
    sha256BeforeBoot: string;
    sha256AfterBoot: string;
    sha256Identical100Pct: boolean;
    createdNewDataDiskFlagFalse: boolean;
    kernelCmdlineForbidFormatNew: boolean;
    formattedOnBootFalse: boolean;
    mountedFalseAndCorruptReported: boolean;
    tailSentinelIntact: boolean;
    cageStartRejectedFailClosed: boolean;
    preBoot021ManifestRejectedBeforeVmStart: boolean;
    preBootMissingVersionRejectedBeforeVmStart: boolean;
    preBootFormatCallsZeroAndSha256Unchanged: boolean;
  };
  p101To04EngineUpgradeHardening: {
    p101BashBlockedDuringUpgradeMutex: boolean;
    p101CliBlockedDuringUpgradeMutex: boolean;
    p101SyncPushPullExportImportBlockedDuringUpgradeMutex: boolean;
    p101RequireFreshColdBootEnforced: boolean;
    p101BuiltImageVersionMismatchRejectedCommit: boolean;
    p102FaultyNewVmStoppedBeforeBackupRestore: boolean;
    p102OldEngineColdBootedFreshPid: boolean;
    p102StopFailureAbortedRollbackSwapAndPreservedBackup: boolean;
    p103StopPhaseCancelZeroHttpDownloads: boolean;
    p103OldEngineRestoredAfterStopCancel: boolean;
    p104SyncDataDiskFaultReturnedSyncedFalse: boolean;
    p104SyncFailureAbortedUpgradeBeforeSwap: boolean;
    p104PostUnmountFsyncRetryExecutedAndRejectedFakeSuccess: boolean;
    p104UnknownEngineStatusAbortedUpgradeZeroSwap: boolean;
  };
  rc3FinalSealP101AndP002: {
    p101OfflineMissingFilesReturnedNullNot022: boolean;
    p101OfflineEmptyFilesReturnedNullNot022: boolean;
    p101OfflineUnreadableAndInvalidReturnedNullNot022: boolean;
    p101OfflineCmdlineManifestVerIgnored: boolean;
    p101LiveVmMissingBakedVersionReturnedNullAndError: boolean;
    p101LiveVmRejectedByMainProcessZeroDataDiskMounts: boolean;
    p002Spoofed021With022ManifestRejectedInDisklessPreflight: boolean;
    p002Spoofed021RawDaemonStartRejectedZeroMounts: boolean;
    p002Spoofed021OfflineImportRejectedAndEvicted: boolean;
    p002Spoofed021DataDiskAttachedBootsStrictlyZero: boolean;
    p002Spoofed021HeadZeroDiskSha256Unchanged100Pct: boolean;
    p002Genuine022FirstBootWroteTrustedIdentityRecord: boolean;
    p002Genuine022SecondColdBootDirectTrustHitZeroExtraReboot: boolean;
  };
  rc4CanonicalArtifactPathSeal: {
    nonCanonicalKernelInitrdRootfsManifestsRejected: boolean;
    mixedDirTrustCachePrewarmedForRootfsNew: boolean;
    electronPreflightAndStartRejectedBeforeBoot: boolean;
    onboardingResolveAndOfflineImportRejected: boolean;
    swiftRawDisklessAndDataDiskStartRejectedBeforeBoot: boolean;
    dataDiskStartRpcCalls: number;
    disklessVmBoots: number;
    dataDiskAttachedVmBoots: number;
    totalVmBoots: number;
    userDiskSha256Before: string;
    userDiskSha256After: string;
    userDiskSha256Unchanged100Pct: boolean;
    poisonedSchemaV1IgnoredByElectronAndSwift: boolean;
    poisonedSchemaV1TriggeredDisklessPreflightAndRejected: boolean;
    poisonedSchemaV1DataDiskStartRpcCalls: number;
    poisonedSchemaV1DataDiskAttachedVmBoots: number;
    poisonedSchemaV1UserDiskSha256Unchanged100Pct: boolean;
  };
  nodePoolSurvivalThreeStates: {
    afterIdleCancel: NodePoolHealthAudit;
    afterErrorRollback: NodePoolHealthAudit;
    afterReadyUpgrade: NodePoolHealthAudit;
    mihomoLazyStartProbeOk: boolean;
  };
}

export interface Step626Pass2Report {
  ok: boolean;
  phase: 'pass2';
  errors: string[];
  crossRestartPersistence: {
    oldDaemonExited: boolean;
    oldVmServiceExited: boolean;
    oldEphemeralRootfsDeleted: boolean;
    newDaemonPid: number | null;
    newVmServicePid: number | null;
    newEphemeralRootfsPath: string | null;
    dataDiskAttached: boolean;
    dataDiskMounted: boolean;
    dataDiskFormattedOnBoot: boolean;
    dataDiskFsckRc: number | null;
    cageASurvived100Pct: boolean;
    cageBSurvived100Pct: boolean;
    zeroCrossCageContamination: boolean;
    sourceRootfsSha256Unchanged: boolean;
    userEngineRootfsSha256Unchanged: boolean;
    secondColdBootTrustedCacheHitZeroDisklessBoots: boolean;
  };
}

export interface Step626OnboardingReport {
  ok: boolean;
  phase: 'onboarding';
  errors: string[];
  spaceRecheckFlow: {
    lockedWhenLowSpace: boolean;
    diskCardFailedWhenLowSpace: boolean;
    recheckReturnedAllPassed: boolean;
    diskCardRecoveredWithoutRestart: boolean;
    downloadButtonUnlockedWithoutRestart: boolean;
  };
  firstBootStateMachineAndRetry: {
    observedPhasesOnFirstAttempt: OnboardingPhase[];
    sawFilesVerifiedPhase: boolean;
    sawStartingEnginePhase: boolean;
    neverFalselyEnteredReadyOnBootFailure: boolean;
    stayedOnStep1DuringBootFailure: boolean;
    readyBannerAbsentOnBootFailure: boolean;
    retryBootButtonVisible: boolean;
    archiveHttpRequestsBeforeRetry: number;
    archiveHttpRequestsAfterRetry: number;
    zeroRedownloadOnInPlaceRetry: boolean;
    finalPhaseReady: boolean;
    finalStep2Rendered: boolean;
    vmRunningAndDataDiskMounted: boolean;
  };
}

export type Step626VerifyReport =
  | Step626Pass1Report
  | Step626Pass2Report
  | Step626OnboardingReport;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid: number | null | undefined): boolean {
  if (typeof pid !== 'number' || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function writeReportSync(outputPath: string | undefined, report: unknown): void {
  if (!outputPath) {
    return;
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

async function waitForDom<T>(
  win: BrowserWindow,
  jsExpr: string,
  predicate: (val: T) => boolean,
  timeoutMs = 15000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastVal: unknown = null;
  while (Date.now() < deadline) {
    lastVal = await win.webContents.executeJavaScript(jsExpr, true);
    if (predicate(lastVal as T)) {
      return lastVal as T;
    }
    await sleep(40);
  }
  throw new Error(
    `Timed out waiting for DOM condition (${timeoutMs}ms): ${jsExpr} (last=${JSON.stringify(
      lastVal
    )})`
  );
}

async function auditNodePoolAndMihomoOverIpc(
  mainWindow: BrowserWindow,
  expectedMinNodes: number
): Promise<NodePoolHealthAudit> {
  try {
    const res = (await mainWindow.webContents.executeJavaScript(
      `(async () => {
        const pool = await window.gulugulu.proxyPoolList();
        const scan = await window.gulugulu.proxyPoolScanClients();
        const engineSt = await window.gulugulu.proxyPoolGetEngineStatus();
        const nics = await window.gulugulu.proxyPoolListNics();
        return { pool, scan, engineSt, nics };
      })()`,
      true
    )) as {
      pool: ProxyPoolSnapshot;
      scan: ProxyClientScanResult;
      engineSt: MihomoEngineStatusSnapshot;
      nics: EgressNicSnapshot;
    };

    const poolNodeCount = Array.isArray(res.pool?.nodes) ? res.pool.nodes.length : -1;
    const scannerOk = Boolean(res.scan && Array.isArray(res.scan.configs));
    const mihomoStatusOk = Boolean(
      res.engineSt && typeof res.engineSt.running === 'boolean'
    );
    const nicsListedOk = Boolean(res.nics && Array.isArray(res.nics.candidates));
    const ok =
      poolNodeCount >= expectedMinNodes &&
      scannerOk &&
      mihomoStatusOk &&
      nicsListedOk;

    return {
      ok,
      poolNodeCount,
      scannerOk,
      mihomoStatusOk,
      nicsListedOk,
      error: ok
        ? null
        : `poolNodes=${poolNodeCount} (expected>=${expectedMinNodes}), scannerOk=${scannerOk}, mihomoStatusOk=${mihomoStatusOk}, nicsListedOk=${nicsListedOk}`
    };
  } catch (err) {
    return {
      ok: false,
      poolNodeCount: -1,
      scannerOk: false,
      mihomoStatusOk: false,
      nicsListedOk: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function verifyCageDataInsideContainer(
  engineClient: EngineHostClient,
  expected: PersistedCageExpectation,
  otherCageId: string,
  otherTokenFragment: string
): Promise<{
  ok: boolean;
  detail: string;
  machineIdMatched: boolean;
  crossCageBlocked: boolean;
}> {
  const probePy = [
    'import json, os, subprocess',
    'home = os.path.expanduser("~")',
    'def rd(rel):',
    '    p = os.path.join(home, rel)',
    '    return open(p, "r", encoding="utf-8").read().strip() if os.path.isfile(p) else None',
    'cli_p = os.path.join(home, ".gulugulu-cli/bin/demo-cli")',
    'cli_out = subprocess.check_output([cli_p], text=True).strip() if os.path.isfile(cli_p) else None',
    'mid = open("/etc/machine-id", "r", encoding="utf-8").read().strip()',
    `other_visible = os.path.exists("/data/cages/${otherCageId}/home")`,
    'print(json.dumps({',
    '    "home": home,',
    '    "mid": mid,',
    '    "claude": rd(".claude/.credentials.json"),',
    '    "codex": rd(".codex/auth.json"),',
    '    "gemini": rd(".gemini/oauth_creds.json"),',
    '    "cli_out": cli_out,',
    '    "other_visible": other_visible,',
    '}))'
  ].join('\n');

  const execRes = await engineClient.execInCage({
    cage_id: expected.cageId,
    argv: ['/usr/bin/python3', '-S', '-c', probePy],
    timeout_s: 10
  });
  if (!execRes.ok || execRes.exit_code !== 0) {
    return {
      ok: false,
      detail: `execInCage failed for ${expected.cageId}: rc=${execRes.exit_code} stderr=${execRes.stderr}`,
      machineIdMatched: false,
      crossCageBlocked: false
    };
  }

  const parsed = JSON.parse(execRes.stdout.trim()) as {
    home: string;
    mid: string;
    claude: string | null;
    codex: string | null;
    gemini: string | null;
    cli_out: string | null;
    other_visible: boolean;
  };

  const machineIdMatched = parsed.mid === expected.machineId;
  const filesMatched =
    parsed.claude === expected.claudeCredJson &&
    parsed.codex === expected.codexAuthJson &&
    parsed.gemini === expected.geminiOauthJson &&
    parsed.cli_out === expected.demoCliOutput;
  const noOtherToken =
    !String(parsed.claude ?? '').includes(otherTokenFragment) &&
    !String(parsed.codex ?? '').includes(otherTokenFragment) &&
    !String(parsed.gemini ?? '').includes(otherTokenFragment) &&
    !String(parsed.cli_out ?? '').includes(otherTokenFragment);
  const crossCageBlocked = parsed.other_visible === false && noOtherToken;

  const ok = machineIdMatched && filesMatched && crossCageBlocked;
  return {
    ok,
    detail: JSON.stringify(parsed),
    machineIdMatched,
    crossCageBlocked
  };
}

interface LocalEngineFeedServer {
  origin: string;
  metrics: {
    badArtifactArchiveHits: number;
    cancelArchiveHits: number;
    brokenBootArchiveHits: number;
    stopFailArchiveHits: number;
    mismatchBuiltArchiveHits: number;
    statusUnknownArchiveHits: number;
    good021ArchiveHits: number;
    onboardingArchiveHits: number;
    slowMutexArchiveHits: number;
    stopCancelManifestHits: number;
    stopCancelArchiveHits: number;
    syncFailManifestHits: number;
    syncFailArchiveHits: number;
  };
  waitForSlowMutexStreamStart: () => Promise<void>;
  releaseSlowMutexStream: () => void;
  close: () => Promise<void>;
}

async function startLocalEngineFeedServer(params: {
  sourceArchivePath: string;
  baseManifestRaw: Record<string, unknown>;
  sim023EngineDir?: string;
}): Promise<LocalEngineFeedServer> {
  const { sourceArchivePath, baseManifestRaw, sim023EngineDir } = params;
  const archiveSize = fs.statSync(sourceArchivePath).size;
  const baseParsed = parseEngineManifest(baseManifestRaw);

  const hasGenuine023Fixture = Boolean(
    sim023EngineDir &&
      fs.existsSync(path.join(sim023EngineDir, 'manifest.json')) &&
      fs.existsSync(path.join(sim023EngineDir, baseParsed.archive.filename))
  );
  const genuine023ArchivePath = hasGenuine023Fixture
    ? path.join(sim023EngineDir!, baseParsed.archive.filename)
    : sourceArchivePath;
  const genuine023ArchiveSize = fs.statSync(genuine023ArchivePath).size;
  const genuine023ManifestRaw = hasGenuine023Fixture
    ? (JSON.parse(
        fs.readFileSync(path.join(sim023EngineDir!, 'manifest.json'), 'utf8')
      ) as Record<string, unknown>)
    : null;
  const genuine023Parsed = genuine023ManifestRaw
    ? parseEngineManifest(genuine023ManifestRaw)
    : baseParsed;

  const makeManifestVariant = (
    imageVersion: string,
    mutate?: (clone: Record<string, unknown>) => void
  ): string => {
    const clone = JSON.parse(JSON.stringify(baseManifestRaw)) as Record<string, unknown>;
    clone.imageVersion = imageVersion;
    mutate?.(clone);
    return JSON.stringify(clone, null, 2) + '\n';
  };

  const flippedVmlinuzSha =
    (baseParsed.artifacts.vmlinuz.sha256[0] === 'a' ? 'b' : 'a') +
    baseParsed.artifacts.vmlinuz.sha256.slice(1);

  const cancelManifestJson = makeManifestVariant('0.2.3-cancel');
  const badArtifactManifestJson = makeManifestVariant('0.2.3-bad-artifact', (c) => {
    const arts = c.artifacts as Record<string, Record<string, unknown>>;
    arts.vmlinuz.sha256 = flippedVmlinuzSha;
  });
  const good023ManifestJson = genuine023ManifestRaw
    ? JSON.stringify(genuine023ManifestRaw, null, 2) + '\n'
    : makeManifestVariant('0.2.3');
  const brokenBootManifestJson = good023ManifestJson;
  const stopFailManifestJson = good023ManifestJson;
  // P1-01 Negative Fixture: manifest declares "0.2.3" while archive/rootfs has built_image_version="0.2.2"!
  const mismatchBuiltManifestJson = makeManifestVariant('0.2.3');
  const statusUnknownManifestJson = makeManifestVariant('0.2.3-status-unknown');
  const slowMutexManifestJson = makeManifestVariant('0.2.3-slow-mutex');
  const stopCancelManifestJson = makeManifestVariant('0.2.3-stop-cancel');
  const syncFailManifestJson = makeManifestVariant('0.2.3-sync-fail');
  const onboardingManifestJson = makeManifestVariant('0.2.2');

  const metrics = {
    badArtifactArchiveHits: 0,
    cancelArchiveHits: 0,
    brokenBootArchiveHits: 0,
    stopFailArchiveHits: 0,
    mismatchBuiltArchiveHits: 0,
    statusUnknownArchiveHits: 0,
    good021ArchiveHits: 0,
    onboardingArchiveHits: 0,
    slowMutexArchiveHits: 0,
    stopCancelManifestHits: 0,
    stopCancelArchiveHits: 0,
    syncFailManifestHits: 0,
    syncFailArchiveHits: 0
  };

  let slowStreamStartedResolve: (() => void) | null = null;
  const slowStreamStartedPromise = new Promise<void>((resolve) => {
    slowStreamStartedResolve = resolve;
  });
  let releaseSlowStreamResolve: (() => void) | null = null;
  const releaseSlowStreamPromise = new Promise<void>((resolve) => {
    releaseSlowStreamResolve = resolve;
  });

  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    const serveReleaseFeed = (
      version: string,
      manifestPath: string,
      manifestText: string,
      sha256: string
    ) => {
      const host = req.headers.host || '127.0.0.1';
      const origin = `http://${host}`;
      const body = JSON.stringify({
        tag_name: 'v1.1.0',
        name: 'Gulugulu Cage v1.1.0',
        body: 'Engine update verification feed',
        engineManifestUrl: `${origin}${manifestPath}`,
        engineManifest: JSON.parse(manifestText),
        engineVersion: version,
        archiveSha256: sha256
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
    };

    if (urlPath === '/feeds/cancel.json') {
      serveReleaseFeed(
        '0.2.3-cancel',
        '/cancel/manifest.json',
        cancelManifestJson,
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/bad-artifact.json') {
      serveReleaseFeed(
        '0.2.3-bad-artifact',
        '/bad-artifact/manifest.json',
        badArtifactManifestJson,
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/broken-boot.json') {
      serveReleaseFeed(
        '0.2.3',
        '/broken-boot/manifest.json',
        brokenBootManifestJson,
        genuine023Parsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/stop-fail-rollback.json') {
      serveReleaseFeed(
        '0.2.3',
        '/stop-fail/manifest.json',
        stopFailManifestJson,
        genuine023Parsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/mismatch-built-ver.json') {
      serveReleaseFeed(
        '0.2.3',
        '/mismatch-built/manifest.json',
        mismatchBuiltManifestJson,
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/status-unknown.json') {
      serveReleaseFeed(
        '0.2.3-status-unknown',
        '/status-unknown/manifest.json',
        statusUnknownManifestJson,
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/slow-mutex.json') {
      serveReleaseFeed(
        '0.2.3-slow-mutex',
        '/slow-mutex/manifest.json',
        slowMutexManifestJson,
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/stop-cancel.json') {
      serveReleaseFeed(
        '0.2.3-stop-cancel',
        '/stop-cancel/manifest.json',
        stopCancelManifestJson,
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/sync-fail.json') {
      serveReleaseFeed(
        '0.2.3-sync-fail',
        '/sync-fail/manifest.json',
        syncFailManifestJson,
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/good-021.json' || urlPath === '/feeds/good-023.json') {
      serveReleaseFeed(
        '0.2.3',
        '/good-023/manifest.json',
        good023ManifestJson,
        genuine023Parsed.archive.sha256
      );
      return;
    }

    const manifestByPath: Record<string, string> = {
      '/cancel/manifest.json': cancelManifestJson,
      '/bad-artifact/manifest.json': badArtifactManifestJson,
      '/broken-boot/manifest.json': brokenBootManifestJson,
      '/stop-fail/manifest.json': stopFailManifestJson,
      '/mismatch-built/manifest.json': mismatchBuiltManifestJson,
      '/status-unknown/manifest.json': statusUnknownManifestJson,
      '/slow-mutex/manifest.json': slowMutexManifestJson,
      '/stop-cancel/manifest.json': stopCancelManifestJson,
      '/sync-fail/manifest.json': syncFailManifestJson,
      '/good-021/manifest.json': good023ManifestJson,
      '/good-023/manifest.json': good023ManifestJson,
      '/onboarding/manifest.json': onboardingManifestJson
    };
    if (manifestByPath[urlPath]) {
      if (urlPath === '/stop-cancel/manifest.json') {
        metrics.stopCancelManifestHits += 1;
      } else if (urlPath === '/sync-fail/manifest.json') {
        metrics.syncFailManifestHits += 1;
      }
      const text = manifestByPath[urlPath];
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(text)
      });
      res.end(text);
      return;
    }

    if (urlPath.endsWith(`/${baseParsed.archive.filename}`)) {
      if (urlPath.startsWith('/slow-mutex/')) {
        metrics.slowMutexArchiveHits += 1;
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': archiveSize,
          ETag: `"${baseParsed.archive.sha256.slice(0, 16)}"`
        });
        const fd = fs.openSync(sourceArchivePath, 'r');
        const firstChunk = Buffer.alloc(65536);
        const nRead = fs.readSync(fd, firstChunk, 0, firstChunk.length, 0);
        fs.closeSync(fd);
        res.write(firstChunk.subarray(0, nRead));
        slowStreamStartedResolve?.();
        void releaseSlowStreamPromise.then(() => {
          if (!res.destroyed) {
            res.destroy();
          }
        });
        return;
      }
      if (urlPath.startsWith('/bad-artifact/')) {
        metrics.badArtifactArchiveHits += 1;
      } else if (urlPath.startsWith('/cancel/')) {
        metrics.cancelArchiveHits += 1;
      } else if (
        urlPath.startsWith('/broken-boot/') ||
        urlPath.startsWith('/stop-fail/') ||
        urlPath.startsWith('/good-021/') ||
        urlPath.startsWith('/good-023/')
      ) {
        if (urlPath.startsWith('/broken-boot/')) {
          metrics.brokenBootArchiveHits += 1;
        } else if (urlPath.startsWith('/stop-fail/')) {
          metrics.stopFailArchiveHits += 1;
        } else {
          metrics.good021ArchiveHits += 1;
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': genuine023ArchiveSize,
          ETag: `"${genuine023Parsed.archive.sha256.slice(0, 16)}"`
        });
        const rs023 = fs.createReadStream(genuine023ArchivePath, {
          highWaterMark: 4 * 1024 * 1024
        });
        req.on('close', () => rs023.destroy());
        rs023.pipe(res);
        return;
      } else if (urlPath.startsWith('/mismatch-built/')) {
        metrics.mismatchBuiltArchiveHits += 1;
      } else if (urlPath.startsWith('/status-unknown/')) {
        metrics.statusUnknownArchiveHits += 1;
      } else if (urlPath.startsWith('/stop-cancel/')) {
        metrics.stopCancelArchiveHits += 1;
      } else if (urlPath.startsWith('/sync-fail/')) {
        metrics.syncFailArchiveHits += 1;
      } else if (urlPath.startsWith('/onboarding/')) {
        metrics.onboardingArchiveHits += 1;
      }

      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': archiveSize,
        ETag: `"${baseParsed.archive.sha256.slice(0, 16)}"`
      });
      const rs = fs.createReadStream(sourceArchivePath, {
        highWaterMark: 4 * 1024 * 1024
      });
      req.on('close', () => rs.destroy());
      rs.pipe(res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  server.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as net.AddressInfo;

  return {
    origin: `http://127.0.0.1:${addr.port}`,
    metrics,
    waitForSlowMutexStreamStart: () => slowStreamStartedPromise,
    releaseSlowMutexStream: () => {
      releaseSlowStreamResolve?.();
    },
    close: async () => {
      releaseSlowStreamResolve?.();
      for (const s of sockets) {
        try {
          s.destroy();
        } catch {
          // Ignore
        }
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

async function runPass1(ctx: Step626VerifyContext): Promise<Step626Pass1Report> {
  const errors: string[] = [];
  const {
    mainWindow,
    onboardingService,
    appUpdateService,
    getEngineClient,
    engineHostBinaryPath,
    repoRoot,
    userDataDir,
    handoffFilePath,
    outputPath
  } = ctx;

  const sourceEngineDir = path.join(repoRoot, '.build', 'engine');
  const sourceArchivePath = path.join(sourceEngineDir, 'gulugulu-engine-arm64.tar.zst');
  const sourceRootfsPath = path.join(sourceEngineDir, 'rootfs.ext4');
  const sourceManifestRaw = JSON.parse(
    fs.readFileSync(path.join(sourceEngineDir, 'manifest.json'), 'utf8')
  ) as Record<string, unknown>;
  const sourceManifest = parseEngineManifest(sourceManifestRaw);

  const userEngineRootfsPath = path.join(userDataDir, 'engine', 'rootfs.ext4');
  const dataDiskPath = path.join(userDataDir, 'cages-data.ext4');

  const report: Step626Pass1Report = {
    ok: false,
    phase: 'pass1',
    errors,
    dataDiskInit: {
      dataDiskPath,
      exists: false,
      modeOctal: '',
      logicalSizeBytes: 0,
      allocatedBytes: 0,
      configuredStorageDevices: 0,
      dataDiskAttached: false,
      dataDiskMounted: false,
      dataDiskFormattedOnBoot: false,
      cageAMachineId: '',
      cageBMachineId: '',
      corruptDataDiskFailClosedVerified: false,
      corruptDataDiskError: null
    },
    cancelAtomicityDuringVerify: {
      triggeredInVerifyingArtifacts: false,
      bootHookCallsForCancelled021: 0,
      diskVersionAfterCancel: null,
      onboardingPhaseAfterCancel: '',
      updaterCurrentEngineVersionAfterCancel: null,
      uiMatchesDisk100Pct: false
    },
    artifactMismatchCachePurge: {
      firstAttemptErrorCode: null,
      firstAttemptUpdaterErrorCode: null,
      firstAttemptCanResume: true,
      partDeletedAfterMismatch: false,
      partMetaDeletedAfterMismatch: false,
      stagingCleanedAfterMismatch: false,
      retryHttpArchiveRequests: 0,
      secondAttemptErrorCode: null
    },
    bootFailureTransactionalRollback: {
      prevBackupExistedDuringNewBoot: false,
      persistedStateUncommittedDuringNewBoot: false,
      updaterErrorCode: null,
      rolledBackDiskVersion: null,
      leftoverBackupOrBrokenDirs: [],
      oldEngineRebootedAndRunning: false,
      dataDiskMountedAfterRollback: false,
      cageADataSurvivedRollback: false,
      cageBDataSurvivedRollback: false
    },
    hotUpgradeTo021: {
      upgradedDiskVersion: null,
      vmRunningAfterUpgrade: false,
      dataDiskMountedAfterUpgrade: false,
      cageADataSurvivedUpgrade: false,
      cageBDataSurvivedUpgrade: false
    },
    p001LegacyGuestBlocked: {
      legacy020ManifestRejectedOnResolve: false,
      legacy020OnboardingErrorCode: null,
      legacyGuestEnsurePtyBlocked: false,
      legacyGuestManagerPtyBlocked: false,
      legacyGuestCliContainerBlocked: false,
      legacyGuestExportBlocked: false,
      legacyGuestImportBlocked: false,
      zeroEphemeralRootfsFallbackWrites: false,
      attachedTrueMountedUndefinedClassifiedUnsupported: false,
      attachedUndefinedMountedTrueClassifiedUnsupported: false,
      bothMissingClassifiedUnsupported: false,
      attachedTrueMountedFalseClassifiedMountFault: false
    },
    p002HeadZeroTailSentinelProtected: {
      sha256BeforeBoot: '',
      sha256AfterBoot: '',
      sha256Identical100Pct: false,
      createdNewDataDiskFlagFalse: false,
      kernelCmdlineForbidFormatNew: false,
      formattedOnBootFalse: false,
      mountedFalseAndCorruptReported: false,
      tailSentinelIntact: false,
      cageStartRejectedFailClosed: false,
      preBoot021ManifestRejectedBeforeVmStart: false,
      preBootMissingVersionRejectedBeforeVmStart: false,
      preBootFormatCallsZeroAndSha256Unchanged: false
    },
    p101To04EngineUpgradeHardening: {
      p101BashBlockedDuringUpgradeMutex: false,
      p101CliBlockedDuringUpgradeMutex: false,
      p101SyncPushPullExportImportBlockedDuringUpgradeMutex: false,
      p101RequireFreshColdBootEnforced: false,
      p101BuiltImageVersionMismatchRejectedCommit: false,
      p102FaultyNewVmStoppedBeforeBackupRestore: false,
      p102OldEngineColdBootedFreshPid: false,
      p102StopFailureAbortedRollbackSwapAndPreservedBackup: false,
      p103StopPhaseCancelZeroHttpDownloads: false,
      p103OldEngineRestoredAfterStopCancel: false,
      p104SyncDataDiskFaultReturnedSyncedFalse: false,
      p104SyncFailureAbortedUpgradeBeforeSwap: false,
      p104PostUnmountFsyncRetryExecutedAndRejectedFakeSuccess: false,
      p104UnknownEngineStatusAbortedUpgradeZeroSwap: false
    },
    rc3FinalSealP101AndP002: {
      p101OfflineMissingFilesReturnedNullNot022: false,
      p101OfflineEmptyFilesReturnedNullNot022: false,
      p101OfflineUnreadableAndInvalidReturnedNullNot022: false,
      p101OfflineCmdlineManifestVerIgnored: false,
      p101LiveVmMissingBakedVersionReturnedNullAndError: false,
      p101LiveVmRejectedByMainProcessZeroDataDiskMounts: false,
      p002Spoofed021With022ManifestRejectedInDisklessPreflight: false,
      p002Spoofed021RawDaemonStartRejectedZeroMounts: false,
      p002Spoofed021OfflineImportRejectedAndEvicted: false,
      p002Spoofed021DataDiskAttachedBootsStrictlyZero: false,
      p002Spoofed021HeadZeroDiskSha256Unchanged100Pct: false,
      p002Genuine022FirstBootWroteTrustedIdentityRecord: false,
      p002Genuine022SecondColdBootDirectTrustHitZeroExtraReboot: false
    },
    rc4CanonicalArtifactPathSeal: {
      nonCanonicalKernelInitrdRootfsManifestsRejected: false,
      mixedDirTrustCachePrewarmedForRootfsNew: false,
      electronPreflightAndStartRejectedBeforeBoot: false,
      onboardingResolveAndOfflineImportRejected: false,
      swiftRawDisklessAndDataDiskStartRejectedBeforeBoot: false,
      dataDiskStartRpcCalls: -1,
      disklessVmBoots: -1,
      dataDiskAttachedVmBoots: -1,
      totalVmBoots: -1,
      userDiskSha256Before: '',
      userDiskSha256After: '',
      userDiskSha256Unchanged100Pct: false,
      poisonedSchemaV1IgnoredByElectronAndSwift: false,
      poisonedSchemaV1TriggeredDisklessPreflightAndRejected: false,
      poisonedSchemaV1DataDiskStartRpcCalls: -1,
      poisonedSchemaV1DataDiskAttachedVmBoots: -1,
      poisonedSchemaV1UserDiskSha256Unchanged100Pct: false
    },
    nodePoolSurvivalThreeStates: {
      afterIdleCancel: {
        ok: false,
        poolNodeCount: 0,
        scannerOk: false,
        mihomoStatusOk: false,
        nicsListedOk: false,
        error: 'not_run'
      },
      afterErrorRollback: {
        ok: false,
        poolNodeCount: 0,
        scannerOk: false,
        mihomoStatusOk: false,
        nicsListedOk: false,
        error: 'not_run'
      },
      afterReadyUpgrade: {
        ok: false,
        poolNodeCount: 0,
        scannerOk: false,
        mihomoStatusOk: false,
        nicsListedOk: false,
        error: 'not_run'
      },
      mihomoLazyStartProbeOk: false
    }
  };

  let feedServer: LocalEngineFeedServer | null = null;
  let corruptTestClient: EngineHostClient | null = null;

  try {
    const engineClient = getEngineClient();
    if (!engineClient) {
      throw new Error('EngineHostClient not started in pass1');
    }

    // -------------------------------------------------------------------------
    // 1. Verify /dev/vdb (<userData>/cages-data.ext4) sparse disk & mount health
    // -------------------------------------------------------------------------
    const initialStatus = await engineClient.getStatus(true);
    const dataDiskExists = fs.existsSync(dataDiskPath);
    const ddStat = dataDiskExists ? fs.lstatSync(dataDiskPath) : null;
    const modeOctal = ddStat ? `0${(ddStat.mode & 0o777).toString(8)}` : '';
    const logicalSizeBytes = ddStat ? ddStat.size : 0;
    const allocatedBytes = ddStat ? ddStat.blocks * 512 : 0;

    report.dataDiskInit.exists = dataDiskExists;
    report.dataDiskInit.modeOctal = modeOctal;
    report.dataDiskInit.logicalSizeBytes = logicalSizeBytes;
    report.dataDiskInit.allocatedBytes = allocatedBytes;
    report.dataDiskInit.configuredStorageDevices =
      initialStatus.configured_storage_devices ?? 0;
    report.dataDiskInit.dataDiskAttached = Boolean(
      initialStatus.guest_status?.data_disk_attached
    );
    report.dataDiskInit.dataDiskMounted = Boolean(
      initialStatus.guest_status?.data_disk_mounted
    );
    report.dataDiskInit.dataDiskFormattedOnBoot = Boolean(
      initialStatus.guest_status?.data_disk_formatted_on_boot
    );

    const expected8GiB = 8 * 1024 * 1024 * 1024;
    if (!dataDiskExists || modeOctal !== '0600' || logicalSizeBytes !== expected8GiB) {
      errors.push(
        `Invalid cages-data.ext4 file attributes: exists=${dataDiskExists}, mode=${modeOctal} (expected 0600), size=${logicalSizeBytes} (expected ${expected8GiB})`
      );
    }
    if (allocatedBytes > 256 * 1024 * 1024) {
      errors.push(
        `Expected cages-data.ext4 to be an APFS sparse file (<256MB initial allocation), got ${allocatedBytes} bytes`
      );
    }
    if (
      report.dataDiskInit.configuredStorageDevices !== 2 ||
      !report.dataDiskInit.dataDiskAttached ||
      !report.dataDiskInit.dataDiskMounted ||
      !report.dataDiskInit.dataDiskFormattedOnBoot
    ) {
      errors.push(
        `Expected /dev/vdb to be formatted & mounted at /data on initial boot, got ${JSON.stringify(
          initialStatus.guest_status
        )}`
      );
    }

    // Write distinct CLI binaries & auth credentials into Cage A & Cage B on /dev/vdb
    const cageAExpect: PersistedCageExpectation = {
      cageId: 'cage-persist-a',
      machineId: '',
      claudeCredJson: '{"account":"alice-india","accessToken":"sk-ant-oat01-CAGE_A_SECRET"}',
      codexAuthJson: '{"user":"alice","token":"codex-CAGE_A_TOKEN"}',
      geminiOauthJson: '{"refresh_token":"gemini-CAGE_A_REFRESH"}',
      demoCliOutput: 'DEMO_CLI_CAGE_A_ALIVE_v626'
    };
    const cageBExpect: PersistedCageExpectation = {
      cageId: 'cage-persist-b',
      machineId: '',
      claudeCredJson: '{"account":"bob-us","accessToken":"sk-ant-oat01-CAGE_B_SECRET"}',
      codexAuthJson: '{"user":"bob","token":"codex-CAGE_B_TOKEN"}',
      geminiOauthJson: '{"refresh_token":"gemini-CAGE_B_REFRESH"}',
      demoCliOutput: 'DEMO_CLI_CAGE_B_ALIVE_v626'
    };

    for (const [spec, mockRegion, tz, loc] of [
      [cageAExpect, 'IN', 'Asia/Kolkata', 'en_IN.UTF-8'],
      [cageBExpect, 'US', 'America/Los_Angeles', 'en_US.UTF-8']
    ] as const) {
      const ready = await engineClient.ensurePtyReady({
        cage_id: spec.cageId,
        mock_region: mockRegion,
        timezone: tz,
        locale: loc,
        ephemeral_rootfs: true,
        data_disk_path: dataDiskPath,
        balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
      });
      spec.machineId = String(ready.container.machine_id ?? '').trim();
      if (!/^[0-9a-f]{32}$/.test(spec.machineId)) {
        errors.push(`Expected valid 32-hex machine_id for ${spec.cageId}, got '${spec.machineId}'`);
      }

      const writePy = [
        'import os, stat',
        'home = os.path.expanduser("~")',
        'def wr(rel, content, mode=0o600):',
        '    p = os.path.join(home, rel)',
        '    os.makedirs(os.path.dirname(p), exist_ok=True)',
        '    with open(p, "w", encoding="utf-8") as f:',
        '        f.write(content + "\\n")',
        '        f.flush()',
        '        os.fsync(f.fileno())',
        '    os.chmod(p, mode)',
        `wr(".claude/.credentials.json", ${JSON.stringify(spec.claudeCredJson)})`,
        `wr(".codex/auth.json", ${JSON.stringify(spec.codexAuthJson)})`,
        `wr(".gemini/oauth_creds.json", ${JSON.stringify(spec.geminiOauthJson)})`,
        `wr(".gulugulu-cli/bin/demo-cli", "#!/bin/sh\\necho '${spec.demoCliOutput}'", 0o755)`
      ].join('\n');

      const wrRes = await engineClient.execInCage({
        cage_id: spec.cageId,
        argv: ['/usr/bin/python3', '-S', '-c', writePy],
        timeout_s: 10
      });
      if (!wrRes.ok || wrRes.exit_code !== 0) {
        errors.push(
          `Failed writing persistent files in ${spec.cageId}: rc=${wrRes.exit_code} stderr=${wrRes.stderr}`
        );
      }
    }

    report.dataDiskInit.cageAMachineId = cageAExpect.machineId;
    report.dataDiskInit.cageBMachineId = cageBExpect.machineId;
    if (cageAExpect.machineId === cageBExpect.machineId) {
      errors.push('Cage A and Cage B received identical machine-id values');
    }

    // Verify corrupted /dev/vdb fail-closed behavior on an isolated throwaway data disk
    const corruptDiskPath = path.join(userDataDir, 'corrupt-vdb-probe.ext4');
    {
      const fd = fs.openSync(corruptDiskPath, 'w', 0o600);
      const garbage = Buffer.alloc(65536, 0xde);
      fs.writeSync(fd, garbage, 0, garbage.length, 0);
      fs.ftruncateSync(fd, 64 * 1024 * 1024);
      fs.closeSync(fd);

      corruptTestClient = new EngineHostClient({
        binaryPath: engineHostBinaryPath,
        engineDir: sourceEngineDir,
        liveMode: false,
        dataDiskPath: corruptDiskPath
      });
      await corruptTestClient.start();
      const corruptBoot = await corruptTestClient.startHeadlessVM({
        ephemeral_rootfs: true,
        data_disk_path: corruptDiskPath,
        balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
      });
      const gs = corruptBoot.guest_status;
      const attached = gs?.data_disk_attached === true;
      const notMounted = gs?.data_disk_mounted === false;
      const errStr = typeof gs?.data_disk_error === 'string' ? gs.data_disk_error : null;

      let cageCreateRejected = false;
      try {
        await corruptTestClient.ensurePtyReady({
          cage_id: 'corrupt-probe-cage',
          mock_region: 'IN',
          ephemeral_rootfs: true,
          data_disk_path: corruptDiskPath
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        cageCreateRejected = msg.includes('DATA_DISK_NOT_MOUNTED');
      }

      report.dataDiskInit.corruptDataDiskError = errStr;
      report.dataDiskInit.corruptDataDiskFailClosedVerified =
        attached && notMounted && Boolean(errStr) && cageCreateRejected;

      if (!report.dataDiskInit.corruptDataDiskFailClosedVerified) {
        errors.push(
          `Corrupt /dev/vdb fail-closed check failed: attached=${attached}, notMounted=${notMounted}, cageCreateRejected=${cageCreateRejected}, err=${errStr}`
        );
      }

      await corruptTestClient.stop();
      corruptTestClient = null;
      fs.rmSync(corruptDiskPath, { force: true });
    }

    // -------------------------------------------------------------------------
    // 1B. P0-02 Regression: Existing `cages-data.ext4` with ALL-ZERO First 256 KiB
    //     + Precious Tail Sentinel Bytes MUST NEVER Invoke `mkfs.ext4` & Keep 100% SHA-256!
    // -------------------------------------------------------------------------
    const headZeroDiskPath = path.join(userDataDir, 'p002-head-zero-tail-sentinel.ext4');
    {
      const diskBytes = 64 * 1024 * 1024; // 64 MiB existing disk file
      const sentinelPayload = Buffer.from(
        `GULUGULU_P002_PRECIOUS_USER_TAIL_SENTINEL_${crypto.randomBytes(16).toString('hex')}\n`,
        'utf8'
      );
      const midOffset = 32 * 1024 * 1024;
      const tailOffset = diskBytes - 65536;
      const fd = fs.openSync(headZeroDiskPath, 'w', 0o600);
      // Leave first 262,144 bytes (and up to 32 MiB) 100% all-zero while placing user data in mid & tail!
      fs.ftruncateSync(fd, diskBytes);
      fs.writeSync(fd, sentinelPayload, 0, sentinelPayload.length, midOffset);
      fs.writeSync(fd, sentinelPayload, 0, sentinelPayload.length, tailOffset);
      fs.fsyncSync(fd);
      fs.closeSync(fd);

      const digestBefore = await computeStreamingSha256(headZeroDiskPath);
      report.p002HeadZeroTailSentinelProtected.sha256BeforeBoot = digestBefore.sha256;

      corruptTestClient = new EngineHostClient({
        binaryPath: engineHostBinaryPath,
        engineDir: sourceEngineDir,
        liveMode: false,
        dataDiskPath: headZeroDiskPath
      });
      await corruptTestClient.start();
      const bootSnap = await corruptTestClient.startHeadlessVM({
        ephemeral_rootfs: true,
        data_disk_path: headZeroDiskPath,
        balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
      });
      const gs = bootSnap.guest_status;
      const cmdline = String(bootSnap.effective_kernel_cmdline ?? '');
      const createdNewFlagFalse = bootSnap.created_new_data_disk === false;
      const cmdlineForbidFormat =
        cmdline.includes('gulu.data_disk_format_new=0') &&
        !cmdline.includes('gulu.data_disk_format_new=1');
      const formattedFalse = gs?.data_disk_formatted_on_boot === false;
      const mountedFalseAndCorrupt =
        gs?.data_disk_attached === true &&
        gs?.data_disk_mounted === false &&
        String(gs?.data_disk_error ?? '').includes('DATA_DISK_CORRUPTED_UNRECOGNIZED');

      let cageStartRejected = false;
      try {
        await corruptTestClient.ensurePtyReady({
          cage_id: 'p002-head-zero-cage',
          mock_region: 'US',
          ephemeral_rootfs: true,
          data_disk_path: headZeroDiskPath
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        cageStartRejected = msg.includes('DATA_DISK_NOT_MOUNTED');
      }

      await corruptTestClient.stop();
      corruptTestClient = null;

      const digestAfter = await computeStreamingSha256(headZeroDiskPath);
      const verifyFd = fs.openSync(headZeroDiskPath, 'r');
      const tailReadBuf = Buffer.alloc(sentinelPayload.length);
      fs.readSync(verifyFd, tailReadBuf, 0, tailReadBuf.length, tailOffset);
      fs.closeSync(verifyFd);
      const tailSentinelIntact = tailReadBuf.equals(sentinelPayload);

      // RC2 Seal #1 (P0-02 Pre-Boot Gate):
      // Pair BOTH a `0.2.1` manifest AND a missing-`imageVersion` manifest with the head-zero + tail-nonzero disk
      // and verify rejection BEFORE VM start (0 VM boots, 0 mkfs calls, 100% unchanged disk SHA-256)
      // across EngineOnboardingService, EngineHostClient, AND Swift EngineHostController!
      const testPreBootGateForVariant = async (
        variantLabel: string,
        mutateManifest: (m: Record<string, unknown>) => void
      ): Promise<boolean> => {
        const variantUserData = path.join(userDataDir, `p002-preboot-${variantLabel}`);
        const variantEngineDir = path.join(variantUserData, 'engine');
        fs.mkdirSync(variantEngineDir, { recursive: true, mode: 0o700 });
        for (const fname of ['vmlinuz', 'initrd.img', 'rootfs.ext4']) {
          fs.copyFileSync(
            path.join(sourceEngineDir, fname),
            path.join(variantEngineDir, fname),
            fs.constants.COPYFILE_FICLONE
          );
        }
        const mutManifest = JSON.parse(JSON.stringify(sourceManifestRaw)) as Record<
          string,
          unknown
        >;
        mutateManifest(mutManifest);
        fs.writeFileSync(
          path.join(variantEngineDir, 'manifest.json'),
          JSON.stringify(mutManifest, null, 2) + '\n',
          'utf8'
        );

        let parsedEmptyOk = true;
        if (variantLabel === 'missing-ver') {
          const parsedNoVer = parseEngineManifest(mutManifest);
          parsedEmptyOk = parsedNoVer.imageVersion === '';
        }

        const obSvc = new EngineOnboardingService({
          userDataDir: variantUserData,
          repoRoot,
          engineHostBinaryPath,
          isPackaged: true,
          hasExplicitRepoRoot: false
        });
        const obRes = await obSvc.initializeAndResolveEngine();
        const obBlocked =
          obRes.installed === false &&
          obRes.incompatibleLegacyEngine === true &&
          obRes.errorCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED';

        const gateClient = new EngineHostClient({
          binaryPath: engineHostBinaryPath,
          engineDir: variantEngineDir,
          liveMode: false,
          dataDiskPath: headZeroDiskPath
        });
        let tsStartBlocked = false;
        let swiftDaemonStartBlocked = false;
        let zeroVmStarted = false;
        try {
          await gateClient.start();
          try {
            await gateClient.startHeadlessVM({
              engine_dir: variantEngineDir,
              ephemeral_rootfs: true,
              data_disk_path: headZeroDiskPath,
              balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
            });
          } catch (tsErr) {
            tsStartBlocked = String(tsErr).includes(
              'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
            );
          }
          try {
            await gateClient.call(
              'engine.start',
              {
                engine_dir: variantEngineDir,
                ephemeral_rootfs: true,
                data_disk_path: headZeroDiskPath,
                balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
              },
              10000
            );
          } catch (swiftErr) {
            swiftDaemonStartBlocked = String(swiftErr).includes(
              'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
            );
          }
          const gateSt = await gateClient.getStatus(false);
          zeroVmStarted =
            gateSt.vm_running === false &&
            gateSt.vm_state === 'stopped' &&
            gateSt.created_new_data_disk === false;
        } finally {
          await gateClient.stop().catch(() => {});
          fs.rmSync(variantUserData, { recursive: true, force: true });
        }
        return (
          parsedEmptyOk &&
          obBlocked &&
          tsStartBlocked &&
          swiftDaemonStartBlocked &&
          zeroVmStarted
        );
      };

      const preBoot021Ok = await testPreBootGateForVariant('021', (m) => {
        m.imageVersion = '0.2.1';
      });
      const preBootMissingVerOk = await testPreBootGateForVariant('missing-ver', (m) => {
        delete m.imageVersion;
      });
      const digestAfterPreBootGates = await computeStreamingSha256(headZeroDiskPath);
      fs.rmSync(headZeroDiskPath, { force: true });

      report.p002HeadZeroTailSentinelProtected.sha256AfterBoot = digestAfter.sha256;
      report.p002HeadZeroTailSentinelProtected.sha256Identical100Pct =
        digestAfter.sha256 === digestBefore.sha256 &&
        digestAfter.sizeBytes === digestBefore.sizeBytes;
      report.p002HeadZeroTailSentinelProtected.createdNewDataDiskFlagFalse =
        createdNewFlagFalse;
      report.p002HeadZeroTailSentinelProtected.kernelCmdlineForbidFormatNew =
        cmdlineForbidFormat;
      report.p002HeadZeroTailSentinelProtected.formattedOnBootFalse = formattedFalse;
      report.p002HeadZeroTailSentinelProtected.mountedFalseAndCorruptReported =
        mountedFalseAndCorrupt;
      report.p002HeadZeroTailSentinelProtected.tailSentinelIntact = tailSentinelIntact;
      report.p002HeadZeroTailSentinelProtected.cageStartRejectedFailClosed =
        cageStartRejected;
      report.p002HeadZeroTailSentinelProtected.preBoot021ManifestRejectedBeforeVmStart =
        preBoot021Ok;
      report.p002HeadZeroTailSentinelProtected.preBootMissingVersionRejectedBeforeVmStart =
        preBootMissingVerOk;
      report.p002HeadZeroTailSentinelProtected.preBootFormatCallsZeroAndSha256Unchanged =
        preBoot021Ok &&
        preBootMissingVerOk &&
        digestAfterPreBootGates.sha256 === digestBefore.sha256 &&
        digestAfterPreBootGates.sizeBytes === digestBefore.sizeBytes;

      if (
        !report.p002HeadZeroTailSentinelProtected.sha256Identical100Pct ||
        !createdNewFlagFalse ||
        !cmdlineForbidFormat ||
        !formattedFalse ||
        !mountedFalseAndCorrupt ||
        !tailSentinelIntact ||
        !cageStartRejected ||
        !preBoot021Ok ||
        !preBootMissingVerOk ||
        !report.p002HeadZeroTailSentinelProtected.preBootFormatCallsZeroAndSha256Unchanged
      ) {
        errors.push(
          `P0-02 Head-zero + tail-sentinel & pre-boot gate protection failed: ${JSON.stringify(
            report.p002HeadZeroTailSentinelProtected
          )}`
        );
      }
    }

    // -------------------------------------------------------------------------
    // 1B-RC3. Final Seal Regressions:
    //   (1) P1-01: `_read_boot_identity()` offline unit tests (missing/empty/unreadable/invalid
    //       baked version metadata -> strictly `None`, NEVER `"0.2.2"`) + live VM integration!
    //   (2) P0-02: Spoofed `0.2.1` rootfs + forged `0.2.2` manifest (with matching SHA-256s)
    //       + head-zero tail-sentinel `cages-data.ext4` -> rejected during diskless preflight
    //       with `data_disk_attached_vm_boots === 0` & 100% unchanged disk SHA-256, plus
    //       genuine `0.2.2` first-boot trust record -> second cold-boot direct hit (0 extra reboots)!
    // -------------------------------------------------------------------------
    {
      const enginedScriptPath = path.join(
        repoRoot,
        'guest-image',
        'engine',
        'overlay',
        'usr',
        'local',
        'bin',
        'gulugulu-engined'
      );
      const rc3WorkRoot = path.join(userDataDir, 'rc3-final-seal-work');
      fs.mkdirSync(rc3WorkRoot, { recursive: true, mode: 0o700 });

      try {
        // (1a) Direct offline unit tests on `gulugulu-engined._read_boot_identity()`
        const pyUnitOut = execFileSync(
          '/usr/bin/python3',
          [
            '-c',
            `
import importlib.machinery, importlib.util, json, os, stat, sys, tempfile

engined_path = sys.argv[1]
loader = importlib.machinery.SourceFileLoader("gulugulu_engined_rc3", engined_path)
spec = importlib.util.spec_from_loader("gulugulu_engined_rc3", loader)
mod = importlib.util.module_from_spec(spec)
loader.exec_module(mod)

with tempfile.TemporaryDirectory() as td:
    cmdline = os.path.join(td, "cmdline")
    with open(cmdline, "w", encoding="utf-8") as cf:
        cf.write("console=hvc0 gulu.boot_id=rc3-unit-boot-1 gulu.manifest_ver=0.2.2\\n")

    # Case 1: Both metadata files missing (even when gulu.manifest_ver=0.2.2 is in /proc/cmdline!)
    r_missing = mod._read_boot_identity(
        os.path.join(td, "no-ver"),
        os.path.join(td, "no-meta.json"),
        cmdline,
    )

    # Case 2: Both metadata files empty / whitespace
    v_empty = os.path.join(td, "empty-ver")
    m_empty = os.path.join(td, "empty-meta.json")
    open(v_empty, "w", encoding="utf-8").write("   \\n")
    open(m_empty, "w", encoding="utf-8").write('{"imageVersion": "   "}\\n')
    r_empty = mod._read_boot_identity(v_empty, m_empty, cmdline)

    # Case 3: Unreadable (chmod 0000 when non-root), symlink, directory, and invalid semver/corrupt JSON
    v_unreadable = os.path.join(td, "unreadable-ver")
    m_corrupt = os.path.join(td, "corrupt-meta.json")
    open(v_unreadable, "w", encoding="utf-8").write("0.2.2\\n")
    os.chmod(v_unreadable, 0)
    open(m_corrupt, "w", encoding="utf-8").write("{not-valid-json")
    r_unreadable = mod._read_boot_identity(v_unreadable, m_corrupt, cmdline)
    os.chmod(v_unreadable, 0o600)

    v_invalid = os.path.join(td, "invalid-ver")
    m_dir = os.path.join(td, "dir-meta")
    os.makedirs(m_dir, exist_ok=True)
    open(v_invalid, "w", encoding="utf-8").write("NOT_A_VALID_VERSION\\n")
    r_invalid = mod._read_boot_identity(v_invalid, m_dir, cmdline)

    real_ver = os.path.join(td, "real-ver")
    sym_ver = os.path.join(td, "sym-ver")
    open(real_ver, "w", encoding="utf-8").write("0.2.2\\n")
    os.symlink(real_ver, sym_ver)
    r_symlink = mod._read_boot_identity(sym_ver, os.path.join(td, "no-meta.json"), cmdline)

print(json.dumps({
    "euid": os.geteuid(),
    "missing": r_missing,
    "empty": r_empty,
    "unreadable": r_unreadable,
    "invalid": r_invalid,
    "symlink": r_symlink,
}))
`,
            enginedScriptPath
          ],
          { encoding: 'utf8', timeout: 15000 }
        );
        const unitParsed = JSON.parse(pyUnitOut.trim()) as {
          euid: number;
          missing: [string | null, string | null, string | null, string | null];
          empty: [string | null, string | null, string | null, string | null];
          unreadable: [string | null, string | null, string | null, string | null];
          invalid: [string | null, string | null, string | null, string | null];
          symlink: [string | null, string | null, string | null, string | null];
        };

        const isStrictlyNullAndErr = (
          tup: [string | null, string | null, string | null, string | null]
        ): boolean =>
          tup[0] === null &&
          tup[1] === null &&
          tup[0] !== '0.2.2' &&
          tup[1] !== '0.2.2' &&
          typeof tup[3] === 'string' &&
          tup[3].includes('BUILT_IMAGE_VERSION_UNAVAILABLE');

        report.rc3FinalSealP101AndP002.p101OfflineMissingFilesReturnedNullNot022 =
          isStrictlyNullAndErr(unitParsed.missing) &&
          unitParsed.missing[2] === 'rc3-unit-boot-1';
        report.rc3FinalSealP101AndP002.p101OfflineEmptyFilesReturnedNullNot022 =
          isStrictlyNullAndErr(unitParsed.empty);
        report.rc3FinalSealP101AndP002.p101OfflineUnreadableAndInvalidReturnedNullNot022 =
          (unitParsed.euid === 0 || isStrictlyNullAndErr(unitParsed.unreadable)) &&
          isStrictlyNullAndErr(unitParsed.invalid) &&
          isStrictlyNullAndErr(unitParsed.symlink);
        report.rc3FinalSealP101AndP002.p101OfflineCmdlineManifestVerIgnored =
          unitParsed.missing[0] === null && unitParsed.missing[1] === null;

        // Build TWO surgical APFS CoW ext4 fixtures in parallel:
        //  - `missingVerDir`: `/etc/gulugulu-engine-version` & `/etc/gulugulu/engine-release.json` blanked (`"     "`)
        //    while `manifest.json` claims `imageVersion: "0.2.2"` with matching artifact SHA-256s;
        //  - `spoofed021Dir`: `/etc/gulugulu-engine-version` & `/etc/gulugulu/engine-release.json` set to `"0.2.1"`
        //    while `manifest.json` is forged to `imageVersion: "0.2.2"` with matching artifact SHA-256s!
        const missingVerEngineDir = path.join(rc3WorkRoot, 'p101-missing-baked-engine');
        const spoofed021EngineDir = path.join(rc3WorkRoot, 'p002-spoofed-021-engine');

        execFileSync(
          '/usr/bin/python3',
          [
            '-c',
            `
import concurrent.futures, importlib.util, json, os, sys

repo_root, src_dir, missing_dir, spoof_dir = sys.argv[1:5]
helper_path = os.path.join(repo_root, "scripts", "make-test-engine-bump-fixture.py")
spec = importlib.util.spec_from_file_location("bump_helper", helper_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

base_manifest = json.load(open(os.path.join(src_dir, "manifest.json"), "r", encoding="utf-8"))
src_ver = str(base_manifest["imageVersion"]).strip()
assert len(src_ver) == 5, f"Expected 5-char base version (e.g. 0.2.2), got {src_ver!r}"

def build_variant(dst_dir: str, replacement_5char: str) -> None:
    os.makedirs(dst_dir, exist_ok=True)
    for fname in ("vmlinuz", "initrd.img", "rootfs.ext4"):
        mod.cow_copy(os.path.join(src_dir, fname), os.path.join(dst_dir, fname))
    dst_rootfs = os.path.join(dst_dir, "rootfs.ext4")
    patcher = mod.Ext4InPlaceVersionPatcher(dst_rootfs)
    try:
        patcher.replace_same_length_in_small_file("/etc/gulugulu-engine-version", src_ver, replacement_5char)
        patcher.replace_same_length_in_small_file("/etc/gulugulu/engine-release.json", src_ver, replacement_5char)
    finally:
        patcher.close()
    r_size, r_sha = mod.sha256_file(dst_rootfs)
    forged = json.loads(json.dumps(base_manifest))
    forged["imageVersion"] = "0.2.2"
    forged["artifacts"]["rootfs"]["sizeBytes"] = r_size
    forged["artifacts"]["rootfs"]["sha256"] = r_sha
    with open(os.path.join(dst_dir, "manifest.json"), "w", encoding="utf-8") as wf:
        json.dump(forged, wf, indent=2)
        wf.write("\\n")

with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    f1 = pool.submit(build_variant, missing_dir, "     ")
    f2 = pool.submit(build_variant, spoof_dir, "0.2.1")
    f1.result()
    f2.result()
`,
            repoRoot,
            sourceEngineDir,
            missingVerEngineDir,
            spoofed021EngineDir
          ],
          { encoding: 'utf8', timeout: 60000 }
        );

        // Create head-zero (first 256 KiB all-zero) + tail-sentinel `cages-data.ext4` test disk
        const rc3ProtectedDiskPath = path.join(rc3WorkRoot, 'cages-data.ext4');
        const rc3DiskBytes = 64 * 1024 * 1024;
        const rc3TailSentinel = Buffer.from(
          `RC3_P002_ZERO_MOUNT_TAIL_SENTINEL_${crypto.randomBytes(16).toString('hex')}\n`,
          'utf8'
        );
        const rc3MidOffset = 32 * 1024 * 1024;
        const rc3TailOffset = rc3DiskBytes - 65536;
        {
          const fd = fs.openSync(rc3ProtectedDiskPath, 'w', 0o600);
          fs.ftruncateSync(fd, rc3DiskBytes);
          fs.writeSync(fd, rc3TailSentinel, 0, rc3TailSentinel.length, rc3MidOffset);
          fs.writeSync(fd, rc3TailSentinel, 0, rc3TailSentinel.length, rc3TailOffset);
          fs.fsyncSync(fd);
          fs.closeSync(fd);
        }
        const rc3DiskDigestInitial = await computeStreamingSha256(rc3ProtectedDiskPath);

        // (1b) P1-01 Live VM Integration: Boot missing-baked-version rootfs directly in diskless mode
        //      to confirm Guest returns `built_image_version: null` + `built_image_version_error`,
        //      AND confirm Main Process `startHeadlessVM` with `data_disk_path` rejects in preflight
        //      with 0 data-disk mounts + triggers `EngineOnboardingService` compatibility rejection!
        {
          const p101UserData = path.join(rc3WorkRoot, 'p101-userdata');
          fs.mkdirSync(p101UserData, { recursive: true, mode: 0o700 });
          const p101Client = new EngineHostClient({
            binaryPath: engineHostBinaryPath,
            engineDir: missingVerEngineDir,
            liveMode: false,
            dataDiskPath: rc3ProtectedDiskPath,
            userDataDir: p101UserData
          });
          try {
            await p101Client.start();
            // Probe raw diskless boot first to inspect actual Guest vsock response
            const rawDiskless = await p101Client.startHeadlessVM({
              engine_dir: missingVerEngineDir,
              ephemeral_rootfs: true,
              data_disk_path: null,
              diskless_preflight: true,
              balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
            });
            const rawGs = rawDiskless.guest_status;
            const liveNullNot022 =
              String(rawGs?.built_image_version ?? '') !== '0.2.2' &&
              (rawGs?.built_image_version === null ||
                rawGs?.built_image_version === undefined) &&
              (rawGs?.image_version === null || rawGs?.image_version === undefined) &&
              typeof rawGs?.built_image_version_error === 'string' &&
              rawGs.built_image_version_error.includes('BUILT_IMAGE_VERSION_UNAVAILABLE') &&
              rawGs.data_disk_attached === false;
            await p101Client.stopHeadlessVM({ forceWithoutSyncError: true });

            // Now attempt production `startHeadlessVM` WITH `data_disk_path: rc3ProtectedDiskPath`!
            let caughtP101Err: unknown = null;
            try {
              await p101Client.startHeadlessVM({
                engine_dir: missingVerEngineDir,
                ephemeral_rootfs: true,
                data_disk_path: rc3ProtectedDiskPath,
                balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
              });
            } catch (err) {
              caughtP101Err = err;
            }
            const p101ErrMsg =
              caughtP101Err instanceof Error ? caughtP101Err.message : String(caughtP101Err ?? '');
            const p101St = await p101Client.getStatus(false);

            const p101Ob = new EngineOnboardingService({
              userDataDir: p101UserData,
              repoRoot,
              engineHostBinaryPath,
              isPackaged: true,
              hasExplicitRepoRoot: false
            });
            const p101ObSnap = p101Ob.recordInitialBootFailure(caughtP101Err);

            report.rc3FinalSealP101AndP002.p101LiveVmMissingBakedVersionReturnedNullAndError =
              liveNullNot022;
            report.rc3FinalSealP101AndP002.p101LiveVmRejectedByMainProcessZeroDataDiskMounts =
              p101ErrMsg.includes('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED') &&
              p101ErrMsg.includes('BUILT_IMAGE_VERSION_UNAVAILABLE') &&
              p101St.data_disk_attached_vm_boots === 0 &&
              p101Client.preflightMetrics.dataDiskStartRpcCalls === 0 &&
              p101St.vm_running === false &&
              !fs.existsSync(p101Client.trustedIdentitiesPath) &&
              p101ObSnap.onboardingRequired === true &&
              p101ObSnap.progress.errorCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED';
          } finally {
            await p101Client.stop().catch(() => {});
          }
        }

        // (2a) P0-02 Spoofed `0.2.1` rootfs + Forged `0.2.2` manifest (100% matching component SHA-256s!):
        //      Verify `verifyEngineDirectoryIntegrity` passes SHA-256 check, yet Diskless Identity Preflight
        //      catches `built_image_version === "0.2.1"`, rejects with `0` data-disk mounts across BOTH
        //      `EngineHostClient`, raw Swift `engine.start`, AND `EngineOnboardingService.importOfflineEngine`,
        //      keeping head-zero + tail-sentinel `cages-data.ext4` SHA-256 100% unchanged!
        {
          const spoofIntegrity = await verifyEngineDirectoryIntegrity(spoofed021EngineDir);
          const spoofUserData = path.join(rc3WorkRoot, 'p002-spoof-userdata');
          fs.mkdirSync(spoofUserData, { recursive: true, mode: 0o700 });

          const spoofClient = new EngineHostClient({
            binaryPath: engineHostBinaryPath,
            engineDir: spoofed021EngineDir,
            liveMode: false,
            dataDiskPath: rc3ProtectedDiskPath,
            userDataDir: spoofUserData
          });
          try {
            await spoofClient.start();

            let spoofTsRejected = false;
            try {
              await spoofClient.startHeadlessVM({
                engine_dir: spoofed021EngineDir,
                ephemeral_rootfs: true,
                data_disk_path: rc3ProtectedDiskPath,
                balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              spoofTsRejected =
                msg.includes('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED') &&
                msg.includes('0.2.1');
            }

            // Also attempt raw JSON-RPC `engine.start` directly to Swift daemon bypassing TypeScript!
            let spoofSwiftRawRejected = false;
            try {
              await spoofClient.call(
                'engine.start',
                {
                  engine_dir: spoofed021EngineDir,
                  ephemeral_rootfs: true,
                  data_disk_path: rc3ProtectedDiskPath,
                  balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
                },
                10000
              );
            } catch (rawErr) {
              spoofSwiftRawRejected = String(rawErr).includes(
                'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
              );
            }

            // Also run full `EngineOnboardingService.importOfflineEngine({ directoryPath })` hooked to real preflight!
            const spoofOb = new EngineOnboardingService({
              userDataDir: spoofUserData,
              repoRoot,
              engineHostBinaryPath,
              isPackaged: true,
              hasExplicitRepoRoot: false,
              onEngineReadyToBoot: async ({ engineDir: stagedTargetDir, manifest: targetManifest }) => {
                await spoofClient.ensureEngineIdentityPreflighted(stagedTargetDir, {
                  expectedManifestVersion: targetManifest.imageVersion,
                  dataDiskPath: rc3ProtectedDiskPath,
                  contextLabel: 'p002-offline-import-test'
                });
                await spoofClient.startHeadlessVM({
                  engine_dir: stagedTargetDir,
                  ephemeral_rootfs: true,
                  data_disk_path: rc3ProtectedDiskPath,
                  balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
                });
              },
              onStopEngineBeforeRollback: async () => {
                await spoofClient.stopHeadlessVM({ forceWithoutSyncError: true });
              }
            });
            const offlineImportSnap = await spoofOb.importOfflineEngine({
              directoryPath: spoofed021EngineDir
            });
            const spoofSt = await spoofClient.getStatus(false);
            const digestAfterSpoofAttempts = await computeStreamingSha256(
              rc3ProtectedDiskPath
            );
            const checkFd = fs.openSync(rc3ProtectedDiskPath, 'r');
            const tailVerify = Buffer.alloc(rc3TailSentinel.length);
            fs.readSync(checkFd, tailVerify, 0, tailVerify.length, rc3TailOffset);
            fs.closeSync(checkFd);

            report.rc3FinalSealP101AndP002.p002Spoofed021With022ManifestRejectedInDisklessPreflight =
              spoofIntegrity.ok === true &&
              spoofIntegrity.manifest?.imageVersion === '0.2.2' &&
              spoofTsRejected &&
              (spoofSt.diskless_vm_boots ?? 0) >= 1 &&
              !fs.existsSync(spoofClient.trustedIdentitiesPath);
            report.rc3FinalSealP101AndP002.p002Spoofed021RawDaemonStartRejectedZeroMounts =
              spoofSwiftRawRejected;
            report.rc3FinalSealP101AndP002.p002Spoofed021OfflineImportRejectedAndEvicted =
              offlineImportSnap.engineInstalled === false &&
              offlineImportSnap.engineReady === false &&
              offlineImportSnap.onboardingRequired === true &&
              offlineImportSnap.progress.errorCode ===
                'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' &&
              !fs.existsSync(path.join(spoofUserData, 'engine'));
            report.rc3FinalSealP101AndP002.p002Spoofed021DataDiskAttachedBootsStrictlyZero =
              spoofSt.data_disk_attached_vm_boots === 0 &&
              spoofClient.preflightMetrics.dataDiskStartRpcCalls === 0 &&
              spoofSt.vm_running === false &&
              spoofSt.vm_state === 'stopped';
            report.rc3FinalSealP101AndP002.p002Spoofed021HeadZeroDiskSha256Unchanged100Pct =
              digestAfterSpoofAttempts.sha256 === rc3DiskDigestInitial.sha256 &&
              digestAfterSpoofAttempts.sizeBytes === rc3DiskDigestInitial.sizeBytes &&
              tailVerify.equals(rc3TailSentinel);
          } finally {
            await spoofClient.stop().catch(() => {});
          }
        }

        // (2b) P0-02 Genuine `0.2.2` First Boot (Diskless Preflight -> Writes `trusted-engine-identities.json` -> Data-Disk Boot)
        //      followed by Second Cold Boot (Direct Trust Hit -> `diskless_vm_boots === 0`, `data_disk_attached_vm_boots === 1`, 0 extra reboots)!
        {
          const trustCycleUserData = path.join(rc3WorkRoot, 'p002-trust-cycle-userdata');
          fs.mkdirSync(trustCycleUserData, { recursive: true, mode: 0o700 });
          const trustCycleDiskPath = path.join(trustCycleUserData, 'cages-data.ext4');
          const trustJsonPath = path.join(
            trustCycleUserData,
            TRUSTED_ENGINE_IDENTITIES_FILENAME
          );

          let firstBootOk = false;
          const boot1Client = new EngineHostClient({
            binaryPath: engineHostBinaryPath,
            engineDir: sourceEngineDir,
            liveMode: false,
            dataDiskPath: trustCycleDiskPath,
            userDataDir: trustCycleUserData
          });
          try {
            await boot1Client.start();
            const snap1 = await boot1Client.startHeadlessVM({
              engine_dir: sourceEngineDir,
              ephemeral_rootfs: true,
              data_disk_path: trustCycleDiskPath,
              balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
            });
            const st1 = await boot1Client.getStatus(true);
            const trustStore = readTrustedEngineIdentities(trustJsonPath);
            const trustEntries = Object.values(trustStore.entries);
            const trustStat = fs.existsSync(trustJsonPath)
              ? fs.lstatSync(trustJsonPath)
              : null;
            const trustMode = trustStat
              ? `0${(trustStat.mode & 0o777).toString(8)}`
              : '';

            const trustRawParsed = fs.existsSync(trustJsonPath)
              ? (JSON.parse(fs.readFileSync(trustJsonPath, 'utf8')) as {
                  schemaVersion?: unknown;
                })
              : null;

            firstBootOk =
              snap1.vm_running === true &&
              st1.guest_status?.data_disk_attached === true &&
              st1.guest_status?.data_disk_mounted === true &&
              st1.guest_status?.built_image_version === '0.2.2' &&
              st1.diskless_vm_boots === 1 &&
              st1.data_disk_attached_vm_boots === 1 &&
              st1.total_vm_boots === 2 &&
              boot1Client.preflightMetrics.disklessPreflightBoots === 1 &&
              trustMode === '0600' &&
              trustRawParsed?.schemaVersion === TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION &&
              trustStore.schemaVersion === TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION &&
              trustEntries.length === 1 &&
              trustEntries[0].builtImageVersion === '0.2.2';
          } finally {
            await boot1Client.stop().catch(() => {});
          }

          let secondColdBootDirectHitOk = false;
          const boot2Client = new EngineHostClient({
            binaryPath: engineHostBinaryPath,
            engineDir: sourceEngineDir,
            liveMode: false,
            dataDiskPath: trustCycleDiskPath,
            userDataDir: trustCycleUserData
          });
          try {
            await boot2Client.start();
            const snap2 = await boot2Client.startHeadlessVM({
              engine_dir: sourceEngineDir,
              ephemeral_rootfs: true,
              data_disk_path: trustCycleDiskPath,
              balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
            });
            const st2 = await boot2Client.getStatus(true);

            secondColdBootDirectHitOk =
              snap2.vm_running === true &&
              st2.guest_status?.data_disk_attached === true &&
              st2.guest_status?.data_disk_mounted === true &&
              st2.guest_status?.built_image_version === '0.2.2' &&
              st2.diskless_vm_boots === 0 &&
              st2.data_disk_attached_vm_boots === 1 &&
              st2.total_vm_boots === 1 &&
              boot2Client.preflightMetrics.trustCacheHits === 1 &&
              boot2Client.preflightMetrics.disklessPreflightBoots === 0;
          } finally {
            await boot2Client.stop().catch(() => {});
          }

          report.rc3FinalSealP101AndP002.p002Genuine022FirstBootWroteTrustedIdentityRecord =
            firstBootOk;
          report.rc3FinalSealP101AndP002.p002Genuine022SecondColdBootDirectTrustHitZeroExtraReboot =
            secondColdBootDirectHitOk;

          // (2c) RC4 Final P0-02 Canonical-Path Seal (Mixed-Directory Confusion Regression):
          //      Place OLD `0.2.1` `rootfs.ext4` alongside ALREADY-TRUST-CACHED genuine `0.2.2` `rootfs-new.ext4`
          //      in the same directory, with `manifest.json` (`imageVersion: "0.2.2"`) pointing `artifacts.rootfs.filename`
          //      at `"rootfs-new.ext4"`. Verify BOTH Electron and Swift reject BEFORE diskless preflight / VM start:
          //      `dataDiskStartRpcCalls === 0`, `data_disk_attached_vm_boots === 0`, and user disk SHA-256 100% unchanged!
          {
            const mixedUserData = path.join(rc3WorkRoot, 'p002-rc4-mixed-userdata');
            const mixedEngineDir = path.join(rc3WorkRoot, 'p002-rc4-mixed-engine');
            fs.mkdirSync(mixedUserData, { recursive: true, mode: 0o700 });
            fs.mkdirSync(mixedEngineDir, { recursive: true, mode: 0o700 });

            // Pre-warm `<mixedUserData>/trusted-engine-identities.json` with the authentic 0.2.2 trust record from (2b)!
            const mixedTrustJsonPath = path.join(
              mixedUserData,
              TRUSTED_ENGINE_IDENTITIES_FILENAME
            );
            fs.copyFileSync(trustJsonPath, mixedTrustJsonPath);
            fs.chmodSync(mixedTrustJsonPath, 0o600);
            const prewarmedStore = readTrustedEngineIdentities(mixedTrustJsonPath);
            const expected022IdentityKey = `${sourceManifest.artifacts.vmlinuz.sha256.toLowerCase()}:${sourceManifest.artifacts.initrd.sha256.toLowerCase()}:${sourceManifest.artifacts.rootfs.sha256.toLowerCase()}`;
            const prewarmedHit = prewarmedStore.entries[expected022IdentityKey];

            // Populate `mixedEngineDir`:
            // - `vmlinuz` & `initrd.img`: genuine 0.2.2
            // - `rootfs.ext4`: OLD 0.2.1 (`spoofed021EngineDir/rootfs.ext4`, which VM boot would actually load!)
            // - `rootfs-new.ext4`: GENUINE 0.2.2 (`sourceEngineDir/rootfs.ext4`, matching `prewarmedHit`!)
            fs.copyFileSync(
              path.join(sourceEngineDir, 'vmlinuz'),
              path.join(mixedEngineDir, 'vmlinuz'),
              fs.constants.COPYFILE_FICLONE
            );
            fs.copyFileSync(
              path.join(sourceEngineDir, 'initrd.img'),
              path.join(mixedEngineDir, 'initrd.img'),
              fs.constants.COPYFILE_FICLONE
            );
            fs.copyFileSync(
              path.join(spoofed021EngineDir, 'rootfs.ext4'),
              path.join(mixedEngineDir, 'rootfs.ext4'),
              fs.constants.COPYFILE_FICLONE
            );
            fs.copyFileSync(
              path.join(sourceEngineDir, 'rootfs.ext4'),
              path.join(mixedEngineDir, 'rootfs-new.ext4'),
              fs.constants.COPYFILE_FICLONE
            );

            const mixedManifestRaw = JSON.parse(
              JSON.stringify(sourceManifestRaw)
            ) as Record<string, unknown>;
            mixedManifestRaw.imageVersion = '0.2.2';
            (
              (mixedManifestRaw.artifacts as Record<string, Record<string, unknown>>)
                .rootfs
            ).filename = 'rootfs-new.ext4';
            fs.writeFileSync(
              path.join(mixedEngineDir, 'manifest.json'),
              JSON.stringify(mixedManifestRaw, null, 2) + '\n',
              'utf8'
            );

            // 1. Unit-check all 3 components reject non-canonical custom filenames with ENGINE_MANIFEST_NONCANONICAL_ARTIFACT
            const checkManifestThrowsNonCanonical = (
              mutate: (arts: Record<string, Record<string, unknown>>) => void
            ): boolean => {
              const clone = JSON.parse(JSON.stringify(sourceManifestRaw)) as Record<
                string,
                unknown
              >;
              clone.imageVersion = '0.2.2';
              mutate(clone.artifacts as Record<string, Record<string, unknown>>);
              try {
                parseEngineManifest(clone);
                return false;
              } catch (err) {
                return String(err).includes('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT');
              }
            };
            const nonCanonicalAll3Rejected =
              checkManifestThrowsNonCanonical((a) => {
                a.vmlinuz.filename = 'vmlinuz-0.2.2';
              }) &&
              checkManifestThrowsNonCanonical((a) => {
                a.initrd.filename = 'initrd-0.2.2.img';
              }) &&
              checkManifestThrowsNonCanonical((a) => {
                a.rootfs.filename = 'rootfs-new.ext4';
              }) &&
              checkManifestThrowsNonCanonical((a) => {
                a.rootfs.filename = 'rootfs-0.2.2.ext4';
              });

            // 2. Verify canonical fixed-path digest helper strictly hashes `rootfs.ext4` (0.2.1), NEVER `rootfs-new.ext4` (0.2.2)!
            const canonicalMixedDigests =
              await computeEngineDirectoryArtifactsSha256(mixedEngineDir);
            const spoof021ManifestParsed = parseEngineManifest(
              fs.readFileSync(path.join(spoofed021EngineDir, 'manifest.json'), 'utf8')
            );
            const trustCachePrewarmedAndCanonicalHashLocked =
              Boolean(prewarmedHit) &&
              prewarmedHit.builtImageVersion === '0.2.2' &&
              canonicalMixedDigests.rootfs.sha256 ===
                spoof021ManifestParsed.artifacts.rootfs.sha256 &&
              canonicalMixedDigests.rootfs.sha256 !==
                sourceManifest.artifacts.rootfs.sha256 &&
              canonicalMixedDigests.identityKey !== expected022IdentityKey;

            const diskBeforeMixed = await computeStreamingSha256(rc3ProtectedDiskPath);

            // 3. Electron `verifyEngineDirectoryIntegrity`, `resolveVerifiedEngineArtifactDigests`, & `EngineOnboardingService`
            const mixedIntegrity = await verifyEngineDirectoryIntegrity(mixedEngineDir);
            let resolveDigestsRejected = false;
            try {
              await resolveVerifiedEngineArtifactDigests(mixedEngineDir);
            } catch (err) {
              resolveDigestsRejected = String(err).includes(
                'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
              );
            }

            const mixedExplicitOb = new EngineOnboardingService({
              userDataDir: path.join(rc3WorkRoot, 'p002-rc4-explicit-ob'),
              repoRoot,
              engineHostBinaryPath,
              isPackaged: true,
              hasExplicitRepoRoot: false,
              explicitEngineDir: mixedEngineDir
            });
            const mixedExplicitRes = await mixedExplicitOb.initializeAndResolveEngine();

            let mixedImportBootHookCalls = 0;
            const mixedImportOb = new EngineOnboardingService({
              userDataDir: path.join(rc3WorkRoot, 'p002-rc4-import-ob'),
              repoRoot,
              engineHostBinaryPath,
              isPackaged: true,
              hasExplicitRepoRoot: false,
              onEngineReadyToBoot: async () => {
                mixedImportBootHookCalls += 1;
              }
            });
            const mixedImportSnap = await mixedImportOb.importOfflineEngine({
              directoryPath: mixedEngineDir
            });

            const onboardingRejectedOk =
              mixedExplicitRes.installed === false &&
              mixedExplicitRes.errorCode === 'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT' &&
              mixedImportBootHookCalls === 0 &&
              mixedImportSnap.engineInstalled === false &&
              mixedImportSnap.engineReady === false &&
              mixedImportSnap.progress.errorCode ===
                'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT';

            // 4. Live Electron `EngineHostClient` + Raw Swift `EngineHostController` (`engine.start`) assertions
            const mixedClient = new EngineHostClient({
              binaryPath: engineHostBinaryPath,
              engineDir: mixedEngineDir,
              liveMode: false,
              dataDiskPath: rc3ProtectedDiskPath,
              userDataDir: mixedUserData
            });
            let electronPreflightRejected = false;
            let electronStartRejected = false;
            let swiftRawDisklessRejected = false;
            let swiftRawDataDiskRejected = false;
            let mixedDataDiskStartRpcCalls = -1;
            let mixedDisklessVmBoots = -1;
            let mixedDataDiskAttachedVmBoots = -1;
            let mixedTotalVmBoots = -1;
            let mixedVmStillStopped = false;

            try {
              await mixedClient.start();

              try {
                await mixedClient.ensureEngineIdentityPreflighted(mixedEngineDir, {
                  expectedManifestVersion: '0.2.2',
                  dataDiskPath: rc3ProtectedDiskPath,
                  contextLabel: 'rc4-mixed-preflight'
                });
              } catch (err) {
                electronPreflightRejected = String(err).includes(
                  'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
                );
              }

              try {
                await mixedClient.startHeadlessVM({
                  engine_dir: mixedEngineDir,
                  ephemeral_rootfs: true,
                  data_disk_path: rc3ProtectedDiskPath,
                  balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
                });
              } catch (err) {
                electronStartRejected = String(err).includes(
                  'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
                );
              }

              // Bypass TypeScript directly to Swift daemon: (i) diskless preflight mode
              try {
                await mixedClient.call(
                  'engine.start',
                  {
                    engine_dir: mixedEngineDir,
                    ephemeral_rootfs: true,
                    data_disk_path: null,
                    diskless_preflight: true,
                    balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
                  },
                  10000
                );
              } catch (rawDisklessErr) {
                swiftRawDisklessRejected = String(rawDisklessErr).includes(
                  'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
                );
              }

              // Bypass TypeScript directly to Swift daemon: (ii) persistent data-disk mode WITH pre-warmed trusted_identity_key!
              try {
                await mixedClient.call(
                  'engine.start',
                  {
                    engine_dir: mixedEngineDir,
                    ephemeral_rootfs: true,
                    data_disk_path: rc3ProtectedDiskPath,
                    trusted_identity_key: expected022IdentityKey,
                    balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
                  },
                  10000
                );
              } catch (rawDataDiskErr) {
                swiftRawDataDiskRejected = String(rawDataDiskErr).includes(
                  'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
                );
              }

              const mixedSt = await mixedClient.getStatus(false);
              mixedDataDiskStartRpcCalls =
                mixedClient.preflightMetrics.dataDiskStartRpcCalls;
              mixedDisklessVmBoots = mixedSt.diskless_vm_boots ?? -1;
              mixedDataDiskAttachedVmBoots = mixedSt.data_disk_attached_vm_boots ?? -1;
              mixedTotalVmBoots = mixedSt.total_vm_boots ?? -1;
              mixedVmStillStopped =
                mixedSt.vm_running === false &&
                mixedSt.vm_state === 'stopped' &&
                mixedClient.preflightMetrics.trustCacheHits === 0 &&
                mixedClient.preflightMetrics.disklessPreflightBoots === 0;
            } finally {
              await mixedClient.stop().catch(() => {});
            }

            const diskAfterMixed = await computeStreamingSha256(rc3ProtectedDiskPath);
            const mixedTailFd = fs.openSync(rc3ProtectedDiskPath, 'r');
            const mixedTailBuf = Buffer.alloc(rc3TailSentinel.length);
            fs.readSync(mixedTailFd, mixedTailBuf, 0, mixedTailBuf.length, rc3TailOffset);
            fs.closeSync(mixedTailFd);
            const diskUnchanged100Pct =
              diskBeforeMixed.sha256 === rc3DiskDigestInitial.sha256 &&
              diskAfterMixed.sha256 === diskBeforeMixed.sha256 &&
              diskAfterMixed.sizeBytes === diskBeforeMixed.sizeBytes &&
              mixedTailBuf.equals(rc3TailSentinel);

            // (2d) RC4 Poisoned Legacy RC3 `schemaVersion: 1` Trust Record Invalidation Regression:
            //      Pre-write a forged `schemaVersion: 1` `trusted-engine-identities.json` that falsely binds
            //      the canonical old `0.2.1` `rootfs.ext4` (`spoofed021EngineDir`) SHA-256 triplet + statWitness
            //      to `builtImageVersion: "0.2.2"`. Verify BOTH Swift and Electron reject/ignore `schemaVersion: 1`,
            //      Electron forces fresh diskless preflight and blocks the `0.2.1` image, `dataDiskStartRpcCalls === 0`,
            //      `data_disk_attached_vm_boots === 0`, and user disk SHA-256 remains 100% unchanged!
            const poisonedV1UserData = path.join(
              rc3WorkRoot,
              'p002-rc4-poisoned-v1-userdata'
            );
            fs.mkdirSync(poisonedV1UserData, { recursive: true, mode: 0o700 });
            const poisonedV1TrustPath = path.join(
              poisonedV1UserData,
              TRUSTED_ENGINE_IDENTITIES_FILENAME
            );
            const spoof021CanonicalDigests =
              await computeEngineDirectoryArtifactsSha256(spoofed021EngineDir);
            const forgedLegacyV1Store = {
              schemaVersion: 1,
              entries: {
                [spoof021CanonicalDigests.identityKey]: {
                  identityKey: spoof021CanonicalDigests.identityKey,
                  vmlinuzSha256: spoof021CanonicalDigests.vmlinuz.sha256,
                  vmlinuzSizeBytes: spoof021CanonicalDigests.vmlinuz.sizeBytes,
                  initrdSha256: spoof021CanonicalDigests.initrd.sha256,
                  initrdSizeBytes: spoof021CanonicalDigests.initrd.sizeBytes,
                  rootfsSha256: spoof021CanonicalDigests.rootfs.sha256,
                  rootfsSizeBytes: spoof021CanonicalDigests.rootfs.sizeBytes,
                  builtImageVersion: '0.2.2',
                  verifiedAt: '2026-12-25T00:00:00.000Z',
                  lastStatWitness: spoof021CanonicalDigests.statWitness
                }
              }
            };
            fs.writeFileSync(
              poisonedV1TrustPath,
              JSON.stringify(forgedLegacyV1Store, null, 2) + '\n',
              { encoding: 'utf8', mode: 0o600 }
            );
            fs.chmodSync(poisonedV1TrustPath, 0o600);

            const parsedPoisonedV1 = readTrustedEngineIdentities(poisonedV1TrustPath);
            const electronReaderIgnoredV1 =
              TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION === 2 &&
              parsedPoisonedV1.schemaVersion === 2 &&
              Object.keys(parsedPoisonedV1.entries).length === 0;

            const diskBeforeV1Poison =
              await computeStreamingSha256(rc3ProtectedDiskPath);

            const poisonV1Client = new EngineHostClient({
              binaryPath: engineHostBinaryPath,
              engineDir: spoofed021EngineDir,
              liveMode: false,
              dataDiskPath: rc3ProtectedDiskPath,
              userDataDir: poisonedV1UserData
            });
            let swiftRejectedSchemaV1 = false;
            let swiftBootsAfterRawCall = -1;
            let electronRejectedOld021AfterPreflight = false;
            let poisonV1DataDiskStartRpcCalls = -1;
            let poisonV1DataDiskAttachedVmBoots = -1;
            let poisonV1TriggeredDisklessPreflight = false;

            try {
              await poisonV1Client.start();

              // 1. Direct raw JSON-RPC `engine.start` to Swift daemon WITH `trusted_identity_key` while
              //    `schemaVersion: 1` `trusted-engine-identities.json` is on disk -> Swift MUST reject `schemaVersion != 2`!
              try {
                await poisonV1Client.call(
                  'engine.start',
                  {
                    engine_dir: spoofed021EngineDir,
                    ephemeral_rootfs: true,
                    data_disk_path: rc3ProtectedDiskPath,
                    trusted_identity_key: spoof021CanonicalDigests.identityKey,
                    balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
                  },
                  10000
                );
              } catch (rawV1Err) {
                const msg = String(rawV1Err);
                swiftRejectedSchemaV1 =
                  msg.includes('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED') &&
                  msg.includes('schemaVersion');
              }
              const stAfterRawSwiftV1 = await poisonV1Client.getStatus(false);
              swiftBootsAfterRawCall = stAfterRawSwiftV1.total_vm_boots ?? -1;

              // 2. Electron `startHeadlessVM` -> MUST ignore `schemaVersion: 1` (`trustCacheHits === 0`),
              //    force a fresh diskless preflight boot (`disklessPreflightBoots === 1`), measure Guest `0.2.1`,
              //    and reject BEFORE sending any data-disk `engine.start` RPC!
              try {
                await poisonV1Client.startHeadlessVM({
                  engine_dir: spoofed021EngineDir,
                  ephemeral_rootfs: true,
                  data_disk_path: rc3ProtectedDiskPath,
                  balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
                });
              } catch (tsV1Err) {
                const msg = String(tsV1Err);
                electronRejectedOld021AfterPreflight =
                  msg.includes('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED') &&
                  msg.includes('0.2.1');
              }

              const stAfterTsV1 = await poisonV1Client.getStatus(false);
              poisonV1DataDiskStartRpcCalls =
                poisonV1Client.preflightMetrics.dataDiskStartRpcCalls;
              poisonV1DataDiskAttachedVmBoots =
                stAfterTsV1.data_disk_attached_vm_boots ?? -1;
              poisonV1TriggeredDisklessPreflight =
                poisonV1Client.preflightMetrics.trustCacheHits === 0 &&
                poisonV1Client.preflightMetrics.disklessPreflightBoots === 1 &&
                poisonV1Client.preflightMetrics.disklessPreflightRejections === 1 &&
                stAfterTsV1.diskless_vm_boots === 1 &&
                stAfterTsV1.data_disk_attached_vm_boots === 0 &&
                stAfterTsV1.vm_running === false &&
                stAfterTsV1.vm_state === 'stopped';
            } finally {
              await poisonV1Client.stop().catch(() => {});
            }

            const diskAfterV1Poison =
              await computeStreamingSha256(rc3ProtectedDiskPath);
            const v1TailFd = fs.openSync(rc3ProtectedDiskPath, 'r');
            const v1TailBuf = Buffer.alloc(rc3TailSentinel.length);
            fs.readSync(v1TailFd, v1TailBuf, 0, v1TailBuf.length, rc3TailOffset);
            fs.closeSync(v1TailFd);
            const v1DiskUnchanged100Pct =
              diskBeforeV1Poison.sha256 === rc3DiskDigestInitial.sha256 &&
              diskAfterV1Poison.sha256 === diskBeforeV1Poison.sha256 &&
              diskAfterV1Poison.sizeBytes === diskBeforeV1Poison.sizeBytes &&
              v1TailBuf.equals(rc3TailSentinel);

            report.rc4CanonicalArtifactPathSeal = {
              nonCanonicalKernelInitrdRootfsManifestsRejected: nonCanonicalAll3Rejected,
              mixedDirTrustCachePrewarmedForRootfsNew:
                trustCachePrewarmedAndCanonicalHashLocked,
              electronPreflightAndStartRejectedBeforeBoot:
                mixedIntegrity.ok === false &&
                String(mixedIntegrity.error ?? '').includes(
                  'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
                ) &&
                resolveDigestsRejected &&
                electronPreflightRejected &&
                electronStartRejected &&
                mixedVmStillStopped,
              onboardingResolveAndOfflineImportRejected: onboardingRejectedOk,
              swiftRawDisklessAndDataDiskStartRejectedBeforeBoot:
                swiftRawDisklessRejected && swiftRawDataDiskRejected,
              dataDiskStartRpcCalls: mixedDataDiskStartRpcCalls,
              disklessVmBoots: mixedDisklessVmBoots,
              dataDiskAttachedVmBoots: mixedDataDiskAttachedVmBoots,
              totalVmBoots: mixedTotalVmBoots,
              userDiskSha256Before: diskBeforeMixed.sha256,
              userDiskSha256After: diskAfterMixed.sha256,
              userDiskSha256Unchanged100Pct: diskUnchanged100Pct,
              poisonedSchemaV1IgnoredByElectronAndSwift:
                electronReaderIgnoredV1 &&
                swiftRejectedSchemaV1 &&
                swiftBootsAfterRawCall === 0,
              poisonedSchemaV1TriggeredDisklessPreflightAndRejected:
                electronRejectedOld021AfterPreflight &&
                poisonV1TriggeredDisklessPreflight,
              poisonedSchemaV1DataDiskStartRpcCalls: poisonV1DataDiskStartRpcCalls,
              poisonedSchemaV1DataDiskAttachedVmBoots:
                poisonV1DataDiskAttachedVmBoots,
              poisonedSchemaV1UserDiskSha256Unchanged100Pct: v1DiskUnchanged100Pct
            };
          }
        }
      } finally {
        fs.rmSync(rc3WorkRoot, { recursive: true, force: true });
      }

      if (!Object.values(report.rc3FinalSealP101AndP002).every(Boolean)) {
        errors.push(
          `RC3 Final Seal P1-01 / P0-02 assertions failed: ${JSON.stringify(
            report.rc3FinalSealP101AndP002
          )}`
        );
      }
      {
        const rc4 = report.rc4CanonicalArtifactPathSeal;
        if (
          !rc4.nonCanonicalKernelInitrdRootfsManifestsRejected ||
          !rc4.mixedDirTrustCachePrewarmedForRootfsNew ||
          !rc4.electronPreflightAndStartRejectedBeforeBoot ||
          !rc4.onboardingResolveAndOfflineImportRejected ||
          !rc4.swiftRawDisklessAndDataDiskStartRejectedBeforeBoot ||
          rc4.dataDiskStartRpcCalls !== 0 ||
          rc4.disklessVmBoots !== 0 ||
          rc4.dataDiskAttachedVmBoots !== 0 ||
          rc4.totalVmBoots !== 0 ||
          !rc4.userDiskSha256Unchanged100Pct ||
          !rc4.poisonedSchemaV1IgnoredByElectronAndSwift ||
          !rc4.poisonedSchemaV1TriggeredDisklessPreflightAndRejected ||
          rc4.poisonedSchemaV1DataDiskStartRpcCalls !== 0 ||
          rc4.poisonedSchemaV1DataDiskAttachedVmBoots !== 0 ||
          !rc4.poisonedSchemaV1UserDiskSha256Unchanged100Pct
        ) {
          errors.push(
            `RC4 Canonical Artifact Path Seal assertions failed: ${JSON.stringify(rc4)}`
          );
        }
      }
      console.log('[verify-step-6.2.6] pass1 stage 1B-RC3/RC4 (P1-01 & P0-02 canonical seal) complete');
    }

    // -------------------------------------------------------------------------
    // 1C. P0-01 Regression: Legacy `0.2.0` Manifest & Simulated `0.2.0` Guest Response
    //     (omitting `data_disk_attached`/`data_disk_mounted`) Blocked Across ALL Production Paths!
    // -------------------------------------------------------------------------
    {
      const legacyUserDataDir = path.join(userDataDir, 'p001-legacy-020-userdata');
      const legacyEngineDir = path.join(legacyUserDataDir, 'engine');
      fs.mkdirSync(legacyEngineDir, { recursive: true, mode: 0o700 });
      for (const fname of ['vmlinuz', 'initrd.img', 'rootfs.ext4']) {
        fs.copyFileSync(
          path.join(sourceEngineDir, fname),
          path.join(legacyEngineDir, fname),
          fs.constants.COPYFILE_FICLONE
        );
      }
      const legacyManifest = JSON.parse(JSON.stringify(sourceManifestRaw)) as Record<
        string,
        unknown
      >;
      legacyManifest.imageVersion = '0.2.0';
      fs.writeFileSync(
        path.join(legacyEngineDir, 'manifest.json'),
        JSON.stringify(legacyManifest, null, 2) + '\n',
        'utf8'
      );

      const legacyOnboarding = new EngineOnboardingService({
        userDataDir: legacyUserDataDir,
        repoRoot,
        engineHostBinaryPath,
        isPackaged: true,
        hasExplicitRepoRoot: false
      });
      const legacyRes = await legacyOnboarding.initializeAndResolveEngine();
      const legacySnap = legacyOnboarding.getStateSnapshot();
      report.p001LegacyGuestBlocked.legacy020ManifestRejectedOnResolve =
        legacyRes.installed === false &&
        legacyRes.incompatibleLegacyEngine === true &&
        legacyRes.errorCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' &&
        legacySnap.onboardingRequired === true &&
        legacySnap.onboardingActive === true;
      report.p001LegacyGuestBlocked.legacy020OnboardingErrorCode =
        legacySnap.progress.errorCode ?? null;
      fs.rmSync(legacyUserDataDir, { recursive: true, force: true });

      // Simulate true legacy 0.2.0 Guest RPC payloads omitting `data_disk_attached` and `data_disk_mounted`
      const manager = ctx.getBrowserManager();
      const profileStore = ctx.getProfileStore();
      if (!manager || !profileStore) {
        throw new Error('BrowserManager or ProfileStore missing in pass1');
      }
      const firstProfileId =
        profileStore.listProfiles()[0]?.id ??
        (
          await manager.createCageProfile({
            id: 'p001-probe-cage',
            name: 'P001 Probe',
            countryCode: 'IN',
            timezone: 'Asia/Kolkata',
            locale: 'en-IN',
            acceptLanguage: 'en-IN,en;q=0.9',
            startUrl: 'http://whoami.cage.test/inspect',
            proxy: { mode: 'single', protocol: 'mock', host: 'in', port: 0 }
          })
        ).id;
      await manager.activateCage(firstProfileId);

      const origCall = engineClient.call.bind(engineClient);
      let rpcForwardedToRealContainerCreate = 0;
      (engineClient as unknown as { call: typeof engineClient.call }).call = (async (
        method: string,
        rpcParams?: Record<string, unknown>,
        timeoutMs?: number
      ) => {
        if (method === 'engine.status') {
          const realSt = (await origCall(
            method,
            rpcParams,
            timeoutMs
          )) as Record<string, unknown>;
          const clonedGuest = {
            ...((realSt.guest_status as Record<string, unknown>) ?? {})
          };
          // Legacy 0.2.0 Guest omitted both `data_disk_attached` and `data_disk_mounted`!
          delete clonedGuest.data_disk_attached;
          delete clonedGuest.data_disk_mounted;
          return {
            ...realSt,
            guest_status: clonedGuest
          };
        }
        if (method === 'cage.ensure_pty_ready') {
          // Simulate legacy host/guest response omitting `data_disk_attached` & `data_disk_mounted`
          // WITHOUT touching the real VM so zero files are written to rootfs!
          return {
            ok: true,
            cage_id: String(rpcParams?.cage_id ?? firstProfileId),
            pty_socket_path: engineClient.ptySocketPath,
            pty_vsock_port: 5002,
            vm_cold_booted: false,
            container_cold_started: false,
            container_thawed: false,
            default_cwd: '/tmp',
            home_dir: '/tmp',
            container: {
              ok: true,
              cage_id: String(rpcParams?.cage_id ?? firstProfileId),
              running: true,
              frozen: 0,
              is_frozen: false
            },
            workspace_mounts: []
          };
        }
        if (method === 'cage.start_container') {
          rpcForwardedToRealContainerCreate += 1;
        }
        if (method === 'cage.export_state') {
          return {
            ok: true,
            cage_id: String(rpcParams?.cage_id ?? firstProfileId),
            vm_running: true,
            machine_id: null,
            home_exists: false,
            included_file_count: 0,
            included_files: [],
            skipped_large_files: [],
            archive_size_bytes: 0,
            home_tar_gz_b64: ''
          };
        }
        if (method === 'cage.import_state') {
          return {
            ok: true,
            cage_id: String(rpcParams?.cage_id ?? firstProfileId),
            vm_running: true,
            machine_id: null,
            container_stopped: true,
            restored_file_count: 0,
            restored_files: [],
            restored_bytes: 0
          };
        }
        return origCall(method, rpcParams, timeoutMs);
      }) as typeof engineClient.call;

      const caughtUnsupported = async (fn: () => Promise<unknown>): Promise<boolean> => {
        try {
          await fn();
          return false;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return msg.includes('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED');
        }
      };

      try {
        // Direct helper check on undefined fields
        let directHelperBlocked = false;
        try {
          assertGuestPersistentDataDiskMounted({}, dataDiskPath, 'p001-direct');
        } catch (e) {
          directHelperBlocked = String(e).includes(
            'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
          );
        }

        report.p001LegacyGuestBlocked.legacyGuestEnsurePtyBlocked =
          directHelperBlocked &&
          (await caughtUnsupported(() =>
            engineClient.ensurePtyReady({
              cage_id: 'p001-legacy-probe',
              mock_region: 'IN',
              data_disk_path: dataDiskPath
            })
          ));
        report.p001LegacyGuestBlocked.legacyGuestManagerPtyBlocked =
          await caughtUnsupported(() => manager.ensureCageReadyForPty(firstProfileId));
        report.p001LegacyGuestBlocked.legacyGuestCliContainerBlocked =
          await caughtUnsupported(() =>
            manager.ensureCageContainerForCli(firstProfileId)
          );
        report.p001LegacyGuestBlocked.legacyGuestExportBlocked =
          await caughtUnsupported(() =>
            engineClient.exportCageState(firstProfileId, {
              dataDiskPath
            })
          );
        report.p001LegacyGuestBlocked.legacyGuestImportBlocked =
          await caughtUnsupported(() =>
            engineClient.importCageState({
              cage_id: firstProfileId,
              data_disk_path: dataDiskPath
            })
          );
      } finally {
        (engineClient as unknown as { call: typeof engineClient.call }).call = origCall;
      }

      // Confirm zero fallback writes landed on `/data/cages/p001-legacy-probe`
      const probeCheck = await engineClient.execInCage({
        cage_id: cageAExpect.cageId,
        argv: [
          '/usr/bin/python3',
          '-S',
          '-c',
          'import os; print("ABSENT" if not os.path.exists("/data/cages/p001-legacy-probe") else "PRESENT")'
        ],
        timeout_s: 8
      });
      report.p001LegacyGuestBlocked.zeroEphemeralRootfsFallbackWrites =
        rpcForwardedToRealContainerCreate === 0 &&
        probeCheck.exit_code === 0 &&
        probeCheck.stdout.trim() === 'ABSENT';

      // RC2 Seal #3 (P0-01 Missing-Field vs Explicit-False Classification):
      const classifyGuestDiskVariant = (guestDisk: {
        attached?: boolean | null;
        mounted?: boolean | null;
        error?: string | null;
      }): { thrownCode: string; onboardingCode: string | null; onboardingReq: boolean } => {
        const probeDir = path.join(userDataDir, 'p001-classify-probe');
        fs.mkdirSync(probeDir, { recursive: true, mode: 0o700 });
        try {
          let thrownErr: unknown = null;
          try {
            assertGuestPersistentDataDiskMounted(guestDisk, dataDiskPath, 'p001-classify');
          } catch (e) {
            thrownErr = e;
          }
          const msg = thrownErr instanceof Error ? thrownErr.message : String(thrownErr ?? '');
          const thrownCode = msg.split(':', 1)[0] || 'NONE';
          const obProbe = new EngineOnboardingService({
            userDataDir: probeDir,
            repoRoot,
            engineHostBinaryPath,
            isPackaged: true,
            hasExplicitRepoRoot: false
          });
          const snap = obProbe.recordInitialBootFailure(thrownErr);
          return {
            thrownCode,
            onboardingCode: snap.progress.errorCode ?? null,
            onboardingReq: snap.onboardingRequired
          };
        } finally {
          fs.rmSync(probeDir, { recursive: true, force: true });
        }
      };

      const cAttachedOnly = classifyGuestDiskVariant({
        attached: true,
        mounted: undefined
      });
      const cMountedOnly = classifyGuestDiskVariant({
        attached: undefined,
        mounted: true
      });
      const cBothMissing = classifyGuestDiskVariant({
        attached: undefined,
        mounted: undefined
      });
      const cExplicitFalse = classifyGuestDiskVariant({
        attached: true,
        mounted: false,
        error: 'e2fsck rc=4'
      });

      report.p001LegacyGuestBlocked.attachedTrueMountedUndefinedClassifiedUnsupported =
        cAttachedOnly.thrownCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' &&
        cAttachedOnly.onboardingCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' &&
        cAttachedOnly.onboardingReq === true;
      report.p001LegacyGuestBlocked.attachedUndefinedMountedTrueClassifiedUnsupported =
        cMountedOnly.thrownCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' &&
        cMountedOnly.onboardingCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' &&
        cMountedOnly.onboardingReq === true;
      report.p001LegacyGuestBlocked.bothMissingClassifiedUnsupported =
        cBothMissing.thrownCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' &&
        cBothMissing.onboardingCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' &&
        cBothMissing.onboardingReq === true;
      report.p001LegacyGuestBlocked.attachedTrueMountedFalseClassifiedMountFault =
        cExplicitFalse.thrownCode === 'DATA_DISK_NOT_MOUNTED' &&
        cExplicitFalse.onboardingCode === 'DATA_DISK_NOT_MOUNTED';

      if (
        !report.p001LegacyGuestBlocked.legacy020ManifestRejectedOnResolve ||
        report.p001LegacyGuestBlocked.legacy020OnboardingErrorCode !==
          'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED' ||
        !report.p001LegacyGuestBlocked.legacyGuestEnsurePtyBlocked ||
        !report.p001LegacyGuestBlocked.legacyGuestManagerPtyBlocked ||
        !report.p001LegacyGuestBlocked.legacyGuestCliContainerBlocked ||
        !report.p001LegacyGuestBlocked.legacyGuestExportBlocked ||
        !report.p001LegacyGuestBlocked.legacyGuestImportBlocked ||
        !report.p001LegacyGuestBlocked.zeroEphemeralRootfsFallbackWrites ||
        !report.p001LegacyGuestBlocked.attachedTrueMountedUndefinedClassifiedUnsupported ||
        !report.p001LegacyGuestBlocked.attachedUndefinedMountedTrueClassifiedUnsupported ||
        !report.p001LegacyGuestBlocked.bothMissingClassifiedUnsupported ||
        !report.p001LegacyGuestBlocked.attachedTrueMountedFalseClassifiedMountFault
      ) {
        errors.push(
          `P0-01 legacy Guest & missing-field classification verification failed: ${JSON.stringify(
            report.p001LegacyGuestBlocked
          )}`
        );
      }
    }

    // -------------------------------------------------------------------------
    // 2. Seed Proxy Node Pool via real Renderer IPC before Engine Upgrade tests
    // -------------------------------------------------------------------------
    const sampleLinks = [
      'vless://11111111-2222-3333-4444-555555555555@198.51.100.21:443?encryption=none&security=tls&sni=hk-relay.example.com&type=ws&path=%2Fws#%F0%9F%87%AD%F0%9F%87%B0%20HK%20Relay%2001',
      'trojan://step626-secret@203.0.113.45:443?sni=jp-tokyo.example.com#%F0%9F%87%AF%F0%9F%87%B5%20JP%20Tokyo%2002'
    ].join('\n');

    const importRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolImportLinks(${JSON.stringify({
        content: sampleLinks,
        name: 'Step626-Survival-Pool'
      })})`,
      true
    )) as ProxyPoolImportResult;
    const seededPoolNodeCount = importRes.importedCount;
    if (seededPoolNodeCount < 2) {
      errors.push(`Expected >= 2 seeded proxy pool nodes, got ${seededPoolNodeCount}`);
    }

    // Start local HTTP engine update feed server
    feedServer = await startLocalEngineFeedServer({
      sourceArchivePath,
      baseManifestRaw: sourceManifestRaw,
      sim023EngineDir: process.env.GULUGULU_SIM_ENGINE_023_DIR
    });

    // -------------------------------------------------------------------------
    // 3. Scenario 3: Cancel Atomicity during `verifying-artifacts` + `idle` Node Pool Survival
    // -------------------------------------------------------------------------
    {
      let bootHookCallsForCancelled021 = 0;
      let cancelFiredInVerifyingArtifacts = false;
      let cancelPromise: Promise<unknown> | null = null;

      onboardingService.setEngineBootHookOverrideForTesting(async ({ manifest }) => {
        if (manifest.imageVersion === '0.2.3-cancel') {
          bootHookCallsForCancelled021 += 1;
        }
      });

      const onProgressSpy = (
        _evt: unknown,
        channel: string,
        payload?: OnboardingProgressPayload
      ) => {
        if (
          channel === 'onboarding:progress' &&
          payload?.phase === 'verifying-artifacts' &&
          !cancelFiredInVerifyingArtifacts
        ) {
          cancelFiredInVerifyingArtifacts = true;
          cancelPromise = appUpdateService.cancelActiveDownload();
        }
      };

      const origSend = mainWindow.webContents.send.bind(mainWindow.webContents);
      mainWindow.webContents.send = ((channel: string, ...args: unknown[]) => {
        onProgressSpy(null, channel, args[0] as OnboardingProgressPayload | undefined);
        return origSend(channel, ...args);
      }) as typeof mainWindow.webContents.send;

      try {
        appUpdateService.updateSettings({
          customFeedUrl: `${feedServer.origin}/feeds/cancel.json`
        });
        await appUpdateService.checkForUpdates({ silent: false });
        await appUpdateService.installEngineUpdate();
        if (cancelPromise) {
          await (cancelPromise as Promise<unknown>);
        }
      } finally {
        mainWindow.webContents.send = origSend;
        onboardingService.setEngineBootHookOverrideForTesting(null);
      }

      const diskManifestAfterCancel = parseEngineManifest(
        fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
      );
      const obAfterCancel = onboardingService.getStateSnapshot();
      const upAfterCancel = appUpdateService.getStateSnapshot();

      report.cancelAtomicityDuringVerify = {
        triggeredInVerifyingArtifacts: cancelFiredInVerifyingArtifacts,
        bootHookCallsForCancelled021,
        diskVersionAfterCancel: diskManifestAfterCancel.imageVersion,
        onboardingPhaseAfterCancel: obAfterCancel.progress.phase,
        updaterCurrentEngineVersionAfterCancel: upAfterCancel.currentEngineVersion,
        uiMatchesDisk100Pct:
          diskManifestAfterCancel.imageVersion === '0.2.2' &&
          obAfterCancel.installedManifest?.imageVersion === '0.2.2' &&
          upAfterCancel.currentEngineVersion === '0.2.2' &&
          obAfterCancel.progress.phase === 'idle' &&
          upAfterCancel.progress.phase !== 'up-to-date'
      };

      if (
        !cancelFiredInVerifyingArtifacts ||
        bootHookCallsForCancelled021 !== 0 ||
        !report.cancelAtomicityDuringVerify.uiMatchesDisk100Pct
      ) {
        errors.push(
          `Cancel atomicity during verifying-artifacts failed: ${JSON.stringify(
            report.cancelAtomicityDuringVerify
          )}`
        );
      }

      // Node pool + scanner + mihomo survival check after `idle` (cancel)
      const poolAfterIdle = await auditNodePoolAndMihomoOverIpc(
        mainWindow,
        seededPoolNodeCount
      );
      report.nodePoolSurvivalThreeStates.afterIdleCancel = poolAfterIdle;
      if (!poolAfterIdle.ok) {
        errors.push(
          `Node pool / mihomo broken after cancelled (idle) engine update: ${poolAfterIdle.error}`
        );
      }
    }

    // -------------------------------------------------------------------------
    // 4. Scenario 4: Component SHA-256 Mismatch -> ARTIFACT_SHA256_MISMATCH + Dirty Cache Purge
    // -------------------------------------------------------------------------
    {
      appUpdateService.updateSettings({
        customFeedUrl: `${feedServer.origin}/feeds/bad-artifact.json`
      });
      await appUpdateService.checkForUpdates({ silent: false });
      const attempt1UpSnap = await appUpdateService.installEngineUpdate();
      const attempt1ObSnap = onboardingService.getStateSnapshot();

      const expectedPart = path.join(
        onboardingService.stagingDir,
        `${sourceManifest.archive.filename}.part`
      );
      const partDeleted = !fs.existsSync(expectedPart);
      const partMetaDeleted =
        !fs.existsSync(`${expectedPart}.json`) &&
        !fs.existsSync(`${expectedPart}.meta.json`);
      const stagingCleaned = !fs.existsSync(onboardingService.stagingDir);

      // Retry (Attempt #2): MUST re-fetch over HTTP because corrupt .part was purged!
      const attempt2UpSnap = await appUpdateService.installEngineUpdate();
      const attempt2ObSnap = onboardingService.getStateSnapshot();

      report.artifactMismatchCachePurge = {
        firstAttemptErrorCode: attempt1ObSnap.progress.errorCode ?? null,
        firstAttemptUpdaterErrorCode: attempt1UpSnap.progress.errorCode ?? null,
        firstAttemptCanResume: attempt1ObSnap.progress.canResume,
        partDeletedAfterMismatch: partDeleted,
        partMetaDeletedAfterMismatch: partMetaDeleted,
        stagingCleanedAfterMismatch: stagingCleaned,
        retryHttpArchiveRequests: feedServer.metrics.badArtifactArchiveHits,
        secondAttemptErrorCode: attempt2ObSnap.progress.errorCode ?? null
      };

      if (
        attempt1ObSnap.progress.errorCode !== 'ARTIFACT_SHA256_MISMATCH' ||
        attempt1UpSnap.progress.errorCode !== 'ARTIFACT_SHA256_MISMATCH' ||
        attempt1ObSnap.progress.canResume !== false ||
        !partDeleted ||
        !partMetaDeleted ||
        !stagingCleaned ||
        feedServer.metrics.badArtifactArchiveHits < 2 ||
        attempt2ObSnap.progress.errorCode !== 'ARTIFACT_SHA256_MISMATCH' ||
        attempt2UpSnap.progress.errorCode !== 'ARTIFACT_SHA256_MISMATCH'
      ) {
        errors.push(
          `Artifact SHA-256 mismatch dirty cache purge check failed: ${JSON.stringify(
            report.artifactMismatchCachePurge
          )}`
        );
      }
    }

    // -------------------------------------------------------------------------
    // 4B. P1-01, P1-03 & P1-04 Hardening Regressions (Mutex, Stop-Phase Cancel, Sync Fault)
    // -------------------------------------------------------------------------
    {
      const manager = ctx.getBrowserManager()!;
      const activeId = manager.getActiveCageId() || 'p001-probe-cage';

      // (a) P1-01: Active engine upgrade mutex blocks Bash PTY, CLI container, AND all 4 Sync/Export/Import paths!
      const p101SyncDir = path.join(userDataDir, 'p101-mutex-cloud-sync');
      const p101ExportSamplePath = path.join(userDataDir, 'p101-sample.gulucage');
      const p101BlockedExportOut = path.join(userDataDir, 'p101-blocked-out.gulucage');
      fs.mkdirSync(p101SyncDir, { recursive: true, mode: 0o700 });
      const p101Pass = 'P101-Mutex-Passphrase-2026!';
      await mainWindow.webContents.executeJavaScript(
        `(async () => {
          await window.gulugulu.syncUpdateSettings(${JSON.stringify({
            syncMode: 'custom',
            customSyncDir: p101SyncDir
          })});
          await window.gulugulu.syncPushCage(${JSON.stringify({
            cageId: activeId,
            passphrase: p101Pass,
            forceOverwriteConflict: true
          })});
          await window.gulugulu.syncExportFile(${JSON.stringify({
            cageId: activeId,
            passphrase: p101Pass,
            filePath: p101ExportSamplePath
          })});
        })()`,
        true
      );

      appUpdateService.updateSettings({
        customFeedUrl: `${feedServer.origin}/feeds/slow-mutex.json`
      });
      await appUpdateService.checkForUpdates({ silent: false });
      const slowUpgradePromise = appUpdateService.installEngineUpdate();
      await feedServer.waitForSlowMutexStreamStart();

      let bashBlockedByMutex = false;
      try {
        await mainWindow.webContents.executeJavaScript(
          `window.gulugulu.ptyCreate({ preset: 'bash', cols: 80, rows: 24 })`,
          true
        );
      } catch (err) {
        bashBlockedByMutex = String(err).includes('ENGINE_UPGRADE_IN_PROGRESS');
      }
      let cliBlockedByMutex = false;
      try {
        await manager.ensureCageContainerForCli(activeId);
      } catch (err) {
        cliBlockedByMutex = String(err).includes('ENGINE_UPGRADE_IN_PROGRESS');
      }

      const syncMutexAudit = (await mainWindow.webContents.executeJavaScript(
        `(async () => {
          const check = async (fn) => {
            try {
              await fn();
              return false;
            } catch (e) {
              return String(e?.message || e).includes('ENGINE_UPGRADE_IN_PROGRESS');
            }
          };
          const [pushBlocked, pullBlocked, exportBlocked, importBlocked] = await Promise.all([
            check(() => window.gulugulu.syncPushCage(${JSON.stringify({
              cageId: activeId,
              passphrase: p101Pass,
              forceOverwriteConflict: true
            })})),
            check(() => window.gulugulu.syncPullCage(${JSON.stringify({
              cageId: activeId,
              passphrase: p101Pass,
              forceOverwriteConflict: true
            })})),
            check(() => window.gulugulu.syncExportFile(${JSON.stringify({
              cageId: activeId,
              passphrase: p101Pass,
              filePath: p101BlockedExportOut
            })})),
            check(() => window.gulugulu.syncImportFile(${JSON.stringify({
              filePath: p101ExportSamplePath,
              passphrase: p101Pass,
              forceOverwriteExisting: true
            })}))
          ]);
          return { pushBlocked, pullBlocked, exportBlocked, importBlocked };
        })()`,
        true
      )) as {
        pushBlocked: boolean;
        pullBlocked: boolean;
        exportBlocked: boolean;
        importBlocked: boolean;
      };
      const stDuringSlowMutex = await engineClient.getStatus(false);
      const oldVmStayedStoppedDuringSyncCalls = stDuringSlowMutex.vm_running === false;

      await appUpdateService.cancelActiveDownload();
      feedServer.releaseSlowMutexStream();
      await slowUpgradePromise;

      report.p101To04EngineUpgradeHardening.p101BashBlockedDuringUpgradeMutex =
        bashBlockedByMutex;
      report.p101To04EngineUpgradeHardening.p101CliBlockedDuringUpgradeMutex =
        cliBlockedByMutex;
      report.p101To04EngineUpgradeHardening.p101SyncPushPullExportImportBlockedDuringUpgradeMutex =
        syncMutexAudit.pushBlocked &&
        syncMutexAudit.pullBlocked &&
        syncMutexAudit.exportBlocked &&
        syncMutexAudit.importBlocked &&
        oldVmStayedStoppedDuringSyncCalls &&
        !fs.existsSync(p101BlockedExportOut);
      fs.rmSync(p101SyncDir, { recursive: true, force: true });
      fs.rmSync(p101ExportSamplePath, { force: true });

      // Ensure baseline 0.2.2 VM is running before P1-01 built_image_version mismatch & P1-03 stop-phase cancel tests
      const preStopSt = await engineClient.getStatus(false);
      if (!preStopSt.vm_running) {
        const bootedBase = await engineClient.startHeadlessVM({
          engine_dir: path.join(userDataDir, 'engine'),
          ephemeral_rootfs: true,
          data_disk_path: dataDiskPath,
          balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
        });
        manager.recordEngineBootStatus(bootedBase);
      }

      // (a2) RC2 Seal #5 (P1-01 `built_image_version` mismatch rejection):
      // Manifest claims 0.2.3 while archive contains 0.2.2 rootfs (`built_image_version === "0.2.2"`).
      // Cold-boot verification MUST reject commit with `ENGINE_VERSION_MISMATCH` and roll back to 0.2.2!
      appUpdateService.updateSettings({
        customFeedUrl: `${feedServer.origin}/feeds/mismatch-built-ver.json`
      });
      await appUpdateService.checkForUpdates({ silent: false });
      const mismatchBuiltSnap = await appUpdateService.installEngineUpdate();
      const diskVerAfterBuiltMismatch = parseEngineManifest(
        fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
      ).imageVersion;
      const stAfterBuiltMismatch = await engineClient.getStatus(true);
      report.p101To04EngineUpgradeHardening.p101BuiltImageVersionMismatchRejectedCommit =
        mismatchBuiltSnap.progress.errorCode === 'ENGINE_BOOT_FAILED_ROLLED_BACK' &&
        String(mismatchBuiltSnap.progress.error ?? '').includes(
          'ENGINE_VERSION_MISMATCH'
        ) &&
        String(mismatchBuiltSnap.progress.error ?? '').includes(
          'built_image_version'
        ) &&
        mismatchBuiltSnap.currentEngineVersion === '0.2.2' &&
        diskVerAfterBuiltMismatch === '0.2.2' &&
        stAfterBuiltMismatch.vm_running === true &&
        stAfterBuiltMismatch.guest_status?.built_image_version === '0.2.2';

      // (b) P1-03: Clicking Cancel WHILE VM is stopping achieves 0 HTTP downloads & restores old VM!
      const origManagerStopVm = manager.stopHeadlessVM.bind(manager);
      let delayedStopEnteredResolve: (() => void) | null = null;
      const delayedStopEntered = new Promise<void>((resolve) => {
        delayedStopEnteredResolve = resolve;
      });
      let interceptOnce = true;
      (
        manager as unknown as { stopHeadlessVM: typeof manager.stopHeadlessVM }
      ).stopHeadlessVM = (async (opts) => {
        if (interceptOnce) {
          interceptOnce = false;
          delayedStopEnteredResolve?.();
          await sleep(180);
        }
        return origManagerStopVm(opts);
      }) as typeof manager.stopHeadlessVM;

      try {
        appUpdateService.updateSettings({
          customFeedUrl: `${feedServer.origin}/feeds/stop-cancel.json`
        });
        await appUpdateService.checkForUpdates({ silent: false });
        const stopCancelInstallPromise = appUpdateService.installEngineUpdate();
        await delayedStopEntered;
        // Cancel DURING VM shutdown before download pipeline even starts!
        await appUpdateService.cancelActiveDownload();
        await stopCancelInstallPromise;
      } finally {
        (
          manager as unknown as { stopHeadlessVM: typeof manager.stopHeadlessVM }
        ).stopHeadlessVM = origManagerStopVm;
      }

      const afterStopCancelSt = await engineClient.getStatus(true);
      report.p101To04EngineUpgradeHardening.p103StopPhaseCancelZeroHttpDownloads =
        feedServer.metrics.stopCancelManifestHits === 0 &&
        feedServer.metrics.stopCancelArchiveHits === 0;
      report.p101To04EngineUpgradeHardening.p103OldEngineRestoredAfterStopCancel =
        Boolean(afterStopCancelSt.vm_running) &&
        afterStopCancelSt.guest_status?.data_disk_mounted === true;

      // (c) P1-04: Injected `sync_data_disk` failure returns `synced: false` & aborts engine upgrade before swap!
      await engineClient.configureSyncFaultForTesting({
        error: 'INJECTED_ENOSPC_EIO_SYNC_FAULT'
      });
      try {
        const rawSyncRes = await engineClient.syncDataDisk(false, { strict: false });
        let strictSyncThrew = false;
        try {
          await engineClient.syncDataDisk(false, { strict: true });
        } catch (syncErr) {
          strictSyncThrew = String(syncErr).includes('DATA_DISK_SYNC_FAILED');
        }
        report.p101To04EngineUpgradeHardening.p104SyncDataDiskFaultReturnedSyncedFalse =
          rawSyncRes.ok === false &&
          rawSyncRes.synced === false &&
          String(rawSyncRes.error ?? '').includes('INJECTED_ENOSPC_EIO_SYNC_FAULT') &&
          strictSyncThrew;

        appUpdateService.updateSettings({
          customFeedUrl: `${feedServer.origin}/feeds/sync-fail.json`
        });
        await appUpdateService.checkForUpdates({ silent: false });
        const syncFailUpSnap = await appUpdateService.installEngineUpdate();
        const diskVerAfterSyncAbort = parseEngineManifest(
          fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
        ).imageVersion;
        const stWhileSyncAborted = await engineClient.getStatus(false);

        report.p101To04EngineUpgradeHardening.p104SyncFailureAbortedUpgradeBeforeSwap =
          syncFailUpSnap.progress.phase === 'error' &&
          String(syncFailUpSnap.progress.error ?? '').includes('DATA_DISK_SYNC_FAILED') &&
          feedServer.metrics.syncFailArchiveHits === 0 &&
          diskVerAfterSyncAbort === '0.2.2' &&
          Boolean(stWhileSyncAborted.vm_running);
      } finally {
        await engineClient
          .configureSyncFaultForTesting({ error: null, holdBusyFd: false })
          .catch(() => {});
      }

      const cleanSyncAfterClear = await engineClient.syncDataDisk(false, {
        strict: true
      });
      if (cleanSyncAfterClear.synced !== true) {
        errors.push(
          `Expected syncDataDisk to succeed after clearing fault, got ${JSON.stringify(
            cleanSyncAfterClear
          )}`
        );
      }

      // (d) RC2 Seal #7A (P1-04 Post-Unmount Block-Device `fsync` Failure + Immediate Retry):
      // Inject device fsync failure AFTER `/data` is unmounted (`prepare_shutdown=true`), then
      // immediately retry `sync_data_disk` while `/data` is absent from `/proc/self/mounts`!
      // Retry MUST still execute real device `fsync` and NEVER return a fake `synced: true`!
      await engineClient.configureSyncFaultForTesting({
        deviceFsyncError: 'INJECTED_POST_UNMOUNT_VDB_FSYNC_EIO'
      });
      try {
        const firstPrepSync = await engineClient.syncDataDisk(true, { strict: false });
        const retryPrepSync = await engineClient.syncDataDisk(true, { strict: false });
        const retryLiveSync = await engineClient.syncDataDisk(false, { strict: false });

        const c1 = Number(firstPrepSync.device_fsync_count ?? 0);
        const c2 = Number(retryPrepSync.device_fsync_count ?? 0);
        const c3 = Number(retryLiveSync.device_fsync_count ?? 0);

        report.p101To04EngineUpgradeHardening.p104PostUnmountFsyncRetryExecutedAndRejectedFakeSuccess =
          firstPrepSync.unmounted === true &&
          firstPrepSync.data_disk_mounted === false &&
          firstPrepSync.device_fsync_attempted === true &&
          firstPrepSync.data_disk_unmounted_dirty === true &&
          firstPrepSync.synced === false &&
          firstPrepSync.ok === false &&
          retryPrepSync.device_fsync_attempted === true &&
          retryPrepSync.data_disk_unmounted_dirty === true &&
          retryPrepSync.synced === false &&
          retryPrepSync.ok === false &&
          c2 === c1 + 1 &&
          retryLiveSync.device_fsync_attempted === true &&
          retryLiveSync.data_disk_unmounted_dirty === true &&
          retryLiveSync.synced === false &&
          retryLiveSync.ok === false &&
          c3 === c2 + 1;
      } finally {
        await engineClient
          .configureSyncFaultForTesting({
            error: null,
            deviceFsyncError: null,
            holdBusyFd: false
          })
          .catch(() => {});
      }

      // Clear fault & recover RW `/data` mount cleanly via `syncDataDisk(false, { strict: true })`
      const recoveredAfterDevFsync = await engineClient.syncDataDisk(false, {
        strict: true
      });
      if (
        recoveredAfterDevFsync.synced !== true ||
        recoveredAfterDevFsync.data_disk_mounted !== true ||
        recoveredAfterDevFsync.data_disk_unmounted_dirty !== false
      ) {
        report.p101To04EngineUpgradeHardening.p104PostUnmountFsyncRetryExecutedAndRejectedFakeSuccess =
          false;
        errors.push(
          `Expected /data mount recovery after clearing device fsync fault, got ${JSON.stringify(
            recoveredAfterDevFsync
          )}`
        );
      }

      // (e) RC2 Seal #7B (P1-04 Engine Status RPC Unknown -> Abort Upgrade Fail-Closed with 0 Swaps):
      const origGetStatus = engineClient.getStatus.bind(engineClient);
      let failStatusOnce = true;
      (
        engineClient as unknown as { getStatus: typeof engineClient.getStatus }
      ).getStatus = (async (includePing?: boolean) => {
        if (failStatusOnce) {
          failStatusOnce = false;
          throw new Error('INJECTED_ENGINE_STATUS_RPC_TIMEOUT');
        }
        return origGetStatus(includePing);
      }) as typeof engineClient.getStatus;

      try {
        appUpdateService.updateSettings({
          customFeedUrl: `${feedServer.origin}/feeds/status-unknown.json`
        });
        await appUpdateService.checkForUpdates({ silent: false });
        const statusUnknownSnap = await appUpdateService.installEngineUpdate();
        const diskVerAfterStatusUnknown = parseEngineManifest(
          fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
        ).imageVersion;
        const vmStillAlive = await origGetStatus(false);

        report.p101To04EngineUpgradeHardening.p104UnknownEngineStatusAbortedUpgradeZeroSwap =
          statusUnknownSnap.progress.phase === 'error' &&
          String(statusUnknownSnap.progress.error ?? '').includes(
            'ENGINE_STATUS_UNKNOWN_ABORT'
          ) &&
          feedServer.metrics.statusUnknownArchiveHits === 0 &&
          diskVerAfterStatusUnknown === '0.2.2' &&
          vmStillAlive.vm_running === true;
      } finally {
        (
          engineClient as unknown as { getStatus: typeof engineClient.getStatus }
        ).getStatus = origGetStatus;
      }
    }

    // -------------------------------------------------------------------------
    // 5A. RC2 Seal #6 (P1-02): Stop Failure Before Rollback NEVER Swallows Error or Swaps Disks!
    // -------------------------------------------------------------------------
    {
      onboardingService.setEngineBootHookOverrideForTesting(
        async ({ engineDir, manifest }) => {
          if (manifest.imageVersion === '0.2.3') {
            await engineClient.startHeadlessVM({
              engine_dir: engineDir,
              ephemeral_rootfs: true,
              data_disk_path: dataDiskPath,
              balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
            });
            await engineClient.configureSyncFaultForTesting({
              vmStopError: 'INJECTED_P102_VM_STOP_TIMEOUT'
            });
            throw new Error(
              'Simulated post-boot health failure with unstoppable VM (0.2.3-stop-fail)'
            );
          }
        }
      );

      let stopFailUpSnap;
      try {
        appUpdateService.updateSettings({
          customFeedUrl: `${feedServer.origin}/feeds/stop-fail-rollback.json`
        });
        await appUpdateService.checkForUpdates({ silent: false });
        stopFailUpSnap = await appUpdateService.installEngineUpdate();
      } finally {
        onboardingService.setEngineBootHookOverrideForTesting(null);
      }

      const activeManifestWhileStopFailed = parseEngineManifest(
        fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
      );
      const preservedPrevBackups = fs
        .readdirSync(userDataDir)
        .filter((n) => n.startsWith('engine.prev-'));
      const prevBackupManifestVer =
        preservedPrevBackups.length === 1
          ? parseEngineManifest(
              fs.readFileSync(
                path.join(userDataDir, preservedPrevBackups[0], 'manifest.json'),
                'utf8'
              )
            ).imageVersion
          : null;
      const stWhileStopFailed = await engineClient.getStatus(false);

      report.p101To04EngineUpgradeHardening.p102StopFailureAbortedRollbackSwapAndPreservedBackup =
        String(stopFailUpSnap.progress.error ?? '').includes(
          'ENGINE_ROLLBACK_ABORTED_STOP_FAILED'
        ) &&
        activeManifestWhileStopFailed.imageVersion === '0.2.3' &&
        preservedPrevBackups.length === 1 &&
        prevBackupManifestVer === '0.2.2' &&
        stWhileStopFailed.vm_running === true &&
        stWhileStopFailed.vm_state === 'running';

      // Clean up injected stop fault and restore baseline 0.2.2 directory before Scenario 5B
      await engineClient.configureSyncFaultForTesting({ vmStopError: '' });
      await engineClient.stopHeadlessVM({ forceWithoutSyncError: true });
      if (preservedPrevBackups.length === 1) {
        fs.rmSync(path.join(userDataDir, 'engine'), { recursive: true, force: true });
        fs.renameSync(
          path.join(userDataDir, preservedPrevBackups[0]),
          path.join(userDataDir, 'engine')
        );
      }
      await onboardingService.initializeAndResolveEngine();
      const restoredBaseAfter5A = await engineClient.startHeadlessVM({
        engine_dir: path.join(userDataDir, 'engine'),
        ephemeral_rootfs: true,
        data_disk_path: dataDiskPath,
        balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
      });
      ctx.getBrowserManager()?.recordEngineBootStatus(restoredBaseAfter5A);
      console.log('[verify-step-6.2.6] pass1 stage 5A (stop-fail rollback guard) complete');
    }

    // -------------------------------------------------------------------------
    // 5B. Scenario 2 + P1-02: New Engine (0.2.3-broken) Running VM Fails Health Check ->
    //     Stops Faulty New VM First, Atomically Restores Backup 0.2.2, Cold-Boots Fresh Old VM
    // -------------------------------------------------------------------------
    {
      let prevBackupExistedDuringNewBoot = false;
      let persistedStateUncommittedDuringNewBoot = false;
      let sawRequireFreshColdBootTrue = false;
      let faultyNewVmPid: number | null = null;
      let faultyNewBootId: string | null = null;
      let stopBeforeRollbackCalledWhileBackupPresent = false;
      let faultyVmStoppedBeforeSwapBack = false;

      onboardingService.setEngineStopBeforeRollbackOverrideForTesting(async () => {
        const entriesAtStop = fs.readdirSync(userDataDir);
        const backupStillHeld = entriesAtStop.some((n) => n.startsWith('engine.prev-'));
        const activeManifestAtStop = parseEngineManifest(
          fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
        );
        const stBeforeStop = await engineClient.getStatus(false);
        await engineClient.stopHeadlessVM({ forceWithoutSyncError: true });
        const stAfterStop = await engineClient.getStatus(false);
        stopBeforeRollbackCalledWhileBackupPresent =
          backupStillHeld && activeManifestAtStop.imageVersion === '0.2.3';
        faultyVmStoppedBeforeSwapBack =
          stBeforeStop.vm_running === true &&
          stAfterStop.vm_running === false &&
          stAfterStop.vm_state === 'stopped';
      });

      onboardingService.setEngineBootHookOverrideForTesting(
        async ({ engineDir, manifest, requireFreshColdBoot }) => {
          if (manifest.imageVersion === '0.2.3') {
            sawRequireFreshColdBootTrue = requireFreshColdBoot === true;
            const entries = fs.readdirSync(userDataDir);
            prevBackupExistedDuringNewBoot = entries.some((name) =>
              name.startsWith('engine.prev-')
            );
            const stateFile = path.join(userDataDir, 'onboarding-state.json');
            const persistedJson = fs.existsSync(stateFile)
              ? (JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
                  installedImageVersion?: string | null;
                })
              : null;
            persistedStateUncommittedDuringNewBoot =
              persistedJson?.installedImageVersion !== '0.2.3';

            // P1-02: Actually boot the faulty new VM so `vm_running === true` when health check fails!
            const faultyBoot = await engineClient.startHeadlessVM({
              engine_dir: engineDir,
              ephemeral_rootfs: true,
              data_disk_path: dataDiskPath,
              balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
            });
            faultyNewVmPid =
              typeof faultyBoot.phys_footprint?.vm_service_pid === 'number'
                ? faultyBoot.phys_footprint.vm_service_pid
                : null;
            faultyNewBootId = faultyBoot.boot_instance_id ?? null;
            throw new Error(
              'Simulated post-boot health verification failure on running v0.2.3-broken VM'
            );
          }

          // For rollback target 0.2.2: delegate to real headless VM cold-boot + /dev/vdb mount check!
          const booted = await engineClient.startHeadlessVM({
            engine_dir: engineDir,
            ephemeral_rootfs: true,
            data_disk_path: dataDiskPath,
            balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
          });
          if (
            !booted.vm_running ||
            booted.already_running === true ||
            booted.guest_status?.data_disk_mounted !== true
          ) {
            throw new Error(
              `Rollback 0.2.2 VM failed cold-boot health check: ${JSON.stringify(booted)}`
            );
          }
          ctx.getBrowserManager()?.recordEngineBootStatus(booted);
        }
      );

      let rollbackUpSnap;
      try {
        appUpdateService.updateSettings({
          customFeedUrl: `${feedServer.origin}/feeds/broken-boot.json`
        });
        await appUpdateService.checkForUpdates({ silent: false });
        rollbackUpSnap = await appUpdateService.installEngineUpdate();
      } finally {
        onboardingService.setEngineBootHookOverrideForTesting(null);
        onboardingService.setEngineStopBeforeRollbackOverrideForTesting(null);
      }

      const diskManifestAfterRollback = parseEngineManifest(
        fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
      );
      const leftoverBackupOrBrokenDirs = fs
        .readdirSync(userDataDir)
        .filter(
          (n) =>
            n.startsWith('engine.prev-') ||
            n.startsWith('engine.broken-') ||
            n === 'engine-staging'
        );
      const statusAfterRollback = await engineClient.getStatus(true);
      const rolledBackVmPid =
        typeof statusAfterRollback.phys_footprint?.vm_service_pid === 'number'
          ? statusAfterRollback.phys_footprint.vm_service_pid
          : null;

      const rolledBackBootId = statusAfterRollback.boot_instance_id ?? null;

      report.p101To04EngineUpgradeHardening.p101RequireFreshColdBootEnforced =
        sawRequireFreshColdBootTrue;
      report.p101To04EngineUpgradeHardening.p102FaultyNewVmStoppedBeforeBackupRestore =
        stopBeforeRollbackCalledWhileBackupPresent &&
        faultyVmStoppedBeforeSwapBack;
      report.p101To04EngineUpgradeHardening.p102OldEngineColdBootedFreshPid =
        faultyNewVmPid !== null &&
        rolledBackVmPid !== null &&
        rolledBackVmPid !== faultyNewVmPid &&
        faultyNewBootId !== null &&
        rolledBackBootId !== null &&
        rolledBackBootId !== faultyNewBootId &&
        statusAfterRollback.vm_running === true &&
        statusAfterRollback.guest_status?.image_version === '0.2.2';

      if (!Object.values(report.p101To04EngineUpgradeHardening).every(Boolean)) {
        errors.push(
          `P1-01..P1-04 engine upgrade hardening checks failed: ${JSON.stringify(
            report.p101To04EngineUpgradeHardening
          )}`
        );
      }

      // Re-start Cage A & B containers on rolled-back 0.2.0 VM and verify /dev/vdb data survived!
      await engineClient.ensurePtyReady({
        cage_id: cageAExpect.cageId,
        mock_region: 'IN',
        timezone: 'Asia/Kolkata',
        locale: 'en_IN.UTF-8',
        ephemeral_rootfs: true,
        data_disk_path: dataDiskPath
      });
      await engineClient.ensurePtyReady({
        cage_id: cageBExpect.cageId,
        mock_region: 'US',
        timezone: 'America/Los_Angeles',
        locale: 'en_US.UTF-8',
        ephemeral_rootfs: true,
        data_disk_path: dataDiskPath
      });
      const checkARollback = await verifyCageDataInsideContainer(
        engineClient,
        cageAExpect,
        cageBExpect.cageId,
        'CAGE_B'
      );
      const checkBRollback = await verifyCageDataInsideContainer(
        engineClient,
        cageBExpect,
        cageAExpect.cageId,
        'CAGE_A'
      );

      report.bootFailureTransactionalRollback = {
        prevBackupExistedDuringNewBoot,
        persistedStateUncommittedDuringNewBoot,
        updaterErrorCode: rollbackUpSnap.progress.errorCode ?? null,
        rolledBackDiskVersion: diskManifestAfterRollback.imageVersion,
        leftoverBackupOrBrokenDirs,
        oldEngineRebootedAndRunning: Boolean(statusAfterRollback.vm_running),
        dataDiskMountedAfterRollback:
          statusAfterRollback.guest_status?.data_disk_mounted === true,
        cageADataSurvivedRollback: checkARollback.ok,
        cageBDataSurvivedRollback: checkBRollback.ok
      };

      if (
        !prevBackupExistedDuringNewBoot ||
        !persistedStateUncommittedDuringNewBoot ||
        rollbackUpSnap.progress.errorCode !== 'ENGINE_BOOT_FAILED_ROLLED_BACK' ||
        diskManifestAfterRollback.imageVersion !== '0.2.2' ||
        leftoverBackupOrBrokenDirs.length > 0 ||
        !statusAfterRollback.vm_running ||
        statusAfterRollback.guest_status?.data_disk_mounted !== true ||
        !checkARollback.ok ||
        !checkBRollback.ok
      ) {
        errors.push(
          `Transactional rollback check failed: ${JSON.stringify(
            report.bootFailureTransactionalRollback
          )}`
        );
      }

      // Node pool + scanner + mihomo survival check after `error` (rollback)
      const poolAfterError = await auditNodePoolAndMihomoOverIpc(
        mainWindow,
        seededPoolNodeCount
      );
      report.nodePoolSurvivalThreeStates.afterErrorRollback = poolAfterError;
      if (!poolAfterError.ok) {
        errors.push(
          `Node pool / mihomo broken after failed/rolled-back (error) engine update: ${poolAfterError.error}`
        );
      }
    }

    // -------------------------------------------------------------------------
    // 6. Hot Upgrade 0.2.2 -> 0.2.3 (`ready`) + Node Pool & mihomo Survival + Data Survival
    // -------------------------------------------------------------------------
    {
      appUpdateService.updateSettings({
        customFeedUrl: `${feedServer.origin}/feeds/good-023.json`
      });
      await appUpdateService.checkForUpdates({ silent: false });
      const upgradedSnap = await appUpdateService.installEngineUpdate();

      const diskManifestAfterUpgrade = parseEngineManifest(
        fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
      );
      const statusAfterUpgrade = await engineClient.getStatus(true);

      await engineClient.ensurePtyReady({
        cage_id: cageAExpect.cageId,
        mock_region: 'IN',
        timezone: 'Asia/Kolkata',
        locale: 'en_IN.UTF-8',
        ephemeral_rootfs: true,
        data_disk_path: dataDiskPath
      });
      await engineClient.ensurePtyReady({
        cage_id: cageBExpect.cageId,
        mock_region: 'US',
        timezone: 'America/Los_Angeles',
        locale: 'en_US.UTF-8',
        ephemeral_rootfs: true,
        data_disk_path: dataDiskPath
      });
      const checkAUpgrade = await verifyCageDataInsideContainer(
        engineClient,
        cageAExpect,
        cageBExpect.cageId,
        'CAGE_B'
      );
      const checkBUpgrade = await verifyCageDataInsideContainer(
        engineClient,
        cageBExpect,
        cageAExpect.cageId,
        'CAGE_A'
      );

      report.hotUpgradeTo021 = {
        upgradedDiskVersion: diskManifestAfterUpgrade.imageVersion,
        vmRunningAfterUpgrade: Boolean(statusAfterUpgrade.vm_running),
        dataDiskMountedAfterUpgrade:
          statusAfterUpgrade.guest_status?.data_disk_mounted === true,
        cageADataSurvivedUpgrade: checkAUpgrade.ok,
        cageBDataSurvivedUpgrade: checkBUpgrade.ok
      };

      if (
        upgradedSnap.currentEngineVersion !== '0.2.3' ||
        diskManifestAfterUpgrade.imageVersion !== '0.2.3' ||
        statusAfterUpgrade.guest_status?.image_version !== '0.2.3' ||
        statusAfterUpgrade.guest_status?.built_image_version !== '0.2.3' ||
        !statusAfterUpgrade.vm_running ||
        statusAfterUpgrade.guest_status?.data_disk_mounted !== true ||
        !checkAUpgrade.ok ||
        !checkBUpgrade.ok
      ) {
        errors.push(
          `Hot upgrade 0.2.2 -> 0.2.3 failed: ${JSON.stringify(report.hotUpgradeTo021)}`
        );
      }

      // Node pool + scanner + mihomo survival check after `ready` (success)
      const poolAfterReady = await auditNodePoolAndMihomoOverIpc(
        mainWindow,
        seededPoolNodeCount
      );
      report.nodePoolSurvivalThreeStates.afterReadyUpgrade = poolAfterReady;
      if (!poolAfterReady.ok) {
        errors.push(
          `Node pool / mihomo broken after successful (ready) engine update: ${poolAfterReady.error}`
        );
      }

      // Also exercise live mihomo lazy-start latency probe over IPC to confirm mihomo binary spawns & cleans up!
      const mihomoService = ctx.getMihomoService();
      const poolService = ctx.getPoolService();
      if (mihomoService && poolService) {
        const firstNode = poolService.getSnapshot().nodes[0];
        if (firstNode) {
          const bound = await mihomoService.acquireEphemeralRoute({
            mode: 'single',
            exit: { source: 'pool', nodeId: firstNode.id }
          });
          try {
            const stWhileLeased = mihomoService.getEngineStatus();
            report.nodePoolSurvivalThreeStates.mihomoLazyStartProbeOk =
              Boolean(bound.socks5Url) && stWhileLeased.running === true;
          } finally {
            await bound.release();
          }
        }
      }
      if (!report.nodePoolSurvivalThreeStates.mihomoLazyStartProbeOk) {
        errors.push('ManagedMihomoService failed to acquire live lease after 3 engine update runs');
      }

      // Write fresh last-second credential marker right before ⌘Q process shutdown to prove
      // SIGTERM `sync_data_disk` flushes ext4 journal 100% losslessly without explicit manual sync!
      cageAExpect.codexAuthJson =
        '{"user":"alice","token":"codex-CAGE_A_TOKEN_PRE_QUIT_FLUSH"}';
      const preQuitWrite = await engineClient.execInCage({
        cage_id: cageAExpect.cageId,
        argv: [
          '/bin/sh',
          '-c',
          `printf '%s\\n' '${cageAExpect.codexAuthJson}' > "$HOME/.codex/auth.json"`
        ],
        timeout_s: 8
      });
      if (!preQuitWrite.ok || preQuitWrite.exit_code !== 0) {
        errors.push('Failed writing pre-quit dirty page marker in Cage A');
      }

      // Record final daemon PID, VM service PID, ephemeral rootfs path & SHA-256 digests for Pass 2
      const finalSt = await engineClient.getStatus(false);
      const sourceRootfsDigest = await computeStreamingSha256(sourceRootfsPath);
      const userEngineRootfsDigest = await computeStreamingSha256(userEngineRootfsPath);

      if (handoffFilePath) {
        const handoff: Pass1ToPass2Handoff = {
          dataDiskPath,
          sourceRootfsPath,
          sourceRootfsSha256: sourceRootfsDigest.sha256,
          userEngineRootfsPath,
          userEngineRootfsSha256: userEngineRootfsDigest.sha256,
          pass1FinalDaemonPid: finalSt.daemon_pid ?? engineClient.daemonPid,
          pass1FinalVmServicePid:
            typeof finalSt.phys_footprint?.vm_service_pid === 'number'
              ? finalSt.phys_footprint.vm_service_pid
              : null,
          pass1FinalEphemeralRootfsPath:
            typeof finalSt.ephemeral_rootfs_path === 'string'
              ? finalSt.ephemeral_rootfs_path
              : null,
          cageA: cageAExpect,
          cageB: cageBExpect,
          seededPoolNodeCount
        };
        writeReportSync(handoffFilePath, handoff);
      }
    }

    report.ok = errors.length === 0;
    writeReportSync(outputPath, report);
    return report;
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
    report.ok = false;
    writeReportSync(outputPath, report);
    return report;
  } finally {
    onboardingService.setEngineBootHookOverrideForTesting(null);
    if (corruptTestClient) {
      await corruptTestClient.stop().catch(() => {});
    }
    if (feedServer) {
      await feedServer.close().catch(() => {});
    }
  }
}

async function runPass2(ctx: Step626VerifyContext): Promise<Step626Pass2Report> {
  const errors: string[] = [];
  const { getEngineClient, handoffFilePath, outputPath } = ctx;

  const report: Step626Pass2Report = {
    ok: false,
    phase: 'pass2',
    errors,
    crossRestartPersistence: {
      oldDaemonExited: false,
      oldVmServiceExited: false,
      oldEphemeralRootfsDeleted: false,
      newDaemonPid: null,
      newVmServicePid: null,
      newEphemeralRootfsPath: null,
      dataDiskAttached: false,
      dataDiskMounted: false,
      dataDiskFormattedOnBoot: true,
      dataDiskFsckRc: null,
      cageASurvived100Pct: false,
      cageBSurvived100Pct: false,
      zeroCrossCageContamination: false,
      sourceRootfsSha256Unchanged: false,
      userEngineRootfsSha256Unchanged: false,
      secondColdBootTrustedCacheHitZeroDisklessBoots: false
    }
  };

  try {
    if (!handoffFilePath || !fs.existsSync(handoffFilePath)) {
      throw new Error(`Missing pass1 handoff JSON at ${handoffFilePath}`);
    }
    const handoff = JSON.parse(
      fs.readFileSync(handoffFilePath, 'utf8')
    ) as Pass1ToPass2Handoff;

    const engineClient = getEngineClient();
    if (!engineClient) {
      throw new Error('EngineHostClient not started in pass2');
    }

    const st = await engineClient.getStatus(true);
    const newDaemonPid = st.daemon_pid ?? engineClient.daemonPid;
    const newVmServicePid =
      typeof st.phys_footprint?.vm_service_pid === 'number'
        ? st.phys_footprint.vm_service_pid
        : null;
    const newEphemeralRootfsPath =
      typeof st.ephemeral_rootfs_path === 'string' ? st.ephemeral_rootfs_path : null;

    const oldDaemonExited =
      handoff.pass1FinalDaemonPid !== null &&
      handoff.pass1FinalDaemonPid !== newDaemonPid &&
      !isPidAlive(handoff.pass1FinalDaemonPid);
    const oldVmServiceExited =
      handoff.pass1FinalVmServicePid !== null &&
      handoff.pass1FinalVmServicePid !== newVmServicePid &&
      !isPidAlive(handoff.pass1FinalVmServicePid);
    const oldEphemeralRootfsDeleted = Boolean(
      handoff.pass1FinalEphemeralRootfsPath &&
        newEphemeralRootfsPath &&
        handoff.pass1FinalEphemeralRootfsPath !== newEphemeralRootfsPath &&
        !fs.existsSync(handoff.pass1FinalEphemeralRootfsPath)
    );

    const dataDiskAttached = st.guest_status?.data_disk_attached === true;
    const dataDiskMounted = st.guest_status?.data_disk_mounted === true;
    const dataDiskFormattedOnBoot = Boolean(
      st.guest_status?.data_disk_formatted_on_boot
    );
    const dataDiskFsckRc =
      typeof st.guest_status?.data_disk_fsck_rc === 'number'
        ? st.guest_status.data_disk_fsck_rc
        : null;

    await engineClient.ensurePtyReady({
      cage_id: handoff.cageA.cageId,
      mock_region: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en_IN.UTF-8',
      ephemeral_rootfs: true,
      data_disk_path: handoff.dataDiskPath,
      balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
    });
    await engineClient.ensurePtyReady({
      cage_id: handoff.cageB.cageId,
      mock_region: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en_US.UTF-8',
      ephemeral_rootfs: true,
      data_disk_path: handoff.dataDiskPath,
      balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
    });

    const verifyA = await verifyCageDataInsideContainer(
      engineClient,
      handoff.cageA,
      handoff.cageB.cageId,
      'CAGE_B'
    );
    const verifyB = await verifyCageDataInsideContainer(
      engineClient,
      handoff.cageB,
      handoff.cageA.cageId,
      'CAGE_A'
    );

    const srcDigestAfter = await computeStreamingSha256(handoff.sourceRootfsPath);
    const userRootfsDigestAfter = await computeStreamingSha256(
      handoff.userEngineRootfsPath
    );
    const userEngineVerify = await verifyEngineDirectoryIntegrity(
      path.dirname(handoff.userEngineRootfsPath)
    );

    const sourceRootfsSha256Unchanged =
      srcDigestAfter.sha256 === handoff.sourceRootfsSha256;
    const userEngineRootfsSha256Unchanged =
      userRootfsDigestAfter.sha256 === handoff.userEngineRootfsSha256 &&
      userEngineVerify.ok;
    const secondColdBootTrustedCacheHitZeroDisklessBoots =
      st.diskless_vm_boots === 0 &&
      st.data_disk_attached_vm_boots === 1 &&
      st.total_vm_boots === 1 &&
      engineClient.preflightMetrics.trustCacheHits >= 1 &&
      engineClient.preflightMetrics.disklessPreflightBoots === 0;

    report.crossRestartPersistence = {
      oldDaemonExited,
      oldVmServiceExited,
      oldEphemeralRootfsDeleted,
      newDaemonPid,
      newVmServicePid,
      newEphemeralRootfsPath,
      dataDiskAttached,
      dataDiskMounted,
      dataDiskFormattedOnBoot,
      dataDiskFsckRc,
      cageASurvived100Pct: verifyA.ok,
      cageBSurvived100Pct: verifyB.ok,
      zeroCrossCageContamination:
        verifyA.crossCageBlocked && verifyB.crossCageBlocked,
      sourceRootfsSha256Unchanged,
      userEngineRootfsSha256Unchanged,
      secondColdBootTrustedCacheHitZeroDisklessBoots
    };

    if (!secondColdBootTrustedCacheHitZeroDisklessBoots) {
      errors.push(
        `Expected Pass 2 cold start to hit trusted-engine-identities.json with 0 diskless preflight boots, got diskless=${st.diskless_vm_boots}, dataDiskBoots=${st.data_disk_attached_vm_boots}, total=${st.total_vm_boots}`
      );
    }

    if (!oldDaemonExited || !oldVmServiceExited || !oldEphemeralRootfsDeleted) {
      errors.push(
        `Old daemon/VM/ephemeral-rootfs teardown verification failed: oldDaemonExited=${oldDaemonExited}, oldVmExited=${oldVmServiceExited}, oldEphDeleted=${oldEphemeralRootfsDeleted}`
      );
    }
    if (
      !dataDiskAttached ||
      !dataDiskMounted ||
      dataDiskFormattedOnBoot !== false ||
      (dataDiskFsckRc !== 0 && dataDiskFsckRc !== 1)
    ) {
      errors.push(
        `Expected existing /dev/vdb ext4 to pass e2fsck (rc 0/1) without reformatting, got attached=${dataDiskAttached}, mounted=${dataDiskMounted}, formatted=${dataDiskFormattedOnBoot}, fsckRc=${dataDiskFsckRc}`
      );
    }
    if (!verifyA.ok) {
      errors.push(`Cage A persistence check failed after VM restart: ${verifyA.detail}`);
    }
    if (!verifyB.ok) {
      errors.push(`Cage B persistence check failed after VM restart: ${verifyB.detail}`);
    }
    if (!sourceRootfsSha256Unchanged || !userEngineRootfsSha256Unchanged) {
      errors.push(
        `Ephemeral rootfs immutability violated: srcUnchanged=${sourceRootfsSha256Unchanged}, userEngineUnchanged=${userEngineRootfsSha256Unchanged}`
      );
    }

    report.ok = errors.length === 0;
    writeReportSync(outputPath, report);
    return report;
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
    report.ok = false;
    writeReportSync(outputPath, report);
    return report;
  }
}

async function runOnboardingVerification(
  ctx: Step626VerifyContext
): Promise<Step626OnboardingReport> {
  const errors: string[] = [];
  const { mainWindow, onboardingService, getEngineClient, repoRoot, outputPath } = ctx;

  const report: Step626OnboardingReport = {
    ok: false,
    phase: 'onboarding',
    errors,
    spaceRecheckFlow: {
      lockedWhenLowSpace: false,
      diskCardFailedWhenLowSpace: false,
      recheckReturnedAllPassed: false,
      diskCardRecoveredWithoutRestart: false,
      downloadButtonUnlockedWithoutRestart: false
    },
    firstBootStateMachineAndRetry: {
      observedPhasesOnFirstAttempt: [],
      sawFilesVerifiedPhase: false,
      sawStartingEnginePhase: false,
      neverFalselyEnteredReadyOnBootFailure: false,
      stayedOnStep1DuringBootFailure: false,
      readyBannerAbsentOnBootFailure: false,
      retryBootButtonVisible: false,
      archiveHttpRequestsBeforeRetry: 0,
      archiveHttpRequestsAfterRetry: 0,
      zeroRedownloadOnInPlaceRetry: false,
      finalPhaseReady: false,
      finalStep2Rendered: false,
      vmRunningAndDataDiskMounted: false
    }
  };

  const sourceEngineDir = path.join(repoRoot, '.build', 'engine');
  const sourceArchivePath = path.join(sourceEngineDir, 'gulugulu-engine-arm64.tar.zst');
  const sourceManifestRaw = JSON.parse(
    fs.readFileSync(path.join(sourceEngineDir, 'manifest.json'), 'utf8')
  ) as Record<string, unknown>;

  let feedServer: LocalEngineFeedServer | null = null;
  const origSend = mainWindow.webContents.send.bind(mainWindow.webContents);

  try {
    await waitForDom<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="onboarding-wizard"]'))`,
      Boolean
    );

    // -------------------------------------------------------------------------
    // 6a. Insufficient disk space -> free space -> click `↻ 重新检测` in real UI
    // -------------------------------------------------------------------------
    onboardingService.setDiskSpaceProbeOverrideForTesting(
      () => Math.round(1.2 * 1024 * 1024 * 1024) // 1.2 GiB < 3.0 GiB
    );
    await onboardingService.recheckEnvironment();

    const lowSpaceDom = await waitForDom<{
      diskOkAttr: string | null;
      ctaDisabled: boolean;
    }>(
      mainWindow,
      `(() => {
        const diskEl = document.querySelector('[data-testid="env-check-disk-space"]');
        const btn = document.querySelector('[data-testid="onboarding-start-download-btn"]');
        return {
          diskOkAttr: diskEl ? diskEl.getAttribute('data-check-ok') : null,
          ctaDisabled: btn ? Boolean(btn.disabled) : false
        };
      })()`,
      (v) => v.diskOkAttr === 'false' && v.ctaDisabled === true
    );

    report.spaceRecheckFlow.diskCardFailedWhenLowSpace =
      lowSpaceDom.diskOkAttr === 'false';
    report.spaceRecheckFlow.lockedWhenLowSpace = lowSpaceDom.ctaDisabled === true;

    // Now simulate user freeing disk space to 24.0 GiB and clicking `↻ 重新检测` button!
    onboardingService.setDiskSpaceProbeOverrideForTesting(
      () => Math.round(24.0 * 1024 * 1024 * 1024)
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="onboarding-recheck-env-btn"]')?.click(); true;`,
      true
    );

    const recoveredDom = await waitForDom<{
      diskOkAttr: string | null;
      ctaDisabled: boolean;
    }>(
      mainWindow,
      `(() => {
        const diskEl = document.querySelector('[data-testid="env-check-disk-space"]');
        const btn = document.querySelector('[data-testid="onboarding-start-download-btn"]');
        return {
          diskOkAttr: diskEl ? diskEl.getAttribute('data-check-ok') : null,
          ctaDisabled: btn ? Boolean(btn.disabled) : true
        };
      })()`,
      (v) => v.diskOkAttr === 'true' && v.ctaDisabled === false
    );

    const recheckedSnap = onboardingService.getStateSnapshot();
    report.spaceRecheckFlow.recheckReturnedAllPassed =
      recheckedSnap.environmentCheck.allPassed === true;
    report.spaceRecheckFlow.diskCardRecoveredWithoutRestart =
      recoveredDom.diskOkAttr === 'true';
    report.spaceRecheckFlow.downloadButtonUnlockedWithoutRestart =
      recoveredDom.ctaDisabled === false;

    if (
      !report.spaceRecheckFlow.lockedWhenLowSpace ||
      !report.spaceRecheckFlow.diskCardFailedWhenLowSpace ||
      !report.spaceRecheckFlow.recheckReturnedAllPassed ||
      !report.spaceRecheckFlow.diskCardRecoveredWithoutRestart ||
      !report.spaceRecheckFlow.downloadButtonUnlockedWithoutRestart
    ) {
      errors.push(
        `Onboarding disk space recheck flow failed: ${JSON.stringify(
          report.spaceRecheckFlow
        )}`
      );
    }

    // -------------------------------------------------------------------------
    // 6b. First-install state machine: files-verified -> starting-engine -> boot fail -> in-place retry -> ready
    // -------------------------------------------------------------------------
    feedServer = await startLocalEngineFeedServer({
      sourceArchivePath,
      baseManifestRaw: sourceManifestRaw
    });

    const observedPhases: OnboardingPhase[] = [];
    mainWindow.webContents.send = ((channel: string, ...args: unknown[]) => {
      if (channel === 'onboarding:progress' && args[0]) {
        const p = args[0] as OnboardingProgressPayload;
        if (observedPhases[observedPhases.length - 1] !== p.phase) {
          observedPhases.push(p.phase);
        }
      }
      return origSend(channel, ...args);
    }) as typeof mainWindow.webContents.send;

    let failNextFirstBoot = true;
    onboardingService.setEngineBootHookOverrideForTesting(async () => {
      if (failNextFirstBoot) {
        throw new Error('Simulated transient hypervisor busy error on initial boot');
      }
    });

    const firstInstallSnap = await onboardingService.startDownload({
      manifestUrl: `${feedServer.origin}/onboarding/manifest.json`
    });
    const hitsBeforeRetry = feedServer.metrics.onboardingArchiveHits;

    const domAfterBootFail = await waitForDom<{
      hasStep1Stage: boolean;
      hasStep2Stage: boolean;
      hasReadyBanner: boolean;
      hasRetryBootBtn: boolean;
      retryBootDisabled: boolean;
      phaseBadgeText: string;
    }>(
      mainWindow,
      `(() => {
        const retryBtn = document.querySelector('[data-testid="onboarding-retry-boot-btn"]');
        const badge = document.querySelector('[data-testid="onboarding-phase-badge"]');
        return {
          hasStep1Stage: Boolean(document.querySelector('[data-testid="onboarding-engine-stage"]')),
          hasStep2Stage: Boolean(document.querySelector('[data-testid="onboarding-first-cage-stage"]')),
          hasReadyBanner: Boolean(document.querySelector('[data-testid="onboarding-engine-ready-banner"]')),
          hasRetryBootBtn: Boolean(retryBtn),
          retryBootDisabled: retryBtn ? Boolean(retryBtn.disabled) : true,
          phaseBadgeText: badge ? (badge.textContent || '').trim() : ''
        };
      })()`,
      (v) => v.hasRetryBootBtn && !v.retryBootDisabled
    );

    report.firstBootStateMachineAndRetry.observedPhasesOnFirstAttempt = [
      ...observedPhases
    ];
    report.firstBootStateMachineAndRetry.sawFilesVerifiedPhase =
      observedPhases.includes('files-verified');
    report.firstBootStateMachineAndRetry.sawStartingEnginePhase =
      observedPhases.includes('starting-engine');
    report.firstBootStateMachineAndRetry.neverFalselyEnteredReadyOnBootFailure =
      !observedPhases.includes('ready') &&
      firstInstallSnap.engineInstalled === false &&
      firstInstallSnap.engineReady === false &&
      firstInstallSnap.engineFilesVerified === true &&
      firstInstallSnap.progress.phase === 'error' &&
      firstInstallSnap.progress.errorCode === 'ENGINE_BOOT_FAILED';
    report.firstBootStateMachineAndRetry.stayedOnStep1DuringBootFailure =
      domAfterBootFail.hasStep1Stage && !domAfterBootFail.hasStep2Stage;
    report.firstBootStateMachineAndRetry.readyBannerAbsentOnBootFailure =
      !domAfterBootFail.hasReadyBanner;
    report.firstBootStateMachineAndRetry.retryBootButtonVisible =
      domAfterBootFail.hasRetryBootBtn && !domAfterBootFail.retryBootDisabled;
    report.firstBootStateMachineAndRetry.archiveHttpRequestsBeforeRetry =
      hitsBeforeRetry;

    // Now clear the transient boot override so the real Apple Silicon VM boots in-place,
    // and click the real `[data-testid="onboarding-retry-boot-btn"]` button!
    failNextFirstBoot = false;
    onboardingService.setEngineBootHookOverrideForTesting(null);

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="onboarding-retry-boot-btn"]')?.click(); true;`,
      true
    );

    await waitForDom<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="onboarding-first-cage-stage"]') && document.querySelector('[data-testid="onboarding-engine-ready-banner"]'))`,
      Boolean,
      30000
    );

    const hitsAfterRetry = feedServer.metrics.onboardingArchiveHits;
    const afterRetrySnap = onboardingService.getStateSnapshot();
    const liveClient = getEngineClient();
    const liveVmStatus = liveClient ? await liveClient.getStatus(true) : null;

    report.firstBootStateMachineAndRetry.archiveHttpRequestsAfterRetry =
      hitsAfterRetry;
    report.firstBootStateMachineAndRetry.zeroRedownloadOnInPlaceRetry =
      hitsBeforeRetry === 1 && hitsAfterRetry === 1;
    report.firstBootStateMachineAndRetry.finalPhaseReady =
      afterRetrySnap.progress.phase === 'ready' &&
      afterRetrySnap.engineInstalled === true &&
      afterRetrySnap.engineReady === true;
    report.firstBootStateMachineAndRetry.finalStep2Rendered = true;
    report.firstBootStateMachineAndRetry.vmRunningAndDataDiskMounted = Boolean(
      liveVmStatus?.vm_running &&
        liveVmStatus?.guest_status?.data_disk_mounted === true
    );

    const fb = report.firstBootStateMachineAndRetry;
    if (
      !fb.sawFilesVerifiedPhase ||
      !fb.sawStartingEnginePhase ||
      !fb.neverFalselyEnteredReadyOnBootFailure ||
      !fb.stayedOnStep1DuringBootFailure ||
      !fb.readyBannerAbsentOnBootFailure ||
      !fb.retryBootButtonVisible ||
      !fb.zeroRedownloadOnInPlaceRetry ||
      !fb.finalPhaseReady ||
      !fb.vmRunningAndDataDiskMounted
    ) {
      errors.push(
        `First-boot state machine / zero-redownload retry failed: ${JSON.stringify(fb)}`
      );
    }

    report.ok = errors.length === 0;
    writeReportSync(outputPath, report);
    return report;
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
    report.ok = false;
    writeReportSync(outputPath, report);
    return report;
  } finally {
    mainWindow.webContents.send = origSend;
    onboardingService.setDiskSpaceProbeOverrideForTesting(null);
    onboardingService.setEngineBootHookOverrideForTesting(null);
    if (feedServer) {
      await feedServer.close().catch(() => {});
    }
  }
}

export async function runStep626Verification(
  ctx: Step626VerifyContext
): Promise<Step626VerifyReport> {
  if (ctx.phase === 'pass2') {
    return runPass2(ctx);
  }
  if (ctx.phase === 'onboarding') {
    return runOnboardingVerification(ctx);
  }
  return runPass1(ctx);
}
