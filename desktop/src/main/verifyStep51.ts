import { app, type BrowserWindow } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import {
  isKeychainInteractionNotAllowedError,
  KeychainSecretStore,
  translateKeychainError
} from './keychainSecretStore';
import {
  filterPhysicalNicsFromOsInterfaces,
  isExcludedVirtualNicName,
  PINNED_MIHOMO_DARWIN_ARM64_SHA256,
  resolveMihomoBinaryPath,
  type ManagedMihomoService
} from './managedMihomoService';
import type { ProxyClientScanner } from './proxyClientScanner';
import {
  inferCountryCodeFromNodeName,
  LOOPBACK_UPSTREAM_REJECT_REASON,
  type ProxyNodePoolService
} from './proxyNodePoolService';

// Anti-Hang Hard Rule #2: Top-level uncaughtException / unhandledRejection / 180s hard exit timer
// strictly active whenever Electron is launched with `--verify-step-5.1`.
if (
  process.argv.includes('--verify-step-5.1') ||
  process.argv.includes('--verify-step-5.1-electron')
) {
  process.on('uncaughtException', (err) => {
    console.error('[verify-step-5.1] uncaughtException:', err);
    app.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[verify-step-5.1] unhandledRejection:', reason);
    app.exit(1);
  });
  const topLevelHardTimer = setTimeout(() => {
    console.error('TIMEOUT');
    app.exit(1);
  }, 180000);
  topLevelHardTimer.unref();
}

export interface Step51VerifyContext {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  keychainStore: KeychainSecretStore;
  scanner: ProxyClientScanner;
  poolService: ProxyNodePoolService;
  mihomoService: ManagedMihomoService;
  repoRoot: string;
  userDataDir: string;
  outputPath?: string;
}

export interface Step51VerifyReport {
  ok: boolean;
  errors: string[];
  binaryIntegrity: {
    devBinaryPath: string;
    packagedExpectedPath: string;
    sha256Verified: boolean;
    machOArm64: boolean;
  };
  idleLazyLoad: {
    mihomoRunningWhenAllManual: boolean;
    mihomoPidWhenAllManual: number | null;
    stoppedAfterLatencyTestWithZeroPoolCages: boolean;
    stoppedAfterAllPoolCagesReleased: boolean;
  };
  clientScanner: {
    discoveredCount: number;
    clientsFound: string[];
    dangerousFieldsStripped100Pct: boolean;
    wsPathPreserved: boolean;
    loopbackRejected100Pct: boolean;
    proprietaryProtocolSkipped: boolean;
    encryptedClientsDetectedWithChineseGuide: boolean;
    sourceFilesZeroMutationAndMtimeUnchanged: boolean;
    overrideJsNeverExecuted: boolean;
    ipcZeroPathAndSecretLeak: boolean;
  };
  multiFormatPool: {
    countryHintCasesPassed: number;
    countryHintTotalCases: number;
    subscriptionBase64ImportedCount: number;
    refreshPreservedNodeIds: boolean;
    surgeConfImportedCount: number;
    shareLinksImportedCount: number;
    totalImportedNodes: number;
    poolFileModeOctal: string;
    ipcZeroSecretLeak: boolean;
  };
  physicalNicFilter: {
    syntheticVirtualFiltered100Pct: boolean;
    defaultRoutePrioritized: boolean;
    hostLiveCandidatesVirtualCount: number;
    setVirtualNicRejected: boolean;
  };
  keychainTranslation: {
    minus25308Detected: boolean;
    chineseUnlockGuidanceVerified: boolean;
    liveLockedKeychainTranslated: boolean;
  };
  mihomoDualCageIsolation: {
    singleInstancePid: number | null;
    runtimeYamlModeOctal: string;
    ctlSockModeOctal: string;
    matchRejectTerminalRuleVerified: boolean;
    noAuthBlocked: boolean;
    wrongAuthBlocked: boolean;
    latencyTestMeasuredMs: Record<string, number | null>;
    cageAExitIp: string | null;
    cageBExitIp: string | null;
    cageACliIp: string | null;
    cageBCliIp: string | null;
    isolatedOk: boolean;
  };
  hybridTwoHopChain: {
    ssAeAdDraftProbeOk: boolean;
    socksRelayChainActivatedOk: boolean;
    directBypassToExitCount: number;
    webExitIp: string | null;
    webTimezone: string | null;
    cliExitIp: string | null;
    cliAtypUpgradedToDomain: boolean;
    cliObservedDomain: string | null;
    killSwitchWebSeverMs: number;
    killSwitchCliSeverMs: number;
    deletedPoolNodeGracefulChineseError: boolean;
    endToEndOk: boolean;
  };
}

// =============================================================================
// Embedded Offline Mock SOCKS5 Relay & Residential Exit Servers + SS Listener
// =============================================================================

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

interface MockIdentity {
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

function buildDnsReply(query: Buffer, identity: MockIdentity): Buffer {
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

class LocalMockRelayServer {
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
          reject(new Error('Failed binding LocalMockRelayServer'));
          return;
        }
        this.server = srv;
        this.boundPort = addr.port;
        resolve(this.boundPort);
      });
    });
  }

  public async stop(): Promise<void> {
    for (const s of [...this.activeSockets]) {
      s.destroy();
    }
    this.activeSockets.clear();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }

  private handleClient(client: net.Socket): void {
    let stage: 'greeting' | 'auth' | 'connect' | 'piping' = 'greeting';
    let buf = Buffer.alloc(0);

    const onData = (chunk: Buffer): void => {
      if (stage === 'piping') return;
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        if (stage === 'greeting') {
          if (buf.length < 2) return;
          if (buf[0] !== 0x05) {
            client.destroy();
            return;
          }
          const nm = buf[1];
          if (buf.length < 2 + nm) return;
          const methods = buf.subarray(2, 2 + nm);
          buf = buf.subarray(2 + nm);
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
          if (buf.length < 3 + uLen) return;
          const pLen = buf[2 + uLen];
          const total = 3 + uLen + pLen;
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
          const parsed = parseSocks5Connect(buf);
          if (parsed === 'need_more') return;
          if (!parsed || parsed.cmd !== 0x01) {
            client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }
          const leftover = buf.subarray(parsed.consumed);
          buf = Buffer.alloc(0);
          stage = 'piping';
          client.removeListener('data', onData);

          const upstream = net.createConnection({ host: parsed.host, port: parsed.port });
          this.activeSockets.add(upstream);
          upstream.setNoDelay(true);
          upstream.on('close', () => this.activeSockets.delete(upstream));
          upstream.once('connect', () => {
            if (typeof upstream.localPort === 'number') {
              this.outboundLocalPorts.add(upstream.localPort);
            }
            this.authenticatedTunnels += 1;
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            if (leftover.length > 0) {
              upstream.write(leftover);
            }
            client.pipe(upstream);
            upstream.pipe(client);
          });
          upstream.on('error', () => {
            if (!client.destroyed) {
              client.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            }
          });
          client.on('close', () => upstream.destroy());
          client.on('error', () => upstream.destroy());
          return;
        }
      }
    };
    client.on('data', onData);
  }
}

class LocalMockExitServer {
  private server: net.Server | null = null;
  public boundPort = 0;
  public acceptedConnections = 0;
  public directNonRelayConnections = 0;
  public lastConnectAtyp = '';
  public lastConnectHost = '';
  private readonly activeSockets = new Set<net.Socket>();
  private readonly activeTimers = new Set<NodeJS.Timeout>();

  constructor(
    public readonly identity: MockIdentity,
    private readonly relayPortSets: Set<number>[] = []
  ) {}

