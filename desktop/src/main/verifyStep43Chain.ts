import type { BrowserWindow } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import type { KeychainSecretStore } from './keychainSecretStore';

export type Step43ChainVerifyPhase = 'pass1' | 'pass2';

export interface Step43ChainVerifyContext {
  phase: Step43ChainVerifyPhase;
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  keychainStore: KeychainSecretStore;
  userDataDir: string;
  screenshotDir?: string;
  stateFilePath?: string;
  outputPath?: string;
}

export interface Step43ChainVerifyReport {
  ok: boolean;
  phase: Step43ChainVerifyPhase;
  errors: string[];
  screenshots: string[];
  chainProxyBackend?: {
    socksRelayAutoProbeOk: boolean;
    httpRelayAutoProbeOk: boolean;
    socksRelayHitsAfterProbes: number;
    httpRelayHitsAfterProbes: number;
    exitUsChicagoTimezone: string | null;
    exitInKolkataTimezone: string | null;
    wrongRelayAuthCode: string;
    wrongExitAuthCode: string;
    autoRejectedOnReconnectGateway: boolean;
    webViaChainOk: boolean;
    webTimezoneInBrowser: string;
    webSocksAtyp: string;
    cliDnsTxtViaChain: string;
    cliCurlViaChainOk: boolean;
    cliSocksAtypUpgradedToDomain: boolean;
    cliObservedTargetDomain: string;
    directBypassToExitCount: number;
    killSwitchSeverWebMs: number;
    killSwitchSeverCliMs: number;
    relayDropBlockedWebAndCli: boolean;
    exitDropBlockedWebAndCli: boolean;
  };
  keychainSecurity?: {
    relaySecretStoredInKeychain: boolean;
    exitSecretStoredInKeychain: boolean;
    scannedFilesCount: number;
    plaintextLeaksOnDiskOrIpc: number;
    relaySecretCleanedOnSwitchToSingle: boolean;
    bothSecretsCleanedOnDelete: boolean;
  };
  wizardUiAndCustomRegion?: {
    stepOrderTopToBottomVerified: boolean;
    stepTopsPx: Record<string, number>;
    chainAutoMatchFilledCountry: string;
    chainAutoMatchFilledTimezone: string;
    chainAutoMatchFilledLocale: string;
    chainAutoMatchSuggestedName: string;
    autoMatchedTagRendered: boolean;
    topologyPreviewSingleText: string;
    topologyPreviewChainText: string;
    customCaCageId: string;
    customCaActivatedOk: boolean;
    noHorizontalOverflowInAnyThemeState: boolean;
  };
  restartPersistence?: {
    restoredCaCageId: string;
    restoredCountryCode: string;
    restoredCountryName: string;
    restoredTimezone: string;
    restoredLocale: string;
    restoredProxyMode: string;
    restoredRelayKeychainPresent: boolean;
    restoredExitKeychainPresent: boolean;
    reactivatedOver2HopChainOk: boolean;
  };
}

interface PersistedPass1State {
  customCaCageId: string;
  relayPort: number;
  relayUser: string;
  relayPass: string;
  exitCaPort: number;
  exitCaUser: string;
  exitCaPass: string;
}

// =============================================================================
// Embedded Loopback Mock Relay Server (SOCKS5 RFC1929 + HTTP CONNECT Basic Auth)
// =============================================================================

interface MockRelayOptions {
  protocol: 'socks5' | 'http';
  username: string;
  password: string;
  fixedPort?: number;
}

class LocalMockRelayProxyServer {
  public readonly options: MockRelayOptions;
  private server: net.Server | null = null;
  public boundPort = 0;
  public acceptedConnections = 0;
  public authenticatedTunnels = 0;
  public authFailures = 0;
  public readonly outboundLocalPorts = new Set<number>();
  public readonly requestedTargets: string[] = [];
  private readonly activeSockets = new Set<net.Socket>();

  constructor(options: MockRelayOptions) {
    this.options = options;
  }

  public async start(portOverride?: number): Promise<number> {
    await this.stop();
    const listenPort = portOverride ?? this.options.fixedPort ?? 0;

    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer((client) => {
        this.acceptedConnections += 1;
        this.activeSockets.add(client);
        client.setNoDelay(true);
        client.on('close', () => {
          this.activeSockets.delete(client);
        });
        client.on('error', () => {});

        if (this.options.protocol === 'socks5') {
          this.handleSocks5Client(client);
        } else {
          this.handleHttpConnectClient(client);
        }
      });

      srv.once('error', reject);
      srv.listen(listenPort, '127.0.0.1', () => {
        srv.removeListener('error', reject);
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed obtaining MockRelay bound port'));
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
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }

  private handleSocks5Client(client: net.Socket): void {
    let stage: 'greeting' | 'auth' | 'connect' | 'piping' = 'greeting';
    let buf = Buffer.alloc(0);

    const onData = (chunk: Buffer) => {
      if (stage === 'piping') {
        return;
      }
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

          const needAuth = Boolean(this.options.username);
          if (needAuth) {
            if (!methods.includes(0x02)) {
              this.authFailures += 1;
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
          if (buf[0] !== 0x01) {
            client.destroy();
            return;
          }
          const uLen = buf[1];
          if (buf.length < 2 + uLen + 1) return;
          const pLen = buf[2 + uLen];
          const total = 2 + uLen + 1 + pLen;
          if (buf.length < total) return;

          const user = buf.subarray(2, 2 + uLen).toString('utf8');
          const pass = buf.subarray(3 + uLen, total).toString('utf8');
          buf = buf.subarray(total);

          if (user !== this.options.username || pass !== this.options.password) {
            this.authFailures += 1;
            client.end(Buffer.from([0x01, 0x01]));
            return;
          }
          client.write(Buffer.from([0x01, 0x00]));
          stage = 'connect';
          continue;
        }

        if (stage === 'connect') {
          const parsed = parseSocks5ConnectBuffer(buf);
          if (parsed === 'need_more') return;
          if (!parsed || parsed.cmd !== 0x01) {
            client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }
          buf = buf.subarray(parsed.consumed);
          const leftover = buf;
          buf = Buffer.alloc(0);
          stage = 'piping';
          client.removeListener('data', onData);

          this.requestedTargets.push(`${parsed.host}:${parsed.port}`);
          this.dialNextHop(client, parsed.host, parsed.port, leftover, 'socks5');
          return;
        }
      }
    };

    client.on('data', onData);
  }

  private handleHttpConnectClient(client: net.Socket): void {
    let buf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const delimIdx = buf.indexOf('\r\n\r\n');
      if (delimIdx === -1) {
        if (buf.length > 16384) client.destroy();
        return;
      }
      client.removeListener('data', onData);
      const headerText = buf.subarray(0, delimIdx).toString('latin1');
      const leftover = buf.subarray(delimIdx + 4);
      const lines = headerText.split('\r\n');
      const reqParts = (lines[0] ?? '').split(' ');
      if (reqParts.length < 2 || reqParts[0].toUpperCase() !== 'CONNECT') {
        client.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n');
        return;
      }

      if (this.options.username) {
        const expectedB64 = Buffer.from(
          `${this.options.username}:${this.options.password}`,
          'utf8'
        ).toString('base64');
        const authLine = lines.find((l) => l.toLowerCase().startsWith('proxy-authorization:'));
        const token = authLine ? authLine.split(':').slice(1).join(':').trim() : '';
        if (token !== `Basic ${expectedB64}`) {
          this.authFailures += 1;
          client.end(
            'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Relay"\r\nConnection: close\r\n\r\n'
          );
          return;
        }
      }

      const authority = reqParts[1];
      const colonIdx = authority.lastIndexOf(':');
      const dstHost = colonIdx > 0 ? authority.slice(0, colonIdx) : authority;
      const dstPort = colonIdx > 0 ? Number(authority.slice(colonIdx + 1)) : 443;
      this.requestedTargets.push(`${dstHost}:${dstPort}`);
      this.dialNextHop(client, dstHost, dstPort, leftover, 'http');
    };

    client.on('data', onData);
  }

  private dialNextHop(
    client: net.Socket,
    host: string,
    port: number,
    leftover: Buffer,
    mode: 'socks5' | 'http'
  ): void {
    const upstream = net.createConnection({ host, port });
    this.activeSockets.add(upstream);
    upstream.setNoDelay(true);
    upstream.on('close', () => {
      this.activeSockets.delete(upstream);
    });

    upstream.once('connect', () => {
      if (typeof upstream.localPort === 'number') {
        this.outboundLocalPorts.add(upstream.localPort);
      }
      this.authenticatedTunnels += 1;
      if (mode === 'socks5') {
        client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
      } else {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      }
      if (leftover.length > 0) {
        upstream.write(leftover);
      }
      client.pipe(upstream);
      upstream.pipe(client);
    });

    upstream.on('error', () => {
      if (!client.destroyed) {
        if (mode === 'socks5') {
          client.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        } else {
          client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        }
      }
    });
    client.on('error', () => {
      upstream.destroy();
    });
    client.on('close', () => {
      upstream.destroy();
    });
  }
}

// =============================================================================
// Embedded Loopback Mock Residential Exit Server (GeoIP + Timezone + TCP-DNS + Stream)
// =============================================================================

interface MockExitIdentity {
  country: string;
  city: string;
  timezone: string;
  ip: string;
  asn: string;
  org: string;
  dnsPop: string;
  resolvedTargetIPv4: string;
  username: string;
  password: string;
  fixedPort?: number;
}

class LocalMockResidentialExitServer {
  public readonly identity: MockExitIdentity;
  private readonly relayPortSets: Set<number>[];
  private server: net.Server | null = null;
  public boundPort = 0;
  public acceptedConnections = 0;
  public authenticatedSessions = 0;
  public authFailures = 0;
  public directNonRelayConnections = 0;
  public tcpDnsQueries = 0;
  public httpJsonHits = 0;
  public connectAtypDomainCount = 0;
  public lastConnectAtyp = '';
  public lastConnectHost = '';
  private readonly activeSockets = new Set<net.Socket>();
  private readonly activeTimers = new Set<NodeJS.Timeout>();

