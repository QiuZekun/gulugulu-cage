import type { BrowserWindow } from 'electron';
import net from 'node:net';
import path from 'node:path';
import type {
  CageId,
  CreatePtySessionInput,
  PtyDataEvent,
  PtyExitEvent,
  PtySessionSnapshot,
  TerminalTabPreset
} from '../shared/types';
import type { EnsureCagePtyReadyRpcResult } from './engineHostClient';

export const PTY_FRAME_DATA = 0x01;
export const PTY_FRAME_RESIZE = 0x02;
export const PTY_FRAME_EXIT = 0x03;
export const PTY_FRAME_CLOSE = 0x04;
const PTY_MAX_FRAME_BYTES = 1024 * 1024;
const PTY_MAX_HANDSHAKE_BYTES = 65536;

interface RawGuestPtyHandshakeReply {
  ok: boolean;
  error?: string;
  session_id?: string;
  cage_id?: string;
  pid?: number;
  cwd?: string;
  cols?: number;
  rows?: number;
}

interface ManagedPtySession {
  sessionId: string;
  cageId: CageId;
  title: string;
  preset: TerminalTabPreset;
  cwd: string;
  guestPid: number;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
  createdAt: string;
  socket: net.Socket;
  rxBuffer: Buffer;
  closing: boolean;
}

export interface CagePtyManagerOptions {
  mainWindow: BrowserWindow;
  ensureCageReadyForPty: (cageId: CageId) => Promise<EnsureCagePtyReadyRpcResult>;
  getActiveCageId: () => CageId;
  onSessionsChanged: () => void;
}

export class CagePtyManager {
  private readonly mainWindow: BrowserWindow;
  private readonly ensureCageReadyForPty: (
    cageId: CageId
  ) => Promise<EnsureCagePtyReadyRpcResult>;
  private readonly getActiveCageId: () => CageId;
  private readonly onSessionsChanged: () => void;

  private readonly sessions = new Map<string, ManagedPtySession>();
  private readonly sessionsByCage = new Map<CageId, Set<string>>();
  private readonly perCagePresetCounter = new Map<string, number>();
  private pendingHandshakes = 0;
  private hiddenWindowPumpTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(options: CagePtyManagerOptions) {
    this.mainWindow = options.mainWindow;
    this.ensureCageReadyForPty = options.ensureCageReadyForPty;
    this.getActiveCageId = options.getActiveCageId;
    this.onSessionsChanged = options.onSessionsChanged;
  }

  public listSessions(cageId?: CageId): PtySessionSnapshot[] {
    if (cageId !== undefined) {
      const ids = this.sessionsByCage.get(cageId);
      if (!ids) {
        return [];
      }
      const out: PtySessionSnapshot[] = [];
      for (const sid of ids) {
        const sess = this.sessions.get(sid);
        if (sess) {
          out.push(this.toSnapshot(sess));
        }
      }
      return out;
    }

    return Array.from(this.sessions.values()).map((s) => this.toSnapshot(s));
  }

  private toSnapshot(sess: ManagedPtySession): PtySessionSnapshot {
    return {
      sessionId: sess.sessionId,
      cageId: sess.cageId,
      title: sess.title,
      preset: sess.preset,
      cwd: sess.cwd,
      guestPid: sess.guestPid,
      cols: sess.cols,
      rows: sess.rows,
      exited: sess.exited,
      exitCode: sess.exitCode,
      createdAt: sess.createdAt
    };
  }

  private nextTabTitle(cageId: CageId, preset: TerminalTabPreset, argv: string[]): string {
    const key = `${cageId}:${preset}`;
    const seq = (this.perCagePresetCounter.get(key) ?? 0) + 1;
    this.perCagePresetCounter.set(key, seq);
    if (preset === 'agy') {
      return seq === 1 ? '✦ agy' : `✦ agy #${seq}`;
    }
    if (preset === 'bash') {
      return seq === 1 ? 'bash' : `bash #${seq}`;
    }
    const bin = path.basename(argv[0] || 'shell') || 'shell';
    return seq === 1 ? bin : `${bin} #${seq}`;
  }

