import { app, type BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import zlib from 'node:zlib';
import {
  DEFAULT_NURTURE_START_URL,
  getRegionPreset
} from '../shared/regionPresets';
import {
  MOCK_INSPECT_URL,
  type OnboardingPhase,
  type OnboardingProgressPayload,
  type PreflightResult,
  type ProxyClientScanResult,
  type ProxyLatencyTestResult,
  type ProxyPoolImportResult
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import {
  EngineOnboardingService,
  extractEngineTarZstZeroDep,
  isEnginePersistentDataDiskVersionSupported,
  parseEngineManifest,
  verifyEngineDirectoryIntegrity
} from './engineOnboardingService';
import type { KeychainSecretStore } from './keychainSecretStore';
import type { ManagedMihomoService } from './managedMihomoService';
import type { ProxyClientScanner } from './proxyClientScanner';
import type { ProxyNodePoolService } from './proxyNodePoolService';

if (
  process.argv.includes('--verify-step-4.1') ||
  process.argv.includes('--verify-step-4.1-electron')
) {
  process.on('uncaughtException', (err) => {
    console.error('[verify-step-4.1] uncaughtException:', err);
    app.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[verify-step-4.1] unhandledRejection:', reason);
    app.exit(1);
  });
  const hardTimeoutMs = Math.max(
    45000,
    Number(process.env.GULUGULU_VERIFY_TIMEOUT_MS || '140000')
  );
  const topLevelHardTimer = setTimeout(() => {
    console.error(`[verify-step-4.1] HARD TIMEOUT (${hardTimeoutMs}ms)`);
    app.exit(1);
  }, hardTimeoutMs);
  topLevelHardTimer.unref();
}

export type Step41VerifyPhase =
  | 'pass1'
  | 'pass2'
  | 'pool-chain'
  | 'legacy-upgrade'
  | 'single';

export interface Step41VerificationContext {
  phase: Step41VerifyPhase;
  mainWindow: BrowserWindow;
  onboardingService: EngineOnboardingService;
  getEngineClient: () => EngineHostClient | null;
  getBrowserManager: () => CageBrowserManager | null;
  profileStore: CageProfileStore;
  keychainStore: KeychainSecretStore;
  scanner?: ProxyClientScanner;
  poolService?: ProxyNodePoolService;
  mihomoService?: ManagedMihomoService;
  getProxyPoolListIpcCount?: () => number;
  repoRoot: string;
  userDataDir: string;
  outputPath?: string;
}

export interface Step41VerificationReport {
  ok: boolean;
  phase: Step41VerifyPhase;
  mode: 'live' | 'mock';
  timestamp: string;
  processPathEnv: string;
  externalZstdAbsentInPath: boolean;
  nodeVersion: string;
  electronVersion: string;
  pass1?: {
    freshStart: {
      onboardingActiveOnBoot: boolean;
      engineInstalledOnBoot: boolean;
      daemonNotStartedBeforeOnboarding: boolean;
      webViewNotMountedDuringOnboarding: boolean;
      wizardRenderedInDom: boolean;
      envCheckAllGreen: boolean;
      zeroDepCopyDisplayed: boolean;
      availableDiskGB: number;
    };
    tamperedArchiveGuard: {
      interceptedSha256Mismatch: boolean;
      errorCode: string | null;
      corruptPartFileCleaned: boolean;
      corruptPartMetaCleaned: boolean;
      userDataEngineRemainedAbsent: boolean;
      daemonStillNotStarted: boolean;
      errorBannerRenderedInDom: boolean;
    };
    rangeResumeAndZeroDepExtract: {
      archiveSizeBytes: number;
      firstAttemptDroppedAtBytes: number;
      partPreservedAfterDisconnectBytes: number;
      userPausedAtBytes: number;
      observedRangeHeaders: string[];
      releaseArchiveRangeHeaders: string[];
      releaseArchiveRequests: number;
      manifestRedirect302Count: number;
      cdnManifestBlobFetches: number;
      forbiddenCdnSiblingRequests: string[];
      returned206Count: number;
      redirectsFollowed: number;
      observedPhases: OnboardingPhase[];
      downloadAndResumeElapsedMs: number;
      totalDeployAndVmBootElapsedMs: number;
      stagingCleanedAfterInstall: boolean;
      allFourSha256Verified: boolean;
      daemonStartedPointingToUserDataEngine: boolean;
      headlessVmColdBootedWithoutRestart: boolean;
      vmColdBootSeconds: number | null;
      webViewStillUnmountedOnStep2: boolean;
      tarSlipTraversalBlocked: boolean;
      tarAbsolutePathBlocked: boolean;
      tarSymlinkBlocked: boolean;
    };
    offlineImport: {
      tamperedOfflineArchiveBlocked: boolean;
      cleanOfflineArchiveDeployed4of4Sha256: boolean;
      offlineImportElapsedMs: number;
    };
    principlesAndFirstCageClosedLoop: {
      firstCageStageRendered: boolean;
      threePrinciplesRenderedInOnboarding: boolean;
      step2IdleDurationMs: number;
      proxyPoolListCallsBeforeIdle: number;
      proxyPoolListCallsAfterIdle: number;
      proxyPoolListIdleDelta: number;
      proxyPoolListCallsAfterParentRerender: number;
      createdCageId: string;
      preflightPassedCountry: string | null;
      onboardingCompletedPersisted: boolean;
      enteredWorkbenchWithoutRestart: boolean;
      webViewMountedAfterOnboarding: boolean;
      guideModalReopenedAndEngineReverified: boolean;
      newCageModalPrinciplesExpandVerified: boolean;
    };
  };
  pass2?: {
    skippedOnboardingOnColdRestart: boolean;
    onboardingActive: boolean;
    onboardingCompleted: boolean;
    engineSource: string;
    activeEngineDirMatchesUserData: boolean;
    daemonRunningOnUserDataEngine: boolean;
    headlessVmRunning: boolean;
    persistedFirstCageRestoredAndMounted: boolean;
    coldRestartReadyCheckMs: number;
  };
  poolChainOnboarding?: {
    proxyConfigSectionRenderedInStep2: boolean;
    step2IdleDurationMs: number;
    proxyPoolListCallsBeforeIdle: number;
    proxyPoolListCallsAfterIdle: number;
    proxyPoolListIdleDelta: number;
    proxyPoolListCallsAfterParentRerender: number;
    proxyPoolListCallsAfterPoolMutations: number;
    discoveredClashClientsDuringOnboarding: number;
    importedClashNodeCount: number;
    importedSubscriptionNodeCount: number;
    importedShareLinkNodeCount: number;
    latencyTestedDuringOnboardingOk: boolean;
    autoMatchedRegionOnNodeSelect: boolean;
    singlePoolNodePreflightOk: boolean;
    hybridPoolManualChainPreflightOk: boolean;
    poolToPoolChainFirstCageCreated: boolean;
    createdCageId: string;
    mihomoRunningForFirstCage: boolean;
    relayAuthenticatedTunnels: number;
    directBypassToGuardedExit: number;
    enteredWorkbenchWithMountedWebView: boolean;
    webViewVerifiedChainExitIp: string | null;
    webViewVerifiedTimezone: string | null;
  };
  legacyUpgradeFastReturn?: {
    bootDetectedLegacy020Engine: boolean;
    bootErrorCode: string | null;
    existingCageCountOnBoot: number;
    legacyEngineUpgradeFlagOnBoot: boolean;
    daemonNotStartedOnLegacy020: boolean;
    step1UpgradeCopyRendered: boolean;
    step2NeverMountedDuringUpgrade: boolean;
    autoExitedWizardIntoWorkbench: boolean;
    upgradedImageVersion: string | null;
    headlessVmRunningWithDataDisk: boolean;
    preservedCageCount: number;
    preservedCageNames: string[];
    activeCageMountedAndLocked: boolean;
    onboardingCompletedPersisted: boolean;
  };
  errors: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function auditOnboardingStep2ProxyPoolListIdle(
  ctx: Step41VerificationContext,
  minIdleMs = 1600
): Promise<{
  idleDurationMs: number;
  callsBeforeIdle: number;
  callsAfterIdle: number;
  idleDelta: number;
  callsAfterParentRerender: number;
}> {
  // Let the single Step 2 entry proxyPoolList() IPC settle before measuring quiet idle window
  await sleep(150);
  const callsBeforeIdle = ctx.getProxyPoolListIpcCount
    ? ctx.getProxyPoolListIpcCount()
    : 0;
  const t0 = performance.now();
  await sleep(minIdleMs);
  const idleDurationMs = Math.round(performance.now() - t0);
  const callsAfterIdle = ctx.getProxyPoolListIpcCount
    ? ctx.getProxyPoolListIpcCount()
    : 0;
  const idleDelta = callsAfterIdle - callsBeforeIdle;

  // Trigger an explicit parent WorkbenchStateSnapshot re-render to ensure App.tsx
  // callback references remain stable and never re-trigger OnboardingWizard's Step 2 fetch.
  ctx.getBrowserManager()?.emitSnapshotNow();
  await sleep(200);
  const callsAfterParentRerender = ctx.getProxyPoolListIpcCount
    ? ctx.getProxyPoolListIpcCount()
    : 0;

  return {
    idleDurationMs,
    callsBeforeIdle,
    callsAfterIdle,
    idleDelta,
    callsAfterParentRerender
  };
}

async function waitForDomCondition<T>(
  win: BrowserWindow,
  jsExpr: string,
  predicate: (val: T) => boolean,
  timeoutMs = 10000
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
    `DOM condition timed out after ${timeoutMs}ms (last=${JSON.stringify(lastVal)})`
  );
}

/**
 * Builds a minimal valid 512-byte POSIX ustar archive compressed with zstd for negative
 * security redline testing (`..` tar-slip, `/abs` path, and `'2'` symlink).
 */
function buildCraftedTarZstBuffer(params: {
  name: string;
  typeflagChar: string;
  linkname?: string;
  payload?: Buffer;
}): Buffer {
  const payload = params.payload ?? Buffer.from('evil', 'utf8');
  const header = Buffer.alloc(512, 0);

  header.write(params.name, 0, Math.min(100, Buffer.byteLength(params.name)), 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  const sizeOctal = (params.typeflagChar === '2' ? 0 : payload.length)
    .toString(8)
    .padStart(11, '0');
  header.write(`${sizeOctal}\0`, 124, 12, 'ascii');
  const mtimeOctal = Math.floor(Date.now() / 1000)
    .toString(8)
    .padStart(11, '0');
  header.write(`${mtimeOctal}\0`, 136, 12, 'ascii');
  // Fill checksum field with spaces prior to sum
  header.fill(0x20, 148, 156);
  header[156] = params.typeflagChar.charCodeAt(0);
  if (params.linkname) {
    header.write(
      params.linkname,
      157,
      Math.min(100, Buffer.byteLength(params.linkname)),
      'utf8'
    );
  }
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');

  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += header[i];
  }
  const chkOctal = sum.toString(8).padStart(6, '0');
  header.write(`${chkOctal}\0 `, 148, 8, 'ascii');

  const blocks: Buffer[] = [header];
  if (params.typeflagChar !== '2' && payload.length > 0) {
    const padded = Buffer.alloc(Math.ceil(payload.length / 512) * 512, 0);
    payload.copy(padded);
    blocks.push(padded);
  }
  // Two 512-byte zero EOF blocks
  blocks.push(Buffer.alloc(1024, 0));
  const tarBuf = Buffer.concat(blocks);
  return zlib.zstdCompressSync(tarBuf);
}

interface ControlledServerHandle {
  baseUrl: string;
  cdnBaseUrl: string;
  metrics: {
    firstAttemptDropped: boolean;
    firstAttemptSentBytes: number;
    observedRangeHeaders: string[];
    releaseArchiveRangeHeaders: string[];
    releaseArchiveRequests: number;
    manifestRedirect302Count: number;
    cdnManifestBlobFetches: number;
    forbiddenCdnSiblingRequests: string[];
    returned206Count: number;
    redirectsFollowed: number;
    corruptRequests: number;
  };
  close: () => Promise<void>;
}

async function startControlledEngineHttpServer(params: {
  sourceEngineDir: string;
  archiveFilename: string;
  archiveSizeBytes: number;
  rawManifestText: string;
}): Promise<ControlledServerHandle> {
  const archiveFilePath = path.join(params.sourceEngineDir, params.archiveFilename);
  const rawManifest = JSON.parse(params.rawManifestText) as Record<string, unknown>;
  const dropCutoffBytes = Math.floor(params.archiveSizeBytes * 0.25);
  const etag = '"gulu-step41-verified-etag"';

  const metrics = {
    firstAttemptDropped: false,
    firstAttemptSentBytes: 0,
    observedRangeHeaders: [] as string[],
    releaseArchiveRangeHeaders: [] as string[],
    releaseArchiveRequests: 0,
    manifestRedirect302Count: 0,
    cdnManifestBlobFetches: 0,
    forbiddenCdnSiblingRequests: [] as string[],
    returned206Count: 0,
    redirectsFollowed: 0,
    corruptRequests: 0
  };

  let droppedInitialAttemptDone = false;
  let cdnBaseUrl = '';

  const serveVerifiedEngineArchive = (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): void => {
    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      metrics.observedRangeHeaders.push(rangeHeader);
      const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
      const start = match ? Number(match[1]) : 0;
      const end =
        match && match[2]
          ? Math.min(params.archiveSizeBytes - 1, Number(match[2]))
          : params.archiveSizeBytes - 1;

      if (start < 0 || start >= params.archiveSizeBytes || start > end) {
        res.writeHead(416, {
          'Content-Range': `bytes */${params.archiveSizeBytes}`
        });
        res.end();
        return;
      }

      metrics.returned206Count += 1;
      const contentLen = end - start + 1;
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${params.archiveSizeBytes}`,
        'Content-Length': contentLen,
        ETag: etag
      });

      // Stream 4 MiB chunks with a tiny 8ms pacing tick (~500 MiB/s) so UI mid-stream Pause -> 206 Resume is 100% deterministic!
      const rs = fs.createReadStream(archiveFilePath, {
        start,
        end,
        highWaterMark: 4 * 1024 * 1024
      });
      rs.on('data', (chunk) => {
        rs.pause();
        const ok = res.write(chunk);
        const resumeLater = () => {
          setTimeout(() => {
            if (!res.destroyed) {
              rs.resume();
            }
          }, 8);
        };
        if (!ok) {
          res.once('drain', resumeLater);
        } else {
          resumeLater();
        }
      });
      rs.on('end', () => res.end());
      rs.on('error', () => res.destroy());
      res.on('close', () => rs.destroy());
      return;
    }

    // Initial non-Range GET: if first attempt hasn't been dropped yet, drop TCP connection at 25%!
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Length': params.archiveSizeBytes,
      ETag: etag
    });

    if (!droppedInitialAttemptDone) {
      droppedInitialAttemptDone = true;
      let sent = 0;
      const rs = fs.createReadStream(archiveFilePath, {
        start: 0,
        end: dropCutoffBytes - 1,
        highWaterMark: 1024 * 1024
      });
      rs.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        sent += buf.length;
        if (!res.write(buf)) {
          rs.pause();
          res.once('drain', () => rs.resume());
        }
      });
      rs.on('end', () => {
        metrics.firstAttemptDropped = true;
        metrics.firstAttemptSentBytes = sent;
        // Sever socket mid-body while Content-Length promised full archiveSizeBytes!
        setTimeout(() => {
          res.socket?.destroy();
        }, 50);
      });
      rs.on('error', () => res.destroy());
      return;
    }

    const rs = fs.createReadStream(archiveFilePath, { highWaterMark: 4 * 1024 * 1024 });
    rs.pipe(res);
    res.on('close', () => rs.destroy());
  };

  // Simulated cross-origin signed object-storage server (`release-assets.githubusercontent.com`)
  const cdnServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    if (
      pathname === '/cdn-blob/random-uuid-12345' &&
      reqUrl.searchParams.get('sig') === 'abc'
    ) {
      metrics.cdnManifestBlobFetches += 1;
      const archiveEntry = { ...(rawManifest.archive as Record<string, unknown>) };
      delete archiveEntry.downloadUrl;
      const githubReleaseManifest = {
        ...rawManifest,
        archive: archiveEntry
      };
      const body = JSON.stringify(githubReleaseManifest, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }

    if (
      pathname === '/cdn-blob/engine-archive-uuid-67890' &&
      reqUrl.searchParams.get('sig') === 'def'
    ) {
      serveVerifiedEngineArchive(req, res);
      return;
    }

    if (pathname.startsWith('/cdn-blob/') && pathname.endsWith('.tar.zst')) {
      metrics.forbiddenCdnSiblingRequests.push(`cdn:${req.url ?? pathname}`);
      res.writeHead(404);
      res.end('Forbidden CDN sibling archive URL');
      return;
    }

    res.writeHead(404);
    res.end('Not Found on CDN');
  });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    // 1. Tampered archive manifest & byte-corrupted stream route
    if (pathname === '/corrupt/manifest.json') {
      const corruptManifest = {
        ...rawManifest,
        archive: {
          ...(rawManifest.archive as Record<string, unknown>),
          downloadUrl: '/corrupt/gulugulu-engine-arm64.tar.zst'
        }
      };
      const body = JSON.stringify(corruptManifest, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }

    if (pathname === '/corrupt/gulugulu-engine-arm64.tar.zst') {
      metrics.corruptRequests += 1;
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': params.archiveSizeBytes,
        ETag: '"gulu-corrupted-etag"'
      });
      let offset = 0;
      const rs = fs.createReadStream(archiveFilePath, { highWaterMark: 2 * 1024 * 1024 });
      rs.on('data', (rawChunk) => {
        const chunk = Buffer.from(rawChunk as Buffer);
        // Flip bytes near start of archive while preserving exact file sizeBytes!
        if (offset === 0 && chunk.length > 64) {
          chunk[32] ^= 0xff;
          chunk[33] ^= 0xaa;
          chunk[64] ^= 0x55;
        }
        offset += chunk.length;
        if (!res.write(chunk)) {
          rs.pause();
          res.once('drain', () => rs.resume());
        }
      });
      rs.on('end', () => res.end());
      rs.on('error', () => res.destroy());
      res.on('close', () => rs.destroy());
      return;
    }

    // 2. Authentic GitHub Releases cross-origin / signed-blob 302 redirect simulation:
    //    /releases/latest/download/manifest.json -> 302 -> <cdnBaseUrl>/cdn-blob/random-uuid-12345?sig=abc
    if (pathname === '/releases/latest/download/manifest.json') {
      metrics.manifestRedirect302Count += 1;
      metrics.redirectsFollowed += 1;
      res.writeHead(302, {
        Location: `${cdnBaseUrl}/cdn-blob/random-uuid-12345?sig=abc`
      });
      res.end();
      return;
    }

    //    /releases/latest/download/gulugulu-engine-arm64.tar.zst -> 302 -> <cdnBaseUrl>/cdn-blob/engine-archive-uuid-67890?sig=def
    if (pathname === `/releases/latest/download/${params.archiveFilename}`) {
      metrics.releaseArchiveRequests += 1;
      metrics.redirectsFollowed += 1;
      if (typeof req.headers.range === 'string' && req.headers.range.startsWith('bytes=')) {
        metrics.releaseArchiveRangeHeaders.push(req.headers.range);
      }
      res.writeHead(302, {
        Location: `${cdnBaseUrl}/cdn-blob/engine-archive-uuid-67890?sig=def`
      });
      res.end();
      return;
    }

    if (pathname.startsWith('/cdn-blob/') && pathname.endsWith('.tar.zst')) {
      metrics.forbiddenCdnSiblingRequests.push(`release:${req.url ?? pathname}`);
      res.writeHead(404);
      res.end('Forbidden CDN sibling archive URL');
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise<void>((resolve, reject) => {
    cdnServer.once('error', reject);
    cdnServer.listen(0, '127.0.0.1', () => resolve());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const cdnAddr = cdnServer.address();
  const addr = server.address();
  if (!addr || typeof addr === 'string' || !cdnAddr || typeof cdnAddr === 'string') {
    throw new Error('Failed binding local HTTP test servers');
  }
  cdnBaseUrl = `http://127.0.0.1:${cdnAddr.port}`;

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    cdnBaseUrl,
    metrics,
    close: () =>
      Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) => cdnServer.close(() => resolve()))
      ]).then(() => {})
  };
}

