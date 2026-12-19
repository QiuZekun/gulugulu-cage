import { app, BrowserWindow, type WebContents } from 'electron';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AI_CLI_TOOLS,
  type AiCliToolId,
  type CageCliToolStatus
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';

// Anti-Hang Hard Rule #2: Top-level uncaughtException / unhandledRejection / 180s hard exit timer
// strictly active whenever Electron is launched with `--verify-step-6.1`.
if (
  process.argv.includes('--verify-step-6.1') ||
  process.argv.includes('--verify-step-6.1-electron')
) {
  process.on('uncaughtException', (err) => {
    console.error('[verify-step-6.1] uncaughtException:', err);
    app.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[verify-step-6.1] unhandledRejection:', reason);
    app.exit(1);
  });
  const topLevelHardTimer = setTimeout(() => {
    console.error('TIMEOUT');
    app.exit(1);
  }, 180000);
  topLevelHardTimer.unref();
}

export interface Step61VerifyContext {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  repoRoot: string;
  userDataDir: string;
  screenshotDir?: string;
  outputPath?: string;
}

export interface Step61MenuGeometrySample {
  label: string;
  theme: 'dark' | 'light';
  windowWidth: number;
  windowHeight: number;
  topbarHeightPx: number;
  terminalHeaderHeightPx: number;
  terminalHeaderWrapped: boolean;
  paneRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  menuRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  nativeWebViewBounds: { x: number; y: number; width: number; height: number };
  menuContainedInTerminalPane: boolean;
  zeroWebViewOcclusion: boolean;
  zeroDocHorizontalOverflow: boolean;
}

export interface Step61OAuthProviderResult {
  provider: 'claude' | 'openai' | 'google';
  authorizeHost: string;
  launcherUsed: 'xdg-open' | '$BROWSER';
  callbackPort: number;
  launcherExitCode: number;
  tabOpenedInCageA: boolean;
  callbackReceivedInCageANetns: boolean;
  receivedState: string;
  renderedSuccessHtml: boolean;
}

export interface Step61VerifyReport {
  ok: boolean;
  errors: string[];
  screenshots: string[];
  registryAndInitialProbe: {
    registeredToolIds: AiCliToolId[];
    agyDisplayName: string;
    agyTabTitle: string;
    agyButtonText: string;
    agyMenuItemRenderedNoGemini: boolean;
    agyInitialInstalled: boolean;
    agyInitialPreinstalled: boolean;
    agyInitialVersion: string | null;
    agyInitialBinaryPath: string | null;
    nonPreinstalledInitiallyUninstalled: boolean;
    pathPersistedInShellRc: boolean;
  };
  diskCacheAndStatusbarAudit: {
    rootfsTotalMB: number;
    rootfsAvailMB: number;
    tmpfsTotalMB: number;
    resolvConfHasTimeout10Attempts3: boolean;
    resolvConfOnlyCageGatewayNameserver: boolean;
    resolvConfRaw: string;
    brokenOptionalDepSmokeIntercepted: boolean;
    brokenOptionalDepListToolsStayedFalse: boolean;
    zeroNpmCacheResidueAfterInstall: boolean;
    zeroNpmCacheResidueAfterUpgrade: boolean;
    zeroNpmCacheResidueAfterUninstall: boolean;
    reclaimMemoryRpcOk: boolean;
    balloonPulsed: boolean;
    balloonPulseTargetMB: number;
    beforeReclaimVmPhysFootprintMB: number;
    afterReclaimVmPhysFootprintMB: number;
    reclaimedVmPhysFootprintDeltaMB: number;
    beforeGuestRamDirtyMB: number;
    afterGuestRamDirtyMB: number;
    reclaimedGuestRamDirtyDeltaMB: number;
    statusbarMemoryText: string;
    statusbarMemoryCleanNo25Gb: boolean;
  };
  offlineProxyRegistryRouting: {
    registryUrl: string;
    totalRegistryHttpRequests: number;
    requestsViaCageAProxy: number;
    requestsViaCageBProxy: number;
    directHostBypassRequests: number;
    cageAAtypDomainRegistryConnects: number;
  };
  cageAInstallLaunchAndUpgrade: {
    claudeInstalledViaUiClick: boolean;
    claudeAutoLaunchedTui: boolean;
    claudeBinaryOnDiskPath: string;
    claudeInitialVersion: string | null;
    claudeUpgradedVersion: string | null;
    claudeTabTitleReusedAfterClose: boolean;
    codexInstalledViaUiClick: boolean;
    codexAutoLaunchedTui: boolean;
    codexBinaryOnDiskPath: string;
    codexInstalledVersion: string | null;
    plainBashClaudeVersionOutput: string;
    plainBashCodexVersionOutput: string;
    plainBashPathContainsGuluguluCli: boolean;
    uiMenuBadgeAutoRefreshed: boolean;
  };
  crossCageIsolationRedline: {
    cageBListAllNonPreinstalledFalse: boolean;
    cageBWhichClaudeEmpty: boolean;
    cageBWhichCodexEmpty: boolean;
    cageBClaudeCredentialsInvisible: boolean;
    cageBCodexCredentialsInvisible: boolean;
    cageADataDirMaskedInCageB: boolean;
  };
  multiProviderSameCageOAuth: {
    providers: Step61OAuthProviderResult[];
    allThreeClosedLoopOk: boolean;
    totalBrowserWindows: number;
    cageBTabCountDelta: number;
    crossCageCallbackFromCageBBlocked: boolean;
  };
  uninstallAndWorkspaceSafety: {
    agyUninstallRejected: boolean;
    agyStillInstalledAfterReject: boolean;
    codexUninstalledOk: boolean;
    codexBinaryRemovedFromCageA: boolean;
    workspaceProjectFilePreserved: boolean;
  };
  dualThemeAndGeometryAudit: {
    samples: Step61MenuGeometrySample[];
    allSamplesZeroWrapAndZeroOcclusion: boolean;
  };
}

// =============================================================================
// Minimal Deterministic POSIX ustar `.tgz` Builder for Offline Mock npm Packages
// =============================================================================

interface TarFileEntry {
  name: string;
  mode: number;
  content: Buffer;
}