  public async createSession(input: CreatePtySessionInput = {}): Promise<PtySessionSnapshot> {
    if (this.disposed) {
      throw new Error('CagePtyManager has been disposed');
    }

    const cageId = (input.cageId?.trim() || this.getActiveCageId()).trim();
    if (!cageId) {
      throw new Error('No active account cage selected for PTY session');
    }

    const ready = await this.ensureCageReadyForPty(cageId);
    if (!ready.pty_socket_path) {
      throw new Error(`gulugulu-engine-host did not return pty_socket_path for cage '${cageId}'`);
    }

    const cols = Math.max(2, Math.min(1000, Math.round(input.cols ?? 100)));
    const rows = Math.max(1, Math.min(500, Math.round(input.rows ?? 30)));

    let preset: TerminalTabPreset;
    let argv: string[];
    if (Array.isArray(input.argv) && input.argv.length > 0) {
      preset = input.preset ?? 'custom';
      argv = input.argv.map((x) => String(x));
    } else if (input.preset === 'agy') {
      preset = 'agy';
      argv = [
        '/bin/bash',
        '-lc',
        'printf "\\033[1;36m✦ Google Antigravity CLI (agy %s) · %s\\033[0m\\n" "$(agy --version 2>/dev/null || echo ready)" "$(pwd)"; agy; exec /bin/bash -i'
      ];
    } else {
      preset = 'bash';
      argv = ['/bin/bash', '-l'];
    }

    const title = input.title?.trim() || this.nextTabTitle(cageId, preset, argv);
    const handshakePayload =
      JSON.stringify({
        cage_id: cageId,
        cols,
        rows,
        ...(input.cwd?.trim() ? { cwd: input.cwd.trim() } : {}),
        argv,
        term: 'xterm-256color',
        ...(input.env ? { env: input.env } : {})
      }) + '\n';

    this.pendingHandshakes += 1;
    this.syncHiddenWindowPump();

    try {
      return await new Promise<PtySessionSnapshot>((resolve, reject) => {
        const sock = net.createConnection({ path: ready.pty_socket_path });
        let handshakeDone = false;
        let handshakeBuf: Buffer = Buffer.alloc(0);
        let managedSession: ManagedPtySession | null = null;

        const handshakeTimer = setTimeout(() => {
          if (!handshakeDone) {
            sock.destroy();
            reject(new Error(`PTY handshake timed out after 12s for cage '${cageId}'`));
          }
        }, 12000);

        const failBeforeHandshake = (err: Error) => {
          if (handshakeDone) {
            return;
          }
          handshakeDone = true;
          clearTimeout(handshakeTimer);
          try {
            sock.destroy();
          } catch {
            // Ignore
          }
          reject(err);
        };

        sock.once('connect', () => {
          sock.write(handshakePayload, 'utf8', (writeErr) => {
            if (writeErr) {
              failBeforeHandshake(
                new Error(`Failed sending PTY handshake for '${cageId}': ${writeErr.message}`)
              );
            }
          });
        });

        sock.on('data', (chunk: Buffer | string) => {
          const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');

          if (!handshakeDone) {
            handshakeBuf =
              handshakeBuf.length === 0 ? bufChunk : Buffer.concat([handshakeBuf, bufChunk]);
            if (handshakeBuf.length > PTY_MAX_HANDSHAKE_BYTES) {
              failBeforeHandshake(new Error('Guest PTY handshake response exceeded 64KB'));
              return;
            }
            const nlIdx = handshakeBuf.indexOf(0x0a);
            if (nlIdx === -1) {
              return;
            }

            handshakeDone = true;
            clearTimeout(handshakeTimer);
            const rawLine = handshakeBuf.subarray(0, nlIdx).toString('utf8').trim();
            const tailBytes = Buffer.from(handshakeBuf.subarray(nlIdx + 1));
            handshakeBuf = Buffer.alloc(0);

            let parsed: RawGuestPtyHandshakeReply;
            try {
              parsed = JSON.parse(rawLine) as RawGuestPtyHandshakeReply;
            } catch (err) {
              try {
                sock.destroy();
              } catch {
                // Ignore
              }
              reject(
                new Error(
                  `Invalid Guest PTY handshake JSON '${rawLine.slice(0, 120)}': ${
                    err instanceof Error ? err.message : String(err)
                  }`
                )
              );
              return;
            }

            if (!parsed.ok || !parsed.session_id) {
              try {
                sock.destroy();
              } catch {
                // Ignore
              }
              reject(
                new Error(
                  `Guest PTY handshake failed for '${cageId}': ${parsed.error || 'unknown_error'}`
                )
              );
              return;
            }

            const session: ManagedPtySession = {
              sessionId: parsed.session_id,
              cageId,
              title,
              preset,
              cwd: parsed.cwd || ready.default_cwd || `/data/cages/${cageId}/home`,
              guestPid: Number(parsed.pid ?? 0),
              cols: Number(parsed.cols ?? cols),
              rows: Number(parsed.rows ?? rows),
              exited: false,
              exitCode: null,
              createdAt: new Date().toISOString(),
              socket: sock,
              rxBuffer: Buffer.alloc(0),
              closing: false
            };
            managedSession = session;
            this.sessions.set(session.sessionId, session);
            let cageSet = this.sessionsByCage.get(cageId);
            if (!cageSet) {
              cageSet = new Set<string>();
              this.sessionsByCage.set(cageId, cageSet);
            }
            cageSet.add(session.sessionId);
            this.syncHiddenWindowPump();
            this.onSessionsChanged();

            resolve(this.toSnapshot(session));

            if (tailBytes.length > 0) {
              setImmediate(() => {
                if (!session.closing) {
                  session.rxBuffer =
                    session.rxBuffer.length === 0
                      ? tailBytes
                      : Buffer.concat([session.rxBuffer, tailBytes]);
                  this.consumeIncomingFrames(session);
                }
              });
            }
            return;
          }

          if (managedSession && !managedSession.closing) {
            managedSession.rxBuffer =
              managedSession.rxBuffer.length === 0
                ? bufChunk
                : Buffer.concat([managedSession.rxBuffer, bufChunk]);
            this.consumeIncomingFrames(managedSession);
          }
        });

        sock.on('error', (err: Error) => {
          if (!handshakeDone) {
            failBeforeHandshake(
              new Error(`PTY Unix socket error for '${cageId}': ${err.message}`)
            );
            return;
          }
          if (managedSession && !managedSession.closing && !managedSession.exited) {
            this.handleRemoteSessionClosed(managedSession, 1);
          }
        });

        sock.on('close', () => {
          if (!handshakeDone) {
            failBeforeHandshake(
              new Error(`PTY Unix socket closed before handshake completed for '${cageId}'`)
            );
            return;
          }
          if (managedSession && !managedSession.closing && !managedSession.exited) {
            this.handleRemoteSessionClosed(managedSession, managedSession.exitCode ?? 0);
          }
        });
      });
    } finally {
      this.pendingHandshakes = Math.max(0, this.pendingHandshakes - 1);
      this.syncHiddenWindowPump();
    }
  }