export async function runStep41Verification(
  ctx: Step41VerificationContext
): Promise<Step41VerificationReport> {
  const errors: string[] = [];
  const liveMode = Boolean(
    process.argv.includes('--live') &&
      process.env.CAGE_A_PROXY?.trim() &&
      process.env.CAGE_B_PROXY?.trim()
  );
  const pathEnv = process.env.PATH ?? '';

  // Verify Homebrew zstd is genuinely absent under stripped PATH=/usr/bin:/bin
  let externalZstdAbsentInPath = true;
  for (const dir of pathEnv.split(':').filter(Boolean)) {
    if (fs.existsSync(path.join(dir, 'zstd'))) {
      externalZstdAbsentInPath = false;
    }
  }
  if (pathEnv !== '/usr/bin:/bin') {
    errors.push(
      `Expected stripped PATH='/usr/bin:/bin' for zero-Homebrew verification, got '${pathEnv}'`
    );
  }
  if (!externalZstdAbsentInPath) {
    errors.push(`Unexpected external 'zstd' binary found in PATH='${pathEnv}'`);
  }

  const report: Step41VerificationReport = {
    ok: false,
    phase: ctx.phase,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    processPathEnv: pathEnv,
    externalZstdAbsentInPath,
    nodeVersion: process.versions.node,
    electronVersion: process.versions.electron,
    errors
  };

  try {
    if (ctx.phase === 'pass2') {
      await runPass2ColdRestartAssertions(ctx, report, errors);
    } else if (ctx.phase === 'pool-chain') {
      await runPoolChainOnboardingAssertions(ctx, report, errors);
    } else if (ctx.phase === 'legacy-upgrade') {
      await runLegacyUpgradeFastReturnAssertions(ctx, report, errors);
    } else {
      await runPass1FullOnboardingAssertions(ctx, report, errors, liveMode);
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
  }

  report.ok = errors.length === 0;
  if (ctx.outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(ctx.outputPath)), {
      recursive: true,
      mode: 0o700
    });
    fs.writeFileSync(path.resolve(ctx.outputPath), JSON.stringify(report, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
  }
  return report;
}

async function runPass1FullOnboardingAssertions(
  ctx: Step41VerificationContext,
  report: Step41VerificationReport,
  errors: string[],
  liveMode: boolean
): Promise<void> {
  const { mainWindow, onboardingService, repoRoot, userDataDir } = ctx;
  const sourceEngineDir = path.join(repoRoot, '.build', 'engine');
  const sourceManifestPath = path.join(sourceEngineDir, 'manifest.json');
  const rawManifestText = fs.readFileSync(sourceManifestPath, 'utf8');
  const sourceManifest = parseEngineManifest(rawManifestText);

  // ===========================================================================
  // 1. Fresh Beginner First-Boot Assertions (Zero Engine, Zero Daemon, Zero WebView)
  // ===========================================================================
  const initialSnap = onboardingService.getStateSnapshot();
  const onboardingActiveOnBoot = initialSnap.onboardingActive === true;
  const engineInstalledOnBoot = initialSnap.engineInstalled;
  const daemonNotStartedBeforeOnboarding = ctx.getEngineClient() === null;
  const webViewNotMountedDuringOnboarding =
    ctx.getBrowserManager() === null && mainWindow.contentView.children.length === 0;

  if (!onboardingActiveOnBoot) {
    errors.push('Expected onboardingActive === true on fresh install startup');
  }
  if (engineInstalledOnBoot !== false) {
    errors.push('Expected engineInstalled === false on fresh install startup');
  }
  if (!daemonNotStartedBeforeOnboarding) {
    errors.push('Expected gulugulu-engine-host NOT to be started before Onboarding engine deploy');
  }
  if (!webViewNotMountedDuringOnboarding) {
    errors.push('Expected zero WebContentsView mounted during Onboarding');
  }

  const domBootProbe = await waitForDomCondition<{
    wizardExists: boolean;
    engineStageExists: boolean;
    workbenchSidebarExists: boolean;
    checkCount: number;
    allChecksGreen: boolean;
    virtText: string;
  }>(
    mainWindow,
    `(() => {
      const wizard = document.querySelector('[data-testid="onboarding-wizard"]');
      const stage = document.querySelector('[data-testid="onboarding-engine-stage"]');
      const sidebar = document.querySelector('[data-testid="workbench-sidebar"]');
      const cards = Array.from(document.querySelectorAll('[data-testid^="env-check-"]'));
      const virt = document.querySelector('[data-testid="env-check-builtin-virtualization"]');
      return {
        wizardExists: Boolean(wizard),
        engineStageExists: Boolean(stage),
        workbenchSidebarExists: Boolean(sidebar),
        checkCount: cards.length,
        allChecksGreen: cards.length === 4 && cards.every((el) => el.getAttribute('data-check-ok') === 'true'),
        virtText: virt ? virt.textContent || '' : ''
      };
    })()`,
    (v) => v.wizardExists && v.engineStageExists && v.checkCount === 4
  );

  const zeroDepCopyDisplayed =
    domBootProbe.virtText.includes('已内置苹果原生虚拟化引擎') &&
    domBootProbe.virtText.includes('无需安装 Docker');

  if (!domBootProbe.allChecksGreen || !initialSnap.environmentCheck.allPassed) {
    errors.push(
      `Expected all 4 hardware/environment checks green, got ${JSON.stringify(initialSnap.environmentCheck)}`
    );
  }
  if (!zeroDepCopyDisplayed) {
    errors.push(`Zero-dependency beginner copy missing from UI: '${domBootProbe.virtText}'`);
  }
  if (domBootProbe.workbenchSidebarExists) {
    errors.push('Main workbench sidebar should NOT render while Onboarding Wizard is active');
  }

  const server = await startControlledEngineHttpServer({
    sourceEngineDir,
    archiveFilename: sourceManifest.archive.filename,
    archiveSizeBytes: sourceManifest.archive.sizeBytes,
    rawManifestText
  });

  const observedPhases: OnboardingPhase[] = [];
  const progressLog: OnboardingProgressPayload[] = [];
  const origWinSend = mainWindow.webContents.send.bind(mainWindow.webContents);
  (mainWindow.webContents as unknown as { send: (...args: unknown[]) => void }).send = (
    channel: unknown,
    ...args: unknown[]
  ) => {
    if (channel === 'onboarding:progress' && args[0]) {
      const p = args[0] as OnboardingProgressPayload;
      progressLog.push(p);
      if (observedPhases[observedPhases.length - 1] !== p.phase) {
        observedPhases.push(p.phase);
      }
    }
    return (origWinSend as (...a: unknown[]) => unknown)(channel, ...args);
  };

  try {
    // =========================================================================
    // 2. Tampered Archive SHA-256 Anti-Tamper Interception Assertion
    // =========================================================================
    const corruptUrl = `${server.baseUrl}/corrupt/manifest.json`;
    const corruptSnap = await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.onboardingStartDownload(${JSON.stringify({ manifestUrl: corruptUrl })})`,
      true
    );

    const expectedPartPath = path.join(
      onboardingService.stagingDir,
      `${sourceManifest.archive.filename}.part`
    );
    const expectedPartMetaPath = `${expectedPartPath}.json`;

    const interceptedSha256Mismatch =
      corruptSnap.progress.phase === 'error' &&
      corruptSnap.progress.errorCode === 'ARCHIVE_SHA256_MISMATCH';
    const corruptPartFileCleaned = !fs.existsSync(expectedPartPath);
    const corruptPartMetaCleaned = !fs.existsSync(expectedPartMetaPath);
    const userDataEngineRemainedAbsent = !fs.existsSync(onboardingService.userDataEngineDir);
    const daemonStillNotStarted = ctx.getEngineClient() === null;

    const errorBannerDom = await waitForDomCondition<{
      hasErrorBanner: boolean;
      hasRetryBtn: boolean;
      bannerText: string;
    }>(
      mainWindow,
      `(() => {
        const b = document.querySelector('[data-testid="onboarding-error-banner"]');
        const r = document.querySelector('[data-testid="onboarding-retry-download-btn"]');
        return {
          hasErrorBanner: Boolean(b),
          hasRetryBtn: Boolean(r),
          bannerText: b ? b.textContent || '' : ''
        };
      })()`,
      (v) => v.hasErrorBanner && v.hasRetryBtn
    );

    if (!interceptedSha256Mismatch) {
      errors.push(
        `Tampered archive was NOT intercepted with ARCHIVE_SHA256_MISMATCH: ${JSON.stringify(corruptSnap.progress)}`
      );
    }
    if (!corruptPartFileCleaned || !corruptPartMetaCleaned) {
      errors.push('Tampered .part / .part.json files were not automatically cleaned up');
    }
    if (!userDataEngineRemainedAbsent) {
      errors.push('<userData>/engine/ must NOT exist after tampered archive interception');
    }
    if (!daemonStillNotStarted) {
      errors.push('gulugulu-engine-host must NOT start after tampered archive interception');
    }

    // =========================================================================
    // 3. GitHub Releases Cross-Origin 302 Signed-Blob Redirect + HTTP Range (206)
    //    Resume (Server 25% Disconnect + User Pause/Resume) + Zero-Dep Zstd/Tar
    //    Extraction + 4/4 SHA-256 + Headless VM Boot
    // =========================================================================
    observedPhases.length = 0;
    const goodRedirectManifestUrl = `${server.baseUrl}/releases/latest/download/manifest.json`;
    const tDeployStart = performance.now();

    // Attempt #1: Server sends first 25% (~60.8 MB) and abruptly severs TCP connection
    const interruptedSnap = await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.onboardingStartDownload(${JSON.stringify({
        manifestUrl: goodRedirectManifestUrl
      })})`,
      true
    );

    const partExistsAfterDrop = fs.existsSync(expectedPartPath);
    const partPreservedAfterDisconnectBytes = partExistsAfterDrop
      ? fs.statSync(expectedPartPath).size
      : 0;

    if (
      interruptedSnap.progress.phase !== 'error' ||
      !interruptedSnap.progress.canResume ||
      partPreservedAfterDisconnectBytes <= 0 ||
      partPreservedAfterDisconnectBytes > server.metrics.firstAttemptSentBytes ||
      partPreservedAfterDisconnectBytes !== interruptedSnap.progress.downloadedBytes
    ) {
      errors.push(
        `Expected resumable partial .part after 25% disconnect (sent=${server.metrics.firstAttemptSentBytes}, disk=${partPreservedAfterDisconnectBytes}, progress=${JSON.stringify(interruptedSnap.progress)})`
      );
    }

    // Assert UI displays "继续下载（断点续传）" button
    await waitForDomCondition<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="onboarding-resume-download-btn"]'))`,
      (ok) => ok === true
    );

    // Attempt #2: Click real UI "继续下载（断点续传）" button -> Click real UI "暂停下载" at >= 55% -> Click "继续下载" to 100%!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="onboarding-resume-download-btn"]')?.click(); true;`,
      true
    );

    let userPausedAtBytes = 0;
    const pauseThresholdBytes = Math.floor(sourceManifest.archive.sizeBytes * 0.52);
    const pauseDeadline = Date.now() + 20000;
    let pauseClicked = false;
    while (Date.now() < pauseDeadline) {
      const cur = onboardingService.getStateSnapshot().progress;
      if (cur.phase === 'downloading' && cur.downloadedBytes >= pauseThresholdBytes) {
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="onboarding-pause-download-btn"]')?.click(); true;`,
          true
        );
        pauseClicked = true;
        break;
      }
      if (cur.phase === 'ready' || cur.phase === 'error') {
        break;
      }
      await sleep(10);
    }

    if (!pauseClicked) {
      errors.push('Failed to trigger mid-stream UI Pause button during resumed download');
    } else {
      await waitForDomCondition<boolean>(
        mainWindow,
        `Boolean(document.querySelector('[data-testid="onboarding-resume-download-btn"]'))`,
        (ok) => ok === true,
        10000
      );
      const afterPauseSnap = onboardingService.getStateSnapshot();
      if (afterPauseSnap.progress.phase !== 'paused') {
        errors.push(
          `Expected phase='paused' after clicking Pause button, got '${afterPauseSnap.progress.phase}'`
        );
      }
      userPausedAtBytes = fs.existsSync(expectedPartPath)
        ? fs.statSync(expectedPartPath).size
        : 0;
      if (userPausedAtBytes <= partPreservedAfterDisconnectBytes) {
        errors.push(
          `Expected paused .part (${userPausedAtBytes}) > initial 25% disconnect (${partPreservedAfterDisconnectBytes})`
        );
      }

      // Click real UI "继续下载（断点续传）" button again to complete remaining bytes via 2nd HTTP 206 Range!
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="onboarding-resume-download-btn"]')?.click(); true;`,
        true
      );
    }

    // Wait for pipeline to complete extraction, 4/4 SHA-256 verification, and seamless VM boot!
    const readyDeadline = Date.now() + 60000;
    while (Date.now() < readyDeadline) {
      const curSnap = onboardingService.getStateSnapshot();
      if (curSnap.engineInstalled && curSnap.progress.phase === 'ready') {
        break;
      }
      if (curSnap.progress.phase === 'error') {
        break;
      }
      await sleep(30);
    }
    const finalInstallSnap = onboardingService.getStateSnapshot();

    const totalDeployAndVmBootElapsedMs = Math.round(performance.now() - tDeployStart);
    const downloadAndResumeElapsedMs = totalDeployAndVmBootElapsedMs;

    if (finalInstallSnap.progress.phase !== 'ready' || !finalInstallSnap.engineInstalled) {
      errors.push(
        `Expected Onboarding install to reach phase='ready' & engineInstalled=true, got ${JSON.stringify(finalInstallSnap.progress)}`
      );
    }

    if (
      server.metrics.manifestRedirect302Count < 1 ||
      server.metrics.cdnManifestBlobFetches < 1
    ) {
      errors.push(
        `Expected /releases/latest/download/manifest.json -> 302 -> /cdn-blob/random-uuid-12345?sig=abc redirect flow, got manifest302=${server.metrics.manifestRedirect302Count}, cdnBlobFetches=${server.metrics.cdnManifestBlobFetches}`
      );
    }

    if (server.metrics.forbiddenCdnSiblingRequests.length > 0) {
      errors.push(
        `Regression: Downloader erroneously requested sibling archive on CDN blob path: ${JSON.stringify(server.metrics.forbiddenCdnSiblingRequests)}`
      );
    }

    if (
      server.metrics.releaseArchiveRequests < 3 ||
      server.metrics.releaseArchiveRangeHeaders.length < 2 ||
      server.metrics.returned206Count < 2 ||
      server.metrics.observedRangeHeaders.length < 2 ||
      !server.metrics.releaseArchiveRangeHeaders[0].startsWith(
        `bytes=${partPreservedAfterDisconnectBytes}-`
      ) ||
      !server.metrics.releaseArchiveRangeHeaders[1].startsWith(
        `bytes=${userPausedAtBytes}-`
      ) ||
      !server.metrics.observedRangeHeaders[0].startsWith(
        `bytes=${partPreservedAfterDisconnectBytes}-`
      ) ||
      !server.metrics.observedRangeHeaders[1].startsWith(`bytes=${userPausedAtBytes}-`)
    ) {
      errors.push(
        `Expected 2 HTTP Range 206 resumes routed via /releases/latest/download/${sourceManifest.archive.filename} (from ${partPreservedAfterDisconnectBytes} and ${userPausedAtBytes}), got releaseRangeHeaders=${JSON.stringify(server.metrics.releaseArchiveRangeHeaders)}, cdnRangeHeaders=${JSON.stringify(server.metrics.observedRangeHeaders)}, 206count=${server.metrics.returned206Count}`
      );
    }

    const stagingCleanedAfterInstall = !fs.existsSync(onboardingService.stagingDir);
    if (!stagingCleanedAfterInstall) {
      errors.push(
        `Expected staging directory ${onboardingService.stagingDir} to be cleaned after atomic deploy`
      );
    }

    // Re-verify all 3 deployed artifacts + manifest in <userData>/engine/ match sourceManifest 100%
    const deployedVerify = await verifyEngineDirectoryIntegrity(
      onboardingService.userDataEngineDir
    );
    const allFourSha256Verified =
      deployedVerify.ok &&
      deployedVerify.manifest?.archive.sha256 === sourceManifest.archive.sha256 &&
      deployedVerify.manifest?.artifacts.vmlinuz.sha256 ===
        sourceManifest.artifacts.vmlinuz.sha256 &&
      deployedVerify.manifest?.artifacts.initrd.sha256 ===
        sourceManifest.artifacts.initrd.sha256 &&
      deployedVerify.manifest?.artifacts.rootfs.sha256 ===
        sourceManifest.artifacts.rootfs.sha256;

    if (!allFourSha256Verified) {
      errors.push(
        `Deployed <userData>/engine/ failed 4/4 SHA-256 match: ${deployedVerify.error ?? 'digest mismatch'}`
      );
    }

    // Verify gulugulu-engine-host auto-started pointing to <userData>/engine/ and booted headless VM!
    const liveClient = ctx.getEngineClient();
    let daemonStartedPointingToUserDataEngine = false;
    let headlessVmColdBootedWithoutRestart = false;
    let vmColdBootSeconds: number | null = null;

    if (!liveClient) {
      errors.push('gulugulu-engine-host was NOT auto-started after engine installation');
    } else {
      const engineStatus = await liveClient.getStatus(true);
      daemonStartedPointingToUserDataEngine =
        fs.realpathSync(engineStatus.engine_dir) ===
        fs.realpathSync(onboardingService.userDataEngineDir);
      headlessVmColdBootedWithoutRestart = engineStatus.vm_running === true;
      vmColdBootSeconds = engineStatus.cold_boot_seconds ?? null;

      if (!daemonStartedPointingToUserDataEngine) {
        errors.push(
          `Expected daemon engine_dir=${onboardingService.userDataEngineDir}, got ${engineStatus.engine_dir}`
        );
      }
      if (!headlessVmColdBootedWithoutRestart) {
        errors.push(
          `Expected headless micro-VM running immediately after Onboarding deploy, got vm_state=${engineStatus.vm_state}`
        );
      }
    }

    // WebContentsView must STILL remain unmounted while user is on Onboarding Step 2!
    const webViewStillUnmountedOnStep2 = mainWindow.contentView.children.length === 0;
    if (!webViewStillUnmountedOnStep2) {
      errors.push('WebContentsView must NOT mount before Onboarding Step 2 completes');
    }

    // Tar-Slip / Absolute Path / Symlink Security Redline Checks
    const secTmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-tarslip-'));
    let tarSlipTraversalBlocked = false;
    let tarAbsolutePathBlocked = false;
    let tarSymlinkBlocked = false;
    try {
      const slipArchive = path.join(secTmpRoot, 'slip.tar.zst');
      fs.writeFileSync(
        slipArchive,
        buildCraftedTarZstBuffer({ name: '../escaped-slip.txt', typeflagChar: '0' })
      );
      try {
        await extractEngineTarZstZeroDep({
          archivePath: slipArchive,
          destDir: path.join(secTmpRoot, 'out1'),
          allowedFilenames: ['vmlinuz', 'escaped-slip.txt']
        });
      } catch (e) {
        tarSlipTraversalBlocked =
          String(e).includes('TAR_SECURITY_VIOLATION') &&
          !fs.existsSync(path.join(secTmpRoot, 'escaped-slip.txt'));
      }

      const absArchive = path.join(secTmpRoot, 'abs.tar.zst');
      const absTarget = path.join(secTmpRoot, 'abs-victim.txt');
      fs.writeFileSync(
        absArchive,
        buildCraftedTarZstBuffer({ name: absTarget, typeflagChar: '0' })
      );
      try {
        await extractEngineTarZstZeroDep({
          archivePath: absArchive,
          destDir: path.join(secTmpRoot, 'out2'),
          allowedFilenames: ['vmlinuz', path.basename(absTarget)]
        });
      } catch (e) {
        tarAbsolutePathBlocked =
          String(e).includes('TAR_SECURITY_VIOLATION') && !fs.existsSync(absTarget);
      }

      const symArchive = path.join(secTmpRoot, 'sym.tar.zst');
      fs.writeFileSync(
        symArchive,
        buildCraftedTarZstBuffer({
          name: 'vmlinuz',
          typeflagChar: '2',
          linkname: '/etc/passwd'
        })
      );
      try {
        await extractEngineTarZstZeroDep({
          archivePath: symArchive,
          destDir: path.join(secTmpRoot, 'out3'),
          allowedFilenames: ['vmlinuz']
        });
      } catch (e) {
        tarSymlinkBlocked = String(e).includes('TAR_SECURITY_VIOLATION');
      }
    } finally {
      fs.rmSync(secTmpRoot, { recursive: true, force: true });
    }

    if (!tarSlipTraversalBlocked || !tarAbsolutePathBlocked || !tarSymlinkBlocked) {
      errors.push(
        `Tar security guard failed (traversal=${tarSlipTraversalBlocked}, abs=${tarAbsolutePathBlocked}, symlink=${tarSymlinkBlocked})`
      );
    }

    // =========================================================================
    // 4. Offline Package Import Assertion (Clean Isolated Directory)
    // =========================================================================
    const offlineTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-offline-4.1-'));
    let tamperedOfflineArchiveBlocked = false;
    let cleanOfflineArchiveDeployed4of4Sha256 = false;
    let offlineImportElapsedMs = 0;
    try {
      const offlineUserData = path.join(offlineTmpDir, 'userdata');
      fs.mkdirSync(offlineUserData, { recursive: true, mode: 0o700 });

      const offlineService = new EngineOnboardingService({
        userDataDir: offlineUserData,
        repoRoot,
        engineHostBinaryPath: initialSnap.environmentCheck.engineHostBinaryPath,
        simulateFreshInstall: true
      });
      await offlineService.initializeAndResolveEngine();

      // 4a. Verify tampered offline archive is blocked
      const fakeOfflineArchive = path.join(offlineTmpDir, 'fake.tar.zst');
      fs.writeFileSync(fakeOfflineArchive, Buffer.from('corrupted-offline-zst-bytes'));
      const badImportSnap = await offlineService.importOfflineEngine({
        archivePath: fakeOfflineArchive,
        manifestPath: sourceManifestPath
      });
      tamperedOfflineArchiveBlocked =
        badImportSnap.progress.phase === 'error' &&
        !badImportSnap.engineInstalled &&
        !fs.existsSync(offlineService.userDataEngineDir);

      // 4b. Verify real local .tar.zst + manifest.json offline import under stripped PATH=/usr/bin:/bin
      const tOff0 = performance.now();
      const goodImportSnap = await offlineService.importOfflineEngine({
        archivePath: path.join(sourceEngineDir, sourceManifest.archive.filename),
        manifestPath: sourceManifestPath
      });
      offlineImportElapsedMs = Math.round(performance.now() - tOff0);

      const offVerify = await verifyEngineDirectoryIntegrity(
        offlineService.userDataEngineDir
      );
      cleanOfflineArchiveDeployed4of4Sha256 =
        goodImportSnap.engineInstalled &&
        goodImportSnap.progress.phase === 'ready' &&
        goodImportSnap.engineSource === 'offline-archive' &&
        !fs.existsSync(offlineService.stagingDir) &&
        offVerify.ok;
    } finally {
      // Immediately clean up 2.0 GB temporary offline rootfs to keep disk tidy
      fs.rmSync(offlineTmpDir, { recursive: true, force: true });
    }

    if (!tamperedOfflineArchiveBlocked || !cleanOfflineArchiveDeployed4of4Sha256) {
      errors.push(
        `Offline import verification failed (tamperedBlocked=${tamperedOfflineArchiveBlocked}, cleanDeployed=${cleanOfflineArchiveDeployed4of4Sha256})`
      );
    }

    // =========================================================================
    // 5. Anti-Region-Drift 3 Principles Card & First Locked Cage Closed Loop
    // =========================================================================
    const step2Dom = await waitForDomCondition<{
      firstCageStage: boolean;
      cardExists: boolean;
      p1: string;
      p2: string;
      p3: string;
    }>(
      mainWindow,
      `(() => {
        const stage = document.querySelector('[data-testid="onboarding-first-cage-stage"]');
        const card = document.querySelector('[data-testid="anti-drift-principles-card"]');
        const p1 = document.querySelector('[data-testid="principle-no-mixed-login"]')?.textContent || '';
        const p2 = document.querySelector('[data-testid="principle-fixed-country"]')?.textContent || '';
        const p3 = document.querySelector('[data-testid="principle-static-isp"]')?.textContent || '';
        return {
          firstCageStage: Boolean(stage),
          cardExists: Boolean(card),
          p1,
          p2,
          p3
        };
      })()`,
      (v) => v.firstCageStage && v.cardExists
    );

    const threePrinciplesRenderedInOnboarding =
      step2Dom.p1.includes('严禁跨端混登') &&
      step2Dom.p2.includes('固定目标国家节点') &&
      step2Dom.p3.includes('优选静态住宅');

    if (!threePrinciplesRenderedInOnboarding) {
      errors.push(
        `Anti-Region-Drift 3 Principles incomplete in Onboarding Step 2: ${JSON.stringify(step2Dom)}`
      );
    }

    // P1-01 Regression Guard: Sit idle on Onboarding Step 2 for >= 1.5s and verify
    // proxyPoolList IPC count remains strictly bounded (<= 2) with 0 quiet-idle delta!
    const pass1Step2PoolIdle = await auditOnboardingStep2ProxyPoolListIdle(ctx, 1600);
    if (
      pass1Step2PoolIdle.idleDurationMs < 1500 ||
      pass1Step2PoolIdle.callsBeforeIdle < 1 ||
      pass1Step2PoolIdle.callsBeforeIdle > 2 ||
      pass1Step2PoolIdle.callsAfterIdle > 2 ||
      pass1Step2PoolIdle.idleDelta !== 0 ||
      pass1Step2PoolIdle.callsAfterParentRerender !== pass1Step2PoolIdle.callsAfterIdle
    ) {
      errors.push(
        `P1-01 regression in Pass 1 Onboarding Step 2 proxyPoolList IPC loop guard: ${JSON.stringify(
          pass1Step2PoolIdle
        )}`
      );
    }

    // Create first locked India cage right from Onboarding completion flow
    const inPreset = getRegionPreset('IN')!;
    const firstCageProxy = liveMode
      ? { proxyUrl: process.env.CAGE_A_PROXY!.trim() }
      : { protocol: 'mock' as const, host: 'in', port: 0 };

    const completeRes = await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.onboardingComplete(${JSON.stringify({
        mode: 'create-cage',
        profile: {
          name: '印度首发锁区笼',
          countryCode: 'IN',
          timezone: inPreset.defaultTimezone,
          locale: inPreset.locale,
          acceptLanguage: inPreset.acceptLanguage,
          startUrl: liveMode ? DEFAULT_NURTURE_START_URL : MOCK_INSPECT_URL,
          proxy: firstCageProxy
        }
      })})`,
      true
    );

    if (!completeRes.ok || !completeRes.activeCageId) {
      errors.push(`onboardingComplete failed: ${JSON.stringify(completeRes)}`);
    }

    const persistedStateFile = path.join(userDataDir, 'onboarding-state.json');
    const persistedDiskJson = fs.existsSync(persistedStateFile)
      ? (JSON.parse(fs.readFileSync(persistedStateFile, 'utf8')) as {
          onboardingCompleted?: boolean;
        })
      : null;
    const onboardingCompletedPersisted = persistedDiskJson?.onboardingCompleted === true;

    // Wait for renderer to transition smoothly from OnboardingWizard into main Workbench
    const workbenchDom = await waitForDomCondition<{
      wizardGone: boolean;
      sidebarVisible: boolean;
      hudText: string;
    }>(
      mainWindow,
      `(() => {
        const wizard = document.querySelector('[data-testid="onboarding-wizard"]');
        const sidebar = document.querySelector('[data-testid="workbench-sidebar"]');
        const hud = document.querySelector('[data-testid="region-lock-hud"]');
        return {
          wizardGone: !wizard,
          sidebarVisible: Boolean(sidebar),
          hudText: hud ? hud.textContent || '' : ''
        };
      })()`,
      (v) => v.wizardGone && v.sidebarVisible && v.hudText.includes('India Locked')
    );

    const manager = ctx.getBrowserManager();
    const webViewMountedAfterOnboarding =
      Boolean(manager?.getMountedView()) && mainWindow.contentView.children.length === 1;

    if (!webViewMountedAfterOnboarding) {
      errors.push('Expected first locked cage WebContentsView mounted after Onboarding completed');
    }

    // Verify re-opening Guide & Engine Info modal from workbench topbar + re-verifying engine + New Cage modal principles toggle
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="open-guide-modal-btn"]')?.click(); true;`,
      true
    );
    await waitForDomCondition<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="engine-and-guide-modal"]') && document.querySelector('[data-testid="anti-drift-principles-card"]'))`,
      (ok) => ok === true
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="reverify-engine-btn"]')?.click(); true;`,
      true
    );
    const reverifyBannerText = await waitForDomCondition<string>(
      mainWindow,
      `document.querySelector('[data-testid="engine-reverify-banner"]')?.textContent || ''`,
      (txt) => txt.includes('完整性校验 100% 通过'),
      15000
    );
    const guideModalReopenedAndEngineReverified =
      reverifyBannerText.includes('完整性校验 100% 通过');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="close-guide-modal-btn"]')?.click(); true;`,
      true
    );

    // Open New Cage modal and verify collapsible 3-principles toggle works inside profile-modal too
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="new-cage-btn"]')?.click(); true;`,
      true
    );
    await waitForDomCondition<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="modal-toggle-principles-btn"]'))`,
      (ok) => ok === true
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="modal-toggle-principles-btn"]')?.click(); true;`,
      true
    );
    const newCageModalPrinciplesExpandVerified = await waitForDomCondition<boolean>(
      mainWindow,
      `Boolean(document.querySelector('[data-testid="profile-modal"] [data-testid="anti-drift-principles-card"]'))`,
      (ok) => ok === true
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="profile-modal"] .modal-close-btn')?.click(); true;`,
      true
    );

    report.pass1 = {
      freshStart: {
        onboardingActiveOnBoot,
        engineInstalledOnBoot,
        daemonNotStartedBeforeOnboarding,
        webViewNotMountedDuringOnboarding,
        wizardRenderedInDom: domBootProbe.wizardExists && domBootProbe.engineStageExists,
        envCheckAllGreen: domBootProbe.allChecksGreen,
        zeroDepCopyDisplayed,
        availableDiskGB: initialSnap.environmentCheck.availableDiskGB
      },
      tamperedArchiveGuard: {
        interceptedSha256Mismatch,
        errorCode: corruptSnap.progress.errorCode ?? null,
        corruptPartFileCleaned,
        corruptPartMetaCleaned,
        userDataEngineRemainedAbsent,
        daemonStillNotStarted,
        errorBannerRenderedInDom: errorBannerDom.hasErrorBanner
      },
      rangeResumeAndZeroDepExtract: {
        archiveSizeBytes: sourceManifest.archive.sizeBytes,
        firstAttemptDroppedAtBytes: server.metrics.firstAttemptSentBytes,
        partPreservedAfterDisconnectBytes,
        userPausedAtBytes,
        observedRangeHeaders: server.metrics.observedRangeHeaders,
        releaseArchiveRangeHeaders: server.metrics.releaseArchiveRangeHeaders,
        releaseArchiveRequests: server.metrics.releaseArchiveRequests,
        manifestRedirect302Count: server.metrics.manifestRedirect302Count,
        cdnManifestBlobFetches: server.metrics.cdnManifestBlobFetches,
        forbiddenCdnSiblingRequests: server.metrics.forbiddenCdnSiblingRequests,
        returned206Count: server.metrics.returned206Count,
        redirectsFollowed: server.metrics.redirectsFollowed,
        observedPhases,
        downloadAndResumeElapsedMs,
        totalDeployAndVmBootElapsedMs,
        stagingCleanedAfterInstall,
        allFourSha256Verified,
        daemonStartedPointingToUserDataEngine,
        headlessVmColdBootedWithoutRestart,
        vmColdBootSeconds,
        webViewStillUnmountedOnStep2,
        tarSlipTraversalBlocked,
        tarAbsolutePathBlocked,
        tarSymlinkBlocked
      },
      offlineImport: {
        tamperedOfflineArchiveBlocked,
        cleanOfflineArchiveDeployed4of4Sha256,
        offlineImportElapsedMs
      },
      principlesAndFirstCageClosedLoop: {
        firstCageStageRendered: step2Dom.firstCageStage,
        threePrinciplesRenderedInOnboarding,
        step2IdleDurationMs: pass1Step2PoolIdle.idleDurationMs,
        proxyPoolListCallsBeforeIdle: pass1Step2PoolIdle.callsBeforeIdle,
        proxyPoolListCallsAfterIdle: pass1Step2PoolIdle.callsAfterIdle,
        proxyPoolListIdleDelta: pass1Step2PoolIdle.idleDelta,
        proxyPoolListCallsAfterParentRerender:
          pass1Step2PoolIdle.callsAfterParentRerender,
        createdCageId: completeRes.activeCageId ?? '',
        preflightPassedCountry: completeRes.preflight?.actualCountry ?? null,
        onboardingCompletedPersisted,
        enteredWorkbenchWithoutRestart:
          workbenchDom.wizardGone && workbenchDom.sidebarVisible,
        webViewMountedAfterOnboarding,
        guideModalReopenedAndEngineReverified,
        newCageModalPrinciplesExpandVerified
      }
    };
  } finally {
    (mainWindow.webContents as unknown as { send: typeof origWinSend }).send = origWinSend;
    await server.close();
  }
}

