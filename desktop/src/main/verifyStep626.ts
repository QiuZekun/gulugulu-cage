import { app, type BrowserWindow } from 'electron';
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
  computeStreamingSha256,
  EngineOnboardingService,
  parseEngineManifest,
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
  const topLevelHardTimer = setTimeout(() => {
    console.error('TIMEOUT');
    app.exit(1);
  }, 180000);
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
  const brokenBootManifestJson = makeManifestVariant('0.2.3-broken');
  const stopFailManifestJson = makeManifestVariant('0.2.3-stop-fail');
  // P1-01 Negative Fixture: manifest declares "0.2.3" while archive/rootfs has built_image_version="0.2.2"!
  const mismatchBuiltManifestJson = makeManifestVariant('0.2.3');
  const statusUnknownManifestJson = makeManifestVariant('0.2.3-status-unknown');
  const slowMutexManifestJson = makeManifestVariant('0.2.3-slow-mutex');
  const stopCancelManifestJson = makeManifestVariant('0.2.3-stop-cancel');
  const syncFailManifestJson = makeManifestVariant('0.2.3-sync-fail');
  const good023ManifestJson = genuine023ManifestRaw
    ? JSON.stringify(genuine023ManifestRaw, null, 2) + '\n'
    : makeManifestVariant('0.2.3');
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
        '0.2.3-broken',
        '/broken-boot/manifest.json',
        brokenBootManifestJson,
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/stop-fail-rollback.json') {
      serveReleaseFeed(
        '0.2.3-stop-fail',
        '/stop-fail/manifest.json',
        stopFailManifestJson,
        baseParsed.archive.sha256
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
      } else if (urlPath.startsWith('/broken-boot/')) {
        metrics.brokenBootArchiveHits += 1;
      } else if (urlPath.startsWith('/stop-fail/')) {
        metrics.stopFailArchiveHits += 1;
      } else if (urlPath.startsWith('/mismatch-built/')) {
        metrics.mismatchBuiltArchiveHits += 1;
      } else if (urlPath.startsWith('/status-unknown/')) {
        metrics.statusUnknownArchiveHits += 1;
      } else if (urlPath.startsWith('/stop-cancel/')) {
        metrics.stopCancelArchiveHits += 1;
      } else if (urlPath.startsWith('/sync-fail/')) {
        metrics.syncFailArchiveHits += 1;
      } else if (urlPath.startsWith('/good-021/') || urlPath.startsWith('/good-023/')) {
        metrics.good021ArchiveHits += 1;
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
          if (manifest.imageVersion === '0.2.3-stop-fail') {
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
        activeManifestWhileStopFailed.imageVersion === '0.2.3-stop-fail' &&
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
          backupStillHeld && activeManifestAtStop.imageVersion === '0.2.3-broken';
        faultyVmStoppedBeforeSwapBack =
          stBeforeStop.vm_running === true &&
          stAfterStop.vm_running === false &&
          stAfterStop.vm_state === 'stopped';
      });

      onboardingService.setEngineBootHookOverrideForTesting(
        async ({ engineDir, manifest, requireFreshColdBoot }) => {
          if (manifest.imageVersion === '0.2.3-broken') {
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
              persistedJson?.installedImageVersion !== '0.2.3-broken';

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
      userEngineRootfsSha256Unchanged: false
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
      userEngineRootfsSha256Unchanged
    };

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
