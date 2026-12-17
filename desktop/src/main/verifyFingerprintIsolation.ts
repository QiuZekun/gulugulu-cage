import type { BrowserWindow, WebContents } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  APPLE_SILICON_UNMASKED_VENDOR,
  isValidFingerprintSeed,
  MOCK_INSPECT_URL,
  resolveFingerprintHardwareProfile
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import type { KeychainSecretStore } from './keychainSecretStore';

export type FingerprintVerifyPhase = 'pass1' | 'pass2';

export interface CageFingerprintSample {
  cageId: string;
  countryCode: string;
  timezone: string;
  locale: string;
  fingerprintSeed: string;
  fingerprintIsolationEnabled: boolean;
  canvas2dToDataUrlHash: string;
  canvas2dToBlobHash: string;
  canvas2dGetImageDataHash: string;
  offscreenConvertToBlobHash: string;
  canvasRepeat3xIdentical: boolean;
  blankCanvasAllZeroPreserved: boolean;
  pixel1x1ExactPreserved: boolean;
  webglReadPixelsHash: string;
  webglToDataUrlHash: string;
  webgl2ReadPixelsHash: string;
  webglVendor: string;
  webglRenderer: string;
  webgl2Renderer: string;
  webglMetaTuple: string;
  webglMetaHash: string;
  webgl2MetaHash: string;
  webglUnmaskedBeforeExtIsNull: boolean;
  webglMaxTextureSize: number;
  webgl1x1PickExactPreserved: boolean;
  hardwareConcurrency: number;
  workerHardwareConcurrency: number;
  workerWebglRenderer: string;
  audioChannelHash: string;
  audioWindowSum: string;
  audioRepeatIdempotent: boolean;
  audioCopyFromChannelMatches: boolean;
  iframeNavigated: {
    ok: boolean;
    error: string | null;
    canvas2dToDataUrlHash: string;
    webglReadPixelsHash: string;
    webglToDataUrlHash: string;
    webglRenderer: string;
    webglMetaHash: string;
    hardwareConcurrency: number;
    audioChannelHash: string;
  };
  iframeAboutBlankStolenToDataUrlHash: string;
  iframeAboutBlankStolenWebglRenderer: string;
  stealthAudit: {
    webdriver: unknown;
    functionToStringIsNative: boolean;
    toDataUrlHasNoPrototypeProp: boolean;
    leakedWindowGlobals: string[];
    debuggerAttached: boolean;
  };
}

interface PersistedFingerprintPass1State {
  frMockPort: number;
  cageASeed: string;
  cageBSeed: string;
  cageCInitialSeed: string;
  cageCResetSeed: string;
  cageARun1: CageFingerprintSample;
  cageARun2AfterReload: CageFingerprintSample;
  cageBRun1: CageFingerprintSample;
  cageCRun1BeforeReset: CageFingerprintSample;
  cageCRun2AfterReset: CageFingerprintSample;
}

export interface FingerprintVerificationReport {
  ok: boolean;
  phase: FingerprintVerifyPhase;
  timestamp: string;
  errors: string[];
  legacyMigrationVerified?: boolean;
  preloadModeOctal?: string | null;
  preloadSigVersion?: number | null;
  cages?: {
    cageA_IN: CageFingerprintSample;
    cageB_US: CageFingerprintSample;
    cageC_FR_initial: CageFingerprintSample;
    cageC_FR_afterReset: CageFingerprintSample;
  };
  sameCageStability?: {
    cageARun1EqualsRun2Reload: boolean;
    cageARun2EqualsRun3ColdRestart?: boolean;
    cageBRun1EqualsRun3ColdRestart?: boolean;
    cageCResetEqualsRun3ColdRestart?: boolean;
  };
  crossCageUniqueness?: {
    canvas2dPairwiseDistinct: boolean;
    canvasBlobPairwiseDistinct: boolean;
    canvasImageDataPairwiseDistinct: boolean;
    offscreenCanvasPairwiseDistinct: boolean;
    webglMetaHashPairwiseDistinct: boolean;
    webglRendererPairwiseDistinct: boolean;
    webgl2MetaHashPairwiseDistinct: boolean;
    webglReadPixelsPairwiseDistinct: boolean;
    webglToDataUrlPairwiseDistinct: boolean;
    webgl2ReadPixelsPairwiseDistinct: boolean;
    audioHashPairwiseDistinct: boolean;
    audioWindowSumPairwiseDistinct: boolean;
  };
  iframeConsistency?: {
    cageAMainEqualsIframe: boolean;
    cageBMainEqualsIframe: boolean;
    cageCMainEqualsIframe: boolean;
    aboutBlankPrototypeStealBlocked: boolean;
  };
  toggleAndResetAudit?: {
    uiSummaryRenderedBeforeReset: string;
    uiSummaryRenderedAfterResetClick: string;
    seedChangedAfterModalSave: boolean;
    allHashesChangedAfterSeedReset: boolean;
    resetHashStableAcrossReload: boolean;
    disabledToggleRestoresNativeUnperturbedHash: boolean;
    reenabledToggleRestoresExactSeedHash: boolean;
  };
  coldRestartSamples?: {
    cageA_IN_run3: CageFingerprintSample;
    cageB_US_run3: CageFingerprintSample;
    cageC_FR_run3: CageFingerprintSample;
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/**
 * Minimal offline loopback SOCKS5 mock exit server for France (FR · Paris · Europe/Paris)
 * so Cage C (FR) passes Pre-flight Region Guard & loads `http://whoami.cage.test/inspect`
 * 100% offline without modifying Swift `Sources/`.
 */
class LocalMockFranceSocksServer {
  private server: net.Server | null = null;
  private readonly activeSockets = new Set<net.Socket>();
  public boundPort = 0;

  public async start(port = 0): Promise<number> {
    await this.stop();
    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer((client) => {
        this.activeSockets.add(client);
        client.setNoDelay(true);
        client.on('close', () => this.activeSockets.delete(client));
        client.on('error', () => {});

        let stage: 'greet' | 'connect' | 'http' = 'greet';
        let buf = Buffer.alloc(0);

        client.on('data', (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          while (true) {
            if (stage === 'greet') {
              if (buf.length < 2) return;
              const nMethods = buf[1];
              if (buf.length < 2 + nMethods) return;
              buf = buf.subarray(2 + nMethods);
              client.write(Buffer.from([0x05, 0x00]));
              stage = 'connect';
              continue;
            }
            if (stage === 'connect') {
              if (buf.length < 4) return;
              const atyp = buf[3];
              let consumed = 0;
              let dstPort = 80;
              if (atyp === 0x01) {
                if (buf.length < 10) return;
                dstPort = (buf[8] << 8) | buf[9];
                consumed = 10;
              } else if (atyp === 0x03) {
                if (buf.length < 5) return;
                const dlen = buf[4];
                if (buf.length < 5 + dlen + 2) return;
                dstPort = (buf[5 + dlen] << 8) | buf[6 + dlen];
                consumed = 5 + dlen + 2;
              } else if (atyp === 0x04) {
                if (buf.length < 22) return;
                dstPort = (buf[20] << 8) | buf[21];
                consumed = 22;
              } else {
                client.destroy();
                return;
              }
              buf = buf.subarray(consumed);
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
                  (dstPort >> 8) & 0xff,
                  dstPort & 0xff
                ])
              );
              stage = 'http';
              continue;
            }
            if (stage === 'http') {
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

              if (cleanPath === '/json') {
                const body = Buffer.from(
                  JSON.stringify({
                    ip: '82.64.18.33',
                    country: 'FR',
                    city: 'Paris',
                    timezone: 'Europe/Paris',
                    asn: 'AS12322',
                    org: 'Free SAS',
                    dns_pop: 'CDG-France'
                  }),
                  'utf8'
                );
                client.write(
                  `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: ${
                    keepAlive ? 'keep-alive' : 'close'
                  }\r\nContent-Length: ${body.length}\r\n\r\n`
                );
                client.write(body);
              } else {
                const html = Buffer.from(
                  `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Cage C (FR · Paris)</title></head><body><h1>Cage C France Fingerprint Probe</h1></body></html>`,
                  'utf8'
                );
                client.write(
                  `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: ${
                    keepAlive ? 'keep-alive' : 'close'
                  }\r\nContent-Length: ${html.length}\r\n\r\n`
                );
                client.write(html);
              }
              if (!keepAlive) {
                client.end();
                return;
              }
              continue;
            }
          }
        });
      });

