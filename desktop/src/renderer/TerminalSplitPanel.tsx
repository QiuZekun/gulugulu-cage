import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react';
import type {
  CageId,
  CageStateSnapshot,
  CreatePtySessionInput,
  PtySessionSnapshot,
  TerminalTabPreset,
  ThemeMode
} from '../shared/types';

const XTERM_DARK_THEME: ITheme = {
  background: '#080b11',
  foreground: '#e6edf6',
  cursor: '#818cf8',
  cursorAccent: '#080b11',
  selectionBackground: 'rgba(99, 102, 241, 0.34)',
  black: '#1e2433',
  red: '#f87171',
  green: '#34d399',
  yellow: '#fbbf24',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#e2e8f0',
  brightBlack: '#64748b',
  brightRed: '#fca5a5',
  brightGreen: '#6ee7b7',
  brightYellow: '#fde68a',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#f8fafc'
};

const XTERM_LIGHT_THEME: ITheme = {
  background: '#f8fafc',
  foreground: '#0f172a',
  cursor: '#4f46e5',
  cursorAccent: '#f8fafc',
  selectionBackground: 'rgba(79, 70, 229, 0.22)',
  black: '#0f172a',
  red: '#dc2626',
  green: '#059669',
  yellow: '#d97706',
  blue: '#2563eb',
  magenta: '#7c3aed',
  cyan: '#0891b2',
  brightBlack: '#475569',
  brightRed: '#ef4444',
  brightGreen: '#10b981',
  brightYellow: '#f59e0b',
  brightBlue: '#3b82f6',
  brightMagenta: '#8b5cf6',
  brightCyan: '#06b6d4',
  white: '#cbd5e1',
  brightWhite: '#ffffff'
};

interface MountedXtermInstance {
  sessionId: string;
  cageId: CageId;
  term: Terminal;
  fitAddon: FitAddon;
  webglAddon: WebglAddon | null;
  rendererMode: 'webgl' | 'dom-fallback';
  hostEl: HTMLDivElement;
  cleanupListeners: () => void;
}

export interface XtermSessionDiagnostic {
  sessionId: string;
  cageId: CageId;
  cols: number;
  rows: number;
  rendererMode: 'webgl' | 'dom-fallback';
  bufferText: string;
}

declare global {
  interface Window {
    __guluXtermDiagnostics?: {
      getSessionDiagnostic: (sessionId: string) => XtermSessionDiagnostic | null;
      listMountedSessionIds: () => string[];
      selectAllAndGetText: (sessionId: string) => string;
      clearTerminal: (sessionId: string) => boolean;
    };
  }
}

export interface TerminalSplitPanelHandle {
  openTabForCage: (
    cageId: CageId,
    preset?: TerminalTabPreset,
    extra?: Omit<CreatePtySessionInput, 'cageId' | 'preset'>
  ) => Promise<PtySessionSnapshot | null>;
  ensureTabForCage: (cageId: CageId, preset?: TerminalTabPreset) => Promise<void>;
  focusActiveTerminal: () => void;
}

export interface TerminalSplitPanelProps {
  visible: boolean;
  widthPx: number;
  theme: ThemeMode;
  activeCage: CageStateSnapshot | null;
  cages: Record<CageId, CageStateSnapshot>;
  onClosePanel: () => void;
  onOpenLinkInSameCage: (cageId: CageId, url: string) => void;
}