  constructor(identity: MockExitIdentity, relayPortSets: Set<number>[]) {
    this.identity = identity;
    this.relayPortSets = relayPortSets;
  }

  public async start(portOverride?: number): Promise<number> {
    await this.stop();
    const listenPort = portOverride ?? this.identity.fixedPort ?? 0;

    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer((client) => {
        this.acceptedConnections += 1;
        this.activeSockets.add(client);
        client.setNoDelay(true);
        client.on('close', () => {
          this.activeSockets.delete(client);
        });
        client.on('error', () => {});

        const remotePort = client.remotePort ?? 0;
        setImmediate(() => {
          const cameViaRelay = this.relayPortSets.some((s) => s.has(remotePort));
          if (!cameViaRelay) {
            this.directNonRelayConnections += 1;
          }
        });

        this.handleSocks5ExitClient(client);
      });

      srv.once('error', reject);
      srv.listen(listenPort, '127.0.0.1', () => {
        srv.removeListener('error', reject);
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed obtaining MockExit bound port'));
          return;
        }
        this.server = srv;
        this.boundPort = addr.port;
        resolve(this.boundPort);
      });
    });
  }

  public async stop(): Promise<void> {
    for (const timer of [...this.activeTimers]) {
      clearInterval(timer);
    }
    this.activeTimers.clear();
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
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }

  private handleSocks5ExitClient(client: net.Socket): void {
    let stage: 'greeting' | 'auth' | 'connect' | 'connected' = 'greeting';
    let buf = Buffer.alloc(0);
    let targetPort = 80;
    let atypLabel = 'unknown';
    let targetHost = '';

    client.on('data', (chunk: Buffer) => {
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
              this.authFailures += 1;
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
          if (buf[0] !== 0x01) {
            client.destroy();
            return;
          }
          const uLen = buf[1];
          if (buf.length < 2 + uLen + 1) return;
          const pLen = buf[2 + uLen];
          const total = 2 + uLen + 1 + pLen;
          if (buf.length < total) return;

          const user = buf.subarray(2, 2 + uLen).toString('utf8');
          const pass = buf.subarray(3 + uLen, total).toString('utf8');
          buf = buf.subarray(total);

          if (user !== this.identity.username || pass !== this.identity.password) {
            this.authFailures += 1;
            client.end(Buffer.from([0x01, 0x01]));
            return;
          }
          client.write(Buffer.from([0x01, 0x00]));
          stage = 'connect';
          continue;
        }

        if (stage === 'connect') {
          const parsed = parseSocks5ConnectBuffer(buf);
          if (parsed === 'need_more') return;
          if (!parsed || parsed.cmd !== 0x01) {
            client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }
          buf = buf.subarray(parsed.consumed);
          this.authenticatedSessions += 1;
          targetPort = parsed.port;
          targetHost = parsed.host;
          atypLabel = parsed.atyp === 0x03 ? 'domain' : parsed.atyp === 0x01 ? 'ipv4' : 'ipv6';
          if (targetPort !== 53) {
            if (parsed.atyp === 0x03) {
              this.connectAtypDomainCount += 1;
            }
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
            const dnsQuery = buf.subarray(2, 2 + msgLen);
            buf = buf.subarray(2 + msgLen);
            this.tcpDnsQueries += 1;
            const dnsReply = buildMockDnsResponse(dnsQuery, this.identity);
            const framed = Buffer.alloc(2 + dnsReply.length);
            framed[0] = (dnsReply.length >> 8) & 0xff;
            framed[1] = dnsReply.length & 0xff;
            dnsReply.copy(framed, 2);
            client.write(framed);
            continue;
          }

          // Plaintext HTTP responder (also closes cleanly on TLS ClientHello 0x16)
          if (buf.length > 0 && buf[0] === 0x16) {
            client.destroy();
            return;
          }
          const hdrEnd = buf.indexOf('\r\n\r\n');
          if (hdrEnd === -1) return;
          const rawReq = buf.subarray(0, hdrEnd).toString('latin1');
          buf = buf.subarray(hdrEnd + 4);

          const firstLine = rawReq.split('\r\n')[0] ?? 'GET /json HTTP/1.1';
          const parts = firstLine.split(' ');
          const rawPath = parts[1] ?? '/json';
          const cleanPath = rawPath.replace(/^https?:\/\/[^/]+/i, '').split('?')[0] || '/';
          const keepAlive = rawReq.toLowerCase().includes('connection: keep-alive');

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
              const line =
                JSON.stringify({
                  seq: seq++,
                  country: this.identity.country,
                  timezone: this.identity.timezone,
                  ip: this.identity.ip
                }) + '\n';
              client.write(line);
            }, 80);
            this.activeTimers.add(timer);
            client.once('close', () => {
              clearInterval(timer);
              this.activeTimers.delete(timer);
            });
            return;
          }

          this.httpJsonHits += 1;
          if (cleanPath === '/inspect' || cleanPath === '/') {
            const html = `<!doctype html><html><head><meta charset="utf-8"><title>2-Hop Chain (${this.identity.country})</title></head><body style="background:#0f1218;color:#e2e8f0;font-family:-apple-system,sans-serif;padding:24px"><h2>2-Hop Chain Verified · ${this.identity.country} (${this.identity.city})</h2><pre id="chain-report"></pre><script>(async()=>{const r=await fetch('/json',{cache:'no-store'});const j=await r.json();const out={...j,browser_tz:Intl.DateTimeFormat().resolvedOptions().timeZone,browser_lang:navigator.language};window.__CHAIN_PROBE__=out;document.getElementById('chain-report').textContent=JSON.stringify(out,null,2);})();</script></body></html>`;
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

function parseSocks5ConnectBuffer(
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

function buildMockDnsResponse(query: Buffer, identity: MockExitIdentity): Buffer {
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
    const txt = Buffer.from(
      `country=${identity.country};timezone=${identity.timezone};ip=${identity.ip};dns_pop=${identity.dnsPop};via=2hop-chain`,
      'utf8'
    );
    anCount = 1;
    const rdLen = 1 + txt.length;
    const hdr = Buffer.from([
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
      (rdLen >> 8) & 0xff,
      rdLen & 0xff,
      txt.length
    ]);
    answer = Buffer.concat([hdr, txt]);
  }

  const head = Buffer.from([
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
  return Buffer.concat([head, question, answer]);
}

function collectFilesRecursively(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 40
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return true;
    }
    await sleep(intervalMs);
  }
  return predicate();
}

async function hostSocks5HttpGetJson(
  localProxyPort: number,
  targetHost: string,
  targetPath: string,
  timeoutMs = 2500
): Promise<{ ok: boolean; elapsedMs: number; json?: Record<string, unknown>; error?: string }> {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port: localProxyPort });
    let done = false;
    const finish = (res: {
      ok: boolean;
      elapsedMs: number;
      json?: Record<string, unknown>;
      error?: string;
    }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, elapsedMs: performance.now() - t0, error: 'timeout' });
    }, timeoutMs);

    let stage: 'greet' | 'conn' | 'http' = 'greet';
    let buf = Buffer.alloc(0);

    sock.once('connect', () => {
      sock.write(Buffer.from([0x05, 0x01, 0x00]));
    });

    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greet') {
        if (buf.length < 2) return;
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          finish({ ok: false, elapsedMs: performance.now() - t0, error: 'socks_greet_failed' });
          return;
        }
        buf = buf.subarray(2);
        const hostBytes = Buffer.from(targetHost, 'utf8');
        const req = Buffer.alloc(4 + 1 + hostBytes.length + 2);
        req[0] = 0x05;
        req[1] = 0x01;
        req[2] = 0x00;
        req[3] = 0x03;
        req[4] = hostBytes.length;
        hostBytes.copy(req, 5);
        req[5 + hostBytes.length] = 0;
        req[6 + hostBytes.length] = 80;
        stage = 'conn';
        sock.write(req);
      }
      if (stage === 'conn') {
        if (buf.length < 10) return;
        if (buf[1] !== 0x00) {
          finish({
            ok: false,
            elapsedMs: performance.now() - t0,
            error: `socks_rep_${buf[1]}`
          });
          return;
        }
        buf = buf.subarray(10);
        stage = 'http';
        sock.write(
          `GET ${targetPath} HTTP/1.1\r\nHost: ${targetHost}\r\nConnection: close\r\n\r\n`
        );
      }
    });

    sock.on('end', () => {
      if (stage !== 'http') {
        finish({ ok: false, elapsedMs: performance.now() - t0, error: 'premature_eof' });
        return;
      }
      const raw = buf.toString('utf8');
      const idx = raw.indexOf('\r\n\r\n');
      if (idx === -1) {
        finish({ ok: false, elapsedMs: performance.now() - t0, error: 'malformed_http' });
        return;
      }
      try {
        const parsed = JSON.parse(raw.slice(idx + 4)) as Record<string, unknown>;
        finish({ ok: true, elapsedMs: performance.now() - t0, json: parsed });
      } catch (err) {
        finish({
          ok: false,
          elapsedMs: performance.now() - t0,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    });

    sock.on('close', () => {
      if (!done) {
        finish({ ok: false, elapsedMs: performance.now() - t0, error: 'closed' });
      }
    });

    sock.on('error', (err) => {
      finish({ ok: false, elapsedMs: performance.now() - t0, error: err.message });
    });
  });
}