function writeOctalField(buf: Buffer, offset: number, length: number, value: number): void {
  const oct = value.toString(8).padStart(length - 1, '0');
  buf.write(oct, offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function buildTgzArchive(entries: TarFileEntry[]): {
  tgz: Buffer;
  shasumHex: string;
  integritySha512: string;
} {
  const blocks: Buffer[] = [];
  const mtimeSec = 1735689600;

  for (const entry of entries) {
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(100, Buffer.byteLength(entry.name)), 'utf8');
    writeOctalField(header, 100, 8, entry.mode);
    writeOctalField(header, 108, 8, 0);
    writeOctalField(header, 116, 8, 0);
    writeOctalField(header, 124, 12, entry.content.length);
    writeOctalField(header, 136, 12, mtimeSec);
    // Checksum placeholder: 8 spaces (0x20)
    header.fill(0x20, 148, 156);
    header[156] = '0'.charCodeAt(0); // Typeflag '0' = regular file
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');

    let sum = 0;
    for (let i = 0; i < 512; i++) {
      sum += header[i];
    }
    const chk = sum.toString(8).padStart(6, '0');
    header.write(chk, 148, 6, 'ascii');
    header[154] = 0;
    header[155] = 0x20;

    blocks.push(header);
    blocks.push(entry.content);
    const rem = entry.content.length % 512;
    if (rem > 0) {
      blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }

  // End-of-archive: two 512-byte zero blocks
  blocks.push(Buffer.alloc(1024, 0));
  const tarBuf = Buffer.concat(blocks);
  const tgz = zlib.gzipSync(tarBuf, { level: 6 });
  const shasumHex = crypto.createHash('sha1').update(tgz).digest('hex');
  const integritySha512 = `sha512-${crypto.createHash('sha512').update(tgz).digest('base64')}`;
  return { tgz, shasumHex, integritySha512 };
}

function buildMockCliJsSource(params: {
  toolId: 'claude' | 'codex';
  displayName: string;
  version: string;
  credDirName: string;
  extraHomeDotFile?: string;
  requireOptionalNativePkg?: string;
}): string {
  return `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const VERSION = ${JSON.stringify(params.version)};
const DISPLAY_NAME = ${JSON.stringify(params.displayName)};
const TOOL_ID = ${JSON.stringify(params.toolId)};
const CRED_DIR = ${JSON.stringify(params.credDirName)};
const EXTRA_DOT_FILE = ${JSON.stringify(params.extraHomeDotFile ?? '')};
const REQUIRED_NATIVE_PKG = ${JSON.stringify(params.requireOptionalNativePkg ?? '')};

if (REQUIRED_NATIVE_PKG) {
  try {
    require.resolve(REQUIRED_NATIVE_PKG + '/package.json');
  } catch (_) {
    process.stderr.write('Error: Missing optional dependency ' + REQUIRED_NATIVE_PKG + '\\n');
    process.exit(1);
  }
}

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v') || args.includes('-V')) {
  process.stdout.write(VERSION + ' (' + DISPLAY_NAME + ')\\n');
  process.exit(0);
}

const home = process.env.HOME || os.homedir();
const cdir = path.join(home, CRED_DIR);
fs.mkdirSync(cdir, { recursive: true, mode: 0o700 });
fs.writeFileSync(
  path.join(cdir, 'session-auth.json'),
  JSON.stringify({ tool: TOOL_ID, version: VERSION, home, pid: process.pid }) + '\\n',
  { encoding: 'utf8', mode: 0o600 }
);
if (EXTRA_DOT_FILE) {
  fs.writeFileSync(
    path.join(home, EXTRA_DOT_FILE),
    JSON.stringify({ tool: TOOL_ID, version: VERSION, home }) + '\\n',
    { encoding: 'utf8', mode: 0o600 }
  );
}

process.stdout.write('╭──────────────────────────────────────────────────╮\\n');
process.stdout.write('│ ' + DISPLAY_NAME + ' v' + VERSION + ' [CAGE_TUI_READY:' + TOOL_ID + ']\\n');
process.stdout.write('│ HOME=' + home + '\\n');
process.stdout.write('╰──────────────────────────────────────────────────╯\\n');

if (args.includes('--once')) {
  process.exit(0);
}

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: TOOL_ID + '> '
});
rl.prompt();
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (trimmed === '/exit' || trimmed === 'exit' || trimmed === '/quit') {
    rl.close();
    process.exit(0);
  }
  process.stdout.write(TOOL_ID + '-ack:' + trimmed + '\\n');
  rl.prompt();
});
rl.on('close', () => process.exit(0));
`;
}

interface MockNpmPackageRelease {
  pkgName: string;
  binName?: string;
  version: string;
  optionalDependencies?: Record<string, string>;
  os?: string[];
  cpu?: string[];
  tarballUrlPath: string;
  tgz: Buffer;
  shasumHex: string;
  integritySha512: string;
}

function createMockNpmRelease(params: {
  pkgName: string;
  binName: 'claude' | 'codex';
  displayName: string;
  version: string;
  credDirName: string;
  extraHomeDotFile?: string;
  optionalDependencies?: Record<string, string>;
  requireOptionalNativePkg?: string;
}): MockNpmPackageRelease {
  const shortPkg = params.pkgName.split('/').pop()!;
  const pkgJsonObj: Record<string, unknown> = {
    name: params.pkgName,
    version: params.version,
    description: `Offline deterministic verification package for ${params.displayName}`,
    bin: {
      [params.binName]: `bin/${params.binName}.js`
    },
    ...(params.optionalDependencies ? { optionalDependencies: params.optionalDependencies } : {})
  };
  const cliJs = buildMockCliJsSource({
    toolId: params.binName,
    displayName: params.displayName,
    version: params.version,
    credDirName: params.credDirName,
    extraHomeDotFile: params.extraHomeDotFile,
    requireOptionalNativePkg: params.requireOptionalNativePkg
  });

  const built = buildTgzArchive([
    {
      name: 'package/package.json',
      mode: 0o644,
      content: Buffer.from(JSON.stringify(pkgJsonObj, null, 2) + '\n', 'utf8')
    },
    {
      name: `package/bin/${params.binName}.js`,
      mode: 0o755,
      content: Buffer.from(cliJs, 'utf8')
    }
  ]);

  return {
    pkgName: params.pkgName,
    binName: params.binName,
    version: params.version,
    optionalDependencies: params.optionalDependencies,
    tarballUrlPath: `/${params.pkgName}/-/${shortPkg}-${params.version}.tgz`,
    tgz: built.tgz,
    shasumHex: built.shasumHex,
    integritySha512: built.integritySha512
  };
}

function createMockNativeBinaryAddonRelease(params: {
  pkgName: string;
  version: string;
  osList: string[];
  cpuList: string[];
}): MockNpmPackageRelease {
  const shortPkg = params.pkgName.split('/').pop()!;
  const pkgJsonObj = {
    name: params.pkgName,
    version: params.version,
    os: params.osList,
    cpu: params.cpuList,
    main: 'index.js'
  };
  const built = buildTgzArchive([
    {
      name: 'package/package.json',
      mode: 0o644,
      content: Buffer.from(JSON.stringify(pkgJsonObj, null, 2) + '\n', 'utf8')
    },
    {
      name: 'package/index.js',
      mode: 0o644,
      content: Buffer.from(`module.exports = { nativeReady: true, version: ${JSON.stringify(params.version)} };\n`, 'utf8')
    }
  ]);
  return {
    pkgName: params.pkgName,
    version: params.version,
    os: params.osList,
    cpu: params.cpuList,
    tarballUrlPath: `/${params.pkgName}/-/${shortPkg}-${params.version}.tgz`,
    tgz: built.tgz,
    shasumHex: built.shasumHex,
    integritySha512: built.integritySha512
  };
}

// =============================================================================
// Offline Mock npm Registry + Multi-Provider TLS 1.3 OAuth + Dual SOCKS5 Proxies
// =============================================================================

const REGISTRY_DOMAIN = 'registry.npm.cage.test';
const REGISTRY_BASE_URL = `http://${REGISTRY_DOMAIN}`;

interface MockIdentity {
  country: string;
  city: string;
  timezone: string;
  ip: string;
  asn: string;
  org: string;
  dnsPop: string;
  resolvedTargetIPv4: string;
}

function parseSocks5Connect(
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

function extractDnsQname(query: Buffer): { qname: string; qEnd: number; qtype: number } | null {
  if (query.length < 17) return null;
  let idx = 12;
  const labels: string[] = [];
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
    if (idx + 1 + ln > query.length) return null;
    labels.push(query.subarray(idx + 1, idx + 1 + ln).toString('ascii').toLowerCase());
    idx += 1 + ln;
  }
  const qEnd = idx + 4;
  if (qEnd > query.length) return null;
  const qtype = (query[qEnd - 4] << 8) | query[qEnd - 3];
  return { qname: labels.join('.'), qEnd, qtype };
}

function resolveSyntheticIPv4ForDomain(qname: string, fallbackIp: string): string {
  if (qname === REGISTRY_DOMAIN) return '198.18.206.10';
  if (qname === 'claude.ai' || qname.endsWith('.claude.ai')) return '198.18.206.21';
  if (qname === 'auth.openai.com' || qname.endsWith('.openai.com')) return '198.18.206.22';
  if (qname === 'accounts.google.com' || qname.endsWith('.google.com')) return '198.18.206.23';
  return fallbackIp;
}

function buildDnsReply(query: Buffer, identity: MockIdentity): Buffer {
  const parsed = extractDnsQname(query);
  if (!parsed) {
    return Buffer.from([0, 0, 0x81, 0x81, 0, 0, 0, 0, 0, 0, 0, 0]);
  }
  const tx0 = query[0];
  const tx1 = query[1];
  const { qname, qEnd, qtype } = parsed;
  const question = query.subarray(12, qEnd);

  let answer = Buffer.alloc(0);
  let anCount = 0;
  if (qtype === 1) {
    const ipv4 = resolveSyntheticIPv4ForDomain(qname, identity.resolvedTargetIPv4);
    const octets = ipv4.split('.').map((x) => Number(x));
    anCount = 1;
    answer = Buffer.from([
      0xc0,
      0x0c,
      0x00,
      0x01,
      0x00,
      0x01,
      0x00,
      0x00,
      0x00,
      0x3c,
      0x00,
      0x04,
      octets[0],
      octets[1],
      octets[2],
      octets[3]
    ]);
  } else if (qtype === 16) {
    const txt = Buffer.from(`dns_pop=${identity.dnsPop};country=${identity.country}`, 'utf8');
    anCount = 1;
    const rdataLen = 1 + txt.length;
    answer = Buffer.concat([
      Buffer.from([
        0xc0,
        0x0c,
        0x00,
        0x10,
        0x00,
        0x01,
        0x00,
        0x00,
        0x00,
        0x3c,
        (rdataLen >> 8) & 0xff,
        rdataLen & 0xff,
        txt.length
      ]),
      txt
    ]);
  }

  const header = Buffer.from([
    tx0,
    tx1,
    0x81,
    0x80,
    0x00,
    0x01,
    (anCount >> 8) & 0xff,
    anCount & 0xff,
    0x00,
    0x00,
    0x00,
    0x00
  ]);
  return Buffer.concat([header, question, answer]);
}

class OfflineStep61CageSocksServer {
  private server: net.Server | null = null;
  public boundPort = 0;
  public readonly outboundRegistryPorts = new Set<number>();
  public registryDomainAtypConnects = 0;
  private readonly activeSockets = new Set<net.Socket>();

  constructor(
    public readonly identity: MockIdentity,
    private readonly registryHttpPort: number,
    private readonly oauthTlsPort: number
  ) {}

  public get proxyUrl(): string {
    return `socks5://127.0.0.1:${this.boundPort}`;
  }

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
          reject(new Error('Failed binding OfflineStep61CageSocksServer'));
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

  private pipeToLocalPort(
    client: net.Socket,
    localPort: number,
    leftover: Buffer,
    trackRegistryPort: boolean
  ): void {
    const upstream = net.createConnection({ host: '127.0.0.1', port: localPort });
    this.activeSockets.add(upstream);
    upstream.setNoDelay(true);
    upstream.on('close', () => this.activeSockets.delete(upstream));

    upstream.once('connect', () => {
      if (trackRegistryPort && typeof upstream.localPort === 'number') {
        this.outboundRegistryPorts.add(upstream.localPort);
      }
      client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
      if (leftover.length > 0) {
        upstream.write(leftover);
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
  }

  private handleClient(client: net.Socket): void {
    let stage: 'greeting' | 'connect' | 'dns' | 'http' | 'piping' = 'greeting';
    let buf = Buffer.alloc(0);
    let targetHost = '';
    let targetAtyp = 'unknown';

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
          buf = buf.subarray(2 + nMethods);
          client.write(Buffer.from([0x05, 0x00]));
          stage = 'connect';
          continue;
        }

        if (stage === 'connect') {
          const parsed = parseSocks5Connect(buf);
          if (parsed === 'need_more') return;
          if (!parsed || parsed.cmd !== 0x01) {
            client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }
          targetHost = parsed.host.toLowerCase();
          targetAtyp = parsed.atyp === 0x03 ? 'domain' : parsed.atyp === 0x01 ? 'ipv4' : 'ipv6';
          const dstPort = parsed.port;
          buf = buf.subarray(parsed.consumed);

          if (dstPort === 53) {
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            stage = 'dns';
            continue;
          }

          if (targetHost === REGISTRY_DOMAIN || targetHost === '198.18.206.10') {
            if (targetAtyp === 'domain') {
              this.registryDomainAtypConnects += 1;
            }
            const leftover = buf;
            buf = Buffer.alloc(0);
            stage = 'piping';
            client.removeListener('data', onData);
            client.pause();
            this.pipeToLocalPort(client, this.registryHttpPort, leftover, true);
            return;
          }

          if (
            dstPort === 443 ||
            targetHost === 'claude.ai' ||
            targetHost === 'auth.openai.com' ||
            targetHost === 'accounts.google.com' ||
            targetHost.startsWith('198.18.206.2')
          ) {
            const leftover = buf;
            buf = Buffer.alloc(0);
            stage = 'piping';
            client.removeListener('data', onData);
            client.pause();
            this.pipeToLocalPort(client, this.oauthTlsPort, leftover, false);
            return;
          }

          // Built-in offline preflight / inspect responder (`http://whoami.cage.test/...`)
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          stage = 'http';
          continue;
        }

        if (stage === 'dns') {
          if (buf.length < 2) return;
          const qLen = (buf[0] << 8) | buf[1];
          if (buf.length < 2 + qLen) return;
          const query = buf.subarray(2, 2 + qLen);
          buf = buf.subarray(2 + qLen);
          const reply = buildDnsReply(query, this.identity);
          const lenHdr = Buffer.from([(reply.length >> 8) & 0xff, reply.length & 0xff]);
          client.write(Buffer.concat([lenHdr, reply]));
          continue;
        }

        if (stage === 'http') {
          const headerEnd = buf.indexOf('\r\n\r\n');
          if (headerEnd === -1) {
            if (buf.length > 32768) client.destroy();
            return;
          }
          const rawHeader = buf.subarray(0, headerEnd).toString('utf8');
          const firstLine = rawHeader.split('\r\n')[0] ?? '';
          const reqPath = firstLine.split(' ')[1] ?? '/json';

          const payloadObj = {
            cage_route: `step61-${this.identity.country.toLowerCase()}`,
            country: this.identity.country,
            city: this.identity.city,
            timezone: this.identity.timezone,
            ip: this.identity.ip,
            asn: this.identity.asn,
            org: this.identity.org,
            dns_pop: this.identity.dnsPop,
            socks_atyp: targetAtyp,
            socks_target_host: targetHost
          };

          if (reqPath.startsWith('/inspect')) {
            const html = `<!doctype html><html><head><meta charset="utf-8"/><title>${this.identity.country} Locked Workbench</title><style>:root{color-scheme:light dark;}body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:24px;margin:0;background:#0a0c10;color:#e2e8f0;}p{margin:0;color:#94a3b8;}@media (prefers-color-scheme: light){body{background:#f7f8fa;color:#0f172a;}p{color:#475569;}}</style></head><body><h2 style="margin:0 0 8px;font-size:17px;">${this.identity.country} · ${this.identity.city} (${this.identity.ip})</h2><p style="font-size:13px;">Timezone: ${this.identity.timezone} · Same-Origin Proxy Tunnel Active</p></body></html>`;
            client.end(
              `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(
                html
              )}\r\nConnection: close\r\n\r\n${html}`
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
    };

    client.on('data', onData);
  }
}

// =============================================================================
// Helpers
// =============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition<T>(
  probe: () => Promise<T | null | false> | T | null | false,
  timeoutMs = 15000,
  pollMs = 45
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const val = await probe();
      if (val !== null && val !== false) {
        return val;
      }
    } catch {
      // Ignore transient probe errors
    }
    await sleep(pollMs);
  }
  return null;
}

async function settleFrames(win: BrowserWindow, waitMs = 150): Promise<void> {
  await win.webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
    true
  );
  await sleep(waitMs);
}

async function capturePng(
  win: BrowserWindow,
  screenshotDir: string | undefined,
  filename: string,
  screenshots: string[]
): Promise<void> {
  if (!screenshotDir) return;
  await settleFrames(win, 180);
  let img = await win.capturePage();
  if (img.isEmpty()) {
    img = await win.webContents.capturePage();
  }
  const fullPath = path.join(screenshotDir, filename);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, img.toPNG());
  screenshots.push(fullPath);
}

async function setWorkbenchTheme(
  win: BrowserWindow,
  manager: CageBrowserManager,
  mode: 'dark' | 'light'
): Promise<void> {
  manager.setThemeBackground(mode);
  await win.webContents.executeJavaScript(
    `(() => {
      document.documentElement.setAttribute('data-theme', ${JSON.stringify(mode)});
      try {
        localStorage.setItem('gulugulu.themePreference', ${JSON.stringify(mode)});
      } catch (_) {}
      const btn = document.querySelector(${JSON.stringify(
        mode === 'light'
          ? '[data-testid="settings-theme-light"]'
          : '[data-testid="settings-theme-dark"]'
      )});
      if (btn) btn.click();
      return document.documentElement.getAttribute('data-theme');
    })()`,
    true
  );
  await settleFrames(win, 150);
}

async function waitForTabUrlMatch(
  manager: CageBrowserManager,
  cageId: string,
  predicate: (url: string, tabCount: number) => boolean,
  timeoutMs = 15000
): Promise<{ tabId: string; wc: WebContents; url: string } | null> {
  return waitForCondition(() => {
    const cage = manager.findManagedCage(cageId);
    if (!cage) return null;
    for (const tab of cage.tabs) {
      const liveUrl = tab.view.webContents.isDestroyed()
        ? tab.url
        : tab.view.webContents.getURL() || tab.url;
      if (predicate(liveUrl, cage.tabs.length)) {
        return { tabId: tab.id, wc: tab.view.webContents, url: liveUrl };
      }
    }
    return null;
  }, timeoutMs);
}

// =============================================================================
// Main Step 6.1 Verification Runner
// =============================================================================

export async function runStep61Verification(
  ctx: Step61VerifyContext
): Promise<Step61VerifyReport> {
  const { mainWindow, engineClient, manager, screenshotDir, outputPath } = ctx;
  const errors: string[] = [];
  const screenshots: string[] = [];

  process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM = '1';
  const prevRegistryEnv = process.env.GULUGULU_CLI_NPM_REGISTRY;
  process.env.GULUGULU_CLI_NPM_REGISTRY = REGISTRY_BASE_URL;

  const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-step61-work-'));
  const certDir = path.join(tempWorkDir, 'certs');
  const cageAWorkspaceDir = path.join(tempWorkDir, 'workspace-in-a');
  const cageBWorkspaceDir = path.join(tempWorkDir, 'workspace-us-b');
  fs.mkdirSync(certDir, { recursive: true });
  fs.mkdirSync(cageAWorkspaceDir, { recursive: true });
  fs.mkdirSync(cageBWorkspaceDir, { recursive: true });

  const keepAliveFilePath = path.join(cageAWorkspaceDir, 'workspace_keep_alive.ts');
  const keepAliveContent = 'export const KEEP_ALIVE_CAGE_A = "DO_NOT_DELETE_ON_CLI_UNINSTALL";\n';
  fs.writeFileSync(keepAliveFilePath, keepAliveContent, 'utf8');

  // 1. Build deterministic offline npm tarballs (v1.0.24 & v1.0.25 for claude; broken 0.1.8 & healthy 0.1.9 + native @openai/codex-linux-arm64@0.1.9 for codex)
  const claudeV1024 = createMockNpmRelease({
    pkgName: '@anthropic-ai/claude-code',
    binName: 'claude',
    displayName: 'Claude Code',
    version: '1.0.24',
    credDirName: '.claude',
    extraHomeDotFile: '.claude.json'
  });
  const claudeV1025 = createMockNpmRelease({
    pkgName: '@anthropic-ai/claude-code',
    binName: 'claude',
    displayName: 'Claude Code',
    version: '1.0.25',
    credDirName: '.claude',
    extraHomeDotFile: '.claude.json'
  });
  // Broken codex 0.1.8: requires `@openai/codex-linux-arm64@0.1.8` in optionalDependencies, which is NOT present in registry (simulating npm silently skipping optional native binary on timeout)
  const codexBrokenV018 = createMockNpmRelease({
    pkgName: '@openai/codex',
    binName: 'codex',
    displayName: 'Codex CLI',
    version: '0.1.8',
    credDirName: '.codex',
    optionalDependencies: {
      '@openai/codex-linux-arm64': '0.1.8'
    },
    requireOptionalNativePkg: '@openai/codex-linux-arm64'
  });
  // Healthy codex 0.1.9 + matching platform native package `@openai/codex-linux-arm64@0.1.9`
  const codexV019 = createMockNpmRelease({
    pkgName: '@openai/codex',
    binName: 'codex',
    displayName: 'Codex CLI',
    version: '0.1.9',
    credDirName: '.codex',
    optionalDependencies: {
      '@openai/codex-linux-arm64': '0.1.9'
    },
    requireOptionalNativePkg: '@openai/codex-linux-arm64'
  });
  const codexNativeArm64V019 = createMockNativeBinaryAddonRelease({
    pkgName: '@openai/codex-linux-arm64',
    version: '0.1.9',
    osList: ['linux'],
    cpuList: ['arm64']
  });

  let activeClaudeLatestVersion: '1.0.24' | '1.0.25' = '1.0.24';
  let activeCodexLatestVersion: '0.1.8' | '0.1.9' = '0.1.8';
  const allReleases: MockNpmPackageRelease[] = [
    claudeV1024,
    claudeV1025,
    codexBrokenV018,
    codexV019,
    codexNativeArm64V019
  ];

  // 2. Start Local Mock npm Registry HTTP Server (tracks proxy vs direct origin ports)
  let totalRegistryHttpRequests = 0;
  let requestsViaCageAProxy = 0;
  let requestsViaCageBProxy = 0;
  let directHostBypassRequests = 0;

  let inSocksProxy: OfflineStep61CageSocksServer | null = null;
  let usSocksProxy: OfflineStep61CageSocksServer | null = null;

  const registryServer = http.createServer((req, res) => {
    const remotePort = req.socket.remotePort ?? -1;
    totalRegistryHttpRequests += 1;
    if (inSocksProxy && inSocksProxy.outboundRegistryPorts.has(remotePort)) {
      requestsViaCageAProxy += 1;
    } else if (usSocksProxy && usSocksProxy.outboundRegistryPorts.has(remotePort)) {
      requestsViaCageBProxy += 1;
    } else {
      directHostBypassRequests += 1;
    }

    const rawUrl = (req.url || '/').split('?')[0];
    const decodedPath = decodeURIComponent(rawUrl);

    // Serve tarball binary download
    const matchingTarball = allReleases.find((r) => r.tarballUrlPath === decodedPath || r.tarballUrlPath === rawUrl);
    if (matchingTarball) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(matchingTarball.tgz.length),
        'Cache-Control': 'no-store'
      });
      res.end(matchingTarball.tgz);
      return;
    }

    // Serve packument metadata JSON
    const pkgKey = decodedPath.replace(/^\/+/, '');
    const pkgVersions = allReleases.filter((r) => r.pkgName === pkgKey);
    if (pkgVersions.length > 0) {
      const latestVer =
        pkgKey === '@anthropic-ai/claude-code'
          ? activeClaudeLatestVersion
          : pkgKey === '@openai/codex'
            ? activeCodexLatestVersion
            : pkgVersions[pkgVersions.length - 1].version;
      const versionsObj: Record<string, unknown> = {};
      for (const rel of pkgVersions) {
        versionsObj[rel.version] = {
          name: rel.pkgName,
          version: rel.version,
          ...(rel.binName
            ? {
                bin: {
                  [rel.binName]: `bin/${rel.binName}.js`
                }
              }
            : {}),
          ...(rel.optionalDependencies ? { optionalDependencies: rel.optionalDependencies } : {}),
          ...(rel.os ? { os: rel.os } : {}),
          ...(rel.cpu ? { cpu: rel.cpu } : {}),
          dist: {
            tarball: `${REGISTRY_BASE_URL}${rel.tarballUrlPath}`,
            shasum: rel.shasumHex,
            integrity: rel.integritySha512
          }
        };
      }
      const body = JSON.stringify({
        name: pkgKey,
        'dist-tags': {
          latest: latestVer
        },
        versions: versionsObj
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(body)),
        'Cache-Control': 'no-store'
      });
      res.end(body);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found', path: decodedPath }));
  });

  // 3. Start Local Multi-Provider TLS 1.3 OAuth Authorize Server (`claude.ai`, `auth.openai.com`, `accounts.google.com`)
  const keyPath = path.join(certDir, 'oauth-key.pem');
  const certPath = path.join(certDir, 'oauth-cert.pem');
  const cnfPath = path.join(certDir, 'openssl.cnf');
  fs.writeFileSync(
    cnfPath,
    [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = v3_req',
      'prompt = no',
      '[dn]',
      'CN = claude.ai',
      '[v3_req]',
      'subjectAltName = DNS:claude.ai,DNS:*.claude.ai,DNS:auth.openai.com,DNS:*.openai.com,DNS:accounts.google.com,DNS:*.google.com'
    ].join('\n'),
    'utf8'
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-config',
      cnfPath
    ],
    { stdio: 'ignore' }
  );
  const certPem = fs.readFileSync(certPath, 'utf8');
  const x509 = new crypto.X509Certificate(certPem);
  const oauthCertFpSha256Base64 = crypto.createHash('sha256').update(x509.raw).digest('base64');

  const oauthTlsServer = https.createServer(
    {
      key: fs.readFileSync(keyPath),
      cert: certPem
    },
    (req, res) => {
      const host = String(req.headers.host ?? '').split(':')[0].toLowerCase();
      const parsed = new URL(req.url || '/', `https://${host || 'claude.ai'}`);
      const redirectUri = parsed.searchParams.get('redirect_uri') || '';
      const state = parsed.searchParams.get('state') || '';
      if (redirectUri && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//i.test(redirectUri)) {
        const target = new URL(redirectUri);
        target.searchParams.set('code', `mock_auth_code_${host}`);
        if (state) {
          target.searchParams.set('state', state);
        }
        target.searchParams.set('provider_host', host);
        res.writeHead(302, {
          Location: target.toString(),
          'Cache-Control': 'no-store'
        });
        res.end();
        return;
      }
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('missing_valid_loopback_redirect_uri');
    }
  );

  await Promise.all([
    new Promise<void>((resolve) => registryServer.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => oauthTlsServer.listen(0, '127.0.0.1', resolve))
  ]);
  const registryPort = (registryServer.address() as net.AddressInfo).port;
  const oauthTlsPort = (oauthTlsServer.address() as net.AddressInfo).port;

  inSocksProxy = new OfflineStep61CageSocksServer(
    {
      country: 'IN',
      city: 'Mumbai',
      timezone: 'Asia/Kolkata',
      ip: '103.21.244.61',
      asn: 'AS45609',
      org: 'AS45609 Bharti Airtel India',
      dnsPop: 'BOM-India',
      resolvedTargetIPv4: '198.18.100.61'
    },
    registryPort,
    oauthTlsPort
  );
  usSocksProxy = new OfflineStep61CageSocksServer(
    {
      country: 'US',
      city: 'Los Angeles',
      timezone: 'America/Los_Angeles',
      ip: '104.28.14.62',
      asn: 'AS13335',
      org: 'AS13335 US Residential',
      dnsPop: 'LAX-UnitedStates',
      resolvedTargetIPv4: '198.18.100.62'
    },
    registryPort,
    oauthTlsPort
  );

  await Promise.all([inSocksProxy.start(), usSocksProxy.start()]);

  // Report fields initialization
  const registeredToolIds = AI_CLI_TOOLS.map((t) => t.id);
  let agyDisplayName = '';
  let agyTabTitle = '';
  let agyButtonText = '';
  let agyMenuItemRenderedNoGemini = false;
  let agyInitialInstalled = false;
  let agyInitialPreinstalled = false;
  let agyInitialVersion: string | null = null;
  let agyInitialBinaryPath: string | null = null;
  let nonPreinstalledInitiallyUninstalled = false;
  let pathPersistedInShellRc = false;

  let rootfsTotalMB = 0;
  let rootfsAvailMB = 0;
  let tmpfsTotalMB = 0;
  let resolvConfHasTimeout10Attempts3 = false;
  let resolvConfOnlyCageGatewayNameserver = false;
  let resolvConfRaw = '';
  let brokenOptionalDepSmokeIntercepted = false;
  let brokenOptionalDepListToolsStayedFalse = false;
  let zeroNpmCacheResidueAfterInstall = false;
  let zeroNpmCacheResidueAfterUpgrade = false;
  let zeroNpmCacheResidueAfterUninstall = false;
  let reclaimMemoryRpcOk = false;
  let balloonPulsed = false;
  let balloonPulseTargetMB = 0;
  let beforeReclaimVmPhysFootprintMB = 0;
  let afterReclaimVmPhysFootprintMB = 0;
  let reclaimedVmPhysFootprintDeltaMB = 0;
  let beforeGuestRamDirtyMB = 0;
  let afterGuestRamDirtyMB = 0;
  let reclaimedGuestRamDirtyDeltaMB = 0;
  let statusbarMemoryText = '';
  let statusbarMemoryCleanNo25Gb = false;

  let claudeInstalledViaUiClick = false;
  let claudeAutoLaunchedTui = false;
  let claudeBinaryOnDiskPath = '';
  let claudeInitialVersion: string | null = null;
  let claudeUpgradedVersion: string | null = null;
  let claudeTabTitleReusedAfterClose = false;
  let codexInstalledViaUiClick = false;
  let codexAutoLaunchedTui = false;
  let codexBinaryOnDiskPath = '';
  let codexInstalledVersion: string | null = null;
  let plainBashClaudeVersionOutput = '';
  let plainBashCodexVersionOutput = '';
  let plainBashPathContainsGuluguluCli = false;
  let uiMenuBadgeAutoRefreshed = false;

  let cageBListAllNonPreinstalledFalse = false;
  let cageBWhichClaudeEmpty = false;
  let cageBWhichCodexEmpty = false;
  let cageBClaudeCredentialsInvisible = false;
  let cageBCodexCredentialsInvisible = false;
  let cageADataDirMaskedInCageB = false;

  const oauthProviderResults: Step61OAuthProviderResult[] = [];
  let totalBrowserWindows = 0;
  let cageBTabCountDelta = -1;
  let crossCageCallbackFromCageBBlocked = false;

  let agyUninstallRejected = false;
  let agyStillInstalledAfterReject = false;
  let codexUninstalledOk = false;
  let codexBinaryRemovedFromCageA = false;
  let workspaceProjectFilePreserved = false;

  const geometrySamples: Step61MenuGeometrySample[] = [];

  const getXtermBuffer = async (sessionId: string): Promise<string> => {
    return (await mainWindow.webContents.executeJavaScript(
      `(window.__guluXtermDiagnostics?.getSessionDiagnostic(${JSON.stringify(sessionId)})?.bufferText) || ''`,
      true
    )) as string;
  };

  const runCmdInBashPty = async (
    sessionId: string,
    tag: string,
    cmd: string,
    timeoutMs = 12000
  ): Promise<string> => {
    const startMark = `__S61_B_${tag}__`;
    const endMark = `__S61_E_${tag}__`;
    manager.ptyManager.write(
      sessionId,
      `printf '__S61_B_%s__\\n' '${tag}'; ${cmd}; printf '\\n__S61_E_%s__\\n' '${tag}'\n`
    );
    const out = await waitForCondition(async () => {
      const txt = await getXtermBuffer(sessionId);
      const sIdx = txt.lastIndexOf(startMark);
      if (sIdx === -1) return null;
      const eIdx = txt.indexOf(endMark, sIdx + startMark.length);
      if (eIdx === -1) return null;
      return txt.slice(sIdx + startMark.length, eIdx).trim();
    }, timeoutMs);
    if (out === null) {
      const tail = (await getXtermBuffer(sessionId)).slice(-600);
      throw new Error(`Timed out running '${cmd}' (${tag}) in PTY ${sessionId}. Tail:\n${tail}`);
    }
    return out;
  };

  const auditOpenMenuGeometry = async (
    label: string,
    theme: 'dark' | 'light'
  ): Promise<Step61MenuGeometrySample> => {
    await settleFrames(mainWindow, 160);
    const contentBounds = mainWindow.getContentBounds();
    const mountedView = manager.getMountedView();
    const nativeBounds = mountedView
      ? mountedView.getBounds()
      : { x: 0, y: 0, width: 0, height: 0 };

    const dom = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const topbar = document.querySelector('.workbench-topbar');
        const pane = document.querySelector('[data-testid="terminal-split-pane"]');
        const header = document.querySelector('[data-testid="terminal-pane-header"]');
        const menu = document.querySelector('[data-testid="ai-cli-dropdown-menu"]');
        const agyBtn = document.querySelector('[data-testid="launch-agy-btn"]');
        const menuBtn = document.querySelector('[data-testid="ai-cli-menu-btn"]');
        const closeBtn = document.querySelector('[data-testid="close-terminal-pane-btn"]');
        const rectObj = (el) => {
          if (!el) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
          const r = el.getBoundingClientRect();
          return {
            left: Math.round(r.left),
            top: Math.round(r.top),
            right: Math.round(r.right),
            bottom: Math.round(r.bottom),
            width: Math.round(r.width),
            height: Math.round(r.height)
          };
        };
        const hRect = rectObj(header);
        const agyR = rectObj(agyBtn);
        const menuBtnR = rectObj(menuBtn);
        const closeR = rectObj(closeBtn);
        const wrapped =
          hRect.height > 36 ||
          Math.abs(agyR.top - menuBtnR.top) > 3 ||
          Math.abs(menuBtnR.top - closeR.top) > 3 ||
          closeR.right > hRect.right + 1;
        return {
          topbarHeightPx: rectObj(topbar).height,
          terminalHeaderHeightPx: hRect.height,
          terminalHeaderWrapped: wrapped,
          paneRect: rectObj(pane),
          menuRect: rectObj(menu),
          zeroDocHorizontalOverflow:
            document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
        };
      })()`,
      true
    )) as {
      topbarHeightPx: number;
      terminalHeaderHeightPx: number;
      terminalHeaderWrapped: boolean;
      paneRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
      menuRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
      zeroDocHorizontalOverflow: boolean;
    };

    const menuContainedInTerminalPane =
      dom.menuRect.width >= 200 &&
      dom.menuRect.height >= 140 &&
      dom.menuRect.left >= dom.paneRect.left &&
      dom.menuRect.right <= dom.paneRect.right &&
      dom.menuRect.top >= dom.paneRect.top + 30 &&
      dom.menuRect.bottom <= dom.paneRect.bottom;

    const overlapsNativeWebView =
      nativeBounds.width > 0 &&
      nativeBounds.height > 0 &&
      dom.menuRect.left < nativeBounds.x + nativeBounds.width &&
      dom.menuRect.right > nativeBounds.x &&
      dom.menuRect.top < nativeBounds.y + nativeBounds.height &&
      dom.menuRect.bottom > nativeBounds.y;

    const sample: Step61MenuGeometrySample = {
      label,
      theme,
      windowWidth: contentBounds.width,
      windowHeight: contentBounds.height,
      topbarHeightPx: dom.topbarHeightPx,
      terminalHeaderHeightPx: dom.terminalHeaderHeightPx,
      terminalHeaderWrapped: dom.terminalHeaderWrapped,
      paneRect: dom.paneRect,
      menuRect: dom.menuRect,
      nativeWebViewBounds: nativeBounds,
      menuContainedInTerminalPane,
      zeroWebViewOcclusion: !overlapsNativeWebView,
      zeroDocHorizontalOverflow: dom.zeroDocHorizontalOverflow
    };
    geometrySamples.push(sample);
    return sample;
  };

  try {
    // -------------------------------------------------------------------------
    // 0. Setup Clean Dual Cages: Cage A (🇮🇳 IN) & Cage B (🇺🇸 US)
    // -------------------------------------------------------------------------
    for (const existingId of [...manager.getCageOrder()]) {
      await manager.deleteCageProfile(existingId, { autoActivateNext: false });
    }

    const startInspectUrl = 'http://whoami.cage.test/inspect';
    await manager.createCageProfile({
      id: 'cage-a',
      name: '印度 AI 主力笼',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      acceptLanguage: 'en-IN,en;q=0.9',
      startUrl: startInspectUrl,
      proxy: {
        proxyUrl: inSocksProxy.proxyUrl
      },
      workspaceMounts: [
        {
          name: 'proj-in-a',
          hostPath: cageAWorkspaceDir,
          readOnly: false
        }
      ]
    });

    await manager.createCageProfile({
      id: 'cage-b',
      name: '美区隔离对照笼',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      acceptLanguage: 'en-US,en;q=0.9',
      startUrl: startInspectUrl,
      proxy: {
        proxyUrl: usSocksProxy.proxyUrl
      },
      workspaceMounts: [
        {
          name: 'proj-us-b',
          hostPath: cageBWorkspaceDir,
          readOnly: false
        }
      ]
    });

    const [pfA, pfB] = await Promise.all([
      manager.activateCage('cage-a', startInspectUrl),
      manager.activateCage('cage-b', startInspectUrl)
    ]);
    if (!pfA.ok || pfA.blocked) {
      errors.push(`Cage A (IN) preflight failed: ${JSON.stringify(pfA)}`);
    }
    if (!pfB.ok || pfB.blocked) {
      errors.push(`Cage B (US) preflight failed: ${JSON.stringify(pfB)}`);
    }

    // Trust ephemeral local multi-provider OAuth TLS certificate ONLY on test sessions
    for (const cid of ['cage-a', 'cage-b']) {
      const mc = manager.findManagedCage(cid);
      mc?.session?.setCertificateVerifyProc((req, cb) => {
        if (
          (req.hostname === 'claude.ai' ||
            req.hostname === 'auth.openai.com' ||
            req.hostname === 'accounts.google.com') &&
          req.certificate?.data
        ) {
          const pemBody = req.certificate.data
            .replace(/-----BEGIN CERTIFICATE-----/g, '')
            .replace(/-----END CERTIFICATE-----/g, '')
            .replace(/\s+/g, '');
          const fp = crypto
            .createHash('sha256')
            .update(Buffer.from(pemBody, 'base64'))
            .digest('base64');
          if (fp === oauthCertFpSha256Base64) {
            cb(0);
            return;
          }
        }
        cb(-2);
      });
    }

    manager.switchCage('cage-a');

    // -------------------------------------------------------------------------
    // 1. Initial CLI Registry, 8 GB Sparse Rootfs / 256 MB /tmp & `cli-tools:list` Probe Assertions
    // -------------------------------------------------------------------------
    if (JSON.stringify(registeredToolIds) !== JSON.stringify(['agy', 'claude', 'codex'])) {
      errors.push(`Unexpected AI_CLI_TOOLS ids (expected ['agy','claude','codex']): ${JSON.stringify(registeredToolIds)}`);
    }

    const initialToolsA = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.cliToolsList('cage-a')`,
      true
    )) as CageCliToolStatus[];

    const agyInit = initialToolsA.find((t) => t.id === 'agy');
    agyDisplayName = agyInit?.name ?? '';
    agyTabTitle = agyInit?.tabTitle ?? '';
    agyInitialInstalled = Boolean(agyInit?.installed);
    agyInitialPreinstalled = Boolean(agyInit?.preinstalled);
    agyInitialVersion = agyInit?.version ?? null;
    agyInitialBinaryPath = agyInit?.binaryPath ?? null;
    pathPersistedInShellRc = Boolean(agyInit?.pathConfigured);
    nonPreinstalledInitiallyUninstalled = initialToolsA
      .filter((t) => !t.preinstalled)
      .every((t) => t.installed === false && t.version === null && t.binaryPath === null);

    if (
      agyDisplayName !== 'Antigravity' ||
      agyTabTitle !== '✦ Antigravity' ||
      !agyInitialInstalled ||
      !agyInitialPreinstalled ||
      agyInitialBinaryPath !== '/usr/local/bin/agy' ||
      !agyInitialVersion
    ) {
      errors.push(`Unexpected initial Antigravity (agy) status in Cage A: ${JSON.stringify(agyInit)}`);
    }
    if (!nonPreinstalledInitiallyUninstalled) {
      errors.push(
        `Expected claude/codex to be initially uninstalled in Cage A: ${JSON.stringify(initialToolsA)}`
      );
    }
    if (!pathPersistedInShellRc) {
      errors.push('Expected listTools(cage-a) to idempotently configure ~/.bashrc & ~/.profile PATH');
    }

    // Verify 8 GB sparse rootfs.ext4 (>= 7500 MB), 256 MB /tmp tmpfs (>= 250 MB), and in-cage `/etc/resolv.conf` (`options timeout:10 attempts:3` + sole cage gateway nameserver)
    const cageAContainerStatus = await engineClient.getContainerStatus('cage-a');
    const expectedCageAGatewayDns = cageAContainerStatus.gateway_ipv4 || '198.18.0.1';
    const fsCapacityCheckA = await engineClient.execInCage({
      cage_id: 'cage-a',
      argv: [
        '/usr/bin/python3',
        '-c',
        `import json, os
st_root = os.statvfs("/")
st_tmp = os.statvfs("/tmp")
resolv_txt = open("/etc/resolv.conf", "r", encoding="utf-8").read()
ns_lines = [ln.strip().split()[1] for ln in resolv_txt.splitlines() if ln.strip().startswith("nameserver") and len(ln.strip().split()) >= 2]
opt_lines = [ln.strip() for ln in resolv_txt.splitlines() if ln.strip().startswith("options")]
print(json.dumps({
  "rootfs_total_mb": int((st_root.f_blocks * st_root.f_frsize) // (1024 * 1024)),
  "rootfs_avail_mb": int((st_root.f_bavail * st_root.f_frsize) // (1024 * 1024)),
  "tmpfs_total_mb": int((st_tmp.f_blocks * st_tmp.f_frsize) // (1024 * 1024)),
  "resolv_raw": resolv_txt.strip(),
  "nameservers": ns_lines,
  "options": opt_lines,
}))`
      ]
    });
    const fsCap = JSON.parse(fsCapacityCheckA.stdout.trim() || '{}') as {
      rootfs_total_mb?: number;
      rootfs_avail_mb?: number;
      tmpfs_total_mb?: number;
      resolv_raw?: string;
      nameservers?: string[];
      options?: string[];
    };
    rootfsTotalMB = Number(fsCap.rootfs_total_mb ?? 0);
    rootfsAvailMB = Number(fsCap.rootfs_avail_mb ?? 0);
    tmpfsTotalMB = Number(fsCap.tmpfs_total_mb ?? 0);
    resolvConfRaw = String(fsCap.resolv_raw ?? '');
    resolvConfHasTimeout10Attempts3 = (fsCap.options ?? []).some(
      (opt) => opt.includes('timeout:10') && opt.includes('attempts:3')
    );
    resolvConfOnlyCageGatewayNameserver =
      Array.isArray(fsCap.nameservers) &&
      fsCap.nameservers.length === 1 &&
      fsCap.nameservers[0] === expectedCageAGatewayDns;

    if (rootfsTotalMB < 7500) {
      errors.push(`Expected headless VM rootfs.ext4 total capacity >= 7500 MB, got ${rootfsTotalMB} MB`);
    }
    if (tmpfsTotalMB < 250) {
      errors.push(`Expected headless VM /tmp tmpfs capacity >= 250 MB, got ${tmpfsTotalMB} MB`);
    }
    if (!resolvConfHasTimeout10Attempts3 || !resolvConfOnlyCageGatewayNameserver) {
      errors.push(
        `Unexpected Cage A /etc/resolv.conf (expected sole nameserver ${expectedCageAGatewayDns} + 'options timeout:10 attempts:3'): ${JSON.stringify(fsCap)}`
      );
    }

    // -------------------------------------------------------------------------
    // 2. Switch to Split Mode (`网页 + agy 分屏`), Open `+ AI CLI ▾`, Screenshot Initial State,
    //    and Trigger Real One-Click Install + Auto-Launch for `claude` & `codex` in Cage A!
    // -------------------------------------------------------------------------
    mainWindow.setContentSize(1440, 900);
    await setWorkbenchTheme(mainWindow, manager, 'dark');
    manager.updateLayoutState(
      { layoutMode: 'split', editorVisible: true, fileTreeVisible: true },
      { notifyRendererMode: true, reason: 'ipc' }
    );
    await settleFrames(mainWindow, 220);

    // Verify toolbar button displays `✦ Antigravity` and bottom-right statusbar has NO `/ 2.5 GB`
    const uiChromeCheck = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const agyBtn = document.querySelector('[data-testid="launch-agy-btn"]');
        const memEl = document.querySelector('[data-testid="status-total-memory"]');
        return {
          agyBtnText: (agyBtn?.textContent ?? '').replace(/\\s+/g, ' ').trim(),
          memText: (memEl?.textContent ?? '').replace(/\\s+/g, ' ').trim(),
          memHasDangerClass: Boolean(memEl?.classList.contains('danger-text'))
        };
      })()`,
      true
    )) as { agyBtnText: string; memText: string; memHasDangerClass: boolean };
    agyButtonText = uiChromeCheck.agyBtnText;
    statusbarMemoryText = uiChromeCheck.memText;
    statusbarMemoryCleanNo25Gb =
      statusbarMemoryText.includes('内存') &&
      !statusbarMemoryText.includes('/ 2.5 GB') &&
      !statusbarMemoryText.includes('2.5 GB') &&
      !uiChromeCheck.memHasDangerClass;
    if (!agyButtonText.includes('✦') || !agyButtonText.includes('Antigravity')) {
      errors.push(`Expected launch-agy-btn to display '✦ Antigravity', got '${agyButtonText}'`);
    }
    if (!statusbarMemoryCleanNo25Gb) {
      errors.push(
        `Expected statusbar memory to omit '/ 2.5 GB' and danger-text, got text='${statusbarMemoryText}', danger=${uiChromeCheck.memHasDangerClass}`
      );
    }

    // Open `+ AI CLI ▾` menu in Cage A before installation
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-menu-btn"]')?.click(); true;`,
      true
    );
    const menuOpenedInitial = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `(() => {
            const m = document.querySelector('[data-testid="ai-cli-dropdown-menu"]');
            const note = document.querySelector('[data-testid="ai-cli-menu-note"]')?.textContent ?? '';
            const agyItem = document.querySelector('[data-testid="ai-cli-item-agy"]')?.textContent ?? '';
            const agyStatus = document.querySelector('[data-testid="ai-cli-status-agy"]')?.textContent ?? '';
            const geminiItem = document.querySelector('[data-testid="ai-cli-item-gemini"]');
            const cStatus = document.querySelector('[data-testid="ai-cli-status-claude"]')?.textContent ?? '';
            return Boolean(
              m &&
                !geminiItem &&
                agyItem.includes('Antigravity') &&
                agyStatus.includes('内置 agy CLI') &&
                note.includes('按笼独立安装并强制走本笼锁区代理，凭证跨笼 100% 隔离') &&
                cStatus.includes('未安装 · 点击一键启用')
            );
          })()`,
          true
        ),
      5000
    );
    agyMenuItemRenderedNoGemini = Boolean(menuOpenedInitial);
    if (!menuOpenedInitial) {
      errors.push('Failed opening `+ AI CLI ▾` dropdown menu or verifying Antigravity / no-Gemini / uninstalled badges');
    }

    await auditOpenMenuGeometry('01-dark-1440-split-menu-initial', 'dark');
    await capturePng(mainWindow, screenshotDir, '01-dark-1440-split-menu-initial.png', screenshots);

    // Click `Claude Code` row (`未安装 · 点击一键启用`) -> installs via Cage A proxy & auto-launches TUI!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-launch-claude"]')?.click(); true;`,
      true
    );

    const claudeSession1 = await waitForCondition(() => {
      const list = manager.ptyManager.listSessions('cage-a');
      return list.find((s) => s.preset === 'claude') ?? null;
    }, 10000);

    if (!claudeSession1) {
      errors.push('Clicking Claude Code in `+ AI CLI ▾` did not spawn a claude PTY session');
    } else {
      claudeInstalledViaUiClick = true;
      if (claudeSession1.title !== 'Claude') {
        errors.push(`Expected first Claude tab title 'Claude', got '${claudeSession1.title}'`);
      }
      const claudeTuiReady = await waitForCondition(async () => {
        const buf = await getXtermBuffer(claudeSession1.sessionId);
        return buf.includes('[CAGE_TUI_READY:claude]') && buf.includes('v1.0.24') ? buf : null;
      }, 25000);
      claudeAutoLaunchedTui = Boolean(claudeTuiReady);
      if (!claudeAutoLaunchedTui) {
        const tail = claudeSession1 ? (await getXtermBuffer(claudeSession1.sessionId)).slice(-800) : '';
        errors.push(`Claude Code did not auto-install and launch TUI in xterm.js. Buffer:\n${tail}`);
      }
    }

    // Also launch `✦ Antigravity` (`agy`) tab so multiple AI CLI tabs coexist cleanly in the terminal tabstrip
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="launch-agy-btn"]')?.click(); true;`,
      true
    );
    const agySessA = await waitForCondition(() => {
      const list = manager.ptyManager.listSessions('cage-a');
      return list.find((s) => s.preset === 'agy') ?? null;
    }, 10000);
    if (!agySessA || agySessA.title !== '✦ Antigravity') {
      errors.push(`Expected Antigravity tab title '✦ Antigravity', got '${agySessA?.title ?? 'null'}'`);
    }

    // Re-open `+ AI CLI ▾` -> verify Claude badge automatically refreshed to `已安装 v1.0.24`, then click `Codex CLI`!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-menu-btn"]')?.click(); true;`,
      true
    );
    const claudeBadgeRefreshed = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `(document.querySelector('[data-testid="ai-cli-status-claude"]')?.textContent ?? '').includes('已安装 v1.0.24')`,
          true
        ),
      8000
    );
    uiMenuBadgeAutoRefreshed = Boolean(claudeBadgeRefreshed);
    if (!uiMenuBadgeAutoRefreshed) {
      errors.push('`+ AI CLI ▾` badge did not auto-refresh to `已安装 v1.0.24` after Claude PTY installation');
    }

    // 2B. Broken Optional Native Dependency Guard (`@openai/codex@0.1.8` missing `@openai/codex-linux-arm64`):
    //     First verify `listTools('cage-a')` NEVER falsely reports `installed: true` even when a half-installed
    //     `bin/codex` shim sits on disk without `@openai/codex-linux-arm64`; then verify PTY install smoke-check
    //     catches `Missing optional dependency`, refuses false-ready / fake TUI launch, and cleans up residue!
    await engineClient.execInCage({
      cage_id: 'cage-a',
      argv: [
        '/bin/bash',
        '-c',
        '/usr/local/bin/npm install -g --prefix "$HOME/.gulugulu-cli" --cache "$HOME/.npm-cache" --registry "$1" --omit=optional --no-audit --no-fund @openai/codex@0.1.8 >/dev/null 2>&1 && rm -rf "$HOME/.npm-cache"',
        '_',
        REGISTRY_BASE_URL
      ],
      timeout_s: 30
    });
    const halfInstalledProbe = await engineClient.execInCage({
      cage_id: 'cage-a',
      argv: ['/bin/bash', '-c', 'test -x "$HOME/.gulugulu-cli/bin/codex" && echo EXISTS || echo MISSING']
    });
    const toolsDuringBrokenResidue = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.cliToolsList('cage-a')`,
      true
    )) as CageCliToolStatus[];
    const codexStatusWhenBrokenOnDisk = toolsDuringBrokenResidue.find((t) => t.id === 'codex');
    const listToolsRejectedHalfInstalledOnDisk =
      halfInstalledProbe.stdout.trim() === 'EXISTS' &&
      codexStatusWhenBrokenOnDisk?.installed === false;
    if (!listToolsRejectedHalfInstalledOnDisk) {
      errors.push(
        `Expected cliToolsList('cage-a') to report installed=false for half-installed codex missing @openai/codex-linux-arm64 (bin=${halfInstalledProbe.stdout.trim()}, status=${JSON.stringify(codexStatusWhenBrokenOnDisk)})`
      );
    }

    // Now click `Codex CLI` in `+ AI CLI ▾` while `activeCodexLatestVersion === '0.1.8'` (missing optional native binary):
    // PTY installer MUST run `--include=optional`, catch `--version` smoke failure (`Missing optional dependency`),
    // print Chinese proxy timeout guidance, NOT print `已安装就绪`, and keep `installed === false`!
    activeCodexLatestVersion = '0.1.8';
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-launch-codex"]')?.click(); true;`,
      true
    );
    const brokenCodexSess = await waitForCondition(() => {
      const list = manager.ptyManager.listSessions('cage-a');
      return list.find((s) => s.preset === 'codex') ?? null;
    }, 10000);
    if (!brokenCodexSess) {
      errors.push('Clicking Codex CLI for broken optional-dep test did not spawn PTY session');
    } else {
      const smokeInterceptBuf = await waitForCondition(async () => {
        const buf = await getXtermBuffer(brokenCodexSess.sessionId);
        return buf.includes('原生平台二进制依赖在代理下载时超时被 npm 跳过') ? buf : null;
      }, 25000);
      const finalBrokenBuf = smokeInterceptBuf ?? (await getXtermBuffer(brokenCodexSess.sessionId));
      brokenOptionalDepSmokeIntercepted =
        Boolean(smokeInterceptBuf) &&
        !finalBrokenBuf.includes('已安装就绪') &&
        !finalBrokenBuf.includes('[CAGE_TUI_READY:codex]');
      if (!brokenOptionalDepSmokeIntercepted) {
        errors.push(
          `Broken @openai/codex optional-dep smoke check failed to intercept cleanly. Buffer:\n${finalBrokenBuf.slice(-900)}`
        );
      }
      const toolsAfterBrokenAttempt = (await mainWindow.webContents.executeJavaScript(
        `window.gulugulu.cliToolsList('cage-a')`,
        true
      )) as CageCliToolStatus[];
      brokenOptionalDepListToolsStayedFalse =
        listToolsRejectedHalfInstalledOnDisk &&
        toolsAfterBrokenAttempt.find((t) => t.id === 'codex')?.installed === false;
      if (!brokenOptionalDepListToolsStayedFalse) {
        errors.push(
          `Expected codex installed=false after broken optional-dep install attempt: ${JSON.stringify(toolsAfterBrokenAttempt)}`
        );
      }
      await manager.ptyManager.closeSessionAsync(brokenCodexSess.sessionId);
    }

    // Switch mock registry `@openai/codex` latest to healthy `0.1.9` (which serves `@openai/codex-linux-arm64@0.1.9`),
    // re-open `+ AI CLI ▾`, and click `Codex CLI` to verify `--include=optional` installs both & auto-launches TUI!
    activeCodexLatestVersion = '0.1.9';
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-menu-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="ai-cli-launch-codex"]'))`,
          true
        ),
      4000
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-launch-codex"]')?.click(); true;`,
      true
    );

    const codexSession1 = await waitForCondition(() => {
      const list = manager.ptyManager.listSessions('cage-a');
      return list.find((s) => s.preset === 'codex') ?? null;
    }, 10000);

    if (!codexSession1) {
      errors.push('Clicking Codex CLI in `+ AI CLI ▾` did not spawn a codex PTY session');
    } else {
      codexInstalledViaUiClick = true;
      if (codexSession1.title !== 'Codex') {
        errors.push(`Expected first Codex tab title 'Codex', got '${codexSession1.title}'`);
      }
      const codexTuiReady = await waitForCondition(async () => {
        const buf = await getXtermBuffer(codexSession1.sessionId);
        return buf.includes('[CAGE_TUI_READY:codex]') && buf.includes('v0.1.9') ? buf : null;
      }, 25000);
      codexAutoLaunchedTui = Boolean(codexTuiReady);
      if (!codexAutoLaunchedTui) {
        const tail = (await getXtermBuffer(codexSession1.sessionId)).slice(-800);
        errors.push(`Codex CLI did not auto-install and launch TUI in xterm.js. Buffer:\n${tail}`);
      }
    }

    // Verify on-disk binaries, credentials & ZERO `.npm-cache` / `.gulugulu-cli/.tmp` residue inside Cage A
    const diskCheckA = await engineClient.execInCage({
      cage_id: 'cage-a',
      argv: [
        '/usr/bin/python3',
        '-c',
        `import json, os
home = os.environ.get("HOME", "")
c_bin = "/data/cages/cage-a/home/.gulugulu-cli/bin/claude"
x_bin = "/data/cages/cage-a/home/.gulugulu-cli/bin/codex"
npm_cache = "/data/cages/cage-a/home/.npm-cache"
cli_tmp = "/data/cages/cage-a/home/.gulugulu-cli/.tmp"
print(json.dumps({
  "home": home,
  "claude_exists": os.path.exists(c_bin) and os.access(c_bin, os.X_OK),
  "codex_exists": os.path.exists(x_bin) and os.access(x_bin, os.X_OK),
  "claude_cred": os.path.isfile("/data/cages/cage-a/home/.claude/session-auth.json"),
  "claude_dot_json": os.path.isfile("/data/cages/cage-a/home/.claude.json"),
  "codex_cred": os.path.isfile("/data/cages/cage-a/home/.codex/session-auth.json"),
  "npm_cache_exists": os.path.exists(npm_cache),
  "cli_tmp_exists": os.path.exists(cli_tmp),
}))`
      ]
    });
    const diskMetaA = JSON.parse(diskCheckA.stdout.trim() || '{}') as {
      home: string;
      claude_exists: boolean;
      codex_exists: boolean;
      claude_cred: boolean;
      claude_dot_json: boolean;
      codex_cred: boolean;
      npm_cache_exists: boolean;
      cli_tmp_exists: boolean;
    };

    zeroNpmCacheResidueAfterInstall = !diskMetaA.npm_cache_exists && !diskMetaA.cli_tmp_exists;
    if (!diskMetaA.claude_exists || !diskMetaA.codex_exists) {
      errors.push(`Expected claude & codex binaries under /data/cages/cage-a/home/.gulugulu-cli/bin: ${JSON.stringify(diskMetaA)}`);
    }
    if (!diskMetaA.claude_cred || !diskMetaA.claude_dot_json || !diskMetaA.codex_cred) {
      errors.push(`Expected isolated ~/.claude, ~/.claude.json, ~/.codex credentials in Cage A: ${JSON.stringify(diskMetaA)}`);
    }
    if (!zeroNpmCacheResidueAfterInstall) {
      errors.push(`Expected zero ~/.npm-cache and ~/.gulugulu-cli/.tmp residue after install: ${JSON.stringify(diskMetaA)}`);
    }

    // Verify large file write / Linux Page Cache bloat -> `engine.reclaim_memory` Virtio-Balloon pulse genuinely drops host VM memory!
    // Wait briefly for Codex's automatic post-install reclaim pulse to settle first, then restore 1792 MB active-PTY ceiling
    // before writing a 1.1 GB page-cache burst so we measure reclamation from a genuine >1.3 GB high-water baseline.
    await sleep(2200);
    await engineClient.setBalloonTarget(1792);
    await sleep(300);

    const sampleVmmapGuestDirtyMB = (vzPid: number | null): number => {
      if (!vzPid || vzPid <= 0) return 0;
      try {
        const out = execFileSync('/usr/bin/vmmap', ['-pages', '-summary', String(vzPid)], {
          encoding: 'utf8',
          timeout: 8000,
          stdio: ['ignore', 'pipe', 'ignore']
        });
        for (const line of out.split(/\r?\n/)) {
          const m = /^App-Specific Tag 1\s+(\d+)\s+(\d+)\s+(\d+)\b/.exec(line.trim());
          if (m) {
            const dirtyPages16K = Number(m[3]);
            return Number(((dirtyPages16K * 16384) / (1024 * 1024)).toFixed(2));
          }
        }
      } catch {
        // Ignore vmmap fallback error
      }
      return 0;
    };

    await engineClient.execInCage({
      cage_id: 'cage-a',
      argv: [
        '/usr/bin/python3',
        '-c',
        `import os
home = os.environ["HOME"]
keep_p = os.path.join(home, ".gulu-pagecache-burst-keep.bin")
chunk = (b"GULUGULU_PAGECACHE_TEST_9F3A_" * 144508)[:4194304]
with open(keep_p, "wb") as fk:
    for i in range(275):
        fk.write(bytes([i & 0xFF]) + chunk[1:])
    fk.flush()
    os.fsync(fk.fileno())
with open(keep_p, "rb") as fr:
    while fr.read(4194304):
        pass`
      ],
      timeout_s: 45
    });

    const preReclaimFootprint = await engineClient.sampleMemoryFootprint({ electronPids: [process.pid] });
    beforeGuestRamDirtyMB = sampleVmmapGuestDirtyMB(preReclaimFootprint.vmServicePid);

    const reclaimRes = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.cliToolsReclaimMemory()`,
      true
    )) as {
      ok?: boolean;
      vm_running?: boolean;
      reclaimed?: boolean;
      reclaimed_cached_kb?: number;
      balloon_pulsed?: boolean;
      balloon_pulse_target_mb?: number;
      before_phys_footprint_mb?: number;
      after_phys_footprint_mb?: number;
    };

    afterGuestRamDirtyMB = sampleVmmapGuestDirtyMB(preReclaimFootprint.vmServicePid);
    reclaimedGuestRamDirtyDeltaMB = Number((beforeGuestRamDirtyMB - afterGuestRamDirtyMB).toFixed(2));

    await engineClient.execInCage({
      cage_id: 'cage-a',
      argv: ['/bin/rm', '-f', '/data/cages/cage-a/home/.gulu-pagecache-burst-keep.bin']
    });

    balloonPulsed = Boolean(reclaimRes?.balloon_pulsed);
    balloonPulseTargetMB = Number(reclaimRes?.balloon_pulse_target_mb ?? 0);
    beforeReclaimVmPhysFootprintMB = Number(reclaimRes?.before_phys_footprint_mb ?? 0);
    afterReclaimVmPhysFootprintMB = Number(reclaimRes?.after_phys_footprint_mb ?? 0);
    reclaimedVmPhysFootprintDeltaMB = Number(
      (beforeReclaimVmPhysFootprintMB - afterReclaimVmPhysFootprintMB).toFixed(2)
    );
    reclaimMemoryRpcOk = Boolean(
      reclaimRes?.ok &&
        reclaimRes?.vm_running &&
        reclaimRes?.reclaimed &&
        balloonPulsed &&
        Number(reclaimRes?.reclaimed_cached_kb ?? 0) >= 800000 &&
        reclaimedVmPhysFootprintDeltaMB >= 300 &&
        reclaimedGuestRamDirtyDeltaMB >= 300
    );
    if (!reclaimMemoryRpcOk) {
      errors.push(
        `engine.reclaim_memory + Virtio-Balloon pulse failed to reclaim host VM memory (physDelta=${reclaimedVmPhysFootprintDeltaMB}MB, guestDirty=${beforeGuestRamDirtyMB}MB->${afterGuestRamDirtyMB}MB [delta=${reclaimedGuestRamDirtyDeltaMB}MB]): ${JSON.stringify(reclaimRes)}`
      );
    }

    const postInstallToolsA = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.cliToolsList('cage-a')`,
      true
    )) as CageCliToolStatus[];
    const claudeStatusA = postInstallToolsA.find((t) => t.id === 'claude');
    const codexStatusA = postInstallToolsA.find((t) => t.id === 'codex');
    claudeBinaryOnDiskPath = claudeStatusA?.binaryPath ?? '';
    claudeInitialVersion = claudeStatusA?.version ?? null;
    codexBinaryOnDiskPath = codexStatusA?.binaryPath ?? '';
    codexInstalledVersion = codexStatusA?.version ?? null;

    if (
      !claudeStatusA?.installed ||
      claudeInitialVersion !== '1.0.24' ||
      claudeBinaryOnDiskPath !== '/data/cages/cage-a/home/.gulugulu-cli/bin/claude'
    ) {
      errors.push(`Unexpected post-install claude status in Cage A: ${JSON.stringify(claudeStatusA)}`);
    }
    if (
      !codexStatusA?.installed ||
      codexInstalledVersion !== '0.1.9' ||
      codexBinaryOnDiskPath !== '/data/cages/cage-a/home/.gulugulu-cli/bin/codex'
    ) {
      errors.push(`Unexpected post-install codex status in Cage A: ${JSON.stringify(codexStatusA)}`);
    }

    // Verify 100% proxy-routed npm downloads (0 host direct bypass, 0 Cage B cross-traffic)
    if (
      totalRegistryHttpRequests < 4 ||
      requestsViaCageAProxy !== totalRegistryHttpRequests ||
      directHostBypassRequests !== 0 ||
      requestsViaCageBProxy !== 0 ||
      inSocksProxy.registryDomainAtypConnects < 1
    ) {
      errors.push(
        `Mock npm registry proxy isolation assertion failed: total=${totalRegistryHttpRequests}, viaCageA=${requestsViaCageAProxy}, viaCageB=${requestsViaCageBProxy}, directBypass=${directHostBypassRequests}, atypDomain=${inSocksProxy.registryDomainAtypConnects}`
      );
    }

    // Open a plain `bash` tab in Cage A via `+ AI CLI ▾` -> verify `claude --version` & `codex --version` work immediately!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-menu-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="ai-cli-launch-bash"]'))`,
          true
        ),
      3000
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-launch-bash"]')?.click(); true;`,
      true
    );

    const bashSessionA = await waitForCondition(() => {
      const list = manager.ptyManager.listSessions('cage-a');
      return list.find((s) => s.preset === 'bash') ?? null;
    }, 10000);

    if (!bashSessionA) {
      errors.push('Failed opening plain bash tab from `+ AI CLI ▾` in Cage A');
    } else {
      const pathEcho = await runCmdInBashPty(bashSessionA.sessionId, 'PATH_A', 'printf "%s" "$PATH"');
      plainBashPathContainsGuluguluCli = pathEcho.includes('/data/cages/cage-a/home/.gulugulu-cli/bin');
      plainBashClaudeVersionOutput = await runCmdInBashPty(
        bashSessionA.sessionId,
        'CLAUDE_VER',
        'claude --version'
      );
      plainBashCodexVersionOutput = await runCmdInBashPty(
        bashSessionA.sessionId,
        'CODEX_VER',
        'codex --version'
      );
      if (!plainBashPathContainsGuluguluCli) {
        errors.push(`Plain bash PATH in Cage A missing .gulugulu-cli/bin: '${pathEcho}'`);
      }
      if (!plainBashClaudeVersionOutput.includes('1.0.24')) {
        errors.push(`Plain bash 'claude --version' failed: '${plainBashClaudeVersionOutput}'`);
      }
      if (!plainBashCodexVersionOutput.includes('0.1.9')) {
        errors.push(`Plain bash 'codex --version' failed: '${plainBashCodexVersionOutput}'`);
      }
    }

    // Test One-Click Upgrade (`1.0.24` -> `1.0.25`) + Tab Title Reuse (`Claude`, not `Claude #2`)
    if (claudeSession1) {
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-session-id=${JSON.stringify(claudeSession1.sessionId)}] .tab-close-btn')?.click(); true;`,
        true
      );
      await waitForCondition(
        () => !manager.ptyManager.listSessions('cage-a').some((s) => s.sessionId === claudeSession1.sessionId),
        4000
      );
    }
    activeClaudeLatestVersion = '1.0.25';

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-menu-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="ai-cli-upgrade-claude"]'))`,
          true
        ),
      4000
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-upgrade-claude"]')?.click(); true;`,
      true
    );

    const claudeUpgradedSess = await waitForCondition(() => {
      const list = manager.ptyManager.listSessions('cage-a');
      return list.find((s) => s.preset === 'claude') ?? null;
    }, 10000);

    if (!claudeUpgradedSess) {
      errors.push('Clicking Upgrade on Claude Code did not spawn upgrade PTY session');
    } else {
      claudeTabTitleReusedAfterClose = claudeUpgradedSess.title === 'Claude';
      if (!claudeTabTitleReusedAfterClose) {
        errors.push(
          `Expected reopened/upgraded Claude tab to reuse title 'Claude', got '${claudeUpgradedSess.title}'`
        );
      }
      const upgradedReady = await waitForCondition(async () => {
        const buf = await getXtermBuffer(claudeUpgradedSess.sessionId);
        return buf.includes('[CAGE_TUI_READY:claude]') && buf.includes('v1.0.25') ? true : null;
      }, 25000);
      if (!upgradedReady) {
        errors.push('Claude upgrade to v1.0.25 did not complete in PTY');
      }
      const toolsAfterUpgrade = await manager.cliToolService.listTools('cage-a');
      claudeUpgradedVersion = toolsAfterUpgrade.find((t) => t.id === 'claude')?.version ?? null;
      if (claudeUpgradedVersion !== '1.0.25') {
        errors.push(`Expected upgraded claude version '1.0.25', got '${claudeUpgradedVersion}'`);
      }
      const upgradeCacheProbe = await engineClient.execInCage({
        cage_id: 'cage-a',
        argv: [
          '/bin/bash',
          '-c',
          'test ! -e /data/cages/cage-a/home/.npm-cache && test ! -e /data/cages/cage-a/home/.gulugulu-cli/.tmp && echo CLEAN || echo DIRTY'
        ]
      });
      zeroNpmCacheResidueAfterUpgrade = upgradeCacheProbe.stdout.trim() === 'CLEAN';
      if (!zeroNpmCacheResidueAfterUpgrade) {
        errors.push('Leftover ~/.npm-cache or ~/.gulugulu-cli/.tmp detected after CLI upgrade');
      }
    }

    // -------------------------------------------------------------------------
    // 3. Dual-Theme (`dark` + `light`) × Dual-Resolution (`1440×900` + `1080×680`) Visual & Geometry Audit
    //    with Multiple CLI Tabs (`✦ agy`, `Codex`, `bash`, `Claude`) + Open `+ AI CLI ▾` Menu!
    // -------------------------------------------------------------------------
    const ensureMenuOpenForAudit = async () => {
      const isOpen = (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="ai-cli-dropdown-menu"]'))`,
        true
      )) as boolean;
      if (!isOpen) {
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="ai-cli-menu-btn"]')?.click(); true;`,
          true
        );
      }
      await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `(() => {
              const c = document.querySelector('[data-testid="ai-cli-status-claude"]')?.textContent ?? '';
              const x = document.querySelector('[data-testid="ai-cli-status-codex"]')?.textContent ?? '';
              return c.includes('已安装 v1.0.25') && x.includes('已安装 v0.1.9');
            })()`,
            true
          ),
        6000
      );
    };

    // 3A. Dark 1440×900 Split
    mainWindow.setContentSize(1440, 900);
    await setWorkbenchTheme(mainWindow, manager, 'dark');
    await ensureMenuOpenForAudit();
    await auditOpenMenuGeometry('02-dark-1440-split-installed', 'dark');
    await capturePng(mainWindow, screenshotDir, '02-dark-1440-split-installed.png', screenshots);

    // 3B. Light 1440×900 Split
    await setWorkbenchTheme(mainWindow, manager, 'light');
    await ensureMenuOpenForAudit();
    await auditOpenMenuGeometry('03-light-1440-split-installed', 'light');
    await capturePng(mainWindow, screenshotDir, '03-light-1440-split-installed.png', screenshots);

    // 3C. Dark 1080×680 Split (minimum window width stress test alongside WebContentsView!)
    mainWindow.setContentSize(1080, 680);
    await setWorkbenchTheme(mainWindow, manager, 'dark');
    await ensureMenuOpenForAudit();
    await auditOpenMenuGeometry('04-dark-1080-split-installed', 'dark');
    await capturePng(mainWindow, screenshotDir, '04-dark-1080-split-installed.png', screenshots);

    // 3D. Light 1080×680 Split
    await setWorkbenchTheme(mainWindow, manager, 'light');
    await ensureMenuOpenForAudit();
    await auditOpenMenuGeometry('05-light-1080-split-installed', 'light');
    await capturePng(mainWindow, screenshotDir, '05-light-1080-split-installed.png', screenshots);

    // Close dropdown menu & capture clean terminal TUI view at 1080×680 Dark
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-menu-btn"]')?.click(); true;`,
      true
    );
    await setWorkbenchTheme(mainWindow, manager, 'dark');
    await capturePng(mainWindow, screenshotDir, '06-dark-1080-split-tui-tabs.png', screenshots);

    for (const sample of geometrySamples) {
      if (
        sample.terminalHeaderWrapped ||
        sample.terminalHeaderHeightPx < 31 ||
        sample.terminalHeaderHeightPx > 36 ||
        !sample.menuContainedInTerminalPane ||
        !sample.zeroWebViewOcclusion ||
        !sample.zeroDocHorizontalOverflow
      ) {
        errors.push(`Geometry/occlusion check failed for ${sample.label}: ${JSON.stringify(sample)}`);
      }
    }

    // -------------------------------------------------------------------------
    // 4. Cross-Cage Absolute Isolation Redline: Cage B (🇺🇸 US) Must See ZERO Cage A Binaries or Credentials
    // -------------------------------------------------------------------------
    manager.switchCage('cage-b');
    await settleFrames(mainWindow, 140);

    const toolsB = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.cliToolsList('cage-b')`,
      true
    )) as CageCliToolStatus[];
    cageBListAllNonPreinstalledFalse =
      Boolean(toolsB.find((t) => t.id === 'agy')?.installed) &&
      toolsB
        .filter((t) => !t.preinstalled)
        .every((t) => t.installed === false && t.version === null && t.binaryPath === null);

    const isolationProbeB = await engineClient.execInCage({
      cage_id: 'cage-b',
      argv: [
        '/bin/bash',
        '-lc',
        `python3 -c 'import json, os, shutil