function readTerminalBufferText(term: Terminal, maxLines = 300): string {
  const buf = term.buffer.active;
  const total = buf.length;
  let start = Math.max(0, total - maxLines);
  while (start > 0 && buf.getLine(start)?.isWrapped) {
    start--;
  }
  const lines: string[] = [];
  for (let i = start; i < total; i++) {
    const line = buf.getLine(i);
    if (!line) {
      continue;
    }
    const nextWrapped = Boolean(i + 1 < total && buf.getLine(i + 1)?.isWrapped);
    const text = line.translateToString(!nextWrapped);
    if (line.isWrapped && lines.length > 0) {
      lines[lines.length - 1] += text;
    } else {
      lines.push(text);
    }
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.join('\n');
}

export const TerminalSplitPanel = forwardRef<TerminalSplitPanelHandle, TerminalSplitPanelProps>(
  function TerminalSplitPanel(props, ref): React.JSX.Element {
    const {
      visible,
      widthPx,
      theme,
      activeCage,
      cages,
      onClosePanel,
      onOpenLinkInSameCage
    } = props;

    const [tabsByCage, setTabsByCage] = useState<Record<CageId, PtySessionSnapshot[]>>({});
    const [activeSessionByCage, setActiveSessionByCage] = useState<Record<CageId, string>>({});
    const [spawningByCage, setSpawningByCage] = useState<Record<CageId, boolean>>({});
    const [errorByCage, setErrorByCage] = useState<Record<CageId, string | null>>({});

    const stageHostRef = useRef<HTMLDivElement | null>(null);
    const instancesRef = useRef<Map<string, MountedXtermInstance>>(new Map());
    const pendingChunksRef = useRef<Map<string, Uint8Array[]>>(new Map());
    const pendingExitRef = useRef<Map<string, number>>(new Map());
    const tabsByCageRef = useRef<Record<CageId, PtySessionSnapshot[]>>(tabsByCage);
    tabsByCageRef.current = tabsByCage;
    const ensureInFlightByCageRef = useRef<Map<CageId, Promise<PtySessionSnapshot | null>>>(
      new Map()
    );
    const themeRef = useRef<ThemeMode>(theme);
    themeRef.current = theme;

    const openLinkRef = useRef(onOpenLinkInSameCage);
    openLinkRef.current = onOpenLinkInSameCage;

    const activeCageId = activeCage?.id ?? '';
    const activeCageTabs = activeCageId ? tabsByCage[activeCageId] ?? [] : [];
    const activeSessionId = useMemo(() => {
      if (!activeCageId) {
        return '';
      }
      const preferred = activeSessionByCage[activeCageId];
      if (preferred && activeCageTabs.some((t) => t.sessionId === preferred)) {
        return preferred;
      }
      return activeCageTabs[0]?.sessionId ?? '';
    }, [activeCageId, activeSessionByCage, activeCageTabs]);

    const enableWebglOnVisibleInstance = useCallback((target: MountedXtermInstance) => {
      // Release WebGL contexts on non-visible instances so multi-tab sessions never hit Chromium's 16-context cap
      for (const inst of instancesRef.current.values()) {
        if (inst.sessionId !== target.sessionId && inst.webglAddon) {
          try {
            inst.webglAddon.dispose();
          } catch {
            // Ignore
          }
          inst.webglAddon = null;
          inst.rendererMode = 'dom-fallback';
        }
      }

      if (target.webglAddon) {
        return;
      }
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          try {
            addon.dispose();
          } catch {
            // Ignore
          }
          if (target.webglAddon === addon) {
            target.webglAddon = null;
            target.rendererMode = 'dom-fallback';
          }
        });
        target.term.loadAddon(addon);
        target.webglAddon = addon;
        target.rendererMode = 'webgl';
      } catch {
        target.webglAddon = null;
        target.rendererMode = 'dom-fallback';
      }
    }, []);

    const fitActiveInstance = useCallback(() => {
      if (!visible || !activeSessionId) {
        return;
      }
      const inst = instancesRef.current.get(activeSessionId);
      const stage = stageHostRef.current;
      if (!inst || !stage) {
        return;
      }
      if (stage.clientWidth < 40 || stage.clientHeight < 28) {
        return;
      }
      try {
        inst.fitAddon.fit();
        if (inst.term.cols >= 2 && inst.term.rows >= 1) {
          void window.gulugulu.ptyResize(inst.sessionId, inst.term.cols, inst.term.rows);
        }
      } catch {
        // Ignore fit errors during transient unmount
      }
    }, [visible, activeSessionId]);

    const destroyXtermInstance = useCallback((sessionId: string) => {
      pendingChunksRef.current.delete(sessionId);
      pendingExitRef.current.delete(sessionId);
      const inst = instancesRef.current.get(sessionId);
      if (!inst) {
        return;
      }
      instancesRef.current.delete(sessionId);
      try {
        inst.cleanupListeners();
      } catch {
        // Ignore
      }
      if (inst.webglAddon) {
        try {
          inst.webglAddon.dispose();
        } catch {
          // Ignore
        }
        inst.webglAddon = null;
      }
      try {
        inst.term.dispose();
      } catch {
        // Ignore
      }
      try {
        inst.hostEl.remove();
      } catch {
        // Ignore
      }
    }, []);

    const ensureXtermMounted = useCallback(
      (session: PtySessionSnapshot): MountedXtermInstance | null => {
        const existing = instancesRef.current.get(session.sessionId);
        if (existing) {
          return existing;
        }
        const stage = stageHostRef.current;
        if (!stage) {
          return null;
        }

        const hostEl = document.createElement('div');
        hostEl.className = 'xterm-instance-slot';
        hostEl.dataset.sessionId = session.sessionId;
        hostEl.dataset.cageId = session.cageId;
        stage.appendChild(hostEl);

        const term = new Terminal({
          cols: session.cols || 100,
          rows: session.rows || 30,
          cursorBlink: true,
          cursorStyle: 'bar',
          fontFamily: "ui-monospace, 'SF Mono', Menlo, Monaco, 'PingFang SC', monospace",
          fontSize: 12.5,
          lineHeight: 1.24,
          scrollback: 5000,
          macOptionIsMeta: true,
          allowProposedApi: true,
          theme: themeRef.current === 'light' ? XTERM_LIGHT_THEME : XTERM_DARK_THEME
        });

        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);

        const webLinksAddon = new WebLinksAddon((_event, uri) => {
          openLinkRef.current(session.cageId, uri);
        });
        term.loadAddon(webLinksAddon);

        term.open(hostEl);

        // macOS shortcut handling:
        // - Cmd+C copies selection when present (leaving Ctrl+C \x03 untouched for SIGINT)
        // - Cmd+V pastes clipboard cleanly (compatible with both native NSMenu paste & direct keydown)
        // - Cmd+K clears terminal scrollback/viewport
        // - Ctrl+C / Ctrl+D / Ctrl+Z pass straight through to cage PTY line discipline
        term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
          if (ev.type !== 'keydown') {
            return true;
          }
          if (ev.metaKey && !ev.ctrlKey && !ev.altKey) {
            const key = ev.key.toLowerCase();
            if (key === 'c') {
              if (term.hasSelection()) {
                const selected = term.getSelection();
                if (selected) {
                  void window.gulugulu.writeClipboardText(selected);
                }
              }
              return false;
            }
            if (key === 'v') {
              ev.preventDefault();
              void window.gulugulu.readClipboardText().then((txt) => {
                if (txt) {
                  term.paste(txt);
                }
              });
              return false;
            }
            if (key === 'k') {
              ev.preventDefault();
              term.clear();
              return false;
            }
            // Let global workbench shortcuts (Cmd+J, Cmd+B, Cmd+1..9, Cmd+L, Cmd+T) bubble
            if (
              key === 'j' ||
              key === 'b' ||
              key === 'l' ||
              key === 't' ||
              (key >= '1' && key <= '9')
            ) {
              return false;
            }
          }
          return true;
        });

        const onNativeCopy = (e: ClipboardEvent) => {
          if (term.hasSelection()) {
            const selected = term.getSelection();
            if (selected && e.clipboardData) {
              e.clipboardData.setData('text/plain', selected);
              e.preventDefault();
            }
          }
        };
        hostEl.addEventListener('copy', onNativeCopy);

        const dataSub = term.onData((data) => {
          void window.gulugulu.ptyWrite(session.sessionId, data);
        });
        const binarySub = term.onBinary((binStr) => {
          const bytes = new Uint8Array(binStr.length);
          for (let i = 0; i < binStr.length; i++) {
            bytes[i] = binStr.charCodeAt(i) & 0xff;
          }
          void window.gulugulu.ptyWrite(session.sessionId, bytes);
        });
        const resizeSub = term.onResize(({ cols, rows }) => {
          void window.gulugulu.ptyResize(session.sessionId, cols, rows);
        });

        const instance: MountedXtermInstance = {
          sessionId: session.sessionId,
          cageId: session.cageId,
          term,
          fitAddon,
          webglAddon: null,
          rendererMode: 'dom-fallback',
          hostEl,
          cleanupListeners: () => {
            hostEl.removeEventListener('copy', onNativeCopy);
            dataSub.dispose();
            binarySub.dispose();
            resizeSub.dispose();
          }
        };

        instancesRef.current.set(session.sessionId, instance);

        // Replay any early output bytes that arrived before the DOM slot mounted
        const queued = pendingChunksRef.current.get(session.sessionId);
        if (queued && queued.length > 0) {
          pendingChunksRef.current.delete(session.sessionId);
          for (const chunk of queued) {
            term.write(chunk);
          }
        }
        const earlyExit = pendingExitRef.current.get(session.sessionId);
        if (earlyExit !== undefined) {
          pendingExitRef.current.delete(session.sessionId);
          term.writeln(
            `\r\n\x1b[90m[进程已退出，退出码 ${earlyExit} · 点击 × 关闭此标签页]\x1b[0m`
          );
        }

        return instance;
      },
      []
    );

    // Expose read-only xterm diagnostics for `--verify-step-2.4` automated verification
    useEffect(() => {
      window.__guluXtermDiagnostics = {
        getSessionDiagnostic: (sessionId: string): XtermSessionDiagnostic | null => {
          const inst = instancesRef.current.get(sessionId);
          if (!inst) {
            return null;
          }
          return {
            sessionId: inst.sessionId,
            cageId: inst.cageId,
            cols: inst.term.cols,
            rows: inst.term.rows,
            rendererMode: inst.rendererMode,
            bufferText: readTerminalBufferText(inst.term)
          };
        },
        listMountedSessionIds: () => Array.from(instancesRef.current.keys()),
        selectAllAndGetText: (sessionId: string): string => {
          const inst = instancesRef.current.get(sessionId);
          if (!inst) {
            return '';
          }
          inst.term.selectAll();
          return inst.term.getSelection();
        },
        clearTerminal: (sessionId: string): boolean => {
          const inst = instancesRef.current.get(sessionId);
          if (!inst) {
            return false;
          }
          inst.term.clear();
          return true;
        }
      };
      return () => {
        delete window.__guluXtermDiagnostics;
      };
    }, []);

    // Global PTY stream subscriptions (registered once on mount so zero early bytes are ever missed)
    useEffect(() => {
      const unsubData = window.gulugulu.onPtyData((evt) => {
        const inst = instancesRef.current.get(evt.sessionId);
        if (inst) {
          inst.term.write(evt.data);
        } else {
          const list = pendingChunksRef.current.get(evt.sessionId) ?? [];
          list.push(evt.data);
          pendingChunksRef.current.set(evt.sessionId, list);
        }
      });

      const unsubExit = window.gulugulu.onPtyExit((evt) => {
        setTabsByCage((prev) => {
          const cageTabs = prev[evt.cageId];
          if (!cageTabs) {
            return prev;
          }
          return {
            ...prev,
            [evt.cageId]: cageTabs.map((t) =>
              t.sessionId === evt.sessionId
                ? { ...t, exited: true, exitCode: evt.exitCode }
                : t
            )
          };
        });

        const inst = instancesRef.current.get(evt.sessionId);
        if (inst) {
          inst.term.writeln(
            `\r\n\x1b[90m[进程已退出，退出码 ${evt.exitCode} · 点击 × 关闭此标签页]\x1b[0m`
          );
        } else {
          pendingExitRef.current.set(evt.sessionId, evt.exitCode);
        }
      });

      return () => {
        unsubData();
        unsubExit();
        for (const sid of [...instancesRef.current.keys()]) {
          destroyXtermInstance(sid);
        }
      };
    }, [destroyXtermInstance]);

    // Sync Dark / Light theme across all mounted xterm instances
    useEffect(() => {
      const palette = theme === 'light' ? XTERM_LIGHT_THEME : XTERM_DARK_THEME;
      for (const inst of instancesRef.current.values()) {
        inst.term.options.theme = palette;
      }
    }, [theme]);

    // Clean up local xterm tabs if a cage was deleted or its sessions were closed by circuit breaker
    useEffect(() => {
      setTabsByCage((prev) => {
        let changed = false;
        const next: Record<CageId, PtySessionSnapshot[]> = {};
        for (const [cid, list] of Object.entries(prev)) {
          const cageSnap = cages[cid];
          if (!cageSnap) {
            changed = true;
            for (const item of list) {
              destroyXtermInstance(item.sessionId);
            }
            continue;
          }
          if (cageSnap.preflightStatus === 'blocked') {
            if (list.length > 0) {
              changed = true;
              for (const item of list) {
                destroyXtermInstance(item.sessionId);
              }
            }
            next[cid] = [];
            continue;
          }
          next[cid] = list;
        }
        return changed ? next : prev;
      });
    }, [cages, destroyXtermInstance]);

    // Mount any newly added tab slots & toggle active slot visibility + WebGL + FitAddon
    useEffect(() => {
      for (const list of Object.values(tabsByCage)) {
        for (const tab of list) {
          ensureXtermMounted(tab);
        }
      }

      for (const inst of instancesRef.current.values()) {
        const isCurrent = visible && inst.sessionId === activeSessionId;
        inst.hostEl.classList.toggle('active', isCurrent);
        if (isCurrent) {
          enableWebglOnVisibleInstance(inst);
        }
      }

      if (visible && activeSessionId) {
        fitActiveInstance();
        const raf = requestAnimationFrame(() => {
          fitActiveInstance();
        });
        return () => cancelAnimationFrame(raf);
      }
      return undefined;
    }, [
      tabsByCage,
      visible,
      activeSessionId,
      widthPx,
      ensureXtermMounted,
      enableWebglOnVisibleInstance,
      fitActiveInstance
    ]);

    // Real-time ResizeObserver -> FitAddon -> TIOCSWINSZ / SIGWINCH
    useEffect(() => {
      const stage = stageHostRef.current;
      if (!stage || !visible) {
        return;
      }
      let rafId: number | null = null;
      const observer = new ResizeObserver(() => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
        }
        rafId = requestAnimationFrame(() => {
          rafId = null;
          fitActiveInstance();
        });
      });
      observer.observe(stage);
      return () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
        }
        observer.disconnect();
      };
    }, [visible, fitActiveInstance]);

    const openTabForCage = useCallback(
      async (
        cageId: CageId,
        preset: TerminalTabPreset = 'bash',
        extra: Omit<CreatePtySessionInput, 'cageId' | 'preset'> = {}
      ): Promise<PtySessionSnapshot | null> => {
        if (!cageId) {
          return null;
        }
        setErrorByCage((prev) => ({ ...prev, [cageId]: null }));
        setSpawningByCage((prev) => ({ ...prev, [cageId]: true }));

        // Estimate initial cols/rows from current split pane geometry before fitAddon refines it
        const stage = stageHostRef.current;
        const estCols =
          extra.cols ??
          (stage && stage.clientWidth >= 80
            ? Math.max(40, Math.floor((stage.clientWidth - 18) / 7.6))
            : Math.max(50, Math.floor((widthPx - 20) / 7.6)));
        const estRows =
          extra.rows ??
          (stage && stage.clientHeight >= 60
            ? Math.max(12, Math.floor((stage.clientHeight - 12) / 16))
            : 28);

        try {
          const created = await window.gulugulu.ptyCreate({
            cageId,
            preset,
            cols: estCols,
            rows: estRows,
            ...extra
          });

          setTabsByCage((prev) => {
            const existing = prev[cageId] ?? [];
            if (existing.some((t) => t.sessionId === created.sessionId)) {
              return prev;
            }
            return {
              ...prev,
              [cageId]: [...existing, created]
            };
          });
          setActiveSessionByCage((prev) => ({
            ...prev,
            [cageId]: created.sessionId
          }));

          requestAnimationFrame(() => {
            const inst = ensureXtermMounted(created);
            if (inst) {
              enableWebglOnVisibleInstance(inst);
              fitActiveInstance();
              inst.term.focus();
            }
          });
          return created;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setErrorByCage((prev) => ({ ...prev, [cageId]: msg }));
          return null;
        } finally {
          setSpawningByCage((prev) => ({ ...prev, [cageId]: false }));
        }
      },
      [widthPx, ensureXtermMounted, enableWebglOnVisibleInstance, fitActiveInstance]
    );

    const ensureTabForCage = useCallback(
      async (cageId: CageId, preset: TerminalTabPreset = 'bash'): Promise<void> => {
        if (!cageId) {
          return;
        }
        const existing = tabsByCageRef.current[cageId] ?? [];
        if (existing.length > 0) {
          requestAnimationFrame(() => {
            fitActiveInstance();
            const activeSid = activeSessionByCage[cageId] ?? existing[0]?.sessionId;
            if (activeSid) {
              instancesRef.current.get(activeSid)?.term.focus();
            }
          });
          return;
        }
        const inFlight = ensureInFlightByCageRef.current.get(cageId);
        if (inFlight) {
          await inFlight;
          return;
        }
        const task = openTabForCage(cageId, preset).finally(() => {
          ensureInFlightByCageRef.current.delete(cageId);
        });
        ensureInFlightByCageRef.current.set(cageId, task);
        await task;
      },
      [activeSessionByCage, openTabForCage, fitActiveInstance]
    );

    const handleCloseTab = useCallback(
      async (cageId: CageId, sessionId: string) => {
        destroyXtermInstance(sessionId);
        setTabsByCage((prev) => {
          const remaining = (prev[cageId] ?? []).filter((t) => t.sessionId !== sessionId);
          setActiveSessionByCage((prevActive) => {
            if (prevActive[cageId] !== sessionId) {
              return prevActive;
            }
            return {
              ...prevActive,
              [cageId]: remaining[remaining.length - 1]?.sessionId ?? ''
            };
          });
          return {
            ...prev,
            [cageId]: remaining
          };
        });
        await window.gulugulu.ptyClose(sessionId).catch(() => {});
      },
      [destroyXtermInstance]
    );

    const focusActiveTerminal = useCallback(() => {
      if (activeSessionId) {
        instancesRef.current.get(activeSessionId)?.term.focus();
      }
    }, [activeSessionId]);

    useImperativeHandle(
      ref,
      () => ({
        openTabForCage,
        ensureTabForCage,
        focusActiveTerminal
      }),
      [openTabForCage, ensureTabForCage, focusActiveTerminal]
    );

    const isSpawning = activeCageId ? Boolean(spawningByCage[activeCageId]) : false;
    const activeError = activeCageId ? errorByCage[activeCageId] ?? null : null;
    const activeTabObj =
      activeCageTabs.find((t) => t.sessionId === activeSessionId) ?? activeCageTabs[0] ?? null;

    return (
      <section
        className={`terminal-split-pane ${visible ? 'visible' : 'hidden'}`}
        style={visible ? { width: `${widthPx}px`, flexBasis: `${widthPx}px` } : undefined}
        data-testid="terminal-split-pane"
        data-active-cage-id={activeCageId}
        aria-hidden={!visible}
      >
        {/* Terminal Header: Per-Cage Identity Lock + Action Buttons */}
        <div className="terminal-pane-header" data-testid="terminal-pane-header">
          <div className="terminal-cage-badge" data-testid="terminal-cage-badge">
            {activeCage ? (
              <>
                <span className="terminal-flag">{activeCage.profile.flag}</span>
                <span className="terminal-cage-title">{activeCage.profile.name}</span>
                <span className="terminal-ns-tag mono-text" title="5-Namespace + cgroup v2 + 同源代理隔离">
                  {activeCage.profile.timezone}
                </span>
              </>
            ) : (
              <span className="terminal-cage-title">未选择笼子</span>
            )}
          </div>

          <div className="terminal-header-actions">
            <button
              type="button"
              data-testid="launch-agy-btn"
              className="terminal-agy-btn"
              disabled={!activeCage || isSpawning}
              onClick={() => {
                if (activeCage) {
                  void openTabForCage(activeCage.id, 'agy');
                }
              }}
              title="在当前笼子五重 Namespace 内一键新建并启动 Google Antigravity CLI (agy)"
            >
              <span>✦</span>
              <span>启动 agy</span>
            </button>

            <button
              type="button"
              data-testid="new-bash-tab-btn"
              className="terminal-bash-btn"
              disabled={!activeCage || isSpawning}
              onClick={() => {
                if (activeCage) {
                  void openTabForCage(activeCage.id, 'bash');
                }
              }}
              title="在当前笼子内新建隔离 bash 登录终端"
            >
              + bash
            </button>

            <button
              type="button"
              data-testid="close-terminal-pane-btn"
              className="icon-ghost-btn small"
              onClick={onClosePanel}
              title="收起终端分屏面板 (⌘J)"
              aria-label="收起终端分屏面板"
            >
              ×
            </button>
          </div>
        </div>

        {/* Per-Cage Isolated Multi-Tab Strip */}
        <div className="terminal-tabstrip" data-testid="terminal-tabstrip">
          <div className="terminal-tabs-scroll">
            {activeCageTabs.map((tab, idx) => {
              const isSelected = tab.sessionId === activeSessionId;
              return (
                <div
                  key={tab.sessionId}
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`terminal-tab-${idx}`}
                  data-session-id={tab.sessionId}
                  data-cage-id={tab.cageId}
                  className={`terminal-tab-pill ${isSelected ? 'active' : ''} ${
                    tab.exited ? 'exited' : ''
                  }`}
                  onClick={() => {
                    setActiveSessionByCage((prev) => ({
                      ...prev,
                      [tab.cageId]: tab.sessionId
                    }));
                    requestAnimationFrame(() => {
                      instancesRef.current.get(tab.sessionId)?.term.focus();
                    });
                  }}
                  title={`${tab.title} · cwd=${tab.cwd} · pid=${tab.guestPid}`}
                >
                  <span className={`terminal-tab-icon ${tab.preset === 'agy' ? 'agy' : ''}`}>
                    {tab.preset === 'agy' ? '✦' : '❯_'}
                  </span>
                  <span className="terminal-tab-label">{tab.title}</span>
                  {tab.exited && (
                    <span className="terminal-exit-chip mono-text">rc={tab.exitCode ?? 0}</span>
                  )}
                  <button
                    type="button"
                    data-testid={`terminal-tab-close-${idx}`}
                    className="tab-close-btn"
                    aria-label="关闭终端标签页"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCloseTab(tab.cageId, tab.sessionId);
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
            {isSpawning && (
              <span className="terminal-spawning-chip" data-testid="terminal-spawning-indicator">
                ◌ 正在连接 5-NS 容器 PTY…
              </span>
            )}
          </div>
        </div>

        {activeError && (
          <div className="terminal-error-banner" data-testid="terminal-error-banner">
            <span>⚠️ {activeError}</span>
            {activeCage && (
              <button
                type="button"
                className="terminal-err-dismiss"
                onClick={() =>
                  setErrorByCage((prev) => ({ ...prev, [activeCage.id]: null }))
                }
              >
                关闭
              </button>
            )}
          </div>
        )}

        {/* Active Session Working Directory Breadcrumb */}
        {activeTabObj && (
          <div className="terminal-cwd-bar mono-text" data-testid="terminal-cwd-bar">
            <span>📁 {activeTabObj.cwd}</span>
            <span className="terminal-dim-info">
              {activeTabObj.cols}×{activeTabObj.rows} · PID {activeTabObj.guestPid}
            </span>
          </div>
        )}

        {/* Persistent Xterm.js Canvas/WebGL Stage (keeps all open tabs alive across cage switches) */}
        <div className="terminal-stage-wrapper">
          <div
            ref={stageHostRef}
            className="terminal-xterm-stage"
            data-testid="terminal-xterm-stage"
          />

          {activeCage && activeCageTabs.length === 0 && !isSpawning && (
            <div className="terminal-empty-overlay" data-testid="terminal-empty-state">
              <div className="terminal-empty-card">
                <div className="terminal-empty-title">
                  {activeCage.profile.flag} {activeCage.profile.name} · 五重 Namespace 隔离终端
                </div>
                <p className="terminal-empty-desc">
                  与右侧浏览器 100% 共享同一出口代理网关、<code>{activeCage.profile.timezone}</code>{' '}
                  时区与独立挂载的 <code>/workspace</code> 目录（若底座未启动将 ~0.7s 自动冷启动就绪）。
                </p>
                <div className="terminal-empty-actions">
                  <button
                    type="button"
                    data-testid="empty-launch-agy-btn"
                    className="btn-primary small"
                    onClick={() => void openTabForCage(activeCage.id, 'agy')}
                  >
                    ✦ 启动 agy
                  </button>
                  <button
                    type="button"
                    data-testid="empty-open-bash-btn"
                    className="btn-secondary small"
                    onClick={() => void openTabForCage(activeCage.id, 'bash')}
                  >
                    + 新建 bash 终端
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }
);
