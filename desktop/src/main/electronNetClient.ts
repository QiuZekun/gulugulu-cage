import { app, net, session } from 'electron';
import fs from 'node:fs';

export const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 30000;

let directLoopbackSessionPromise: Promise<Electron.Session> | null = null;

/**
 * Returns `true` when `rawHostname` points to a local loopback address (`127.0.0.1`, `localhost`, `::1`).
 * Loopback targets MUST always connect directly with zero proxy (`mode: 'direct'`) even when a
 * macOS system proxy / PAC rule is active, while external HTTPS targets use Electron `net.fetch`
 * to automatically inherit macOS System Proxy settings (e.g. Clash / Surge System Proxy mode).
 */
export function isLoopbackHostname(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return false;
  }
  return (
    host === '127.0.0.1' ||
    host === 'localhost' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host.endsWith('.localhost')
  );
}

async function getDirectLoopbackSession(): Promise<Electron.Session> {
  if (!directLoopbackSessionPromise) {
    directLoopbackSessionPromise = (async () => {
      if (!app.isReady()) {
        await app.whenReady();
      }
      const ses = session.fromPartition('gulugulu-loopback-direct', { cache: false });
      await ses.setProxy({ mode: 'direct' });
      return ses;
    })().catch((err) => {
      directLoopbackSessionPromise = null;
      throw err;
    });
  }
  return directLoopbackSessionPromise;
}

export function formatHttpStatusLabel(status: number, statusText?: string): string {
  const cleanedText = (statusText ?? '').trim();
  return cleanedText ? `HTTP ${status} ${cleanedText}` : `HTTP ${status}`;
}

export interface OpenElectronNetStreamParams {
  url: string;
  headers?: Record<string, string>;
  userAgent: string;
  signal: AbortSignal;
  timeoutMs?: number;
  timeoutErrorMessage?: string;
}

export interface ElectronNetStreamHandle {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly requestedUrl: string;
  readonly usedDirectLoopback: boolean;
  readBodyText(params: {
    maxBytes: number;
    overflowErrorMessage: string;
  }): Promise<string>;
  readBodyToWriteStream(params: {
    ws: fs.WriteStream;
    initialBytes?: number;
    maxTotalBytes?: number;
    onProgress?: (cumulativeBytes: number, chunkBytes: number) => void;
  }): Promise<number>;
  cancel(): Promise<void>;
}

/**
 * Opens an HTTP/HTTPS stream using Electron's Chromium network stack (`net.fetch` after `app.whenReady()`):
 * - External `https://` / `http://` URLs automatically honor macOS System Proxy settings (Clash / Surge / PAC).
 * - Local `127.0.0.1` / `localhost` / `[::1]` URLs strictly bypass all proxies (`mode: 'direct'`).
 * - Follows HTTP 301/302/303/307/308 redirects (including cross-origin GitHub Releases -> `release-assets.githubusercontent.com`),
 *   preserves `Range: bytes=...` headers for HTTP 206 resume, enforces a 30s connect/idle watchdog timer,
 *   and supports immediate `AbortSignal` cancellation/pause without buffering files in memory.
 */