home = os.environ.get("HOME", "")
cages_entries = sorted(os.listdir("/data/cages")) if os.path.isdir("/data/cages") else []
cage_a_home_accessible = os.path.exists("/data/cages/cage-a/home")
print(json.dumps({
  "home": home,
  "which_claude": shutil.which("claude") or "",
  "which_codex": shutil.which("codex") or "",
  "claude_dir": os.path.exists(os.path.join(home, ".claude")),
  "claude_json": os.path.exists(os.path.join(home, ".claude.json")),
  "codex_dir": os.path.exists(os.path.join(home, ".codex")),
  "cages_entries": cages_entries,
  "cage_a_home_accessible": cage_a_home_accessible,
}))'`
      ]
    });

    const isoB = JSON.parse(isolationProbeB.stdout.trim().split('\n').pop() || '{}') as {
      home: string;
      which_claude: string;
      which_codex: string;
      claude_dir: boolean;
      claude_json: boolean;
      codex_dir: boolean;
      cages_entries: string[];
      cage_a_home_accessible: boolean;
    };

    cageBWhichClaudeEmpty = isoB.which_claude === '';
    cageBWhichCodexEmpty = isoB.which_codex === '';
    cageBClaudeCredentialsInvisible = !isoB.claude_dir && !isoB.claude_json;
    cageBCodexCredentialsInvisible = !isoB.codex_dir;
    cageADataDirMaskedInCageB = !isoB.cage_a_home_accessible;

    if (
      !cageBListAllNonPreinstalledFalse ||
      !cageBWhichClaudeEmpty ||
      !cageBWhichCodexEmpty ||
      !cageBClaudeCredentialsInvisible ||
      !cageBCodexCredentialsInvisible ||
      !cageADataDirMaskedInCageB
    ) {
      errors.push(
        `Cross-cage CLI/credential isolation violation in Cage B: list=${JSON.stringify(toolsB)}, probe=${JSON.stringify(isoB)}`
      );
    }

    // -------------------------------------------------------------------------
    // 5. Multi-Provider Same-Cage OAuth Closed-Loop Assertion (`claude.ai`, `auth.openai.com`, `accounts.google.com`)
    // -------------------------------------------------------------------------
    manager.switchCage('cage-a');
    await settleFrames(mainWindow, 120);

    const cageBTabsBeforeOAuth = manager.findManagedCage('cage-b')?.tabs.length ?? 0;

    // Spawn 3 loopback HTTP callback servers inside Cage A's isolated netns
    const buildOAuthListenerPy = (tag: string, outFile: string) =>
      Buffer.from(
        `
import http.server, json, os, urllib.parse

class H(http.server.BaseHTTPRequestHandler):
    hits = []
    def log_message(self, *a): pass
    def do_GET(self):
        p = urllib.parse.urlparse(self.path)
        if p.path == "/favicon.ico":
            self.send_response(204); self.end_headers(); return
        qs = {k: v[0] for k, v in urllib.parse.parse_qs(p.query).items()}
        H.hits.append({"path": p.path, "query": qs})
        tmp = ${JSON.stringify(outFile + '.tmp')}
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"hits": H.hits}, f)
        os.replace(tmp, ${JSON.stringify(outFile)})
        html = f"<!doctype html><title>OAUTH_${tag}_OK</title><h1>OAUTH_${tag}_OK:{qs.get('state','')}</h1>".encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(html)

srv = http.server.HTTPServer(("127.0.0.1", 0), H)
port = srv.server_address[1]
with open(${JSON.stringify(outFile + '.port.tmp')}, "w", encoding="utf-8") as pf:
    pf.write(str(port))
os.replace(${JSON.stringify(outFile + '.port.tmp')}, ${JSON.stringify(outFile + '.port')})
srv.timeout = 20.0
for _ in range(2):
    srv.handle_request()
`,
        'utf8'
      ).toString('base64');

    const b64Claude = buildOAuthListenerPy('CLAUDE', '/tmp/s61-oauth-claude.json');
    const b64Openai = buildOAuthListenerPy('OPENAI', '/tmp/s61-oauth-openai.json');
    const b64Google = buildOAuthListenerPy('GOOGLE', '/tmp/s61-oauth-google.json');

    const startListenersRes = await engineClient.execInCage({
      cage_id: 'cage-a',
      argv: [
        '/bin/bash',
        '-c',
        `rm -f /tmp/s61-oauth-*.json*; ` +
          `nohup python3 -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' '${b64Claude}' </dev/null >/tmp/s61-claude.log 2>&1 & ` +
          `nohup python3 -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' '${b64Openai}' </dev/null >/tmp/s61-openai.log 2>&1 & ` +
          `nohup python3 -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' '${b64Google}' </dev/null >/tmp/s61-google.log 2>&1 & ` +
          `for i in $(seq 1 100); do [ -s /tmp/s61-oauth-claude.json.port ] && [ -s /tmp/s61-oauth-openai.json.port ] && [ -s /tmp/s61-oauth-google.json.port ] && break; sleep 0.025; done; ` +
          `printf '%s,%s,%s' "$(cat /tmp/s61-oauth-claude.json.port)" "$(cat /tmp/s61-oauth-openai.json.port)" "$(cat /tmp/s61-oauth-google.json.port)"`
      ]
    });

    const [pClaudeStr, pOpenaiStr, pGoogleStr] = startListenersRes.stdout.trim().split(',');
    const portClaude = Number(pClaudeStr);
    const portOpenai = Number(pOpenaiStr);
    const portGoogle = Number(pGoogleStr);

    const oauthSpecs: Array<{
      provider: 'claude' | 'openai' | 'google';
      tag: string;
      host: string;
      launcher: 'xdg-open' | '$BROWSER';
      port: number;
      stateToken: string;
      resultFile: string;
      authorizeUrl: string;
    }> = [
      {
        provider: 'claude',
        tag: 'CLAUDE',
        host: 'claude.ai',
        launcher: 'xdg-open',
        port: portClaude,
        stateToken: 'claude-state-61-in',
        resultFile: '/tmp/s61-oauth-claude.json',
        authorizeUrl: `https://claude.ai/oauth/authorize?code=true&client_id=claude-code&response_type=code&redirect_uri=${encodeURIComponent(
          `http://127.0.0.1:${portClaude}/callback`
        )}&state=claude-state-61-in`
      },
      {
        provider: 'openai',
        tag: 'OPENAI',
        host: 'auth.openai.com',
        launcher: '$BROWSER',
        port: portOpenai,
        stateToken: 'openai-state-61-in',
        resultFile: '/tmp/s61-oauth-openai.json',
        authorizeUrl: `https://auth.openai.com/oauth/authorize?client_id=codex-cli&response_type=code&redirect_uri=${encodeURIComponent(
          `http://localhost:${portOpenai}/auth/callback`
        )}&state=openai-state-61-in`
      },
      {
        provider: 'google',
        tag: 'GOOGLE',
        host: 'accounts.google.com',
        launcher: 'xdg-open',
        port: portGoogle,
        stateToken: 'google-state-61-in',
        resultFile: '/tmp/s61-oauth-google.json',
        authorizeUrl: `https://accounts.google.com/o/oauth2/v2/auth?client_id=gemini-cli&response_type=code&redirect_uri=${encodeURIComponent(
          `http://127.0.0.1:${portGoogle}/oauth2callback`
        )}&state=google-state-61-in`
      }
    ];

    for (const spec of oauthSpecs) {
      const tabsBefore = manager.findManagedCage('cage-a')?.tabs.length ?? 0;
      const launchRes = await engineClient.execInCage({
        cage_id: 'cage-a',
        argv:
          spec.launcher === 'xdg-open'
            ? ['/usr/local/bin/xdg-open', spec.authorizeUrl]
            : ['/bin/bash', '-c', '"$BROWSER" "$1"', '_', spec.authorizeUrl]
      });

      const matchedTab = await waitForTabUrlMatch(
        manager,
        'cage-a',
        (url, count) => count > tabsBefore && url.includes(`:${spec.port}/`) && url.includes(spec.stateToken),
        15000
      );

      let renderedSuccessHtml = false;
      if (matchedTab && !matchedTab.wc.isDestroyed()) {
        renderedSuccessHtml = Boolean(
          await waitForCondition(async () => {
            const bodyTxt = (await matchedTab.wc.executeJavaScript(
              `document.body ? document.body.innerText : ''`,
              true
            )) as string;
            return bodyTxt.includes(`OAUTH_${spec.tag}_OK:${spec.stateToken}`) ? true : null;
          }, 8000)
        );
      }

      const guestRead = await engineClient.execInCage({
        cage_id: 'cage-a',
        argv: ['/bin/bash', '-c', `[ -f ${spec.resultFile} ] && cat ${spec.resultFile} || echo '{}'`]
      });
      const parsedHits = (
        JSON.parse(guestRead.stdout.trim() || '{}') as {
          hits?: Array<{ query?: Record<string, string> }>;
        }
      ).hits;
      const firstHitState = parsedHits?.[0]?.query?.state ?? '';

      const itemResult: Step61OAuthProviderResult = {
        provider: spec.provider,
        authorizeHost: spec.host,
        launcherUsed: spec.launcher,
        callbackPort: spec.port,
        launcherExitCode: launchRes.exit_code,
        tabOpenedInCageA: Boolean(matchedTab),
        callbackReceivedInCageANetns: firstHitState === spec.stateToken,
        receivedState: firstHitState,
        renderedSuccessHtml
      };
      oauthProviderResults.push(itemResult);

      if (
        launchRes.exit_code !== 0 ||
        !itemResult.tabOpenedInCageA ||
        !itemResult.callbackReceivedInCageANetns ||
        !itemResult.renderedSuccessHtml
      ) {
        errors.push(`Multi-provider OAuth failed for ${spec.provider}: ${JSON.stringify(itemResult)}`);
      }
    }

    // Verify Cage B WebContentsView CANNOT cross-dial Cage A's OAuth callback port!
    const cageBTab0 = manager.getActiveTab('cage-b');
    if (cageBTab0 && !cageBTab0.view.webContents.isDestroyed()) {
      const crossProbeBlocked = (await cageBTab0.view.webContents.executeJavaScript(
        `fetch(${JSON.stringify(`http://127.0.0.1:${portClaude}/callback?state=cross-cage-attack`)}, { cache: 'no-store' })
          .then(() => false)
          .catch(() => true)`,
        true
      )) as boolean;
      crossCageCallbackFromCageBBlocked = Boolean(crossProbeBlocked);
    }

    totalBrowserWindows = BrowserWindow.getAllWindows().length;
    cageBTabCountDelta = (manager.findManagedCage('cage-b')?.tabs.length ?? 0) - cageBTabsBeforeOAuth;

    if (totalBrowserWindows !== 1) {
      errors.push(`Expected strictly 1 BrowserWindow (zero external popups), got ${totalBrowserWindows}`);
    }
    if (cageBTabCountDelta !== 0 || !crossCageCallbackFromCageBBlocked) {
      errors.push(
        `OAuth cross-cage isolation check failed: cageBTabDelta=${cageBTabCountDelta}, crossCallbackBlocked=${crossCageCallbackFromCageBBlocked}`
      );
    }

    // -------------------------------------------------------------------------
    // 6. Uninstall `codex` & Verify Preinstalled `agy` Cannot Be Uninstalled + Workspace Preserved
    // -------------------------------------------------------------------------
    // 6A. Attempt uninstalling preinstalled `agy` via IPC -> MUST reject!
    const agyRejectCheck = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.cliToolsUninstall('cage-a', 'agy')
        .then(() => ({ rejected: false, msg: '' }))
        .catch((err) => ({ rejected: true, msg: String(err && err.message || err) }))`,
      true
    )) as { rejected: boolean; msg: string };
    agyUninstallRejected = agyRejectCheck.rejected;

    // 6B. Close codex tab first, then click Uninstall on `codex` inside `+ AI CLI ▾` menu!
    if (codexSession1) {
      await manager.ptyManager.closeSessionAsync(codexSession1.sessionId);
    }
    mainWindow.setContentSize(1440, 900);
    await ensureMenuOpenForAudit();
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="ai-cli-uninstall-codex"]')?.click(); true;`,
      true
    );

    const codexBadgeBackToUninstalled = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `(document.querySelector('[data-testid="ai-cli-status-codex"]')?.textContent ?? '').includes('未安装 · 点击一键启用')`,
          true
        ),
      15000
    );

    const afterUninstallListA = await manager.cliToolService.listTools('cage-a');
    agyStillInstalledAfterReject = Boolean(afterUninstallListA.find((t) => t.id === 'agy')?.installed);
    codexUninstalledOk =
      Boolean(codexBadgeBackToUninstalled) &&
      afterUninstallListA.find((t) => t.id === 'codex')?.installed === false;

    const codexFileCheckA = await engineClient.execInCage({
      cage_id: 'cage-a',
      argv: [
        '/bin/bash',
        '-c',
        'test ! -e /data/cages/cage-a/home/.gulugulu-cli/bin/codex && test ! -e /data/cages/cage-a/home/.npm-cache && test ! -e /data/cages/cage-a/home/.gulugulu-cli/.tmp && echo REMOVED_AND_CLEAN || echo STILL_EXISTS'
      ]
    });
    codexBinaryRemovedFromCageA = codexFileCheckA.stdout.trim() === 'REMOVED_AND_CLEAN';
    zeroNpmCacheResidueAfterUninstall = codexBinaryRemovedFromCageA;
    workspaceProjectFilePreserved =
      fs.existsSync(keepAliveFilePath) && fs.readFileSync(keepAliveFilePath, 'utf8') === keepAliveContent;

    if (!agyUninstallRejected || !agyStillInstalledAfterReject) {
      errors.push(
        `Preinstalled agy uninstall protection failed: rejected=${agyUninstallRejected}, stillInstalled=${agyStillInstalledAfterReject}`
      );
    }
    if (!codexUninstalledOk || !codexBinaryRemovedFromCageA || !workspaceProjectFilePreserved) {
      errors.push(
        `Codex uninstall or workspace preservation failed: uninstalled=${codexUninstalledOk}, binRemoved=${codexBinaryRemovedFromCageA}, workspacePreserved=${workspaceProjectFilePreserved}`
      );
    }

    // Close all PTY sessions cleanly before exiting
    await manager.ptyManager.closeAllSessionsAsync();
  } catch (err) {
    errors.push(`Unhandled Step 6.1 verification error: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  } finally {
    if (prevRegistryEnv === undefined) {
      delete process.env.GULUGULU_CLI_NPM_REGISTRY;
    } else {
      process.env.GULUGULU_CLI_NPM_REGISTRY = prevRegistryEnv;
    }
    await Promise.all([
      inSocksProxy ? inSocksProxy.stop() : Promise.resolve(),
      usSocksProxy ? usSocksProxy.stop() : Promise.resolve(),
      new Promise<void>((resolve) => registryServer.close(() => resolve())),
      new Promise<void>((resolve) => oauthTlsServer.close(() => resolve()))
    ]);
    try {
      fs.rmSync(tempWorkDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race
    }
  }

  const allThreeClosedLoopOk =
    oauthProviderResults.length === 3 &&
    oauthProviderResults.every(
      (r) =>
        r.launcherExitCode === 0 &&
        r.tabOpenedInCageA &&
        r.callbackReceivedInCageANetns &&
        r.renderedSuccessHtml
    );

  const allSamplesZeroWrapAndZeroOcclusion =
    geometrySamples.length >= 5 &&
    geometrySamples.every(
      (s) =>
        !s.terminalHeaderWrapped &&
        s.menuContainedInTerminalPane &&
        s.zeroWebViewOcclusion &&
        s.zeroDocHorizontalOverflow
    );

  const report: Step61VerifyReport = {
    ok: errors.length === 0,
    errors,
    screenshots,
    registryAndInitialProbe: {
      registeredToolIds,
      agyDisplayName,
      agyTabTitle,
      agyButtonText,
      agyMenuItemRenderedNoGemini,
      agyInitialInstalled,
      agyInitialPreinstalled,
      agyInitialVersion,
      agyInitialBinaryPath,
      nonPreinstalledInitiallyUninstalled,
      pathPersistedInShellRc
    },
    diskCacheAndStatusbarAudit: {
      rootfsTotalMB,
      rootfsAvailMB,
      tmpfsTotalMB,
      resolvConfHasTimeout10Attempts3,
      resolvConfOnlyCageGatewayNameserver,
      resolvConfRaw,
      brokenOptionalDepSmokeIntercepted,
      brokenOptionalDepListToolsStayedFalse,
      zeroNpmCacheResidueAfterInstall,
      zeroNpmCacheResidueAfterUpgrade,
      zeroNpmCacheResidueAfterUninstall,
      reclaimMemoryRpcOk,
      balloonPulsed,
      balloonPulseTargetMB,
      beforeReclaimVmPhysFootprintMB,
      afterReclaimVmPhysFootprintMB,
      reclaimedVmPhysFootprintDeltaMB,
      beforeGuestRamDirtyMB,
      afterGuestRamDirtyMB,
      reclaimedGuestRamDirtyDeltaMB,
      statusbarMemoryText,
      statusbarMemoryCleanNo25Gb
    },
    offlineProxyRegistryRouting: {
      registryUrl: REGISTRY_BASE_URL,
      totalRegistryHttpRequests,
      requestsViaCageAProxy,
      requestsViaCageBProxy,
      directHostBypassRequests,
      cageAAtypDomainRegistryConnects: inSocksProxy?.registryDomainAtypConnects ?? 0
    },
    cageAInstallLaunchAndUpgrade: {
      claudeInstalledViaUiClick,
      claudeAutoLaunchedTui,
      claudeBinaryOnDiskPath,
      claudeInitialVersion,
      claudeUpgradedVersion,
      claudeTabTitleReusedAfterClose,
      codexInstalledViaUiClick,
      codexAutoLaunchedTui,
      codexBinaryOnDiskPath,
      codexInstalledVersion,
      plainBashClaudeVersionOutput,
      plainBashCodexVersionOutput,
      plainBashPathContainsGuluguluCli,
      uiMenuBadgeAutoRefreshed
    },
    crossCageIsolationRedline: {
      cageBListAllNonPreinstalledFalse,
      cageBWhichClaudeEmpty,
      cageBWhichCodexEmpty,
      cageBClaudeCredentialsInvisible,
      cageBCodexCredentialsInvisible,
      cageADataDirMaskedInCageB
    },
    multiProviderSameCageOAuth: {
      providers: oauthProviderResults,
      allThreeClosedLoopOk,
      totalBrowserWindows,
      cageBTabCountDelta,
      crossCageCallbackFromCageBBlocked
    },
    uninstallAndWorkspaceSafety: {
      agyUninstallRejected,
      agyStillInstalledAfterReject,
      codexUninstalledOk,
      codexBinaryRemovedFromCageA,
      workspaceProjectFilePreserved
    },
    dualThemeAndGeometryAudit: {
      samples: geometrySamples,
      allSamplesZeroWrapAndZeroOcclusion
    }
  };

  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outputPath), JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