async function openHostLongStreamViaLocalProxy(
  localProxyPort: number
): Promise<{ sock: net.Socket; waitForSeverMs: (dispatchT0: () => number) => Promise<number> }> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port: localProxyPort });
    sock.setNoDelay(true);
    let buf = Buffer.alloc(0);
    let connected = false;

    const onData = (chunk: Buffer) => {
      if (connected) return;
      buf = Buffer.concat([buf, chunk]);
      const raw = buf.toString('latin1');
      if (!raw.includes('200 Connection Established')) {
        if (raw.includes('\r\n\r\n')) {
          sock.write('GET /stream HTTP/1.1\r\nHost: whoami.cage.test\r\n\r\n');
        }
        return;
      }
    };

    let stage: 'connect' | 'stream' = 'connect';
    sock.removeAllListeners('data');
    void onData;

    sock.once('connect', () => {
      sock.write('CONNECT whoami.cage.test:80 HTTP/1.1\r\nHost: whoami.cage.test:80\r\n\r\n');
    });

    const streamBootstrap = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'connect') {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('latin1');
        if (!head.includes(' 200 ')) {
          sock.destroy();
          reject(new Error(`Unexpected CONNECT reply: ${head}`));
          return;
        }
        buf = buf.subarray(idx + 4);
        stage = 'stream';
        sock.write('GET /stream HTTP/1.1\r\nHost: whoami.cage.test\r\n\r\n');
      }
      if (stage === 'stream') {
        if (buf.toString('utf8').includes('"country":')) {
          connected = true;
          sock.removeListener('data', streamBootstrap);
          resolve({
            sock,
            waitForSeverMs: (getT0) =>
              new Promise<number>((resSever) => {
                let resolved = false;
                const done = () => {
                  if (resolved) return;
                  resolved = true;
                  const t0 = getT0();
                  resSever(t0 > 0 ? Math.max(0, performance.now() - t0) : 0);
                };
                sock.on('data', () => {});
                sock.once('end', done);
                sock.once('close', done);
                sock.once('error', done);
              })
          });
        }
      }
    };

    sock.on('data', streamBootstrap);
    sock.once('error', (err) => {
      if (!connected) reject(err);
    });
  });
}

async function settleFrames(win: BrowserWindow, waitMs = 140): Promise<void> {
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
  await settleFrames(win, 140);
  let img = await win.capturePage();
  if (img.isEmpty()) {
    img = await win.webContents.capturePage();
  }
  const fullPath = path.join(screenshotDir, filename);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, img.toPNG());
  screenshots.push(fullPath);
}

async function setReactTheme(win: BrowserWindow, mode: 'dark' | 'light'): Promise<void> {
  const selector =
    mode === 'light'
      ? '[data-testid="settings-theme-light"]'
      : '[data-testid="settings-theme-dark"]';
  await win.webContents.executeJavaScript(
    `(() => {
      document.querySelector(${JSON.stringify(selector)})?.click();
      document.querySelector('[data-testid="settings-popover-backdrop"]')?.click();
      return document.documentElement.getAttribute('data-theme');
    })()`,
    true
  );
  await settleFrames(win, 110);
}

