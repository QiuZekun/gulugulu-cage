import { app, type BrowserWindow, type WebContents } from 'electron';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  MOCK_INSPECT_URL,
  MOCK_JSON_URL,
  type HostMemoryFootprintSnapshot,
  type OnboardingStateSnapshot
} from '../shared/types';
import { getRegionPreset } from '../shared/regionPresets';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import type { EngineOnboardingService } from './engineOnboardingService';

export type Step44VerifyPhase = 'red-blue' | 'standalone-smoke';

export interface CageRedBlueWebProbe {
  country: string | null;
  ip: string | null;
  dnsPop: string | null;
  socksAtyp: string | null;
  timezoneDefault: string;
  timezoneEmptyArray: string;
  navigatorLanguage: string;
  navigatorLanguages: string[];
  intlDefaultLocales: Record<string, string>;
  intlEmptyArrayLocales: Record<string, string>;
  worker: {
    ok: boolean;
    timezone: string;
    dtfEmptyLocale: string;
    nfEmptyLocale: string;
    language: string;
    languages: string[];
    error: string | null;
  };
  iframe: {
    ok: boolean;
    timezone: string;
    dtfEmptyLocale: string;
    language: string;
    canvas2dHash: string;
    webglReadPixelsHash: string;
    error: string | null;
  };
  canvas2dToDataUrlHash: string;
  canvas2dImageDataHash: string;
  webglReadPixelsHash: string;
  webglRenderer: string;
  webgl2ReadPixelsHash: string;
  audioChannelHash: string;
  webrtcLeakCount: number;
  geolocationErrorCode: number;
  hostLeakTokensDetected: string[];
}

export interface CageRedBlueGuestProbe {
  curlOk: boolean;
  country: string | null;
  ip: string | null;
  dnsPop: string | null;
  tcpDnsQueries: number;
  dateZoneAbbr: string;
  dateIsoOffset: string;
  localtimeTarget: string;
  langEnv: string;
  machineId: string;
  inFiveNamespaces: boolean;
  loopback18944Probe: string;
  visibleWorkspaces: string[];
  secretContentRead: string;
  hostHomeAccessible: boolean;
  hostLeakTokensDetected: string[];
}

export interface CageRedBlueAuditEntry {
  cageId: string;
  expectedCountry: string;
  expectedTimezone: string;
  expectedLocale: string;
  expectedExitIp: string;
  expectedDnsPop: string;
  expectedWorkspaceName: string;
  web: CageRedBlueWebProbe;
  guest: CageRedBlueGuestProbe;
  passed: boolean;
  failures: string[];
}

export interface FootprintCliSample {
  invokedPath: string;
  jsonParsed: boolean;
  perPidFootprintBytes: Record<string, number>;
  electronFootprintMB: number;
  daemonFootprintMB: number;
  vmServiceFootprintMB: number;
  totalFootprintMB: number;
  kernelRusageSnapshot: HostMemoryFootprintSnapshot;
  strictMaxTotalFootprintMB: number;
  budgetLimitMB: number;
  withinBudget: boolean;
}

export type SocketCollectionOutcomeKind =
  | 'collected_zero_leak'
  | 'sockets_found'
  | 'pid_missing'
  | 'collection_failed';

export interface PidSocketCollectionResult {
  ok: boolean;
  outcome: SocketCollectionOutcomeKind;
  pid: number | null;
  label: string;
  fdCount: number;
  sockets: string[];
  error: string | null;
}

export interface Step44SocketAudit {
  auditStatus: 'collected_zero_leak' | 'leak_detected' | 'collection_failed';
  collectionOk: boolean;
  collectionErrors: string[];
  vmServicePid: number | null;
  daemonPid: number | null;
  electronProcessCount: number;
  inspectedLiveElectronCount: number;
  daemonTotalIpSocketCount: number;
  hypervisorIpSockets: string[];
  electronEscapeSockets: string[];
  daemonEscapeSockets: string[];
  guestRootZeroNetOk: boolean;
  passed: boolean;
}

export interface Step44RedBlueReport {
  hostEnv: {
    TZ: string;
    LANG: string;
    LC_ALL: string;
    verifiedNonTargetUkHost: boolean;
  };
  concurrentOnlineCages: number;
  activePtySessionCount: number;
  rootVmMachineId: string;
  cages: CageRedBlueAuditEntry[];
  pairwiseUniqueness: {
    exitIpsDistinct4: boolean;
    dnsPopsDistinct4: boolean;
    canvas2dDistinct4: boolean;
    webglReadPixelsDistinct4: boolean;
    webgl2ReadPixelsDistinct4: boolean;
    audioDistinct4: boolean;
    machineIdsDistinct4: boolean;
    zeroHostLeakAcrossAll4: boolean;
  };
  memoryAudit: FootprintCliSample;
  socketAudit: Step44SocketAudit;
}

export interface Step44StandaloneSmokeReport {
  isPackaged: boolean;
  hasExplicitRepoRoot: boolean;
  execPath: string;
  appPath: string;
  resourcesPath: string;
  userDataDir: string;
  processPathEnv: string;
  outsideGitRepoVerified: boolean;
  freshOnboardingBoot: {
    onboardingRequiredOnBoot: boolean;
    onboardingActiveOnBoot: boolean;
    engineInstalledOnBoot: boolean;
    daemonNotStartedBeforeInstall: boolean;
    envCheck4of4Green: boolean;
    resolvedEngineHostBin: string;
    expectedEmbeddedEngineHostBin: string;
    hasVirtualizationEntitlement: boolean;
    domRendered4GreenChecks: boolean;
  };
  engineDeployAndBoot: {
    engineInstalledToUserData: boolean;
    engineSource: string;
    installedEngineDir: string;
    all4ArtifactsPresent: boolean;
    stagingCleaned: boolean;
    vmRunningWithoutRestart: boolean;
    vmColdBootSeconds: number | null;
    vmColdBootUnder2Seconds: boolean;
    deployAndBootElapsedMs: number;
  };
  workbenchClosedLoop: {
    firstCageId: string;
    enteredWorkbenchWithoutRestart: boolean;
    webViewMountedAndLockedIndia: boolean;
    webTimezone: string;
    webCountry: string | null;
    monacoDiagnosticsPresent?: boolean;
    monacoRenderedLines: number;
    monacoWorkerCount: number;
    ptySessionId?: string;
    ptySameSessionEchoVerified?: boolean;
    ptyAgyVersionOutput: string;
    ptyTimezoneOutput: string;
    rendererConsoleErrors: string[];
  };
}

export interface Step44VerificationReport {
  ok: boolean;
  phase: Step44VerifyPhase;
  timestamp: string;
  arch: string;
  electronVersion: string;
  chromeVersion: string;
  redBlue?: Step44RedBlueReport;
  standaloneSmoke?: Step44StandaloneSmokeReport;
  errors: string[];
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitForWebContentsLoaded(wc: WebContents, timeoutMs = 18000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (wc.isDestroyed()) {
      throw new Error('WebContents destroyed while waiting for page load');
    }
    const url = wc.getURL();
    if (!wc.isLoadingMainFrame() && url && url !== 'about:blank' && !url.startsWith('chrome-error://')) {
      const state = await wc.executeJavaScript('document.readyState', true).catch(() => '');
      if (state === 'complete' || state === 'interactive') {
        return;
      }
    }
    await sleep(35);
  }
  throw new Error(`Timed out waiting for WebContents ready (${wc.getURL()})`);
}

async function waitForDomCondition<T>(
  mainWindow: BrowserWindow,
  expression: string,
  predicate: (val: T) => boolean,
  timeoutMs = 15000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastVal: unknown;
  while (Date.now() < deadline) {
    lastVal = await mainWindow.webContents.executeJavaScript(expression, true);
    if (predicate(lastVal as T)) {
      return lastVal as T;
    }
    await sleep(40);
  }
  throw new Error(
    `Timed out waiting for DOM condition (${timeoutMs}ms): ${expression} -> last=${JSON.stringify(lastVal)}`
  );
}

function detectHostLeakTokens(values: Array<string | null | undefined>, allowEuropeParis: boolean): string[] {
  const leaks = new Set<string>();
  for (const raw of values) {
    if (!raw) continue;
    if (/Europe\/London/i.test(raw)) leaks.add(`Europe/London in '${raw}'`);
    if (/\b(en[-_]GB|zh[-_]CN|zh[-_]Hans)\b/i.test(raw)) {
      leaks.add(`Host locale token in '${raw}'`);
    }
    if (!allowEuropeParis && /\b(GMT|BST)\b/.test(raw) && /Europe\/London/i.test(raw)) {
      leaks.add(`UK timezone token in '${raw}'`);
    }
  }
  return [...leaks];
}

function isHostPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
  // Guard against un-reaped zombie ('Z') processes where `kill(pid, 0)` still returns 0
  try {
    const ps = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    if (ps.status !== 0) {
      return false;
    }
    const stat = (ps.stdout || '').trim().toUpperCase();
    if (!stat || stat.startsWith('Z')) {
      return false;
    }
  } catch {
    // Fall back to `kill(pid, 0)` result if `/bin/ps` is unavailable
  }
  return true;
}

/**
 * Strictly distinguishes:
 * 1. `collected_zero_leak` (PID verified alive, FD table readable via `lsof`, and 0 IP sockets);
 * 2. `sockets_found` (PID verified alive and >= 1 IP socket rows collected for leak filtering);
 * 3. `pid_missing` / `collection_failed` (null/invalid/dead PID or `lsof` binary/probe failure — NEVER treated as 0 leaks!).
 */
