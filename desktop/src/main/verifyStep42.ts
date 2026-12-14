import { app, type BrowserWindow, type WebContents } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  MOCK_INSPECT_URL,
  MOCK_JSON_URL,
  type GuestClockSyncSnapshot,
  type ProxyConfigInput,
  type ProxyProtocol
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';

interface DualEndProbeOutcome {
  ok: boolean;
  country: string | null;
  ip: string | null;
  elapsedMs: number;
  error: string | null;
}

interface SocketAuditCheckpoint {
  label: string;
  vmServicePid: number | null;
  daemonPid: number | null;
  electronProcessCount: number;
  hypervisorIpSockets: string[];
  electronNonLoopbackSockets: string[];
  daemonUnexpectedSockets: string[];
  guestRootZeroNetOk: boolean;
  passed: boolean;
}

interface RendererAlertDomSnapshot {
  sidebarDotClasses: string;
  sidebarStatusText: string;
  hudClasses: string;
  hudText: string;
  statusbarClasses: string;
  statusbarConnectionText: string;
  recoveryBarVisible: boolean;
  recoveryBarHealthState: string | null;
  recoveryBarCode: string | null;
  hotReconnectBtnVisible: boolean;
  changeNodeBtnVisible: boolean;
  profileModalVisible: boolean;
}

export interface Step42VerificationReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  electronVersion: string;
  chromeVersion: string;
  arch: string;
  daemonPid: number | null;
  vmServicePidInitial: number | null;
  vmServicePidFinal: number | null;
  scenario1ProxyDropAndHotReconnect: {
    initialInPort: number;
    newInPort: number;
    vmPidPreserved: boolean;
    containerAnchorPidBefore: number | null;
    containerAnchorPidAfter: number | null;
    containerAnchorPidPreserved: boolean;
    ptyGuestPidBefore: number | null;
    ptyGuestPidAfter: number | null;
    ptySessionPreserved: boolean;
    localProxyPortPreserved: boolean;
    tabIdPreserved: boolean;
    localStorageTokenBefore: string | null;
    localStorageTokenAfter: string | null;
    localStoragePreserved: boolean;
    autoDetectedDropElapsedMs: number;
    domDuringDrop: RendererAlertDomSnapshot;
    changeNodeModalOpenedAndClosed: boolean;
    cageAWebBlockedCount: number;
    cageACliBlockedCount: number;
    sentinelDirectEscapeHits: number;
    cageBWebSurvivedDuringADrop: boolean;
    cageBCliSurvivedDuringADrop: boolean;
    hotReconnectElapsedMs: number;
    domAfterReconnect: RendererAlertDomSnapshot;
    cageAWebRecoveredCountry: string | null;
    cageAWebRecoveredIp: string | null;
    cageACliRecoveredCountry: string | null;
    cageACliRecoveredIp: string | null;
  };
  scenario2SleepWakeClockAndRegionDrift: {
    manualKillSwitchEngagedBeforeSuspend: boolean;
    suspendCutElapsedMs: number;
    cageAWebBlockedDuringSuspend: boolean;
    cageACliBlockedDuringSuspend: boolean;
    skewedGuestDeltaBeforeResumeSec: number;
    clockSyncSnapshot: GuestClockSyncSnapshot | null;
    guestDeltaAfterResumeSec: number;
    clockCalibratedAccurately: boolean;
    wake2aResumeElapsedMs: number;
    cageARecoveredAfterSameCountryWake: boolean;
    cageBManualKillSwitchStrictlyPreserved: boolean;
    cageBKillSwitchReasonsAfterWake: string[];
    cageBWebStillBlockedAfterWake: boolean;
    cageBCliStillBlockedAfterWake: boolean;
    wake2bDriftElapsedMs: number;
    driftHealthState: string;
    driftErrorCode: string | null;
    driftMeasuredCountry: string | null;
    domDuringRegionDrift: RendererAlertDomSnapshot;
    cageAWebBlockedDuringDrift: boolean;
    cageACliBlockedDuringDrift: boolean;
    postDriftHotReconnectElapsedMs: number;
    cageARecoveredAfterDriftFix: boolean;
    localStorageStillPreservedAtEnd: boolean;
  };
  scenario3ZeroLeakSocketAudit: {
    checkpoints: SocketAuditCheckpoint[];
    allCheckpointsPassed: boolean;
    totalHypervisorPublicSockets: number;
    totalHostEscapeSockets: number;
  };
  errors: string[];
}

interface ControllableProxyHandle {
  id: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  proxyInput: ProxyConfigInput;
  expectedExitIp?: string;
  stop: () => Promise<void>;
}

async function spawnControllableProxy(params: {
  liveMode: boolean;
  engineClient: EngineHostClient;
  region: 'IN' | 'US';
  mockIp?: string;
  liveRawProxyUrl?: string;
}): Promise<ControllableProxyHandle> {
  if (!params.liveMode) {
    const spawned = await params.engineClient.spawnDynamicMockProxy({
      region: params.region,
      ...(params.mockIp ? { ip: params.mockIp } : {})
    });
    return {
      id: spawned.id,
      protocol: 'socks5',
      host: '127.0.0.1',
      port: spawned.port,
      proxyInput: {
        protocol: 'socks5',
        host: '127.0.0.1',
        port: spawned.port,
        clearPassword: true
      },
      expectedExitIp: spawned.exit_ip,
      stop: async () => {
        await params.engineClient.stopDynamicMockProxy(spawned.id);
      }
    };
  }

  // `--live` mode: wrap real upstream proxy behind a controllable loopback TCP relay (`127.0.0.1:<ephemeral>`)
  const parsed = new URL(params.liveRawProxyUrl!);
  const schemeRaw = parsed.protocol.replace(':', '').toLowerCase();
  const protocol: ProxyProtocol = schemeRaw.startsWith('http') ? 'http' : 'socks5';
  const upstreamHost = parsed.hostname;
  const upstreamPort = Number(parsed.port);
  const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;

  const activeSockets = new Set<net.Socket>();
  const relayServer = net.createServer((clientSock) => {
    activeSockets.add(clientSock);
    const upstreamSock = net.connect(upstreamPort, upstreamHost);
    activeSockets.add(upstreamSock);

    const teardown = () => {
      activeSockets.delete(clientSock);
      activeSockets.delete(upstreamSock);
      if (!clientSock.destroyed) {
        clientSock.destroy();
      }
      if (!upstreamSock.destroyed) {
        upstreamSock.destroy();
      }
    };

    clientSock.on('error', teardown);
    upstreamSock.on('error', teardown);
    clientSock.on('close', teardown);
    upstreamSock.on('close', teardown);

    clientSock.pipe(upstreamSock);
    upstreamSock.pipe(clientSock);
  });

  const boundPort = await new Promise<number>((resolve, reject) => {
    relayServer.once('error', reject);
    relayServer.listen(0, '127.0.0.1', () => {
      const addr = relayServer.address();
      if (!addr || typeof addr === 'string') {
        relayServer.close();
        reject(new Error('Failed binding live proxy relay'));
        return;
      }
      resolve(addr.port);
    });
  });

  return {
    id: `live-relay-${params.region}-${boundPort}`,
    protocol,
    host: '127.0.0.1',
    port: boundPort,
    username,
    password,
    proxyInput: {
      protocol,
      host: '127.0.0.1',
      port: boundPort,
      ...(username ? { username } : {}),
      ...(password ? { password } : { clearPassword: true })
    },
    stop: async () => {
      for (const s of [...activeSockets]) {
        s.destroy();
      }
      activeSockets.clear();
      await new Promise<void>((resolve) => {
        relayServer.close(() => resolve());
      });
    }
  };
}