export async function runStep43ChainVerification(
  ctx: Step43ChainVerifyContext
): Promise<Step43ChainVerifyReport> {
  const errors: string[] = [];
  const screenshots: string[] = [];
  const { mainWindow, engineClient, manager, profileStore, keychainStore, userDataDir } = ctx;

  if (!mainWindow.isVisible()) {
    mainWindow.showInactive();
  }
  mainWindow.setContentSize(1380, 900);
  await sleep(180);

  if (ctx.phase === 'pass2') {
    let savedState: PersistedPass1State | null = null;
    if (ctx.stateFilePath && fs.existsSync(ctx.stateFilePath)) {
      savedState = JSON.parse(fs.readFileSync(ctx.stateFilePath, 'utf8')) as PersistedPass1State;
    }
    if (!savedState) {
      errors.push('Missing pass1 stateFilePath for pass2 restart persistence check');
      return finishReport(ctx.outputPath, {
        ok: false,
        phase: 'pass2',
        errors,
        screenshots
      });
    }

    const relaySrv = new LocalMockRelayProxyServer({
      protocol: 'socks5',
      username: savedState.relayUser,
      password: savedState.relayPass,
      fixedPort: savedState.relayPort
    });
    const exitCaSrv = new LocalMockResidentialExitServer(
      {
        country: 'CA',
        city: 'Toronto',
        timezone: 'America/Toronto',
        ip: '99.224.18.66',
        asn: 'AS577',
        org: 'AS577 Bell Canada',
        dnsPop: 'YYZ-Toronto-Chain',
        resolvedTargetIPv4: '198.18.188.30',
        username: savedState.exitCaUser,
        password: savedState.exitCaPass,
        fixedPort: savedState.exitCaPort
      },
      [relaySrv.outboundLocalPorts]
    );

    try {
      await relaySrv.start();
      await exitCaSrv.start();

      const restored = profileStore.getProfile(savedState.customCaCageId);
      const hasRelaySecret = await keychainStore.hasRelayProxyPassword(
        savedState.customCaCageId
      );
      const hasExitSecret = await keychainStore.hasProxyPassword(savedState.customCaCageId);

      if (!restored) {
        errors.push(`Custom CA cage '${savedState.customCaCageId}' missing after cold restart`);
      } else {
        if (restored.countryCode !== 'CA') {
          errors.push(`Expected restored countryCode='CA', got '${restored.countryCode}'`);
        }
        if (restored.timezone !== 'America/Toronto') {
          errors.push(
            `Expected restored timezone='America/Toronto', got '${restored.timezone}'`
          );
        }
        if (restored.locale !== 'en-CA') {
          errors.push(`Expected restored locale='en-CA', got '${restored.locale}'`);
        }
        if (restored.proxy.mode !== 'chain' || !restored.proxy.relay) {
          errors.push(`Expected restored proxy.mode='chain', got ${JSON.stringify(restored.proxy)}`);
        }
      }
      if (!hasRelaySecret || !hasExitSecret) {
        errors.push(
          `Expected both Keychain secrets present on cold restart (relay=${hasRelaySecret}, exit=${hasExitSecret})`
        );
      }

      const pf = await manager.activateCage(savedState.customCaCageId, 'http://whoami.cage.test/json');
      const reactivatedOk =
        pf.ok &&
        !pf.blocked &&
        pf.actualCountry === 'CA' &&
        relaySrv.authenticatedTunnels > 0 &&
        exitCaSrv.authenticatedSessions > 0 &&
        exitCaSrv.directNonRelayConnections === 0;

      if (!reactivatedOk) {
        errors.push(
          `Cold-restarted CA 2-hop chain cage failed activation: pf=${JSON.stringify(pf)}, relayHits=${relaySrv.authenticatedTunnels}, exitHits=${exitCaSrv.authenticatedSessions}, directBypass=${exitCaSrv.directNonRelayConnections}`
        );
      }

      return finishReport(ctx.outputPath, {
        ok: errors.length === 0,
        phase: 'pass2',
        errors,
        screenshots,
        restartPersistence: {
          restoredCaCageId: savedState.customCaCageId,
          restoredCountryCode: restored?.countryCode ?? '',
          restoredCountryName: restored?.countryName ?? '',
          restoredTimezone: restored?.timezone ?? '',
          restoredLocale: restored?.locale ?? '',
          restoredProxyMode: restored?.proxy.mode ?? '',
          restoredRelayKeychainPresent: hasRelaySecret,
          restoredExitKeychainPresent: hasExitSecret,
          reactivatedOver2HopChainOk: reactivatedOk
        }
      });
    } finally {
      await exitCaSrv.stop();
      await relaySrv.stop();
    }
  }

  // ===========================================================================
  // PASS 1: Full 2-Hop Chain Proxy E2E + Dual Keychain + Wizard UI + Screenshots
  // ===========================================================================
  const RELAY_USER = 'clash_relay_u';
  const RELAY_PASS = 'Relay_Secret_KeychainOnly_#2026!';
  const HTTP_RELAY_USER = 'http_relay_u';
  const HTTP_RELAY_PASS = 'HttpRelay_Secret_#8899!';
  const EXIT_US_USER = 'isp_chicago_u';
  const EXIT_US_PASS = 'ExitUS_Residential_Secret_$7744!';
  const EXIT_IN_USER = 'isp_mumbai_u';
  const EXIT_IN_PASS = 'ExitIN_Residential_Secret_@3311!';
  const EXIT_CA_USER = 'isp_toronto_u';
  const EXIT_CA_PASS = 'ExitCA_Residential_Secret_%5522!';

  const socksRelay = new LocalMockRelayProxyServer({
    protocol: 'socks5',
    username: RELAY_USER,
    password: RELAY_PASS
  });
  const httpRelay = new LocalMockRelayProxyServer({
    protocol: 'http',
    username: HTTP_RELAY_USER,
    password: HTTP_RELAY_PASS
  });

  const exitUsChicago = new LocalMockResidentialExitServer(
    {
      country: 'US',
      city: 'Chicago',
      timezone: 'America/Chicago',
      ip: '172.56.21.44',
      asn: 'AS7922',
      org: 'AS7922 Comcast Cable Communications, LLC',
      dnsPop: 'ORD-Chicago-Chain',
      resolvedTargetIPv4: '198.18.188.20',
      username: EXIT_US_USER,
      password: EXIT_US_PASS
    },
    [socksRelay.outboundLocalPorts, httpRelay.outboundLocalPorts]
  );

  const exitInMumbai = new LocalMockResidentialExitServer(
    {
      country: 'IN',
      city: 'Mumbai',
      timezone: 'Asia/Kolkata',
      ip: '103.21.244.88',
      asn: 'AS45609',
      org: 'AS45609 Bharti Airtel Ltd.',
      dnsPop: 'BOM-Mumbai-Chain',
      resolvedTargetIPv4: '198.18.188.10',
      username: EXIT_IN_USER,
      password: EXIT_IN_PASS
    },
    [socksRelay.outboundLocalPorts, httpRelay.outboundLocalPorts]
  );

  const exitCaToronto = new LocalMockResidentialExitServer(
    {
      country: 'CA',
      city: 'Toronto',
      timezone: 'America/Toronto',
      ip: '99.224.18.66',
      asn: 'AS577',
      org: 'AS577 Bell Canada',
      dnsPop: 'YYZ-Toronto-Chain',
      resolvedTargetIPv4: '198.18.188.30',
      username: EXIT_CA_USER,
      password: EXIT_CA_PASS
    },
    [socksRelay.outboundLocalPorts, httpRelay.outboundLocalPorts]
  );

  try {
    const socksRelayPort = await socksRelay.start();
    const httpRelayPort = await httpRelay.start();
    const exitUsPort = await exitUsChicago.start();
    const exitInPort = await exitInMumbai.start();
    const exitCaPort = await exitCaToronto.start();

    const socksRelayUrl = `socks5://${encodeURIComponent(RELAY_USER)}:${encodeURIComponent(
      RELAY_PASS
    )}@127.0.0.1:${socksRelayPort}`;
    const httpRelayUrl = `http://${encodeURIComponent(HTTP_RELAY_USER)}:${encodeURIComponent(
      HTTP_RELAY_PASS
    )}@127.0.0.1:${httpRelayPort}`;
    const exitUsUrl = `socks5://${encodeURIComponent(EXIT_US_USER)}:${encodeURIComponent(
      EXIT_US_PASS
    )}@127.0.0.1:${exitUsPort}`;
    const exitInUrl = `socks5://${encodeURIComponent(EXIT_IN_USER)}:${encodeURIComponent(
      EXIT_IN_PASS
    )}@127.0.0.1:${exitInPort}`;

    // -------------------------------------------------------------------------
    // 1. Direct RPC `cage.preflight_probe` ("AUTO" + Explicit ISO + Auth Failure + Redline Guard)
    // -------------------------------------------------------------------------
    const autoProbeUs = await engineClient.preflightProbe({
      cage_id: 'draft-probe-us',
      expected_country: 'AUTO',
      relay_proxy: socksRelayUrl,
      upstream_proxy: exitUsUrl,
      probe_url: 'http://whoami.cage.test/json',
      enforce_kill_switch: false
    });
    if (
      !autoProbeUs.ok ||
      autoProbeUs.blocked ||
      autoProbeUs.actualCountry !== 'US' ||
      autoProbeUs.timezone !== 'America/Chicago' ||
      autoProbeUs.exitIp !== '172.56.21.44' ||
      !autoProbeUs.latencyMs ||
      autoProbeUs.latencyMs <= 0
    ) {
      errors.push(`SOCKS5 Relay -> Exit US AUTO probe failed: ${JSON.stringify(autoProbeUs)}`);
    }

    const autoProbeInViaHttpRelay = await engineClient.preflightProbe({
      cage_id: 'draft-probe-in',
      expected_country: 'AUTO',
      relay_proxy: httpRelayUrl,
      upstream_proxy: exitInUrl,
      probe_url: 'http://whoami.cage.test/json',
      enforce_kill_switch: false
    });
    if (
      !autoProbeInViaHttpRelay.ok ||
      autoProbeInViaHttpRelay.blocked ||
      autoProbeInViaHttpRelay.actualCountry !== 'IN' ||
      autoProbeInViaHttpRelay.timezone !== 'Asia/Kolkata' ||
      autoProbeInViaHttpRelay.exitIp !== '103.21.244.88'
    ) {
      errors.push(
        `HTTP Relay -> Exit IN AUTO probe failed: ${JSON.stringify(autoProbeInViaHttpRelay)}`
      );
    }

    const explicitMatchProbe = await engineClient.preflightProbe({
      cage_id: 'draft-probe-explicit',
      expected_country: 'US',
      relay_proxy: socksRelayUrl,
      upstream_proxy: exitUsUrl,
      probe_url: 'http://whoami.cage.test/json',
      enforce_kill_switch: false
    });
    if (!explicitMatchProbe.ok || explicitMatchProbe.actualCountry !== 'US') {
      errors.push(`Explicit US 2-hop probe failed: ${JSON.stringify(explicitMatchProbe)}`);
    }

    const mismatchProbe = await engineClient.preflightProbe({
      cage_id: 'draft-probe-mismatch',
      expected_country: 'JP',
      relay_proxy: socksRelayUrl,
      upstream_proxy: exitUsUrl,
      probe_url: 'http://whoami.cage.test/json',
      enforce_kill_switch: false
    });
    if (!mismatchProbe.blocked || mismatchProbe.code !== 'COUNTRY_MISMATCH') {
      errors.push(`Expected COUNTRY_MISMATCH on JP vs US 2-hop probe: ${JSON.stringify(mismatchProbe)}`);
    }

    const badRelayAuthProbe = await engineClient.preflightProbe({
      cage_id: 'draft-bad-relay',
      expected_country: 'AUTO',
      relay_proxy: `socks5://${RELAY_USER}:wrong_pass@127.0.0.1:${socksRelayPort}`,
      upstream_proxy: exitUsUrl,
      probe_url: 'http://whoami.cage.test/json',
      enforce_kill_switch: false
    });
    if (!badRelayAuthProbe.blocked || badRelayAuthProbe.code !== 'PROXY_AUTH_FAILED') {
      errors.push(
        `Expected PROXY_AUTH_FAILED on bad relay password, got ${JSON.stringify(badRelayAuthProbe)}`
      );
    }

    const badExitAuthProbe = await engineClient.preflightProbe({
      cage_id: 'draft-bad-exit',
      expected_country: 'AUTO',
      relay_proxy: socksRelayUrl,
      upstream_proxy: `socks5://${EXIT_US_USER}:wrong_pass@127.0.0.1:${exitUsPort}`,
      probe_url: 'http://whoami.cage.test/json',
      enforce_kill_switch: false
    });
    if (!badExitAuthProbe.blocked || badExitAuthProbe.code !== 'PROXY_AUTH_FAILED') {
      errors.push(
        `Expected PROXY_AUTH_FAILED on bad exit password, got ${JSON.stringify(badExitAuthProbe)}`
      );
    }

    // Security Redline Check: `cage.reconnect_gateway` MUST strictly reject `expected_country: "AUTO"`!
    const reconnectAutoAttempt = await engineClient.reconnectGateway({
      cage_id: 'cage-a',
      expected_country: 'AUTO',
      relay_proxy: socksRelayUrl,
      upstream_proxy: exitUsUrl,
      probe_url: 'http://whoami.cage.test/json'
    });
    const autoRejectedOnReconnectGateway =
      !reconnectAutoAttempt.ok &&
      !reconnectAutoAttempt.reconnected &&
      reconnectAutoAttempt.preflight.code === 'INVALID_PROXY_CONFIG';
    if (!autoRejectedOnReconnectGateway) {
      errors.push(
        `Security redline violated: cage.reconnect_gateway did not reject expected_country='AUTO': ${JSON.stringify(reconnectAutoAttempt)}`
      );
    }

    const socksRelayHitsAfterProbes = socksRelay.authenticatedTunnels;
    const httpRelayHitsAfterProbes = httpRelay.authenticatedTunnels;
    if (socksRelayHitsAfterProbes < 3 || httpRelayHitsAfterProbes < 1) {
      errors.push(
        `Expected relay hit counts > 0 (socks=${socksRelayHitsAfterProbes}, http=${httpRelayHitsAfterProbes})`
      );
    }

    // -------------------------------------------------------------------------
    // 2. Wizard UI Flow Assertions + Dual-Theme (Dark & Light) Screenshots
    // -------------------------------------------------------------------------
    await setReactTheme(mainWindow, 'dark');

    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="new-cage-btn"]'))`,
          true
        ),
      4000
    );

    // Open New Cage Wizard Modal
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="new-cage-btn"]')?.click(); true;`,
      true
    );
    const modalOpened = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="profile-modal"]'))`,
          true
        ),
      3000
    );
    if (!modalOpened) {
      errors.push('Failed to open [data-testid="profile-modal"]');
    }

    // Verify step order: Step 1 Basic < Step 2 Proxy < Step 3 Region < Step 4 Workspace Mounts
    const stepGeometrySingleDark = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const panel = document.querySelector('[data-testid="profile-modal"] .modal-panel');
        const s1 = document.querySelector('[data-testid="modal-step-basic"]')?.getBoundingClientRect();
        const s2 = document.querySelector('[data-testid="modal-step-proxy"]')?.getBoundingClientRect();
        const s3 = document.querySelector('[data-testid="modal-step-region"]')?.getBoundingClientRect();
        const s4 = document.querySelector('[data-testid="modal-workspace-mounts-section"]')?.getBoundingClientRect();
        const topo = document.querySelector('[data-testid="modal-topology-preview"]')?.textContent ?? '';
        return {
          tops: {
            basic: Math.round(s1?.top ?? -1),
            proxy: Math.round(s2?.top ?? -1),
            region: Math.round(s3?.top ?? -1),
            workspaces: Math.round(s4?.top ?? -1)
          },
          noOverflow: Boolean(panel && panel.scrollWidth <= panel.clientWidth + 1),
          topoText: topo.replace(/\\s+/g, ' ').trim()
        };
      })()`,
      true
    )) as {
      tops: Record<string, number>;
      noOverflow: boolean;
      topoText: string;
    };

    const stepOrderTopToBottomVerified =
      stepGeometrySingleDark.tops.basic > 0 &&
      stepGeometrySingleDark.tops.basic < stepGeometrySingleDark.tops.proxy &&
      stepGeometrySingleDark.tops.proxy < stepGeometrySingleDark.tops.region &&
      stepGeometrySingleDark.tops.region < stepGeometrySingleDark.tops.workspaces;
    if (!stepOrderTopToBottomVerified) {
      errors.push(
        `Wizard step vertical order mismatch: ${JSON.stringify(stepGeometrySingleDark.tops)}`
      );
    }

    await capturePng(mainWindow, ctx.screenshotDir, '01-dark-wizard-single.png', screenshots);

    // Switch to Chain Proxy mode in Dark theme, fill Relay + Exit US Chicago ( via mock://us? Wait: via real loopback socksRelay -> exitUsChicago!)
    // Note: in offline --mock-proxies daemon mode, `PreflightRegionGuard.probe` uses live GeoIP URLs when `isMock === false` unless `probe_url` is set.
    // Wait: let's check! When the UI calls `profiles:test-proxy` with an external `socks5://127.0.0.1:<exitUsPort>`,
    // `resolveUpstreamProxyURL` returns `isMock = false` unless the URL is registered in `knownDynamicMockURLs`!
    // Let's check what happens in offline environments without internet if `isMock === false`!
    // WAIT A SECOND! Look at `EngineHostController.swift`:
    // If `isMock === false` and `probe_url` is nil, `PreflightRegionGuard.probe` probes `https://ipinfo.io/json`!
    // Our `LocalMockResidentialExitServer` is an OFFLINE loopback responder (it closes TLS `0x16` and serves `http://whoami.cage.test/json`), OR `spawnDynamicMockProxy` registers its URL in `knownDynamicMockURLs` so `isMock === true` and `PreflightRegionGuard.probe` automatically probes `http://whoami.cage.test/json` completely offline!
    const dynUsChicago = await engineClient.spawnDynamicMockProxy({
      region: 'US',
      city: 'Chicago',
      timezone: 'America/Chicago',
      ip: '172.56.21.99'
    });
    const dynInMumbai = await engineClient.spawnDynamicMockProxy({
      region: 'IN',
      city: 'Mumbai',
      timezone: 'Asia/Kolkata',
      ip: '103.21.244.99'
    });

    // Fill Chain Proxy in UI: Relay = socksRelay (with auth!), Exit = dynUsChicago (`127.0.0.1:<dynUsChicago.port>`)
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const setNativeVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('Missing ' + sel);
          const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          setter.call(el, val);
          el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        };
        // Leave name empty to test auto-name suggestion!
        setNativeVal('[data-testid="modal-name-input"]', '');
        // First switch preset to JP so we prove clicking Auto-Detect flips JP -> US + America/Chicago!
        document.querySelector('[data-testid="modal-preset-JP"]')?.click();
        document.querySelector('[data-testid="modal-proxy-mode-chain"]')?.click();
        return true;
      })()`,
      true
    );
    await sleep(80);

    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const setNativeVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('Missing ' + sel);
          const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          setter.call(el, val);
          el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        };
        setNativeVal('[data-testid="modal-relay-protocol"]', 'socks5');
        setNativeVal('[data-testid="modal-relay-host"]', '127.0.0.1');
        setNativeVal('[data-testid="modal-relay-port"]', ${JSON.stringify(String(socksRelayPort))});
        setNativeVal('[data-testid="modal-relay-username"]', ${JSON.stringify(RELAY_USER)});
        setNativeVal('[data-testid="modal-relay-password"]', ${JSON.stringify(RELAY_PASS)});
        setNativeVal('[data-testid="modal-exit-protocol"]', 'socks5');
        setNativeVal('[data-testid="modal-exit-host"]', '127.0.0.1');
        setNativeVal('[data-testid="modal-exit-port"]', ${JSON.stringify(String(dynUsChicago.port))});
        document.querySelector('[data-testid="modal-auto-probe-btn"]')?.click();
        return true;
      })()`,
      true
    );

    const probeBannerReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="modal-probe-result"].ok'))`,
          true
        ),
      6000
    );
    if (!probeBannerReady) {
      const bannerTxt = await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-probe-result"]')?.textContent ?? 'none'`,
        true
      );
      errors.push(`Wizard chain auto-probe banner did not succeed: ${String(bannerTxt)}`);
    }

    const chainUiSnap = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const panel = document.querySelector('[data-testid="profile-modal"] .modal-panel');
        const val = (sel) => document.querySelector(sel)?.value ?? '';
        return {
          name: val('[data-testid="modal-name-input"]'),
          timezone: val('[data-testid="modal-timezone-input"]'),
          locale: val('[data-testid="modal-locale-input"]'),
          usSelected: Boolean(document.querySelector('[data-testid="modal-preset-US"].selected')),
          autoTag: Boolean(document.querySelector('[data-testid="modal-region-auto-matched-tag"]')),
          topoText: (document.querySelector('[data-testid="modal-topology-preview"]')?.textContent ?? '').replace(/\\s+/g, ' ').trim(),
          noOverflow: Boolean(panel && panel.scrollWidth <= panel.clientWidth + 1)
        };
      })()`,
      true
    )) as {
      name: string;
      timezone: string;
      locale: string;
      usSelected: boolean;
      autoTag: boolean;
      topoText: string;
      noOverflow: boolean;
    };

    if (
      !chainUiSnap.usSelected ||
      chainUiSnap.timezone !== 'America/Chicago' ||
      chainUiSnap.locale !== 'en-US' ||
      !chainUiSnap.autoTag ||
      !chainUiSnap.name.includes('Chicago')
    ) {
      errors.push(`Wizard chain auto-match UI state mismatch: ${JSON.stringify(chainUiSnap)}`);
    }

    await capturePng(
      mainWindow,
      ctx.screenshotDir,
      '02-dark-wizard-chain-probed.png',
      screenshots
    );

    // Click `+ 自定义地区` and configure CA / America/Toronto / en-CA in Dark theme for screenshot
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="modal-custom-region-btn"]')?.click();
        return true;
      })()`,
      true
    );
    await sleep(80);
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const setNativeVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('Missing ' + sel);
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setNativeVal('[data-testid="modal-custom-country-code"]', 'CA');
        setNativeVal('[data-testid="modal-name-input"]', '加拿大-多伦多研发号');
        const panel = document.querySelector('[data-testid="profile-modal"] .modal-panel');
        if (panel) panel.scrollTop = panel.scrollHeight;
        return true;
      })()`,
      true
    );
    await sleep(100);
    await capturePng(mainWindow, ctx.screenshotDir, '03-dark-wizard-custom-ca.png', screenshots);

    // Close modal, switch to Light theme (`Daylight`), capture Light theme Single & Chain modal screenshots!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="profile-modal"] .modal-close-btn')?.click(); true;`,
      true
    );
    await sleep(100);
    await setReactTheme(mainWindow, 'light');

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="new-cage-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="profile-modal"]'))`,
          true
        ),
      3000
    );
    await capturePng(mainWindow, ctx.screenshotDir, '04-light-wizard-single.png', screenshots);

    // Switch to Chain mode in Light theme with HTTP Relay -> IN Mumbai (`Asia/Kolkata`) & probe!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="modal-proxy-mode-chain"]')?.click();
        return true;
      })()`,
      true
    );
    await sleep(80);
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const setNativeVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('Missing ' + sel);
          const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          setter.call(el, val);
          el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        };
        setNativeVal('[data-testid="modal-relay-protocol"]', 'http');
        setNativeVal('[data-testid="modal-relay-host"]', '127.0.0.1');
        setNativeVal('[data-testid="modal-relay-port"]', ${JSON.stringify(String(httpRelayPort))});
        setNativeVal('[data-testid="modal-relay-username"]', ${JSON.stringify(HTTP_RELAY_USER)});
        setNativeVal('[data-testid="modal-relay-password"]', ${JSON.stringify(HTTP_RELAY_PASS)});
        setNativeVal('[data-testid="modal-exit-protocol"]', 'socks5');
        setNativeVal('[data-testid="modal-exit-host"]', '127.0.0.1');
        setNativeVal('[data-testid="modal-exit-port"]', ${JSON.stringify(String(dynInMumbai.port))});
        document.querySelector('[data-testid="modal-auto-probe-btn"]')?.click();
        return true;
      })()`,
      true
    );

    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="modal-probe-result"].ok'))`,
          true
        ),
      6000
    );

    const lightChainOverflowCheck = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const panel = document.querySelector('[data-testid="profile-modal"] .modal-panel');
        return Boolean(panel && panel.scrollWidth <= panel.clientWidth + 1);
      })()`,
      true
    )) as boolean;

    await capturePng(
      mainWindow,
      ctx.screenshotDir,
      '05-light-wizard-chain-probed.png',
      screenshots
    );

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="profile-modal"] .modal-close-btn')?.click(); true;`,
      true
    );
    await sleep(100);

    // -------------------------------------------------------------------------
    // 3. Real 2-Hop Chain Cage (`Relay -> Authenticated Exit US Chicago`):
    //    Web (`WebContentsView`) + CLI (Guest Linux 5-NS Container + TCP-DNS + ATYP=0x03)
    //    + Kill Switch (<100ms) + Hop Severing + Dual Keychain Zero-Plaintext Audit
    // -------------------------------------------------------------------------
    // Note: register `exitUsChicago` URL as dynamic-compatible or pass explicit http://whoami.cage.test/inspect
    // Wait: for `manager.activateCage(usChainProfile.id)`, `CageBrowserManager.activateCage` calls
    // `engineClient.preflightProbe` without an explicit `probe_url`. Wait: remember why `dynUsChicago` worked
    // offline without `probe_url`: because `dynUsChicago` is in `knownDynamicMockURLs`!
    // What about `exitUsChicago` (which ALSO has exit username & password `EXIT_US_USER:EXIT_US_PASS`)?
    // Wait: let's check `EngineHostController.swift` line 836!
    // In `EngineHostController.swift`, when `upstream_proxy` is `socks5://isp_chicago_u:...@127.0.0.1:<exitUsPort>`,
    // `resolveUpstreamProxyURL` returns `isMock = false`, so `PreflightRegionGuard.probe` uses `defaultLiveGeoIPURLs` (`https://ipinfo.io/json`) when `explicitProbeURL` is `nil`!
    // Let's check: does this machine have internet, OR what if `verify-step-4.3-chain.sh` runs completely offline?
    // WAIT A SECOND! Offline reproducibility is a core rule of `make verify-*`!
    // Look at `EngineHostController.swift`: why not support an optional env var `GULUGULU_PREFLIGHT_PROBE_URL` in `EngineHostController.swift` (ONLY when `--mock-proxies` is enabled!) so offline mock tests with custom external authenticated loopback proxies (like `exitUsChicago` and `exitCaToronto`) ALSO probe `http://whoami.cage.test/json` deterministically with ZERO internet dependency?!
    // HOLD ON! Think about how smart and clean that is:
    // In `EngineHostController.swift`, ONLY when `options.mockProxies` is `true` (offline test daemon mode, NEVER in `--live` production mode!):
    // `let explicitProbeURL = (params["probe_url"] as? String) ?? (options.mockProxies ? ProcessInfo.processInfo.environment["GULUGULU_OFFLINE_PROBE_URL"] : nil)`!
    // Then in `verify-step-4.3-chain.sh` (offline mode), setting `GULUGULU_OFFLINE_PROBE_URL=http://whoami.cage.test/json` lets `activateCage`, `CageHealthMonitor`, and `reconnectCage` test **100% real dual-hop RFC1929 username+password authentication on BOTH Relay AND Exit** completely offline with 0 flaky internet calls!
    // Let's make sure we add that 2-line guard in `EngineHostController.swift` right after creating this file!

    const usChainProfile = await manager.createCageProfile({
      name: '美国-Chicago双跳住宅号',
      countryCode: 'US',
      timezone: 'America/Chicago',
      locale: 'en-US',
      startUrl: 'http://whoami.cage.test/inspect',
      proxy: {
        mode: 'chain',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: exitUsPort,
        username: EXIT_US_USER,
        password: EXIT_US_PASS,
        relay: {
          protocol: 'socks5',
          host: '127.0.0.1',
          port: socksRelayPort,
          username: RELAY_USER,
          password: RELAY_PASS
        }
      }
    });

    const relayHitsBeforeUsActivate = socksRelay.authenticatedTunnels;
    const exitHitsBeforeUsActivate = exitUsChicago.authenticatedSessions;

    manager.switchCage(usChainProfile.id);
    const usActivatePf = await manager.activateCage(
      usChainProfile.id,
      'http://whoami.cage.test/inspect'
    );
    if (
      !usActivatePf.ok ||
      usActivatePf.blocked ||
      usActivatePf.actualCountry !== 'US' ||
      usActivatePf.timezone !== 'America/Chicago'
    ) {
      errors.push(`Failed activating 2-hop US Chicago cage: ${JSON.stringify(usActivatePf)}`);
    }

    // Verify WebContentsView loaded /inspect via Relay -> Exit US Chicago with America/Chicago timezone!
    const managedUs = manager.findManagedCage(usChainProfile.id);
    const activeUsTab = managedUs?.tabs[0];
    let webTimezoneInBrowser = '';
    let webSocksAtyp = '';
    let webViaChainOk = false;

    if (!activeUsTab) {
      errors.push('No WebContentsView tab mounted after 2-hop US cage activation');
    } else {
      const probeLoaded = await waitForCondition(async () => {
        try {
          const val = await activeUsTab.view.webContents.executeJavaScript(
            `Boolean(window.__CHAIN_PROBE__ && window.__CHAIN_PROBE__.ip)`,
            true
          );
          return Boolean(val);
        } catch {
          return false;
        }
      }, 6000);

      if (probeLoaded) {
        const webReport = (await activeUsTab.view.webContents.executeJavaScript(
          `window.__CHAIN_PROBE__`,
          true
        )) as Record<string, unknown>;
        webTimezoneInBrowser = String(webReport.browser_tz ?? '');
        webSocksAtyp = String(webReport.socks_atyp ?? '');
        webViaChainOk =
          webReport.ip === '172.56.21.44' &&
          webReport.country === 'US' &&
          webReport.timezone === 'America/Chicago' &&
          webTimezoneInBrowser === 'America/Chicago' &&
          webSocksAtyp === 'domain' &&
          webReport.socks_target_host === 'whoami.cage.test';
      }
    }
    if (!webViaChainOk) {
      errors.push(
        `WebContentsView 2-hop chain verification failed (tz=${webTimezoneInBrowser}, atyp=${webSocksAtyp})`
      );
    }

    // Boot Guest Linux 5-NS Container for the SAME 2-hop cage and verify CLI + TCP-DNS + ATYP=0x03!
    await manager.ensureCageReadyForPty(usChainProfile.id);

    const pyDnsProbe = [
      'import socket, struct',
      'ns = "198.18.0.1"',
      'for ln in open("/etc/resolv.conf"):',
      '    if ln.strip().startswith("nameserver"):',
      '        ns = ln.split()[1].strip(); break',
      'pkt = bytearray(struct.pack("!HHHHHH", 0x5151, 0x0100, 1, 0, 0, 0))',
      'for lb in "pop.chain.cage.test".split("."):',
      '    b = lb.encode(); pkt.append(len(b)); pkt.extend(b)',
      'pkt.extend(b"\\x00\\x00\\x10\\x00\\x01")',
      's = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(4.0)',
      's.sendto(bytes(pkt), (ns, 53)); resp, _ = s.recvfrom(4096); s.close()',
      'idx = 12',
      'while resp[idx] != 0: idx += 1 + resp[idx]',
      'idx += 5 + 2 + 10',
      'ln = resp[idx]; print(resp[idx+1:idx+1+ln].decode())'
    ].join('\n');

    const dnsExec = await engineClient.execInCage({
      cage_id: usChainProfile.id,
      argv: ['python3', '-c', pyDnsProbe],
      timeout_s: 8
    });
    const cliDnsTxtViaChain = (dnsExec.stdout || '').trim();
    if (
      dnsExec.exit_code !== 0 ||
      !cliDnsTxtViaChain.includes('ORD-Chicago-Chain') ||
      !cliDnsTxtViaChain.includes('via=2hop-chain') ||
      exitUsChicago.tcpDnsQueries < 1
    ) {
      errors.push(
        `Guest UDP-53 -> 2-hop TCP-53 DNS probe failed: exit=${dnsExec.exit_code}, txt=${cliDnsTxtViaChain}, stderr=${dnsExec.stderr}`
      );
    }

    const cliCurlExec = await engineClient.execInCage({
      cage_id: usChainProfile.id,
      argv: [
        'curl',
        '-fsS',
        '--max-time',
        '5',
        'http://daily-cloudcode-pa.googleapis.com/json'
      ],
      timeout_s: 8
    });
    let cliParsed: Record<string, unknown> = {};
    try {
      cliParsed = JSON.parse((cliCurlExec.stdout || '').trim()) as Record<string, unknown>;
    } catch {
      // Ignore
    }
    const cliCurlViaChainOk =
      cliCurlExec.exit_code === 0 &&
      cliParsed.ip === '172.56.21.44' &&
      cliParsed.country === 'US' &&
      cliParsed.timezone === 'America/Chicago';
    const cliObservedTargetDomain = String(cliParsed.socks_target_host ?? '');
    const cliSocksAtypUpgradedToDomain =
      cliParsed.socks_atyp === 'domain' &&
      cliObservedTargetDomain === 'daily-cloudcode-pa.googleapis.com';

    if (!cliCurlViaChainOk || !cliSocksAtypUpgradedToDomain) {
      errors.push(
        `Guest CLI curl over 2-hop chain failed or missed ATYP=0x03 upgrade: ${JSON.stringify(cliParsed)} (stderr=${cliCurlExec.stderr})`
      );
    }

    if (
      socksRelay.authenticatedTunnels <= relayHitsBeforeUsActivate + 2 ||
      exitUsChicago.authenticatedSessions <= exitHitsBeforeUsActivate + 2
    ) {
      errors.push('Relay or Exit hit counter did not increment across Web + CLI 2-hop traffic');
    }
    if (exitUsChicago.directNonRelayConnections !== 0) {
      errors.push(
        `Detected ${exitUsChicago.directNonRelayConnections} direct connections bypassing Relay!`
      );
    }

    // -------------------------------------------------------------------------
    // 4. Physical Kill Switch (< 100ms) & Relay/Exit Single-Hop Drop Zero-Leak Cut
    // -------------------------------------------------------------------------
    const usSnap = manager.getSnapshot().cages[usChainProfile.id];
    const localProxyPort = usSnap.localProxyPort;

    const hostStream = await openHostLongStreamViaLocalProxy(localProxyPort);

    await engineClient.execInCage({
      cage_id: usChainProfile.id,
      argv: ['rm', '-f', '/tmp/chain_ks.ready'],
      timeout_s: 3
    });
    const guestStreamPy = [
      'import socket, sys',
      's = socket.create_connection(("198.18.188.20", 80), timeout=4.0)',
      's.sendall(b"GET /stream HTTP/1.1\\r\\nHost: whoami.cage.test\\r\\n\\r\\n")',
      'if not s.recv(512): sys.exit(2)',
      'open("/tmp/chain_ks.ready", "w").write("1")',
      's.settimeout(10.0)',
      'while True:',
      '    try:',
      '        if not s.recv(1024): break',
      '    except OSError:',
      '        break',
      's.close()',
      'print("CHAIN_GUEST_SEVERED")'
    ].join('\n');

    const guestStreamPromise = engineClient.execInCage({
      cage_id: usChainProfile.id,
      argv: ['python3', '-c', guestStreamPy],
      timeout_s: 12
    });

    const guestStreamReady = await waitForCondition(async () => {
      const chk = await engineClient.execInCage({
        cage_id: usChainProfile.id,
        argv: ['test', '-f', '/tmp/chain_ks.ready'],
        timeout_s: 2
      });
      return chk.exit_code === 0;
    }, 3500);
    if (!guestStreamReady) {
      errors.push('Guest 2-hop long stream failed to reach ready state before Kill Switch');
    }

    let ksDispatchT0 = 0;
    const hostSeverPromise = hostStream.waitForSeverMs(() => ksDispatchT0);
    ksDispatchT0 = performance.now();
    await manager.setKillSwitch(usChainProfile.id, true);
    const [killSwitchSeverWebMs, guestStreamExec] = await Promise.all([
      hostSeverPromise,
      guestStreamPromise
    ]);
    const killSwitchSeverCliMs = performance.now() - ksDispatchT0;

    if (killSwitchSeverWebMs >= 100) {
      errors.push(`2-hop Web stream Kill Switch severing took ${killSwitchSeverWebMs.toFixed(2)}ms >= 100ms`);
    }
    if (
      killSwitchSeverCliMs >= 100 ||
      !(guestStreamExec.stdout || '').includes('CHAIN_GUEST_SEVERED')
    ) {
      errors.push(
        `2-hop Guest CLI stream Kill Switch severing took ${killSwitchSeverCliMs.toFixed(2)}ms (stdout=${guestStreamExec.stdout})`
      );
    }

    // Disengage manual Kill Switch and verify Severing Relay (Hop 1) OR Severing Exit (Hop 2) blocks Web & CLI with 0 leak!
    await manager.setKillSwitch(usChainProfile.id, false);

    // Drop Hop 1 (Relay)
    const exitHitsBeforeRelayDrop = exitUsChicago.acceptedConnections;
    await socksRelay.stop();
    const webWhenRelayDown = await hostSocks5HttpGetJson(
      localProxyPort,
      'whoami.cage.test',
      '/json',
      1500
    );
    const cliWhenRelayDown = await engineClient.execInCage({
      cage_id: usChainProfile.id,
      argv: ['curl', '-fsS', '--max-time', '2', 'http://whoami.cage.test/json'],
      timeout_s: 5
    });
    const relayDropBlockedWebAndCli =
      !webWhenRelayDown.ok &&
      cliWhenRelayDown.exit_code !== 0 &&
      exitUsChicago.acceptedConnections === exitHitsBeforeRelayDrop;
    if (!relayDropBlockedWebAndCli) {
      errors.push(
        `Dropping Hop 1 Relay did not block Web+CLI with 0 Exit bypass (webOk=${webWhenRelayDown.ok}, cliRc=${cliWhenRelayDown.exit_code}, exitBypassDelta=${exitUsChicago.acceptedConnections - exitHitsBeforeRelayDrop})`
      );
    }
    await socksRelay.start(socksRelayPort);

    // Drop Hop 2 (Exit) while Relay is up
    await exitUsChicago.stop();
    const webWhenExitDown = await hostSocks5HttpGetJson(
      localProxyPort,
      'whoami.cage.test',
      '/json',
      1500
    );
    const cliWhenExitDown = await engineClient.execInCage({
      cage_id: usChainProfile.id,
      argv: ['curl', '-fsS', '--max-time', '2', 'http://whoami.cage.test/json'],
      timeout_s: 5
    });
    const exitDropBlockedWebAndCli = !webWhenExitDown.ok && cliWhenExitDown.exit_code !== 0;
    if (!exitDropBlockedWebAndCli) {
      errors.push(
        `Dropping Hop 2 Exit did not block Web+CLI (webOk=${webWhenExitDown.ok}, cliRc=${cliWhenExitDown.exit_code})`
      );
    }
    await exitUsChicago.start(exitUsPort);

    // Verify immediate recovery once Hop 2 Exit is back
    const recoveredWeb = await hostSocks5HttpGetJson(
      localProxyPort,
      'whoami.cage.test',
      '/json',
      3000
    );
    if (!recoveredWeb.ok || recoveredWeb.json?.ip !== '172.56.21.44') {
      errors.push(`2-hop Web did not recover cleanly after Exit restart: ${JSON.stringify(recoveredWeb)}`);
    }

    // -------------------------------------------------------------------------
    // 5. Dual-Hop Keychain Zero-Plaintext Audit & Cleanup on Switch-to-Single / Delete
    // -------------------------------------------------------------------------
    const relaySecretStoredInKeychain =
      (await keychainStore.getRelayProxyPassword(usChainProfile.id)) === RELAY_PASS;
    const exitSecretStoredInKeychain =
      (await keychainStore.getProxyPassword(usChainProfile.id)) === EXIT_US_PASS;
    if (!relaySecretStoredInKeychain || !exitSecretStoredInKeychain) {
      errors.push(
        `Keychain dual-hop readback mismatch (relay=${relaySecretStoredInKeychain}, exit=${exitSecretStoredInKeychain})`
      );
    }

    // Create Custom Region `CA` (`America/Toronto` / `en-CA`) 2-hop chain cage (persisted for pass2 cold restart!)
    const caChainProfile = await manager.createCageProfile({
      name: '加拿大-Toronto双跳号',
      countryCode: 'CA',
      countryName: '加拿大 (Canada)',
      timezone: 'America/Toronto',
      locale: 'en-CA',
      startUrl: 'http://whoami.cage.test/inspect',
      proxy: {
        mode: 'chain',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: exitCaPort,
        username: EXIT_CA_USER,
        password: EXIT_CA_PASS,
        relay: {
          protocol: 'socks5',
          host: '127.0.0.1',
          port: socksRelayPort,
          username: RELAY_USER,
          password: RELAY_PASS
        }
      }
    });
    manager.switchCage(caChainProfile.id);
    const caPf = await manager.activateCage(caChainProfile.id, 'http://whoami.cage.test/inspect');
    const customCaActivatedOk =
      caPf.ok && !caPf.blocked && caPf.actualCountry === 'CA' && caPf.timezone === 'America/Toronto';
    if (!customCaActivatedOk) {
      errors.push(`Custom CA 2-hop cage activation failed: ${JSON.stringify(caPf)}`);
    }

    await sleep(300);
    await capturePng(
      mainWindow,
      ctx.screenshotDir,
      '06-light-workbench-active-ca-chain.png',
      screenshots
    );

    // Scan ALL files in userDataDir + IPC DTO snapshots for any plaintext occurrence of ANY secret!
    const allSecrets = [
      RELAY_PASS,
      HTTP_RELAY_PASS,
      EXIT_US_PASS,
      EXIT_IN_PASS,
      EXIT_CA_PASS
    ];
    const filesToScan = collectFilesRecursively(userDataDir);
    const engineArtifactsDir = path.join(userDataDir, 'engine');
    let plaintextLeaksOnDiskOrIpc = 0;
    for (const file of filesToScan) {
      if (
        file.endsWith('.ext4') ||
        file === engineArtifactsDir ||
        file.startsWith(engineArtifactsDir + path.sep)
      ) {
        continue;
      }
      const content = fs.readFileSync(file, 'utf8');
      for (const secret of allSecrets) {
        if (content.includes(secret)) {
          plaintextLeaksOnDiskOrIpc += 1;
          errors.push(`Plaintext secret leaked in disk file ${file}!`);
        }
      }
    }
    const ipcPayloads = [
      JSON.stringify(manager.getSnapshot()),
      JSON.stringify(profileStore.listProfiles())
    ];
    for (const payload of ipcPayloads) {
      for (const secret of allSecrets) {
        if (payload.includes(secret)) {
          plaintextLeaksOnDiskOrIpc += 1;
          errors.push('Plaintext secret leaked in IPC DTO snapshot!');
        }
      }
    }

    // Downgrade `usChainProfile` from `'chain'` -> `'single'` and verify Relay Keychain entry is wiped!
    await manager.updateCageProfile(
      {
        id: usChainProfile.id,
        proxy: {
          mode: 'single',
          protocol: 'mock',
          host: 'us',
          port: 0
        }
      },
      { reactivateIfActive: false }
    );
    const relaySecretCleanedOnSwitchToSingle = !(await keychainStore.hasRelayProxyPassword(
      usChainProfile.id
    ));
    if (!relaySecretCleanedOnSwitchToSingle) {
      errors.push('Relay Keychain entry was NOT cleaned up when switching from chain -> single!');
    }

    // Create a temporary chain cage and delete it to verify BOTH Keychain entries are wiped on delete
    const tempDeleteCage = await manager.createCageProfile({
      name: 'Temp Delete Chain Cage',
      countryCode: 'IN',
      proxy: {
        mode: 'chain',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: exitInPort,
        username: EXIT_IN_USER,
        password: EXIT_IN_PASS,
        relay: {
          protocol: 'socks5',
          host: '127.0.0.1',
          port: socksRelayPort,
          username: RELAY_USER,
          password: RELAY_PASS
        }
      }
    });
    await manager.deleteCageProfile(tempDeleteCage.id, { autoActivateNext: false });
    const bothSecretsCleanedOnDelete =
      !(await keychainStore.hasProxyPassword(tempDeleteCage.id)) &&
      !(await keychainStore.hasRelayProxyPassword(tempDeleteCage.id));
    if (!bothSecretsCleanedOnDelete) {
      errors.push('Keychain entries were NOT cleaned up on deleteCageProfile!');
    }

    if (ctx.stateFilePath) {
      const persisted: PersistedPass1State = {
        customCaCageId: caChainProfile.id,
        relayPort: socksRelayPort,
        relayUser: RELAY_USER,
        relayPass: RELAY_PASS,
        exitCaPort,
        exitCaUser: EXIT_CA_USER,
        exitCaPass: EXIT_CA_PASS
      };
      fs.writeFileSync(ctx.stateFilePath, JSON.stringify(persisted, null, 2) + '\n', 'utf8');
    }

    await engineClient.stopDynamicMockProxy(dynUsChicago.id).catch(() => {});
    await engineClient.stopDynamicMockProxy(dynInMumbai.id).catch(() => {});

    const noHorizontalOverflowInAnyThemeState =
      stepGeometrySingleDark.noOverflow && chainUiSnap.noOverflow && lightChainOverflowCheck;

    return finishReport(ctx.outputPath, {
      ok: errors.length === 0,
      phase: 'pass1',
      errors,
      screenshots,
      chainProxyBackend: {
        socksRelayAutoProbeOk: autoProbeUs.ok && autoProbeUs.timezone === 'America/Chicago',
        httpRelayAutoProbeOk:
          autoProbeInViaHttpRelay.ok && autoProbeInViaHttpRelay.timezone === 'Asia/Kolkata',
        socksRelayHitsAfterProbes,
        httpRelayHitsAfterProbes,
        exitUsChicagoTimezone: autoProbeUs.timezone ?? null,
        exitInKolkataTimezone: autoProbeInViaHttpRelay.timezone ?? null,
        wrongRelayAuthCode: badRelayAuthProbe.code,
        wrongExitAuthCode: badExitAuthProbe.code,
        autoRejectedOnReconnectGateway,
        webViaChainOk,
        webTimezoneInBrowser,
        webSocksAtyp,
        cliDnsTxtViaChain,
        cliCurlViaChainOk,
        cliSocksAtypUpgradedToDomain,
        cliObservedTargetDomain,
        directBypassToExitCount:
          exitUsChicago.directNonRelayConnections +
          exitInMumbai.directNonRelayConnections +
          exitCaToronto.directNonRelayConnections,
        killSwitchSeverWebMs: Number(killSwitchSeverWebMs.toFixed(2)),
        killSwitchSeverCliMs: Number(killSwitchSeverCliMs.toFixed(2)),
        relayDropBlockedWebAndCli,
        exitDropBlockedWebAndCli
      },
      keychainSecurity: {
        relaySecretStoredInKeychain,
        exitSecretStoredInKeychain,
        scannedFilesCount: filesToScan.length,
        plaintextLeaksOnDiskOrIpc,
        relaySecretCleanedOnSwitchToSingle,
        bothSecretsCleanedOnDelete
      },
      wizardUiAndCustomRegion: {
        stepOrderTopToBottomVerified,
        stepTopsPx: stepGeometrySingleDark.tops,
        chainAutoMatchFilledCountry: chainUiSnap.usSelected ? 'US' : 'MISMATCH',
        chainAutoMatchFilledTimezone: chainUiSnap.timezone,
        chainAutoMatchFilledLocale: chainUiSnap.locale,
        chainAutoMatchSuggestedName: chainUiSnap.name,
        autoMatchedTagRendered: chainUiSnap.autoTag,
        topologyPreviewSingleText: stepGeometrySingleDark.topoText,
        topologyPreviewChainText: chainUiSnap.topoText,
        customCaCageId: caChainProfile.id,
        customCaActivatedOk,
        noHorizontalOverflowInAnyThemeState
      }
    });
  } finally {
    await exitCaToronto.stop();
    await exitInMumbai.stop();
    await exitUsChicago.stop();
    await httpRelay.stop();
    await socksRelay.stop();
  }
}

function finishReport(
  outputPath: string | undefined,
  report: Step43ChainVerifyReport
): Step43ChainVerifyReport {
  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outputPath), JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
