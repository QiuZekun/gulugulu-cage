import { app, clipboard as electronClipboard, type BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import {
  translateKeychainError,
  type KeychainSecretStore
} from './keychainSecretStore';
import type { ManagedMihomoService } from './managedMihomoService';
import type { ProxyClientScanner } from './proxyClientScanner';
import {
  computeProxyServerFingerprint,
  detectProxyNodeVisionFlow,
  ProxyNodePoolService
} from './proxyNodePoolService';

// Anti-Hang Hard Rule #2: Top-level uncaughtException / unhandledRejection / 180s hard exit timer
// strictly active whenever Electron is launched with `--verify-step-5.2`.
if (
  process.argv.includes('--verify-step-5.2') ||
  process.argv.includes('--verify-step-5.2-electron')
) {
  process.on('uncaughtException', (err) => {
    console.error('[verify-step-5.2] uncaughtException:', err);
    app.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[verify-step-5.2] unhandledRejection:', reason);
    app.exit(1);
  });
  const topLevelHardTimer = setTimeout(() => {
    console.error('TIMEOUT');
    app.exit(1);
  }, 180000);
  topLevelHardTimer.unref();
}

export interface Step52VerifyContext {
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
  screenshotDir?: string;
  outputPath?: string;
}

export interface Step52VerifyReport {
  ok: boolean;
  errors: string[];
  screenshots: string[];
  appVersion: string;
  modalSegmentedAndScanner: {
    segmentedTabsVerified: boolean;
    wizardStepOrderVerified: boolean;
    discoveredTotalCount: number;
    clashVergeImportedCount: number;
    encryptedClientDisabledWithChineseHint: boolean;
    subscriptionRefreshVerified: boolean;
    countryCapsulesVerified: boolean;
    fuzzySearchVerified: boolean;
    batchLatencyTestedCount: number;
    mihomoAutoHibernatedAfterIdleSpeedTest: boolean;
    clickNodeUpdatedTopologyPreview: boolean;
  };
  hybridChainCreationAndOnline: {
    setAsRelayShortcutJumpedToChain: boolean;
    topologyPreviewBeforeProbe: string;
    topologyPreviewAfterProbe: string;
    autoMatchedCountry: string;
    autoMatchedTimezone: string;
    autoMatchedLocale: string;
    createdCageId: string;
    activatedOnline: boolean;
    webExitIp: string;
    webBrowserTimezone: string;
    cliExitIp: string;
    cliAtypDomainVerified: boolean;
    directBypassToExitCount: number;
    sidebarBadgeText: string;
    statusbarTunnelText: string;
    keychainZeroPlaintextLeak: boolean;
  };
  settingsAndStandalonePoolModal: {
    idleStatusTextBeforeActivation: string;
    runningStatusTextAfterActivation: string;
    egressNicAutoLabelVerified: boolean;
    egressNicSwitchRoundtripOk: boolean;
    standaloneModalOpenedFromSettings: boolean;
    webViewUnmountedDuringStandaloneModal: boolean;
    webViewRestoredAfterStandaloneModalClose: boolean;
    shareLinkAddedAndDeletedInStandaloneModal: boolean;
    deletedPoolNodeAmberWarningVerified: boolean;
  };
  keychainMinus25308Polish: {
    guidanceCardRendered: boolean;
    chineseGuidanceVerified: boolean;
    copiedCommandExactMatch: boolean;
  };
  chainGuardSmartTip: {
    serverFingerprintAndVisionMetadataVerified: boolean;
    legacyPoolDiskBackwardCompatVerified: boolean;
    sameEntryServerTipVerified: boolean;
    poolVsManualSameIpFingerprintMatchVerified: boolean;
    doubleVlessVisionTipVerified: boolean;
    probeHandshakeErrorHintLinkageVerified: boolean;
    sameSourceTipVerified: boolean;
    differentSourcePoolRelayManualExitNoFalseTip: boolean;
    quickSwitchToSingleExitPreservedNode: boolean;
  };
  dualThemeAndGeometryAudit: {
    topbarSingleLine45PxMax: number;
    zeroHorizontalOverflowAllStates: boolean;
    zeroSidebarCardOverflow: boolean;
    resolutionsAudited: string[];
    themesAudited: string[];
  };
}

// =============================================================================
// Embedded Loopback Mock SOCKS5 Relay & Residential Exit Responders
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
          const parsed = parseSocks5Connect(buf);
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

class LocalMockExitServer {
  private server: net.Server | null = null;
  public boundPort = 0;
  public authenticatedSessions = 0;
  public directNonRelayConnections = 0;
  private readonly activeSockets = new Set<net.Socket>();

  constructor(
    public readonly identity: MockIdentity,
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
    let targetAtyp = 'unknown';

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
          const parsed = parseSocks5Connect(buf);
          if (parsed === 'need_more') return;
          if (!parsed || parsed.cmd !== 0x01) {
            client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }
          buf = buf.subarray(parsed.consumed);
          targetHost = parsed.host;
          targetPort = parsed.port;
          targetAtyp = parsed.atyp === 0x03 ? 'domain' : parsed.atyp === 0x01 ? 'ipv4' : 'ipv6';
          this.authenticatedSessions += 1;

          // Forward local loopback delay test URL (`127.0.0.1:<delayPort>`) so mihomo latency testing succeeds offline!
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
          const reply = buildDnsReply(query, this.identity);
          const prefix = Buffer.from([(reply.length >> 8) & 0xff, reply.length & 0xff]);
          client.write(Buffer.concat([prefix, reply]));
          continue;
        }

        if (stage === 'http') {
          if (buf.length === 0) return;
          if (buf[0] === 0x16) {
            client.end();
            return;
          }
          const raw = buf.toString('latin1');
          const headerEnd = raw.indexOf('\r\n\r\n');
          if (headerEnd === -1) {
            if (buf.length > 65536) client.destroy();
            return;
          }
          const reqBlock = buf.subarray(0, headerEnd).toString('utf8');
          buf = Buffer.alloc(0);
          const firstLine = reqBlock.split('\r\n')[0] || 'GET / HTTP/1.1';
          const parts = firstLine.split(' ');
          const reqPath = parts[1] || '/';

          if (reqPath.startsWith('/generate_204')) {
            client.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
            return;
          }

          const payloadObj = {
            country: this.identity.country,
            country_code: this.identity.country,
            city: this.identity.city,
            timezone: this.identity.timezone,
            ip: this.identity.ip,
            asn: this.identity.asn,
            org: this.identity.org,
            dns_pop: this.identity.dnsPop,
            socks_atyp: targetAtyp,
            socks_target_host: targetHost,
            socks_target_port: targetPort
          };

          if (reqPath.startsWith('/inspect')) {
            const html = `<!doctype html><html><head><meta charset="utf-8"><title>Step 5.2 Hybrid Chain (${this.identity.country})</title>
<style>body{margin:0;padding:24px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#0f1218;color:#e6edf3;}
.card{border:1px solid rgba(255,255,255,0.12);border-radius:12px;padding:18px;background:#161b24;max-width:560px;}
.tag{display:inline-block;padding:3px 8px;border-radius:6px;background:rgba(48,209,88,0.16);color:#30d158;font-size:12px;font-weight:600;margin-bottom:8px;}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#79c0ff;}</style></head>
<body><div class="card"><div class="tag">2-Hop Hybrid Chain Verified</div>
<h3 style="margin:4px 0 10px 0;">${this.identity.country} · ${this.identity.city} (${this.identity.ip})</h3>
<div style="font-size:13px;line-height:1.6;opacity:0.86;">
<div>Exit ASN: <code>${this.identity.org}</code></div>
<div>IANA Timezone: <code id="tz-out"></code></div>
<div>SOCKS5 Target: <code>${targetHost} (${targetAtyp})</code></div>
</div></div>
<script>
const server = ${JSON.stringify(payloadObj)};
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
document.getElementById('tz-out').textContent = tz;
window.__CHAIN_PROBE__ = Object.assign({}, server, {
  browser_tz: tz,
  navigator_language: navigator.language,
  user_agent: navigator.userAgent
});
</script></body></html>`;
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

// =============================================================================
// Async & DOM Verification Helpers
// =============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
  pollMs = 45
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) {
        return true;
      }
    } catch {
      // Ignore transient renderer eval error
    }
    await sleep(pollMs);
  }
  try {
    return Boolean(await predicate());
  } catch {
    return false;
  }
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
  await settleFrames(win, 160);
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
      return document.documentElement.getAttribute('data-theme');
    })()`,
    true
  );
  await settleFrames(win, 130);
}

function collectFilesRecursively(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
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

async function auditWindowGeometry(win: BrowserWindow): Promise<{
  topbarHeight: number;
  noHorizontalOverflow: boolean;
  noSidebarCardOverflow: boolean;
}> {
  return (await win.webContents.executeJavaScript(
    `(() => {
      const topbar = document.querySelector('.workbench-topbar');
      const topbarH = topbar ? Math.round(topbar.getBoundingClientRect().height) : 0;
      const docNoOverflow = document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1;
      const modalPanel = document.querySelector('.modal-overlay .modal-panel');
      const modalNoOverflow = !modalPanel || modalPanel.scrollWidth <= modalPanel.clientWidth + 1;
      const settingsPop = document.querySelector('[data-testid="workbench-settings-popover"].is-open');
      const popNoOverflow = !settingsPop || settingsPop.scrollWidth <= settingsPop.clientWidth + 1;
      const cards = [...document.querySelectorAll('.cage-card')];
      const cardsOk = cards.every((c) => {
        const r = c.getBoundingClientRect();
        return r.height <= 56 && c.scrollWidth <= c.clientWidth + 2;
      });
      return {
        topbarHeight: topbarH,
        noHorizontalOverflow: Boolean(docNoOverflow && modalNoOverflow && popNoOverflow),
        noSidebarCardOverflow: cardsOk
      };
    })()`,
    true
  )) as {
    topbarHeight: number;
    noHorizontalOverflow: boolean;
    noSidebarCardOverflow: boolean;
  };
}

// =============================================================================
// Main Step 5.2 Verification Runner
// =============================================================================

export async function runStep52Verification(
  ctx: Step52VerifyContext
): Promise<Step52VerifyReport> {
  const errors: string[] = [];
  const screenshots: string[] = [];
  const {
    mainWindow,
    engineClient,
    manager,
    profileStore,
    keychainStore,
    scanner,
    mihomoService,
    repoRoot,
    userDataDir
  } = ctx;

  // Read desktop/package.json version to confirm 1.1.0 bump
  let appVersion = 'unknown';
  try {
    const pkgRaw = fs.readFileSync(path.join(repoRoot, 'desktop', 'package.json'), 'utf8');
    appVersion = String((JSON.parse(pkgRaw) as { version?: string }).version ?? 'unknown');
  } catch (err) {
    errors.push(`Failed reading desktop/package.json: ${String(err)}`);
  }
  const verMatch = /^(\d+)\.(\d+)\.(\d+)/.exec(appVersion);
  const verAtLeast110 = Boolean(
    verMatch &&
      (Number(verMatch[1]) > 1 ||
        (Number(verMatch[1]) === 1 && Number(verMatch[2]) >= 1))
  );
  if (!verAtLeast110) {
    errors.push(`Expected desktop/package.json version to be >= '1.1.0', got '${appVersion}'`);
  }

  // Enable loopback upstream proxies & offline delay test server for deterministic offline E2E
  process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM = '1';
  process.env.GULUGULU_MIHOMO_DISABLE_NIC_BIND = '1';

  const HK_RELAY_USER = 'verge_hk_u';
  const HK_RELAY_PASS = 'Verge_HK_Secret_#5201!';
  const POOL_EXIT_USER = 'verge_pool_u';
  const POOL_EXIT_PASS = 'Verge_Pool_Secret_#5202!';
  const MANUAL_ISP_USER = 'isp_mumbai_52';
  const MANUAL_ISP_PASS = 'ISP_Mumbai_KeychainOnly_#5299!';

  const hkRelayServer = new LocalMockRelayServer(HK_RELAY_USER, HK_RELAY_PASS);
  const inPoolExitServer = new LocalMockExitServer({
    country: 'IN',
    city: 'Mumbai',
    timezone: 'Asia/Kolkata',
    ip: '103.21.244.51',
    asn: 'AS45609',
    org: 'AS45609 Airtel Pool',
    dnsPop: 'BOM-Pool',
    resolvedTargetIPv4: '198.18.188.51',
    username: POOL_EXIT_USER,
    password: POOL_EXIT_PASS
  });
  const usPoolExitServer = new LocalMockExitServer({
    country: 'US',
    city: 'Los Angeles',
    timezone: 'America/Los_Angeles',
    ip: '172.56.21.52',
    asn: 'AS7922',
    org: 'AS7922 Comcast Pool',
    dnsPop: 'LAX-Pool',
    resolvedTargetIPv4: '198.18.188.52',
    username: POOL_EXIT_USER,
    password: POOL_EXIT_PASS
  });
  const manualInResidentialExit = new LocalMockExitServer(
    {
      country: 'IN',
      city: 'Mumbai',
      timezone: 'Asia/Kolkata',
      ip: '103.21.244.77',
      asn: 'AS55836',
      org: 'AS55836 Reliance Jio Residential ISP',
      dnsPop: 'BOM-Jio-ISP',
      resolvedTargetIPv4: '198.18.188.77',
      username: MANUAL_ISP_USER,
      password: MANUAL_ISP_PASS
    },
    [hkRelayServer.outboundLocalPorts]
  );

  let delay204Server: http.Server | null = null;
  let subHttpServer: http.Server | null = null;
  let vergeSubscriptionYaml = '';

  let topbarSingleLine45PxMax = 0;
  let zeroHorizontalOverflowAllStates = true;
  let zeroSidebarCardOverflow = true;

  const recordGeometry = async (tag: string) => {
    const g = await auditWindowGeometry(mainWindow);
    if (g.topbarHeight > topbarSingleLine45PxMax) {
      topbarSingleLine45PxMax = g.topbarHeight;
    }
    if (g.topbarHeight > 46 || g.topbarHeight < 40) {
      errors.push(`[${tag}] Topbar height violated 45px single-line rule: ${g.topbarHeight}px`);
    }
    if (!g.noHorizontalOverflow) {
      zeroHorizontalOverflowAllStates = false;
      errors.push(`[${tag}] Detected horizontal overflow!`);
    }
    if (!g.noSidebarCardOverflow) {
      zeroSidebarCardOverflow = false;
      errors.push(`[${tag}] Detected sidebar card height/width overflow!`);
    }
  };

  try {
    const hkRelayPort = await hkRelayServer.start();
    const inPoolPort = await inPoolExitServer.start();
    const usPoolPort = await usPoolExitServer.start();
    const manualInIspPort = await manualInResidentialExit.start();

    delay204Server = http.createServer((req, res) => {
      if ((req.url ?? '').startsWith('/generate_204')) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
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

    vergeSubscriptionYaml = [
      'mixed-port: 7897',
      'tun:',
      '  enable: true',
      'proxies:',
      `  - { name: "🇭🇰 HK-IEPL-01", type: socks5, server: 127.0.0.1, port: ${hkRelayPort}, username: "${HK_RELAY_USER}", password: "${HK_RELAY_PASS}" }`,
      `  - { name: "🇭🇰 HK-BGP-02", type: socks5, server: 127.0.0.1, port: ${hkRelayPort}, username: "${HK_RELAY_USER}", password: "${HK_RELAY_PASS}" }`,
      `  - { name: "🇮🇳 IN-Mumbai-01", type: socks5, server: 127.0.0.1, port: ${inPoolPort}, username: "${POOL_EXIT_USER}", password: "${POOL_EXIT_PASS}" }`,
      `  - { name: "🇺🇸 US-LA-01", type: socks5, server: 127.0.0.1, port: ${usPoolPort}, username: "${POOL_EXIT_USER}", password: "${POOL_EXIT_PASS}" }`,
      `  - { name: "🇺🇸 US-Dallas-02", type: socks5, server: 127.0.0.1, port: ${usPoolPort}, username: "${POOL_EXIT_USER}", password: "${POOL_EXIT_PASS}" }`,
      `  - { name: "🇯🇵 JP-Tokyo-01", type: socks5, server: 127.0.0.1, port: ${hkRelayPort}, username: "${HK_RELAY_USER}", password: "${HK_RELAY_PASS}" }`,
      `  - { name: "🇸🇬 SG-Core-01", type: socks5, server: 127.0.0.1, port: ${hkRelayPort}, username: "${HK_RELAY_USER}", password: "${HK_RELAY_PASS}" }`
    ].join('\n');

    subHttpServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' });
      res.end(vergeSubscriptionYaml);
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

    // Seed isolated simulated macOS proxy client home directory:
    // 1. Clash Verge Rev active profile with subscription URL + 7 multi-country nodes
    // 2. FlClash FLEN-encrypted profile to verify disabled button + Chinese migration guidance
    const fakeHomeDir = path.join(userDataDir, 'mock-macos-client-home');
    const vergeRoot = path.join(
      fakeHomeDir,
      'Library',
      'Application Support',
      'io.github.clash-verge-rev.clash-verge-rev'
    );
    fs.mkdirSync(path.join(vergeRoot, 'profiles'), { recursive: true });
    fs.writeFileSync(
      path.join(vergeRoot, 'profiles.yaml'),
      [
        'current: verge_main',
        'items:',
        '  - uid: verge_main',
        '    type: remote',
        '    name: 主力多国专线',
        '    file: verge_main.yaml',
        `    url: "http://127.0.0.1:${subPort}/sub.yaml"`
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(vergeRoot, 'profiles', 'verge_main.yaml'),
      vergeSubscriptionYaml + '\n',
      'utf8'
    );

    const flclashProfilesDir = path.join(
      fakeHomeDir,
      'Library',
      'Application Support',
      'com.follow',
      'FlClash',
      'profiles'
    );
    fs.mkdirSync(flclashProfilesDir, { recursive: true });
    fs.writeFileSync(
      path.join(flclashProfilesDir, 'corp_locked.yaml'),
      Buffer.concat([Buffer.from('FLEN', 'ascii'), Buffer.from([0x01, 0x02, 0x99, 0xfe, 0xaa, 0xbb])])
    );

    scanner.setTestScanOverrides({
      homeDir: fakeHomeDir,
      allowLoopbackForTesting: true
    });

    if (!mainWindow.isVisible()) {
      mainWindow.showInactive();
    }
    mainWindow.setContentSize(1440, 900);
    await sleep(220);

    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="new-cage-btn"]'))`,
          true
        ),
      5000
    );

    // Dismiss initial preflight visualizer hold if active so WebContentsView mounts cleanly
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="preflight-skip-btn"]')?.click(); true;`,
      true
    );
    await sleep(160);

    await setReactTheme(mainWindow, 'dark');

    // =========================================================================
    // 0. Check Global Settings Idle `mihomo` State Before Any Pool Cage Exists
    // =========================================================================
    if (mihomoService.getEngineStatus().running) {
      errors.push('Expected managed mihomo to be idle (0 process) when all cages use manual/mock proxies');
    }

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="settings-mihomo-status-text"]')?.textContent?.includes('按需休眠'))`,
          true
        ),
      3500
    );
    const idleStatusTextBeforeActivation = String(
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="settings-mihomo-status-text"]')?.textContent?.trim() ?? ''`,
        true
      )
    );
    if (!idleStatusTextBeforeActivation.includes('按需休眠 (0 MB)')) {
      errors.push(
        `Expected idle mihomo settings text to contain '按需休眠 (0 MB)', got '${idleStatusTextBeforeActivation}'`
      );
    }
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-popover-backdrop"]')?.click(); true;`,
      true
    );
    await sleep(100);

    // =========================================================================
    // 1. Open New Cage Modal & Verify 3-State Segmented Control + Client Scanner
    // =========================================================================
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
      3500
    );
    if (!modalOpened) {
      errors.push('Failed opening [data-testid="profile-modal"]');
    }

    const segAudit = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const tImport = document.querySelector('[data-testid="modal-proxy-mode-import"]')?.textContent?.trim();
        const tSingle = document.querySelector('[data-testid="modal-proxy-mode-single"]')?.textContent?.trim();
        const tChain = document.querySelector('[data-testid="modal-proxy-mode-chain"]')?.textContent?.trim();
        const s1 = document.querySelector('[data-testid="modal-step-basic"]')?.getBoundingClientRect();
        const s2 = document.querySelector('[data-testid="modal-step-proxy"]')?.getBoundingClientRect();
        const s3 = document.querySelector('[data-testid="modal-step-region"]')?.getBoundingClientRect();
        const s4 = document.querySelector('[data-testid="modal-workspace-mounts-section"]')?.getBoundingClientRect();
        return {
          tabsOk: tImport === '订阅导入' && tSingle === '单节点' && tChain === '链式代理',
          orderOk: Boolean(s1 && s2 && s3 && s4 && s1.top < s2.top && s2.top < s3.top && s3.top < s4.top)
        };
      })()`,
      true
    )) as { tabsOk: boolean; orderOk: boolean };

    if (!segAudit.tabsOk) {
      errors.push('3-state segmented control labels did not match 订阅导入 | 单节点 | 链式代理');
    }
    if (!segAudit.orderOk) {
      errors.push('Wizard 1->2->3->4 vertical step order broken');
    }

    // Switch to Tab 1: `订阅导入` and trigger client scan
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="modal-proxy-mode-import"]')?.click(); true;`,
      true
    );
    const scannedReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `document.querySelectorAll('[data-testid^="pool-discovered-item-"]').length >= 2`,
          true
        ),
      4500
    );
    if (!scannedReady) {
      errors.push('Client scanner in 订阅导入 did not discover simulated Clash Verge Rev + FlClash configs');
    }

    const discoveredDomAudit = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const rows = [...document.querySelectorAll('[data-testid^="pool-discovered-item-"]')];
        let vergeBtnId = '';
        let vergeRefreshableShown = false;
        let encryptedDisabledAndChinese = false;
        for (const r of rows) {
          const client = r.getAttribute('data-client-name') || '';
          const txt = r.textContent || '';
          const btn = r.querySelector('button[data-testid^="pool-import-client-"]');
          if (client.includes('Clash Verge')) {
            vergeBtnId = btn?.getAttribute('data-testid') || '';
            vergeRefreshableShown = txt.includes('可导入 7 个节点') && txt.includes('保留订阅链接');
          }
          if (client.includes('FlClash')) {
            encryptedDisabledAndChinese = Boolean(btn?.disabled) && txt.includes('FLEN') && txt.includes('加密');
          }
        }
        return {
          count: rows.length,
          vergeBtnId,
          vergeRefreshableShown,
          encryptedDisabledAndChinese
        };
      })()`,
      true
    )) as {
      count: number;
      vergeBtnId: string;
      vergeRefreshableShown: boolean;
      encryptedDisabledAndChinese: boolean;
    };

    if (!discoveredDomAudit.vergeBtnId || !discoveredDomAudit.vergeRefreshableShown) {
      errors.push(`Clash Verge Rev row metadata incomplete: ${JSON.stringify(discoveredDomAudit)}`);
    }
    if (!discoveredDomAudit.encryptedDisabledAndChinese) {
      errors.push('Encrypted FlClash FLEN row was not disabled with Chinese guidance');
    }

    // Click `导入此配置` on Clash Verge Rev!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="${discoveredDomAudit.vergeBtnId}"]')?.click(); true;`,
      true
    );

    const importedNodesReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `document.querySelectorAll('[data-testid^="pool-node-item-"]').length === 7`,
          true
        ),
      4500
    );
    if (!importedNodesReady) {
      errors.push('One-click import did not populate 7 nodes into pool-node-list');
    }

    // Test `↻ 刷新订阅` button on the imported Clash Verge Rev source!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid^="pool-refresh-source-"]')?.click(); true;`,
      true
    );
    const subscriptionRefreshVerified = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="pool-feedback-banner"]')?.textContent?.includes('已刷新'))`,
          true
        ),
      4000
    );
    if (!subscriptionRefreshVerified) {
      errors.push('Subscription refresh button did not complete cleanly');
    }

    // Verify country flag filter capsules (`全部 7`, `🇮🇳 印度 1`, `🇭🇰 香港 2`, `🇺🇸 美国 2`, etc.)
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="pool-country-IN"]')?.click(); true;`,
      true
    );
    await sleep(60);
    const inFilteredCount = Number(
      await mainWindow.webContents.executeJavaScript(
        `document.querySelectorAll('[data-testid^="pool-node-item-"]').length`,
        true
      )
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="pool-country-ALL"]')?.click(); true;`,
      true
    );
    await sleep(60);
    const allResetCount = Number(
      await mainWindow.webContents.executeJavaScript(
        `document.querySelectorAll('[data-testid^="pool-node-item-"]').length`,
        true
      )
    );
    const countryCapsulesVerified = inFilteredCount === 1 && allResetCount === 7;
    if (!countryCapsulesVerified) {
      errors.push(
        `Country capsule filtering mismatch (IN=${inFilteredCount}, ALL=${allResetCount})`
      );
    }

    // Verify keyword fuzzy search (`pool-search-input`)
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('[data-testid="pool-search-input"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter.call(el, 'IEPL');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
      true
    );
    await sleep(60);
    const searchHitCount = Number(
      await mainWindow.webContents.executeJavaScript(
        `document.querySelectorAll('[data-testid^="pool-node-item-"]').length`,
        true
      )
    );
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="pool-search-clear-btn"]')?.click(); true;`,
      true
    );
    await sleep(60);
    const afterClearCount = Number(
      await mainWindow.webContents.executeJavaScript(
        `document.querySelectorAll('[data-testid^="pool-node-item-"]').length`,
        true
      )
    );
    const fuzzySearchVerified = searchHitCount === 1 && afterClearCount === 7;
    if (!fuzzySearchVerified) {
      errors.push(
        `Search box filtering mismatch (IEPL=${searchHitCount}, cleared=${afterClearCount})`
      );
    }

    // Click `⚡ 批量测速` (`pool-batch-latency-btn`) and verify all 7 nodes get measured latency badges!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="pool-batch-latency-btn"]')?.click(); true;`,
      true
    );
    const latencyFinished = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `(() => {
            const pills = [...document.querySelectorAll('[data-testid^="pool-node-latency-"]')];
            return pills.length === 7 && pills.every((p) => (p.textContent || '').includes('ms'));
          })()`,
          true
        ),
      15000
    );
    const batchLatencyTestedCount = Number(
      await mainWindow.webContents.executeJavaScript(
        `[...document.querySelectorAll('[data-testid^="pool-node-latency-"]')].filter((p) => (p.textContent || '').includes('ms')).length`,
        true
      )
    );
    if (!latencyFinished || batchLatencyTestedCount !== 7) {
      errors.push(`Expected 7 measured latency pills after batch speed test, got ${batchLatencyTestedCount}`);
    }

    // Verify mihomo auto-hibernates back to 0 process when 0 pool cages are active!
    const mihomoAutoHibernatedAfterIdleSpeedTest = await waitForCondition(
      () => mihomoService.getEngineStatus().running === false,
      4000
    );
    if (!mihomoAutoHibernatedAfterIdleSpeedTest) {
      errors.push('Managed mihomo did not auto-hibernate after batch speed test with 0 active pool cages');
    }

    // Click the India node row to select as single exit and verify topology preview updates!
    const clickNodeUpdatedTopologyPreview = Boolean(
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const inRow = document.querySelector('[data-node-country="IN"]');
          inRow?.click();
          return true;
        })()`,
        true
      )
    );
    await sleep(80);
    const singlePoolTopoText = String(
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-topology-preview"]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? ''`,
        true
      )
    );
    if (!singlePoolTopoText.includes('IN-Mumbai-01') || !singlePoolTopoText.includes('Cage')) {
      errors.push(`Clicking node in 订阅导入 did not update topology preview: '${singlePoolTopoText}'`);
    }

    // Expand client scanner briefly so Dark & Light screenshots of `订阅导入` showcase BOTH
    // local client scanner (with Clash Verge Rev + encrypted FlClash hint) AND flag capsules + measured latency pills!
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="pool-scanner-toggle-btn"]');
        if (btn && btn.getAttribute('aria-expanded') === 'false') {
          btn.click();
        }
        return true;
      })()`,
      true
    );
    await sleep(90);

    await recordGeometry('dark-1440-modal-import');
    await capturePng(mainWindow, ctx.screenshotDir, '01-dark-1440-modal-import.png', screenshots);

    mainWindow.setContentSize(1080, 680);
    await sleep(160);
    await recordGeometry('dark-1080-modal-import');
    await capturePng(mainWindow, ctx.screenshotDir, '02-dark-1080-modal-import.png', screenshots);

    await setReactTheme(mainWindow, 'light');
    await recordGeometry('light-1080-modal-import');
    await capturePng(mainWindow, ctx.screenshotDir, '03-light-1080-modal-import.png', screenshots);

    mainWindow.setContentSize(1440, 900);
    await sleep(160);
    await recordGeometry('light-1440-modal-import');
    await capturePng(mainWindow, ctx.screenshotDir, '04-light-1440-modal-import.png', screenshots);

    await setReactTheme(mainWindow, 'dark');

    // =========================================================================
    // 2. Switch to `链式代理` via `设为中转` on `🇭🇰 HK-IEPL-01` -> Manual Residential SOCKS5 Exit (`🇮🇳 Mumbai`)
    // =========================================================================
    // Pre-select JP preset & clear name so auto-probe proves automatic country + Asia/Kolkata matching
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const setNativeVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('Missing ' + sel);
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setNativeVal('[data-testid="modal-name-input"]', '');
        document.querySelector('[data-testid="modal-preset-JP"]')?.click();
        return true;
      })()`,
      true
    );
    await sleep(60);

    // Click `设为中转` on `🇭🇰 HK-IEPL-01`!
    const setRelayClicked = Boolean(
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const hkRow = [...document.querySelectorAll('[data-node-country="HK"]')].find((el) =>
            (el.textContent || '').includes('HK-IEPL-01')
          );
          const relayBtn = hkRow?.querySelector('button[data-testid^="pool-node-set-relay-"]');
          relayBtn?.click();
          return Boolean(relayBtn);
        })()`,
        true
      )
    );
    await sleep(100);

    const setAsRelayShortcutJumpedToChain = Boolean(
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const chainActive = document.querySelector('[data-testid="modal-proxy-mode-chain"]')?.getAttribute('aria-selected') === 'true';
          const relaySummary = document.querySelector('[data-testid="modal-relay-pool-summary"]')?.textContent || '';
          return chainActive && relaySummary.includes('HK-IEPL-01');
        })()`,
        true
      )
    );
    if (!setRelayClicked || !setAsRelayShortcutJumpedToChain) {
      errors.push('Clicking 设为中转 on HK-IEPL-01 did not seamlessly jump to 链式代理 with Hop 1 prefilled');
    }

    // Configure Hop 2 Exit as Manual Local Mock Residential SOCKS5 (`127.0.0.1:<manualInIspPort>`)
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="modal-exit-source-manual"]')?.click();
        return true;
      })()`,
      true
    );
    await sleep(60);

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
        setNativeVal('[data-testid="modal-exit-protocol"]', 'socks5');
        setNativeVal('[data-testid="modal-exit-host"]', '127.0.0.1');
        setNativeVal('[data-testid="modal-exit-port"]', ${JSON.stringify(String(manualInIspPort))});
        setNativeVal('[data-testid="modal-exit-username"]', ${JSON.stringify(MANUAL_ISP_USER)});
        setNativeVal('[data-testid="modal-exit-password"]', ${JSON.stringify(MANUAL_ISP_PASS)});
        setNativeVal('[data-testid="modal-start-url-input"]', 'http://probe.cage.test/inspect');
        return true;
      })()`,
      true
    );
    await sleep(60);

    const topologyPreviewBeforeProbe = String(
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-topology-preview"]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? ''`,
        true
      )
    );
    if (
      !topologyPreviewBeforeProbe.includes('HK-IEPL-01') ||
      !topologyPreviewBeforeProbe.includes(`127.0.0.1:${manualInIspPort} (SOCKS5)`)
    ) {
      errors.push(
        `Hybrid chain topology preview before probe mismatch: '${topologyPreviewBeforeProbe}'`
      );
    }

    const hybridChainFalseGuardTip = Boolean(
      await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="modal-chain-guard-tip"]'))`,
        true
      )
    );
    if (hybridChainFalseGuardTip) {
      errors.push(
        'Unexpected false-positive modal-chain-guard-tip on Pool Relay x Manual Residential SOCKS5 Exit hybrid chain!'
      );
    }

    // Click `⚡ 检测节点并自动匹配地区与时区`!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="modal-auto-probe-btn"]')?.click(); true;`,
      true
    );

    const hybridProbeOk = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="modal-probe-result"].ok'))`,
          true
        ),
      10000
    );
    if (!hybridProbeOk) {
      const errBanner = await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-probe-result"]')?.textContent ?? document.querySelector('[data-testid="modal-error-banner"]')?.textContent ?? 'none'`,
        true
      );
      errors.push(`Hybrid chain auto-probe did not succeed: ${String(errBanner)}`);
    }

    const hybridFormSnap = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const val = (sel) => document.querySelector(sel)?.value ?? '';
        return {
          inSelected: Boolean(document.querySelector('[data-testid="modal-preset-IN"].selected')),
          timezone: val('[data-testid="modal-timezone-input"]'),
          locale: val('[data-testid="modal-locale-input"]'),
          autoTag: Boolean(document.querySelector('[data-testid="modal-region-auto-matched-tag"]')),
          topo: (document.querySelector('[data-testid="modal-topology-preview"]')?.textContent ?? '').replace(/\\s+/g, ' ').trim()
        };
      })()`,
      true
    )) as {
      inSelected: boolean;
      timezone: string;
      locale: string;
      autoTag: boolean;
      topo: string;
    };

    if (
      !hybridFormSnap.inSelected ||
      hybridFormSnap.timezone !== 'Asia/Kolkata' ||
      hybridFormSnap.locale !== 'en-IN' ||
      !hybridFormSnap.autoTag
    ) {
      errors.push(`Hybrid chain auto-match region mismatch: ${JSON.stringify(hybridFormSnap)}`);
    }

    // Capture Dark & Light screenshots of `链式代理混搭` at 1440×900 and 1080×680
    await recordGeometry('dark-1440-modal-hybrid-chain');
    await capturePng(
      mainWindow,
      ctx.screenshotDir,
      '05-dark-1440-modal-hybrid-chain.png',
      screenshots
    );

    mainWindow.setContentSize(1080, 680);
    await sleep(160);
    await recordGeometry('dark-1080-modal-hybrid-chain');
    await capturePng(
      mainWindow,
      ctx.screenshotDir,
      '06-dark-1080-modal-hybrid-chain.png',
      screenshots
    );

    await setReactTheme(mainWindow, 'light');
    await recordGeometry('light-1080-modal-hybrid-chain');
    await capturePng(
      mainWindow,
      ctx.screenshotDir,
      '07-light-1080-modal-hybrid-chain.png',
      screenshots
    );

    mainWindow.setContentSize(1440, 900);
    await sleep(160);
    await recordGeometry('light-1440-modal-hybrid-chain');
    await capturePng(
      mainWindow,
      ctx.screenshotDir,
      '08-light-1440-modal-hybrid-chain.png',
      screenshots
    );

    await setReactTheme(mainWindow, 'dark');

    // Save & Create the Hybrid Chain Cage via UI `modal-save-btn`!
    const existingCageIds = new Set(Object.keys(manager.getSnapshot().cages));
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="modal-save-btn"]')?.click(); true;`,
      true
    );

    const modalClosedAfterSave = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `!document.querySelector('[data-testid="profile-modal"]')`,
          true
        ),
      6000
    );
    if (!modalClosedAfterSave) {
      const saveErr = await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-error-banner"]')?.textContent ?? 'still open'`,
        true
      );
      errors.push(`Profile modal did not close after saving hybrid chain cage: ${String(saveErr)}`);
    }

    const newCageId =
      Object.keys(manager.getSnapshot().cages).find((id) => !existingCageIds.has(id)) ?? '';
    if (!newCageId) {
      errors.push('Newly saved hybrid chain cage was not found in CageBrowserManager snapshot');
    }

    const activatedOnline = await waitForCondition(() => {
      const c = manager.getSnapshot().cages[newCageId];
      return Boolean(c && c.preflightStatus === 'passed');
    }, 12000);
    if (!activatedOnline) {
      errors.push(
        `Hybrid chain cage '${newCageId}' failed online preflight activation: ${JSON.stringify(
          manager.getSnapshot().cages[newCageId]?.lastPreflight
        )}`
      );
    }

    // Dismiss passed-hold visualizer if visible so WebContentsView mounts immediately
    await sleep(180);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="preflight-skip-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(() => manager.getSnapshot().webViewMounted === true, 4000);

    // Verify WebContentsView loaded through Pool Relay -> Manual Residential Exit
    let webExitIp = '';
    let webBrowserTimezone = '';
    const managedNewCage = manager.findManagedCage(newCageId);
    const activeTab = managedNewCage?.tabs[0];
    if (!activeTab) {
      errors.push('No WebContentsView tab mounted for hybrid chain cage');
    } else {
      const webProbeLoaded = await waitForCondition(async () => {
        try {
          return Boolean(
            await activeTab.view.webContents.executeJavaScript(
              `Boolean(window.__CHAIN_PROBE__ && window.__CHAIN_PROBE__.ip)`,
              true
            )
          );
        } catch {
          return false;
        }
      }, 6000);
      if (webProbeLoaded) {
        const webProbe = (await activeTab.view.webContents.executeJavaScript(
          `window.__CHAIN_PROBE__`,
          true
        )) as Record<string, unknown>;
        webExitIp = String(webProbe.ip ?? '');
        webBrowserTimezone = String(webProbe.browser_tz ?? '');
      }
    }
    if (webExitIp !== '103.21.244.77' || webBrowserTimezone !== 'Asia/Kolkata') {
      errors.push(
        `Hybrid chain WebContentsView probe mismatch (ip=${webExitIp}, tz=${webBrowserTimezone})`
      );
    }

    // Verify Guest Linux 5-NS Container CLI ALSO traverses the exact same 2-hop hybrid chain!
    let cliExitIp = '';
    let cliAtypDomainVerified = false;
    if (newCageId) {
      await manager.ensureCageReadyForPty(newCageId);
      const cliExec = await engineClient.execInCage({
        cage_id: newCageId,
        argv: [
          'curl',
          '-fsS',
          '--max-time',
          '5',
          'http://daily-cloudcode-pa.googleapis.com/json'
        ],
        timeout_s: 8
      });
      if (cliExec.exit_code === 0) {
        try {
          const parsed = JSON.parse((cliExec.stdout || '').trim()) as Record<string, unknown>;
          cliExitIp = String(parsed.ip ?? '');
          cliAtypDomainVerified =
            parsed.socks_atyp === 'domain' &&
            parsed.socks_target_host === 'daily-cloudcode-pa.googleapis.com';
        } catch {
          // Ignore parse error
        }
      }
      if (cliExitIp !== '103.21.244.77' || !cliAtypDomainVerified) {
        errors.push(
          `Hybrid chain Guest CLI probe mismatch (ip=${cliExitIp}, atypDomain=${cliAtypDomainVerified}, stderr=${cliExec.stderr})`
        );
      }
    }

    if (manualInResidentialExit.directNonRelayConnections !== 0) {
      errors.push(
        `Detected ${manualInResidentialExit.directNonRelayConnections} direct connections bypassing mihomo pool relay!`
      );
    }

    // Check Sidebar Card & Statusbar Protocol Badge Adaptation (`CHAIN · HK-IEPL-01` & `CHAIN · HK-IEPL-01→SOCKS5`)
    const badgeTexts = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const cardBadge = document.querySelector('[data-testid="cage-proto-badge-${newCageId}"]')?.textContent?.trim() ?? '';
        const statusTunnel = document.querySelector('.status-tunnel-text')?.textContent?.replace(/\\s+/g, ' ').trim() ?? '';
        return { cardBadge, statusTunnel };
      })()`,
      true
    )) as { cardBadge: string; statusTunnel: string };

    if (!badgeTexts.cardBadge.includes('CHAIN')) {
      errors.push(`Expected sidebar badge to show CHAIN, got '${badgeTexts.cardBadge}'`);
    }
    if (!badgeTexts.statusTunnel.includes('CHAIN')) {
      errors.push(`Expected statusbar tunnel label to show CHAIN, got '${badgeTexts.statusTunnel}'`);
    }

    // Audit zero plaintext secrets in userDataDir (excluding our mock-macos-client-home fixture) & IPC snapshots
    const secretsToAudit = [HK_RELAY_PASS, POOL_EXIT_PASS, MANUAL_ISP_PASS];
    let keychainZeroPlaintextLeak = true;
    const ipcStrings = [
      JSON.stringify(manager.getSnapshot()),
      JSON.stringify(profileStore.listProfiles()),
      JSON.stringify(ctx.poolService.getSnapshot())
    ];
    for (const payload of ipcStrings) {
      for (const sec of secretsToAudit) {
        if (payload.includes(sec)) {
          keychainZeroPlaintextLeak = false;
          errors.push('Plaintext proxy secret leaked in IPC snapshot!');
        }
      }
    }
    const mihomoRuntimeDir = path.join(userDataDir, 'mihomo');
    const engineArtifactsDir = path.join(userDataDir, 'engine');
    for (const file of collectFilesRecursively(userDataDir)) {
      if (
        file.endsWith('.ext4') ||
        file === engineArtifactsDir ||
        file.startsWith(engineArtifactsDir + path.sep)
      ) {
        continue;
      }
      if (
        file.startsWith(fakeHomeDir) ||
        file.startsWith(mihomoRuntimeDir) ||
        file.includes('proxy-pool-secrets')
      ) {
        if (file.endsWith('runtime.yaml')) {
          const modeOct = (fs.statSync(file).mode & 0o777).toString(8).padStart(4, '0');
          if (modeOct !== '0600') {
            keychainZeroPlaintextLeak = false;
            errors.push(`Expected mihomo runtime.yaml mode 0600, got ${modeOct}`);
          }
        }
        continue;
      }
      const raw = fs.readFileSync(file, 'utf8');
      if (raw.includes(MANUAL_ISP_PASS)) {
        keychainZeroPlaintextLeak = false;
        errors.push(`Manual residential exit password leaked to disk file ${file}!`);
      }
    }

    // =========================================================================
    // 3. Global Settings `⚙️` Live `mihomo` Running Status + Egress NIC + Standalone Node Pool Modal
    // =========================================================================
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
      true
    );

    const runningStatusReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="settings-mihomo-status-text"]')?.textContent?.includes('运行中'))`,
          true
        ),
      4000
    );
    const settingsAudit = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const statusTxt = document.querySelector('[data-testid="settings-mihomo-status-text"]')?.textContent?.trim() ?? '';
        const nicSel = document.querySelector('[data-testid="settings-egress-nic-select"]');
        const options = nicSel ? [...nicSel.options].map((o) => ({ val: o.value, text: o.textContent || '' })) : [];
        const poolBtnTxt = document.querySelector('[data-testid="settings-open-proxy-pool-btn"]')?.textContent?.trim() ?? '';
        return { statusTxt, options, poolBtnTxt };
      })()`,
      true
    )) as {
      statusTxt: string;
      options: Array<{ val: string; text: string }>;
      poolBtnTxt: string;
    };

    if (
      !runningStatusReady ||
      !settingsAudit.statusTxt.includes('运行中 · 独立端口') ||
      !settingsAudit.statusTxt.includes('1 条活跃路由')
    ) {
      errors.push(
        `Expected Global Settings mihomo status to show running port & 1 active route, got '${settingsAudit.statusTxt}'`
      );
    }

    const egressNicAutoLabelVerified = Boolean(
      settingsAudit.options[0]?.val === '' &&
        settingsAudit.options[0]?.text.includes('自动绕过宿主机 TUN')
    );
    if (!egressNicAutoLabelVerified) {
      errors.push(
        `Expected settings-egress-nic-select default option to be 自动绕过宿主机 TUN, got ${JSON.stringify(
          settingsAudit.options
        )}`
      );
    }

    // Test Egress NIC selector roundtrip if a physical candidate exists on host
    let egressNicSwitchRoundtripOk = true;
    const firstCandidateNic = settingsAudit.options.find((o) => o.val !== '');
    if (firstCandidateNic) {
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const sel = document.querySelector('[data-testid="settings-egress-nic-select"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
          setter.call(sel, ${JSON.stringify(firstCandidateNic.val)});
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`,
        true
      );
      const nicPinned = await waitForCondition(
        async () =>
          (await mihomoService.listEgressNics()).configuredInterface === firstCandidateNic.val,
        3000
      );
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const sel = document.querySelector('[data-testid="settings-egress-nic-select"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
          setter.call(sel, '');
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`,
        true
      );
      const nicReset = await waitForCondition(
        async () => !(await mihomoService.listEgressNics()).configuredInterface,
        3000
      );
      egressNicSwitchRoundtripOk = nicPinned && nicReset;
      if (!egressNicSwitchRoundtripOk) {
        errors.push('Egress physical NIC selector roundtrip failed');
      }
    }

    // Scroll settings popover to show `内置代理与防套娃` clearly and capture Dark & Light at 1440×900 & 1080×680
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-mihomo-section"]')?.scrollIntoView({ block: 'nearest' }); true;`,
      true
    );
    await recordGeometry('dark-1440-settings-mihomo');
    await capturePng(mainWindow, ctx.screenshotDir, '09-dark-1440-settings-mihomo.png', screenshots);

    mainWindow.setContentSize(1080, 680);
    await sleep(160);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-mihomo-section"]')?.scrollIntoView({ block: 'nearest' }); true;`,
      true
    );
    await recordGeometry('dark-1080-settings-mihomo');
    await capturePng(mainWindow, ctx.screenshotDir, '10-dark-1080-settings-mihomo.png', screenshots);

    await setReactTheme(mainWindow, 'light');
    await recordGeometry('light-1080-settings-mihomo');
    await capturePng(mainWindow, ctx.screenshotDir, '11-light-1080-settings-mihomo.png', screenshots);

    mainWindow.setContentSize(1440, 900);
    await sleep(160);
    await recordGeometry('light-1440-settings-mihomo');
    await capturePng(mainWindow, ctx.screenshotDir, '12-light-1440-settings-mihomo.png', screenshots);

    await setReactTheme(mainWindow, 'dark');

    // Click `管理订阅与节点池 (已导入 7 个节点)` from Settings Popover -> verify standalone modal opens
    // AND native `WebContentsView` stays unmounted (`webViewMounted === false`, zero occlusion)!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-open-proxy-pool-btn"]')?.click(); true;`,
      true
    );

    const standaloneModalOpenedFromSettings = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="proxy-pool-manager-modal"]'))`,
          true
        ),
      3500
    );
    await sleep(120);
    const webViewUnmountedDuringStandaloneModal = manager.getSnapshot().webViewMounted === false;
    if (!standaloneModalOpenedFromSettings || !webViewUnmountedDuringStandaloneModal) {
      errors.push(
        `Standalone Node Pool Modal occlusion check failed (opened=${standaloneModalOpenedFromSettings}, webViewUnmounted=${webViewUnmountedDuringStandaloneModal})`
      );
    }

    // Inside standalone modal, test `+ 添加来源` -> `粘贴分享链接`!
    const tempShareLink = `trojan://temp_secret_step52@198.51.100.88:443?sni=sg.example.com#${encodeURIComponent(
      '🇸🇬 SG-Temp-Share'
    )}`;
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="pool-add-source-btn"]')?.click();
        return true;
      })()`,
      true
    );
    await sleep(60);
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="pool-add-tab-links"]')?.click();
        return true;
      })()`,
      true
    );
    await sleep(60);
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const setVal = (sel, val, isTextarea = false) => {
          const el = document.querySelector(sel);
          const proto = isTextarea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('[data-testid="pool-import-links-name"]', '临时分享组', false);
        setVal('[data-testid="pool-import-links-textarea"]', ${JSON.stringify(tempShareLink)}, true);
        document.querySelector('[data-testid="pool-import-links-submit"]')?.click();
        return true;
      })()`,
      true
    );

    const shareAddedOk = await waitForCondition(
      () => ctx.poolService.getSnapshot().totalNodes === 8,
      3500
    );

    // Close standalone modal and verify `WebContentsView` smoothly remounts!
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="done-proxy-pool-modal-btn"]')?.click(); true;`,
      true
    );
    const webViewRestoredAfterStandaloneModalClose = await waitForCondition(
      () => manager.getSnapshot().webViewMounted === true,
      4000
    );
    if (!webViewRestoredAfterStandaloneModalClose) {
      errors.push('WebContentsView did not restore after closing standalone Node Pool Modal');
    }

    // =========================================================================
    // 4. Verify Deleted Pool Node Graceful Amber Warning in `单节点 -> 从节点池选择`
    // =========================================================================
    let shareLinkAddedAndDeletedInStandaloneModal = false;
    let deletedPoolNodeAmberWarningVerified = false;
    const tempSource = ctx.poolService
      .getSnapshot()
      .sources.find((s) => s.name === '临时分享组');
    const tempNode = ctx.poolService
      .getSnapshot()
      .nodes.find((n) => n.sourceId === tempSource?.id);

    if (shareAddedOk && tempSource && tempNode) {
      const staleCage = await manager.createCageProfile({
        name: '临时节点删除测试号',
        countryCode: 'SG',
        proxy: {
          mode: 'single',
          exitSource: 'pool',
          exitNodeId: tempNode.id,
          protocol: 'socks5',
          host: 'pool.managed.gulugulu',
          port: 1080
        }
      });

      // Open standalone modal via Settings and delete `临时分享组` via 2-step delete confirm
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
        true
      );
      await sleep(80);
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="settings-open-proxy-pool-btn"]')?.click(); true;`,
        true
      );
      await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="pool-delete-source-${tempSource.id}"]'))`,
            true
          ),
        3000
      );
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="pool-delete-source-${tempSource.id}"]')?.click(); true;`,
        true
      );
      await sleep(60);
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="pool-confirm-delete-source-${tempSource.id}"]')?.click(); true;`,
        true
      );
      shareLinkAddedAndDeletedInStandaloneModal = await waitForCondition(
        () => ctx.poolService.getSnapshot().totalNodes === 7,
        3500
      );
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="close-proxy-pool-modal-btn"]')?.click(); true;`,
        true
      );
      await sleep(100);

      // Open Edit Modal on `staleCage` and verify amber warning `"原节点已从节点池移除，请重新选择或改用手动填写"`!
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="cage-edit-${staleCage.id}"]')?.click(); true;`,
        true
      );
      deletedPoolNodeAmberWarningVerified = await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="modal-deleted-exit-node-warning"]')?.textContent?.includes('原节点已从节点池移除，请重新选择或改用手动填写'))`,
            true
          ),
        3500
      );
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="profile-modal"] .modal-close-btn')?.click(); true;`,
        true
      );
      await sleep(80);
      await manager.deleteCageProfile(staleCage.id, { autoActivateNext: false });
    }
    if (!shareLinkAddedAndDeletedInStandaloneModal || !deletedPoolNodeAmberWarningVerified) {
      errors.push(
        `Deleted pool node amber warning check failed (shareAddedAndDeleted=${shareLinkAddedAndDeletedInStandaloneModal}, amberWarning=${deletedPoolNodeAmberWarningVerified})`
      );
    }

    // =========================================================================
    // 5. Simulated macOS Keychain `-25308` Locked Error Guidance Card & Copy Button
    // =========================================================================
    let guidanceCardRendered = false;
    let chineseGuidanceVerified = false;
    let copiedCommandExactMatch = false;

    const origSetProxyPassword = keychainStore.setProxyPassword.bind(keychainStore);
    keychainStore.setProxyPassword = async () => {
      throw new Error(
        translateKeychainError(
          '写入代理密码',
          'security: SecItemAdd: User interaction is not allowed. (-25308)',
          36
        )
      );
    };

    try {
      electronClipboard.writeText('');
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
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          document.querySelector('[data-testid="modal-proxy-mode-single"]')?.click();
          return true;
        })()`,
        true
      );
      await sleep(60);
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
          setNativeVal('[data-testid="modal-exit-protocol"]', 'socks5');
          setNativeVal('[data-testid="modal-exit-host"]', '198.51.100.20');
          setNativeVal('[data-testid="modal-exit-port"]', '1080');
          setNativeVal('[data-testid="modal-exit-username"]', 'locked_kc_user');
          setNativeVal('[data-testid="modal-exit-password"]', 'locked_kc_secret');
          document.querySelector('[data-testid="modal-save-btn"]')?.click();
          return true;
        })()`,
        true
      );

      guidanceCardRendered = await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="modal-keychain-locked-card"]'))`,
            true
          ),
        3500
      );

      const cardText = String(
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="modal-keychain-locked-card"]')?.textContent ?? ''`,
          true
        )
      );
      chineseGuidanceVerified =
        cardText.includes('-25308') &&
        cardText.includes('钥匙串当前处于锁定状态') &&
        cardText.includes('security unlock-keychain ~/Library/Keychains/login.keychain-db');

      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-keychain-copy-cmd-btn"]')?.click(); true;`,
        true
      );
      copiedCommandExactMatch = await waitForCondition(
        async () =>
          String(await Promise.resolve(electronClipboard.readText())).trim() ===
          'security unlock-keychain ~/Library/Keychains/login.keychain-db',
        2500
      );

      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-keychain-locked-card"]')?.scrollIntoView({ block: 'nearest' }); true;`,
        true
      );
      await capturePng(
        mainWindow,
        ctx.screenshotDir,
        '13-dark-1440-keychain-25308-guide.png',
        screenshots
      );

      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="profile-modal"] .modal-close-btn')?.click(); true;`,
        true
      );
      await sleep(120);
    } finally {
      keychainStore.setProxyPassword = origSetProxyPassword;
    }

    if (!guidanceCardRendered || !chineseGuidanceVerified || !copiedCommandExactMatch) {
      errors.push(
        `Keychain -25308 friendly guide card verification failed (card=${guidanceCardRendered}, zh=${chineseGuidanceVerified}, copy=${copiedCommandExactMatch})`
      );
    }

    // =========================================================================
    // 5b. Chain Proxy Smart Guard Tip (Same Entry / Dual VLESS Vision / Same Source)
    //     + Probe Error Hint Linkage + One-Click Switch to Single Exit Node
    // =========================================================================
    let serverFingerprintAndVisionMetadataVerified = false;
    let legacyPoolDiskBackwardCompatVerified = false;
    let sameEntryServerTipVerified = false;
    let poolVsManualSameIpFingerprintMatchVerified = false;
    let doubleVlessVisionTipVerified = false;
    let probeHandshakeErrorHintLinkageVerified = false;
    let sameSourceTipVerified = false;
    let differentSourcePoolRelayManualExitNoFalseTip = !hybridChainFalseGuardTip;
    let quickSwitchToSingleExitPreservedNode = false;

    // 5b-1: Unit verification of `serverFingerprint` (12-hex SHA-256) & `usesVisionFlow` + disk compatibility
    const unitPoolDir = path.join(userDataDir, 'unit-chain-guard-metadata');
    try {
      const unitPool = new ProxyNodePoolService({ userDataDir: unitPoolDir });
      const unitYaml = [
        'proxies:',
        '  - { name: "🇭🇰 Vision-UpperHost", type: vless, server: "Entry-GZ.Airport.EXAMPLE", port: 443, uuid: "11111111-1111-4111-8111-111111111111", tls: true, flow: "xtls-rprx-vision", servername: "hk.example.com" }',
        '  - { name: "🇯🇵 VLESS-WS-NoVision", type: vless, server: "ws-jp.airport.example", port: 443, uuid: "22222222-2222-4222-8222-222222222222", tls: true, network: "ws" }',
        '  - { name: "🇺🇸 Trojan-IPv6", type: trojan, server: "2001:DB8::88", port: 443, password: "unit_trojan_secret" }'
      ].join('\n');
      const unitYamlPath = path.join(unitPoolDir, 'unit.yaml');
      fs.mkdirSync(unitPoolDir, { recursive: true });
      fs.writeFileSync(unitYamlPath, unitYaml, 'utf8');
      unitPool.importFromLocalFilePath(unitYamlPath, '单元测试YAML');

      const unitVisionShare = `vless://33333333-3333-4333-8333-333333333333@203.0.113.88:443?security=reality&flow=XTLS-RPRX-VISION&pbk=testpbk&sni=us.example.com#${encodeURIComponent(
        '🇺🇸 Vision-Share-IPv4'
      )}`;
      unitPool.importFromShareLinks({ name: '单元测试链接', content: unitVisionShare });

      const snap = unitPool.getSnapshot();
      const expectedDomainFp = crypto
        .createHash('sha256')
        .update('entry-gz.airport.example', 'utf8')
        .digest('hex')
        .slice(0, 12);
      const expectedIpv4Fp = crypto
        .createHash('sha256')
        .update('203.0.113.88', 'utf8')
        .digest('hex')
        .slice(0, 12);
      const expectedIpv6Fp = crypto
        .createHash('sha256')
        .update('2001:db8::88', 'utf8')
        .digest('hex')
        .slice(0, 12);

      const nVisionYaml = snap.nodes.find((n) => n.name.includes('Vision-UpperHost'));
      const nNoVision = snap.nodes.find((n) => n.name.includes('VLESS-WS-NoVision'));
      const nTrojanV6 = snap.nodes.find((n) => n.name.includes('Trojan-IPv6'));
      const nVisionLink = snap.nodes.find((n) => n.name.includes('Vision-Share-IPv4'));

      const noPlainIpInSummary = !JSON.stringify(snap).includes('203.0.113.88');
      const helperChecks =
        computeProxyServerFingerprint('  [2001:DB8::88] ') === expectedIpv6Fp &&
        detectProxyNodeVisionFlow('vless', { flow: 'xtls-rprx-vision' }) === true &&
        detectProxyNodeVisionFlow('vless', { flow: '' }) === false &&
        detectProxyNodeVisionFlow('trojan', { flow: 'xtls-rprx-vision' }) === false;

      serverFingerprintAndVisionMetadataVerified = Boolean(
        helperChecks &&
          noPlainIpInSummary &&
          nVisionYaml?.serverFingerprint === expectedDomainFp &&
          nVisionYaml?.usesVisionFlow === true &&
          nNoVision?.usesVisionFlow === false &&
          nTrojanV6?.serverFingerprint === expectedIpv6Fp &&
          nTrojanV6?.usesVisionFlow === false &&
          nVisionLink?.serverMasked === '203.0.*.*' &&
          nVisionLink?.serverFingerprint === expectedIpv4Fp &&
          nVisionLink?.usesVisionFlow === true
      );

      // Reload a fresh ProxyNodePoolService from existing `proxy-node-pool.json` without migration
      const reloadedUnitPool = new ProxyNodePoolService({ userDataDir: unitPoolDir });
      const reloadedSnap = reloadedUnitPool.getSnapshot();
      const reloadedVision = reloadedSnap.nodes.find((n) => n.name.includes('Vision-UpperHost'));
      const reloadedIpv4 = reloadedSnap.nodes.find((n) => n.name.includes('Vision-Share-IPv4'));
      legacyPoolDiskBackwardCompatVerified = Boolean(
        reloadedVision?.serverFingerprint === expectedDomainFp &&
          reloadedVision?.usesVisionFlow === true &&
          reloadedIpv4?.serverFingerprint === expectedIpv4Fp &&
          reloadedIpv4?.usesVisionFlow === true
      );
    } catch (err) {
      errors.push(`Chain guard metadata unit check threw error: ${String(err)}`);
    } finally {
      fs.rmSync(unitPoolDir, { recursive: true, force: true });
    }

    if (!serverFingerprintAndVisionMetadataVerified || !legacyPoolDiskBackwardCompatVerified) {
      errors.push(
        `Chain guard metadata unit check failed (meta=${serverFingerprintAndVisionMetadataVerified}, compat=${legacyPoolDiskBackwardCompatVerified})`
      );
    }

    // 5b-2: UI verification in Profile Modal (`链式代理` guard banner + probe error linkage + quick switch)
    let guardSourceAId = '';
    let guardSourceBId = '';
    const origTestDraftProxyPreflight = manager.testDraftProxyPreflight.bind(manager);
    try {
      const guardSourceAYaml = [
        'proxies:',
        '  - { name: "🇭🇰 机场A-同入口香港", type: trojan, server: "bgp-entry.airport-a.example", port: 21001, password: "guard_a_pw_1" }',
        '  - { name: "🇺🇸 机场A-同入口美国", type: trojan, server: "BGP-Entry.Airport-A.Example", port: 21002, password: "guard_a_pw_2" }',
        '  - { name: "🇸🇬 机场A-独立入口狮城", type: trojan, server: "sg-direct.airport-a.example", port: 21003, password: "guard_a_pw_3" }',
        '  - { name: "🇭🇰 机场A-Vision香港", type: vless, server: "hk-vision.airport-a.example", port: 443, uuid: "44444444-4444-4444-8444-444444444444", tls: true, flow: "xtls-rprx-vision", servername: "hk-v.example.com" }'
      ].join('\n');
      const guardSourceBYaml = [
        'proxies:',
        '  - { name: "🇺🇸 机场B-Vision美国", type: vless, server: "us-vision.provider-b.example", port: 443, uuid: "55555555-5555-4555-8555-555555555555", tls: true, flow: "XTLS-RPRX-VISION", servername: "us-v.example.com" }',
        '  - { name: "🇬🇧 机场B-伦敦专线", type: trojan, server: "203.0.113.199", port: 443, password: "guard_b_pw_2" }'
      ].join('\n');

      const guardTmpDir = path.join(userDataDir, 'guard-ui-fixtures');
      fs.mkdirSync(guardTmpDir, { recursive: true });
      const fileA = path.join(guardTmpDir, 'source-a.yaml');
      const fileB = path.join(guardTmpDir, 'source-b.yaml');
      fs.writeFileSync(fileA, guardSourceAYaml, 'utf8');
      fs.writeFileSync(fileB, guardSourceBYaml, 'utf8');

      const resA = ctx.poolService.importFromLocalFilePath(fileA, '机场A-防呆测试源');
      const resB = ctx.poolService.importFromLocalFilePath(fileB, '机场B-独立测试源');
      fs.rmSync(guardTmpDir, { recursive: true, force: true });

      guardSourceAId = resA.source?.id ?? '';
      guardSourceBId = resB.source?.id ?? '';

      const nodeSameEntryHk = resA.importedNodes.find((n) => n.name.includes('同入口香港'))!;
      const nodeSameEntryUs = resA.importedNodes.find((n) => n.name.includes('同入口美国'))!;
      const nodeSameSourceSg = resA.importedNodes.find((n) => n.name.includes('独立入口狮城'))!;
      const nodeVisionHkA = resA.importedNodes.find((n) => n.name.includes('Vision香港'))!;
      const nodeVisionUsB = resB.importedNodes.find((n) => n.name.includes('Vision美国'))!;
      const nodeLondonIpB = resB.importedNodes.find((n) => n.name.includes('伦敦专线'))!;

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
        3500
      );
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-proxy-mode-chain"]')?.click(); true;`,
        true
      );
      await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `(() => {
              document.querySelector('[data-testid="modal-relay-source-pool"]')?.click();
              document.querySelector('[data-testid="modal-exit-source-pool"]')?.click();
              const relaySel = document.querySelector('[data-testid="modal-relay-pool-select"]');
              return Boolean(relaySel && [...relaySel.options].some((o) => o.value === ${JSON.stringify(
                nodeVisionUsB.id
              )}));
            })()`,
            true
          ),
        3500
      );

      const selectChainPoolPair = async (relayId: string, exitId: string) => {
        await mainWindow.webContents.executeJavaScript(
          `(() => {
            const relayBtn = document.querySelector('[data-testid="modal-relay-source-pool"]');
            const exitBtn = document.querySelector('[data-testid="modal-exit-source-pool"]');
            if (relayBtn?.getAttribute('aria-checked') !== 'true') relayBtn?.click();
            if (exitBtn?.getAttribute('aria-checked') !== 'true') exitBtn?.click();
            return true;
          })()`,
          true
        );
        await waitForCondition(
          () =>
            mainWindow.webContents.executeJavaScript(
              `Boolean(
                document.querySelector('[data-testid="modal-relay-pool-select"]') &&
                document.querySelector('[data-testid="modal-exit-pool-select"]')
              )`,
              true
            ),
          2500
        );
        await mainWindow.webContents.executeJavaScript(
          `(() => {
            const setSelect = (sel, val) => {
              const el = document.querySelector(sel);
              if (!el) throw new Error('Missing ' + sel);
              const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
              setter.call(el, val);
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            setSelect('[data-testid="modal-relay-pool-select"]', ${JSON.stringify(relayId)});
            return true;
          })()`,
          true
        );
        await sleep(40);
        await mainWindow.webContents.executeJavaScript(
          `(() => {
            const setSelect = (sel, val) => {
              const el = document.querySelector(sel);
              if (!el) throw new Error('Missing ' + sel);
              const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
              setter.call(el, val);
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            setSelect('[data-testid="modal-exit-pool-select"]', ${JSON.stringify(exitId)});
            setSelect('[data-testid="modal-relay-pool-select"]', ${JSON.stringify(relayId)});
            return true;
          })()`,
          true
        );
        await sleep(70);
      };

      // (1) Same Entry Server (`same-entry-server`)
      await selectChainPoolPair(nodeSameEntryHk.id, nodeSameEntryUs.id);
      sameEntryServerTipVerified = await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `(() => {
              const tip = document.querySelector('[data-testid="modal-chain-guard-tip"]');
              const probeBtn = document.querySelector('[data-testid="modal-auto-probe-btn"]');
              const saveBtn = document.querySelector('[data-testid="modal-save-btn"]');
              const txt = tip?.textContent ?? '';
              return Boolean(
                tip &&
                  tip.getAttribute('data-guard-kind') === 'same-entry-server' &&
                  txt.includes('中转与出口指向同一入口服务器，服务端通常会拦截自连回环导致检测失败') &&
                  txt.includes('建议直接改用「单节点」模式') &&
                  probeBtn &&
                  !probeBtn.disabled &&
                  saveBtn &&
                  !saveBtn.disabled
              );
            })()`,
            true
          ),
        2500
      );

      // (1b) Pool Relay x Manual Exit pointing to exact same IP (`203.0.113.199`) matched via client SHA-256 fingerprint
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const relaySel = document.querySelector('[data-testid="modal-relay-pool-select"]');
          const selSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
          selSetter.call(relaySel, ${JSON.stringify(nodeLondonIpB.id)});
          relaySel.dispatchEvent(new Event('change', { bubbles: true }));
          document.querySelector('[data-testid="modal-exit-source-manual"]')?.click();
          return true;
        })()`,
        true
      );
      await sleep(60);
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const setInput = (sel, val) => {
            const el = document.querySelector(sel);
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            setter.call(el, val);
            el.dispatchEvent(new Event('input', { bubbles: true }));
          };
          setInput('[data-testid="modal-exit-host"]', '203.0.113.199');
          setInput('[data-testid="modal-exit-port"]', '1080');
          return true;
        })()`,
        true
      );
      poolVsManualSameIpFingerprintMatchVerified = await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="modal-chain-guard-tip"]')?.getAttribute('data-guard-kind') === 'same-entry-server'`,
            true
          ),
        2500
      );

      // (2) Different-origin Pool Relay x Manual Residential SOCKS5 Exit -> ZERO false tip
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const relaySel = document.querySelector('[data-testid="modal-relay-pool-select"]');
          const selSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
          selSetter.call(relaySel, ${JSON.stringify(nodeVisionHkA.id)});
          relaySel.dispatchEvent(new Event('change', { bubbles: true }));
          const hostEl = document.querySelector('[data-testid="modal-exit-host"]');
          const inSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          inSetter.call(hostEl, 'isp.mumbai-residential.example');
          hostEl.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`,
        true
      );
      await sleep(70);
      const noTipOnDifferentManualExit = Boolean(
        await mainWindow.webContents.executeJavaScript(
          `document.querySelector('[data-testid="modal-chain-guard-tip"]') === null`,
          true
        )
      );
      differentSourcePoolRelayManualExitNoFalseTip =
        differentSourcePoolRelayManualExitNoFalseTip && noTipOnDifferentManualExit;

      // (3) Same Subscription Source (`same-source`, non-Vision, different entry servers)
      await selectChainPoolPair(nodeSameEntryHk.id, nodeSameSourceSg.id);
      sameSourceTipVerified = await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `(() => {
              const tip = document.querySelector('[data-testid="modal-chain-guard-tip"]');
              const txt = tip?.textContent ?? '';
              return Boolean(
                tip &&
                  tip.getAttribute('data-guard-kind') === 'same-source' &&
                  txt.includes('中转与出口来自同一订阅来源，部分机场会拦截节点间内部互连')
              );
            })()`,
            true
          ),
        2500
      );

      // (4) Double VLESS Vision (`double-vless-vision`) across different subscriptions + Probe Error Linkage
      await selectChainPoolPair(nodeVisionHkA.id, nodeVisionUsB.id);
      doubleVlessVisionTipVerified = await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `(() => {
              const tip = document.querySelector('[data-testid="modal-chain-guard-tip"]');
              const txt = tip?.textContent ?? '';
              return Boolean(
                tip &&
                  tip.getAttribute('data-guard-kind') === 'double-vless-vision' &&
                  txt.includes('中转与出口均为 VLESS Vision (xtls-rprx-vision) 协议，双层 Vision 嵌套易导致 TLS 握手超时断连')
              );
            })()`,
            true
          ),
        2500
      );

      // Simulate `curl exit=35` / `SSL_ERROR_SYSCALL` / `context deadline exceeded` during chain auto-probe
      manager.testDraftProxyPreflight = async (draftInput) => ({
        cageId: draftInput.cageId ?? 'draft-probe',
        ok: false,
        blocked: true,
        code: 'PROBE_FAILED',
        expectedCountry: draftInput.expectedCountry,
        actualCountry: null,
        exitIp: null,
        city: null,
        timezone: null,
        asn: null,
        org: null,
        dnsPop: null,
        latencyMs: null,
        probeSource: null,
        redactedProxy: 'chain://hk-vision->us-vision',
        reason:
          'HTTPS GeoIP fetch failed on ipinfo.io (curl exit=35): LibreSSL SSL_connect: SSL_ERROR_SYSCALL / context deadline exceeded',
        checkedAt: new Date().toISOString()
      });

      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-auto-probe-btn"]')?.click(); true;`,
        true
      );
      probeHandshakeErrorHintLinkageVerified = await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `(() => {
              const errCard = document.querySelector('[data-testid="modal-probe-result"].blocked');
              const hint = document.querySelector('[data-testid="modal-chain-probe-error-hint"]');
              const hintTxt = hint?.textContent ?? '';
              return Boolean(
                errCard &&
                  hint &&
                  hintTxt.includes('排查建议') &&
                  hintTxt.includes('改用此出口单节点')
              );
            })()`,
            true
          ),
        3000
      );
      manager.testDraftProxyPreflight = origTestDraftProxyPreflight;

      await recordGeometry('dark-1440-modal-chain-guard-tip');

      // (5) Click `改用此出口单节点` -> verify seamless switch to `单节点` preserving `🇺🇸 机场B-Vision美国`
      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="modal-chain-guard-switch-single-btn"]')?.click(); true;`,
        true
      );
      quickSwitchToSingleExitPreservedNode = await waitForCondition(
        () =>
          mainWindow.webContents.executeJavaScript(
            `(() => {
              const singleTabActive =
                document.querySelector('[data-testid="modal-proxy-mode-single"]')?.getAttribute('aria-selected') === 'true';
              const poolRadioActive =
                document.querySelector('[data-testid="modal-single-source-pool"]')?.getAttribute('aria-checked') === 'true';
              const singleSelectVal =
                document.querySelector('[data-testid="modal-single-pool-select"]')?.value ?? '';
              const summaryTxt =
                document.querySelector('[data-testid="modal-single-pool-summary"]')?.textContent ?? '';
              const topoTxt =
                (document.querySelector('[data-testid="modal-topology-preview"]')?.textContent ?? '').replace(/\\s+/g, ' ').trim();
              const guardTipGone = !document.querySelector('[data-testid="modal-chain-guard-tip"]');
              return Boolean(
                singleTabActive &&
                  poolRadioActive &&
                  singleSelectVal === ${JSON.stringify(nodeVisionUsB.id)} &&
                  summaryTxt.includes('机场B-Vision美国') &&
                  topoTxt.includes('机场B-Vision美国') &&
                  !topoTxt.includes('机场A-Vision香港') &&
                  guardTipGone
              );
            })()`,
            true
          ),
        3000
      );

      await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="profile-modal"] .modal-close-btn')?.click(); true;`,
        true
      );
      await sleep(120);
    } finally {
      manager.testDraftProxyPreflight = origTestDraftProxyPreflight;
      if (guardSourceAId) {
        ctx.poolService.deleteSource(guardSourceAId);
      }
      if (guardSourceBId) {
        ctx.poolService.deleteSource(guardSourceBId);
      }
    }

    if (
      !sameEntryServerTipVerified ||
      !poolVsManualSameIpFingerprintMatchVerified ||
      !doubleVlessVisionTipVerified ||
      !probeHandshakeErrorHintLinkageVerified ||
      !sameSourceTipVerified ||
      !differentSourcePoolRelayManualExitNoFalseTip ||
      !quickSwitchToSingleExitPreservedNode
    ) {
      errors.push(
        `Chain guard UI verification failed (sameEntry=${sameEntryServerTipVerified}, manualIpFp=${poolVsManualSameIpFingerprintMatchVerified}, doubleVision=${doubleVlessVisionTipVerified}, errorHint=${probeHandshakeErrorHintLinkageVerified}, sameSource=${sameSourceTipVerified}, noFalseTip=${differentSourcePoolRelayManualExitNoFalseTip}, quickSwitch=${quickSwitchToSingleExitPreservedNode})`
      );
    }

    // =========================================================================
    // 6. Main Workbench Dual-Theme & Dual-Resolution (1440×900 & 1080×680) Screenshots
    // =========================================================================
    manager.switchCage(newCageId);
    await waitForCondition(() => manager.getSnapshot().webViewMounted === true, 4000);

    mainWindow.setContentSize(1440, 900);
    await sleep(180);
    await setReactTheme(mainWindow, 'dark');
    await recordGeometry('dark-1440-workbench');
    await capturePng(mainWindow, ctx.screenshotDir, '14-dark-1440-workbench.png', screenshots);

    mainWindow.setContentSize(1080, 680);
    await sleep(180);
    await recordGeometry('dark-1080-workbench');
    await capturePng(mainWindow, ctx.screenshotDir, '15-dark-1080-workbench.png', screenshots);

    await setReactTheme(mainWindow, 'light');
    await recordGeometry('light-1080-workbench');
    await capturePng(mainWindow, ctx.screenshotDir, '16-light-1080-workbench.png', screenshots);

    mainWindow.setContentSize(1440, 900);
    await sleep(180);
    await recordGeometry('light-1440-workbench');
    await capturePng(mainWindow, ctx.screenshotDir, '17-light-1440-workbench.png', screenshots);

    return finishStep52Report(ctx.outputPath, {
      ok: errors.length === 0,
      errors,
      screenshots,
      appVersion,
      modalSegmentedAndScanner: {
        segmentedTabsVerified: segAudit.tabsOk,
        wizardStepOrderVerified: segAudit.orderOk,
        discoveredTotalCount: discoveredDomAudit.count,
        clashVergeImportedCount: 7,
        encryptedClientDisabledWithChineseHint: discoveredDomAudit.encryptedDisabledAndChinese,
        subscriptionRefreshVerified,
        countryCapsulesVerified,
        fuzzySearchVerified,
        batchLatencyTestedCount,
        mihomoAutoHibernatedAfterIdleSpeedTest,
        clickNodeUpdatedTopologyPreview:
          clickNodeUpdatedTopologyPreview && singlePoolTopoText.includes('IN-Mumbai-01')
      },
      hybridChainCreationAndOnline: {
        setAsRelayShortcutJumpedToChain,
        topologyPreviewBeforeProbe,
        topologyPreviewAfterProbe: hybridFormSnap.topo,
        autoMatchedCountry: hybridFormSnap.inSelected ? 'IN' : 'MISMATCH',
        autoMatchedTimezone: hybridFormSnap.timezone,
        autoMatchedLocale: hybridFormSnap.locale,
        createdCageId: newCageId,
        activatedOnline,
        webExitIp,
        webBrowserTimezone,
        cliExitIp,
        cliAtypDomainVerified,
        directBypassToExitCount: manualInResidentialExit.directNonRelayConnections,
        sidebarBadgeText: badgeTexts.cardBadge,
        statusbarTunnelText: badgeTexts.statusTunnel,
        keychainZeroPlaintextLeak
      },
      settingsAndStandalonePoolModal: {
        idleStatusTextBeforeActivation,
        runningStatusTextAfterActivation: settingsAudit.statusTxt,
        egressNicAutoLabelVerified,
        egressNicSwitchRoundtripOk,
        standaloneModalOpenedFromSettings,
        webViewUnmountedDuringStandaloneModal,
        webViewRestoredAfterStandaloneModalClose,
        shareLinkAddedAndDeletedInStandaloneModal,
        deletedPoolNodeAmberWarningVerified
      },
      keychainMinus25308Polish: {
        guidanceCardRendered,
        chineseGuidanceVerified,
        copiedCommandExactMatch
      },
      chainGuardSmartTip: {
        serverFingerprintAndVisionMetadataVerified,
        legacyPoolDiskBackwardCompatVerified,
        sameEntryServerTipVerified,
        poolVsManualSameIpFingerprintMatchVerified,
        doubleVlessVisionTipVerified,
        probeHandshakeErrorHintLinkageVerified,
        sameSourceTipVerified,
        differentSourcePoolRelayManualExitNoFalseTip,
        quickSwitchToSingleExitPreservedNode
      },
      dualThemeAndGeometryAudit: {
        topbarSingleLine45PxMax,
        zeroHorizontalOverflowAllStates,
        zeroSidebarCardOverflow,
        resolutionsAudited: ['1440x900', '1080x680'],
        themesAudited: ['dark', 'light']
      }
    });
  } finally {
    scanner.setTestScanOverrides(null);
    if (subHttpServer) {
      await new Promise<void>((resolve) => subHttpServer!.close(() => resolve()));
    }
    if (delay204Server) {
      await new Promise<void>((resolve) => delay204Server!.close(() => resolve()));
    }
    await manualInResidentialExit.stop();
    await usPoolExitServer.stop();
    await inPoolExitServer.stop();
    await hkRelayServer.stop();
  }
}

function finishStep52Report(
  outputPath: string | undefined,
  report: Step52VerifyReport
): Step52VerifyReport {
  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outputPath), JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