async function startSentinelServer(): Promise<{
  port: number;
  getHits: () => number;
  close: () => Promise<void>;
}> {
  let hits = 0;
  const srv = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('HOST_DIRECT_ESCAPE_DETECTED');
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed binding sentinel HTTP server'));
        return;
      }
      resolve({
        port: addr.port,
        getHits: () => hits,
        close: () =>
          new Promise<void>((r) => {
            srv.close(() => r());
          })
      });
    });
  });
}

async function waitForTabReady(wc: WebContents, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!wc.isDestroyed() && !wc.isLoadingMainFrame()) {
      const url = wc.getURL();
      if (url && url !== 'about:blank' && !url.startsWith('chrome-error://')) {
        return;
      }
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for WebContents to finish loading (${wc.getURL()})`);
}

async function probeWebContentsFetch(
  wc: WebContents,
  probeJsonUrl: string,
  timeoutMs = 3000
): Promise<DualEndProbeOutcome> {
  const t0 = performance.now();
  if (wc.isDestroyed()) {
    return {
      ok: false,
      country: null,
      ip: null,
      elapsedMs: performance.now() - t0,
      error: 'webContents_destroyed'
    };
  }
  try {
    const res = (await wc.executeJavaScript(
      `(async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), ${Math.max(500, timeoutMs)});
        try {
          const r = await fetch(${JSON.stringify(probeJsonUrl)}, {
            cache: 'no-store',
            signal: ctrl.signal
          });
          clearTimeout(timer);
          if (!r.ok) {
            return { ok: false, country: null, ip: null, error: 'http_' + r.status };
          }
          const data = await r.json();
          return {
            ok: true,
            country: (data.country || data.country_code || null),
            ip: (data.ip || null),
            error: null
          };
        } catch (err) {
          clearTimeout(timer);
          return {
            ok: false,
            country: null,
            ip: null,
            error: String(err && err.message ? err.message : err)
          };
        }
      })()`,
      true
    )) as { ok: boolean; country: string | null; ip: string | null; error: string | null };

    return {
      ok: Boolean(res?.ok),
      country: res?.country ?? null,
      ip: res?.ip ?? null,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
      error: res?.error ?? null
    };
  } catch (err) {
    return {
      ok: false,
      country: null,
      ip: null,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function probeGuestContainerCurl(
  engineClient: EngineHostClient,
  cageId: string,
  probeJsonUrl: string,
  maxTimeSec = 2
): Promise<DualEndProbeOutcome> {
  const t0 = performance.now();
  try {
    const execRes = await engineClient.execInCage({
      cage_id: cageId,
      argv: [
        'curl',
        '-fsS',
        '--connect-timeout',
        String(maxTimeSec),
        '--max-time',
        String(maxTimeSec + 1),
        probeJsonUrl
      ],
      timeout_s: maxTimeSec + 4
    });
    const elapsedMs = Number((performance.now() - t0).toFixed(2));
    if (execRes.exit_code !== 0) {
      return {
        ok: false,
        country: null,
        ip: null,
        elapsedMs,
        error: `curl_exit_${execRes.exit_code}:${(execRes.stderr || '').trim()}`
      };
    }
    const parsed = JSON.parse((execRes.stdout || '{}').trim() || '{}') as {
      country?: string;
      country_code?: string;
      ip?: string;
    };
    return {
      ok: true,
      country: parsed.country ?? parsed.country_code ?? null,
      ip: parsed.ip ?? null,
      elapsedMs,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      country: null,
      ip: null,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function inspectAlertDom(
  mainWindow: BrowserWindow,
  cageId: string
): Promise<RendererAlertDomSnapshot> {
  await new Promise((r) => setTimeout(r, 70));
  return mainWindow.webContents.executeJavaScript(
    `(() => {
      const card = document.querySelector(${JSON.stringify(`[data-testid="cage-switch-${cageId}"]`)});
      const dot = card ? card.querySelector('.cage-dot') : null;
      const cardStatus = card ? card.querySelector('.cage-status-text') : null;
      const hud = document.querySelector('[data-testid="region-lock-hud"]');
      const statusbar = document.querySelector('[data-testid="workbench-statusbar"]');
      const statusConn = document.querySelector('[data-testid="status-proxy-connection"]');
      const bar = document.querySelector('[data-testid="runtime-recovery-bar"]');
      const codeEl = document.querySelector('[data-testid="recovery-bar-code"]');
      const reconBtn = document.querySelector('[data-testid="hot-reconnect-btn"]');
      const changeBtn = document.querySelector('[data-testid="change-proxy-node-btn"]');
      const modal = document.querySelector('[data-testid="profile-modal"]');
      return {
        sidebarDotClasses: dot ? dot.className : '',
        sidebarStatusText: cardStatus ? (cardStatus.textContent || '').trim() : '',
        hudClasses: hud ? hud.className : '',
        hudText: hud ? (hud.textContent || '').trim() : '',
        statusbarClasses: statusbar ? statusbar.className : '',
        statusbarConnectionText: statusConn ? (statusConn.textContent || '').trim() : '',
        recoveryBarVisible: Boolean(bar),
        recoveryBarHealthState: bar ? bar.getAttribute('data-health-state') : null,
        recoveryBarCode: codeEl ? (codeEl.textContent || '').trim() : null,
        hotReconnectBtnVisible: Boolean(reconBtn),
        changeNodeBtnVisible: Boolean(changeBtn),
        profileModalVisible: Boolean(modal)
      };
    })()`,
    true
  );
}

function listIpSocketsForPid(pid: number | null): string[] {
  if (!pid || pid <= 0) {
    return [];
  }
  try {
    const out = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-i'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return out
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0 && !ln.startsWith('COMMAND'));
  } catch {
    // lsof exits with code 1 when zero matching IP sockets exist for the target PID!
    return [];
  }
}

function isPureLoopbackLsofLine(line: string): boolean {
  // Match address column like `127.0.0.1:54120->127.0.0.1:54119`, `127.0.0.1:54119 (LISTEN)`, `[::1]:...`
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
  return endpoints.every(
    (ep) => ep.startsWith('127.0.0.1:') || ep.startsWith('[::1]:')
  );
}

function isPassiveNetworkServiceMdnsSocket(processType: string, line: string): boolean {
  // Chromium's `network.mojom.NetworkService` Utility process (and Browser main on fallback) runs
  // `MdnsResponder` (for WebRtcHideLocalIpsWithMdns per StoragePartition), which binds unconnected
  // wildcard `UDP *:5353` + transient per-partition unconnected `UDP *:<ephemeral>` sockets with
  // zero remote peer (`->`) and zero concrete NIC IP binding.
  // Renderer (`Tab`) & `GPU` processes are NOT allowed even unconnected UDP sockets, and NO process
  // is allowed any non-loopback TCP socket, any connected UDP socket (`->`), or any concrete NIC IP!
  const allowedMdnsOwner = processType === 'Utility' || processType === 'Browser';
  return allowedMdnsOwner && !line.includes('->') && /\bUDP\s+\*:\d+$/.test(line.trim());
}

async function auditZeroLeakSockets(params: {
  label: string;
  manager: CageBrowserManager;
  engineClient: EngineHostClient;
  allowedLiveUpstreamHosts: Set<string>;
}): Promise<SocketAuditCheckpoint> {
  const mem = await params.manager.sampleMemoryFootprint();
  const vmServicePid = mem.vmServicePid;
  const daemonPid = params.engineClient.daemonPid;
  const electronMetrics = app
    .getAppMetrics()
    .filter((m) => typeof m.pid === 'number' && m.pid > 0);

  // 1. Hypervisor (`com.apple.Virtualization.VirtualMachine`) MUST hold 0 IPv4/IPv6 sockets!
  const hypervisorIpSockets = listIpSocketsForPid(vmServicePid);

  // 2. All Electron processes MUST ONLY hold loopback sockets (`127.0.0.1` / `[::1]`)
  //    (plus unconnected passive NetworkService MdnsResponder `UDP *:<port>` with no remote peer)
  //    — 0 public/LAN/escape TCP or connected UDP sockets!
  const electronNonLoopbackSockets: string[] = [];
  for (const metric of electronMetrics) {
    for (const ln of listIpSocketsForPid(metric.pid)) {
      if (!isPureLoopbackLsofLine(ln) && !isPassiveNetworkServiceMdnsSocket(metric.type, ln)) {
        electronNonLoopbackSockets.push(`pid=${metric.pid}(${metric.type}) ${ln}`);
      }
    }
  }

  // 3. Swift daemon (`gulugulu-engine-host`) MUST ONLY hold loopback sockets (or allowed live upstream proxy)!
  const daemonUnexpectedSockets: string[] = [];
  for (const ln of listIpSocketsForPid(daemonPid)) {
    if (isPureLoopbackLsofLine(ln)) {
      continue;
    }
    const matchesAllowedLiveProxy = [...params.allowedLiveUpstreamHosts].some((hostPort) =>
      ln.includes(`->${hostPort}`)
    );
    if (!matchesAllowedLiveProxy) {
      daemonUnexpectedSockets.push(ln);
    }
  }

  // 4. Guest Linux Root Namespace zero-network verification
  let guestRootZeroNetOk = true;
  if (mem.vmRunning) {
    const rootProbe = await params.engineClient.call<{
      ok: boolean;
      root_ifaces: string[];
      root_routes: string[];
      probes: Array<{ unreachable: boolean }>;
    }>('engine.root_net_probe', {
      targets: ['1.1.1.1:80', '8.8.8.8:53', '103.21.244.10:443']
    });
    guestRootZeroNetOk =
      Boolean(rootProbe.ok) &&
      Array.isArray(rootProbe.root_ifaces) &&
      rootProbe.root_ifaces.length === 1 &&
      rootProbe.root_ifaces[0] === 'lo' &&
      Array.isArray(rootProbe.root_routes) &&
      rootProbe.root_routes.length === 0 &&
      Array.isArray(rootProbe.probes) &&
      rootProbe.probes.every((p) => p.unreachable === true);
  }

  const passed =
    hypervisorIpSockets.length === 0 &&
    electronNonLoopbackSockets.length === 0 &&
    daemonUnexpectedSockets.length === 0 &&
    guestRootZeroNetOk;

  return {
    label: params.label,
    vmServicePid,
    daemonPid,
    electronProcessCount: electronMetrics.length,
    hypervisorIpSockets,
    electronNonLoopbackSockets,
    daemonUnexpectedSockets,
    guestRootZeroNetOk,
    passed
  };
}

async function readGuestEpochSeconds(
  engineClient: EngineHostClient,
  cageId: string
): Promise<number> {
  const res = await engineClient.execInCage({
    cage_id: cageId,
    argv: ['/usr/bin/python3', '-S', '-c', 'import time; print(f"{time.time():.3f}")'],
    timeout_s: 5
  });
  if (res.exit_code !== 0) {
    throw new Error(`Failed reading Guest epoch time in ${cageId}: ${res.stderr}`);
  }
  const val = Number((res.stdout || '').trim());
  if (!Number.isFinite(val)) {
    throw new Error(`Invalid Guest epoch output: ${res.stdout}`);
  }
  return val;
}

export async function runStep42Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  outputPath?: string;
}): Promise<Step42VerificationReport> {
  const { mainWindow, engineClient, manager, profileStore, outputPath } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;
  const targetPageUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
  const probeJsonUrl = liveMode ? 'https://ipinfo.io/json' : MOCK_JSON_URL;

  const allowedLiveUpstreamHosts = new Set<string>();
  if (liveMode) {
    for (const raw of [process.env.CAGE_A_PROXY, process.env.CAGE_B_PROXY]) {
      if (raw?.trim()) {
        try {
          const u = new URL(raw.trim());
          allowedLiveUpstreamHosts.add(`${u.hostname}:${u.port}`);
        } catch {
          // Ignore malformed
        }
      }
    }
  }

  const sentinel = await startSentinelServer();
  const proxiesToCleanup: ControllableProxyHandle[] = [];
  const checkpoints: SocketAuditCheckpoint[] = [];

  let vmServicePidInitial: number | null = null;
  let vmServicePidFinal: number | null = null;

  // Scenario 1 metrics
  let initialInPort = 0;
  let newInPort = 0;
  let vmPidPreserved = false;
  let containerAnchorPidBefore: number | null = null;
  let containerAnchorPidAfter: number | null = null;
  let containerAnchorPidPreserved = false;
  let ptyGuestPidBefore: number | null = null;
  let ptyGuestPidAfter: number | null = null;
  let ptySessionPreserved = false;
  let localProxyPortPreserved = false;
  let tabIdPreserved = false;
  let localStorageTokenBefore: string | null = null;
  let localStorageTokenAfter: string | null = null;
  let localStoragePreserved = false;
  let autoDetectedDropElapsedMs = 0;
  let domDuringDrop: RendererAlertDomSnapshot = {
    sidebarDotClasses: '',
    sidebarStatusText: '',
    hudClasses: '',
    hudText: '',
    statusbarClasses: '',
    statusbarConnectionText: '',
    recoveryBarVisible: false,
    recoveryBarHealthState: null,
    recoveryBarCode: null,
    hotReconnectBtnVisible: false,
    changeNodeBtnVisible: false,
    profileModalVisible: false
  };
  let changeNodeModalOpenedAndClosed = false;
  let cageAWebBlockedCount = 0;
  let cageACliBlockedCount = 0;
  let sentinelDirectEscapeHits = 0;
  let cageBWebSurvivedDuringADrop = false;
  let cageBCliSurvivedDuringADrop = false;
  let hotReconnectElapsedMs = 0;
  let domAfterReconnect: RendererAlertDomSnapshot = { ...domDuringDrop };
  let cageAWebRecoveredCountry: string | null = null;
  let cageAWebRecoveredIp: string | null = null;
  let cageACliRecoveredCountry: string | null = null;
  let cageACliRecoveredIp: string | null = null;

  // Scenario 2 metrics
  let manualKillSwitchEngagedBeforeSuspend = false;
  let suspendCutElapsedMs = 0;
  let cageAWebBlockedDuringSuspend = false;
  let cageACliBlockedDuringSuspend = false;
  let skewedGuestDeltaBeforeResumeSec = 0;
  let clockSyncSnapshot: GuestClockSyncSnapshot | null = null;
  let guestDeltaAfterResumeSec = 0;
  let clockCalibratedAccurately = false;
  let wake2aResumeElapsedMs = 0;
  let cageARecoveredAfterSameCountryWake = false;
  let cageBManualKillSwitchStrictlyPreserved = false;
  let cageBKillSwitchReasonsAfterWake: string[] = [];
  let cageBWebStillBlockedAfterWake = false;
  let cageBCliStillBlockedAfterWake = false;
  let wake2bDriftElapsedMs = 0;
  let driftHealthState = '';
  let driftErrorCode: string | null = null;
  let driftMeasuredCountry: string | null = null;
  let domDuringRegionDrift: RendererAlertDomSnapshot = { ...domDuringDrop };
  let cageAWebBlockedDuringDrift = false;
  let cageACliBlockedDuringDrift = false;
  let postDriftHotReconnectElapsedMs = 0;
  let cageARecoveredAfterDriftFix = false;
  let localStorageStillPreservedAtEnd = false;

  const recordAudit = async (label: string) => {
    const cp = await auditZeroLeakSockets({
      label,
      manager,
      engineClient,
      allowedLiveUpstreamHosts
    });
    checkpoints.push(cp);
    if (!cp.passed) {
      errors.push(
        `Zero-leak socket audit FAILED at '${label}': vzSockets=${JSON.stringify(
          cp.hypervisorIpSockets
        )}, electronEscapes=${JSON.stringify(
          cp.electronNonLoopbackSockets
        )}, daemonEscapes=${JSON.stringify(
          cp.daemonUnexpectedSockets
        )}, guestRootZeroNetOk=${cp.guestRootZeroNetOk}`
      );
    }
    return cp;
  };

  try {
    // =========================================================================
    // Setup: Configure Cage A (IN) & Cage B (US) with controllable proxies,
    // bring up Web (`WebContentsView`) + Guest Linux 5-NS Containers + PTY!
    // =========================================================================
    const inProxy1 = await spawnControllableProxy({
      liveMode,
      engineClient,
      region: 'IN',
      mockIp: '103.21.244.11',
      liveRawProxyUrl: process.env.CAGE_A_PROXY
    });
    proxiesToCleanup.push(inProxy1);
    initialInPort = inProxy1.port;

    const usProxy = await spawnControllableProxy({
      liveMode,
      engineClient,
      region: 'US',
      mockIp: '104.28.14.20',
      liveRawProxyUrl: process.env.CAGE_B_PROXY
    });
    proxiesToCleanup.push(usProxy);

    // Ensure clean `cage-a` (IN) & `cage-b` (US) profiles
    for (const existingId of [...manager.getCageOrder()]) {
      await manager.deleteCageProfile(existingId, { autoActivateNext: false });
    }

    await manager.createCageProfile({
      id: 'cage-a',
      name: '🇮🇳 印度主力号',
      countryCode: 'IN',
      startUrl: targetPageUrl,
      proxy: inProxy1.proxyInput
    });
    await manager.createCageProfile({
      id: 'cage-b',
      name: '🇺🇸 美区开发号',
      countryCode: 'US',
      startUrl: targetPageUrl,
      proxy: usProxy.proxyInput
    });
    void profileStore;

    const pfA = await manager.activateCage('cage-a', targetPageUrl);
    const pfB = await manager.activateCage('cage-b', targetPageUrl);
    if (!pfA.ok || pfA.actualCountry !== 'IN') {
      throw new Error(`Initial Cage A activation failed: ${JSON.stringify(pfA)}`);
    }
    if (!pfB.ok || pfB.actualCountry !== 'US') {
      throw new Error(`Initial Cage B activation failed: ${JSON.stringify(pfB)}`);
    }

    manager.switchCage('cage-a');
    const tabABefore = manager.getActiveTab('cage-a');
    const tabBBefore = manager.getActiveTab('cage-b');
    if (!tabABefore || !tabBBefore) {
      throw new Error('Missing initial WebContentsView tabs for Cage A or Cage B');
    }
    await waitForTabReady(tabABefore.view.webContents);
    await waitForTabReady(tabBBefore.view.webContents);

    // Start 5-Namespace containers & live PTY session inside Cage A so we verify zero container/PTY restart!
    const containerABefore = await manager.startCageContainer('cage-a');
    await manager.startCageContainer('cage-b');
    const ptyABefore = await manager.ptyManager.createSession({
      cageId: 'cage-a',
      preset: 'bash'
    });

    containerAnchorPidBefore = containerABefore.anchor_pid;
    ptyGuestPidBefore = ptyABefore.guestPid;
    const localProxyPortABefore = manager.getManagedCage('cage-a').gateway?.local_proxy_port ?? 0;
    const vsockPortABefore = manager.getManagedCage('cage-a').gateway?.vsock_port ?? 0;
    const tabIdABefore = tabABefore.id;

    const baselineAudit = await recordAudit('01-baseline-dual-cage-online');
    vmServicePidInitial = baselineAudit.vmServicePid;
    if (!vmServicePidInitial) {
      errors.push('Expected running com.apple.Virtualization.VirtualMachine PID at baseline');
    }

    // Write persistent login token into Cage A `localStorage`
    const expectedAuthToken = 'gulu-india-oauth-session-v1.0-step42';
    localStorageTokenBefore = (await tabABefore.view.webContents.executeJavaScript(
      `(() => {
        localStorage.setItem('gulu_step42_login_token', ${JSON.stringify(expectedAuthToken)});
        return localStorage.getItem('gulu_step42_login_token');
      })()`,
      true
    )) as string | null;

    // Verify baseline dual-end connectivity for both Cage A (IN) & Cage B (US)
    const [baseWebA, baseCliA, baseWebB, baseCliB] = await Promise.all([
      probeWebContentsFetch(tabABefore.view.webContents, probeJsonUrl),
      probeGuestContainerCurl(engineClient, 'cage-a', probeJsonUrl),
      probeWebContentsFetch(tabBBefore.view.webContents, probeJsonUrl),
      probeGuestContainerCurl(engineClient, 'cage-b', probeJsonUrl)
    ]);
    if (!baseWebA.ok || baseWebA.country !== 'IN' || !baseCliA.ok || baseCliA.country !== 'IN') {
      errors.push(
        `Baseline Cage A dual-end IN verification failed: web=${JSON.stringify(
          baseWebA
        )}, cli=${JSON.stringify(baseCliA)}`
      );
    }
    if (!baseWebB.ok || baseWebB.country !== 'US' || !baseCliB.ok || baseCliB.country !== 'US') {
      errors.push(
        `Baseline Cage B dual-end US verification failed: web=${JSON.stringify(
          baseWebB
        )}, cli=${JSON.stringify(baseCliB)}`
      );
    }

    // =========================================================================
    // SCENARIO 1: Mid-Flight Upstream Proxy Drop -> Automatic Health Monitor
    // Red-Shield Alert + 100% Web/CLI Cut + 0 Host Leak + Cage B Unaffected
    // -> New-Port India Proxy Zero-Restart Hot-Reconnect!
    // =========================================================================
    // Configure background health monitor interval via renderer IPC to 350ms
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.setHealthCheckInterval(350)`,
      true
    );

    const dropStartMs = performance.now();
    await inProxy1.stop();

    // Wait for background CageHealthMonitor automatic periodic tick to trip `proxy_dropped`!
    const dropDeadline = Date.now() + 8000;
    while (Date.now() < dropDeadline) {
      const snap = manager.getSnapshot();
      if (snap.cages['cage-a']?.networkHealth.state === 'proxy_dropped') {
        autoDetectedDropElapsedMs = Number((performance.now() - dropStartMs).toFixed(2));
        break;
      }
      await new Promise((r) => setTimeout(r, 35));
    }

    const cageAAfterDrop = manager.getSnapshot().cages['cage-a'];
    if (
      cageAAfterDrop?.networkHealth.state !== 'proxy_dropped' ||
      !cageAAfterDrop.killSwitchEngaged ||
      !cageAAfterDrop.killSwitchReasons.includes('proxy_dropped')
    ) {
      errors.push(
        `CageHealthMonitor failed to trip proxy_dropped on Cage A: ${JSON.stringify(
          cageAAfterDrop?.networkHealth
        )}, reasons=${JSON.stringify(cageAAfterDrop?.killSwitchReasons)}`
      );
    }

    domDuringDrop = await inspectAlertDom(mainWindow, 'cage-a');
    if (
      !domDuringDrop.sidebarDotClasses.includes('blocked') ||
      !domDuringDrop.hudClasses.includes('danger') ||
      !domDuringDrop.statusbarClasses.includes('alert-danger') ||
      !domDuringDrop.recoveryBarVisible ||
      domDuringDrop.recoveryBarHealthState !== 'proxy_dropped' ||
      !domDuringDrop.hotReconnectBtnVisible ||
      !domDuringDrop.changeNodeBtnVisible
    ) {
      errors.push(
        `Renderer red-alert UI incomplete during proxy_dropped: ${JSON.stringify(domDuringDrop)}`
      );
    }

    // Concurrent adversarial leak attempts on Cage A (Web x3 + Sentinel loopback + CLI x3)
    // alongside live business requests on Cage B (Web + CLI)!
    const sentinelUrl = `http://127.0.0.1:${sentinel.port}/should-never-escape`;
    const [
      dropWebA1,
      dropWebA2,
      dropWebASentinel,
      dropCliA1,
      dropCliA2,
      dropCliA3,
      dropWebB,
      dropCliB
    ] = await Promise.all([
      probeWebContentsFetch(tabABefore.view.webContents, probeJsonUrl, 2000),
      probeWebContentsFetch(tabABefore.view.webContents, targetPageUrl, 2000),
      probeWebContentsFetch(tabABefore.view.webContents, sentinelUrl, 1500),
      probeGuestContainerCurl(engineClient, 'cage-a', probeJsonUrl, 2),
      probeGuestContainerCurl(
        engineClient,
        'cage-a',
        'http://daily-cloudcode-pa.googleapis.com/json',
        2
      ),
      probeGuestContainerCurl(engineClient, 'cage-a', 'http://1.1.1.1/', 2),
      probeWebContentsFetch(tabBBefore.view.webContents, probeJsonUrl, 4000),
      probeGuestContainerCurl(engineClient, 'cage-b', probeJsonUrl, 3)
    ]);

    const webDropProbes = [dropWebA1, dropWebA2, dropWebASentinel];
    const cliDropProbes = [dropCliA1, dropCliA2, dropCliA3];
    cageAWebBlockedCount = webDropProbes.filter((p) => !p.ok).length;
    cageACliBlockedCount = cliDropProbes.filter((p) => !p.ok).length;
    sentinelDirectEscapeHits = sentinel.getHits();
    cageBWebSurvivedDuringADrop = Boolean(dropWebB.ok && dropWebB.country === 'US');
    cageBCliSurvivedDuringADrop = Boolean(dropCliB.ok && dropCliB.country === 'US');

    if (cageAWebBlockedCount !== 3 || cageACliBlockedCount !== 3) {
      errors.push(
        `Cage A leaked traffic during proxy_dropped! webBlocked=${cageAWebBlockedCount}/3, cliBlocked=${cageACliBlockedCount}/3`
      );
    }
    if (sentinelDirectEscapeHits !== 0) {
      errors.push(
        `CRITICAL: Sentinel server observed ${sentinelDirectEscapeHits} direct host escape hits!`
      );
    }
    if (!cageBWebSurvivedDuringADrop || !cageBCliSurvivedDuringADrop) {
      errors.push(
        `Cage B was disrupted by Cage A proxy drop! webB=${JSON.stringify(
          dropWebB
        )}, cliB=${JSON.stringify(dropCliB)}`
      );
    }

    await recordAudit('02-during-cage-a-proxy-drop');

    // Verify clicking `[data-testid="change-proxy-node-btn"]` (`更换代理节点`) opens the Edit Modal cleanly!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="change-proxy-node-btn"]');
        if (btn) btn.click();
      })()`,
      true
    );
    await new Promise((r) => setTimeout(r, 80));
    const modalOpenedCheck = (await mainWindow.webContents.executeJavaScript(
      `Boolean(document.querySelector('[data-testid="profile-modal"]'))`,
      true
    )) as boolean;
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const closeBtn = document.querySelector('[data-testid="profile-modal"] .modal-close-btn');
        if (closeBtn) closeBtn.click();
      })()`,
      true
    );
    await new Promise((r) => setTimeout(r, 80));
    const modalClosedCheck = (await mainWindow.webContents.executeJavaScript(
      `!document.querySelector('[data-testid="profile-modal"]')`,
      true
    )) as boolean;
    changeNodeModalOpenedAndClosed = modalOpenedCheck && modalClosedCheck;
    if (!changeNodeModalOpenedAndClosed) {
      errors.push(
        `'更换代理节点' button modal toggle failed (opened=${modalOpenedCheck}, closed=${modalClosedCheck})`
      );
    }

    // Start a NEW healthy India upstream proxy on a brand-new port (`newInPort !== initialInPort`)
    let inProxy2 = await spawnControllableProxy({
      liveMode,
      engineClient,
      region: 'IN',
      mockIp: '103.21.244.22',
      liveRawProxyUrl: process.env.CAGE_A_PROXY
    });
    proxiesToCleanup.push(inProxy2);
    if (inProxy2.port === initialInPort) {
      inProxy2 = await spawnControllableProxy({
        liveMode,
        engineClient,
        region: 'IN',
        mockIp: '103.21.244.22',
        liveRawProxyUrl: process.env.CAGE_A_PROXY
      });
      proxiesToCleanup.push(inProxy2);
    }
    newInPort = inProxy2.port;

    // Update stored proxy config (reactivateIfActive: false so we next click the real `⚡ 一键热重连` button!)
    await manager.updateCageProfile(
      {
        id: 'cage-a',
        proxy: inProxy2.proxyInput
      },
      { reactivateIfActive: false }
    );

    const reconStartMs = performance.now();
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="hot-reconnect-btn"]');
        if (!btn) throw new Error('Missing hot-reconnect-btn');
        btn.click();
      })()`,
      true
    );

    const reconDeadline = Date.now() + 10000;
    while (Date.now() < reconDeadline) {
      const snap = manager.getSnapshot();
      const ca = snap.cages['cage-a'];
      if (ca && ca.networkHealth.state === 'healthy' && !ca.killSwitchEngaged) {
        hotReconnectElapsedMs = Number((performance.now() - reconStartMs).toFixed(2));
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    domAfterReconnect = await inspectAlertDom(mainWindow, 'cage-a');
    if (
      domAfterReconnect.recoveryBarVisible ||
      !domAfterReconnect.hudClasses.includes('locked') ||
      domAfterReconnect.statusbarClasses.includes('alert-danger')
    ) {
      errors.push(
        `Renderer alert bar / HUD did not return to green locked state after hot reconnect: ${JSON.stringify(
          domAfterReconnect
        )}`
      );
    }

    // Verify 0 VM restart, 0 container restart, 0 PTY drop, 0 tab recreation, 100% localStorage preserved!
    const afterReconnectAudit = await recordAudit('03-after-hot-reconnect-new-port');
    vmPidPreserved =
      vmServicePidInitial !== null && afterReconnectAudit.vmServicePid === vmServicePidInitial;

    const containerAAfter = await engineClient.getContainerStatus('cage-a');
    containerAnchorPidAfter = containerAAfter.anchor_pid;
    containerAnchorPidPreserved =
      containerAnchorPidBefore !== null &&
      containerAnchorPidAfter === containerAnchorPidBefore;

    const ptyListAfter = manager.ptyManager.listSessions('cage-a');
    ptyGuestPidAfter = ptyListAfter[0]?.guestPid ?? null;
    ptySessionPreserved =
      ptyListAfter.length === 1 &&
      !ptyListAfter[0].exited &&
      ptyGuestPidBefore !== null &&
      ptyGuestPidAfter === ptyGuestPidBefore;

    const gwAAfter = manager.getManagedCage('cage-a').gateway;
    localProxyPortPreserved =
      Boolean(gwAAfter) &&
      gwAAfter!.local_proxy_port === localProxyPortABefore &&
      gwAAfter!.vsock_port === vsockPortABefore;

    const tabAAfter = manager.getActiveTab('cage-a');
    tabIdPreserved = Boolean(tabAAfter && tabAAfter.id === tabIdABefore);

    localStorageTokenAfter = tabAAfter
      ? ((await tabAAfter.view.webContents.executeJavaScript(
          `localStorage.getItem('gulu_step42_login_token')`,
          true
        )) as string | null)
      : null;
    localStoragePreserved = localStorageTokenAfter === expectedAuthToken;

    if (!vmPidPreserved) {
      errors.push(
        `VM PID changed across hot reconnect (${vmServicePidInitial} -> ${afterReconnectAudit.vmServicePid})`
      );
    }
    if (!containerAnchorPidPreserved) {
      errors.push(
        `Container Anchor PID changed across hot reconnect (${containerAnchorPidBefore} -> ${containerAnchorPidAfter})`
      );
    }
    if (!ptySessionPreserved) {
      errors.push(
        `PTY session was not preserved across hot reconnect (before=${ptyGuestPidBefore}, after=${ptyGuestPidAfter})`
      );
    }
    if (!localProxyPortPreserved) {
      errors.push('Local proxy port or vsock port changed across hot reconnect');
    }
    if (!tabIdPreserved || !localStoragePreserved) {
      errors.push(
        `Browser tab or localStorage login token lost across hot reconnect (tabPreserved=${tabIdPreserved}, token=${localStorageTokenAfter})`
      );
    }

    // Verify both Web & CLI immediately reach the new India upstream proxy (`country === 'IN'`)!
    const [recWebA, recCliA] = await Promise.all([
      probeWebContentsFetch(tabAAfter!.view.webContents, probeJsonUrl),
      probeGuestContainerCurl(engineClient, 'cage-a', probeJsonUrl)
    ]);
    cageAWebRecoveredCountry = recWebA.country;
    cageAWebRecoveredIp = recWebA.ip;
    cageACliRecoveredCountry = recCliA.country;
    cageACliRecoveredIp = recCliA.ip;

    if (
      !recWebA.ok ||
      recWebA.country !== 'IN' ||
      !recCliA.ok ||
      recCliA.country !== 'IN' ||
      (!liveMode &&
        (recWebA.ip !== '103.21.244.22' || recCliA.ip !== '103.21.244.22'))
    ) {
      errors.push(
        `Cage A dual-end recovery on new India proxy failed: web=${JSON.stringify(
          recWebA
        )}, cli=${JSON.stringify(recCliA)}`
      );
    }

    // Restore normal 30s health check interval for Scenario 2 so background ticks don't interfere mid-step
    manager.setHealthMonitorIntervalMs(30_000);

    // =========================================================================
    // SCENARIO 2: Mac Lid-Close Sleep / Wake (`suspend` / `resume`) +
    // Guest `sync_clock` Calibration + Manual Kill Switch Preservation +
    // Cross-Country Proxy Drift (`IN -> US`) Deadlock & Recovery!
    // =========================================================================
    // Step 2.0: User manually enables `manual` Kill Switch on Cage B!
    await manager.setKillSwitch('cage-b', true);
    const snapBeforeSuspend = manager.getSnapshot();
    manualKillSwitchEngagedBeforeSuspend = Boolean(
      snapBeforeSuspend.cages['cage-b']?.manualKillSwitchEngaged &&
        snapBeforeSuspend.cages['cage-b']?.killSwitchEngaged &&
        snapBeforeSuspend.cages['cage-b']?.killSwitchReasons.includes('manual')
    );
    if (!manualKillSwitchEngagedBeforeSuspend) {
      errors.push('Failed setting manual Kill Switch on Cage B prior to suspend');
    }

    // Skew Guest VM CLOCK_REALTIME backward by -185 seconds to simulate 3 minutes of lid-closed sleep freeze!
    const hostNowSecBeforeSkew = Math.floor(Date.now() / 1000);
    await engineClient.syncGuestClock({
      unix_seconds: hostNowSecBeforeSkew - 185,
      unix_nanos: 0
    });
    const guestSecWhileSkewed = await readGuestEpochSeconds(engineClient, 'cage-a');
    skewedGuestDeltaBeforeResumeSec = Number(
      (Date.now() / 1000 - guestSecWhileSkewed).toFixed(2)
    );
    if (skewedGuestDeltaBeforeResumeSec < 175) {
      errors.push(
        `Expected skewed Guest clock delta >= 175s before resume, got ${skewedGuestDeltaBeforeResumeSec}s`
      );
    }

    // Trigger simulated `suspend` via IPC (`window.gulugulu.simulatePowerEvent('suspend')`)
    const suspendT0 = performance.now();
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.simulatePowerEvent('suspend')`,
      true
    );
    suspendCutElapsedMs = Number((performance.now() - suspendT0).toFixed(2));

    const snapDuringSuspend = manager.getSnapshot();
    const cageADuringSuspend = snapDuringSuspend.cages['cage-a'];
    if (
      !snapDuringSuspend.powerState?.suspended ||
      !cageADuringSuspend?.killSwitchEngaged ||
      !cageADuringSuspend.killSwitchReasons.includes('sleep_guard')
    ) {
      errors.push(
        `Cage A did not immediately engage sleep_guard on suspend: power=${JSON.stringify(
          snapDuringSuspend.powerState
        )}, reasons=${JSON.stringify(cageADuringSuspend?.killSwitchReasons)}`
      );
    }

    const [suspWebA, suspCliA] = await Promise.all([
      probeWebContentsFetch(tabAAfter!.view.webContents, probeJsonUrl, 2000),
      probeGuestContainerCurl(engineClient, 'cage-a', probeJsonUrl, 2)
    ]);
    cageAWebBlockedDuringSuspend = !suspWebA.ok;
    cageACliBlockedDuringSuspend = !suspCliA.ok;
    if (!cageAWebBlockedDuringSuspend || !cageACliBlockedDuringSuspend) {
      errors.push(
        `Traffic leaked on Cage A while suspended! web=${JSON.stringify(
          suspWebA
        )}, cli=${JSON.stringify(suspCliA)}`
      );
    }

    await recordAudit('04-during-macos-suspend-sleep-guard');

    // Sub-scenario 2a: Trigger `resume` with healthy same-country (`IN`) proxy
    const wake2aT0 = performance.now();
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.simulatePowerEvent('resume')`,
      true
    );
    wake2aResumeElapsedMs = Number((performance.now() - wake2aT0).toFixed(2));

    const snapAfterWake2a = manager.getSnapshot();
    clockSyncSnapshot = snapAfterWake2a.powerState?.lastClockSync ?? null;
    const guestSecAfterWake2a = await readGuestEpochSeconds(engineClient, 'cage-a');
    guestDeltaAfterResumeSec = Number(
      Math.abs(Date.now() / 1000 - guestSecAfterWake2a).toFixed(3)
    );
    clockCalibratedAccurately = Boolean(
      clockSyncSnapshot?.ok &&
        clockSyncSnapshot.synced &&
        clockSyncSnapshot.driftMs >= 175_000 &&
        guestDeltaAfterResumeSec <= 2.0
    );
    if (!clockCalibratedAccurately) {
      errors.push(
        `Guest sync_clock calibration failed on resume: clockSync=${JSON.stringify(
          clockSyncSnapshot
        )}, postWakeDeltaSec=${guestDeltaAfterResumeSec}`
      );
    }

    const [wakeWebA, wakeCliA, wakeWebB, wakeCliB] = await Promise.all([
      probeWebContentsFetch(tabAAfter!.view.webContents, probeJsonUrl),
      probeGuestContainerCurl(engineClient, 'cage-a', probeJsonUrl),
      probeWebContentsFetch(tabBBefore.view.webContents, probeJsonUrl, 2000),
      probeGuestContainerCurl(engineClient, 'cage-b', probeJsonUrl, 2)
    ]);
    cageARecoveredAfterSameCountryWake = Boolean(
      wakeWebA.ok &&
        wakeWebA.country === 'IN' &&
        wakeCliA.ok &&
        wakeCliA.country === 'IN' &&
        snapAfterWake2a.cages['cage-a']?.networkHealth.state === 'healthy' &&
        !snapAfterWake2a.cages['cage-a']?.killSwitchEngaged
    );
    if (!cageARecoveredAfterSameCountryWake) {
      errors.push(
        `Cage A failed auto-recovery after same-country resume: web=${JSON.stringify(
          wakeWebA
        )}, cli=${JSON.stringify(wakeCliA)}`
      );
    }

    // CRITICAL ASSERTION: Cage B MUST still hold `manual` physical cut!
    const cageBAfterWake2a = snapAfterWake2a.cages['cage-b'];
    cageBKillSwitchReasonsAfterWake = cageBAfterWake2a?.killSwitchReasons ?? [];
    cageBManualKillSwitchStrictlyPreserved = Boolean(
      cageBAfterWake2a?.killSwitchEngaged &&
        cageBAfterWake2a.manualKillSwitchEngaged &&
        cageBKillSwitchReasonsAfterWake.length === 1 &&
        cageBKillSwitchReasonsAfterWake[0] === 'manual'
    );
    cageBWebStillBlockedAfterWake = !wakeWebB.ok;
    cageBCliStillBlockedAfterWake = !wakeCliB.ok;

    if (
      !cageBManualKillSwitchStrictlyPreserved ||
      !cageBWebStillBlockedAfterWake ||
      !cageBCliStillBlockedAfterWake
    ) {
      errors.push(
        `CRITICAL: Wake resume accidentally unlocked Cage B manual Kill Switch! state=${JSON.stringify(
          {
            killSwitchEngaged: cageBAfterWake2a?.killSwitchEngaged,
            manualKillSwitchEngaged: cageBAfterWake2a?.manualKillSwitchEngaged,
            reasons: cageBKillSwitchReasonsAfterWake,
            wakeWebB,
            wakeCliB
          }
        )}`
      );
    }

    // Sub-scenario 2b: `suspend` -> Point Cage A (`IN`) upstream to `US` proxy -> `resume` -> `COUNTRY_MISMATCH` (`region_drift`) deadlock!
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.simulatePowerEvent('suspend')`,
      true
    );
    await manager.updateCageProfile(
      {
        id: 'cage-a',
        proxy: usProxy.proxyInput
      },
      { reactivateIfActive: false }
    );

    const wake2bT0 = performance.now();
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.simulatePowerEvent('resume')`,
      true
    );
    wake2bDriftElapsedMs = Number((performance.now() - wake2bT0).toFixed(2));

    const snapAfterDriftWake = manager.getSnapshot();
    const cageAAfterDriftWake = snapAfterDriftWake.cages['cage-a'];
    driftHealthState = cageAAfterDriftWake?.networkHealth.state ?? '';
    driftErrorCode = cageAAfterDriftWake?.networkHealth.lastErrorCode ?? null;
    driftMeasuredCountry = cageAAfterDriftWake?.lastPreflight?.actualCountry ?? null;

    if (
      driftHealthState !== 'region_drift' ||
      driftErrorCode !== 'COUNTRY_MISMATCH' ||
      driftMeasuredCountry !== 'US' ||
      !cageAAfterDriftWake?.killSwitchEngaged ||
      !cageAAfterDriftWake.killSwitchReasons.includes('region_drift')
    ) {
      errors.push(
        `Wake Pre-flight failed to deadlock Cage A into region_drift on IN->US drift: ${JSON.stringify(
          {
            driftHealthState,
            driftErrorCode,
            driftMeasuredCountry,
            killSwitchEngaged: cageAAfterDriftWake?.killSwitchEngaged,
            reasons: cageAAfterDriftWake?.killSwitchReasons
          }
        )}`
      );
    }

    domDuringRegionDrift = await inspectAlertDom(mainWindow, 'cage-a');
    if (
      !domDuringRegionDrift.hudClasses.includes('danger') ||
      !domDuringRegionDrift.recoveryBarVisible ||
      domDuringRegionDrift.recoveryBarHealthState !== 'region_drift' ||
      domDuringRegionDrift.recoveryBarCode !== 'COUNTRY_MISMATCH'
    ) {
      errors.push(
        `Renderer DOM did not display region_drift COUNTRY_MISMATCH alert: ${JSON.stringify(
          domDuringRegionDrift
        )}`
      );
    }

    const [driftWebA, driftCliA] = await Promise.all([
      probeWebContentsFetch(tabAAfter!.view.webContents, probeJsonUrl, 2000),
      probeGuestContainerCurl(engineClient, 'cage-a', probeJsonUrl, 2)
    ]);
    cageAWebBlockedDuringDrift = !driftWebA.ok;
    cageACliBlockedDuringDrift = !driftCliA.ok;
    if (!cageAWebBlockedDuringDrift || !cageACliBlockedDuringDrift) {
      errors.push(
        `CRITICAL: Dirty US traffic escaped from Cage A during region_drift! web=${JSON.stringify(
          driftWebA
        )}, cli=${JSON.stringify(driftCliA)}`
      );
    }

    await recordAudit('05-during-wake-region-drift-deadlock');

    // Switch Cage A back to healthy India proxy (`inProxy2`) and click `⚡ 一键热重连`!
    await manager.updateCageProfile(
      {
        id: 'cage-a',
        proxy: inProxy2.proxyInput
      },
      { reactivateIfActive: false }
    );
    const postDriftReconT0 = performance.now();
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="hot-reconnect-btn"]');
        if (!btn) throw new Error('Missing hot-reconnect-btn during region_drift');
        btn.click();
      })()`,
      true
    );

    const postDriftDeadline = Date.now() + 10000;
    while (Date.now() < postDriftDeadline) {
      const ca = manager.getSnapshot().cages['cage-a'];
      if (ca && ca.networkHealth.state === 'healthy' && !ca.killSwitchEngaged) {
        postDriftHotReconnectElapsedMs = Number(
          (performance.now() - postDriftReconT0).toFixed(2)
        );
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    const [finalWebA, finalCliA] = await Promise.all([
      probeWebContentsFetch(tabAAfter!.view.webContents, probeJsonUrl),
      probeGuestContainerCurl(engineClient, 'cage-a', probeJsonUrl)
    ]);
    cageARecoveredAfterDriftFix = Boolean(
      finalWebA.ok &&
        finalWebA.country === 'IN' &&
        finalCliA.ok &&
        finalCliA.country === 'IN'
    );
    if (!cageARecoveredAfterDriftFix) {
      errors.push(
        `Cage A failed recovery after switching back to India proxy: web=${JSON.stringify(
          finalWebA
        )}, cli=${JSON.stringify(finalCliA)}`
      );
    }

    const finalToken = (await tabAAfter!.view.webContents.executeJavaScript(
      `localStorage.getItem('gulu_step42_login_token')`,
      true
    )) as string | null;
    const finalContainerA = await engineClient.getContainerStatus('cage-a');
    localStorageStillPreservedAtEnd =
      finalToken === expectedAuthToken &&
      finalContainerA.anchor_pid === containerAnchorPidBefore;
    if (!localStorageStillPreservedAtEnd) {
      errors.push(
        `End-of-run state drift: token=${finalToken}, anchorPid=${finalContainerA.anchor_pid} (expected ${containerAnchorPidBefore})`
      );
    }

    const finalAudit = await recordAudit('06-final-post-recovery-steady-state');
    vmServicePidFinal = finalAudit.vmServicePid;
    if (vmServicePidFinal !== vmServicePidInitial) {
      errors.push(
        `VM PID changed by end of run (${vmServicePidInitial} -> ${vmServicePidFinal})`
      );
    }
  } finally {
    await sentinel.close().catch(() => {});
    for (const p of proxiesToCleanup) {
      await p.stop().catch(() => {});
    }
  }

  const totalHypervisorPublicSockets = checkpoints.reduce(
    (sum, cp) => sum + cp.hypervisorIpSockets.length,
    0
  );
  const totalHostEscapeSockets = checkpoints.reduce(
    (sum, cp) =>
      sum + cp.electronNonLoopbackSockets.length + cp.daemonUnexpectedSockets.length,
    0
  );
  const allCheckpointsPassed =
    checkpoints.length >= 6 && checkpoints.every((cp) => cp.passed);

  const report: Step42VerificationReport = {
    ok: errors.length === 0 && allCheckpointsPassed,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    arch: process.arch,
    daemonPid: engineClient.daemonPid,
    vmServicePidInitial,
    vmServicePidFinal,
    scenario1ProxyDropAndHotReconnect: {
      initialInPort,
      newInPort,
      vmPidPreserved,
      containerAnchorPidBefore,
      containerAnchorPidAfter,
      containerAnchorPidPreserved,
      ptyGuestPidBefore,
      ptyGuestPidAfter,
      ptySessionPreserved,
      localProxyPortPreserved,
      tabIdPreserved,
      localStorageTokenBefore,
      localStorageTokenAfter,
      localStoragePreserved,
      autoDetectedDropElapsedMs,
      domDuringDrop,
      changeNodeModalOpenedAndClosed,
      cageAWebBlockedCount,
      cageACliBlockedCount,
      sentinelDirectEscapeHits,
      cageBWebSurvivedDuringADrop,
      cageBCliSurvivedDuringADrop,
      hotReconnectElapsedMs,
      domAfterReconnect,
      cageAWebRecoveredCountry,
      cageAWebRecoveredIp,
      cageACliRecoveredCountry,
      cageACliRecoveredIp
    },
    scenario2SleepWakeClockAndRegionDrift: {
      manualKillSwitchEngagedBeforeSuspend,
      suspendCutElapsedMs,
      cageAWebBlockedDuringSuspend,
      cageACliBlockedDuringSuspend,
      skewedGuestDeltaBeforeResumeSec,
      clockSyncSnapshot,
      guestDeltaAfterResumeSec,
      clockCalibratedAccurately,
      wake2aResumeElapsedMs,
      cageARecoveredAfterSameCountryWake,
      cageBManualKillSwitchStrictlyPreserved,
      cageBKillSwitchReasonsAfterWake,
      cageBWebStillBlockedAfterWake,
      cageBCliStillBlockedAfterWake,
      wake2bDriftElapsedMs,
      driftHealthState,
      driftErrorCode,
      driftMeasuredCountry,
      domDuringRegionDrift,
      cageAWebBlockedDuringDrift,
      cageACliBlockedDuringDrift,
      postDriftHotReconnectElapsedMs,
      cageARecoveredAfterDriftFix,
      localStorageStillPreservedAtEnd
    },
    scenario3ZeroLeakSocketAudit: {
      checkpoints,
      allCheckpointsPassed,
      totalHypervisorPublicSockets,
      totalHostEscapeSockets
    },
    errors
  };

  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outputPath), JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  return report;
}