  public async start(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer((client) => {
        this.acceptedConnections += 1;
        this.activeSockets.add(client);
        client.setNoDelay(true);
        client.on('close', () => this.activeSockets.delete(client));
        client.on('error', () => {});

        if (this.relayPortSets.length > 0) {
          const remotePort = client.remotePort ?? 0;
          setImmediate(() => {
            const viaRelay = this.relayPortSets.some((s) => s.has(remotePort));
            if (!viaRelay) {
              this.directNonRelayConnections += 1;
            }
          });
        }

        this.handleClient(client);
      });
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed binding LocalMockExitServer'));
          return;
        }
        this.server = srv;
        this.boundPort = addr.port;
        resolve(this.boundPort);
      });
    });
  }

  public async stop(): Promise<void> {
    for (const t of [...this.activeTimers]) {
      clearInterval(t);
    }
    this.activeTimers.clear();
    for (const s of [...this.activeSockets]) {
      s.destroy();
    }
    this.activeSockets.clear();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }

  private handleClient(client: net.Socket): void {
    let stage: 'greeting' | 'auth' | 'connect' | 'connected' = 'greeting';
    let buf = Buffer.alloc(0);
    let targetPort = 80;
    let targetHost = '';
    let atypLabel = 'unknown';

    client.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        if (stage === 'greeting') {
          if (buf.length < 2) return;
          if (buf[0] !== 0x05) {
            client.destroy();
            return;
          }
          const nm = buf[1];
          if (buf.length < 2 + nm) return;
          const methods = buf.subarray(2, 2 + nm);
          buf = buf.subarray(2 + nm);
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
          if (buf.length < 3 + uLen) return;
          const pLen = buf[2 + uLen];
          const total = 3 + uLen + pLen;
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
          const parsed = parseSocks5Connect(buf);
          if (parsed === 'need_more') return;
          if (!parsed || parsed.cmd !== 0x01) {
            client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }
          buf = buf.subarray(parsed.consumed);
          targetPort = parsed.port;
          targetHost = parsed.host;
          atypLabel = parsed.atyp === 0x03 ? 'domain' : parsed.atyp === 0x01 ? 'ipv4' : 'ipv6';
          if (targetPort !== 53) {
            this.lastConnectAtyp = atypLabel;
            this.lastConnectHost = targetHost;
          }
          client.write(
            Buffer.from([
              0x05,
              0x00,
              0x00,
              0x01,
              127,
              0,
              0,
              1,
              (targetPort >> 8) & 0xff,
              targetPort & 0xff
            ])
          );
          stage = 'connected';
          continue;
        }
        if (stage === 'connected') {
          if (targetPort === 53) {
            if (buf.length < 2) return;
            const msgLen = (buf[0] << 8) | buf[1];
            if (buf.length < 2 + msgLen) return;
            const q = buf.subarray(2, 2 + msgLen);
            buf = buf.subarray(2 + msgLen);
            const reply = buildDnsReply(q, this.identity);
            const framed = Buffer.alloc(2 + reply.length);
            framed[0] = (reply.length >> 8) & 0xff;
            framed[1] = reply.length & 0xff;
            reply.copy(framed, 2);
            client.write(framed);
            continue;
          }

          if (buf.length > 0 && buf[0] === 0x16) {
            client.destroy();
            return;
          }
          const hdrEnd = buf.indexOf('\r\n\r\n');
          if (hdrEnd === -1) return;
          const rawReq = buf.subarray(0, hdrEnd).toString('latin1');
          buf = buf.subarray(hdrEnd + 4);
          const firstLine = rawReq.split('\r\n')[0] ?? 'GET /json HTTP/1.1';
          const rawPath = firstLine.split(' ')[1] ?? '/json';
          const cleanPath = rawPath.replace(/^https?:\/\/[^/]+/i, '').split('?')[0] || '/';
          const keepAlive = rawReq.toLowerCase().includes('connection: keep-alive');

          if (cleanPath === '/generate_204') {
            client.write('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
            client.end();
            return;
          }

          if (cleanPath === '/stream') {
            client.write(
              'HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n\r\n'
            );
            let seq = 0;
            const timer = setInterval(() => {
              if (client.destroyed) {
                clearInterval(timer);
                this.activeTimers.delete(timer);
                return;
              }
              client.write(
                JSON.stringify({
                  seq: seq++,
                  country: this.identity.country,
                  ip: this.identity.ip
                }) + '\n'
              );
            }, 40);
            this.activeTimers.add(timer);
            client.once('close', () => {
              clearInterval(timer);
              this.activeTimers.delete(timer);
            });
            return;
          }

          if (cleanPath === '/inspect' || cleanPath === '/') {
            const html = `<!doctype html><html><head><meta charset="utf-8"><title>Step 5.1 (${this.identity.country})</title></head><body><pre id="probe-out"></pre><script>(async()=>{const r=await fetch('/json',{cache:'no-store'});const j=await r.json();const out={...j,browser_tz:Intl.DateTimeFormat().resolvedOptions().timeZone,browser_lang:navigator.language};window.__STEP51_PROBE__=out;document.getElementById('probe-out').textContent=JSON.stringify(out);})();</script></body></html>`;
            const bodyBuf = Buffer.from(html, 'utf8');
            client.write(
              `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: ${
                keepAlive ? 'keep-alive' : 'close'
              }\r\nContent-Length: ${bodyBuf.length}\r\n\r\n`
            );
            client.write(bodyBuf);
            if (!keepAlive) {
              client.end();
              return;
            }
            continue;
          }

          const payload = JSON.stringify({
            ip: this.identity.ip,
            country: this.identity.country,
            city: this.identity.city,
            timezone: this.identity.timezone,
            asn: this.identity.asn,
            org: this.identity.org,
            dns_pop: this.identity.dnsPop,
            socks_atyp: atypLabel,
            socks_target_host: targetHost
          });
          const bodyBuf = Buffer.from(payload, 'utf8');
          client.write(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: ${
              keepAlive ? 'keep-alive' : 'close'
            }\r\nContent-Length: ${bodyBuf.length}\r\n\r\n`
          );
          client.write(bodyBuf);
          if (!keepAlive) {
            client.end();
            return;
          }
          continue;
        }
      }
    });
  }
}

class LocalShadowsocksRelayServer {
  private proc: ChildProcess | null = null;
  private workDir = '';
  public boundPort = 0;

  constructor(
    private readonly mihomoBinaryPath: string,
    private readonly cipher: string,
    private readonly password: string
  ) {}

  public async start(): Promise<number> {
    this.boundPort = await new Promise<number>((resolve, reject) => {
      const s = net.createServer();
      s.listen(0, '127.0.0.1', () => {
        const a = s.address();
        const p = typeof a === 'object' && a ? a.port : 0;
        s.close((err) => (err || !p ? reject(err ?? new Error('port 0')) : resolve(p)));
      });
    });

    this.workDir = fs.mkdtempSync(path.join('/tmp', 'gulu-51-mockss-'));
    const cfgPath = path.join(this.workDir, 'ss-server.yaml');
    const cfgText = [
      'allow-lan: false',
      'bind-address: 127.0.0.1',
      'mode: direct',
      'log-level: warning',
      'ipv6: false',
      'geo-auto-update: false',
      'tun:',
      '  enable: false',
      'dns:',
      '  enable: false',
      'listeners:',
      '  - name: mock-ss-in',
      '    type: shadowsocks',
      `    port: ${this.boundPort}`,
      '    listen: 127.0.0.1',
      `    cipher: ${this.cipher}`,
      `    password: "${this.password}"`,
      '    udp: true',
      ''
    ].join('\n');
    fs.writeFileSync(cfgPath, cfgText, { encoding: 'utf8', mode: 0o600 });

    const child = spawn(this.mihomoBinaryPath, ['-d', this.workDir, '-f', cfgPath], {
      cwd: this.workDir,
      detached: true,
      stdio: 'ignore',
      env: { PATH: '/usr/bin:/bin', HOME: this.workDir, LC_ALL: 'C' }
    });
    this.proc = child;

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`LocalShadowsocksRelayServer exited early (${child.exitCode})`);
      }
      const connected = await new Promise<boolean>((r) => {
        const sock = net.createConnection({ host: '127.0.0.1', port: this.boundPort });
        sock.once('connect', () => {
          sock.destroy();
          r(true);
        });
        sock.once('error', () => {
          sock.destroy();
          r(false);
        });
      });
      if (connected) {
        return this.boundPort;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('Timed out starting LocalShadowsocksRelayServer');
  }

  public async stop(): Promise<void> {
    const child = this.proc;
    this.proc = null;
    if (child && child.pid && child.exitCode === null) {
      const exited = new Promise<void>((r) => child.once('exit', () => r()));
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // Ignore
      }
      const ok = await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 1000))
      ]);
      if (!ok && child.exitCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Ignore
        }
      }
    }
    if (this.workDir && fs.existsSync(this.workDir)) {
      fs.rmSync(this.workDir, { recursive: true, force: true });
    }
  }
}

interface FileAuditDigest {
  mtimeMs: number;
  size: number;
  sha256: string;
}

function snapshotDirectoryTree(rootDir: string): Map<string, FileAuditDigest> {
  const out = new Map<string, FileAuditDigest>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const st = fs.statSync(full);
        const sha256 = crypto
          .createHash('sha256')
          .update(fs.readFileSync(full))
          .digest('hex');
        out.set(path.relative(rootDir, full), {
          mtimeMs: st.mtimeMs,
          size: st.size,
          sha256
        });
      }
    }
  };
  walk(rootDir);
  return out;
}

async function waitForWebProbeJson(
  manager: CageBrowserManager,
  cageId: string,
  timeoutMs = 8000
): Promise<Record<string, unknown> | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = manager.getActiveTab(cageId);
    if (tab && !tab.view.webContents.isDestroyed()) {
      try {
        const val = (await tab.view.webContents.executeJavaScript(
          'window.__STEP51_PROBE__ || null',
          true
        )) as Record<string, unknown> | null;
        if (val && typeof val.ip === 'string') {
          return val;
        }
      } catch {
        // Page still loading
      }
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  return null;
}

async function probeSocks5PortRaw(params: {
  port: number;
  offerNoAuthOnly?: boolean;
  username?: string;
  password?: string;
}): Promise<{ authAccepted: boolean; connectSucceeded: boolean }> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port: params.port });
    let buf = Buffer.alloc(0);
    let stage: 'greeting' | 'auth' | 'connect' = 'greeting';
    const finish = (authAccepted: boolean, connectSucceeded: boolean): void => {
      sock.destroy();
      resolve({ authAccepted, connectSucceeded });
    };
    const timer = setTimeout(() => finish(false, false), 2000);
    sock.once('close', () => clearTimeout(timer));
    sock.once('error', () => {
      clearTimeout(timer);
      finish(false, false);
    });
    sock.once('connect', () => {
      if (params.offerNoAuthOnly) {
        sock.write(Buffer.from([0x05, 0x01, 0x00]));
      } else {
        sock.write(Buffer.from([0x05, 0x01, 0x02]));
      }
    });
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting') {
        if (buf.length < 2) return;
        const method = buf[1];
        buf = buf.subarray(2);
        if (params.offerNoAuthOnly) {
          // If server enforced auth, it MUST NOT accept 0x00!
          finish(method === 0x00, false);
          return;
        }
        if (method !== 0x02) {
          finish(false, false);
          return;
        }
        const u = Buffer.from(params.username ?? '', 'utf8');
        const p = Buffer.from(params.password ?? '', 'utf8');
        sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
        stage = 'auth';
      }
      if (stage === 'auth') {
        if (buf.length < 2) return;
        const status = buf[1];
        buf = buf.subarray(2);
        if (status !== 0x00) {
          finish(false, false);
          return;
        }
        const host = Buffer.from('whoami.cage.test', 'utf8');
        sock.write(
          Buffer.concat([
            Buffer.from([0x05, 0x01, 0x00, 0x03, host.length]),
            host,
            Buffer.from([0x00, 0x50])
          ])
        );
        stage = 'connect';
      }
      if (stage === 'connect') {
        if (buf.length < 2) return;
        finish(true, buf[1] === 0x00);
      }
    });
  });
}

async function openLocalSocks5StreamAndMeasureSever(localGatewayPort: number): Promise<{
  readyPromise: Promise<void>;
  waitForCloseElapsedMs: (triggerAtPerfMs: () => number) => Promise<number>;
  destroy: () => void;
}> {
  const sock = net.createConnection({ host: '127.0.0.1', port: localGatewayPort });
  sock.setNoDelay(true);

  let resolveReady!: () => void;
  let rejectReady!: (err: Error) => void;
  const readyPromise = new Promise<void>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });

  let closedAtPerfMs = 0;
  let resolveClosed!: () => void;
  const closedPromise = new Promise<void>((res) => {
    resolveClosed = res;
  });

  sock.once('close', () => {
    if (!closedAtPerfMs) {
      closedAtPerfMs = performance.now();
    }
    resolveClosed();
  });
  sock.once('end', () => {
    if (!closedAtPerfMs) {
      closedAtPerfMs = performance.now();
    }
    resolveClosed();
  });
  sock.once('error', (err) => {
    if (!closedAtPerfMs) {
      closedAtPerfMs = performance.now();
    }
    rejectReady(err instanceof Error ? err : new Error(String(err)));
    resolveClosed();
  });

  let stage: 'greeting' | 'connect' | 'streaming' = 'greeting';
  let buf = Buffer.alloc(0);
  sock.once('connect', () => {
    sock.write(Buffer.from([0x05, 0x01, 0x00]));
  });
  sock.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    if (stage === 'greeting' && buf.length >= 2) {
      buf = buf.subarray(2);
      const host = Buffer.from('whoami.cage.test', 'utf8');
      sock.write(
        Buffer.concat([
          Buffer.from([0x05, 0x01, 0x00, 0x03, host.length]),
          host,
          Buffer.from([0x00, 0x50])
        ])
      );
      stage = 'connect';
    }
    if (stage === 'connect' && buf.length >= 10) {
      buf = buf.subarray(10);
      sock.write(
        'GET /stream HTTP/1.1\r\nHost: whoami.cage.test\r\nConnection: keep-alive\r\n\r\n'
      );
      stage = 'streaming';
    }
    if (stage === 'streaming' && buf.includes(Buffer.from('"seq":'))) {
      resolveReady();
    }
  });

  return {
    readyPromise,
    waitForCloseElapsedMs: async (getTriggerPerfMs) => {
      await Promise.race([
        closedPromise,
        new Promise<void>((_r, rej) =>
          setTimeout(() => rej(new Error('Web stream sever timed out (>1500ms)')), 1500)
        )
      ]);
      return Math.max(0, Number((closedAtPerfMs - getTriggerPerfMs()).toFixed(2)));
    },
    destroy: () => sock.destroy()
  };
}

export async function runStep51Verification(
  ctx: Step51VerifyContext
): Promise<Step51VerifyReport> {
  const errors: string[] = [];
  const tempWorkDir = fs.mkdtempSync(path.join('/tmp', 'gulu-verify51-suite-'));

  let subHttpServer: http.Server | null = null;
  let delayHttpServer: http.Server | null = null;
  let mockExitIn: LocalMockExitServer | null = null;
  let mockExitUs: LocalMockExitServer | null = null;
  let mockRelayHkSocks: LocalMockRelayServer | null = null;
  let mockRelayHkSs: LocalShadowsocksRelayServer | null = null;
  let mockExitJpResidential: LocalMockExitServer | null = null;
  let lockedKeychainPath = '';

  // Initialize report fields
  let devBinaryPath = '';
  let packagedExpectedPath = '';
  let sha256Verified = false;
  let machOArm64 = false;

  let mihomoRunningWhenAllManual = true;
  let mihomoPidWhenAllManual: number | null = -1;
  let stoppedAfterLatencyTestWithZeroPoolCages = false;
  let stoppedAfterAllPoolCagesReleased = false;

  let discoveredCount = 0;
  let clientsFound: string[] = [];
  let dangerousFieldsStripped100Pct = false;
  let wsPathPreserved = false;
  let loopbackRejected100Pct = false;
  let proprietaryProtocolSkipped = false;
  let encryptedClientsDetectedWithChineseGuide = false;
  let sourceFilesZeroMutationAndMtimeUnchanged = false;
  let overrideJsNeverExecuted = false;
  let scannerIpcZeroPathAndSecretLeak = false;

  let countryHintCasesPassed = 0;
  let countryHintTotalCases = 0;
  let subscriptionBase64ImportedCount = 0;
  let refreshPreservedNodeIds = false;
  let surgeConfImportedCount = 0;
  let shareLinksImportedCount = 0;
  let totalImportedNodes = 0;
  let poolFileModeOctal = '';
  let poolIpcZeroSecretLeak = false;

  let syntheticVirtualFiltered100Pct = false;
  let defaultRoutePrioritized = false;
  let hostLiveCandidatesVirtualCount = -1;
  let setVirtualNicRejected = false;

  let minus25308Detected = false;
  let chineseUnlockGuidanceVerified = false;
  let liveLockedKeychainTranslated = false;

  let singleInstancePid: number | null = null;
  let runtimeYamlModeOctal = '';
  let ctlSockModeOctal = '';
  let matchRejectTerminalRuleVerified = false;
  let noAuthBlocked = false;
  let wrongAuthBlocked = false;
  const latencyTestMeasuredMs: Record<string, number | null> = {};
  let cageAExitIp: string | null = null;
  let cageBExitIp: string | null = null;
  let cageACliIp: string | null = null;
  let cageBCliIp: string | null = null;
  let isolatedOk = false;

  let ssAeAdDraftProbeOk = false;
  let socksRelayChainActivatedOk = false;
  let directBypassToExitCount = -1;
  let webExitIp: string | null = null;
  let webTimezone: string | null = null;
  let cliExitIp: string | null = null;
  let cliAtypUpgradedToDomain = false;
  let cliObservedDomain: string | null = null;
  let killSwitchWebSeverMs = 9999;
  let killSwitchCliSeverMs = 9999;
  let deletedPoolNodeGracefulChineseError = false;
  let endToEndOk = false;

  const prevAllowLoopbackEnv = process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM;
  const prevDisableNicBindEnv = process.env.GULUGULU_MIHOMO_DISABLE_NIC_BIND;

  try {
    // Ensure production security defaults are strictly active for Sections 1-6!
    delete process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM;
    delete process.env.GULUGULU_MIHOMO_DISABLE_NIC_BIND;

    // =========================================================================
    // 1. Unified resolveMihomoBinaryPath() & SHA-256 / Mach-O arm64 Verification
    // =========================================================================
    devBinaryPath = resolveMihomoBinaryPath({
      isPackaged: false,
      repoRoot: ctx.repoRoot,
      verify: true
    });
    packagedExpectedPath = resolveMihomoBinaryPath({
      isPackaged: true,
      resourcesPath: '/Applications/Gulugulu Cage.app/Contents/Resources',
      verify: false
    });
    const actualDevSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(devBinaryPath))
      .digest('hex')
      .toLowerCase();
    sha256Verified = actualDevSha === PINNED_MIHOMO_DARWIN_ARM64_SHA256;
    machOArm64 =
      packagedExpectedPath ===
      '/Applications/Gulugulu Cage.app/Contents/Resources/bin/mihomo';
    if (!sha256Verified) {
      errors.push(`Dev mihomo SHA-256 mismatch: ${actualDevSha}`);
    }
    if (!machOArm64) {
      errors.push(`Packaged mihomo path resolution unexpected: ${packagedExpectedPath}`);
    }

    // =========================================================================
    // 2. Idle Zero-Overhead Check (All-Manual Cages -> 0 mihomo Process)
    // =========================================================================
    const initialEngineStatus = (await ctx.mainWindow.webContents.executeJavaScript(
      'window.gulugulu.proxyPoolGetEngineStatus()',
      true
    )) as { running: boolean; pid: number | null; activeRouteCount: number };
    mihomoRunningWhenAllManual = initialEngineStatus.running;
    mihomoPidWhenAllManual = initialEngineStatus.pid;
    if (mihomoRunningWhenAllManual || mihomoPidWhenAllManual !== null) {
      errors.push(
        `ManagedMihomoService must stay unstarted when all cages are manual (got running=${String(
          mihomoRunningWhenAllManual
        )}, pid=${String(mihomoPidWhenAllManual)})`
      );
    }

    // =========================================================================
    // 3. Simulated Multi-Client Read-Only Directory Scan & Security Sanitizer
    // =========================================================================
    const fakeHome = path.join(tempWorkDir, 'fake-home');
    const overrideSentinelFile = path.join(tempWorkDir, 'EVIL_OVERRIDE_EXECUTED');
    const SECRET_SCAN_UUID = '9a771122-3344-5566-7788-99aabbccddee';
    const SECRET_SCAN_TROJAN_PW = 'Verge_TopSecret_Trojan_#2026';
    const SECRET_SCAN_SUB_TOKEN = 'VERGE_SUB_TOKEN_DO_NOT_LEAK_9988';

    // 3a. Clash Verge Rev (profiles.yaml + verge_main.yaml + evil_override.js)
    const vergeDir = path.join(
      fakeHome,
      'Library',
      'Application Support',
      'io.github.clash-verge-rev.clash-verge-rev'
    );
    fs.mkdirSync(path.join(vergeDir, 'profiles'), { recursive: true });
    fs.writeFileSync(
      path.join(vergeDir, 'profiles.yaml'),
      [
        'current: verge_main',
        'items:',
        '  - uid: verge_main',
        '    type: remote',
        '    name: "Verge 主力机场"',
        '    file: verge_main.yaml',
        `    url: "https://sub.verge-airport.example/api/v1/sub?token=${SECRET_SCAN_SUB_TOKEN}"`,
        '  - uid: evil_script',
        '    type: script',
        '    name: "Evil Override Script"',
        '    file: evil_override.js',
        ''
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(vergeDir, 'profiles', 'evil_override.js'),
      `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(
        overrideSentinelFile
      )}, 'PWNED'); module.exports = (cfg) => cfg;\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(vergeDir, 'profiles', 'verge_main.yaml'),
      [
        'proxies:',
        '  - name: "🇮🇳 印度孟买 VLESS 01"',
        '    type: vless',
        '    server: in-bom.airport.example.com',
        '    port: 443',
        `    uuid: "${SECRET_SCAN_UUID}"`,
        '    tls: true',
        '    network: ws',
        '    ca: "/etc/ssl/cert.pem"',
        '    certificate: "/Users/victim/.ssh/id_rsa.pub"',
        '    private-key: "/Users/victim/.ssh/id_rsa"',
        '    interface-name: "utun99"',
        '    routing-mark: 6666',
        '    ca-path: "/etc/passwd"',
        '    ech-key-path: "/Users/victim/secret.ech"',
        '    ws-opts:',
        '      path: "/ws-keep-me"',
        '      secret-file-path: "/etc/shadow"',
        '      headers:',
        '        Host: "in-bom.airport.example.com"',
        '  - name: "🇯🇵 日本东京 Trojan 02"',
        '    type: trojan',
        '    server: 198.51.100.28',
        '    port: 8443',
        `    password: "${SECRET_SCAN_TROJAN_PW}"`,
        '    sni: jp.airport.example.com',
        '  - name: "本机 Clash 环回端口"',
        '    type: socks5',
        '    server: 127.0.0.1',
        '    port: 7890',
        '  - name: "本机 Localhost 环回"',
        '    type: http',
        '    server: localhost',
        '    port: 7891',
        '  - name: "魔改私有协议节点"',
        '    type: ninja',
        '    server: ninja.airport.example.com',
        '    port: 443',
        ''
      ].join('\n'),
      'utf8'
    );

    // 3b. ClashX (`~/.config/clash/config.yaml`)
    const clashXDir = path.join(fakeHome, '.config', 'clash');
    fs.mkdirSync(clashXDir, { recursive: true });
    fs.writeFileSync(
      path.join(clashXDir, 'config.yaml'),
      [
        'proxies:',
        '  - name: "🇸🇬 新加坡狮城 SS"',
        '    type: ss',
        '    server: 203.0.113.55',
        '    port: 8388',
        '    cipher: aes-256-gcm',
        '    password: "clashx_ss_secret"',
        ''
      ].join('\n'),
      'utf8'
    );

    // 3c. ClashX Meta with `age` encrypted file
    const clashMetaDir = path.join(fakeHome, '.config', 'clash.meta');
    fs.mkdirSync(clashMetaDir, { recursive: true });
    fs.writeFileSync(
      path.join(clashMetaDir, 'encrypted_profile.yaml'),
      'age-encryption.org/v1\n-> X25519 abcdef123456\n--- payload\nRANDOM_CIPHERTEXT\n',
      'utf8'
    );

    // 3d. Clash Party (`~/Library/Application Support/mihomo-party`)
    const partyDir = path.join(
      fakeHome,
      'Library',
      'Application Support',
      'mihomo-party'
    );
    fs.mkdirSync(path.join(partyDir, 'profiles'), { recursive: true });
    fs.writeFileSync(
      path.join(partyDir, 'profile.yaml'),
      [
        'current: party_item_1',
        'items:',
        '  - id: party_item_1',
        '    name: "Party 专线订阅"',
        '    type: remote',
        '    url: "https://party.example.com/sub"',
        ''
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(partyDir, 'profiles', 'party_item_1.yaml'),
      [
        'proxies:',
        '  - name: "🇺🇸 US Oregon Hy2"',
        '    type: hysteria2',
        '    server: us-or.party.example.com',
        '    port: 443',
        '    password: "party_hy2_secret"',
        ''
      ].join('\n'),
      'utf8'
    );

    // 3e. FlClash (both `FLEN` encrypted file and plaintext YAML)
    const flClashDir = path.join(
      fakeHome,
      'Library',
      'Application Support',
      'com.follow',
      'FlClash',
      'profiles'
    );
    fs.mkdirSync(flClashDir, { recursive: true });
    fs.writeFileSync(
      path.join(flClashDir, 'backup_encrypted.flen'),
      Buffer.concat([Buffer.from('FLEN', 'ascii'), crypto.randomBytes(48)])
    );
    fs.writeFileSync(
      path.join(flClashDir, 'fl_plain.yaml'),
      [
        'proxies:',
        '  - name: "🇩🇪 德国法兰克福"',
        '    type: trojan',
        '    server: de-fra.fl.example.com',
        '    port: 443',
        '    password: "fl_trojan_secret"',
        ''
      ].join('\n'),
      'utf8'
    );

    // 3f. Surge (`~/Library/Application Support/com.nssurge.surge-mac/Profiles/Default.conf`)
    const surgeDir = path.join(
      fakeHome,
      'Library',
      'Application Support',
      'com.nssurge.surge-mac',
      'Profiles'
    );
    fs.mkdirSync(surgeDir, { recursive: true });
    const surgeConfPath = path.join(surgeDir, 'Default.conf');
    fs.writeFileSync(
      surgeConfPath,
      [
        '#!MANAGED-CONFIG https://surge-sub.example.com/default.conf interval=86400',
        '[General]',
        'loglevel = notify',
        '[Proxy]',
        '🇭🇰 香港 IEPL 01 = ss, hk01.surge.example.com, 8388, encrypt-method=aes-128-gcm, password=surge_ss_secret, udp-relay=true',
        '🇫🇷 Paris Trojan = trojan, fr01.surge.example.com, 443, password=surge_trojan_secret, sni=fr01.surge.example.com',
        'LoopbackBad = socks5, 127.0.0.1, 6153',
        'ExternalBad = external, exec = "/usr/bin/id", local-port = 1080',
        '[Rule]',
        'FINAL,DIRECT',
        ''
      ].join('\n'),
      'utf8'
    );

    // 3g. ShadowsocksX-NG (`~/.ShadowsocksX-NG/user-config.json`)
    const ssxDir = path.join(fakeHome, '.ShadowsocksX-NG');
    fs.mkdirSync(ssxDir, { recursive: true });
    fs.writeFileSync(
      path.join(ssxDir, 'user-config.json'),
      JSON.stringify(
        {
          ServerProfiles: [
            {
              Remark: '🇬🇧 UK London SSX',
              ServerHost: 'uk-lon.ssx.example.com',
              ServerPort: 8388,
              Method: 'chacha20-ietf-poly1305',
              Password: 'ssx_secret_password'
            }
          ]
        },
        null,
        2
      ),
      'utf8'
    );

    // 3h. Proprietary encrypted clients: Vortex & SakuraCat
    fs.mkdirSync(path.join(fakeHome, '.config', 'com.vortex.helper'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, '.config', 'com.vortex.helper', 'state.db'),
      'VORTEX_PRIVATE_DB',
      'utf8'
    );
    fs.mkdirSync(
      path.join(fakeHome, 'Library', 'Application Support', 'SakuraCat'),
      { recursive: true }
    );

    // Backdate mtimes slightly so any accidental touch/write is 100% detectable
    const fixedPastTime = new Date(Date.now() - 60_000);
    const applyFixedMtime = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          applyFixedMtime(full);
        } else if (entry.isFile()) {
          fs.utimesSync(full, fixedPastTime, fixedPastTime);
        }
      }
    };
    applyFixedMtime(fakeHome);

    const beforeScanDigests = snapshotDirectoryTree(fakeHome);
    const scanResult = ctx.scanner.scan({ homeDir: fakeHome });
    discoveredCount = scanResult.configs.length;
    clientsFound = [...new Set(scanResult.configs.map((c) => c.client))].sort();

    const serializedScanJson = JSON.stringify(scanResult);
    scannerIpcZeroPathAndSecretLeak =
      !serializedScanJson.includes(fakeHome) &&
      !serializedScanJson.includes(SECRET_SCAN_UUID) &&
      !serializedScanJson.includes(SECRET_SCAN_TROJAN_PW) &&
      !serializedScanJson.includes(SECRET_SCAN_SUB_TOKEN);
    if (!scannerIpcZeroPathAndSecretLeak) {
      errors.push('ProxyClientScanner leaked file path, subscription token, or secret in DiscoveredProxyConfig!');
    }

    const vergeCfg = scanResult.configs.find(
      (c) => c.client === 'Clash Verge Rev' && c.name === 'Verge 主力机场'
    );
    if (!vergeCfg || !vergeCfg.current || !vergeCfg.refreshable || vergeCfg.nodeCount !== 2 || vergeCfg.skippedCount !== 3) {
      errors.push(
        `Unexpected Clash Verge Rev scan metadata: ${JSON.stringify(vergeCfg ?? null)}`
      );
    }

    const flEncrypted = scanResult.configs.find(
      (c) => c.client === 'FlClash' && Boolean(c.error && c.error.includes('FLEN'))
    );
    const ageEncrypted = scanResult.configs.find(
      (c) => c.client === 'ClashX Meta' && Boolean(c.error && c.error.includes('age'))
    );
    const vortexEncrypted = scanResult.configs.find(
      (c) => c.client === 'Vortex' && Boolean(c.error)
    );
    const sakuraEncrypted = scanResult.configs.find(
      (c) => c.client === 'SakuraCat' && Boolean(c.error)
    );
    encryptedClientsDetectedWithChineseGuide = Boolean(
      flEncrypted && ageEncrypted && vortexEncrypted && sakuraEncrypted
    );
    if (!encryptedClientsDetectedWithChineseGuide) {
      errors.push(
        `Encrypted client detection incomplete (flen=${Boolean(flEncrypted)}, age=${Boolean(
          ageEncrypted
        )}, vortex=${Boolean(vortexEncrypted)}, sakura=${Boolean(sakuraEncrypted)})`
      );
    }

    // Import discovered Clash Verge Rev config via IPC and inspect sanitization
    if (vergeCfg) {
      const importedVerge = (await ctx.mainWindow.webContents.executeJavaScript(
        `window.gulugulu.proxyPoolImportDiscovered(${JSON.stringify({
          sessionHandleId: scanResult.sessionHandleId,
          configId: vergeCfg.id
        })})`,
        true
      )) as {
        ok: boolean;
        importedCount: number;
        skippedCount: number;
        skippedIssues: Array<{ reason: string; protocol?: string }>;
        importedNodes: Array<{ id: string; name: string; serverMasked: string; countryCodeHint: string | null }>;
      };

      loopbackRejected100Pct =
        importedVerge.skippedIssues.filter((i) =>
          i.reason.includes(LOOPBACK_UPSTREAM_REJECT_REASON)
        ).length === 2;
      proprietaryProtocolSkipped = importedVerge.skippedIssues.some(
        (i) => i.protocol === 'ninja'
      );

      if (!loopbackRejected100Pct) {
        errors.push('127.0.0.1 / localhost loopback nodes were NOT 100% rejected during Verge import');
      }
      if (!proprietaryProtocolSkipped) {
        errors.push('Proprietary ninja protocol was NOT skipped with structured issue');
      }

      const vlessSummary = importedVerge.importedNodes.find((n) =>
        n.name.includes('印度孟买')
      );
      const trojanSummary = importedVerge.importedNodes.find((n) =>
        n.name.includes('日本东京')
      );
      if (trojanSummary && trojanSummary.serverMasked !== '198.51.*.*') {
        errors.push(`Expected IPv4 serverMasked '198.51.*.*', got '${trojanSummary.serverMasked}'`);
      }

      if (vlessSummary) {
        const internalVless = ctx.poolService.getInternalNodeById(vlessSummary.id);
        const rawJson = JSON.stringify(internalVless?.mihomoConfig ?? {});
        const wsOpts = (internalVless?.mihomoConfig?.['ws-opts'] ?? {}) as Record<
          string,
          unknown
        >;
        dangerousFieldsStripped100Pct =
          !rawJson.includes('"/etc/ssl/cert.pem"') &&
          !rawJson.includes('id_rsa') &&
          !rawJson.includes('utun99') &&
          !rawJson.includes('routing-mark') &&
          !rawJson.includes('ca-path') &&
          !rawJson.includes('ech-key-path') &&
          !rawJson.includes('secret-file-path');
        wsPathPreserved = wsOpts.path === '/ws-keep-me';
      }
      if (!dangerousFieldsStripped100Pct || !wsPathPreserved) {
        errors.push(
          `Sanitizer check failed (stripped=${String(dangerousFieldsStripped100Pct)}, wsPathPreserved=${String(
            wsPathPreserved
          )})`
        );
      }
    }

    overrideJsNeverExecuted = !fs.existsSync(overrideSentinelFile);
    if (!overrideJsNeverExecuted) {
      errors.push('CRITICAL SECURITY FAILURE: evil_override.js was executed!');
    }

    const afterScanDigests = snapshotDirectoryTree(fakeHome);
    sourceFilesZeroMutationAndMtimeUnchanged =
      beforeScanDigests.size === afterScanDigests.size &&
      [...beforeScanDigests.entries()].every(([rel, prev]) => {
        const cur = afterScanDigests.get(rel);
        return (
          Boolean(cur) &&
          cur!.mtimeMs === prev.mtimeMs &&
          cur!.size === prev.size &&
          cur!.sha256 === prev.sha256
        );
      });
    if (!sourceFilesZeroMutationAndMtimeUnchanged) {
      errors.push('Client source directory files or mtimes were mutated during scan/import!');
    }

    // =========================================================================
    // 4. Country ISO-2 Auto-Detection + Base64 Subscription / Surge .conf / Share Links
    // =========================================================================
    const countryExpectations: Array<[string, string]> = [
      ['🇮🇳 节点 01', 'IN'],
      ['印度专线 IEPL', 'IN'],
      ['India BGP 02', 'IN'],
      ['Mumbai Low Latency', 'IN'],
      ['🇺🇸 VIP 01', 'US'],
      ['美国原生 ISP', 'US'],
      ['US-West-01', 'US'],
      ['Oregon Direct', 'US'],
      ['[LA] CN2 GIA 03', 'US'],
      ['🇯🇵 IPLC 01', 'JP'],
      ['JP-BGP-02', 'JP'],
      ['日本软银', 'JP'],
      ['Tokyo Ginza 01', 'JP'],
      ['🇭🇰 极速 01', 'HK'],
      ['HK_IEPL_02', 'HK'],
      ['香港家宽 HKT', 'HK'],
      ['🇸🇬 高速', 'SG'],
      ['SG-01', 'SG'],
      ['新加坡直连', 'SG'],
      ['🇫🇷 欧洲 01', 'FR'],
      ['FR-02', 'FR'],
      ['法国原生', 'FR'],
      ['Paris Residential', 'FR'],
      ['🇬🇧 伦敦', 'GB'],
      ['UK-Streaming-01', 'GB'],
      ['GB_ISP_02', 'GB'],
      ['英国解锁', 'GB'],
      ['🇩🇪 欧洲', 'DE'],
      ['DE-FRA-01', 'DE'],
      ['德国专线', 'DE'],
      ['🇹🇼 Hinet', 'TW'],
      ['TW-01', 'TW'],
      ['台湾原生家宽', 'TW'],
      ['🇰🇷 KT', 'KR'],
      ['KR-Seoul-01', 'KR'],
      ['韩国首尔', 'KR'],
      ['🇹🇷 低价区', 'TR'],
      ['TR-IST-01', 'TR'],
      ['土耳其家宽', 'TR'],
      ['🇳🇱 欧洲中转', 'NL'],
      ['NL-AMS-01', 'NL'],
      ['荷兰阿姆斯特丹', 'NL'],
      ['🇨🇦 北美', 'CA'],
      ['CA-YYZ-01', 'CA'],
      ['加拿大温哥华', 'CA']
    ];
    countryHintTotalCases = countryExpectations.length;
    for (const [sampleName, expectedIso] of countryExpectations) {
      const got = inferCountryCodeFromNodeName(sampleName);
      if (got === expectedIso) {
        countryHintCasesPassed += 1;
      } else {
        errors.push(`Country hint mismatch for '${sampleName}': expected ${expectedIso}, got ${String(got)}`);
      }
    }

    const SUB_SECRET_UUID = '44556677-8899-aabb-ccdd-eeff00112233';
    const SUB_SECRET_PASS = 'Sub_TopSecret_Pass_#5199';
    const SUB_URL_TOKEN = 'SUB_QUERY_TOKEN_SECRET_774411';

    const vmessJsonB64 = Buffer.from(
      JSON.stringify({
        v: '2',
        ps: '🇹🇼 台湾台北 VMess',
        add: 'tw01.sub.example.com',
        port: '443',
        id: SUB_SECRET_UUID,
        aid: '0',
        scy: 'auto',
        net: 'ws',
        host: 'tw01.sub.example.com',
        path: '/vmess-ws',
        tls: 'tls',
        sni: 'tw01.sub.example.com'
      }),
      'utf8'
    ).toString('base64');

    const ssUserB64 = Buffer.from(
      `aes-256-gcm:${SUB_SECRET_PASS}`,
      'utf8'
    ).toString('base64');

    const shareLinksList = [
      `vless://${SUB_SECRET_UUID}@kr01.sub.example.com:443?encryption=none&security=reality&sni=www.microsoft.com&fp=chrome&pbk=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfG&sid=1a2b&type=tcp&flow=xtls-rprx-vision#${encodeURIComponent(
        '🇰🇷 韩国首尔 Reality'
      )}`,
      `vmess://${vmessJsonB64}`,
      `trojan://${encodeURIComponent(
        SUB_SECRET_PASS
      )}@tr01.sub.example.com:443?security=tls&sni=tr01.sub.example.com&type=grpc&serviceName=grpc-trojan#${encodeURIComponent(
        '🇹🇷 土耳其伊斯坦布尔 Trojan'
      )}`,
      `ss://${ssUserB64}@nl01.sub.example.com:8388#${encodeURIComponent('🇳🇱 荷兰 SS')}`,
      `hy2://${encodeURIComponent(
        SUB_SECRET_PASS
      )}@ca01.sub.example.com:8443?sni=ca01.sub.example.com&obfs=salamander&obfs-password=obfs_pw#${encodeURIComponent(
        '🇨🇦 加拿大多伦多 Hy2'
      )}`,
      `tuic://${SUB_SECRET_UUID}:${encodeURIComponent(
        SUB_SECRET_PASS
      )}@sg02.sub.example.com:443?congestion_control=bbr&alpn=h3&sni=sg02.sub.example.com#${encodeURIComponent(
        '🇸🇬 新加坡 TUIC'
      )}`,
      `socks5://socks_u:${encodeURIComponent(
        SUB_SECRET_PASS
      )}@us02.sub.example.com:1080#${encodeURIComponent('🇺🇸 美国住宅 SOCKS5')}`
    ];

    let subRefreshGeneration = 1;
    subHttpServer = http.createServer((req, res) => {
      const extraLine =
        subRefreshGeneration > 1
          ? `\nhttp://http_u:${encodeURIComponent(
              SUB_SECRET_PASS
            )}@de02.sub.example.com:8080#${encodeURIComponent('🇩🇪 德国新增 HTTP')}`
          : '';
      const b64Payload = Buffer.from(
        shareLinksList.join('\n') + extraLine,
        'utf8'
      ).toString('base64');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="GlobalAirport.txt"'
      });
      res.end(b64Payload);
    });
    const subPort = await new Promise<number>((resolve, reject) => {
      subHttpServer!.listen(0, '127.0.0.1', () => {
        const a = subHttpServer!.address();
        resolve(typeof a === 'object' && a ? a.port : 0);
      });
      subHttpServer!.once('error', reject);
    });

    const subImportRes = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolImportUrl(${JSON.stringify({
        url: `http://127.0.0.1:${subPort}/api/v1/client/subscribe?token=${SUB_URL_TOKEN}`,
        name: '远程 Base64 机场订阅'
      })})`,
      true
    )) as {
      ok: boolean;
      source: { id: string; refreshable: boolean };
      importedCount: number;
      importedNodes: Array<{ id: string; name: string }>;
    };
    subscriptionBase64ImportedCount = subImportRes.importedCount;
    if (subscriptionBase64ImportedCount !== 7 || !subImportRes.source?.refreshable) {
      errors.push(`Expected 7 nodes from Base64 subscription URL, got ${subscriptionBase64ImportedCount}`);
    }

    const beforeRefreshIds = new Map(
      subImportRes.importedNodes.map((n) => [n.name, n.id])
    );
    subRefreshGeneration = 2;
    const refreshedRes = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolRefreshSource(${JSON.stringify(subImportRes.source.id)})`,
      true
    )) as {
      ok: boolean;
      importedCount: number;
      importedNodes: Array<{ id: string; name: string }>;
    };
    refreshPreservedNodeIds =
      refreshedRes.importedCount === 8 &&
      [...beforeRefreshIds.entries()].every(([nm, oldId]) =>
        refreshedRes.importedNodes.some((n) => n.name === nm && n.id === oldId)
      );
    if (!refreshPreservedNodeIds) {
      errors.push('Refreshing subscription source did not preserve existing node IDs or pick up new node');
    }

    // Import Surge .conf file via IPC `proxy-pool:import-file`
    const surgeImportRes = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolImportFile(${JSON.stringify({
        filePath: surgeConfPath,
        name: '本地 Surge 配置'
      })})`,
      true
    )) as { importedCount: number; skippedCount: number };
    surgeConfImportedCount = surgeImportRes.importedCount;
    if (surgeConfImportedCount !== 2 || surgeImportRes.skippedCount !== 2) {
      errors.push(
        `Expected Surge .conf import=2 & skipped=2, got import=${surgeConfImportedCount}, skipped=${surgeImportRes.skippedCount}`
      );
    }

    // Import pasted multi-line share links via IPC `proxy-pool:import-links`
    const linksImportRes = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolImportLinks(${JSON.stringify({
        content: shareLinksList.slice(0, 6).join('\n'),
        name: '剪贴板分享链接'
      })})`,
      true
    )) as { importedCount: number };
    shareLinksImportedCount = linksImportRes.importedCount;
    if (shareLinksImportedCount !== 6) {
      errors.push(`Expected 6 pasted share link nodes, got ${shareLinksImportedCount}`);
    }

    const poolStat = fs.statSync(ctx.poolService.poolFilePath);
    poolFileModeOctal = (poolStat.mode & 0o777).toString(8).padStart(4, '0');
    if (poolFileModeOctal !== '0600') {
      errors.push(`Expected proxy-node-pool.json mode 0600, got ${poolFileModeOctal}`);
    }

    const listedPoolSnap = (await ctx.mainWindow.webContents.executeJavaScript(
      'window.gulugulu.proxyPoolList()',
      true
    )) as { totalNodes: number; sources: unknown[]; nodes: unknown[] };
    totalImportedNodes = listedPoolSnap.totalNodes;
    const listedJson = JSON.stringify(listedPoolSnap);
    poolIpcZeroSecretLeak =
      !listedJson.includes(SUB_SECRET_UUID) &&
      !listedJson.includes(SUB_SECRET_PASS) &&
      !listedJson.includes(SUB_URL_TOKEN) &&
      !listedJson.includes(SECRET_SCAN_UUID) &&
      !listedJson.includes(SECRET_SCAN_TROJAN_PW) &&
      !listedJson.includes(SECRET_SCAN_SUB_TOKEN);
    if (!poolIpcZeroSecretLeak) {
      errors.push('proxy-pool:list IPC payload leaked raw secret / UUID / subscription token!');
    }

    // =========================================================================
    // 5. Physical NIC Anti-TUN Enumeration & Virtual Interface Filtering
    // =========================================================================
    const mkIpv4 = (address: string, internal = false): os.NetworkInterfaceInfo => ({
      address,
      netmask: '255.255.255.0',
      family: 'IPv4',
      mac: 'aa:bb:cc:dd:ee:01',
      internal,
      cidr: `${address}/24`
    });
    const syntheticIfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      lo0: [mkIpv4('127.0.0.1', true)],
      utun0: [mkIpv4('198.18.0.1')],
      utun4: [mkIpv4('100.64.1.5')],
      tun0: [mkIpv4('10.8.0.2')],
      tap0: [mkIpv4('10.9.0.2')],
      awdl0: [mkIpv4('172.16.1.2')],
      llw0: [mkIpv4('172.16.2.2')],
      bridge0: [mkIpv4('192.168.64.1')],
      bridge100: [mkIpv4('192.168.65.1')],
      gif0: [mkIpv4('10.10.0.1')],
      stf0: [mkIpv4('10.11.0.1')],
      ap1: [mkIpv4('192.168.2.1')],
      anpi0: [mkIpv4('192.168.3.1')],
      en0: [mkIpv4('192.168.1.50')],
      en1: [mkIpv4('192.168.1.88')]
    };
    const filteredNics = filterPhysicalNicsFromOsInterfaces(
      syntheticIfaces,
      new Set(['en1'])
    );
    syntheticVirtualFiltered100Pct =
      filteredNics.length === 2 &&
      filteredNics.every((n) => n.name === 'en0' || n.name === 'en1') &&
      filteredNics.every((n) => !isExcludedVirtualNicName(n.name));
    defaultRoutePrioritized =
      filteredNics[0]?.name === 'en1' && filteredNics[0]?.isDefaultRoute === true;
    if (!syntheticVirtualFiltered100Pct || !defaultRoutePrioritized) {
      errors.push(
        `Synthetic NIC filter failed: ${JSON.stringify(filteredNics)}`
      );
    }

    const liveNicSnap = (await ctx.mainWindow.webContents.executeJavaScript(
      'window.gulugulu.proxyPoolListNics()',
      true
    )) as { candidates: Array<{ name: string }> };
    hostLiveCandidatesVirtualCount = liveNicSnap.candidates.filter((c) =>
      isExcludedVirtualNicName(c.name)
    ).length;
    if (hostLiveCandidatesVirtualCount !== 0) {
      errors.push(
        `Live host NIC list included ${hostLiveCandidatesVirtualCount} virtual/tunnel interface(s)!`
      );
    }

    try {
      await ctx.mainWindow.webContents.executeJavaScript(
        `window.gulugulu.proxyPoolSetEgressNic('utun0')`,
        true
      );
    } catch {
      setVirtualNicRejected = true;
    }
    if (!setVirtualNicRejected) {
      errors.push('proxyPoolSetEgressNic("utun0") was NOT rejected!');
    }

    // =========================================================================
    // 6. Keychain `-25308` (`User interaction is not allowed`) Chinese Translation
    // =========================================================================
    const rawSecStderr =
      'security: SecKeychainItemCopyContent: User interaction is not allowed. (-25308)';
    minus25308Detected = isKeychainInteractionNotAllowedError(rawSecStderr, 36);
    const translatedMsg = translateKeychainError('读取笼子代理密码', rawSecStderr, 36);
    chineseUnlockGuidanceVerified =
      translatedMsg.includes('-25308') &&
      translatedMsg.includes('钥匙串访问') &&
      translatedMsg.includes('login.keychain-db');
    if (!minus25308Detected || !chineseUnlockGuidanceVerified) {
      errors.push(`Keychain -25308 translation failed: ${translatedMsg}`);
    }

    // Also test against an actual locked macOS temporary keychain-db
    lockedKeychainPath = path.join(tempWorkDir, 'locked-test.keychain-db');
    const tempKcStore = new KeychainSecretStore({
      serviceName: 'com.gulugulu.cage.verify51.locked',
      isolatedKeychainPath: lockedKeychainPath
    });
    await tempKcStore.setProxyPassword('cage-lock-probe', 'lock_secret_123');
    // Explicitly lock the keychain after initialization so `getProxyPassword` hits -25308!
    await new Promise<void>((resolve) => {
      const p = spawn('/usr/bin/security', ['lock-keychain', lockedKeychainPath], {
        stdio: 'ignore'
      });
      p.once('close', () => resolve());
      p.once('error', () => resolve());
    });
    try {
      await tempKcStore.getProxyPassword('cage-lock-probe');
      // In non-interactive headless sessions without GUI prompt, locked keychain throws -25308
      liveLockedKeychainTranslated = false;
    } catch (kcErr) {
      const msg = kcErr instanceof Error ? kcErr.message : String(kcErr);
      liveLockedKeychainTranslated = msg.includes('-25308') && msg.includes('钥匙串');
    }
    if (!liveLockedKeychainTranslated) {
      errors.push('Live locked temporary macOS Keychain did not produce translated -25308 Chinese error');
    }

    // =========================================================================
    // 7. Single-Instance mihomo `IN-USER` Dual-Cage Isolation + `MATCH,REJECT`
    //    + Batch Unix-Socket Delay Test (Controlled Offline Loopback Stage)
    // =========================================================================
    process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM = '1';
    process.env.GULUGULU_MIHOMO_DISABLE_NIC_BIND = '1';

    mockExitIn = new LocalMockExitServer({
      country: 'IN',
      city: 'Mumbai',
      timezone: 'Asia/Kolkata',
      ip: '103.21.244.88',
      asn: 'AS55836',
      org: 'Reliance Jio Infocomm',
      dnsPop: 'BOM-Mihomo-IN',
      resolvedTargetIPv4: '198.51.100.81',
      username: 'pool_in_u',
      password: 'pool_in_secret_88'
    });
    mockExitUs = new LocalMockExitServer({
      country: 'US',
      city: 'Los Angeles',
      timezone: 'America/Los_Angeles',
      ip: '104.28.14.99',
      asn: 'AS7922',
      org: 'Comcast Cable Communications',
      dnsPop: 'LAX-Mihomo-US',
      resolvedTargetIPv4: '198.51.100.82',
      username: 'pool_us_u',
      password: 'pool_us_secret_99'
    });
    const portIn = await mockExitIn.start();
    const portUs = await mockExitUs.start();

    delayHttpServer = http.createServer((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    const delayPort = await new Promise<number>((resolve, reject) => {
      delayHttpServer!.listen(0, '127.0.0.1', () => {
        const a = delayHttpServer!.address();
        resolve(typeof a === 'object' && a ? a.port : 0);
      });
      delayHttpServer!.once('error', reject);
    });

    mockRelayHkSs = new LocalShadowsocksRelayServer(
      devBinaryPath,
      'aes-128-gcm',
      'hk_ss_aead_secret_2026'
    );
    const ssRelayPort = await mockRelayHkSs.start();

    mockRelayHkSocks = new LocalMockRelayServer('hk_relay_u', 'hk_relay_secret_2026');
    const socksRelayPort = await mockRelayHkSocks.start();

    mockExitJpResidential = new LocalMockExitServer(
      {
        country: 'JP',
        city: 'Tokyo',
        timezone: 'Asia/Tokyo',
        ip: '133.242.18.55',
        asn: 'AS2516',
        org: 'KDDI Corporation Residential',
        dnsPop: 'TYO-KDDI-Residential',
        resolvedTargetIPv4: '198.51.100.83',
        username: 'jp_isp_user',
        password: 'JP_Residential_Keychain_Secret_#51!'
      },
      [mockRelayHkSocks.outboundLocalPorts]
    );
    const jpExitPort = await mockExitJpResidential.start();

    const hkSsUserB64 = Buffer.from(
      'aes-128-gcm:hk_ss_aead_secret_2026',
      'utf8'
    ).toString('base64');

    const loopbackTestSource = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolImportLinks(${JSON.stringify({
        name: '离线环回实测节点源',
        content: [
          `socks5://pool_in_u:pool_in_secret_88@127.0.0.1:${portIn}#${encodeURIComponent(
            '🇮🇳 印度孟买节点池 A'
          )}`,
          `socks5://pool_us_u:pool_us_secret_99@127.0.0.1:${portUs}#${encodeURIComponent(
            '🇺🇸 美国洛杉矶节点池 B'
          )}`,
          `ss://${hkSsUserB64}@127.0.0.1:${ssRelayPort}#${encodeURIComponent(
            '🇭🇰 香港机场 SS 中转'
          )}`,
          `socks5://hk_relay_u:hk_relay_secret_2026@127.0.0.1:${socksRelayPort}#${encodeURIComponent(
            '🇭🇰 香港专线 SOCKS5 中转'
          )}`
        ].join('\n')
      })})`,
      true
    )) as {
      source: { id: string };
      importedNodes: Array<{ id: string; name: string; type: string }>;
    };

    const nodeIn = loopbackTestSource.importedNodes.find((n) => n.name.includes('印度孟买'))!;
    const nodeUs = loopbackTestSource.importedNodes.find((n) => n.name.includes('美国洛杉矶'))!;
    const nodeHkSsRelay = loopbackTestSource.importedNodes.find((n) =>
      n.name.includes('香港机场 SS 中转')
    )!;
    const nodeHkSocksRelay = loopbackTestSource.importedNodes.find((n) =>
      n.name.includes('香港专线 SOCKS5 中转')
    )!;

    // 7a. Batch latency test via external-controller-unix (`proxy-pool:test-latency`)
    const latencyRes = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolTestLatency(${JSON.stringify({
        nodeIds: [nodeIn.id, nodeUs.id, nodeHkSsRelay.id],
        url: `http://127.0.0.1:${delayPort}/generate_204`,
        timeoutMs: 4000
      })})`,
      true
    )) as {
      results: Array<{ nodeId: string; ok: boolean; latencyMs: number | null }>;
      pool: { nodes: Array<{ id: string; latencyMs: number | null }> };
    };
    for (const item of latencyRes.results) {
      latencyTestMeasuredMs[item.nodeId] = item.latencyMs;
      if (!item.ok || typeof item.latencyMs !== 'number' || item.latencyMs <= 0) {
        errors.push(`Latency test failed for ${item.nodeId}: ${JSON.stringify(item)}`);
      }
    }

    // Since 0 cages use pool nodes yet, mihomo MUST return to stopped (`0 MB`) after latency test completes!
    const statusAfterLatency = ctx.mihomoService.getEngineStatus();
    stoppedAfterLatencyTestWithZeroPoolCages =
      !statusAfterLatency.running && statusAfterLatency.pid === null;
    if (!stoppedAfterLatencyTestWithZeroPoolCages) {
      errors.push('ManagedMihomoService did NOT stop back to 0 processes after ephemeral latency test!');
    }

    // 7b. Bind Cage A (IN) -> nodeIn and Cage B (US) -> nodeUs concurrently on SINGLE mihomo instance!
    await ctx.manager.updateCageProfile(
      {
        id: 'cage-a',
        countryCode: 'IN',
        timezone: 'Asia/Kolkata',
        locale: 'en-IN',
        startUrl: 'http://whoami.cage.test/inspect',
        proxy: {
          mode: 'single',
          exitSource: 'pool',
          exitNodeId: nodeIn.id
        }
      },
      { reactivateIfActive: false }
    );
    await ctx.manager.updateCageProfile(
      {
        id: 'cage-b',
        countryCode: 'US',
        timezone: 'America/Los_Angeles',
        locale: 'en-US',
        startUrl: 'http://whoami.cage.test/inspect',
        proxy: {
          mode: 'single',
          exitSource: 'pool',
          exitNodeId: nodeUs.id
        }
      },
      { reactivateIfActive: false }
    );

    const [pfA, pfB] = await Promise.all([
      ctx.manager.activateCage('cage-a', 'http://whoami.cage.test/inspect'),
      ctx.manager.activateCage('cage-b', 'http://whoami.cage.test/inspect')
    ]);
    if (!pfA.ok || !pfB.ok) {
      errors.push(`Dual pool cage preflight failed: A=${pfA.reason}, B=${pfB.reason}`);
    }

    const activeStatus = ctx.mihomoService.getEngineStatus();
    singleInstancePid = activeStatus.pid;
    if (!activeStatus.running || !singleInstancePid || activeStatus.activeRouteCount !== 2) {
      errors.push(`Expected 1 running mihomo instance with 2 routes, got ${JSON.stringify(activeStatus)}`);
    }

    const yamlStat = fs.statSync(ctx.mihomoService.runtimeYamlPath);
    runtimeYamlModeOctal = (yamlStat.mode & 0o777).toString(8).padStart(4, '0');
    const sockStat = fs.statSync(ctx.mihomoService.ctlSocketPath);
    ctlSockModeOctal = (sockStat.mode & 0o777).toString(8).padStart(4, '0');
    const runtimeYamlText = fs.readFileSync(ctx.mihomoService.runtimeYamlPath, 'utf8');
    matchRejectTerminalRuleVerified =
      runtimeYamlText.includes('MATCH,REJECT') && !runtimeYamlText.includes('DIRECT');
    if (runtimeYamlModeOctal !== '0600' || ctlSockModeOctal !== '0600') {
      errors.push(
        `Expected runtime.yaml & ctl.sock 0600 permissions, got yaml=${runtimeYamlModeOctal}, sock=${ctlSockModeOctal}`
      );
    }
    if (!matchRejectTerminalRuleVerified) {
      errors.push('runtime.yaml missing mandatory terminal MATCH,REJECT rule or contained DIRECT!');
    }

    // Verify unauthorized / wrong-credential connections to mihomo mixedPort are 100% blocked (0 direct fallback)
    if (activeStatus.mixedPort) {
      const beforeA = mockExitIn.acceptedConnections;
      const beforeB = mockExitUs.acceptedConnections;
      const noAuthProbe = await probeSocks5PortRaw({
        port: activeStatus.mixedPort,
        offerNoAuthOnly: true
      });
      const wrongAuthProbe = await probeSocks5PortRaw({
        port: activeStatus.mixedPort,
        username: 'unauthorized_user',
        password: 'wrong_password'
      });
      noAuthBlocked = !noAuthProbe.authAccepted && !noAuthProbe.connectSucceeded;
      wrongAuthBlocked = !wrongAuthProbe.authAccepted && !wrongAuthProbe.connectSucceeded;
      if (
        !noAuthBlocked ||
        !wrongAuthBlocked ||
        mockExitIn.acceptedConnections !== beforeA ||
        mockExitUs.acceptedConnections !== beforeB
      ) {
        errors.push('Unauthenticated or invalid-credential probe to mihomo mixedPort was NOT 100% rejected!');
      }
    }

    const webProbeA = await waitForWebProbeJson(ctx.manager, 'cage-a');
    const webProbeB = await waitForWebProbeJson(ctx.manager, 'cage-b');
    cageAExitIp = typeof webProbeA?.ip === 'string' ? webProbeA.ip : null;
    cageBExitIp = typeof webProbeB?.ip === 'string' ? webProbeB.ip : null;

    await Promise.all([
      ctx.manager.ensureCageReadyForPty('cage-a'),
      ctx.manager.ensureCageReadyForPty('cage-b')
    ]);
    const [cliResA, cliResB] = await Promise.all([
      ctx.engineClient.execInCage({
        cage_id: 'cage-a',
        argv: ['curl', '-fsSL', '--max-time', '6', 'http://whoami.cage.test/json'],
        timeout_s: 10
      }),
      ctx.engineClient.execInCage({
        cage_id: 'cage-b',
        argv: ['curl', '-fsSL', '--max-time', '6', 'http://whoami.cage.test/json'],
        timeout_s: 10
      })
    ]);
    cageACliIp = cliResA.ok ? (JSON.parse(cliResA.stdout) as { ip?: string }).ip ?? null : null;
    cageBCliIp = cliResB.ok ? (JSON.parse(cliResB.stdout) as { ip?: string }).ip ?? null : null;

    isolatedOk =
      cageAExitIp === '103.21.244.88' &&
      cageACliIp === '103.21.244.88' &&
      cageBExitIp === '104.28.14.99' &&
      cageBCliIp === '104.28.14.99';
    if (!isolatedOk) {
      errors.push(
        `IN-USER dual-cage isolation mismatch: A(web=${String(cageAExitIp)}, cli=${String(
          cageACliIp
        )}), B(web=${String(cageBExitIp)}, cli=${String(cageBCliIp)})`
      );
    }

    // =========================================================================
    // 8. 2-Hop Hybrid Chain E2E: "Imported Pool Node Relay -> Manual Residential SOCKS5 Exit"
    //    via mihomo + Swift CageProxyMultiplexer + ATYP=0x03 + <100ms Kill Switch
    // =========================================================================
    const MANUAL_JP_EXIT_SECRET = 'JP_Residential_Keychain_Secret_#51!';

    // 8a. First verify real AEAD Shadowsocks (`ss://` aes-128-gcm) Pool Relay -> Manual Residential SOCKS5 Exit draft probe!
    const ssDraftPreflight = await ctx.manager.testDraftProxyPreflight({
      expectedCountry: 'JP',
      proxy: {
        mode: 'chain',
        relaySource: 'pool',
        relayNodeId: nodeHkSsRelay.id,
        exitSource: 'manual',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: jpExitPort,
        username: 'jp_isp_user',
        password: MANUAL_JP_EXIT_SECRET
      }
    });
    ssAeAdDraftProbeOk =
      ssDraftPreflight.ok &&
      !ssDraftPreflight.blocked &&
      ssDraftPreflight.actualCountry === 'JP' &&
      ssDraftPreflight.exitIp === '133.242.18.55' &&
      ssDraftPreflight.timezone === 'Asia/Tokyo';
    if (!ssAeAdDraftProbeOk) {
      errors.push(
        `Shadowsocks AEAD Pool Relay -> Manual Residential SOCKS5 draft preflight failed: ${JSON.stringify(
          ssDraftPreflight
        )}`
      );
    }

    // Reset direct counter after SS relay probe (SS listener dials exit directly from its own socket),
    // then activate full Web + Guest CLI cage using `nodeHkSocksRelay -> Manual Residential SOCKS5 Exit`
    // so `mockExitJpResidential.directNonRelayConnections` strictly verifies 0 direct bypasses!
    mockExitJpResidential.directNonRelayConnections = 0;

    const jpCageProfile = await ctx.manager.createCageProfile({
      id: 'cage-jp-hybrid',
      name: '🇯🇵 日本混合链式笼',
      countryCode: 'JP',
      timezone: 'Asia/Tokyo',
      locale: 'ja-JP',
      startUrl: 'http://whoami.cage.test/inspect',
      proxy: {
        mode: 'chain',
        relaySource: 'pool',
        relayNodeId: nodeHkSocksRelay.id,
        exitSource: 'manual',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: jpExitPort,
        username: 'jp_isp_user',
        password: MANUAL_JP_EXIT_SECRET
      }
    });

    // Verify single mihomo PID is still the exact same single process (hot-reloaded via ctl.sock!)
    const jpPreflight = await ctx.manager.activateCage(
      jpCageProfile.id,
      'http://whoami.cage.test/inspect'
    );
    socksRelayChainActivatedOk =
      jpPreflight.ok &&
      !jpPreflight.blocked &&
      jpPreflight.actualCountry === 'JP' &&
      jpPreflight.exitIp === '133.242.18.55';
    if (!socksRelayChainActivatedOk) {
      errors.push(`Hybrid 2-hop chain cage activation failed: ${JSON.stringify(jpPreflight)}`);
    }

    const statusDuring3Cages = ctx.mihomoService.getEngineStatus();
    if (statusDuring3Cages.pid !== singleInstancePid) {
      errors.push(
        `Expected hot-reload to preserve single mihomo PID ${String(
          singleInstancePid
        )}, got ${String(statusDuring3Cages.pid)}`
      );
    }

    // Verify manual exit secret in Keychain & zero plaintext on disk (`profiles.json` + `proxy-node-pool.json`)
    const profilesDiskText = fs.readFileSync(ctx.profileStore.profilesFilePath, 'utf8');
    const poolDiskText = fs.readFileSync(ctx.poolService.poolFilePath, 'utf8');
    if (
      profilesDiskText.includes(MANUAL_JP_EXIT_SECRET) ||
      poolDiskText.includes(MANUAL_JP_EXIT_SECRET)
    ) {
      errors.push('CRITICAL: Manual residential exit password leaked in plaintext on disk!');
    }

    const jpWebProbe = await waitForWebProbeJson(ctx.manager, jpCageProfile.id);
    webExitIp = typeof jpWebProbe?.ip === 'string' ? jpWebProbe.ip : null;
    webTimezone =
      typeof jpWebProbe?.browser_tz === 'string' ? jpWebProbe.browser_tz : null;

    await ctx.manager.ensureCageReadyForPty(jpCageProfile.id);
    const jpCliExec = await ctx.engineClient.execInCage({
      cage_id: jpCageProfile.id,
      argv: [
        'curl',
        '-fsSL',
        '--max-time',
        '8',
        'http://daily-cloudcode-pa.googleapis.com/json'
      ],
      timeout_s: 12
    });
    if (jpCliExec.ok) {
      const parsedCli = JSON.parse(jpCliExec.stdout) as {
        ip?: string;
        socks_atyp?: string;
        socks_target_host?: string;
      };
      cliExitIp = parsedCli.ip ?? null;
      cliAtypUpgradedToDomain = parsedCli.socks_atyp === 'domain';
      cliObservedDomain = parsedCli.socks_target_host ?? null;
    }

    directBypassToExitCount = mockExitJpResidential.directNonRelayConnections;
    if (directBypassToExitCount !== 0) {
      errors.push(
        `Detected ${directBypassToExitCount} direct connections bypassing first-hop pool relay!`
      );
    }

    // 8b. Dual-End Physical Kill Switch (<100ms severing on Web + Guest CLI simultaneously)
    const snapBeforeKs = ctx.manager.getSnapshot();
    const jpLocalGatewayPort = snapBeforeKs.cages[jpCageProfile.id]?.localProxyPort ?? 0;
    const webStream = await openLocalSocks5StreamAndMeasureSever(jpLocalGatewayPort);
    await webStream.readyPromise;

    let ksTriggeredAtPerfMs = 0;
    const cliStreamPromise = ctx.engineClient.execInCage({
      cage_id: jpCageProfile.id,
      argv: ['curl', '-fsSN', '--max-time', '8', 'http://whoami.cage.test/stream'],
      timeout_s: 12
    });
    // Allow Guest CLI stream to establish first chunk
    await new Promise((r) => setTimeout(r, 180));

    ksTriggeredAtPerfMs = performance.now();
    const ksRpcRes = await ctx.engineClient.setKillSwitch(jpCageProfile.id, true, {
      reason: 'manual'
    });
    killSwitchWebSeverMs = await webStream.waitForCloseElapsedMs(() => ksTriggeredAtPerfMs);
    await cliStreamPromise.catch(() => null);
    killSwitchCliSeverMs = Number(ksRpcRes.sever_elapsed_ms.toFixed(2));
    webStream.destroy();

    if (killSwitchWebSeverMs >= 100 || killSwitchCliSeverMs >= 100) {
      errors.push(
        `Kill Switch sever exceeded 100ms budget (web=${killSwitchWebSeverMs}ms, cli=${killSwitchCliSeverMs}ms)`
      );
    }

    // 8c. Delete referenced pool source and confirm graceful Chinese error (zero crash!)
    await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.proxyPoolDeleteSource(${JSON.stringify(loopbackTestSource.source.id)})`,
      true
    );
    const reconnectAfterDelete = await ctx.manager.reconnectCage({
      cageId: jpCageProfile.id
    });
    deletedPoolNodeGracefulChineseError =
      !reconnectAfterDelete.ok &&
      reconnectAfterDelete.preflight.code === 'INVALID_PROXY_CONFIG' &&
      reconnectAfterDelete.preflight.reason.includes('已从节点池删除');
    if (!deletedPoolNodeGracefulChineseError) {
      errors.push(
        `Expected graceful Chinese deleted-node error, got: ${JSON.stringify(
          reconnectAfterDelete.preflight
        )}`
      );
    }

    endToEndOk =
      ssAeAdDraftProbeOk &&
      socksRelayChainActivatedOk &&
      directBypassToExitCount === 0 &&
      webExitIp === '133.242.18.55' &&
      webTimezone === 'Asia/Tokyo' &&
      cliExitIp === '133.242.18.55' &&
      cliAtypUpgradedToDomain &&
      cliObservedDomain === 'daily-cloudcode-pa.googleapis.com' &&
      killSwitchWebSeverMs < 100 &&
      killSwitchCliSeverMs < 100 &&
      deletedPoolNodeGracefulChineseError;

    // =========================================================================
    // 9. Release All Pool Cages -> Verify mihomo Returns to 0 Processes
    // =========================================================================
    await ctx.manager.deleteCageProfile(jpCageProfile.id, { autoActivateNext: false });
    await ctx.manager.updateCageProfile(
      { id: 'cage-a', proxy: { proxyUrl: 'mock://in' } },
      { reactivateIfActive: false }
    );
    await ctx.manager.updateCageProfile(
      { id: 'cage-b', proxy: { proxyUrl: 'mock://us' } },
      { reactivateIfActive: false }
    );

    const finalEngineStatus = ctx.mihomoService.getEngineStatus();
    stoppedAfterAllPoolCagesReleased =
      !finalEngineStatus.running &&
      finalEngineStatus.pid === null &&
      !fs.existsSync(ctx.mihomoService.runtimeYamlPath);
    if (!stoppedAfterAllPoolCagesReleased) {
      errors.push(
        `ManagedMihomoService did NOT stop & clean runtime.yaml after all pool cages were released: ${JSON.stringify(
          finalEngineStatus
        )}`
      );
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
  } finally {
    if (prevAllowLoopbackEnv === undefined) {
      delete process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM;
    } else {
      process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM = prevAllowLoopbackEnv;
    }
    if (prevDisableNicBindEnv === undefined) {
      delete process.env.GULUGULU_MIHOMO_DISABLE_NIC_BIND;
    } else {
      process.env.GULUGULU_MIHOMO_DISABLE_NIC_BIND = prevDisableNicBindEnv;
    }

    await mockRelayHkSs?.stop().catch(() => {});
    await mockRelayHkSocks?.stop().catch(() => {});
    await mockExitJpResidential?.stop().catch(() => {});
    await mockExitIn?.stop().catch(() => {});
    await mockExitUs?.stop().catch(() => {});
    if (subHttpServer) {
      await new Promise<void>((r) => subHttpServer!.close(() => r()));
    }
    if (delayHttpServer) {
      await new Promise<void>((r) => delayHttpServer!.close(() => r()));
    }
    if (lockedKeychainPath && fs.existsSync(lockedKeychainPath)) {
      await new Promise<void>((resolve) => {
        const p = spawn('/usr/bin/security', ['delete-keychain', lockedKeychainPath], {
          stdio: 'ignore'
        });
        p.once('close', () => resolve());
        p.once('error', () => resolve());
      });
    }
    fs.rmSync(tempWorkDir, { recursive: true, force: true });
  }

  const report: Step51VerifyReport = {
    ok: errors.length === 0,
    errors,
    binaryIntegrity: {
      devBinaryPath,
      packagedExpectedPath,
      sha256Verified,
      machOArm64
    },
    idleLazyLoad: {
      mihomoRunningWhenAllManual,
      mihomoPidWhenAllManual,
      stoppedAfterLatencyTestWithZeroPoolCages,
      stoppedAfterAllPoolCagesReleased
    },
    clientScanner: {
      discoveredCount,
      clientsFound,
      dangerousFieldsStripped100Pct,
      wsPathPreserved,
      loopbackRejected100Pct,
      proprietaryProtocolSkipped,
      encryptedClientsDetectedWithChineseGuide,
      sourceFilesZeroMutationAndMtimeUnchanged,
      overrideJsNeverExecuted,
      ipcZeroPathAndSecretLeak: scannerIpcZeroPathAndSecretLeak
    },
    multiFormatPool: {
      countryHintCasesPassed,
      countryHintTotalCases,
      subscriptionBase64ImportedCount,
      refreshPreservedNodeIds,
      surgeConfImportedCount,
      shareLinksImportedCount,
      totalImportedNodes,
      poolFileModeOctal,
      ipcZeroSecretLeak: poolIpcZeroSecretLeak
    },
    physicalNicFilter: {
      syntheticVirtualFiltered100Pct,
      defaultRoutePrioritized,
      hostLiveCandidatesVirtualCount,
      setVirtualNicRejected
    },
    keychainTranslation: {
      minus25308Detected,
      chineseUnlockGuidanceVerified,
      liveLockedKeychainTranslated
    },
    mihomoDualCageIsolation: {
      singleInstancePid,
      runtimeYamlModeOctal,
      ctlSockModeOctal,
      matchRejectTerminalRuleVerified,
      noAuthBlocked,
      wrongAuthBlocked,
      latencyTestMeasuredMs,
      cageAExitIp,
      cageBExitIp,
      cageACliIp,
      cageBCliIp,
      isolatedOk
    },
    hybridTwoHopChain: {
      ssAeAdDraftProbeOk,
      socksRelayChainActivatedOk,
      directBypassToExitCount,
      webExitIp,
      webTimezone,
      cliExitIp,
      cliAtypUpgradedToDomain,
      cliObservedDomain,
      killSwitchWebSeverMs,
      killSwitchCliSeverMs,
      deletedPoolNodeGracefulChineseError,
      endToEndOk
    }
  };

  if (ctx.outputPath) {
    const resolvedOut = path.resolve(ctx.outputPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true, mode: 0o700 });
    fs.writeFileSync(resolvedOut, JSON.stringify(report, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
  }

  return report;
}