  private consumeIncomingFrames(session: ManagedPtySession): void {
    while (session.rxBuffer.length >= 5) {
      const frameType = session.rxBuffer.readUInt8(0);
      const frameLen = session.rxBuffer.readUInt32BE(1);
      if (frameLen > PTY_MAX_FRAME_BYTES) {
        this.closeSession(session.sessionId);
        return;
      }
      if (session.rxBuffer.length < 5 + frameLen) {
        return;
      }

      const payload = session.rxBuffer.subarray(5, 5 + frameLen);
      session.rxBuffer =
        session.rxBuffer.length === 5 + frameLen
          ? Buffer.alloc(0)
          : session.rxBuffer.subarray(5 + frameLen);

      if (frameType === PTY_FRAME_DATA) {
        if (payload.length > 0 && !this.mainWindow.isDestroyed()) {
          const event: PtyDataEvent = {
            sessionId: session.sessionId,
            cageId: session.cageId,
            data: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength).slice()
          };
          this.mainWindow.webContents.send('pty:data', event);
        }
      } else if (frameType === PTY_FRAME_EXIT) {
        const code = payload.length >= 4 ? payload.readInt32BE(0) : 0;
        this.handleRemoteSessionClosed(session, code);
        return;
      }
    }
  }

  private handleRemoteSessionClosed(session: ManagedPtySession, exitCode: number): void {
    if (session.exited) {
      return;
    }
    session.exited = true;
    session.exitCode = exitCode;
    try {
      session.socket.destroy();
    } catch {
      // Ignore
    }
    if (!this.mainWindow.isDestroyed()) {
      const exitEvt: PtyExitEvent = {
        sessionId: session.sessionId,
        cageId: session.cageId,
        exitCode
      };
      this.mainWindow.webContents.send('pty:exit', exitEvt);
    }
    this.syncHiddenWindowPump();
    this.onSessionsChanged();
  }

  public write(sessionId: string, data: string | Uint8Array): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.exited || session.closing || session.socket.destroyed) {
      return;
    }
    const payload =
      typeof data === 'string'
        ? Buffer.from(data, 'utf8')
        : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (payload.length === 0) {
      return;
    }

    const maxChunk = PTY_MAX_FRAME_BYTES;
    for (let offset = 0; offset < payload.length; offset += maxChunk) {
      const slice = payload.subarray(offset, Math.min(payload.length, offset + maxChunk));
      const frame = Buffer.allocUnsafe(5 + slice.length);
      frame.writeUInt8(PTY_FRAME_DATA, 0);
      frame.writeUInt32BE(slice.length, 1);
      slice.copy(frame, 5);
      session.socket.write(frame);
    }
  }

  public resize(sessionId: string, cols: number, rows: number): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.exited || session.closing || session.socket.destroyed) {
      return;
    }
    const cleanCols = Math.max(2, Math.min(1000, Math.round(cols)));
    const cleanRows = Math.max(1, Math.min(500, Math.round(rows)));
    if (
      !Number.isFinite(cleanCols) ||
      !Number.isFinite(cleanRows) ||
      (session.cols === cleanCols && session.rows === cleanRows)
    ) {
      return;
    }
    session.cols = cleanCols;
    session.rows = cleanRows;

    const frame = Buffer.allocUnsafe(9);
    frame.writeUInt8(PTY_FRAME_RESIZE, 0);
    frame.writeUInt32BE(4, 1);
    frame.writeUInt16BE(cleanCols, 5);
    frame.writeUInt16BE(cleanRows, 7);
    session.socket.write(frame);
  }

  public closeSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    session.closing = true;
    this.sessions.delete(sessionId);
    const cageSet = this.sessionsByCage.get(session.cageId);
    if (cageSet) {
      cageSet.delete(sessionId);
      if (cageSet.size === 0) {
        this.sessionsByCage.delete(session.cageId);
      }
    }

    if (!session.exited && !session.socket.destroyed) {
      try {
        const closeFrame = Buffer.alloc(5);
        closeFrame.writeUInt8(PTY_FRAME_CLOSE, 0);
        closeFrame.writeUInt32BE(0, 1);
        session.socket.end(closeFrame);
        setTimeout(() => {
          try {
            if (!session.socket.destroyed) {
              session.socket.destroy();
            }
          } catch {
            // Ignore
          }
        }, 120).unref();
      } catch {
        try {
          session.socket.destroy();
        } catch {
          // Ignore
        }
      }
    } else {
      try {
        session.socket.destroy();
      } catch {
        // Ignore
      }
    }

    this.syncHiddenWindowPump();
    this.onSessionsChanged();
    return true;
  }

  public closeAllForCage(cageId: CageId): number {
    const ids = this.sessionsByCage.get(cageId);
    if (!ids || ids.size === 0) {
      return 0;
    }
    const copy = [...ids];
    for (const sid of copy) {
      this.closeSession(sid);
    }
    return copy.length;
  }

  private syncHiddenWindowPump(): void {
    const activeOpen = Array.from(this.sessions.values()).some((s) => !s.exited && !s.closing);
    const windowHidden =
      !this.mainWindow.isDestroyed() && !this.mainWindow.isVisible();
    const shouldPump = !this.disposed && windowHidden && (activeOpen || this.pendingHandshakes > 0);

    if (shouldPump) {
      if (!this.hiddenWindowPumpTimer) {
        this.hiddenWindowPumpTimer = setInterval(() => {
          if (this.disposed) {
            this.syncHiddenWindowPump();
          }
        }, 20);
        this.hiddenWindowPumpTimer.unref();
      }
    } else if (this.hiddenWindowPumpTimer) {
      clearInterval(this.hiddenWindowPumpTimer);
      this.hiddenWindowPumpTimer = null;
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const sid of [...this.sessions.keys()]) {
      this.closeSession(sid);
    }
    if (this.hiddenWindowPumpTimer) {
      clearInterval(this.hiddenWindowPumpTimer);
      this.hiddenWindowPumpTimer = null;
    }
  }
}