export async function openElectronNetStream(
  params: OpenElectronNetStreamParams
): Promise<ElectronNetStreamHandle> {
  if (params.signal.aborted) {
    throw new Error('ABORTED');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(params.url);
  } catch {
    throw new Error(`无效的请求地址: ${params.url}`);
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new Error(
      `不支持的请求协议 (${parsedUrl.protocol})，仅支持 https:// 或 http://：${params.url}`
    );
  }

  if (!app.isReady()) {
    await app.whenReady();
  }
  if (params.signal.aborted) {
    throw new Error('ABORTED');
  }

  const requestedUrl = parsedUrl.toString();
  const usedDirectLoopback = isLoopbackHostname(parsedUrl.hostname);
  const timeoutMs = Math.max(1000, params.timeoutMs ?? DEFAULT_HTTP_IDLE_TIMEOUT_MS);
  const timeoutMessage =
    params.timeoutErrorMessage ??
    `连接服务器超时（${Math.round(timeoutMs / 1000)}s），请检查网络或 macOS 系统代理设置（URL: ${requestedUrl}）`;

  const attemptController = new AbortController();
  let timedOut = false;
  let idleTimer: NodeJS.Timeout | null = null;
  let cleanedUp = false;

  const clearIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const resetIdleTimer = (): void => {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      timedOut = true;
      attemptController.abort();
    }, timeoutMs);
  };

  const onCallerAbort = (): void => {
    clearIdleTimer();
    attemptController.abort();
  };

  const cleanupListeners = (): void => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    clearIdleTimer();
    params.signal.removeEventListener('abort', onCallerAbort);
  };

  params.signal.addEventListener('abort', onCallerAbort, { once: true });
  if (params.signal.aborted) {
    cleanupListeners();
    throw new Error('ABORTED');
  }

  const requestHeaders: Record<string, string> = {
    'User-Agent': params.userAgent,
    Accept: '*/*',
    ...(params.headers ?? {})
  };

  const fetchInit: RequestInit & { bypassCustomProtocolHandlers?: boolean } = {
    method: 'GET',
    headers: requestHeaders,
    redirect: 'follow',
    cache: 'no-store',
    credentials: 'omit',
    bypassCustomProtocolHandlers: true,
    signal: attemptController.signal
  };

  let response: Response;
  try {
    resetIdleTimer();
    if (usedDirectLoopback) {
      const directSes = await getDirectLoopbackSession();
      response = await directSes.fetch(requestedUrl, fetchInit);
    } else {
      response = await net.fetch(requestedUrl, fetchInit);
    }
    clearIdleTimer();
  } catch (err) {
    cleanupListeners();
    if (params.signal.aborted) {
      throw new Error('ABORTED');
    }
    if (timedOut) {
      throw new Error(timeoutMessage);
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`网络请求失败（${detail}，URL: ${requestedUrl}）`);
  }

  const normalizeStreamError = (err: unknown): Error => {
    if (params.signal.aborted) {
      return new Error('ABORTED');
    }
    if (timedOut) {
      return new Error(timeoutMessage);
    }
    if (err instanceof Error) {
      if (err.message.includes(requestedUrl)) {
        return err;
      }
      return new Error(`${err.message}（URL: ${requestedUrl}）`);
    }
    return new Error(`${String(err)}（URL: ${requestedUrl}）`);
  };

  const cancel = async (): Promise<void> => {
    cleanupListeners();
    attemptController.abort();
    if (response.body && !response.body.locked) {
      await response.body.cancel().catch(() => {});
    }
  };

  const readBodyText = async (textOpts: {
    maxBytes: number;
    overflowErrorMessage: string;
  }): Promise<string> => {
    if (!response.body) {
      cleanupListeners();
      return '';
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        if (params.signal.aborted) {
          throw new Error('ABORTED');
        }
        resetIdleTimer();
        const { done, value } = await reader.read();
        clearIdleTimer();
        if (done) {
          break;
        }
        if (!value || value.byteLength === 0) {
          continue;
        }
        totalBytes += value.byteLength;
        if (totalBytes > textOpts.maxBytes) {
          attemptController.abort();
          throw new Error(`${textOpts.overflowErrorMessage}（URL: ${requestedUrl}）`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      return Buffer.concat(chunks).toString('utf8');
    } catch (err) {
      throw normalizeStreamError(err);
    } finally {
      cleanupListeners();
      await reader.cancel().catch(() => {});
    }
  };

  const readBodyToWriteStream = async (streamOpts: {
    ws: fs.WriteStream;
    initialBytes?: number;
    maxTotalBytes?: number;
    onProgress?: (cumulativeBytes: number, chunkBytes: number) => void;
  }): Promise<number> => {
    const { ws, initialBytes = 0, maxTotalBytes = 0, onProgress } = streamOpts;
    let cumulativeBytes = initialBytes;
    let receivedThisAttempt = 0;
    let wsError: Error | null = null;

    const onWsError = (err: Error): void => {
      wsError = err;
      attemptController.abort();
    };
    ws.on('error', onWsError);

    const flushAndCloseWriteStream = (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (wsError) {
          ws.destroy();
          reject(wsError);
          return;
        }
        if (ws.writableEnded || ws.destroyed) {
          resolve();
          return;
        }
        ws.end(() => {
          if (wsError) {
            reject(wsError);
          } else {
            resolve();
          }
        });
      });

    const contentLengthHeader = Number(response.headers.get('content-length') ?? 0);
    const expectedAttemptBytes =
      Number.isFinite(contentLengthHeader) && contentLengthHeader > 0
        ? Math.round(contentLengthHeader)
        : 0;

    let streamFailure: Error | null = null;
    const reader = response.body ? response.body.getReader() : null;

    try {
      if (reader) {
        while (true) {
          if (params.signal.aborted) {
            throw new Error('ABORTED');
          }
          if (wsError) {
            throw wsError;
          }
          resetIdleTimer();
          const { done, value } = await reader.read();
          clearIdleTimer();
          if (done) {
            break;
          }
          if (!value || value.byteLength === 0) {
            continue;
          }
          const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          receivedThisAttempt += chunk.length;
          cumulativeBytes += chunk.length;

          if (maxTotalBytes > 0 && cumulativeBytes > maxTotalBytes) {
            attemptController.abort();
            throw new Error(
              `DOWNLOAD_SIZE_OVERFLOW: 下载数据超出清单声明大小（期望 ${maxTotalBytes} 字节，已收 ${cumulativeBytes} 字节，URL: ${requestedUrl}）`
            );
          }

          if (!ws.write(chunk)) {
            await new Promise<void>((resolve, reject) => {
              const onDrain = (): void => {
                ws.off('error', onDrainErr);
                resolve();
              };
              const onDrainErr = (err: Error): void => {
                ws.off('drain', onDrain);
                reject(err);
              };
              ws.once('drain', onDrain);
              ws.once('error', onDrainErr);
            });
          }

          onProgress?.(cumulativeBytes, chunk.length);
        }
      }

      if (expectedAttemptBytes > 0 && receivedThisAttempt !== expectedAttemptBytes) {
        throw new Error(
          `下载连接提前断开（本次已接收 ${receivedThisAttempt} / ${expectedAttemptBytes} 字节，URL: ${requestedUrl}）`
        );
      }
    } catch (err) {
      streamFailure = wsError ?? normalizeStreamError(err);
    } finally {
      cleanupListeners();
      if (reader) {
        await reader.cancel().catch(() => {});
      }
      ws.off('error', onWsError);
    }

    try {
      await flushAndCloseWriteStream();
    } catch (closeErr) {
      if (!streamFailure) {
        streamFailure =
          closeErr instanceof Error ? closeErr : new Error(String(closeErr));
      }
    }

    if (streamFailure) {
      throw streamFailure;
    }
    return cumulativeBytes;
  };

  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    requestedUrl,
    usedDirectLoopback,
    readBodyText,
    readBodyToWriteStream,
    cancel
  };
}