async function runPass2ColdRestartAssertions(
  ctx: Step41VerificationContext,
  report: Step41VerificationReport,
  errors: string[]
): Promise<void> {
  const t0 = performance.now();
  const { mainWindow, onboardingService, userDataDir } = ctx;
  const obSnap = onboardingService.getStateSnapshot();
  const expectedEngineDir = path.join(userDataDir, 'engine');

  const activeEngineDirMatchesUserData =
    Boolean(obSnap.activeEngineDir) &&
    fs.existsSync(expectedEngineDir) &&
    fs.realpathSync(obSnap.activeEngineDir!) === fs.realpathSync(expectedEngineDir);

  const domState = await waitForDomCondition<{
    wizardPresent: boolean;
    sidebarPresent: boolean;
    hudText: string;
    cageCardTexts: string;
  }>(
    mainWindow,
    `(() => {
      const wizard = document.querySelector('[data-testid="onboarding-wizard"]');
      const sidebar = document.querySelector('[data-testid="workbench-sidebar"]');
      const hud = document.querySelector('[data-testid="region-lock-hud"]');
      return {
        wizardPresent: Boolean(wizard),
        sidebarPresent: Boolean(sidebar),
        hudText: hud ? hud.textContent || '' : '',
        cageCardTexts: sidebar ? sidebar.textContent || '' : ''
      };
    })()`,
    (v) => !v.wizardPresent && v.sidebarPresent && v.hudText.includes('India Locked')
  );

  const client = ctx.getEngineClient();
  const manager = ctx.getBrowserManager();
  let daemonRunningOnUserDataEngine = false;
  let headlessVmRunning = false;

  if (client) {
    const st = await client.getStatus(true);
    daemonRunningOnUserDataEngine =
      fs.realpathSync(st.engine_dir) === fs.realpathSync(expectedEngineDir);
    headlessVmRunning = st.vm_running === true;
  }

  const skippedOnboardingOnColdRestart =
    !obSnap.onboardingActive &&
    obSnap.onboardingCompleted &&
    !domState.wizardPresent &&
    domState.sidebarPresent;

  const persistedFirstCageRestoredAndMounted =
    domState.cageCardTexts.includes('印度首发锁区笼') &&
    Boolean(manager?.getMountedView()) &&
    mainWindow.contentView.children.length === 1;

  if (!skippedOnboardingOnColdRestart) {
    errors.push(
      `Pass 2 failed to skip Onboarding on cold restart: ${JSON.stringify({ obSnap, domState })}`
    );
  }
  if (obSnap.engineSource !== 'userdata-engine' || !activeEngineDirMatchesUserData) {
    errors.push(
      `Pass 2 expected engineSource='userdata-engine' at ${expectedEngineDir}, got ${obSnap.engineSource} at ${obSnap.activeEngineDir}`
    );
  }
  if (!daemonRunningOnUserDataEngine || !headlessVmRunning) {
    errors.push(
      `Pass 2 expected daemon & headless VM running on <userData>/engine (daemonMatch=${daemonRunningOnUserDataEngine}, vmRunning=${headlessVmRunning})`
    );
  }
  if (!persistedFirstCageRestoredAndMounted) {
    errors.push(
      'Pass 2 expected persisted first cage (印度首发锁区笼) restored and WebContentsView mounted'
    );
  }

  report.pass2 = {
    skippedOnboardingOnColdRestart,
    onboardingActive: obSnap.onboardingActive,
    onboardingCompleted: obSnap.onboardingCompleted,
    engineSource: obSnap.engineSource,
    activeEngineDirMatchesUserData,
    daemonRunningOnUserDataEngine,
    headlessVmRunning,
    persistedFirstCageRestoredAndMounted,
    coldRestartReadyCheckMs: Math.round(performance.now() - t0)
  };
}

