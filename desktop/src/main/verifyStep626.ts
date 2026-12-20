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
  EngineHostClient,
  HEADLESS_IDLE_BALLOON_TARGET_MB
} from './engineHostClient';
import {
  computeStreamingSha256,
  parseEngineManifest,
  verifyEngineDirectoryIntegrity,
  type EngineOnboardingService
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
    good021ArchiveHits: number;
    onboardingArchiveHits: number;
  };
  close: () => Promise<void>;
}

async function startLocalEngineFeedServer(params: {
  sourceArchivePath: string;
  baseManifestRaw: Record<string, unknown>;
}): Promise<LocalEngineFeedServer> {
  const { sourceArchivePath, baseManifestRaw } = params;
  const archiveSize = fs.statSync(sourceArchivePath).size;
  const baseParsed = parseEngineManifest(baseManifestRaw);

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

  const cancelManifestJson = makeManifestVariant('0.2.1-cancel');
  const badArtifactManifestJson = makeManifestVariant('0.2.1-bad-artifact', (c) => {
    const arts = c.artifacts as Record<string, Record<string, unknown>>;
    arts.vmlinuz.sha256 = flippedVmlinuzSha;
  });
  const brokenBootManifestJson = makeManifestVariant('0.2.1-broken');
  const good021ManifestJson = makeManifestVariant('0.2.1');
  const onboardingManifestJson = makeManifestVariant('0.2.1');

  const metrics = {
    badArtifactArchiveHits: 0,
    cancelArchiveHits: 0,
    brokenBootArchiveHits: 0,
    good021ArchiveHits: 0,
    onboardingArchiveHits: 0
  };

  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    const serveReleaseFeed = (version: string, manifestPath: string, sha256: string) => {
      const host = req.headers.host || '127.0.0.1';
      const origin = `http://${host}`;
      const body = JSON.stringify({
        tag_name: 'v1.1.0',
        name: 'Gulugulu Cage v1.1.0',
        body: 'Engine update verification feed',
        engineManifestUrl: `${origin}${manifestPath}`,
        engineManifest: JSON.parse(
          manifestPath.includes('cancel')
            ? cancelManifestJson
            : manifestPath.includes('bad-artifact')
              ? badArtifactManifestJson
              : manifestPath.includes('broken')
                ? brokenBootManifestJson
                : good021ManifestJson
        ),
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
      serveReleaseFeed('0.2.1-cancel', '/cancel/manifest.json', baseParsed.archive.sha256);
      return;
    }
    if (urlPath === '/feeds/bad-artifact.json') {
      serveReleaseFeed(
        '0.2.1-bad-artifact',
        '/bad-artifact/manifest.json',
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/broken-boot.json') {
      serveReleaseFeed(
        '0.2.1-broken',
        '/broken-boot/manifest.json',
        baseParsed.archive.sha256
      );
      return;
    }
    if (urlPath === '/feeds/good-021.json') {
      serveReleaseFeed('0.2.1', '/good-021/manifest.json', baseParsed.archive.sha256);
      return;
    }

    const manifestByPath: Record<string, string> = {
      '/cancel/manifest.json': cancelManifestJson,
      '/bad-artifact/manifest.json': badArtifactManifestJson,
      '/broken-boot/manifest.json': brokenBootManifestJson,
      '/good-021/manifest.json': good021ManifestJson,
      '/onboarding/manifest.json': onboardingManifestJson
    };
    if (manifestByPath[urlPath]) {
      const text = manifestByPath[urlPath];
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(text)
      });
      res.end(text);
      return;
    }

    if (urlPath.endsWith(`/${baseParsed.archive.filename}`)) {
      if (urlPath.startsWith('/bad-artifact/')) {
        metrics.badArtifactArchiveHits += 1;
      } else if (urlPath.startsWith('/cancel/')) {
        metrics.cancelArchiveHits += 1;
      } else if (urlPath.startsWith('/broken-boot/')) {
        metrics.brokenBootArchiveHits += 1;
      } else if (urlPath.startsWith('/good-021/')) {
        metrics.good021ArchiveHits += 1;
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
    close: async () => {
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
      baseManifestRaw: sourceManifestRaw
    });

    // -------------------------------------------------------------------------
    // 3. Scenario 3: Cancel Atomicity during `verifying-artifacts` + `idle` Node Pool Survival
    // -------------------------------------------------------------------------
    {
      let bootHookCallsForCancelled021 = 0;
      let cancelFiredInVerifyingArtifacts = false;
      let cancelPromise: Promise<unknown> | null = null;

      onboardingService.setEngineBootHookOverrideForTesting(async ({ manifest }) => {
        if (manifest.imageVersion === '0.2.1-cancel') {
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
          diskManifestAfterCancel.imageVersion === '0.2.0' &&
          obAfterCancel.installedManifest?.imageVersion === '0.2.0' &&
          upAfterCancel.currentEngineVersion === '0.2.0' &&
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
    // 5. Scenario 2: New Engine (0.2.1-broken) Boot Failure -> True Rollback to 0.2.0 + `error` Node Pool Survival
    // -------------------------------------------------------------------------
    {
      let prevBackupExistedDuringNewBoot = false;
      let persistedStateUncommittedDuringNewBoot = false;

      onboardingService.setEngineBootHookOverrideForTesting(
        async ({ engineDir, manifest }) => {
          if (manifest.imageVersion === '0.2.1-broken') {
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
              persistedJson?.installedImageVersion !== '0.2.1-broken';
            throw new Error('Simulated VZ kernel boot failure on v0.2.1-broken');
          }

          // For rollback target 0.2.0: delegate to real headless VM boot + /dev/vdb mount check!
          const booted = await engineClient.startHeadlessVM({
            engine_dir: engineDir,
            ephemeral_rootfs: true,
            data_disk_path: dataDiskPath,
            balloon_target_mb: HEADLESS_IDLE_BALLOON_TARGET_MB
          });
          if (!booted.vm_running || booted.guest_status?.data_disk_mounted !== true) {
            throw new Error(
              `Rollback 0.2.0 VM failed health check: ${JSON.stringify(booted)}`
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
        diskManifestAfterRollback.imageVersion !== '0.2.0' ||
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
    // 6. Hot Upgrade 0.2.0 -> 0.2.1 (`ready`) + Node Pool & mihomo Survival + Data Survival
    // -------------------------------------------------------------------------
    {
      appUpdateService.updateSettings({
        customFeedUrl: `${feedServer.origin}/feeds/good-021.json`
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
        upgradedSnap.currentEngineVersion !== '0.2.1' ||
        diskManifestAfterUpgrade.imageVersion !== '0.2.1' ||
        !statusAfterUpgrade.vm_running ||
        statusAfterUpgrade.guest_status?.data_disk_mounted !== true ||
        !checkAUpgrade.ok ||
        !checkBUpgrade.ok
      ) {
        errors.push(
          `Hot upgrade 0.2.0 -> 0.2.1 failed: ${JSON.stringify(report.hotUpgradeTo021)}`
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
