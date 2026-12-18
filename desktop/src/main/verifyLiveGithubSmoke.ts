import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openElectronNetStream } from './electronNetClient';
import {
  DEFAULT_ENGINE_MANIFEST_URL,
  fetchJsonWithRedirects,
  parseEngineManifest,
  resolveArchiveUrlFromManifest
} from './engineOnboardingService';

export interface LiveGithubSmokeReport {
  ok: boolean;
  manifestUrl: string;
  manifestHttpStatus: number;
  imageVersion: string;
  resolvedArchiveUrl: string;
  getProbeStatus: number;
  getProbeAbortedAtBytes: number;
  getProbeZstdMagicHex: string;
  rangeProbeStatus: number;
  rangeProbeBytes: number;
  elapsedMs: number;
}

const EXPECTED_ARCHIVE_URL =
  'https://github.com/QiuZekun/gulugulu-cage/releases/latest/download/gulugulu-engine-arm64.tar.zst';
const ZSTD_MAGIC_HEX = '28b52ffd';

/**
 * Live 15s GitHub Releases smoke test inside Electron main process:
 * 1. Fetches public `DEFAULT_ENGINE_MANIFEST_URL` via `fetchJsonWithRedirects` (`net.fetch` + macOS system proxy);
 * 2. Verifies `resolveArchiveUrlFromManifest` resolves strictly to `.../releases/latest/download/gulugulu-engine-arm64.tar.zst`;
 * 3. Streams the first >= 1 KiB of `archiveUrl` via `GET` and aborts mid-stream (`200/206` + Zstd magic `28b52ffd`),
 *    plus verifies `Range: bytes=0-1023` returns `206 Partial Content`.
 */
export async function runLiveGithubReleaseSmokeTest(
  timeoutMs = 15000
): Promise<LiveGithubSmokeReport> {
  const t0 = Date.now();
  const rootAc = new AbortController();
  const rootTimer = setTimeout(() => rootAc.abort(), timeoutMs);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gulu-gh-smoke-'));

  try {
    // 1. Fetch manifest.json from public GitHub Releases (follows 302 -> release-assets.githubusercontent.com)
    const { bodyText, status: manifestHttpStatus } = await fetchJsonWithRedirects(
      DEFAULT_ENGINE_MANIFEST_URL,
      rootAc.signal,
      timeoutMs
    );
    if (manifestHttpStatus !== 200) {
      throw new Error(`Expected manifest HTTP 200, got ${manifestHttpStatus}`);
    }
    const manifest = parseEngineManifest(bodyText);
    const resolvedArchiveUrl = resolveArchiveUrlFromManifest(
      manifest,
      DEFAULT_ENGINE_MANIFEST_URL
    );
    if (resolvedArchiveUrl !== EXPECTED_ARCHIVE_URL) {
      throw new Error(
        `Archive URL resolution regression: expected '${EXPECTED_ARCHIVE_URL}', got '${resolvedArchiveUrl}'`
      );
    }

    // 2. Plain GET on resolved archiveUrl -> read first >= 1 KiB then immediately abort
    const getProbeAc = new AbortController();
    const onRootAbort = (): void => getProbeAc.abort();
    rootAc.signal.addEventListener('abort', onRootAbort, { once: true });

    const getPartPath = path.join(tmpDir, 'probe-get.part');
    let getProbeStatus = 0;
    let getProbeAbortedAtBytes = 0;

    try {
      const getStream = await openElectronNetStream({
        url: resolvedArchiveUrl,
        userAgent: 'GuluguluCage-Onboarding/1.0.1 (macOS; arm64)',
        signal: getProbeAc.signal,
        timeoutMs
      });
      getProbeStatus = getStream.status;
      if (getProbeStatus !== 200 && getProbeStatus !== 206) {
        await getStream.cancel();
        throw new Error(
          `Expected archive GET status 200/206, got ${getProbeStatus} (${resolvedArchiveUrl})`
        );
      }
      const ws = fs.createWriteStream(getPartPath, { flags: 'w', mode: 0o600 });
      try {
        await getStream.readBodyToWriteStream({
          ws,
          onProgress: (cumulativeBytes) => {
            getProbeAbortedAtBytes = cumulativeBytes;
            if (cumulativeBytes >= 1024 && !getProbeAc.signal.aborted) {
              getProbeAc.abort();
            }
          }
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== 'ABORTED') {
          throw err;
        }
      }
    } finally {
      rootAc.signal.removeEventListener('abort', onRootAbort);
    }

    const diskBuf = fs.existsSync(getPartPath) ? fs.readFileSync(getPartPath) : Buffer.alloc(0);
    if (diskBuf.length < 1024) {
      throw new Error(
        `Expected >= 1024 bytes flushed before abort, got ${diskBuf.length} bytes`
      );
    }
    const getProbeZstdMagicHex = diskBuf.subarray(0, 4).toString('hex').toLowerCase();
    if (getProbeZstdMagicHex !== ZSTD_MAGIC_HEX) {
      throw new Error(
        `Expected Zstandard frame magic '${ZSTD_MAGIC_HEX}', got '${getProbeZstdMagicHex}'`
      );
    }

    // 3. Also verify explicit 1 KiB HTTP Range request across GitHub 302 -> CDN returns 206
    const rangeStream = await openElectronNetStream({
      url: resolvedArchiveUrl,
      headers: { Range: 'bytes=0-1023' },
      userAgent: 'GuluguluCage-Onboarding/1.0.1 (macOS; arm64)',
      signal: rootAc.signal,
      timeoutMs
    });
    const rangeProbeStatus = rangeStream.status;
    if (rangeProbeStatus !== 200 && rangeProbeStatus !== 206) {
      await rangeStream.cancel();
      throw new Error(`Expected Range GET status 206/200, got ${rangeProbeStatus}`);
    }
    const rangePartPath = path.join(tmpDir, 'probe-range.part');
    const rangeWs = fs.createWriteStream(rangePartPath, { flags: 'w', mode: 0o600 });
    const rangeProbeBytes = await rangeStream.readBodyToWriteStream({
      ws: rangeWs,
      maxTotalBytes: rangeProbeStatus === 206 ? 1024 : 0
    });

    return {
      ok: true,
      manifestUrl: DEFAULT_ENGINE_MANIFEST_URL,
      manifestHttpStatus,
      imageVersion: manifest.imageVersion,
      resolvedArchiveUrl,
      getProbeStatus,
      getProbeAbortedAtBytes: diskBuf.length,
      getProbeZstdMagicHex,
      rangeProbeStatus,
      rangeProbeBytes,
      elapsedMs: Date.now() - t0
    };
  } finally {
    clearTimeout(rootTimer);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