// =============================================================================
// Loopback SOCKS5 Relay & Exit Responders for Offline Onboarding Pool/Chain E2E
// =============================================================================

function parseSocks5ConnectReq(
  buf: Buffer
): { cmd: number; atyp: number; host: string; port: number; consumed: number } | 'need_more' | null {
  if (buf.length < 4) return 'need_more';
  if (buf[0] !== 0x05) return null;
  const cmd = buf[1];
  const atyp = buf[3];
  if (atyp === 0x01) {
    if (buf.length < 10) return 'need_more';
    const host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
    const port = (buf[8] << 8) | buf[9];
    return { cmd, atyp, host, port, consumed: 10 };
  }
  if (atyp === 0x03) {
    if (buf.length < 5) return 'need_more';
    const len = buf[4];
    const total = 5 + len + 2;
    if (buf.length < total) return 'need_more';
    const host = buf.subarray(5, 5 + len).toString('utf8');
    const port = (buf[5 + len] << 8) | buf[6 + len];
    return { cmd, atyp, host, port, consumed: total };
  }
  if (atyp === 0x04) {
    if (buf.length < 22) return 'need_more';
    const parts: string[] = [];
    for (let i = 0; i < 16; i += 2) {
      parts.push(((buf[4 + i] << 8) | buf[5 + i]).toString(16));
    }
    const port = (buf[20] << 8) | buf[21];
    return { cmd, atyp, host: parts.join(':'), port, consumed: 22 };
  }
  return null;
}