      srv.once('error', reject);
      srv.listen(port, '127.0.0.1', () => {
        srv.removeListener('error', reject);
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed obtaining LocalMockFranceSocksServer port'));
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
      try {
        s.destroy();
      } catch {
        // Ignore
      }
    }
    this.activeSockets.clear();
    const srv = this.server;
    this.server = null;
    if (srv) {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }
}

async function waitForWebContentsReady(
  wc: WebContents,
  isTabLoading?: () => boolean,
  timeoutMs = 15000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (wc.isDestroyed()) {
      throw new Error('WebContents destroyed while waiting for load');
    }
    const url = wc.getURL();
    if (
      !wc.isLoadingMainFrame() &&
      (!isTabLoading || !isTabLoading()) &&
      url &&
      url !== 'about:blank'
    ) {
      const readyState = await wc
        .executeJavaScript('document.readyState', true)
        .catch(() => '');
      if (readyState === 'complete' || readyState === 'interactive') {
        return;
      }
    }
    await sleep(30);
  }
  throw new Error(`Timed out waiting for WebContents ready (url=${wc.getURL()})`);
}

async function reloadAndWait(wc: WebContents, timeoutMs = 15000): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for reload (${wc.getURL()})`));
    }, timeoutMs);
    const onStop = () => {
      cleanup();
      resolve();
    };
    const onFail = (
      _ev: Electron.Event,
      code: number,
      desc: string,
      url: string,
      isMainFrame: boolean
    ) => {
      if (!isMainFrame || code === -3) {
        return;
      }
      cleanup();
      reject(new Error(`Reload failed for ${url}: ${desc} (${code})`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      if (!wc.isDestroyed()) {
        wc.removeListener('did-stop-loading', onStop);
        wc.removeListener('did-fail-load', onFail);
      }
    };
    wc.on('did-stop-loading', onStop);
    wc.on('did-fail-load', onFail);
    wc.reload();
  });
}

async function waitForCondition(
  fn: () => Promise<boolean>,
  timeoutMs = 8000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) {
      return true;
    }
    await sleep(35);
  }
  return false;
}

/**
 * Runs an `ip.net.coffee/claude/` + `browserleaks.com`-equivalent multi-surface hardware
 * fingerprint collector inside a cage's real `WebContentsView` (main world + navigated iframe
 * + synchronous `about:blank` iframe prototype-steal attempt).
 */
async function collectCageFingerprintSample(
  manager: CageBrowserManager,
  cageId: string
): Promise<CageFingerprintSample> {
  const cage = manager.getManagedCage(cageId);
  const tab = manager.getActiveTab(cageId);
  if (!tab) {
    throw new Error(`No active tab found for cage '${cageId}'`);
  }
  const wc = tab.view.webContents;
  await waitForWebContentsReady(wc, () => tab.isLoading);

  const inPageScript = `(async () => {
    // Pure JS SHA-256 (works reliably on both HTTP mock origins and HTTPS origins without crypto.subtle SecureContext dependency)
    const sha256Bytes = (bytes) => {
      const K = new Uint32Array([
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
      ]);
      const rotr = (n, x) => (x >>> n) | (x << (32 - n));
      const len = bytes.length;
      const bitLenHi = Math.floor((len * 8) / 0x100000000);
      const bitLenLo = (len * 8) >>> 0;
      const padLen = ((len + 9 + 63) & ~63);
      const msg = new Uint8Array(padLen);
      msg.set(bytes);
      msg[len] = 0x80;
      const dv = new DataView(msg.buffer);
      dv.setUint32(padLen - 8, bitLenHi, false);
      dv.setUint32(padLen - 4, bitLenLo, false);

      let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
      let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
      const W = new Uint32Array(64);

      for (let off = 0; off < padLen; off += 64) {
        for (let i = 0; i < 16; i++) {
          W[i] = dv.getUint32(off + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
          const s0 = rotr(7, W[i - 15]) ^ rotr(18, W[i - 15]) ^ (W[i - 15] >>> 3);
          const s1 = rotr(17, W[i - 2]) ^ rotr(19, W[i - 2]) ^ (W[i - 2] >>> 10);
          W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i++) {
          const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
          const ch = (e & f) ^ (~e & g);
          const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
          const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
          const maj = (a & b) ^ (a & c) ^ (b & c);
          const temp2 = (S0 + maj) >>> 0;
          h = g; g = f; f = e; e = (d + temp1) >>> 0;
          d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
      }
      return [h0, h1, h2, h3, h4, h5, h6, h7]
        .map((x) => x.toString(16).padStart(8, '0'))
        .join('');
    };

    const sha256String = (str) => sha256Bytes(new TextEncoder().encode(str));

    const runProbeInRealm = async (win) => {
      const doc = win.document;

      // 1. Canvas 2D Fingerprint (BrowserLeaks + FingerprintJS + ip.net.coffee pattern)
      const c2d = doc.createElement('canvas');
      c2d.width = 240;
      c2d.height = 64;
      const ctx = c2d.getContext('2d');
      ctx.textBaseline = 'alphabetic';
      const grad = ctx.createLinearGradient(0, 0, 240, 64);
      grad.addColorStop(0, '#f60');
      grad.addColorStop(0.5, '#069');
      grad.addColorStop(1, '#2a9d8f');
      ctx.fillStyle = grad;
      ctx.fillRect(10, 4, 220, 26);
      ctx.fillStyle = 'rgba(102, 204, 0, 0.78)';
      ctx.font = '16px Arial, sans-serif';
      ctx.fillText('Gulugulu-Cage FP Test 2026 @#$%', 12, 22);
      ctx.strokeStyle = '#e63946';
      ctx.beginPath();
      ctx.arc(72, 44, 16, 0, Math.PI * 2, true);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = '#457b9d';
      ctx.beginPath();
      ctx.arc(108, 44, 14, 0, Math.PI * 2, true);
      ctx.fill('evenodd');

      const dataUrl1 = c2d.toDataURL('image/png');
      const dataUrl2 = c2d.toDataURL('image/png');
      const dataUrl3 = c2d.toDataURL('image/png');
      const canvasRepeat3xIdentical = dataUrl1 === dataUrl2 && dataUrl2 === dataUrl3;
      const canvas2dToDataUrlHash = sha256String(dataUrl1);

      const blobBuf = await new Promise((resolve, reject) => {
        c2d.toBlob((b) => {
          if (!b) {
            reject(new Error('toBlob returned null'));
            return;
          }
          b.arrayBuffer().then(resolve, reject);
        }, 'image/png');
      });
      const canvas2dToBlobHash = sha256Bytes(new Uint8Array(blobBuf));

      const imgData = ctx.getImageData(0, 0, 240, 64);
      const canvas2dGetImageDataHash = sha256Bytes(
        new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength)
      );

      // OffscreenCanvas convertToBlob
      let offscreenConvertToBlobHash = 'unsupported';
      if (typeof win.OffscreenCanvas === 'function') {
        const osc = new win.OffscreenCanvas(240, 64);
        const octx = osc.getContext('2d');
        octx.fillStyle = '#1d3557';
        octx.fillRect(8, 8, 224, 48);
        octx.fillStyle = '#f1faee';
        octx.font = '15px sans-serif';
        octx.fillText('OffscreenCanvas Cage Isolation', 14, 36);
        const oblob = await osc.convertToBlob({ type: 'image/png' });
        const obuf = await oblob.arrayBuffer();
        offscreenConvertToBlobHash = sha256Bytes(new Uint8Array(obuf));
      }

      // Fidelity Check A: Blank transparent canvas must remain 100% zeroed
      const blankC = doc.createElement('canvas');
      blankC.width = 160;
      blankC.height = 48;
      const blankCtx = blankC.getContext('2d');
      const blankData = blankCtx.getImageData(0, 0, 160, 48).data;
      let blankNonZero = 0;
      for (let i = 0; i < blankData.length; i++) {
        if (blankData[i] !== 0) {
          blankNonZero++;
          break;
        }
      }
      const blankCanvasAllZeroPreserved = blankNonZero === 0;

      // Fidelity Check B: 1x1 pixel sampling / color picker must remain 100% exact
      const pickC = doc.createElement('canvas');
      pickC.width = 16;
      pickC.height = 16;
      const pickCtx = pickC.getContext('2d');
      pickCtx.fillStyle = 'rgb(12, 34, 56)';
      pickCtx.fillRect(0, 0, 16, 16);
      const px1 = pickCtx.getImageData(4, 4, 1, 1).data;
      const pixel1x1ExactPreserved =
        px1[0] === 12 && px1[1] === 34 && px1[2] === 56 && px1[3] === 255;

      // 2. WebGL & WebGL2 Fingerprint (ip.net.coffee 4-tuple metadata hash + 3D shaded geometry -> readPixels + toDataURL)
      const renderWebGlScene = (contextId) => {
        const glCanvas = doc.createElement('canvas');
        glCanvas.width = 256;
        glCanvas.height = 128;
        const gl = glCanvas.getContext(contextId, { preserveDrawingBuffer: true });
        if (!gl) {
          return null;
        }
        // WebGL spec check: querying 0x9246 before enabling WEBGL_debug_renderer_info must return null
        const unmaskedBeforeExt = gl.getParameter(0x9246);
        const unmaskedBeforeExtIsNull = unmaskedBeforeExt === null;

        const vsSrc = [
          'attribute vec2 aPos;',
          'attribute vec3 aCol;',
          'varying vec3 vCol;',
          'void main() {',
          '  vCol = aCol;',
          '  gl_Position = vec4(aPos, 0.0, 1.0);',
          '}'
        ].join('\\n');
        const fsSrc = [
          'precision mediump float;',
          'varying vec3 vCol;',
          'void main() {',
          '  gl_FragColor = vec4(vCol, 1.0);',
          '}'
        ].join('\\n');

        const compile = (type, src) => {
          const sh = gl.createShader(type);
          gl.shaderSource(sh, src);
          gl.compileShader(sh);
          return sh;
        };
        const prog = gl.createProgram();
        gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
        gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
        gl.linkProgram(prog);
        gl.useProgram(prog);

        const verts = new Float32Array([
          -0.85, -0.75,  0.92, 0.25, 0.34,
           0.88, -0.65,  0.18, 0.76, 0.55,
           0.05,  0.86,  0.24, 0.42, 0.95,
          -0.60,  0.70,  0.85, 0.68, 0.15,
           0.70,  0.65,  0.52, 0.20, 0.80,
           0.00, -0.80,  0.15, 0.82, 0.88
        ]);
        const vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

        const posLoc = gl.getAttribLocation(prog, 'aPos');
        const colLoc = gl.getAttribLocation(prog, 'aCol');
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 20, 0);
        gl.enableVertexAttribArray(colLoc);
        gl.vertexAttribPointer(colLoc, 3, gl.FLOAT, false, 20, 8);

        gl.viewport(0, 0, 256, 128);
        gl.clearColor(0.08, 0.11, 0.16, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES, 0, 6);

        const pixels = new Uint8Array(256 * 128 * 4);
        if (contextId === 'webgl2') {
          gl.readPixels(0, 0, 256, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels, 0);
        } else {
          gl.readPixels(0, 0, 256, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        }
        const readPixelsHash = sha256Bytes(pixels);
        const toDataUrlHash = sha256String(glCanvas.toDataURL('image/png'));

        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        const vendor = dbg
          ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL))
          : String(gl.getParameter(gl.VENDOR));
        const renderer = dbg
          ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
          : String(gl.getParameter(gl.RENDERER));
        const glVer = String(gl.getParameter(gl.VERSION));
        const glslVer = String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION));
        // Exact https://ip.net.coffee/claude/claude-page.js WebGL fingerprint formula:
        const metaTuple = vendor + '~' + renderer + '~' + glVer + '~' + glslVer;
        const metaHash = sha256String(metaTuple);
        const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));

        // 1x1 WebGL GPU object-picking preservation check
        gl.clearColor(1.0, 0.0, 1.0, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const pick1 = new Uint8Array(4);
        gl.readPixels(10, 10, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pick1);
        const pick1x1Exact =
          pick1[0] === 255 && pick1[1] === 0 && pick1[2] === 255 && pick1[3] === 255;

        return {
          glContext: gl,
          readPixelsHash,
          toDataUrlHash,
          vendor,
          renderer,
          metaTuple,
          metaHash,
          unmaskedBeforeExtIsNull,
          maxTex,
          pick1x1Exact
        };
      };

      const wgl1 = renderWebGlScene('webgl');
      const wgl2 = renderWebGlScene('webgl2');
      const hardwareConcurrency = Number(win.navigator.hardwareConcurrency || 0);

      // 3. OfflineAudioContext Fingerprint (Oscillator + DynamicsCompressor @ 44.1kHz, 5000 frames)
      const OfflineCtx = win.OfflineAudioContext || win.webkitOfflineAudioContext;
      const actx = new OfflineCtx(1, 5000, 44100);
      const osc = actx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(10000, actx.currentTime);
      const comp = actx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-50, actx.currentTime);
      comp.knee.setValueAtTime(40, actx.currentTime);
      comp.ratio.setValueAtTime(12, actx.currentTime);
      comp.attack.setValueAtTime(0, actx.currentTime);
      comp.release.setValueAtTime(0.25, actx.currentTime);
      osc.connect(comp);
      comp.connect(actx.destination);
      osc.start(0);

      const renderedBuf = await actx.startRendering();
      const chData1 = renderedBuf.getChannelData(0);
      const hashAudio1 = sha256Bytes(
        new Uint8Array(chData1.buffer.slice(chData1.byteOffset, chData1.byteOffset + chData1.byteLength))
      );
      // Read same AudioBuffer 2nd & 3rd time to verify WeakSet idempotency (zero cumulative noise)
      const chData2 = renderedBuf.getChannelData(0);
      const chData3 = renderedBuf.getChannelData(0);
      const hashAudio2 = sha256Bytes(
        new Uint8Array(chData2.buffer.slice(chData2.byteOffset, chData2.byteOffset + chData2.byteLength))
      );
      const hashAudio3 = sha256Bytes(
        new Uint8Array(chData3.buffer.slice(chData3.byteOffset, chData3.byteOffset + chData3.byteLength))
      );
      const copyTarget = new Float32Array(renderedBuf.length);
      renderedBuf.copyFromChannel(copyTarget, 0);
      const hashAudioCopy = sha256Bytes(new Uint8Array(copyTarget.buffer));

      let winSum = 0;
      for (let i = 4500; i < 5000; i++) {
        winSum += Math.abs(chData1[i]);
      }

      return {
        c2dElement: c2d,
        wgl1Context: wgl1 ? wgl1.glContext : null,
        canvas2dToDataUrlHash,
        canvas2dToBlobHash,
        canvas2dGetImageDataHash,
        offscreenConvertToBlobHash,
        canvasRepeat3xIdentical,
        blankCanvasAllZeroPreserved,
        pixel1x1ExactPreserved,
        webglReadPixelsHash: wgl1 ? wgl1.readPixelsHash : 'unavailable',
        webglToDataUrlHash: wgl1 ? wgl1.toDataUrlHash : 'unavailable',
        webgl2ReadPixelsHash: wgl2 ? wgl2.readPixelsHash : 'unavailable',
        webglVendor: wgl1 ? wgl1.vendor : '',
        webglRenderer: wgl1 ? wgl1.renderer : '',
        webgl2Renderer: wgl2 ? wgl2.renderer : '',
        webglMetaTuple: wgl1 ? wgl1.metaTuple : '',
        webglMetaHash: wgl1 ? wgl1.metaHash : '',
        webgl2MetaHash: wgl2 ? wgl2.metaHash : '',
        webglUnmaskedBeforeExtIsNull: Boolean(wgl1 && wgl1.unmaskedBeforeExtIsNull),
        webglMaxTextureSize: wgl1 ? wgl1.maxTex : 0,
        webgl1x1PickExactPreserved: Boolean(wgl1 && wgl1.pick1x1Exact),
        hardwareConcurrency,
        audioChannelHash: hashAudio1,
        audioWindowSum: winSum.toFixed(12),
        audioRepeatIdempotent: hashAudio1 === hashAudio2 && hashAudio2 === hashAudio3,
        audioCopyFromChannelMatches: hashAudio1 === hashAudioCopy
      };
    };

    const mainRes = await runProbeInRealm(window);

    // 3b. Blob Web Worker consistency check (WorkerNavigator.hardwareConcurrency + OffscreenCanvas WebGL renderer)
    const workerProbe = await new Promise((resolve) => {
      let blobUrl = null;
      try {
        const src = [
          "let renderer = '';",
          "try {",
          "  if (typeof OffscreenCanvas === 'function') {",
          "    const oc = new OffscreenCanvas(32, 32);",
          "    const gl = oc.getContext('webgl');",
          "    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');",
          "    renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';",
          "  }",
          "} catch (_) {}",
          "self.postMessage({ cores: Number(self.navigator.hardwareConcurrency || 0), renderer });"
        ].join('\\n');
        blobUrl = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
        const w = new Worker(blobUrl);
        const finish = (val) => {
          try { w.terminate(); } catch (_) {}
          if (blobUrl) {
            try { URL.revokeObjectURL(blobUrl); } catch (_) {}
          }
          resolve(val);
        };
        const t = setTimeout(() => finish({ cores: 0, renderer: '' }), 3500);
        w.onmessage = (ev) => {
          clearTimeout(t);
          finish(ev.data || { cores: 0, renderer: '' });
        };
        w.onerror = () => {
          clearTimeout(t);
          finish({ cores: 0, renderer: '' });
        };
      } catch (_) {
        if (blobUrl) {
          try { URL.revokeObjectURL(blobUrl); } catch (_) {}
        }
        resolve({ cores: 0, renderer: '' });
      }
    });

    // 4a. Synchronous un-navigated about:blank iframe prototype-stealing test (ip.net.coffee / CreepJS technique)
    let iframeAboutBlankStolenToDataUrlHash = '';
    let iframeAboutBlankStolenWebglRenderer = '';
    const blankIframe = document.createElement('iframe');
    blankIframe.style.display = 'none';
    (document.body || document.documentElement).appendChild(blankIframe);
    try {
      const stolenToDataURL = blankIframe.contentWindow.HTMLCanvasElement.prototype.toDataURL;
      const stolenOut = stolenToDataURL.call(mainRes.c2dElement, 'image/png');
      iframeAboutBlankStolenToDataUrlHash = sha256String(stolenOut);
      if (mainRes.wgl1Context) {
        const stolenGetParam = blankIframe.contentWindow.WebGLRenderingContext.prototype.getParameter;
        iframeAboutBlankStolenWebglRenderer = String(
          stolenGetParam.call(mainRes.wgl1Context, 0x9246)
        );
      }
    } finally {
      blankIframe.remove();
    }

    // 4b. Navigated subframe (<iframe src="...">) full Canvas + WebGL + Audio probe
    const iframeNavigated = await new Promise((resolve) => {
      const ifr = document.createElement('iframe');
      ifr.style.display = 'none';
      const cleanup = () => {
        try { ifr.remove(); } catch (_) {}
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve({
          ok: false,
          error: 'Navigated iframe timed out',
          canvas2dToDataUrlHash: '',
          webglReadPixelsHash: '',
          webglToDataUrlHash: '',
          webglRenderer: '',
          webglMetaHash: '',
          hardwareConcurrency: 0,
          audioChannelHash: ''
        });
      }, 6000);
      ifr.onload = async () => {
        clearTimeout(timer);
        try {
          const subRes = await runProbeInRealm(ifr.contentWindow);
          cleanup();
          resolve({
            ok: true,
            error: null,
            canvas2dToDataUrlHash: subRes.canvas2dToDataUrlHash,
            webglReadPixelsHash: subRes.webglReadPixelsHash,
            webglToDataUrlHash: subRes.webglToDataUrlHash,
            webglRenderer: subRes.webglRenderer,
            webglMetaHash: subRes.webglMetaHash,
            hardwareConcurrency: subRes.hardwareConcurrency,
            audioChannelHash: subRes.audioChannelHash
          });
        } catch (err) {
          cleanup();
          resolve({
            ok: false,
            error: String(err && err.message ? err.message : err),
            canvas2dToDataUrlHash: '',
            webglReadPixelsHash: '',
            webglToDataUrlHash: '',
            webglRenderer: '',
            webglMetaHash: '',
            hardwareConcurrency: 0,
            audioChannelHash: ''
          });
        }
      };
      const sep = location.href.includes('?') ? '&' : '?';
      ifr.src = location.href + sep + 'gulu_fp_subframe=1';
      (document.body || document.documentElement).appendChild(ifr);
    });

    // 5. Stealth & Anti-BotGuard Red-Line Audit
    const fnToStrSource = Function.prototype.toString.call(Function.prototype.toString);
    const functionToStringIsNative = fnToStrSource.includes('[native code]');
    const toDataUrlHasNoPrototypeProp = !('prototype' in HTMLCanvasElement.prototype.toDataURL);
    const suspiciousRe = /^(?:__?gulu|__?cage|fingerprintSeed|applyCageWebLock|mulberry|sfc32)/i;
    const leakedWindowGlobals = Object.getOwnPropertyNames(window).filter(
      (k) => k !== '__GULUGULU_PROBE__' && suspiciousRe.test(k)
    );

    return {
      canvas2dToDataUrlHash: mainRes.canvas2dToDataUrlHash,
      canvas2dToBlobHash: mainRes.canvas2dToBlobHash,
      canvas2dGetImageDataHash: mainRes.canvas2dGetImageDataHash,
      offscreenConvertToBlobHash: mainRes.offscreenConvertToBlobHash,
      canvasRepeat3xIdentical: mainRes.canvasRepeat3xIdentical,
      blankCanvasAllZeroPreserved: mainRes.blankCanvasAllZeroPreserved,
      pixel1x1ExactPreserved: mainRes.pixel1x1ExactPreserved,
      webglReadPixelsHash: mainRes.webglReadPixelsHash,
      webglToDataUrlHash: mainRes.webglToDataUrlHash,
      webgl2ReadPixelsHash: mainRes.webgl2ReadPixelsHash,
      webglVendor: mainRes.webglVendor,
      webglRenderer: mainRes.webglRenderer,
      webgl2Renderer: mainRes.webgl2Renderer,
      webglMetaTuple: mainRes.webglMetaTuple,
      webglMetaHash: mainRes.webglMetaHash,
      webgl2MetaHash: mainRes.webgl2MetaHash,
      webglUnmaskedBeforeExtIsNull: mainRes.webglUnmaskedBeforeExtIsNull,
      webglMaxTextureSize: mainRes.webglMaxTextureSize,
      webgl1x1PickExactPreserved: mainRes.webgl1x1PickExactPreserved,
      hardwareConcurrency: mainRes.hardwareConcurrency,
      workerHardwareConcurrency: workerProbe.cores,
      workerWebglRenderer: workerProbe.renderer,
      audioChannelHash: mainRes.audioChannelHash,
      audioWindowSum: mainRes.audioWindowSum,
      audioRepeatIdempotent: mainRes.audioRepeatIdempotent,
      audioCopyFromChannelMatches: mainRes.audioCopyFromChannelMatches,
      iframeNavigated,
      iframeAboutBlankStolenToDataUrlHash,
      iframeAboutBlankStolenWebglRenderer,
      webdriver: navigator.webdriver,
      functionToStringIsNative,
      toDataUrlHasNoPrototypeProp,
      leakedWindowGlobals
    };
  })()`;

  const raw = (await wc.executeJavaScript(inPageScript, true)) as Omit<
    CageFingerprintSample,
    | 'cageId'
    | 'countryCode'
    | 'timezone'
    | 'locale'
    | 'fingerprintSeed'
    | 'fingerprintIsolationEnabled'
    | 'stealthAudit'
  > & {
    webdriver: unknown;
    functionToStringIsNative: boolean;
    toDataUrlHasNoPrototypeProp: boolean;
    leakedWindowGlobals: string[];
  };

  return {
    cageId: cage.id,
    countryCode: cage.profile.countryCode,
    timezone: cage.profile.timezone,
    locale: cage.profile.locale,
    fingerprintSeed: cage.profile.fingerprintSeed ?? '',
    fingerprintIsolationEnabled: cage.profile.fingerprintIsolationEnabled !== false,
    canvas2dToDataUrlHash: raw.canvas2dToDataUrlHash,
    canvas2dToBlobHash: raw.canvas2dToBlobHash,
    canvas2dGetImageDataHash: raw.canvas2dGetImageDataHash,
    offscreenConvertToBlobHash: raw.offscreenConvertToBlobHash,
    canvasRepeat3xIdentical: raw.canvasRepeat3xIdentical,
    blankCanvasAllZeroPreserved: raw.blankCanvasAllZeroPreserved,
    pixel1x1ExactPreserved: raw.pixel1x1ExactPreserved,
    webglReadPixelsHash: raw.webglReadPixelsHash,
    webglToDataUrlHash: raw.webglToDataUrlHash,
    webgl2ReadPixelsHash: raw.webgl2ReadPixelsHash,
    webglVendor: raw.webglVendor,
    webglRenderer: raw.webglRenderer,
    webgl2Renderer: raw.webgl2Renderer,
    webglMetaTuple: raw.webglMetaTuple,
    webglMetaHash: raw.webglMetaHash,
    webgl2MetaHash: raw.webgl2MetaHash,
    webglUnmaskedBeforeExtIsNull: raw.webglUnmaskedBeforeExtIsNull,
    webglMaxTextureSize: raw.webglMaxTextureSize,
    webgl1x1PickExactPreserved: raw.webgl1x1PickExactPreserved,
    hardwareConcurrency: raw.hardwareConcurrency,
    workerHardwareConcurrency: raw.workerHardwareConcurrency,
    workerWebglRenderer: raw.workerWebglRenderer,
    audioChannelHash: raw.audioChannelHash,
    audioWindowSum: raw.audioWindowSum,
    audioRepeatIdempotent: raw.audioRepeatIdempotent,
    audioCopyFromChannelMatches: raw.audioCopyFromChannelMatches,
    iframeNavigated: raw.iframeNavigated,
    iframeAboutBlankStolenToDataUrlHash: raw.iframeAboutBlankStolenToDataUrlHash,
    iframeAboutBlankStolenWebglRenderer: raw.iframeAboutBlankStolenWebglRenderer,
    stealthAudit: {
      webdriver: raw.webdriver,
      functionToStringIsNative: raw.functionToStringIsNative,
      toDataUrlHasNoPrototypeProp: raw.toDataUrlHasNoPrototypeProp,
      leakedWindowGlobals: raw.leakedWindowGlobals,
      debuggerAttached: wc.debugger.isAttached()
    }
  };
}

function assertSampleStealthAndFidelity(
  label: string,
  s: CageFingerprintSample,
  errors: string[]
): void {
  if (!isValidFingerprintSeed(s.fingerprintSeed)) {
    errors.push(`${label}: invalid 64-hex fingerprintSeed '${s.fingerprintSeed}'`);
  }
  if (!s.canvasRepeat3xIdentical) {
    errors.push(`${label}: repeated canvas.toDataURL() drifted (mutated source canvas!)`);
  }
  if (!s.blankCanvasAllZeroPreserved) {
    errors.push(`${label}: blank transparent canvas was dirtied instead of skipped`);
  }
  if (!s.pixel1x1ExactPreserved) {
    errors.push(`${label}: 1x1 Canvas getImageData pixel was perturbed instead of preserved`);
  }
  const expectedHw = resolveFingerprintHardwareProfile(s.fingerprintSeed);
  const angleAppleMRe =
    /^ANGLE \(Apple, ANGLE Metal Renderer: Apple M\d+(?: (?:Pro|Max|Ultra))?, Unspecified Version\)$/;
  if (s.webglVendor !== APPLE_SILICON_UNMASKED_VENDOR) {
    errors.push(
      `${label}: UNMASKED_VENDOR_WEBGL expected '${APPLE_SILICON_UNMASKED_VENDOR}', got '${s.webglVendor}'`
    );
  }
  if (!angleAppleMRe.test(s.webglRenderer) || s.webglRenderer !== expectedHw.angleRenderer) {
    errors.push(
      `${label}: UNMASKED_RENDERER_WEBGL expected '${expectedHw.angleRenderer}', got '${s.webglRenderer}'`
    );
  }
  if (s.webgl2Renderer !== s.webglRenderer) {
    errors.push(
      `${label}: WebGL2 UNMASKED_RENDERER_WEBGL ('${s.webgl2Renderer}') diverged from WebGL1 ('${s.webglRenderer}')`
    );
  }
  if (!s.webglUnmaskedBeforeExtIsNull) {
    errors.push(
      `${label}: getParameter(0x9246) before getExtension('WEBGL_debug_renderer_info') must return null`
    );
  }
  if (s.hardwareConcurrency !== expectedHw.hardwareConcurrency) {
    errors.push(
      `${label}: navigator.hardwareConcurrency expected ${expectedHw.hardwareConcurrency}, got ${s.hardwareConcurrency}`
    );
  }
  if (s.workerHardwareConcurrency !== s.hardwareConcurrency) {
    errors.push(
      `${label}: WorkerNavigator.hardwareConcurrency (${s.workerHardwareConcurrency}) != main (${s.hardwareConcurrency})`
    );
  }
  if (s.workerWebglRenderer && s.workerWebglRenderer !== s.webglRenderer) {
    errors.push(
      `${label}: Worker OffscreenCanvas WebGL renderer ('${s.workerWebglRenderer}') != main ('${s.webglRenderer}')`
    );
  }
  if (s.webglMaxTextureSize < 4096) {
    errors.push(`${label}: unexpected WebGL MAX_TEXTURE_SIZE=${s.webglMaxTextureSize}`);
  }
  if (!s.webgl1x1PickExactPreserved) {
    errors.push(`${label}: 1x1 WebGL readPixels GPU picking was perturbed instead of preserved`);
  }
  if (!s.audioRepeatIdempotent) {
    errors.push(`${label}: repeated AudioBuffer.getChannelData(0) was NOT idempotent`);
  }
  if (!s.audioCopyFromChannelMatches) {
    errors.push(`${label}: AudioBuffer.copyFromChannel did not match getChannelData(0)`);
  }
  if (!s.iframeNavigated.ok) {
    errors.push(`${label}: navigated iframe probe failed: ${s.iframeNavigated.error}`);
  } else {
    if (s.iframeNavigated.canvas2dToDataUrlHash !== s.canvas2dToDataUrlHash) {
      errors.push(`${label}: navigated iframe Canvas 2D hash diverged from main frame`);
    }
    if (s.iframeNavigated.webglReadPixelsHash !== s.webglReadPixelsHash) {
      errors.push(`${label}: navigated iframe WebGL readPixels hash diverged from main frame`);
    }
    if (s.iframeNavigated.webglToDataUrlHash !== s.webglToDataUrlHash) {
      errors.push(`${label}: navigated iframe WebGL toDataURL hash diverged from main frame`);
    }
    if (s.iframeNavigated.webglRenderer !== s.webglRenderer) {
      errors.push(`${label}: navigated iframe WebGL renderer diverged from main frame`);
    }
    if (s.iframeNavigated.webglMetaHash !== s.webglMetaHash) {
      errors.push(`${label}: navigated iframe WebGL metadata hash diverged from main frame`);
    }
    if (s.iframeNavigated.hardwareConcurrency !== s.hardwareConcurrency) {
      errors.push(`${label}: navigated iframe hardwareConcurrency diverged from main frame`);
    }
    if (s.iframeNavigated.audioChannelHash !== s.audioChannelHash) {
      errors.push(`${label}: navigated iframe AudioContext hash diverged from main frame`);
    }
  }
  if (s.iframeAboutBlankStolenToDataUrlHash !== s.canvas2dToDataUrlHash) {
    errors.push(
      `${label}: synchronous about:blank iframe prototype steal bypassed Canvas 2D fingerprint lock`
    );
  }
  if (s.iframeAboutBlankStolenWebglRenderer !== s.webglRenderer) {
    errors.push(
      `${label}: synchronous about:blank iframe prototype steal bypassed WebGL getParameter lock`
    );
  }
  if (s.stealthAudit.webdriver !== false) {
    errors.push(`${label}: navigator.webdriver expected false, got ${String(s.stealthAudit.webdriver)}`);
  }
  if (!s.stealthAudit.functionToStringIsNative) {
    errors.push(`${label}: Function.prototype.toString was tampered with`);
  }
  if (!s.stealthAudit.toDataUrlHasNoPrototypeProp) {
    errors.push(`${label}: HTMLCanvasElement.prototype.toDataURL exposed constructible .prototype`);
  }
  if (s.stealthAudit.leakedWindowGlobals.length > 0) {
    errors.push(
      `${label}: leaked globals on window: ${JSON.stringify(s.stealthAudit.leakedWindowGlobals)}`
    );
  }
  if (s.stealthAudit.debuggerAttached) {
    errors.push(`${label}: wc.debugger.isAttached() must be false`);
  }
}

function diffSamples(a: CageFingerprintSample, b: CageFingerprintSample): string[] {
  const diffs: string[] = [];
  const check = (key: string, va: unknown, vb: unknown) => {
    if (va !== vb) {
      diffs.push(`${key}: expected=${JSON.stringify(va)} vs actual=${JSON.stringify(vb)}`);
    }
  };
  check('fingerprintSeed', a.fingerprintSeed, b.fingerprintSeed);
  check('fingerprintIsolationEnabled', a.fingerprintIsolationEnabled, b.fingerprintIsolationEnabled);
  check('canvas2dToDataUrlHash', a.canvas2dToDataUrlHash, b.canvas2dToDataUrlHash);
  check('canvas2dToBlobHash', a.canvas2dToBlobHash, b.canvas2dToBlobHash);
  check('canvas2dGetImageDataHash', a.canvas2dGetImageDataHash, b.canvas2dGetImageDataHash);
  check('offscreenConvertToBlobHash', a.offscreenConvertToBlobHash, b.offscreenConvertToBlobHash);
  check('webglReadPixelsHash', a.webglReadPixelsHash, b.webglReadPixelsHash);
  check('webglToDataUrlHash', a.webglToDataUrlHash, b.webglToDataUrlHash);
  check('webgl2ReadPixelsHash', a.webgl2ReadPixelsHash, b.webgl2ReadPixelsHash);
  check('webglVendor', a.webglVendor, b.webglVendor);
  check('webglRenderer', a.webglRenderer, b.webglRenderer);
  check('webgl2Renderer', a.webgl2Renderer, b.webgl2Renderer);
  check('webglMetaHash', a.webglMetaHash, b.webglMetaHash);
  check('webgl2MetaHash', a.webgl2MetaHash, b.webgl2MetaHash);
  check('hardwareConcurrency', a.hardwareConcurrency, b.hardwareConcurrency);
  check('workerHardwareConcurrency', a.workerHardwareConcurrency, b.workerHardwareConcurrency);
  check('workerWebglRenderer', a.workerWebglRenderer, b.workerWebglRenderer);
  check('audioChannelHash', a.audioChannelHash, b.audioChannelHash);
  check('audioWindowSum', a.audioWindowSum, b.audioWindowSum);
  check(
    'iframeNavigated.canvas2dToDataUrlHash',
    a.iframeNavigated.canvas2dToDataUrlHash,
    b.iframeNavigated.canvas2dToDataUrlHash
  );
  check(
    'iframeNavigated.webglReadPixelsHash',
    a.iframeNavigated.webglReadPixelsHash,
    b.iframeNavigated.webglReadPixelsHash
  );
  check(
    'iframeNavigated.webglRenderer',
    a.iframeNavigated.webglRenderer,
    b.iframeNavigated.webglRenderer
  );
  check(
    'iframeNavigated.webglMetaHash',
    a.iframeNavigated.webglMetaHash,
    b.iframeNavigated.webglMetaHash
  );
  check(
    'iframeNavigated.hardwareConcurrency',
    a.iframeNavigated.hardwareConcurrency,
    b.iframeNavigated.hardwareConcurrency
  );
  check(
    'iframeNavigated.audioChannelHash',
    a.iframeNavigated.audioChannelHash,
    b.iframeNavigated.audioChannelHash
  );
  check(
    'iframeAboutBlankStolenToDataUrlHash',
    a.iframeAboutBlankStolenToDataUrlHash,
    b.iframeAboutBlankStolenToDataUrlHash
  );
  check(
    'iframeAboutBlankStolenWebglRenderer',
    a.iframeAboutBlankStolenWebglRenderer,
    b.iframeAboutBlankStolenWebglRenderer
  );
  return diffs;
}

function samplesStrictlyEqual(a: CageFingerprintSample, b: CageFingerprintSample): boolean {
  return diffSamples(a, b).length === 0;
}

function pairwiseDistinct3(v1: string, v2: string, v3: string): boolean {
  return Boolean(v1 && v2 && v3 && v1 !== v2 && v2 !== v3 && v1 !== v3);
}

export async function runFingerprintIsolationVerification(params: {
  phase: FingerprintVerifyPhase;
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  keychainStore: KeychainSecretStore;
  userDataDir: string;
  stateFilePath?: string;
  outputPath?: string;
}): Promise<FingerprintVerificationReport> {
  const {
    phase,
    mainWindow,
    manager,
    keychainStore,
    userDataDir,
    stateFilePath,
    outputPath
  } = params;
  const errors: string[] = [];
  const frSocksServer = new LocalMockFranceSocksServer();

  try {
  if (phase === 'pass1') {
    // -------------------------------------------------------------------------
    // 0. Legacy profiles.json Auto-Backfill & Disk Persistence Test
    // -------------------------------------------------------------------------
    let legacyMigrationVerified = false;
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-fp-legacy-'));
    try {
      const legacyFile = path.join(legacyDir, 'profiles.json');
      const nowIso = new Date().toISOString();
      fs.writeFileSync(
        legacyFile,
        JSON.stringify(
          {
            schemaVersion: 1,
            profiles: [
              {
                id: 'legacy-in',
                name: 'Legacy IN',
                countryCode: 'IN',
                countryName: 'India',
                flag: '🇮🇳',
                timezone: 'Asia/Kolkata',
                locale: 'en-IN',
                cdpLocale: 'en_IN',
                acceptLanguage: 'en-IN,en;q=0.9',
                startUrl: MOCK_INSPECT_URL,
                proxy: { mode: 'single', protocol: 'mock', host: 'in', port: 0, hasPassword: false },
                workspaceMounts: [],
                createdAt: nowIso,
                updatedAt: nowIso
              },
              {
                id: 'legacy-us',
                name: 'Legacy US',
                countryCode: 'US',
                countryName: 'United States',
                flag: '🇺🇸',
                timezone: 'America/Los_Angeles',
                locale: 'en-US',
                cdpLocale: 'en_US',
                acceptLanguage: 'en-US,en;q=0.9',
                startUrl: MOCK_INSPECT_URL,
                proxy: { mode: 'single', protocol: 'mock', host: 'us', port: 0, hasPassword: false },
                workspaceMounts: [],
                createdAt: nowIso,
                updatedAt: nowIso
              }
            ]
          },
          null,
          2
        ),
        { encoding: 'utf8', mode: 0o600 }
      );
      const migStore1 = new CageProfileStore({ userDataDir: legacyDir, keychainStore });
      const loaded1 = await migStore1.initialize({ liveMode: false });
      const diskAfter1 = JSON.parse(fs.readFileSync(legacyFile, 'utf8')) as {
        profiles: Array<{ id: string; fingerprintSeed?: string; fingerprintIsolationEnabled?: boolean }>;
      };
      const migStore2 = new CageProfileStore({ userDataDir: legacyDir, keychainStore });
      const loaded2 = await migStore2.initialize({ liveMode: false });

      const sIn1 = loaded1.find((p) => p.id === 'legacy-in')?.fingerprintSeed ?? '';
      const sUs1 = loaded1.find((p) => p.id === 'legacy-us')?.fingerprintSeed ?? '';
      const sIn2 = loaded2.find((p) => p.id === 'legacy-in')?.fingerprintSeed ?? '';
      const sUs2 = loaded2.find((p) => p.id === 'legacy-us')?.fingerprintSeed ?? '';

      legacyMigrationVerified =
        isValidFingerprintSeed(sIn1) &&
        isValidFingerprintSeed(sUs1) &&
        sIn1 !== sUs1 &&
        sIn1 === sIn2 &&
        sUs1 === sUs2 &&
        diskAfter1.profiles.every(
          (p) => isValidFingerprintSeed(p.fingerprintSeed) && p.fingerprintIsolationEnabled === true
        );
      if (!legacyMigrationVerified) {
        errors.push('Legacy profiles.json auto-backfill & persistence of fingerprintSeed failed');
      }
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }

    // -------------------------------------------------------------------------
    // 1. Spawn 3 Cages Concurrently: Cage A (IN), Cage B (US), Cage C (FR)
    // -------------------------------------------------------------------------
    const frMockPort = await frSocksServer.start(0);

    await manager.createCageProfile({
      id: 'cage-c',
      name: 'Cage C (FR)',
      countryCode: 'FR',
      countryName: 'France',
      timezone: 'Europe/Paris',
      locale: 'fr-FR',
      acceptLanguage: 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
      startUrl: MOCK_INSPECT_URL,
      proxy: {
        mode: 'single',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: frMockPort
      }
    });

    await manager.initializeAllCages(MOCK_INSPECT_URL);

    // Verify 0600 preload file & preloadSig v4
    const preloadDir = path.join(userDataDir, 'cage-session-preloads');
    const preloadFileA = fs.existsSync(preloadDir)
      ? fs
          .readdirSync(preloadDir)
          .find((f) => f.startsWith('cage-web-lock-cage-a') && f.endsWith('.cjs'))
      : undefined;
    const preloadModeOctal = preloadFileA
      ? `0${(fs.statSync(path.join(preloadDir, preloadFileA)).mode & 0o777).toString(8)}`
      : null;
    if (preloadModeOctal !== '0600') {
      errors.push(`Expected 0600 session preload file permissions, got ${preloadModeOctal}`);
    }
    const managedA = manager.getManagedCage('cage-a');
    const parsedSigA = managedA.registeredPreloadSignature
      ? (JSON.parse(managedA.registeredPreloadSignature) as { v?: number; fpSeed?: string })
      : null;
    const preloadSigVersion = parsedSigA?.v ?? null;
    if (preloadSigVersion !== 5 || !isValidFingerprintSeed(parsedSigA?.fpSeed)) {
      errors.push(
        `Expected preloadSig v=5 with 64-hex fpSeed, got ${managedA.registeredPreloadSignature}`
      );
    }

    // -------------------------------------------------------------------------
    // 2. Collect Fingerprints Concurrently Across Cage A (IN), Cage B (US), Cage C (FR)
    // -------------------------------------------------------------------------
    const [sampleA1, sampleB1, sampleC1] = await Promise.all([
      collectCageFingerprintSample(manager, 'cage-a'),
      collectCageFingerprintSample(manager, 'cage-b'),
      collectCageFingerprintSample(manager, 'cage-c')
    ]);

    assertSampleStealthAndFidelity('Cage A (IN) Run #1', sampleA1, errors);
    assertSampleStealthAndFidelity('Cage B (US) Run #1', sampleB1, errors);
    assertSampleStealthAndFidelity('Cage C (FR) Run #1', sampleC1, errors);

    const crossCageUniqueness = {
      canvas2dPairwiseDistinct: pairwiseDistinct3(
        sampleA1.canvas2dToDataUrlHash,
        sampleB1.canvas2dToDataUrlHash,
        sampleC1.canvas2dToDataUrlHash
      ),
      canvasBlobPairwiseDistinct: pairwiseDistinct3(
        sampleA1.canvas2dToBlobHash,
        sampleB1.canvas2dToBlobHash,
        sampleC1.canvas2dToBlobHash
      ),
      canvasImageDataPairwiseDistinct: pairwiseDistinct3(
        sampleA1.canvas2dGetImageDataHash,
        sampleB1.canvas2dGetImageDataHash,
        sampleC1.canvas2dGetImageDataHash
      ),
      offscreenCanvasPairwiseDistinct: pairwiseDistinct3(
        sampleA1.offscreenConvertToBlobHash,
        sampleB1.offscreenConvertToBlobHash,
        sampleC1.offscreenConvertToBlobHash
      ),
      webglMetaHashPairwiseDistinct: pairwiseDistinct3(
        sampleA1.webglMetaHash,
        sampleB1.webglMetaHash,
        sampleC1.webglMetaHash
      ),
      webglRendererPairwiseDistinct: pairwiseDistinct3(
        sampleA1.webglRenderer,
        sampleB1.webglRenderer,
        sampleC1.webglRenderer
      ),
      webgl2MetaHashPairwiseDistinct: pairwiseDistinct3(
        sampleA1.webgl2MetaHash,
        sampleB1.webgl2MetaHash,
        sampleC1.webgl2MetaHash
      ),
      webglReadPixelsPairwiseDistinct: pairwiseDistinct3(
        sampleA1.webglReadPixelsHash,
        sampleB1.webglReadPixelsHash,
        sampleC1.webglReadPixelsHash
      ),
      webglToDataUrlPairwiseDistinct: pairwiseDistinct3(
        sampleA1.webglToDataUrlHash,
        sampleB1.webglToDataUrlHash,
        sampleC1.webglToDataUrlHash
      ),
      webgl2ReadPixelsPairwiseDistinct: pairwiseDistinct3(
        sampleA1.webgl2ReadPixelsHash,
        sampleB1.webgl2ReadPixelsHash,
        sampleC1.webgl2ReadPixelsHash
      ),
      audioHashPairwiseDistinct: pairwiseDistinct3(
        sampleA1.audioChannelHash,
        sampleB1.audioChannelHash,
        sampleC1.audioChannelHash
      ),
      audioWindowSumPairwiseDistinct: pairwiseDistinct3(
        sampleA1.audioWindowSum,
        sampleB1.audioWindowSum,
        sampleC1.audioWindowSum
      )
    };

    for (const [k, okVal] of Object.entries(crossCageUniqueness)) {
      if (!okVal) {
        errors.push(`3-cage pairwise uniqueness assertion failed on '${k}'`);
      }
    }

    // -------------------------------------------------------------------------
    // 3. Intra-Session Page Reload Permanence on Cage A (Run #1 === Run #2)
    // -------------------------------------------------------------------------
    const tabA = manager.getActiveTab('cage-a');
    if (!tabA) {
      throw new Error('Missing active tab for cage-a');
    }
    await reloadAndWait(tabA.view.webContents);
    const sampleA2 = await collectCageFingerprintSample(manager, 'cage-a');
    assertSampleStealthAndFidelity('Cage A (IN) Run #2 (After Reload)', sampleA2, errors);

    const cageARun1EqualsRun2Reload = samplesStrictlyEqual(sampleA1, sampleA2);
    if (!cageARun1EqualsRun2Reload) {
      errors.push('Cage A fingerprint changed after page reload (expected 100% identical)');
    }

    // -------------------------------------------------------------------------
    // 4. UI Edit Modal Fingerprint Summary + Manual Seed Reset + Toggle OFF/ON
    // -------------------------------------------------------------------------
    const editBtnPresent = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="cage-edit-cage-c"]'))`,
          true
        ),
      5000
    );
    if (!editBtnPresent) {
      errors.push('Sidebar edit button [data-testid="cage-edit-cage-c"] did not render');
    }

    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const editBtn = document.querySelector('[data-testid="cage-edit-cage-c"]');
        if (editBtn) {
          editBtn.click();
          return true;
        }
        return false;
      })()`,
      true
    );

    const modalReady = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="modal-fingerprint-section"]'))`,
          true
        ),
      5000
    );
    if (!modalReady) {
      errors.push('Edit modal [data-testid="modal-fingerprint-section"] failed to render');
    }

    const uiBeforeReset = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const panel = document.querySelector('[data-testid="profile-modal"] .modal-panel');
        const summary = (document.querySelector('[data-testid="modal-fingerprint-summary"]')?.textContent || '').trim();
        const resetBtn = document.querySelector('[data-testid="modal-fingerprint-reset-btn"]');
        if (resetBtn) resetBtn.click();
        return {
          summary,
          noOverflow: Boolean(panel && panel.scrollWidth <= panel.clientWidth + 1)
        };
      })()`,
      true
    )) as { summary: string; noOverflow: boolean };

    if (!uiBeforeReset.noOverflow) {
      errors.push('Profile modal overflowed horizontally with fingerprint section rendered');
    }
    if (!uiBeforeReset.summary.startsWith(`FP: ${sampleC1.fingerprintSeed.slice(0, 12)}`)) {
      errors.push(
        `Modal FP summary mismatch before reset: got '${uiBeforeReset.summary}', expected prefix 'FP: ${sampleC1.fingerprintSeed.slice(0, 12)}'`
      );
    }

    await sleep(60);
    const uiAfterResetClick = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const summary = (document.querySelector('[data-testid="modal-fingerprint-summary"]')?.textContent || '').trim();
        document.querySelector('[data-testid="modal-save-btn"]')?.click();
        return summary;
      })()`,
      true
    )) as string;

    const modalClosed = await waitForCondition(
      () =>
        mainWindow.webContents.executeJavaScript(
          `!document.querySelector('[data-testid="profile-modal"]')`,
          true
        ),
      8000
    );
    if (!modalClosed) {
      errors.push('Profile modal did not close cleanly after saving reset fingerprint seed');
    }

    const sampleC2AfterReset = await collectCageFingerprintSample(manager, 'cage-c');
    assertSampleStealthAndFidelity('Cage C (FR) After Seed Reset', sampleC2AfterReset, errors);

    const seedChangedAfterModalSave =
      isValidFingerprintSeed(sampleC2AfterReset.fingerprintSeed) &&
      sampleC2AfterReset.fingerprintSeed !== sampleC1.fingerprintSeed;
    const allHashesChangedAfterSeedReset =
      sampleC2AfterReset.canvas2dToDataUrlHash !== sampleC1.canvas2dToDataUrlHash &&
      sampleC2AfterReset.webglMetaHash !== sampleC1.webglMetaHash &&
      sampleC2AfterReset.webglRenderer !== sampleC1.webglRenderer &&
      sampleC2AfterReset.webglMetaHash !== sampleA1.webglMetaHash &&
      sampleC2AfterReset.webglMetaHash !== sampleB1.webglMetaHash &&
      sampleC2AfterReset.webglReadPixelsHash !== sampleC1.webglReadPixelsHash &&
      sampleC2AfterReset.webglToDataUrlHash !== sampleC1.webglToDataUrlHash &&
      sampleC2AfterReset.audioChannelHash !== sampleC1.audioChannelHash &&
      sampleC2AfterReset.canvas2dToDataUrlHash !== sampleA1.canvas2dToDataUrlHash &&
      sampleC2AfterReset.canvas2dToDataUrlHash !== sampleB1.canvas2dToDataUrlHash;

    const tabC = manager.getActiveTab('cage-c');
    if (!tabC) {
      throw new Error('Missing active tab for cage-c');
    }
    await reloadAndWait(tabC.view.webContents);
    const sampleC3Reload = await collectCageFingerprintSample(manager, 'cage-c');
    const resetHashStableAcrossReload = samplesStrictlyEqual(sampleC2AfterReset, sampleC3Reload);

    if (!seedChangedAfterModalSave || !allHashesChangedAfterSeedReset || !resetHashStableAcrossReload) {
      errors.push(
        `Seed reset check failed: seedChanged=${seedChangedAfterModalSave}, hashesChanged=${allHashesChangedAfterSeedReset}, stableAcrossReload=${resetHashStableAcrossReload}`
      );
    }

    // Verify fingerprintIsolationEnabled=false completely skips perturbation, and re-enabling restores exact seed hash
    const origSeedB = sampleB1.fingerprintSeed;
    await manager.updateCageProfile({
      id: 'cage-b',
      fingerprintIsolationEnabled: false
    });
    const hostCpuCores = os.cpus().length;
    const sampleBDisabled = await collectCageFingerprintSample(manager, 'cage-b');
    const disabledToggleRestoresNativeUnperturbedHash =
      sampleBDisabled.fingerprintIsolationEnabled === false &&
      sampleBDisabled.hardwareConcurrency === hostCpuCores &&
      sampleBDisabled.workerHardwareConcurrency === hostCpuCores &&
      sampleBDisabled.canvas2dToDataUrlHash !== sampleB1.canvas2dToDataUrlHash &&
      sampleBDisabled.webglReadPixelsHash !== sampleB1.webglReadPixelsHash &&
      sampleBDisabled.audioChannelHash !== sampleB1.audioChannelHash;

    await manager.updateCageProfile({
      id: 'cage-b',
      fingerprintSeed: origSeedB,
      fingerprintIsolationEnabled: true
    });
    const sampleBReenabled = await collectCageFingerprintSample(manager, 'cage-b');
    const reenabledToggleRestoresExactSeedHash = samplesStrictlyEqual(sampleB1, sampleBReenabled);

    if (!disabledToggleRestoresNativeUnperturbedHash || !reenabledToggleRestoresExactSeedHash) {
      errors.push(
        `Toggle fingerprintIsolationEnabled audit failed: disabledNative=${disabledToggleRestoresNativeUnperturbedHash}, reenabledExact=${reenabledToggleRestoresExactSeedHash}`
      );
    }

    if (stateFilePath) {
      const persistedState: PersistedFingerprintPass1State = {
        frMockPort,
        cageASeed: sampleA1.fingerprintSeed,
        cageBSeed: sampleB1.fingerprintSeed,
        cageCInitialSeed: sampleC1.fingerprintSeed,
        cageCResetSeed: sampleC2AfterReset.fingerprintSeed,
        cageARun1: sampleA1,
        cageARun2AfterReload: sampleA2,
        cageBRun1: sampleB1,
        cageCRun1BeforeReset: sampleC1,
        cageCRun2AfterReset: sampleC2AfterReset
      };
      fs.writeFileSync(stateFilePath, JSON.stringify(persistedState, null, 2), 'utf8');
    }

    const report: FingerprintVerificationReport = {
      ok: errors.length === 0,
      phase: 'pass1',
      timestamp: new Date().toISOString(),
      errors,
      legacyMigrationVerified,
      preloadModeOctal,
      preloadSigVersion,
      cages: {
        cageA_IN: sampleA1,
        cageB_US: sampleB1,
        cageC_FR_initial: sampleC1,
        cageC_FR_afterReset: sampleC2AfterReset
      },
      sameCageStability: {
        cageARun1EqualsRun2Reload
      },
      crossCageUniqueness,
      iframeConsistency: {
        cageAMainEqualsIframe:
          sampleA1.iframeNavigated.ok &&
          sampleA1.iframeNavigated.canvas2dToDataUrlHash === sampleA1.canvas2dToDataUrlHash &&
          sampleA1.iframeNavigated.webglMetaHash === sampleA1.webglMetaHash &&
          sampleA1.iframeNavigated.webglRenderer === sampleA1.webglRenderer &&
          sampleA1.iframeNavigated.webglReadPixelsHash === sampleA1.webglReadPixelsHash &&
          sampleA1.iframeNavigated.audioChannelHash === sampleA1.audioChannelHash,
        cageBMainEqualsIframe:
          sampleB1.iframeNavigated.ok &&
          sampleB1.iframeNavigated.canvas2dToDataUrlHash === sampleB1.canvas2dToDataUrlHash &&
          sampleB1.iframeNavigated.webglMetaHash === sampleB1.webglMetaHash &&
          sampleB1.iframeNavigated.webglRenderer === sampleB1.webglRenderer &&
          sampleB1.iframeNavigated.webglReadPixelsHash === sampleB1.webglReadPixelsHash &&
          sampleB1.iframeNavigated.audioChannelHash === sampleB1.audioChannelHash,
        cageCMainEqualsIframe:
          sampleC1.iframeNavigated.ok &&
          sampleC1.iframeNavigated.canvas2dToDataUrlHash === sampleC1.canvas2dToDataUrlHash &&
          sampleC1.iframeNavigated.webglMetaHash === sampleC1.webglMetaHash &&
          sampleC1.iframeNavigated.webglRenderer === sampleC1.webglRenderer &&
          sampleC1.iframeNavigated.webglReadPixelsHash === sampleC1.webglReadPixelsHash &&
          sampleC1.iframeNavigated.audioChannelHash === sampleC1.audioChannelHash,
        aboutBlankPrototypeStealBlocked:
          sampleA1.iframeAboutBlankStolenToDataUrlHash === sampleA1.canvas2dToDataUrlHash &&
          sampleB1.iframeAboutBlankStolenToDataUrlHash === sampleB1.canvas2dToDataUrlHash &&
          sampleC1.iframeAboutBlankStolenToDataUrlHash === sampleC1.canvas2dToDataUrlHash &&
          sampleA1.iframeAboutBlankStolenWebglRenderer === sampleA1.webglRenderer &&
          sampleB1.iframeAboutBlankStolenWebglRenderer === sampleB1.webglRenderer &&
          sampleC1.iframeAboutBlankStolenWebglRenderer === sampleC1.webglRenderer
      },
      toggleAndResetAudit: {
        uiSummaryRenderedBeforeReset: uiBeforeReset.summary,
        uiSummaryRenderedAfterResetClick: uiAfterResetClick,
        seedChangedAfterModalSave,
        allHashesChangedAfterSeedReset,
        resetHashStableAcrossReload,
        disabledToggleRestoresNativeUnperturbedHash,
        reenabledToggleRestoresExactSeedHash
      }
    };

    if (outputPath) {
      fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf8');
    }
    return report;
  }

  // ===========================================================================
  // PASS 2: Cold-Restart Permanence Verification (Same --user-data-dir)
  // ===========================================================================
  if (!stateFilePath || !fs.existsSync(stateFilePath)) {
    throw new Error(`Pass 2 missing persisted Pass 1 state file at '${stateFilePath}'`);
  }
  const pass1 = JSON.parse(
    fs.readFileSync(stateFilePath, 'utf8')
  ) as PersistedFingerprintPass1State;

  await frSocksServer.start(pass1.frMockPort);

  await manager.initializeAllCages(MOCK_INSPECT_URL);

  const [sampleA3, sampleB3, sampleC3] = await Promise.all([
    collectCageFingerprintSample(manager, 'cage-a'),
    collectCageFingerprintSample(manager, 'cage-b'),
    collectCageFingerprintSample(manager, 'cage-c')
  ]);

  assertSampleStealthAndFidelity('Cage A (IN) Run #3 (Cold Restart)', sampleA3, errors);
  assertSampleStealthAndFidelity('Cage B (US) Run #3 (Cold Restart)', sampleB3, errors);
  assertSampleStealthAndFidelity('Cage C (FR) Run #3 (Cold Restart)', sampleC3, errors);

  const cageARun2EqualsRun3ColdRestart = samplesStrictlyEqual(pass1.cageARun2AfterReload, sampleA3);
  const cageBRun1EqualsRun3ColdRestart = samplesStrictlyEqual(pass1.cageBRun1, sampleB3);
  const cageCResetEqualsRun3ColdRestart = samplesStrictlyEqual(pass1.cageCRun2AfterReset, sampleC3);

  if (!cageARun2EqualsRun3ColdRestart) {
    errors.push(
      `Cage A (IN) fingerprint drifted across cold restart: ${diffSamples(
        pass1.cageARun2AfterReload,
        sampleA3
      ).join('; ')}`
    );
  }
  if (!cageBRun1EqualsRun3ColdRestart) {
    errors.push(
      `Cage B (US) fingerprint drifted across cold restart: ${diffSamples(
        pass1.cageBRun1,
        sampleB3
      ).join('; ')}`
    );
  }
  if (!cageCResetEqualsRun3ColdRestart) {
    errors.push(
      `Cage C (FR) reset fingerprint drifted across cold restart: ${diffSamples(
        pass1.cageCRun2AfterReset,
        sampleC3
      ).join('; ')}`
    );
  }

  const report: FingerprintVerificationReport = {
    ok: errors.length === 0,
    phase: 'pass2',
    timestamp: new Date().toISOString(),
    errors,
    sameCageStability: {
      cageARun1EqualsRun2Reload: samplesStrictlyEqual(pass1.cageARun1, pass1.cageARun2AfterReload),
      cageARun2EqualsRun3ColdRestart,
      cageBRun1EqualsRun3ColdRestart,
      cageCResetEqualsRun3ColdRestart
    },
    coldRestartSamples: {
      cageA_IN_run3: sampleA3,
      cageB_US_run3: sampleB3,
      cageC_FR_run3: sampleC3
    }
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf8');
  }
  return report;
  } finally {
    await frSocksServer.stop();
  }
}