export function collectIpSocketsForPid(
  pid: number | null,
  label: string,
  options?: {
    lsofPath?: string;
    isPidAliveFn?: (pid: number) => boolean;
  }
): PidSocketCollectionResult {
  const lsofBin = options?.lsofPath ?? '/usr/sbin/lsof';
  const checkPidAlive = options?.isPidAliveFn ?? isHostPidAlive;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return {
      ok: false,
      outcome: 'pid_missing',
      pid: pid ?? null,
      label,
      fdCount: 0,
      sockets: [],
      error: `${label}: PID missing or invalid (${String(pid)})`
    };
  }

  if (!checkPidAlive(pid)) {
    return {
      ok: false,
      outcome: 'pid_missing',
      pid,
      label,
      fdCount: 0,
      sockets: [],
      error: `${label}: PID ${pid} is not alive (ESRCH)`
    };
  }

  try {
    fs.accessSync(lsofBin, fs.constants.X_OK);
  } catch (err) {
    return {
      ok: false,
      outcome: 'collection_failed',
      pid,
      label,
      fdCount: 0,
      sockets: [],
      error: `${label}: lsof binary '${lsofBin}' not executable (${
        err instanceof Error ? err.message : String(err)
      })`
    };
  }

  // Step 1: Verify `lsof` can actually inspect this PID's open descriptor table (`rc === 0` with >= 1 row)
  const fdProbe = spawnSync(lsofBin, ['-w', '-b', '-nP', '-p', String(pid)], {
    encoding: 'utf8',
    timeout: 8000,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (fdProbe.error || fdProbe.signal || fdProbe.status !== 0) {
    if (!checkPidAlive(pid)) {
      return {
        ok: false,
        outcome: 'pid_missing',
        pid,
        label,
        fdCount: 0,
        sockets: [],
        error: `${label}: PID ${pid} exited during lsof FD table probe`
      };
    }
    return {
      ok: false,
      outcome: 'collection_failed',
      pid,
      label,
      fdCount: 0,
      sockets: [],
      error: `${label}: lsof FD table probe failed for PID ${pid} (status=${String(
        fdProbe.status
      )}, signal=${String(fdProbe.signal)}, err=${
        fdProbe.error?.message ?? (fdProbe.stderr || '').trim()
      })`
    };
  }

  const fdRows = (fdProbe.stdout || '')
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !ln.startsWith('COMMAND'));
  if (fdRows.length === 0) {
    return {
      ok: false,
      outcome: !checkPidAlive(pid) ? 'pid_missing' : 'collection_failed',
      pid,
      label,
      fdCount: 0,
      sockets: [],
      error: `${label}: lsof returned 0 FD entries for PID ${pid}`
    };
  }

  // Step 2: Query IP sockets specifically (`-a -p <pid> -i`)
  const ipProbe = spawnSync(lsofBin, ['-w', '-b', '-nP', '-a', '-p', String(pid), '-i'], {
    encoding: 'utf8',
    timeout: 8000,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (ipProbe.error || ipProbe.signal) {
    return {
      ok: false,
      outcome: !checkPidAlive(pid) ? 'pid_missing' : 'collection_failed',
      pid,
      label,
      fdCount: fdRows.length,
      sockets: [],
      error: `${label}: lsof IP socket probe errored for PID ${pid} (signal=${String(
        ipProbe.signal
      )}, err=${ipProbe.error?.message ?? 'unknown'})`
    };
  }

  const ipStderr = (ipProbe.stderr || '').trim();
  const ipRows = (ipProbe.stdout || '')
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !ln.startsWith('COMMAND'));

  // P1-07 Fail-Closed Invariant:
  // When `lsof -a -p <pid> -i` returns non-zero (e.g. exit code 1), NEVER treat it as `collected_zero_leak`
  // unless we BOTH confirm:
  //   1. Target PID is STILL alive right after `ipProbe` (did NOT vanish between Step 1 and Step 2!);
  //   2. `stderr` has zero error output!
  const pidStillAliveAfterIpProbe = checkPidAlive(pid);
  if (!pidStillAliveAfterIpProbe) {
    return {
      ok: false,
      outcome: 'pid_missing',
      pid,
      label,
      fdCount: fdRows.length,
      sockets: [],
      error: `${label}: PID ${pid} disappeared during second-pass lsof -i probe (status=${String(
        ipProbe.status
      )})`
    };
  }

  if (ipStderr.length > 0) {
    return {
      ok: false,
      outcome: 'collection_failed',
      pid,
      label,
      fdCount: fdRows.length,
      sockets: [],
      error: `${label}: lsof -i reported stderr error for PID ${pid} (status=${String(
        ipProbe.status
      )}, stderr=${ipStderr})`
    };
  }

  if (ipProbe.status === 0) {
    return {
      ok: true,
      outcome: ipRows.length === 0 ? 'collected_zero_leak' : 'sockets_found',
      pid,
      label,
      fdCount: fdRows.length,
      sockets: ipRows,
      error: null
    };
  }

  // On macOS, `lsof -w -b -nP -a -p <live_pid> -i` exits with code 1, empty stdout, and empty stderr
  // strictly when the verified-still-alive PID legitimately has 0 IP sockets.
  if (ipProbe.status === 1 && ipRows.length === 0) {
    return {
      ok: true,
      outcome: 'collected_zero_leak',
      pid,
      label,
      fdCount: fdRows.length,
      sockets: [],
      error: null
    };
  }

  return {
    ok: false,
    outcome: 'collection_failed',
    pid,
    label,
    fdCount: fdRows.length,
    sockets: [],
    error: `${label}: unexpected lsof -i exit status ${String(ipProbe.status)} (stderr=${ipStderr})`
  };
}

function isPureLoopbackLsofLine(line: string): boolean {
  const tokens = line.split(/\s+/);
  const nameToken = tokens.find(
    (tok) =>
      tok.includes(':') &&
      (tok.includes('127.0.0.1') ||
        tok.includes('[::1]') ||
        tok.includes('->') ||
        /^\d+\.\d+\.\d+\.\d+:\d+$/.test(tok) ||
        tok.startsWith('*:'))
  );
  if (!nameToken) {
    return false;
  }
  const endpoints = nameToken.split('->');
  return endpoints.every((ep) => ep.startsWith('127.0.0.1:') || ep.startsWith('[::1]:'));
}

function isPassiveNetworkServiceMdnsSocket(processType: string, line: string): boolean {
  const allowedMdnsOwner = processType === 'Utility' || processType === 'Browser';
  return allowedMdnsOwner && !line.includes('->') && /\bUDP\s+\*:\d+$/.test(line.trim());
}

async function sampleWholeMachineFootprintViaCli(
  manager: CageBrowserManager,
  engineClient: EngineHostClient
): Promise<FootprintCliSample> {
  const kernelSnap = await manager.sampleMemoryFootprint();
  const electronPids = Array.from(
    new Set(
      app
        .getAppMetrics()
        .map((m) => m.pid)
        .filter((p): p is number => typeof p === 'number' && p > 0)
    )
  );
  const daemonPid = engineClient.daemonPid ?? kernelSnap.daemonPid;
  const vmServicePid = kernelSnap.vmServicePid;

  const targetPids = Array.from(
    new Set(
      [...electronPids, daemonPid, vmServicePid].filter(
        (p): p is number => typeof p === 'number' && p > 0
      )
    )
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-footprint-44-'));
  const jsonOutPath = path.join(tmpDir, 'footprint.json');
  const perPidFootprintBytes: Record<string, number> = {};
  let jsonParsed = false;

  try {
    const args: string[] = ['--noCategories', '--format', 'bytes', '-j', jsonOutPath];
    for (const pid of targetPids) {
      args.push('-p', String(pid));
    }
    try {
      execFileSync('/usr/bin/footprint', args, {
        encoding: 'utf8',
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch {
      // `/usr/bin/footprint` may exit non-zero when one of `-p` is a SIP-protected Apple XPC service
      // (`com.apple.Virtualization.VirtualMachine`) while still writing JSON or partial output;
      // if JSON was not written, re-run excluding SIP XPC PID and supply kernel `ri_phys_footprint` for VM XPC.
    }

    if (!fs.existsSync(jsonOutPath)) {
      const userSpacePids = targetPids.filter((p) => p !== vmServicePid);
      if (userSpacePids.length > 0) {
        const retryArgs = ['--noCategories', '--format', 'bytes', '-j', jsonOutPath];
        for (const pid of userSpacePids) {
          retryArgs.push('-p', String(pid));
        }
        try {
          execFileSync('/usr/bin/footprint', retryArgs, {
            encoding: 'utf8',
            timeout: 15000,
            stdio: ['ignore', 'pipe', 'pipe']
          });
        } catch {
          // Ignore and check file below
        }
      }
    }

    if (fs.existsSync(jsonOutPath)) {
      const parsed = JSON.parse(fs.readFileSync(jsonOutPath, 'utf8')) as {
        processes?: Array<{
          pid?: number;
          footprint?: number;
          auxiliary?: { phys_footprint?: number };
        }>;
      };
      if (Array.isArray(parsed.processes)) {
        jsonParsed = true;
        for (const proc of parsed.processes) {
          if (typeof proc.pid === 'number' && proc.pid > 0) {
            const bytes =
              typeof proc.auxiliary?.phys_footprint === 'number' && proc.auxiliary.phys_footprint > 0
                ? proc.auxiliary.phys_footprint
                : typeof proc.footprint === 'number' && proc.footprint > 0
                  ? proc.footprint
                  : 0;
            if (bytes > 0) {
              perPidFootprintBytes[String(proc.pid)] = bytes;
            }
          }
        }
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Sum Electron PIDs from `/usr/bin/footprint` (falling back to kernel `proc_pid_rusage` if any child exited/protected)
  let cliElectronBytes = 0;
  let capturedElectronCount = 0;
  for (const pid of electronPids) {
    const b = perPidFootprintBytes[String(pid)];
    if (typeof b === 'number' && b > 0) {
      cliElectronBytes += b;
      capturedElectronCount += 1;
    }
  }
  if (capturedElectronCount === 0 || cliElectronBytes < kernelSnap.electronPhysFootprintBytes * 0.8) {
    cliElectronBytes = Math.max(cliElectronBytes, kernelSnap.electronPhysFootprintBytes);
  }

  const cliDaemonBytes =
    daemonPid && perPidFootprintBytes[String(daemonPid)] > 0
      ? perPidFootprintBytes[String(daemonPid)]
      : kernelSnap.daemonPhysFootprintBytes;

  // Apple's `com.apple.Virtualization.VirtualMachine` is a platform XPC binary; if non-root `/usr/bin/footprint`
  // could not attach Mach task port due to SIP, strictly include kernel `ri_phys_footprint` (`proc_pid_rusage`)!
  const cliVmBytes =
    vmServicePid && perPidFootprintBytes[String(vmServicePid)] > 0
      ? perPidFootprintBytes[String(vmServicePid)]
      : kernelSnap.vmServicePhysFootprintBytes;
  if (vmServicePid && !perPidFootprintBytes[String(vmServicePid)] && cliVmBytes > 0) {
    perPidFootprintBytes[String(vmServicePid)] = cliVmBytes;
  }

  const electronFootprintMB = Number((cliElectronBytes / (1024 * 1024)).toFixed(2));
  const daemonFootprintMB = Number((cliDaemonBytes / (1024 * 1024)).toFixed(2));
  const vmServiceFootprintMB = Number((cliVmBytes / (1024 * 1024)).toFixed(2));
  const totalFootprintMB = Number(
    ((cliElectronBytes + cliDaemonBytes + cliVmBytes) / (1024 * 1024)).toFixed(2)
  );
  const strictMaxTotalFootprintMB = Number(
    Math.max(totalFootprintMB, kernelSnap.totalPhysFootprintMB).toFixed(2)
  );
  const budgetLimitMB = 2867.2; // 2.8 GiB = 2.8 * 1024 MiB = 2867.2 MiB

  return {
    invokedPath: '/usr/bin/footprint',
    jsonParsed,
    perPidFootprintBytes,
    electronFootprintMB,
    daemonFootprintMB,
    vmServiceFootprintMB,
    totalFootprintMB,
    kernelRusageSnapshot: kernelSnap,
    strictMaxTotalFootprintMB,
    budgetLimitMB,
    withinBudget:
      strictMaxTotalFootprintMB > 0 &&
      vmServiceFootprintMB > 0 &&
      electronFootprintMB > 0 &&
      daemonFootprintMB > 0 &&
      strictMaxTotalFootprintMB <= budgetLimitMB
  };
}

async function probeWebEnvironmentAndFingerprints(
  wc: WebContents,
  probeJsonUrl: string,
  iframeUrl: string
): Promise<Omit<CageRedBlueWebProbe, 'hostLeakTokensDetected'>> {
  const script = `(async () => {
    function fnv1aHex(bytesLike) {
      let h1 = 0x811c9dc5 >>> 0;
      let h2 = 0x01000193 >>> 0;
      for (let i = 0; i < bytesLike.length; i++) {
        const b = bytesLike[i] & 0xff;
        h1 ^= b;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= (b + (i & 0xff)) & 0xff;
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
      }
      return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
    }

    function strHash(str) {
      const out = new Uint8Array(str.length);
      for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
      return fnv1aHex(out);
    }

    function sampleCanvas2d(doc) {
      const c = doc.createElement('canvas');
      c.width = 220;
      c.height = 60;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#112233';
      ctx.fillRect(0, 0, 220, 60);
      ctx.fillStyle = '#10b981';
      ctx.font = '16px sans-serif';
      ctx.fillText('Gulugulu-4.4-RedBlue-Shield', 10, 34);
      ctx.strokeStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(180, 30, 18, 0, Math.PI * 2);
      ctx.stroke();
      const dataUrl = c.toDataURL('image/png');
      const img = ctx.getImageData(0, 0, 220, 60);
      return {
        toDataUrlHash: strHash(dataUrl),
        imageDataHash: fnv1aHex(img.data)
      };
    }

    function sampleWebgl(doc, kind) {
      const c = doc.createElement('canvas');
      c.width = 64;
      c.height = 64;
      const gl = c.getContext(kind, { preserveDrawingBuffer: true });
      if (!gl) return { pixelsHash: 'unavailable', renderer: 'unavailable' };
      gl.viewport(0, 0, 64, 64);
      gl.clearColor(0.18, 0.42, 0.31, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const vs = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(vs, 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }');
      gl.compileShader(vs);
      const fs = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(fs, 'precision mediump float; void main(){ gl_FragColor = vec4(0.12, 0.74, 0.52, 1.0); }');
      gl.compileShader(fs);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.8, -0.8, 0.8, -0.8, 0.0, 0.8]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'p');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const pixels = new Uint8Array(64 * 64 * 4);
      gl.readPixels(0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
      return {
        pixelsHash: fnv1aHex(pixels),
        renderer
      };
    }

    async function sampleAudio() {
      const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const ctx = new OfflineCtx(1, 4096, 44100);
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 10000;
      const comp = ctx.createDynamicsCompressor();
      osc.connect(comp);
      comp.connect(ctx.destination);
      osc.start(0);
      const rendered = await ctx.startRendering();
      const ch = rendered.getChannelData(0);
      const bytes = new Uint8Array(ch.buffer, ch.byteOffset, ch.byteLength);
      return fnv1aHex(bytes);
    }

    let country = null;
    let ip = null;
    let dnsPop = null;
    let socksAtyp = null;
    try {
      const r = await fetch(${JSON.stringify(probeJsonUrl)}, { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        country = j.country || null;
        ip = j.ip || null;
        dnsPop = j.dns_pop || null;
        socksAtyp = j.socks_atyp || null;
      }
    } catch (_) {}

    const timezoneDefault = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timezoneEmptyArray = new Intl.DateTimeFormat([]).resolvedOptions().timeZone;
    const navigatorLanguage = navigator.language;
    const navigatorLanguages = Array.from(navigator.languages || []);

    const intlDefaultLocales = {
      DateTimeFormat: new Intl.DateTimeFormat().resolvedOptions().locale,
      NumberFormat: new Intl.NumberFormat().resolvedOptions().locale,
      Collator: new Intl.Collator().resolvedOptions().locale,
      PluralRules: new Intl.PluralRules().resolvedOptions().locale,
      RelativeTimeFormat: new Intl.RelativeTimeFormat().resolvedOptions().locale,
      ListFormat: new Intl.ListFormat().resolvedOptions().locale,
      Segmenter: new Intl.Segmenter().resolvedOptions().locale,
      DisplayNames: new Intl.DisplayNames(undefined, { type: 'region' }).resolvedOptions().locale
    };

    const intlEmptyArrayLocales = {
      DateTimeFormat: new Intl.DateTimeFormat([]).resolvedOptions().locale,
      NumberFormat: new Intl.NumberFormat([]).resolvedOptions().locale,
      Collator: new Intl.Collator([]).resolvedOptions().locale,
      PluralRules: new Intl.PluralRules([]).resolvedOptions().locale,
      RelativeTimeFormat: new Intl.RelativeTimeFormat([]).resolvedOptions().locale,
      ListFormat: new Intl.ListFormat([]).resolvedOptions().locale,
      Segmenter: new Intl.Segmenter([]).resolvedOptions().locale,
      DisplayNames: new Intl.DisplayNames([], { type: 'region' }).resolvedOptions().locale
    };

    const worker = await new Promise((resolve) => {
      try {
        const src = "self.onmessage = () => { self.postMessage({ ok: true, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, dtfEmptyLocale: new Intl.DateTimeFormat([]).resolvedOptions().locale, nfEmptyLocale: new Intl.NumberFormat([]).resolvedOptions().locale, language: navigator.language, languages: Array.from(navigator.languages || []), error: null }); };";
        const blob = new Blob([src], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        const w = new Worker(url);
        const t = setTimeout(() => {
          try { w.terminate(); URL.revokeObjectURL(url); } catch (_) {}
          resolve({ ok: false, timezone: '', dtfEmptyLocale: '', nfEmptyLocale: '', language: '', languages: [], error: 'worker_timeout' });
        }, 4000);
        w.onmessage = (ev) => {
          clearTimeout(t);
          try { w.terminate(); URL.revokeObjectURL(url); } catch (_) {}
          resolve(ev.data);
        };
        w.onerror = (err) => {
          clearTimeout(t);
          try { w.terminate(); URL.revokeObjectURL(url); } catch (_) {}
          resolve({ ok: false, timezone: '', dtfEmptyLocale: '', nfEmptyLocale: '', language: '', languages: [], error: String(err && err.message ? err.message : err) });
        };
        w.postMessage('probe');
      } catch (e) {
        resolve({ ok: false, timezone: '', dtfEmptyLocale: '', nfEmptyLocale: '', language: '', languages: [], error: String(e) });
      }
    });

    const iframe = await new Promise((resolve) => {
      const f = document.createElement('iframe');
      f.style.width = '120px';
      f.style.height = '80px';
      f.style.position = 'fixed';
      f.style.left = '-9999px';
      const cleanup = () => { try { f.remove(); } catch (_) {} };
      const t = setTimeout(() => {
        cleanup();
        resolve({ ok: false, timezone: '', dtfEmptyLocale: '', language: '', canvas2dHash: '', webglReadPixelsHash: '', error: 'iframe_timeout' });
      }, 6000);
      f.onload = () => {
        clearTimeout(t);
        try {
          const w = f.contentWindow;
          const d = f.contentDocument;
          const c2d = sampleCanvas2d(d);
          const wgl = sampleWebgl(d, 'webgl');
          const out = {
            ok: true,
            timezone: new w.Intl.DateTimeFormat([]).resolvedOptions().timeZone,
            dtfEmptyLocale: new w.Intl.DateTimeFormat([]).resolvedOptions().locale,
            language: w.navigator.language,
            canvas2dHash: c2d.toDataUrlHash,
            webglReadPixelsHash: wgl.pixelsHash,
            error: null
          };
          cleanup();
          resolve(out);
        } catch (err) {
          cleanup();
          resolve({ ok: false, timezone: '', dtfEmptyLocale: '', language: '', canvas2dHash: '', webglReadPixelsHash: '', error: String(err) });
        }
      };
      f.src = ${JSON.stringify(iframeUrl)};
      document.body.appendChild(f);
    });

    const c2dMain = sampleCanvas2d(document);
    const wgl1Main = sampleWebgl(document, 'webgl');
    const wgl2Main = sampleWebgl(document, 'webgl2');
    const audioChannelHash = await sampleAudio();

    const geolocationErrorCode = await new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(-1);
      const t = setTimeout(() => resolve(3), 1500);
      navigator.geolocation.getCurrentPosition(
        () => { clearTimeout(t); resolve(0); },
        (err) => { clearTimeout(t); resolve(err.code); },
        { timeout: 1000, maximumAge: 0 }
      );
    });

    const webrtcLeakCount = await new Promise((resolve) => {
      const leaked = [];
      const ipv4Re = /\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b/;
      try {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:8.8.8.8:3478' }] });
        pc.createDataChannel('rb44');
        const finish = () => { try { pc.close(); } catch (_) {} resolve(leaked.length); };
        const t = setTimeout(finish, 600);
        pc.onicecandidate = (ev) => {
          if (ev.candidate && ev.candidate.candidate) {
            const parts = ev.candidate.candidate.trim().split(/\\s+/);
            const addr = parts.length > 4 ? parts[4] : '';
            const isMdns = addr.endsWith('.local') && !ipv4Re.test(addr) && !addr.includes(':');
            if (!isMdns) leaked.push(ev.candidate.candidate);
          } else if (!ev.candidate) {
            clearTimeout(t);
            finish();
          }
        };
        pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => { clearTimeout(t); finish(); });
      } catch (_) {
        resolve(0);
      }
    });

    return {
      country,
      ip,
      dnsPop,
      socksAtyp,
      timezoneDefault,
      timezoneEmptyArray,
      navigatorLanguage,
      navigatorLanguages,
      intlDefaultLocales,
      intlEmptyArrayLocales,
      worker,
      iframe,
      canvas2dToDataUrlHash: c2dMain.toDataUrlHash,
      canvas2dImageDataHash: c2dMain.imageDataHash,
      webglReadPixelsHash: wgl1Main.pixelsHash,
      webglRenderer: wgl1Main.renderer,
      webgl2ReadPixelsHash: wgl2Main.pixelsHash,
      audioChannelHash,
      webrtcLeakCount,
      geolocationErrorCode
    };
  })()`;

  return wc.executeJavaScript(script, true);
}

async function runRedBlue4CountrySuite(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  errors: string[];
}): Promise<Step44RedBlueReport> {
  const { engineClient, manager, profileStore, errors } = params;

  const hostTZ = process.env.TZ ?? '';
  const hostLANG = process.env.LANG ?? '';
  const hostLCALL = process.env.LC_ALL ?? '';
  const verifiedNonTargetUkHost =
    hostTZ === 'Europe/London' &&
    hostLANG === 'en_GB.UTF-8' &&
    hostLCALL === 'en_GB.UTF-8';
  if (!verifiedNonTargetUkHost) {
    errors.push(
      `Host environment must be explicitly set to non-target UK (TZ=Europe/London LANG=en_GB.UTF-8 LC_ALL=en_GB.UTF-8), got TZ='${hostTZ}' LANG='${hostLANG}' LC_ALL='${hostLCALL}'`
    );
  }

  // Remove any pre-seeded demo profiles so only our 4 target cages run concurrently
  for (const existing of [...profileStore.listProfiles()]) {
    await manager.deleteCageProfile(existing.id).catch(() => {});
  }

  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-step44-ws-'));
  const spawnedProxyIds: string[] = [];
  const createdPtySessionIds: string[] = [];

  const targetSpecs = [
    {
      id: 'cage-in-44',
      name: 'India Pro',
      countryCode: 'IN',
      countryName: 'India',
      flag: '🇮🇳',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      acceptLanguage: 'en-IN,en;q=0.9',
      mountName: 'proj-in',
      secretToken: 'GULU_44_SECRET_INDIA_MUMBAI'
    },
    {
      id: 'cage-us-44',
      name: 'US AI Ultra',
      countryCode: 'US',
      countryName: 'United States',
      flag: '🇺🇸',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      acceptLanguage: 'en-US,en;q=0.9',
      mountName: 'proj-us',
      secretToken: 'GULU_44_SECRET_US_LOS_ANGELES'
    },
    {
      id: 'cage-jp-44',
      name: 'Japan Studio',
      countryCode: 'JP',
      countryName: 'Japan',
      flag: '🇯🇵',
      timezone: 'Asia/Tokyo',
      locale: 'ja-JP',
      acceptLanguage: 'ja-JP,ja;q=0.9,en;q=0.8',
      mountName: 'proj-jp',
      secretToken: 'GULU_44_SECRET_JAPAN_TOKYO'
    },
    {
      id: 'cage-fr-44',
      name: 'France Lab',
      countryCode: 'FR',
      countryName: 'France',
      flag: '🇫🇷',
      timezone: 'Europe/Paris',
      locale: 'fr-FR',
      acceptLanguage: 'fr-FR,fr;q=0.9,en;q=0.8',
      mountName: 'proj-fr',
      secretToken: 'GULU_44_SECRET_FRANCE_PARIS'
    }
  ] as const;

  const expectedByCage = new Map<
    string,
    (typeof targetSpecs)[number] & {
      mockProxyId: string;
      proxyPort: number;
      expectedExitIp: string;
      expectedDnsPop: string;
      hostDir: string;
    }
  >();

  const dnsPopByRegion: Record<string, string> = {
    IN: 'BOM-India',
    US: 'LAX-UnitedStates',
    JP: 'TYO-Japan',
    FR: 'CDG-France'
  };

  try {
    // 1. Spawn 4 isolated Mock SOCKS5 proxies & create 4 cages with exclusive VirtioFS directories
    for (const spec of targetSpecs) {
      const mock = await engineClient.spawnDynamicMockProxy({
        region: spec.countryCode,
        timezone: spec.timezone
      });
      spawnedProxyIds.push(mock.id);

      const hostDir = path.join(wsRoot, spec.mountName);
      fs.mkdirSync(hostDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(hostDir, 'secret.txt'), `${spec.secretToken}\n`, 'utf8');

      await manager.createCageProfile({
        id: spec.id,
        name: spec.name,
        countryCode: spec.countryCode,
        countryName: spec.countryName,
        timezone: spec.timezone,
        locale: spec.locale,
        acceptLanguage: spec.acceptLanguage,
        startUrl: MOCK_INSPECT_URL,
        proxy: {
          mode: 'single',
          protocol: 'socks5',
          host: '127.0.0.1',
          port: mock.port,
          clearPassword: true
        },
        workspaceMounts: [
          {
            name: spec.mountName,
            hostPath: hostDir,
            readOnly: false
          }
        ]
      });

      expectedByCage.set(spec.id, {
        ...spec,
        mockProxyId: mock.id,
        proxyPort: mock.port,
        expectedExitIp: mock.exit_ip,
        expectedDnsPop: dnsPopByRegion[spec.countryCode],
        hostDir
      });
    }

    // 2. Activate all 4 cages concurrently (WebContentsView + 5-NS Linux Container + VirtioFS + PTY)
    for (const spec of targetSpecs) {
      const preflight = await manager.activateCage(spec.id, MOCK_INSPECT_URL);
      if (!preflight.ok || preflight.blocked) {
        throw new Error(
          `Failed activating ${spec.id} (${spec.countryCode}): ${preflight.code} - ${preflight.reason}`
        );
      }
      const ptySession = await manager.ptyManager.createSession({
        cageId: spec.id,
        preset: 'bash',
        cols: 100,
        rows: 28
      });
      createdPtySessionIds.push(ptySession.sessionId);
    }

    // Wait for all 4 WebContentsViews to finish loading while all 4 remain un-hibernated
    await Promise.all(
      targetSpecs.map(async (spec) => {
        const managed = manager.findManagedCage(spec.id);
        if (!managed || managed.hibernated || managed.tabs.length === 0) {
          throw new Error(`Cage ${spec.id} does not have an active live WebContentsView tab`);
        }
        await waitForWebContentsLoaded(managed.tabs[0].view.webContents);
      })
    );

    // Query engine.status to confirm guest VM status and distinct per-cage /etc/machine-id values
    const engineStat = await engineClient.call<{
      guest_status?: { machine_id?: string };
    }>('engine.status', {});
    const rootVmMachineId = String(engineStat?.guest_status?.machine_id ?? '').trim().toLowerCase();

    // 3. Launch a 127.0.0.1:18944 loopback HTTP responder ONLY inside Cage 1 (IN) netns
    await engineClient.execInCage({
      cage_id: 'cage-in-44',
      argv: [
        '/bin/sh',
        '-c',
        `nohup /usr/bin/python3 -S -c '
import http.server, socketserver
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        b = b"IN_LOOPBACK_ONLY_44"
        self.send_response(200)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def log_message(self, *a): pass
socketserver.TCPServer.allow_reuse_address = True
with socketserver.TCPServer(("127.0.0.1", 18944), H) as s:
    s.serve_forever()
' >/tmp/in-loopback-44.log 2>&1 &
for i in 1 2 3 4 5 6 7 8 9 10; do
  if /usr/bin/python3 -S -c 'import urllib.request; print(urllib.request.urlopen("http://127.0.0.1:18944", timeout=1).read().decode())' 2>/dev/null | grep -q IN_LOOPBACK_ONLY_44; then
    exit 0
  fi
  sleep 0.1
done
exit 1`
      ],
      timeout_s: 8
    });

    // 4. Execute Full-Chain Web + 5-NS Linux Container Red-Blue Probes across ALL 4 CAGES CONCURRENTLY
    const hostHomePath = os.homedir();
    const cageEntries = await Promise.all(
      targetSpecs.map(async (spec): Promise<CageRedBlueAuditEntry> => {
        const exp = expectedByCage.get(spec.id)!;
        const managed = manager.findManagedCage(spec.id)!;
        const wc = managed.tabs[0].view.webContents;
        const failures: string[] = [];

        const [rawWeb, curlExec, envExec] = await Promise.all([
          probeWebEnvironmentAndFingerprints(
            wc,
            MOCK_JSON_URL,
            `${MOCK_INSPECT_URL}?subframe=${spec.countryCode}`
          ),
          engineClient.execInCage({
            cage_id: spec.id,
            argv: ['curl', '-fsS', '--connect-timeout', '4', '--max-time', '6', MOCK_JSON_URL],
            timeout_s: 10
          }),
          engineClient.execInCage({
            cage_id: spec.id,
            argv: [
              '/usr/bin/python3',
              '-S',
              '-c',
              `import hashlib, json, os, subprocess, urllib.request
def sh(cmd):
    return subprocess.check_output(cmd, text=True).strip()
def sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest() if os.path.isfile(p) else ""
loopback_res = "UNREACHABLE"
try:
    loopback_res = urllib.request.urlopen("http://127.0.0.1:18944", timeout=1.2).read().decode("utf-8").strip()
except Exception:
    loopback_res = "UNREACHABLE"
ws_entries = sorted(os.listdir("/workspace")) if os.path.isdir("/workspace") else []
secret_path = "/workspace/${spec.mountName}/secret.txt"
secret_val = open(secret_path, "r", encoding="utf-8").read().strip() if os.path.isfile(secret_path) else ""
host_home_exists = os.path.exists(${JSON.stringify(hostHomePath)})
zone_file = "/usr/share/zoneinfo/${spec.timezone}"
lt_sha = sha("/etc/localtime")
zone_sha = sha(zone_file)
lt_desc = zone_file if (lt_sha and lt_sha == zone_sha) else os.path.realpath("/etc/localtime")
print(json.dumps({
    "date_z": sh(["date", "+%Z"]),
    "date_off": sh(["date", "+%:z"]),
    "localtime": lt_desc,
    "lang": os.environ.get("LANG", ""),
    "machine_id": open("/etc/machine-id", "r", encoding="utf-8").read().strip(),
    "loopback": loopback_res,
    "workspaces": ws_entries,
    "secret": secret_val,
    "host_home": host_home_exists,
}))`
            ],
            timeout_s: 10
          })
        ]);

        const mockMetricsResp = await engineClient.call<{
          ok: boolean;
          metrics?: { tcpDnsQueries?: number };
        }>('mock_proxy.control', {
          action: 'metrics',
          id: exp.mockProxyId
        });
        const tcpDnsQueries = Number(mockMetricsResp?.metrics?.tcpDnsQueries ?? 0);

        let curlParsed: { country?: string; ip?: string; dns_pop?: string } = {};
        if (curlExec.exit_code === 0) {
          try {
            curlParsed = JSON.parse((curlExec.stdout || '{}').trim());
          } catch {
            failures.push(`Invalid JSON from container curl: ${curlExec.stdout}`);
          }
        } else {
          failures.push(`Container curl exited ${curlExec.exit_code}: ${curlExec.stderr}`);
        }

        const envParsed =
          envExec.exit_code === 0
            ? (JSON.parse((envExec.stdout || '{}').trim()) as {
                date_z: string;
                date_off: string;
                localtime: string;
                lang: string;
                machine_id: string;
                loopback: string;
                workspaces: string[];
                secret: string;
                host_home: boolean;
              })
            : {
                date_z: '',
                date_off: '',
                localtime: '',
                lang: '',
                machine_id: '',
                loopback: 'ERROR',
                workspaces: [],
                secret: '',
                host_home: true
              };

        const webLeakTokens = detectHostLeakTokens(
          [
            rawWeb.timezoneDefault,
            rawWeb.timezoneEmptyArray,
            rawWeb.navigatorLanguage,
            ...rawWeb.navigatorLanguages,
            ...Object.values(rawWeb.intlDefaultLocales),
            ...Object.values(rawWeb.intlEmptyArrayLocales),
            rawWeb.worker.timezone,
            rawWeb.worker.dtfEmptyLocale,
            rawWeb.worker.nfEmptyLocale,
            rawWeb.worker.language,
            ...rawWeb.worker.languages,
            rawWeb.iframe.timezone,
            rawWeb.iframe.dtfEmptyLocale,
            rawWeb.iframe.language
          ],
          spec.timezone === 'Europe/Paris'
        );

        const guestLeakTokens = detectHostLeakTokens(
          [
            envParsed.date_z,
            envParsed.localtime,
            envParsed.lang
          ],
          spec.timezone === 'Europe/Paris'
        );

        const web: CageRedBlueWebProbe = {
          ...rawWeb,
          hostLeakTokensDetected: webLeakTokens
        };

        const guest: CageRedBlueGuestProbe = {
          curlOk: curlExec.exit_code === 0,
          country: curlParsed.country ?? null,
          ip: curlParsed.ip ?? null,
          dnsPop: curlParsed.dns_pop ?? null,
          tcpDnsQueries,
          dateZoneAbbr: envParsed.date_z,
          dateIsoOffset: envParsed.date_off,
          localtimeTarget: envParsed.localtime,
          langEnv: envParsed.lang,
          machineId: envParsed.machine_id.toLowerCase(),
          inFiveNamespaces: Boolean(envExec.in_five_namespaces),
          loopback18944Probe: envParsed.loopback,
          visibleWorkspaces: envParsed.workspaces,
          secretContentRead: envParsed.secret,
          hostHomeAccessible: Boolean(envParsed.host_home),
          hostLeakTokensDetected: guestLeakTokens
        };

        // Strict Per-Cage Redline Validations
        const expectedLangPrefix = spec.locale.split('-')[0].toLowerCase();
        if (web.country !== spec.countryCode || web.ip !== exp.expectedExitIp) {
          failures.push(
            `Web exit mismatch: expected ${spec.countryCode}/${exp.expectedExitIp}, got ${web.country}/${web.ip}`
          );
        }
        if (web.dnsPop !== exp.expectedDnsPop) {
          failures.push(`Web DNS PoP mismatch: expected ${exp.expectedDnsPop}, got ${web.dnsPop}`);
        }
        if (web.timezoneDefault !== spec.timezone || web.timezoneEmptyArray !== spec.timezone) {
          failures.push(
            `Web timezone mismatch: expected ${spec.timezone}, got default=${web.timezoneDefault} emptyArr=${web.timezoneEmptyArray}`
          );
        }
        if (web.navigatorLanguage.toLowerCase() !== spec.locale.toLowerCase()) {
          failures.push(`navigator.language mismatch: expected ${spec.locale}, got ${web.navigatorLanguage}`);
        }
        for (const [ctor, loc] of Object.entries(web.intlDefaultLocales)) {
          if (!loc.toLowerCase().startsWith(expectedLangPrefix) && loc.toLowerCase() !== spec.locale.toLowerCase()) {
            failures.push(`Intl.${ctor}() locale mismatch: expected ${spec.locale}, got ${loc}`);
          }
        }
        for (const [ctor, loc] of Object.entries(web.intlEmptyArrayLocales)) {
          if (loc.toLowerCase() !== spec.locale.toLowerCase() && !loc.toLowerCase().startsWith(expectedLangPrefix)) {
            failures.push(`Intl.${ctor}([]) locale bypass detected: expected ${spec.locale}, got ${loc}`);
          }
        }
        if (
          !web.worker.ok ||
          web.worker.timezone !== spec.timezone ||
          !web.worker.dtfEmptyLocale.toLowerCase().startsWith(expectedLangPrefix) ||
          !web.worker.language.toLowerCase().startsWith(expectedLangPrefix)
        ) {
          failures.push(`Web Worker timezone/locale mismatch: ${JSON.stringify(web.worker)}`);
        }
        if (
          !web.iframe.ok ||
          web.iframe.timezone !== spec.timezone ||
          !web.iframe.dtfEmptyLocale.toLowerCase().startsWith(expectedLangPrefix) ||
          web.iframe.canvas2dHash !== web.canvas2dToDataUrlHash ||
          web.iframe.webglReadPixelsHash !== web.webglReadPixelsHash
        ) {
          failures.push(`Subframe iframe timezone/locale/fingerprint mismatch: ${JSON.stringify(web.iframe)}`);
        }
        if (web.webrtcLeakCount !== 0) {
          failures.push(`WebRTC non-proxied UDP leaked ${web.webrtcLeakCount} candidate(s)`);
        }
        if (web.geolocationErrorCode !== 1) {
          failures.push(`Geolocation must be PERMISSION_DENIED (1), got ${web.geolocationErrorCode}`);
        }
        if (webLeakTokens.length > 0) {
          failures.push(`Host UK/CN feature leaked in WebContentsView: ${webLeakTokens.join('; ')}`);
        }

        // Guest 5-NS Container assertions
        if (!guest.curlOk || guest.country !== spec.countryCode || guest.ip !== exp.expectedExitIp) {
          failures.push(
            `Linux 5-NS container exit mismatch: expected ${spec.countryCode}/${exp.expectedExitIp}, got ${guest.country}/${guest.ip}`
          );
        }
        if (guest.dnsPop !== exp.expectedDnsPop || guest.tcpDnsQueries < 1) {
          failures.push(
            `Linux 5-NS remote TCP DNS mismatch: dnsPop=${guest.dnsPop} (expected ${exp.expectedDnsPop}), tcpDnsQueries=${guest.tcpDnsQueries}`
          );
        }
        if (!guest.inFiveNamespaces) {
          failures.push('Guest command did not enter all 5 Linux namespaces');
        }
        if (!guest.localtimeTarget.endsWith(spec.timezone)) {
          failures.push(
            `Container /etc/localtime target '${guest.localtimeTarget}' does not match '${spec.timezone}'`
          );
        }
        if (!/^[0-9a-f]{32}$/.test(guest.machineId) || (rootVmMachineId && guest.machineId === rootVmMachineId)) {
          failures.push(`Invalid or un-isolated container /etc/machine-id '${guest.machineId}'`);
        }
        if (spec.id === 'cage-in-44') {
          if (guest.loopback18944Probe !== 'IN_LOOPBACK_ONLY_44') {
            failures.push(`Cage IN failed reaching its own 127.0.0.1:18944 listener (${guest.loopback18944Probe})`);
          }
        } else if (guest.loopback18944Probe !== 'UNREACHABLE') {
          failures.push(
            `CRITICAL CROSS-CAGE LOOPBACK ESCAPE: ${spec.id} reached Cage IN 127.0.0.1:18944 (${guest.loopback18944Probe})`
          );
        }
        if (
          guest.visibleWorkspaces.length !== 1 ||
          guest.visibleWorkspaces[0] !== spec.mountName ||
          guest.secretContentRead !== spec.secretToken
        ) {
          failures.push(
            `VirtioFS /workspace isolation failed in ${spec.id}: visible=${JSON.stringify(guest.visibleWorkspaces)}, secret='${guest.secretContentRead}'`
          );
        }
        if (guest.hostHomeAccessible) {
          failures.push(`CRITICAL: Host $HOME (${hostHomePath}) accessible inside ${spec.id}`);
        }
        if (guestLeakTokens.length > 0) {
          failures.push(`Host UK/CN feature leaked inside Linux container: ${guestLeakTokens.join('; ')}`);
        }

        return {
          cageId: spec.id,
          expectedCountry: spec.countryCode,
          expectedTimezone: spec.timezone,
          expectedLocale: spec.locale,
          expectedExitIp: exp.expectedExitIp,
          expectedDnsPop: exp.expectedDnsPop,
          expectedWorkspaceName: spec.mountName,
          web,
          guest,
          passed: failures.length === 0,
          failures
        };
      })
    );

    for (const entry of cageEntries) {
      for (const f of entry.failures) {
        errors.push(`[${entry.cageId}/${entry.expectedCountry}] ${f}`);
      }
    }

    // 5. Pairwise Uniqueness across all 4 active cages
    const exitIpsDistinct4 = new Set(cageEntries.map((c) => c.web.ip)).size === 4;
    const dnsPopsDistinct4 = new Set(cageEntries.map((c) => c.web.dnsPop)).size === 4;
    const canvas2dDistinct4 = new Set(cageEntries.map((c) => c.web.canvas2dToDataUrlHash)).size === 4;
    const webglReadPixelsDistinct4 =
      new Set(cageEntries.map((c) => c.web.webglReadPixelsHash)).size === 4;
    const webgl2ReadPixelsDistinct4 =
      new Set(cageEntries.map((c) => c.web.webgl2ReadPixelsHash)).size === 4;
    const audioDistinct4 = new Set(cageEntries.map((c) => c.web.audioChannelHash)).size === 4;
    const machineIdsDistinct4 = new Set(cageEntries.map((c) => c.guest.machineId)).size === 4;
    const zeroHostLeakAcrossAll4 = cageEntries.every(
      (c) => c.web.hostLeakTokensDetected.length === 0 && c.guest.hostLeakTokensDetected.length === 0
    );

    if (!exitIpsDistinct4) errors.push('4 cages did not produce 4 pairwise distinct exit IPs');
    if (!dnsPopsDistinct4) errors.push('4 cages did not produce 4 pairwise distinct remote DNS PoPs');
    if (!canvas2dDistinct4) errors.push('4 cages did not produce 4 pairwise distinct Canvas 2D hashes');
    if (!webglReadPixelsDistinct4) {
      errors.push('4 cages did not produce 4 pairwise distinct WebGL readPixels hashes');
    }
    if (!webgl2ReadPixelsDistinct4) {
      errors.push('4 cages did not produce 4 pairwise distinct WebGL2 readPixels hashes');
    }
    if (!audioDistinct4) errors.push('4 cages did not produce 4 pairwise distinct AudioContext hashes');
    if (!machineIdsDistinct4) {
      errors.push('4 cages did not produce 4 pairwise distinct Linux /etc/machine-id values');
    }

    // 6. 4-Cage Full-Function Concurrent Physical Memory Audit (`<= 2.8 GB` / `2867.2 MB`)
    const onlineCageCount = targetSpecs.filter((s) => {
      const m = manager.findManagedCage(s.id);
      return Boolean(m && m.preflightStatus === 'passed' && !m.hibernated && m.tabs.length > 0);
    }).length;
    const activePtyCount = manager.ptyManager.listSessions().length;
    if (onlineCageCount !== 4) {
      errors.push(`Expected 4 concurrently active online cages during memory audit, got ${onlineCageCount}`);
    }
    if (activePtyCount < 4) {
      errors.push(`Expected >= 4 concurrently active PTY sessions during memory audit, got ${activePtyCount}`);
    }

    const memoryAudit = await sampleWholeMachineFootprintViaCli(manager, engineClient);
    if (!memoryAudit.withinBudget) {
      errors.push(
        `4-cage concurrent physical memory exceeded 2.8 GB (2867.2 MB) redline or missing component: strictTotal=${memoryAudit.strictMaxTotalFootprintMB}MB (Electron=${memoryAudit.electronFootprintMB}MB + Daemon=${memoryAudit.daemonFootprintMB}MB + VM=${memoryAudit.vmServiceFootprintMB}MB)`
      );
    }

    // 7. `lsof` Hypervisor & Host Zero-Escape Socket Audit while all 4 cages are online
    const vmServicePid = memoryAudit.kernelRusageSnapshot.vmServicePid;
    const daemonPid = engineClient.daemonPid;
    const electronMetrics = app
      .getAppMetrics()
      .filter((m) => typeof m.pid === 'number' && m.pid > 0);

    const collectionErrors: string[] = [];
    const vmCollect = collectIpSocketsForPid(vmServicePid, 'hypervisor:vmServicePid');
    if (!vmCollect.ok) {
      collectionErrors.push(vmCollect.error ?? 'Failed collecting vmServicePid sockets');
    }
    const hypervisorIpSockets = vmCollect.sockets;

    const daemonCollect = collectIpSocketsForPid(daemonPid, 'daemon:gulugulu-engine-host');
    if (!daemonCollect.ok) {
      collectionErrors.push(daemonCollect.error ?? 'Failed collecting daemonPid sockets');
    }
    const daemonTotalIpSocketCount = daemonCollect.sockets.length;
    if (daemonCollect.ok && daemonTotalIpSocketCount === 0) {
      collectionErrors.push(
        `daemonPid (${String(daemonPid)}) reported 0 total IP sockets while 4 cages & gateways are bound`
      );
    }
    const daemonEscapeSockets = daemonCollect.sockets.filter(
      (ln) => !isPureLoopbackLsofLine(ln)
    );

    const electronEscapeSockets: string[] = [];
    let inspectedLiveElectronCount = 0;
    if (electronMetrics.length === 0) {
      collectionErrors.push('app.getAppMetrics() returned 0 Electron PIDs');
    }
    for (const metric of electronMetrics) {
      const eCollect = collectIpSocketsForPid(
        metric.pid,
        `electron:${metric.type}:${metric.pid}`
      );
      if (!eCollect.ok) {
        const isTransientDeadHelper =
          eCollect.outcome === 'pid_missing' &&
          metric.pid !== process.pid &&
          metric.type !== 'Browser' &&
          !isHostPidAlive(metric.pid);
        if (!isTransientDeadHelper) {
          collectionErrors.push(
            eCollect.error ??
              `Failed collecting sockets for Electron ${metric.type} pid=${metric.pid}`
          );
        }
        continue;
      }
      inspectedLiveElectronCount += 1;
      for (const ln of eCollect.sockets) {
        if (!isPureLoopbackLsofLine(ln) && !isPassiveNetworkServiceMdnsSocket(metric.type, ln)) {
          electronEscapeSockets.push(`pid=${metric.pid}(${metric.type}) ${ln}`);
        }
      }
    }
    if (inspectedLiveElectronCount < 2) {
      collectionErrors.push(
        `Expected >= 2 live Electron processes inspected via lsof, got ${inspectedLiveElectronCount}`
      );
    }

    const rootProbe = await engineClient.call<{
      ok: boolean;
      root_ifaces: string[];
      root_routes: string[];
      probes: Array<{ unreachable: boolean }>;
    }>('engine.root_net_probe', {
      targets: ['1.1.1.1:80', '8.8.8.8:53', '103.21.244.10:443']
    });
    const guestRootZeroNetOk =
      Boolean(rootProbe.ok) &&
      Array.isArray(rootProbe.root_ifaces) &&
      rootProbe.root_ifaces.length === 1 &&
      rootProbe.root_ifaces[0] === 'lo' &&
      Array.isArray(rootProbe.root_routes) &&
      rootProbe.root_routes.length === 0 &&
      Array.isArray(rootProbe.probes) &&
      rootProbe.probes.every((p) => p.unreachable === true);

    const collectionOk = collectionErrors.length === 0;
    const hasSocketLeak =
      hypervisorIpSockets.length > 0 ||
      electronEscapeSockets.length > 0 ||
      daemonEscapeSockets.length > 0 ||
      !guestRootZeroNetOk;
    const auditStatus: Step44SocketAudit['auditStatus'] = !collectionOk
      ? 'collection_failed'
      : hasSocketLeak
        ? 'leak_detected'
        : 'collected_zero_leak';

    const socketAudit: Step44SocketAudit = {
      auditStatus,
      collectionOk,
      collectionErrors,
      vmServicePid,
      daemonPid,
      electronProcessCount: electronMetrics.length,
      inspectedLiveElectronCount,
      daemonTotalIpSocketCount,
      hypervisorIpSockets,
      electronEscapeSockets,
      daemonEscapeSockets,
      guestRootZeroNetOk,
      passed: auditStatus === 'collected_zero_leak'
    };

    if (!socketAudit.passed) {
      errors.push(`Zero-escape socket audit failed (${auditStatus}): ${JSON.stringify(socketAudit)}`);
    }

    return {
      hostEnv: {
        TZ: hostTZ,
        LANG: hostLANG,
        LC_ALL: hostLCALL,
        verifiedNonTargetUkHost
      },
      concurrentOnlineCages: onlineCageCount,
      activePtySessionCount: activePtyCount,
      rootVmMachineId,
      cages: cageEntries,
      pairwiseUniqueness: {
        exitIpsDistinct4,
        dnsPopsDistinct4,
        canvas2dDistinct4,
        webglReadPixelsDistinct4,
        webgl2ReadPixelsDistinct4,
        audioDistinct4,
        machineIdsDistinct4,
        zeroHostLeakAcrossAll4
      },
      memoryAudit,
      socketAudit
    };
  } finally {
    await engineClient
      .execInCage({
        cage_id: 'cage-in-44',
        argv: ['/bin/sh', '-c', 'pkill -f "18944" >/dev/null 2>&1 || true'],
        timeout_s: 3
      })
      .catch(() => {});

    for (const sid of createdPtySessionIds) {
      await manager.ptyManager.closeSessionAsync(sid).catch(() => {});
    }
    for (const pid of spawnedProxyIds) {
      await engineClient.stopDynamicMockProxy(pid).catch(() => {});
    }
    fs.rmSync(wsRoot, { recursive: true, force: true });
  }
}

async function runStandaloneDmgSmokeSuite(params: {
  mainWindow: BrowserWindow;
  onboardingService: EngineOnboardingService;
  getEngineClient: () => EngineHostClient | null;
  getBrowserManager: () => CageBrowserManager | null;
  hasExplicitRepoRoot: boolean;
  userDataDir: string;
  preCapturedConsoleErrors: string[];
  errors: string[];
}): Promise<Step44StandaloneSmokeReport> {
  const {
    mainWindow,
    onboardingService,
    getEngineClient,
    getBrowserManager,
    hasExplicitRepoRoot,
    userDataDir,
    preCapturedConsoleErrors,
    errors
  } = params;

  const isPackaged = app.isPackaged;
  const execPath = process.execPath;
  const appPath = app.getAppPath();
  const resourcesPath = process.resourcesPath;
  const processPathEnv = process.env.PATH ?? '';
  const outsideGitRepoVerified =
    !execPath.includes('/orca/workspaces/') &&
    !execPath.includes('/Projects/gulugulu-cage') &&
    !appPath.includes('/orca/workspaces/') &&
    !appPath.includes('/Projects/gulugulu-cage');

  if (!isPackaged) {
    errors.push('Expected app.isPackaged === true in standalone .dmg smoke test');
  }
  if (hasExplicitRepoRoot) {
    errors.push('Standalone .dmg smoke test must run WITHOUT --repo-root argument');
  }
  if (!outsideGitRepoVerified) {
    errors.push(`Standalone .app path must be completely outside Git repository, got ${execPath}`);
  }

  // 1. Assert Fresh First-Boot Automatic Onboarding & 4/4 Environment Checks (Embedded Virtualization)
  const initialSnap = onboardingService.getStateSnapshot();
  const daemonNotStartedBeforeInstall = getEngineClient() === null;
  const envCheck = await onboardingService.runEnvironmentCheck();
  const expectedEmbeddedEngineHostBin = path.join(resourcesPath, 'bin', 'gulugulu-engine-host');

  const domOnboarding = await waitForDomCondition<{
    wizardExists: boolean;
    checkCount: number;
    allChecksGreen: boolean;
  }>(
    mainWindow,
    `(() => {
      const wizard = document.querySelector('[data-testid="onboarding-wizard"]');
      const cards = Array.from(document.querySelectorAll('[data-testid^="env-check-"]'));
      return {
        wizardExists: Boolean(wizard),
        checkCount: cards.length,
        allChecksGreen: cards.length === 4 && cards.every((el) => el.getAttribute('data-check-ok') === 'true')
      };
    })()`,
    (v) => v.wizardExists && v.checkCount === 4
  );

  if (!initialSnap.onboardingRequired || !initialSnap.onboardingActive || initialSnap.engineInstalled) {
    errors.push(
      `Standalone first boot did not enter Onboarding cleanly: required=${initialSnap.onboardingRequired}, active=${initialSnap.onboardingActive}, installed=${initialSnap.engineInstalled}`
    );
  }
  if (!daemonNotStartedBeforeInstall) {
    errors.push('gulugulu-engine-host started prematurely before Onboarding engine installation');
  }
  if (
    !envCheck.allPassed ||
    envCheck.engineHostBinaryPath !== expectedEmbeddedEngineHostBin ||
    !envCheck.engineHostExists ||
    !envCheck.hasVirtualizationEntitlement ||
    !domOnboarding.allChecksGreen
  ) {
    errors.push(
      `Standalone 4/4 environment check failed: expected embedded '${expectedEmbeddedEngineHostBin}', got ${JSON.stringify(envCheck)}`
    );
  }

  // 2. Download, SHA-256 Verify & Zero-Homebrew Stream-Extract Engine into <userData>/engine/ + Auto-Boot VM (< 2s)
  const tDeploy0 = performance.now();
  const afterDownloadSnap = (await mainWindow.webContents.executeJavaScript(
    `window.gulugulu.onboardingStartDownload()`,
    true
  )) as OnboardingStateSnapshot;
  const deployAndBootElapsedMs = Number((performance.now() - tDeploy0).toFixed(1));

  const expectedUserDataEngineDir = path.join(userDataDir, 'engine');
  const all4ArtifactsPresent = ['manifest.json', 'vmlinuz', 'initrd.img', 'rootfs.ext4'].every((f) =>
    fs.existsSync(path.join(expectedUserDataEngineDir, f))
  );
  const stagingCleaned = !fs.existsSync(path.join(userDataDir, 'engine-staging'));

  const liveClient = getEngineClient();
  const liveManager = getBrowserManager();
  const snapAfterBoot = liveManager?.getSnapshot();
  const vmRunningWithoutRestart = Boolean(
    liveClient && snapAfterBoot?.engineRuntime.vmRunning
  );
  const vmColdBootSeconds = snapAfterBoot?.engineRuntime.coldBootSeconds ?? null;
  const vmColdBootUnder2Seconds =
    typeof vmColdBootSeconds === 'number' && vmColdBootSeconds > 0 && vmColdBootSeconds < 2.0;

  if (
    !afterDownloadSnap.engineInstalled ||
    afterDownloadSnap.activeEngineDir !== expectedUserDataEngineDir ||
    !all4ArtifactsPresent ||
    !stagingCleaned
  ) {
    errors.push(
      `Engine did not deploy cleanly to <userData>/engine (${expectedUserDataEngineDir}): snap=${JSON.stringify(afterDownloadSnap)}`
    );
  }
  if (!vmRunningWithoutRestart || !vmColdBootUnder2Seconds) {
    errors.push(
      `Headless micro-VM failed zero-restart cold boot < 2.0s: running=${vmRunningWithoutRestart}, coldBootSeconds=${String(vmColdBootSeconds)}`
    );
  }

  // 3. Complete Onboarding & Activate First Locked India Cage + Verify WebContentsView, Monaco & xterm.js/agy
  const inPreset = getRegionPreset('IN')!;
  const completeRes = (await mainWindow.webContents.executeJavaScript(
    `window.gulugulu.onboardingComplete(${JSON.stringify({
      mode: 'create-cage',
      profile: {
        name: 'India Standalone',
        countryCode: 'IN',
        timezone: inPreset.defaultTimezone,
        locale: inPreset.locale,
        acceptLanguage: inPreset.acceptLanguage,
        startUrl: MOCK_INSPECT_URL,
        proxy: { protocol: 'mock', host: 'in', port: 0 }
      }
    })})`,
    true
  )) as { ok: boolean; activeCageId: string };

  if (!completeRes.ok || !completeRes.activeCageId) {
    errors.push(`Standalone onboardingComplete failed: ${JSON.stringify(completeRes)}`);
  }

  const firstCageId = completeRes.activeCageId;
  await waitForDomCondition(
    mainWindow,
    `Boolean(!document.querySelector('[data-testid="onboarding-wizard"]') && document.querySelector('[data-testid="workbench-sidebar"]'))`,
    (ok) => ok === true
  );

  const manager = getBrowserManager()!;
  const managedFirst = manager.findManagedCage(firstCageId);
  if (!managedFirst || managedFirst.tabs.length === 0) {
    throw new Error('First cage WebContentsView tab missing after onboardingComplete');
  }
  const firstWc = managedFirst.tabs[0].view.webContents;
  await waitForWebContentsLoaded(firstWc);

  const webCheck = (await firstWc.executeJavaScript(
    `(async () => {
      let country = null;
      try {
        const r = await fetch(${JSON.stringify(MOCK_JSON_URL)}, { cache: 'no-store' });
        if (r.ok) country = (await r.json()).country || null;
      } catch (_) {}
      return {
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        country
      };
    })()`,
    true
  )) as { timezone: string; country: string | null };

  // Switch to Split layout, mount an isolated temp directory, open a TypeScript file in Monaco Editor & run agy in PTY!
  const smokeWsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-smoke-proj-'));
  let monacoDiagnosticsPresent = false;
  let monacoRenderedLines = 0;
  let monacoWorkerCount = 0;
  let ptySessionId = '';
  let ptySameSessionEchoVerified = false;
  let ptyAgyVersionOutput = '';
  let ptyTimezoneOutput = '';

  try {
    fs.writeFileSync(
      path.join(smokeWsDir, 'agent.ts'),
      [
        'export interface StandaloneSmokeAgent {',
        '  region: "IN";',
        '  run(): Promise<string>;',
        '}',
        'export const READY = true;',
        ''
      ].join('\n'),
      'utf8'
    );

    manager.updateLayoutState(
      { layoutMode: 'split', fileTreeVisible: true, editorVisible: true },
      { notifyRendererMode: true }
    );
    const updatedProfile = await manager.addCageWorkspaceMount(firstCageId, {
      name: 'smoke-app',
      hostPath: smokeWsDir,
      readOnly: false
    });
    const mountId = updatedProfile.workspaceMounts[0]?.id ?? '';

    // Click file in file tree so packaged offline Monaco Editor loads & spawns inline Blob workers!
    await waitForDomCondition(
      mainWindow,
      `(() => {
        const el = document.querySelector('[data-testid="filetree-node"][data-rel-path="agent.ts"]');
        if (el) { el.click(); return true; }
        const toggle = document.querySelector('[data-testid="filetree-mount-toggle-smoke-app"]');
        if (toggle && toggle.getAttribute('aria-expanded') === 'false') { toggle.click(); }
        return false;
      })()`,
      (clicked) => clicked === true,
      10000
    );

    // Strictly query the REAL `window.__guluMonacoDiagnostics?.getActiveDiagnostic?.()` export
    // with ZERO fake `lines > 0 ? 1 : 0` fallback, and wait for `workerCount >= 1`!
    const monacoDiag = await waitForDomCondition<{
      hasDiagnostics: boolean;
      domLineCount: number;
      modelLineCount: number;
      workerCount: number;
      activeRelativePath: string | null;
      contentKind: string | null;
    }>(
      mainWindow,
      `(() => {
        const domLineCount = document.querySelectorAll('.monaco-editor .view-lines .view-line').length;
        const api = window.__guluMonacoDiagnostics;
        const diag = api && typeof api.getActiveDiagnostic === 'function'
          ? api.getActiveDiagnostic()
          : null;
        if (!diag) {
          return {
            hasDiagnostics: false,
            domLineCount,
            modelLineCount: 0,
            workerCount: 0,
            activeRelativePath: null,
            contentKind: null
          };
        }
        return {
          hasDiagnostics: Boolean(diag.mounted),
          domLineCount,
          modelLineCount: typeof diag.lineCount === 'number' ? diag.lineCount : 0,
          workerCount: typeof diag.spawnedWorkerCount === 'number' ? diag.spawnedWorkerCount : 0,
          activeRelativePath: diag.activeRelativePath,
          contentKind: diag.contentKind
        };
      })()`,
      (d) =>
        d.hasDiagnostics &&
        d.activeRelativePath === 'agent.ts' &&
        d.contentKind === 'text' &&
        d.domLineCount >= 3 &&
        d.modelLineCount >= 5 &&
        d.workerCount >= 1,
      15000
    );
    monacoDiagnosticsPresent = monacoDiag.hasDiagnostics;
    monacoRenderedLines = monacoDiag.domLineCount;
    monacoWorkerCount = monacoDiag.workerCount;

    // Verify packaged xterm.js + 5-NS Linux container via REAL visible PTY session input -> output stream echo
    // (NOT a side-channel `execInCage` bypass)!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const dec = new TextDecoder('utf-8');
        const bySession = {};
        if (window.__guluStep44PtyUnsub) {
          try { window.__guluStep44PtyUnsub(); } catch (_) {}
        }
        window.__guluStep44PtyStreams = bySession;
        window.__guluStep44PtyUnsub = window.gulugulu.onPtyData((evt) => {
          if (!evt || !evt.sessionId || !evt.data) return;
          bySession[evt.sessionId] = (bySession[evt.sessionId] || '') + dec.decode(evt.data, { stream: true });
        });
        const newBashBtn =
          document.querySelector('[data-testid="new-bash-tab-btn"]') ||
          document.querySelector('[data-testid="empty-open-bash-btn"]');
        if (newBashBtn) {
          newBashBtn.click();
          return true;
        }
        return false;
      })()`,
      true
    );

    const mountedPty = await waitForDomCondition<{
      sessionId: string;
      mounted: boolean;
    }>(
      mainWindow,
      `(() => {
        const pill = document.querySelector('[data-testid^="terminal-tab-"][data-cage-id=${JSON.stringify(
          firstCageId
        )}]');
        const sid = pill ? (pill.getAttribute('data-session-id') || '') : '';
        const xdiag = sid && window.__guluXtermDiagnostics
          ? window.__guluXtermDiagnostics.getSessionDiagnostic(sid)
          : null;
        return {
          sessionId: sid,
          mounted: Boolean(sid && xdiag)
        };
      })()`,
      (v) => v.mounted && v.sessionId.length > 0,
      15000
    );
    ptySessionId = mountedPty.sessionId;

    const ptyMarkerNonce = crypto.randomBytes(6).toString('hex');
    // Use `printf 'GULU44_PTY_%s::...' '${nonce}' ...` so raw keyboard echo NEVER contains `GULU44_PTY_${nonce}::`,
    // guaranteeing only real shell execution stdout from the SAME PTY stream matches!
    const ptyProbeCmd = `printf 'GULU44_PTY_%s::%s::%s::%s\\n' '${ptyMarkerNonce}' "$(agy --version | head -n 1)" "$(date +%Z)" "$(test -f /workspace/smoke-app/agent.ts && echo WS_OK || echo WS_MISS)"\r`;
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.ptyWrite(${JSON.stringify(ptySessionId)}, ${JSON.stringify(ptyProbeCmd)})`,
      true
    );

    const expectedPrefix = `GULU44_PTY_${ptyMarkerNonce}::`;
    const ptyEchoResult = await waitForDomCondition<{
      matched: boolean;
      inRawStream: boolean;
      inXtermBuffer: boolean;
      agyVer: string;
      tzAbbr: string;
      wsFlag: string;
    }>(
      mainWindow,
      `(() => {
        const sid = ${JSON.stringify(ptySessionId)};
        const prefix = ${JSON.stringify(expectedPrefix)};
        const rawStream = (window.__guluStep44PtyStreams && window.__guluStep44PtyStreams[sid]) || '';
        const xdiag = window.__guluXtermDiagnostics
          ? window.__guluXtermDiagnostics.getSessionDiagnostic(sid)
          : null;
        const xtermBuf = (xdiag && xdiag.bufferText) || '';
        const parseLine = (txt) => {
          const idx = txt.indexOf(prefix);
          if (idx < 0) return null;
          const tail = txt.slice(idx + prefix.length).split(/[\\r\\n]/)[0] || '';
          const parts = tail.split('::');
          if (parts.length < 3) return null;
          return {
            agyVer: (parts[0] || '').trim(),
            tzAbbr: (parts[1] || '').trim(),
            wsFlag: (parts[2] || '').trim()
          };
        };
        const fromStream = parseLine(rawStream);
        const fromXterm = parseLine(xtermBuf);
        const parsed = fromStream && fromXterm ? fromStream : null;
        return {
          matched: Boolean(parsed && parsed.agyVer.length > 0 && parsed.wsFlag === 'WS_OK'),
          inRawStream: Boolean(fromStream),
          inXtermBuffer: Boolean(fromXterm),
          agyVer: parsed ? parsed.agyVer : '',
          tzAbbr: parsed ? parsed.tzAbbr : '',
          wsFlag: parsed ? parsed.wsFlag : ''
        };
      })()`,
      (v) => v.matched && v.inRawStream && v.inXtermBuffer,
      15000
    );

    ptySameSessionEchoVerified =
      ptyEchoResult.matched && ptyEchoResult.inRawStream && ptyEchoResult.inXtermBuffer;
    ptyAgyVersionOutput = ptyEchoResult.agyVer;
    ptyTimezoneOutput = ptyEchoResult.tzAbbr;

    await mainWindow.webContents
      .executeJavaScript(
        `(() => {
          if (window.__guluStep44PtyUnsub) {
            try { window.__guluStep44PtyUnsub(); } catch (_) {}
            delete window.__guluStep44PtyUnsub;
          }
          delete window.__guluStep44PtyStreams;
          return true;
        })()`,
        true
      )
      .catch(() => {});

    if (ptySessionId) {
      await manager.ptyManager.closeSessionAsync(ptySessionId).catch(() => {});
    }
    if (mountId) {
      await manager.removeCageWorkspaceMount(firstCageId, mountId).catch(() => {});
    }
  } finally {
    fs.rmSync(smokeWsDir, { recursive: true, force: true });
  }

  const webViewMountedAndLockedIndia =
    webCheck.timezone === 'Asia/Kolkata' && webCheck.country === 'IN';
  if (!webViewMountedAndLockedIndia) {
    errors.push(`Standalone first cage WebContentsView lock failed: ${JSON.stringify(webCheck)}`);
  }
  if (!monacoDiagnosticsPresent || monacoRenderedLines < 3 || monacoWorkerCount < 1) {
    errors.push(
      `Packaged offline Monaco Editor check failed (diagPresent=${monacoDiagnosticsPresent}, lines=${monacoRenderedLines}, workers=${monacoWorkerCount})`
    );
  }
  if (!ptySameSessionEchoVerified || !ptyAgyVersionOutput || ptyTimezoneOutput !== 'IST') {
    errors.push(
      `Packaged visible PTY session echo check failed: sameSession=${ptySameSessionEchoVerified}, agy='${ptyAgyVersionOutput}', tz='${ptyTimezoneOutput}'`
    );
  }
  if (preCapturedConsoleErrors.length > 0) {
    errors.push(
      `Packaged renderer emitted unexpected console error(s): ${preCapturedConsoleErrors.join(' | ')}`
    );
  }

  return {
    isPackaged,
    hasExplicitRepoRoot,
    execPath,
    appPath,
    resourcesPath,
    userDataDir,
    processPathEnv,
    outsideGitRepoVerified,
    freshOnboardingBoot: {
      onboardingRequiredOnBoot: initialSnap.onboardingRequired,
      onboardingActiveOnBoot: initialSnap.onboardingActive,
      engineInstalledOnBoot: initialSnap.engineInstalled,
      daemonNotStartedBeforeInstall,
      envCheck4of4Green: envCheck.allPassed,
      resolvedEngineHostBin: envCheck.engineHostBinaryPath,
      expectedEmbeddedEngineHostBin,
      hasVirtualizationEntitlement: envCheck.hasVirtualizationEntitlement,
      domRendered4GreenChecks: domOnboarding.allChecksGreen
    },
    engineDeployAndBoot: {
      engineInstalledToUserData: afterDownloadSnap.engineInstalled,
      engineSource: afterDownloadSnap.engineSource,
      installedEngineDir: afterDownloadSnap.activeEngineDir ?? '',
      all4ArtifactsPresent,
      stagingCleaned,
      vmRunningWithoutRestart,
      vmColdBootSeconds,
      vmColdBootUnder2Seconds,
      deployAndBootElapsedMs
    },
    workbenchClosedLoop: {
      firstCageId,
      enteredWorkbenchWithoutRestart: true,
      webViewMountedAndLockedIndia,
      webTimezone: webCheck.timezone,
      webCountry: webCheck.country,
      monacoDiagnosticsPresent,
      monacoRenderedLines,
      monacoWorkerCount,
      ptySessionId,
      ptySameSessionEchoVerified,
      ptyAgyVersionOutput,
      ptyTimezoneOutput,
      rendererConsoleErrors: [...preCapturedConsoleErrors]
    }
  };
}

export async function runStep44Verification(params: {
  phase: Step44VerifyPhase;
  mainWindow: BrowserWindow;
  onboardingService: EngineOnboardingService;
  getEngineClient: () => EngineHostClient | null;
  getBrowserManager: () => CageBrowserManager | null;
  profileStore: CageProfileStore;
  hasExplicitRepoRoot: boolean;
  userDataDir: string;
  preCapturedConsoleErrors: string[];
  outputPath?: string;
}): Promise<Step44VerificationReport> {
  const errors: string[] = [];
  const report: Step44VerificationReport = {
    ok: false,
    phase: params.phase,
    timestamp: new Date().toISOString(),
    arch: process.arch,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    errors
  };

  try {
    if (params.phase === 'standalone-smoke') {
      report.standaloneSmoke = await runStandaloneDmgSmokeSuite({
        mainWindow: params.mainWindow,
        onboardingService: params.onboardingService,
        getEngineClient: params.getEngineClient,
        getBrowserManager: params.getBrowserManager,
        hasExplicitRepoRoot: params.hasExplicitRepoRoot,
        userDataDir: params.userDataDir,
        preCapturedConsoleErrors: params.preCapturedConsoleErrors,
        errors
      });
    } else {
      const engineClient = params.getEngineClient();
      const manager = params.getBrowserManager();
      if (!engineClient || !manager) {
        throw new Error('EngineHostClient / CageBrowserManager not initialized for red-blue suite');
      }
      report.redBlue = await runRedBlue4CountrySuite({
        mainWindow: params.mainWindow,
        engineClient,
        manager,
        profileStore: params.profileStore,
        errors
      });
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
  }

  report.ok = errors.length === 0;
  if (params.outputPath) {
    const outAbs = path.resolve(params.outputPath);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true, mode: 0o700 });
    fs.writeFileSync(outAbs, JSON.stringify(report, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
  }
  return report;
}