interface LoopbackMockIdentity {
  country: string;
  city: string;
  timezone: string;
  ip: string;
  asn: string;
  org: string;
  dnsPop: string;
  resolvedTargetIPv4: string;
  username?: string;
  password?: string;
}

function buildMockDnsReply(query: Buffer, identity: LoopbackMockIdentity): Buffer {
  if (query.length < 16) {
    return Buffer.from([0, 0, 0x81, 0x81, 0, 0, 0, 0, 0, 0, 0, 0]);
  }
  const tx0 = query[0];
  const tx1 = query[1];
  let idx = 12;
  while (idx < query.length) {
    const ln = query[idx];
    if (ln === 0) {
      idx += 1;
      break;
    }
    if ((ln & 0xc0) === 0xc0) {
      idx += 2;
      break;
    }
    idx += 1 + ln;
  }
  const qEnd = idx + 4;
  if (qEnd > query.length) {
    return Buffer.from([tx0, tx1, 0x81, 0x81, 0, 0, 0, 0, 0, 0, 0, 0]);
  }
  const qtype = (query[qEnd - 4] << 8) | query[qEnd - 3];
  const question = query.subarray(12, qEnd);

  let answer = Buffer.alloc(0);
  let anCount = 0;
  if (qtype === 1) {
    const octets = identity.resolvedTargetIPv4.split('.').map((x) => Number(x));
    anCount = 1;
    answer = Buffer.from([
      0xc0, 0x0c, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3c, 0x00, 0x04,
      octets[0], octets[1], octets[2], octets[3]
    ]);
  } else if (qtype === 16) {
    const txt = Buffer.from(`dns_pop=${identity.dnsPop};country=${identity.country}`, 'utf8');
    anCount = 1;
    const rdataLen = 1 + txt.length;
    answer = Buffer.concat([
      Buffer.from([
        0xc0, 0x0c, 0x00, 0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3c,
        (rdataLen >> 8) & 0xff, rdataLen & 0xff, txt.length
      ]),
      txt
    ]);
  }

  const header = Buffer.from([
    tx0, tx1, 0x81, 0x80, 0x00, 0x01,
    (anCount >> 8) & 0xff, anCount & 0xff,
    0x00, 0x00, 0x00, 0x00
  ]);
  return Buffer.concat([header, question, answer]);
}

class Step41MockRelayServer {
  private server: net.Server | null = null;
  public boundPort = 0;
  public authenticatedTunnels = 0;
  public readonly outboundLocalPorts = new Set<number>();
  private readonly activeSockets = new Set<net.Socket>();

  constructor(
    private readonly username: string,
    private readonly password: string
  ) {}

  public async start(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer((client) => {
        this.activeSockets.add(client);
        client.setNoDelay(true);
        client.on('close', () => this.activeSockets.delete(client));
        client.on('error', () => {});
        this.handleClient(client);
      });
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed binding Step41MockRelayServer'));
          return;
        }
        this.server = srv;
        this.boundPort = addr.port;
        resolve(this.boundPort);
      });
    });
  }

  public async stop(): Promise<void> {
    for (const sock of [...this.activeSockets]) {
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
    }
    this.activeSockets.clear();
    const srv = this.server;
    this.server = null;
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }

  private handleClient(client: net.Socket): void {
    let stage: 'greeting' | 'auth' | 'connect' | 'piping' = 'greeting';
    let buf = Buffer.alloc(0);

    const onData = (chunk: Buffer) => {
      if (stage === 'piping') return;
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        if (stage === 'greeting') {
          if (buf.length < 2) return;
          if (buf[0] !== 0x05) {
            client.destroy();
            return;
          }
          const nMethods = buf[1];
          if (buf.length < 2 + nMethods) return;
          const methods = buf.subarray(2, 2 + nMethods);
          buf = buf.subarray(2 + nMethods);
          if (this.username) {
            if (!methods.includes(0x02)) {
              client.end(Buffer.from([0x05, 0xff]));
              return;
            }
            client.write(Buffer.from([0x05, 0x02]));
            stage = 'auth';
          } else {
            client.write(Buffer.from([0x05, 0x00]));
            stage = 'connect';
          }
          continue;
        }
        if (stage === 'auth') {
          if (buf.length < 2) return;
          const uLen = buf[1];
          if (buf.length < 2 + uLen + 1) return;
          const pLen = buf[2 + uLen];
          const total = 2 + uLen + 1 + pLen;
          if (buf.length < total) return;
          const u = buf.subarray(2, 2 + uLen).toString('utf8');
          const p = buf.subarray(3 + uLen, total).toString('utf8');
          buf = buf.subarray(total);
          if (u !== this.username || p !== this.password) {
            client.end(Buffer.from([0x01, 0x01]));
            return;
          }
          client.write(Buffer.from([0x01, 0x00]));
          stage = 'connect';
          continue;
        }
        if (stage === 'connect') {
          const parsed = parseSocks5ConnectReq(buf);
          if (parsed === 'need_more') return;
          if (!parsed || parsed.cmd !== 0x01) {
            client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }
          buf = buf.subarray(parsed.consumed);
          const pending = buf;
          buf = Buffer.alloc(0);
          stage = 'piping';
          client.removeListener('data', onData);
          client.pause();

          // Forward local loopback delay test directly when mihomo speed-tests the relay node itself
          const upstream = net.createConnection({ host: parsed.host, port: parsed.port });
          this.activeSockets.add(upstream);
          upstream.setNoDelay(true);
          upstream.on('close', () => this.activeSockets.delete(upstream));
          upstream.once('connect', () => {
            if (typeof upstream.localPort === 'number') {
              this.outboundLocalPorts.add(upstream.localPort);
            }
            this.authenticatedTunnels += 1;
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            if (pending.length > 0) {
              upstream.write(pending);
            }
            client.pipe(upstream);
            upstream.pipe(client);
            client.resume();
          });
          upstream.on('error', () => {
            if (!client.destroyed) {
              client.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            }
          });
          client.on('close', () => upstream.destroy());
          return;
        }
      }
    };
    client.on('data', onData);
  }
}

class Step41MockExitServer {
  private server: net.Server | null = null;
  public boundPort = 0;
  public authenticatedSessions = 0;
  public directNonRelayConnections = 0;
  private readonly activeSockets = new Set<net.Socket>();

  constructor(
    public readonly identity: LoopbackMockIdentity,
    private readonly allowedRelayPortSets?: ReadonlyArray<ReadonlySet<number>>
  ) {}

  public async start(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer((client) => {
        this.activeSockets.add(client);
        client.setNoDelay(true);
        if (this.allowedRelayPortSets && this.allowedRelayPortSets.length > 0) {
          const remotePort = client.remotePort ?? -1;
          const allowedSets = this.allowedRelayPortSets;
          setImmediate(() => {
            const viaRelay = allowedSets.some((s) => s.has(remotePort));
            if (!viaRelay) {
              this.directNonRelayConnections += 1;
            }
          });
        }
        client.on('close', () => this.activeSockets.delete(client));
        client.on('error', () => {});
        this.handleClient(client);
      });
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed binding Step41MockExitServer'));
          return;
        }
        this.server = srv;
        this.boundPort = addr.port;
        resolve(this.boundPort);
      });
    });
  }

  public async stop(): Promise<void> {
    for (const sock of [...this.activeSockets]) {
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
    }
    this.activeSockets.clear();
    const srv = this.server;
    this.server = null;
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }

  private handleClient(client: net.Socket): void {
    let stage: 'greeting' | 'auth' | 'connect' | 'dns' | 'http' | 'forward' = 'greeting';
    let buf = Buffer.alloc(0);
    let targetHost = '';
    let targetPort = 0;

    client.on('data', (chunk: Buffer) => {
      if (stage === 'forward') return;
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        if (stage === 'greeting') {
          if (buf.length < 2) return;
          if (buf[0] !== 0x05) {
            client.destroy();
            return;
          }
          const nMethods = buf[1];
          if (buf.length < 2 + nMethods) return;
          const methods = buf.subarray(2, 2 + nMethods);
          buf = buf.subarray(2 + nMethods);
          if (this.identity.username) {
            if (!methods.includes(0x02)) {
              client.end(Buffer.from([0x05, 0xff]));
              return;
            }
            client.write(Buffer.from([0x05, 0x02]));
            stage = 'auth';
          } else {
            client.write(Buffer.from([0x05, 0x00]));
            stage = 'connect';
          }
          continue;
        }
        if (stage === 'auth') {
          if (buf.length < 2) return;
          const uLen = buf[1];
          if (buf.length < 2 + uLen + 1) return;
          const pLen = buf[2 + uLen];
          const total = 2 + uLen + 1 + pLen;
          if (buf.length < total) return;
          const u = buf.subarray(2, 2 + uLen).toString('utf8');
          const p = buf.subarray(3 + uLen, total).toString('utf8');
          buf = buf.subarray(total);
          if (u !== this.identity.username || p !== this.identity.password) {
            client.end(Buffer.from([0x01, 0x01]));
            return;
          }
          client.write(Buffer.from([0x01, 0x00]));
          stage = 'connect';
          continue;
        }
        if (stage === 'connect') {
          const parsed = parseSocks5ConnectReq(buf);
          if (parsed === 'need_more') return;
          if (!parsed || parsed.cmd !== 0x01) {
            client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }
          buf = buf.subarray(parsed.consumed);
          targetHost = parsed.host;
          targetPort = parsed.port;
          this.authenticatedSessions += 1;

          if (targetHost === '127.0.0.1' || targetHost === 'localhost') {
            const pending = buf;
            buf = Buffer.alloc(0);
            stage = 'forward';
            const localUp = net.createConnection({ host: '127.0.0.1', port: targetPort });
            this.activeSockets.add(localUp);
            localUp.on('close', () => this.activeSockets.delete(localUp));
            localUp.once('connect', () => {
              client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              if (pending.length > 0) {
                localUp.write(pending);
              }
              client.pipe(localUp);
              localUp.pipe(client);
            });
            localUp.on('error', () => {
              if (!client.destroyed) {
                client.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              }
            });
            client.on('close', () => localUp.destroy());
            return;
          }

          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          stage = targetPort === 53 ? 'dns' : 'http';
          continue;
        }
        if (stage === 'dns') {
          if (buf.length < 2) return;
          const dnsLen = (buf[0] << 8) | buf[1];
          if (buf.length < 2 + dnsLen) return;
          const query = buf.subarray(2, 2 + dnsLen);
          buf = buf.subarray(2 + dnsLen);
          const reply = buildMockDnsReply(query, this.identity);
          const prefix = Buffer.from([(reply.length >> 8) & 0xff, reply.length & 0xff]);
          client.write(Buffer.concat([prefix, reply]));
          continue;
        }
        if (stage === 'http') {
          if (buf.length === 0) return;
          const raw = buf.toString('latin1');
          const headerEnd = raw.indexOf('\r\n\r\n');
          if (headerEnd === -1) return;
          const reqLine = buf.subarray(0, headerEnd).toString('utf8').split('\r\n')[0] || '';
          const reqPath = reqLine.split(' ')[1] || '/';
          buf = Buffer.alloc(0);

          const payloadObj = {
            country: this.identity.country,
            country_code: this.identity.country,
            city: this.identity.city,
            timezone: this.identity.timezone,
            ip: this.identity.ip,
            asn: this.identity.asn,
            org: this.identity.org,
            dns_pop: this.identity.dnsPop,
            socks_target_host: targetHost
          };

          if (reqPath.startsWith('/inspect')) {
            const html = `<!doctype html><html><head><meta charset="utf-8"><title>Onboarding Chain (${this.identity.country})</title></head><body><script>window.__ONBOARDING_CHAIN_PROBE__ = Object.assign(${JSON.stringify(
              payloadObj
            )}, { browser_tz: Intl.DateTimeFormat().resolvedOptions().timeZone });</script><div>${
              this.identity.ip
            }</div></body></html>`;
            const bodyBuf = Buffer.from(html, 'utf8');
            client.end(
              `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${bodyBuf.length}\r\nConnection: close\r\n\r\n` +
                html
            );
            return;
          }

          const jsonStr = JSON.stringify(payloadObj);
          client.end(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(
              jsonStr
            )}\r\nConnection: close\r\n\r\n${jsonStr}`
          );
          return;
        }
      }
    });
  }
}

async function runPoolChainOnboardingAssertions(
  ctx: Step41VerificationContext,
  report: Step41VerificationReport,
  errors: string[]
): Promise<void> {
  const { mainWindow, onboardingService, scanner, mihomoService, repoRoot, userDataDir } = ctx;
  if (!scanner || !mihomoService) {
    throw new Error('ProxyClientScanner or ManagedMihomoService missing in Step 4.1 pool-chain phase');
  }

  process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM = '1';
  process.env.GULUGULU_MIHOMO_DISABLE_NIC_BIND = '1';
  process.env.GULUGULU_OFFLINE_PROBE_URL = 'http://whoami.cage.test/json';

  const RELAY_USER = 'ob-hk-relay';
  const RELAY_PASS = 'ob-hk-pass-1';
  const POOL_USER = 'ob-pool-exit';
  const POOL_PASS = 'ob-pool-pass-2';
  const GUARDED_USER = 'ob-guarded-exit';
  const GUARDED_PASS = 'ob-guarded-pass-3';

  const hkRelayServer = new Step41MockRelayServer(RELAY_USER, RELAY_PASS);
  const inSinglePoolServer = new Step41MockExitServer({
    country: 'IN',
    city: 'Mumbai',
    timezone: 'Asia/Kolkata',
    ip: '103.21.244.61',
    asn: 'AS45609',
    org: 'Airtel India Pool',
    dnsPop: 'BOM-Pool',
    resolvedTargetIPv4: '198.18.188.61',
    username: POOL_USER,
    password: POOL_PASS
  });
  const inGuardedChainExitServer = new Step41MockExitServer(
    {
      country: 'IN',
      city: 'Mumbai',
      timezone: 'Asia/Kolkata',
      ip: '103.21.244.79',
      asn: 'AS55836',
      org: 'Reliance Jio Residential Landing',
      dnsPop: 'BOM-Jio',
      resolvedTargetIPv4: '198.18.188.79',
      username: GUARDED_USER,
      password: GUARDED_PASS
    },
    [hkRelayServer.outboundLocalPorts]
  );

  let delay204Server: http.Server | null = null;
  let subHttpServer: http.Server | null = null;

  try {
    const hkRelayPort = await hkRelayServer.start();
    const inSinglePort = await inSinglePoolServer.start();
    const inGuardedPort = await inGuardedChainExitServer.start();

    delay204Server = http.createServer((req, res) => {
      if ((req.url ?? '').startsWith('/generate_204')) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    const delayPort = await new Promise<number>((resolve, reject) => {
      delay204Server!.once('error', reject);
      delay204Server!.listen(0, '127.0.0.1', () => {
        const addr = delay204Server!.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed binding delay204Server'));
          return;
        }
        resolve(addr.port);
      });
    });
    process.env.GULUGULU_MIHOMO_DELAY_TEST_URL = `http://127.0.0.1:${delayPort}/generate_204`;

    // 1. Deploy engine via offline directory import so we enter Onboarding Step 2 cleanly with real headless VM booted
    const sourceEngineDir = path.join(repoRoot, '.build', 'engine');
    const sourceManifestPath = path.join(sourceEngineDir, 'manifest.json');
    const importSnap = await onboardingService.importOfflineEngine({
      directoryPath: sourceEngineDir,
      manifestPath: sourceManifestPath
    });
    if (!importSnap.engineInstalled || importSnap.progress.phase !== 'ready') {
      throw new Error(
        `Engine offline directory deploy failed in pool-chain phase: ${JSON.stringify(importSnap)}`
      );
    }

    // 2. Assert Onboarding Step 2 renders shared ProxyConfigSection
    const step2Ui = await waitForDomCondition<{
      hasStep2Stage: boolean;
      hasProxySection: boolean;
      hasImportTab: boolean;
      hasSingleTab: boolean;
      hasChainTab: boolean;
    }>(
      mainWindow,
      `(() => ({
        hasStep2Stage: Boolean(document.querySelector('[data-testid="onboarding-first-cage-stage"]')),
        hasProxySection: Boolean(document.querySelector('[data-testid="modal-step-proxy"]')),
        hasImportTab: Boolean(document.querySelector('[data-testid="modal-proxy-mode-import"]')),
        hasSingleTab: Boolean(document.querySelector('[data-testid="modal-proxy-mode-single"]')),
        hasChainTab: Boolean(document.querySelector('[data-testid="modal-proxy-mode-chain"]'))
      }))()`,
      (v) => v.hasStep2Stage && v.hasProxySection && v.hasImportTab && v.hasSingleTab && v.hasChainTab,
      15000
    );

    // 2b. P1-01 Regression Guard: Sit idle on Onboarding Step 2 for >= 1.5s and assert
    // proxyPoolList IPC count remains <= 2 with strictly 0 idle delta (no infinite refresh loop).
    const step2PoolIdle = await auditOnboardingStep2ProxyPoolListIdle(ctx, 1600);
    if (
      step2PoolIdle.idleDurationMs < 1500 ||
      step2PoolIdle.callsBeforeIdle < 1 ||
      step2PoolIdle.callsBeforeIdle > 2 ||
      step2PoolIdle.callsAfterIdle > 2 ||
      step2PoolIdle.idleDelta !== 0 ||
      step2PoolIdle.callsAfterParentRerender !== step2PoolIdle.callsAfterIdle
    ) {
      errors.push(
        `P1-01 regression in Pass 3 Onboarding Step 2 proxyPoolList IPC loop guard: ${JSON.stringify(
          step2PoolIdle
        )}`
      );
    }

    // 3. Seed fake Clash Verge Rev + Stash directories and scan/import directly during Onboarding Step 2!
    const fakeClientHome = path.join(userDataDir, 'fake-clash-home');
    const vergeDir = path.join(
      fakeClientHome,
      'Library',
      'Application Support',
      'io.github.clash-verge-rev.clash-verge-rev'
    );
    fs.mkdirSync(path.join(vergeDir, 'profiles'), { recursive: true });
    const clashYaml = [
      'mixed-port: 7897',
      'proxies:',
      `  - { name: "🇭🇰 HK-Relay-Verge", type: socks5, server: 127.0.0.1, port: ${hkRelayPort}, username: "${RELAY_USER}", password: "${RELAY_PASS}" }`
    ].join('\n');
    fs.writeFileSync(
      path.join(vergeDir, 'profiles.yaml'),
      [
        'current: verge_ob',
        'items:',
        '  - uid: verge_ob',
        '    type: remote',
        '    name: Onboarding Clash 专线',
        '    file: verge_ob.yaml'
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(vergeDir, 'profiles', 'verge_ob.yaml'), clashYaml + '\n', 'utf8');

    const stashDir = path.join(
      fakeClientHome,
      'Library',
      'Application Support',
      'ws.stash.app.mac'
    );
    fs.mkdirSync(stashDir, { recursive: true });
    fs.writeFileSync(
      path.join(stashDir, 'config.yaml'),
      [
        'proxies:',
        `  - { name: "🇸🇬 SG-Stash-01", type: socks5, server: 127.0.0.1, port: ${hkRelayPort}, username: "${RELAY_USER}", password: "${RELAY_PASS}" }`
      ].join('\n') + '\n',
      'utf8'
    );

    scanner.setTestScanOverrides({
      homeDir: fakeClientHome,
      allowLoopbackForTesting: true
    });

    // Subscription HTTP server for `proxyPoolImportUrl` during Onboarding
    const subYaml = [
      'proxies:',
      `  - { name: "🇮🇳 IN-Sub-Single-01", type: socks5, server: 127.0.0.1, port: ${inSinglePort}, username: "${POOL_USER}", password: "${POOL_PASS}" }`
    ].join('\n');
    subHttpServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' });
      res.end(subYaml);
    });
    const subPort = await new Promise<number>((resolve, reject) => {
      subHttpServer!.once('error', reject);
      subHttpServer!.listen(0, '127.0.0.1', () => {
        const addr = subHttpServer!.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed binding subHttpServer'));
          return;
        }
        resolve(addr.port);
      });
    });

    // Invoke `proxyPoolScanClients` + `proxyPoolImportDiscovered` + `proxyPoolImportUrl` + `proxyPoolImportLinks`
    // directly from renderer while `onboardingActive === true`!
    const scanRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolScanClients()`,
      true
    )) as ProxyClientScanResult;
    const vergeDiscovered = scanRes.configs.find((c) => c.client === 'Clash Verge Rev');
    const stashDiscovered = scanRes.configs.find((c) => c.client === 'Stash');
    if (!vergeDiscovered || !stashDiscovered) {
      throw new Error(
        `Expected both Clash Verge Rev & Stash discovered during Onboarding, got ${JSON.stringify(
          scanRes.configs
        )}`
      );
    }

    const importClashRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolImportDiscovered(${JSON.stringify({
        sessionHandleId: scanRes.sessionHandleId,
        configId: vergeDiscovered.id
      })})`,
      true
    )) as ProxyPoolImportResult;

    const importSubRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolImportUrl(${JSON.stringify({
        url: `http://127.0.0.1:${subPort}/sub.yaml`,
        name: 'Onboarding 机场订阅'
      })})`,
      true
    )) as ProxyPoolImportResult;

    const shareLink = `socks5://${encodeURIComponent(GUARDED_USER)}:${encodeURIComponent(
      GUARDED_PASS
    )}@127.0.0.1:${inGuardedPort}#${encodeURIComponent('🇮🇳 IN-Chain-Landing')}`;
    const importLinksRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolImportLinks(${JSON.stringify({
        content: shareLink,
        name: 'Onboarding 住宅落地链接'
      })})`,
      true
    )) as ProxyPoolImportResult;

    const hkRelayNode = importLinksRes.pool.nodes.find((n) =>
      n.name.includes('HK-Relay-Verge')
    );
    const inSingleNode = importLinksRes.pool.nodes.find((n) =>
      n.name.includes('IN-Sub-Single-01')
    );
    const inChainLandingNode = importLinksRes.pool.nodes.find((n) =>
      n.name.includes('IN-Chain-Landing')
    );
    if (!hkRelayNode || !inSingleNode || !inChainLandingNode) {
      throw new Error(
        `Expected all 3 imported pool nodes present, got ${JSON.stringify(
          importLinksRes.pool.nodes
        )}`
      );
    }

    // 4. Test `proxyPoolTestLatency` via managed `mihomo` during Onboarding Step 2!
    const latencyRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolTestLatency(${JSON.stringify({
        nodeIds: [hkRelayNode.id, inSingleNode.id]
      })})`,
      true
    )) as ProxyLatencyTestResult;
    const latencyTestedDuringOnboardingOk =
      latencyRes.results.length === 2 &&
      latencyRes.results.every(
        (r) => r.ok === true && typeof r.latencyMs === 'number' && r.latencyMs >= 0
      );

    // Refresh Step 2 UI pool state by re-triggering scan button & selecting the India node in UI
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="modal-proxy-mode-single"]')?.click();
        return true;
      })()`,
      true
    );
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="modal-proxy-mode-import"]')?.click();
        return true;
      })()`,
      true
    );
    // Remount Step 2 pool list via pool refresh or clicking scan
    if (importSubRes.source?.id) {
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="pool-scan-clients-btn"]')?.click(); true;`,
        true
      );
    }
    // Trigger state sync & click UI import button so ProxyNodePoolPanel -> OnboardingWizard -> App
    // synchronizes the latest pool via onPoolChange without re-fetching proxyPoolList in a loop!
    ctx.getBrowserManager()?.emitSnapshotNow();
    await waitForDomCondition<boolean>(
      mainWindow,
      `(() => {
        const importBtn = document.querySelector('[data-testid^="pool-import-client-"]:not(:disabled)');
        if (!importBtn) return false;
        importBtn.click();
        return true;
      })()`,
      (clicked) => clicked === true,
      5000
    );

    const regionAutoMatchedDom = await waitForDomCondition<{
      foundRow: boolean;
      summaryText: string;
      timezoneVal: string;
    }>(
      mainWindow,
      `(() => {
        const rows = Array.from(document.querySelectorAll('.pool-node-row'));
        const inRow = rows.find((r) => (r.textContent || '').includes('IN-Sub-Single-01') || (r.textContent || '').includes('IN-Chain-Landing'));
        if (inRow && !inRow.classList.contains('selected')) {
          inRow.click();
        }
        const sum = document.querySelector('[data-testid="onboarding-region-summary"]');
        const tzInput = document.querySelector('[data-testid="onboarding-timezone-input"]');
        return {
          foundRow: Boolean(inRow),
          summaryText: sum ? sum.textContent || '' : '',
          timezoneVal: tzInput ? tzInput.value || '' : ''
        };
      })()`,
      (v) =>
        v.foundRow &&
        v.summaryText.includes('(IN)') &&
        v.timezoneVal === 'Asia/Kolkata',
      10000
    );
    const autoMatchedRegionOnNodeSelect =
      regionAutoMatchedDom.summaryText.includes('(IN)') &&
      regionAutoMatchedDom.timezoneVal === 'Asia/Kolkata';

    // 5. Verify Single Pool Node & Hybrid Pool->Manual Chain `testProxyPreflight` during Onboarding Step 2
    const singlePoolProbe = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.testProxyPreflight(${JSON.stringify({
        expectedCountry: 'IN',
        proxy: {
          mode: 'single',
          exitSource: 'pool',
          exitNodeId: inSingleNode.id,
          exitNodeName: inSingleNode.name,
          exitNodeProtocol: inSingleNode.type
        }
      })})`,
      true
    )) as PreflightResult;
    const singlePoolNodePreflightOk =
      singlePoolProbe.ok === true &&
      !singlePoolProbe.blocked &&
      singlePoolProbe.actualCountry === 'IN' &&
      singlePoolProbe.exitIp === '103.21.244.61';

    const hybridChainProbe = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.testProxyPreflight(${JSON.stringify({
        expectedCountry: 'IN',
        proxy: {
          mode: 'chain',
          relaySource: 'pool',
          relayNodeId: hkRelayNode.id,
          relayNodeName: hkRelayNode.name,
          relayNodeProtocol: hkRelayNode.type,
          exitSource: 'manual',
          protocol: 'socks5',
          host: '127.0.0.1',
          port: inGuardedPort,
          username: GUARDED_USER,
          password: GUARDED_PASS
        }
      })})`,
      true
    )) as PreflightResult;
    const hybridPoolManualChainPreflightOk =
      hybridChainProbe.ok === true &&
      !hybridChainProbe.blocked &&
      hybridChainProbe.actualCountry === 'IN' &&
      hybridChainProbe.exitIp === '103.21.244.79' &&
      inGuardedChainExitServer.directNonRelayConnections === 0;

    // 6. Complete Onboarding creating the first cage with Pool->Pool 2-Hop Chain (`hkRelayNode` -> `inChainLandingNode`)!
    const inPreset = getRegionPreset('IN')!;
    const completeChainRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.onboardingComplete(${JSON.stringify({
        mode: 'create-cage',
        profile: {
          name: '印度节点池链式首笼',
          countryCode: 'IN',
          timezone: inPreset.defaultTimezone,
          locale: inPreset.locale,
          acceptLanguage: inPreset.acceptLanguage,
          startUrl: 'http://chain-probe.example.test/inspect',
          proxy: {
            mode: 'chain',
            relaySource: 'pool',
            relayNodeId: hkRelayNode.id,
            relayNodeName: hkRelayNode.name,
            relayNodeProtocol: hkRelayNode.type,
            exitSource: 'pool',
            exitNodeId: inChainLandingNode.id,
            exitNodeName: inChainLandingNode.name,
            exitNodeProtocol: inChainLandingNode.type
          }
        }
      })})`,
      true
    )) as { ok: boolean; activeCageId: string; preflight: PreflightResult | null };

    if (!completeChainRes.ok || !completeChainRes.activeCageId) {
      throw new Error(
        `Pool->Pool 2-hop chain onboardingComplete failed: ${JSON.stringify(completeChainRes)}`
      );
    }

    const workbenchReady = await waitForDomCondition<{
      wizardGone: boolean;
      sidebarVisible: boolean;
      hudText: string;
      protoBadge: string;
    }>(
      mainWindow,
      `(() => {
        const wizard = document.querySelector('[data-testid="onboarding-wizard"]');
        const sidebar = document.querySelector('[data-testid="workbench-sidebar"]');
        const hud = document.querySelector('[data-testid="region-lock-hud"]');
        const badge = document.querySelector('[data-testid^="cage-proto-badge-"]');
        return {
          wizardGone: !wizard,
          sidebarVisible: Boolean(sidebar),
          hudText: hud ? hud.textContent || '' : '',
          protoBadge: badge ? badge.textContent || '' : ''
        };
      })()`,
      (v) => v.wizardGone && v.sidebarVisible && v.hudText.includes('India Locked'),
      15000
    );

    const manager = ctx.getBrowserManager();
    const firstCage = completeChainRes.activeCageId
      ? manager?.findManagedCage(completeChainRes.activeCageId)
      : undefined;
    let webViewVerifiedChainExitIp: string | null = null;
    let webViewVerifiedTimezone: string | null = null;

    if (firstCage && firstCage.tabs.length > 0) {
      const wc = firstCage.tabs[0].view.webContents;
      const probeInPage = await waitForDomCondition<{
        ip?: string;
        browser_tz?: string;
      } | null>(
        { webContents: wc } as unknown as BrowserWindow,
        `window.__ONBOARDING_CHAIN_PROBE__ || null`,
        (v) => Boolean(v && v.ip),
        12000
      );
      webViewVerifiedChainExitIp = probeInPage?.ip ?? null;
      webViewVerifiedTimezone = probeInPage?.browser_tz ?? null;
    }

    const mihomoRunningForFirstCage = mihomoService.getEngineStatus().running === true;
    const enteredWorkbenchWithMountedWebView =
      workbenchReady.wizardGone &&
      workbenchReady.sidebarVisible &&
      workbenchReady.protoBadge.includes('CHAIN') &&
      Boolean(manager?.getMountedView()) &&
      mainWindow.contentView.children.length === 1;

    const proxyPoolListCallsAfterPoolMutations = ctx.getProxyPoolListIpcCount
      ? ctx.getProxyPoolListIpcCount()
      : 0;

    report.poolChainOnboarding = {
      proxyConfigSectionRenderedInStep2:
        step2Ui.hasProxySection &&
        step2Ui.hasImportTab &&
        step2Ui.hasSingleTab &&
        step2Ui.hasChainTab,
      step2IdleDurationMs: step2PoolIdle.idleDurationMs,
      proxyPoolListCallsBeforeIdle: step2PoolIdle.callsBeforeIdle,
      proxyPoolListCallsAfterIdle: step2PoolIdle.callsAfterIdle,
      proxyPoolListIdleDelta: step2PoolIdle.idleDelta,
      proxyPoolListCallsAfterParentRerender:
        step2PoolIdle.callsAfterParentRerender,
      proxyPoolListCallsAfterPoolMutations,
      discoveredClashClientsDuringOnboarding: scanRes.configs.length,
      importedClashNodeCount: importClashRes.importedCount,
      importedSubscriptionNodeCount: importSubRes.importedCount,
      importedShareLinkNodeCount: importLinksRes.importedCount,
      latencyTestedDuringOnboardingOk,
      autoMatchedRegionOnNodeSelect,
      singlePoolNodePreflightOk,
      hybridPoolManualChainPreflightOk,
      poolToPoolChainFirstCageCreated: Boolean(
        completeChainRes.ok && completeChainRes.activeCageId
      ),
      createdCageId: completeChainRes.activeCageId || '',
      mihomoRunningForFirstCage,
      relayAuthenticatedTunnels: hkRelayServer.authenticatedTunnels,
      directBypassToGuardedExit: inGuardedChainExitServer.directNonRelayConnections,
      enteredWorkbenchWithMountedWebView,
      webViewVerifiedChainExitIp,
      webViewVerifiedTimezone
    };

    const pc = report.poolChainOnboarding;
    if (
      !pc.proxyConfigSectionRenderedInStep2 ||
      pc.step2IdleDurationMs < 1500 ||
      pc.proxyPoolListCallsBeforeIdle > 2 ||
      pc.proxyPoolListCallsAfterIdle > 2 ||
      pc.proxyPoolListIdleDelta !== 0 ||
      pc.proxyPoolListCallsAfterParentRerender !== pc.proxyPoolListCallsAfterIdle ||
      pc.proxyPoolListCallsAfterPoolMutations > 2 ||
      pc.discoveredClashClientsDuringOnboarding < 2 ||
      pc.importedClashNodeCount < 1 ||
      pc.importedSubscriptionNodeCount < 1 ||
      pc.importedShareLinkNodeCount < 1 ||
      !pc.latencyTestedDuringOnboardingOk ||
      !pc.autoMatchedRegionOnNodeSelect ||
      !pc.singlePoolNodePreflightOk ||
      !pc.hybridPoolManualChainPreflightOk ||
      !pc.poolToPoolChainFirstCageCreated ||
      !pc.mihomoRunningForFirstCage ||
      pc.relayAuthenticatedTunnels < 2 ||
      pc.directBypassToGuardedExit !== 0 ||
      !pc.enteredWorkbenchWithMountedWebView ||
      pc.webViewVerifiedChainExitIp !== '103.21.244.79' ||
      pc.webViewVerifiedTimezone !== 'Asia/Kolkata'
    ) {
      errors.push(
        `Onboarding Proxy Pool & 2-Hop Chain verification failed: ${JSON.stringify(pc)}`
      );
    }
  } finally {
    scanner.setTestScanOverrides(null);
    await hkRelayServer.stop().catch(() => {});
    await inSinglePoolServer.stop().catch(() => {});
    await inGuardedChainExitServer.stop().catch(() => {});
    if (delay204Server) {
      await new Promise<void>((resolve) => delay204Server!.close(() => resolve()));
    }
    if (subHttpServer) {
      await new Promise<void>((resolve) => subHttpServer!.close(() => resolve()));
    }
  }
}

async function runLegacyUpgradeFastReturnAssertions(
  ctx: Step41VerificationContext,
  report: Step41VerificationReport,
  errors: string[]
): Promise<void> {
  const { mainWindow, onboardingService, repoRoot, userDataDir } = ctx;
  const sourceEngineDir = path.join(repoRoot, '.build', 'engine');
  const sourceManifestPath = path.join(sourceEngineDir, 'manifest.json');
  const rawManifestText = fs.readFileSync(sourceManifestPath, 'utf8');
  const sourceManifest = parseEngineManifest(rawManifestText);

  // 1. Assert initial startup detected 2 persisted cages + legacy v0.2.0 engine and entered Legacy Upgrade Step 1
  const initialSnap = onboardingService.getStateSnapshot();
  const bootDetectedLegacy020Engine =
    initialSnap.onboardingRequired === true &&
    initialSnap.onboardingActive === true &&
    initialSnap.engineInstalled === false &&
    initialSnap.progress.errorCode === 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED';
  const existingCageCountOnBoot = initialSnap.existingCageCount ?? 0;
  const legacyEngineUpgradeFlagOnBoot = initialSnap.legacyEngineUpgrade === true;
  const daemonNotStartedOnLegacy020 = ctx.getEngineClient() === null;

  const step1UpgradeDom = await waitForDomCondition<{
    hasEngineStage: boolean;
    legacyAttr: string | null;
    heroText: string;
    hasUpgradeBtn: boolean;
    upgradeBtnText: string;
    hasStep2Stage: boolean;
  }>(
    mainWindow,
    `(() => {
      // Install a MutationObserver to strictly ensure Step 2 ('onboarding-first-cage-stage') NEVER renders!
      window.__guluSawStep2DuringLegacyUpgrade = Boolean(
        document.querySelector('[data-testid="onboarding-first-cage-stage"]')
      );
      if (!window.__guluStep2Observer) {
        window.__guluStep2Observer = new MutationObserver(() => {
          if (document.querySelector('[data-testid="onboarding-first-cage-stage"]')) {
            window.__guluSawStep2DuringLegacyUpgrade = true;
          }
        });
        window.__guluStep2Observer.observe(document.body, { childList: true, subtree: true });
      }
      const stage = document.querySelector('[data-testid="onboarding-engine-stage"]');
      const hero = document.querySelector('[data-testid="onboarding-legacy-upgrade-hero"]');
      const btn = document.querySelector('[data-testid="onboarding-retry-download-btn"]');
      return {
        hasEngineStage: Boolean(stage),
        legacyAttr: stage ? stage.getAttribute('data-legacy-upgrade') : null,
        heroText: hero ? hero.textContent || '' : '',
        hasUpgradeBtn: Boolean(btn && !btn.disabled),
        upgradeBtnText: btn ? btn.textContent || '' : '',
        hasStep2Stage: Boolean(document.querySelector('[data-testid="onboarding-first-cage-stage"]'))
      };
    })()`,
    (v) => v.hasEngineStage && v.hasUpgradeBtn,
    10000
  );

  const step1UpgradeCopyRendered =
    step1UpgradeDom.legacyAttr === 'true' &&
    step1UpgradeDom.heroText.includes('正在为现有笼子升级至安全持久化引擎') &&
    step1UpgradeDom.heroText.includes('2 个笼子') &&
    step1UpgradeDom.heroText.includes('自动返回工作台') &&
    step1UpgradeDom.upgradeBtnText.includes('一键升级兼容隔离引擎') &&
    !step1UpgradeDom.hasStep2Stage;

  // 2. Serve genuine v0.2.2+ engine archive over local HTTP and click upgrade button in real Step 1 UI
  const archiveFilePath = path.join(sourceEngineDir, sourceManifest.archive.filename);
  const feedServer = http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/upgrade/manifest.json') {
      const m = {
        ...(JSON.parse(rawManifestText) as Record<string, unknown>),
        archive: {
          ...sourceManifest.archive,
          downloadUrl: `/upgrade/${sourceManifest.archive.filename}`
        }
      };
      const body = JSON.stringify(m, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }
    if (pathname === `/upgrade/${sourceManifest.archive.filename}`) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': sourceManifest.archive.sizeBytes
      });
      const rs = fs.createReadStream(archiveFilePath, { highWaterMark: 4 * 1024 * 1024 });
      rs.pipe(res);
      res.on('close', () => rs.destroy());
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  const feedPort = await new Promise<number>((resolve, reject) => {
    feedServer.once('error', reject);
    feedServer.listen(0, '127.0.0.1', () => {
      const addr = feedServer.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed binding legacy upgrade feedServer'));
        return;
      }
      resolve(addr.port);
    });
  });

  try {
    await onboardingService.setCustomManifestUrl(
      `http://127.0.0.1:${feedPort}/upgrade/manifest.json`
    );

    // Click the real Step 1 upgrade CTA button — DO NOT click anything in Step 2!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="onboarding-retry-download-btn"]')?.click(); true;`,
      true
    );

    // Wait for automatic exit from OnboardingWizard straight into Main Workbench!
    const afterUpgradeDom = await waitForDomCondition<{
      wizardGone: boolean;
      sidebarVisible: boolean;
      sawStep2: boolean;
      hudText: string;
      sidebarText: string;
    }>(
      mainWindow,
      `(() => {
        const wizard = document.querySelector('[data-testid="onboarding-wizard"]');
        const sidebar = document.querySelector('[data-testid="workbench-sidebar"]');
        const hud = document.querySelector('[data-testid="region-lock-hud"]');
        return {
          wizardGone: !wizard,
          sidebarVisible: Boolean(sidebar),
          sawStep2: Boolean(window.__guluSawStep2DuringLegacyUpgrade),
          hudText: hud ? hud.textContent || '' : '',
          sidebarText: sidebar ? sidebar.textContent || '' : ''
        };
      })()`,
      (v) => v.wizardGone && v.sidebarVisible && v.hudText.includes('India Locked'),
      45000
    );

    const manager = ctx.getBrowserManager();
    const client = ctx.getEngineClient();
    const vmSt = client ? await client.getStatus(true) : null;
    const diskManifest = parseEngineManifest(
      fs.readFileSync(path.join(userDataDir, 'engine', 'manifest.json'), 'utf8')
    );
    const persistedStateJson = JSON.parse(
      fs.readFileSync(path.join(userDataDir, 'onboarding-state.json'), 'utf8')
    ) as { onboardingCompleted?: boolean; legacyEngineUpgradePending?: boolean };

    const profilesAfter = ctx.profileStore.listProfiles();
    const preservedCageNames = profilesAfter.map((p) => p.name);

    report.legacyUpgradeFastReturn = {
      bootDetectedLegacy020Engine,
      bootErrorCode: initialSnap.progress.errorCode ?? null,
      existingCageCountOnBoot,
      legacyEngineUpgradeFlagOnBoot,
      daemonNotStartedOnLegacy020,
      step1UpgradeCopyRendered,
      step2NeverMountedDuringUpgrade: afterUpgradeDom.sawStep2 === false,
      autoExitedWizardIntoWorkbench:
        afterUpgradeDom.wizardGone && afterUpgradeDom.sidebarVisible,
      upgradedImageVersion: diskManifest.imageVersion,
      headlessVmRunningWithDataDisk: Boolean(
        vmSt?.vm_running && vmSt?.guest_status?.data_disk_mounted === true
      ),
      preservedCageCount: profilesAfter.length,
      preservedCageNames,
      activeCageMountedAndLocked:
        Boolean(manager?.getMountedView()) &&
        mainWindow.contentView.children.length === 1 &&
        afterUpgradeDom.hudText.includes('India Locked'),
      onboardingCompletedPersisted:
        persistedStateJson.onboardingCompleted === true &&
        !persistedStateJson.legacyEngineUpgradePending
    };

    const lu = report.legacyUpgradeFastReturn;
    if (
      !lu.bootDetectedLegacy020Engine ||
      lu.existingCageCountOnBoot !== 2 ||
      !lu.legacyEngineUpgradeFlagOnBoot ||
      !lu.daemonNotStartedOnLegacy020 ||
      !lu.step1UpgradeCopyRendered ||
      !lu.step2NeverMountedDuringUpgrade ||
      !lu.autoExitedWizardIntoWorkbench ||
      !isEnginePersistentDataDiskVersionSupported(lu.upgradedImageVersion) ||
      !lu.headlessVmRunningWithDataDisk ||
      lu.preservedCageCount !== 2 ||
      !lu.preservedCageNames.includes('印度老用户主力笼') ||
      !lu.preservedCageNames.includes('美国老用户开发笼') ||
      !lu.activeCageMountedAndLocked ||
      !lu.onboardingCompletedPersisted
    ) {
      errors.push(
        `Legacy user engine upgrade fast-return verification failed: ${JSON.stringify(lu)}`
      );
    }
  } finally {
    await new Promise<void>((resolve) => feedServer.close(() => resolve()));
  }
}
