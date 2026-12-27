import { FitAddon } from '@xterm/addon-fit';
import { stripLeadingFlagEmoji } from './ProxyNodePoolPanel';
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
import {
  AI_CLI_TOOLS,
  AI_CLI_TOOLS_BY_ID,
  isAiCliToolId,
  type AiCliToolId,
  type CageCliToolStatus,
  type CageId,
  type CageStateSnapshot,
  type CodeModeOrientation,
  type CreatePtySessionInput,
  type PtySessionSnapshot,
  type TerminalTabPreset,
  type ThemeMode,
  type WorkspaceLayoutMode
} from '../shared/types';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconCross,
  IconPlus,
  IconRefresh,
  IconShield,
  IconSparkle,
  IconSpinner,
  IconTerminalPrompt,
  IconTrash,
  IconUpgradeArrow
} from './Icons';

const DEFAULT_CLI_TOOLS_SNAPSHOT: CageCliToolStatus[] = AI_CLI_TOOLS.map((def) => ({
  id: def.id,
  name: def.name,
  tabTitle: def.tabTitle,
  icon: def.icon,
  preinstalled: def.preinstalled,
  binaryName: def.binaryName,
  npmPackage: def.npmPackage,
  credentialPaths: [...def.credentialPaths],
  loginDomain: def.loginDomain,
  installed: def.preinstalled,
  version: null,
  binaryPath: def.preinstalledBinaryPath,
  pathConfigured: false
}));

const MENU_CLI_TOOL_IDS: readonly AiCliToolId[] = ['agy', 'claude', 'codex'] as const;

function resolveTabPresetGlyph(preset: TerminalTabPreset): React.ReactNode {
  if (isAiCliToolId(preset)) {
    return AI_CLI_TOOLS_BY_ID[preset].icon;
  }
  return <IconTerminalPrompt size={12} />;
}

const XTERM_DARK_THEME: ITheme = {
  background: '#0f1013',
  foreground: '#e6e6ee',
  cursor: '#a7a9ff',
  cursorAccent: '#0f1013',
  selectionBackground: 'rgba(129, 133, 255, 0.30)',
  black: '#1f2026',
  red: '#f87171',
  green: '#34d399',
  yellow: '#fbbf24',
  blue: '#60a5fa',
  magenta: '#a78bfa',
  cyan: '#22d3ee',
  white: '#e2e8f0',
  brightBlack: '#64748b',
  brightRed: '#fca5a5',
  brightGreen: '#6ee7b7',
  brightYellow: '#fde68a',
  brightBlue: '#93c5fd',
  brightMagenta: '#c4b5fd',
  brightCyan: '#67e8f9',
  brightWhite: '#f8fafc'
};

const XTERM_LIGHT_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#17171f',
  cursor: '#5154e3',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(81, 84, 227, 0.18)',
  black: '#17171f',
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
  bufferType: 'normal' | 'alternate';
  rendererMode: 'webgl' | 'dom-fallback';
  hasDomFocus: boolean;
  webglCanvasWidth: number;
  webglCanvasHeight: number;
  webglCssWidth: number;
  webglCssHeight: number;
  bufferText: string;
}

declare global {
  interface Window {
    __guluXtermDiagnostics?: {
      getSessionDiagnostic: (sessionId: string) => XtermSessionDiagnostic | null;
      listMountedSessionIds: () => string[];
      selectAllAndGetText: (sessionId: string) => string;
      clearTerminal: (sessionId: string) => boolean;
      clickTextInViewport: (sessionId: string, needle: string) => Promise<boolean>;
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
  heightPx?: number;
  codeOrientation?: CodeModeOrientation;
  paneOrder?: 'editor-first' | 'terminal-first';
  editorVisible?: boolean;
  onToggleEditor?: () => void;
  layoutMode?: WorkspaceLayoutMode;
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
      heightPx,
      codeOrientation = 'vertical',
      paneOrder = 'editor-first',
      editorVisible,
      onToggleEditor,
      layoutMode,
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
    const [cliToolsByCage, setCliToolsByCage] = useState<Record<CageId, CageCliToolStatus[]>>({});
    const [cliLoadingByCage, setCliLoadingByCage] = useState<Record<CageId, boolean>>({});
    const [cliUninstallingByCage, setCliUninstallingByCage] = useState<
      Record<CageId, AiCliToolId | null>
    >({});
    const [cliMenuOpen, setCliMenuOpen] = useState<boolean>(false);

    const stageHostRef = useRef<HTMLDivElement | null>(null);
    const tabStripScrollRef = useRef<HTMLDivElement | null>(null);
    const cliMenuBtnRef = useRef<HTMLButtonElement | null>(null);
    const cliMenuPopoverRef = useRef<HTMLDivElement | null>(null);
    const cliRefreshTimersRef = useRef<Map<CageId, number>>(new Map());
    const cliReqSeqByCageRef = useRef<Map<CageId, number>>(new Map());
    const ptyUtf8DecoderRef = useRef<TextDecoder>(new TextDecoder('utf-8'));
    const instancesRef = useRef<Map<string, MountedXtermInstance>>(new Map());
    const pendingChunksRef = useRef<Map<string, Uint8Array[]>>(new Map());
    const pendingExitRef = useRef<Map<string, number>>(new Map());
    const closingSessionIdsRef = useRef<Set<string>>(new Set());
    const exitedSessionIdsRef = useRef<Set<string>>(new Set());
    const tabsByCageRef = useRef<Record<CageId, PtySessionSnapshot[]>>(tabsByCage);
    tabsByCageRef.current = tabsByCage;
    const activeSessionByCageRef = useRef<Record<CageId, string>>(activeSessionByCage);
    activeSessionByCageRef.current = activeSessionByCage;
    const cagesRef = useRef<Record<CageId, CageStateSnapshot>>(cages);
    cagesRef.current = cages;
    const ensureInFlightByCageRef = useRef<Map<string, Promise<PtySessionSnapshot | null>>>(
      new Map()
    );
    const visibleRef = useRef<boolean>(visible);
    visibleRef.current = visible;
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

    const activeCageIdRef = useRef<string>(activeCageId);
    activeCageIdRef.current = activeCageId;
    const activeSessionIdRef = useRef<string>(activeSessionId);
    activeSessionIdRef.current = activeSessionId;

    const refreshCliToolsForCage = useCallback(async (cageId: CageId): Promise<void> => {
      const cleanId = cageId.trim();
      if (!cleanId || typeof window.gulugulu.cliToolsList !== 'function') {
        return;
      }
      const reqSeq = (cliReqSeqByCageRef.current.get(cleanId) ?? 0) + 1;
      cliReqSeqByCageRef.current.set(cleanId, reqSeq);
      setCliLoadingByCage((prev) => ({ ...prev, [cleanId]: true }));
      try {
        const list = await window.gulugulu.cliToolsList(cleanId);
        if (cliReqSeqByCageRef.current.get(cleanId) === reqSeq) {
          setCliToolsByCage((prev) => ({ ...prev, [cleanId]: list }));
        }
      } catch {
        // Ignore transient probe errors when cage is offline/hibernated or booting
      } finally {
        if (cliReqSeqByCageRef.current.get(cleanId) === reqSeq) {
          setCliLoadingByCage((prev) => ({ ...prev, [cleanId]: false }));
        }
      }
    }, []);

    const scheduleCliToolsRefresh = useCallback(
      (cageId: CageId, delayMs = 90) => {
        const cleanId = cageId.trim();
        if (!cleanId) {
          return;
        }
        const prevTimer = cliRefreshTimersRef.current.get(cleanId);
        if (prevTimer !== undefined) {
          window.clearTimeout(prevTimer);
        }
        const nextTimer = window.setTimeout(() => {
          cliRefreshTimersRef.current.delete(cleanId);
          void refreshCliToolsForCage(cleanId);
        }, delayMs);
        cliRefreshTimersRef.current.set(cleanId, nextTimer);
      },
      [refreshCliToolsForCage]
    );

    const handleUninstallCliTool = useCallback(
      async (cageId: CageId, toolId: AiCliToolId) => {
        const cleanId = cageId.trim();
        if (!cleanId) {
          return;
        }
        const pendingTimer = cliRefreshTimersRef.current.get(cleanId);
        if (pendingTimer !== undefined) {
          window.clearTimeout(pendingTimer);
          cliRefreshTimersRef.current.delete(cleanId);
        }
        const mutSeq = (cliReqSeqByCageRef.current.get(cleanId) ?? 0) + 1;
        cliReqSeqByCageRef.current.set(cleanId, mutSeq);
        setErrorByCage((prev) => ({ ...prev, [cleanId]: null }));
        setCliUninstallingByCage((prev) => ({ ...prev, [cleanId]: toolId }));
        try {
          const updated = await window.gulugulu.cliToolsUninstall(cleanId, toolId);
          const commitSeq = (cliReqSeqByCageRef.current.get(cleanId) ?? mutSeq) + 1;
          cliReqSeqByCageRef.current.set(cleanId, commitSeq);
          setCliToolsByCage((prev) => ({ ...prev, [cleanId]: updated }));
          setCliLoadingByCage((prev) => ({ ...prev, [cleanId]: false }));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setErrorByCage((prev) => ({ ...prev, [cleanId]: msg }));
        } finally {
          setCliUninstallingByCage((prev) => ({ ...prev, [cleanId]: null }));
        }
      },
      []
    );

    // Automatically refresh active cage CLI status when terminal panel is visible and container/menu/tabs are active
    const shouldAutoProbeActiveCageCli = Boolean(
      visible &&
        activeCage &&
        activeCage.preflightStatus === 'passed' &&
        !activeCage.hibernated &&
        (cliMenuOpen || activeCage.containerRunning || activeCageTabs.length > 0)
    );
    useEffect(() => {
      if (shouldAutoProbeActiveCageCli && activeCageId) {
        void refreshCliToolsForCage(activeCageId);
      }
    }, [shouldAutoProbeActiveCageCli, activeCageId, refreshCliToolsForCage]);

    // Close `+ AI CLI ▾` menu whenever active cage changes or terminal panel hides
    useEffect(() => {
      setCliMenuOpen(false);
    }, [activeCageId, visible]);

    // Keep the currently selected terminal tab pill scrolled cleanly into view in narrow 1080×680 split bars
    useEffect(() => {
      if (!visible || !activeSessionId) {
        return;
      }
      const strip = tabStripScrollRef.current;
      const activeEl = strip?.querySelector('[role="tab"][aria-selected="true"]') as HTMLElement | null;
      activeEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [visible, activeSessionId, activeCageTabs.length]);

    // Click-outside & Escape handler for `+ AI CLI ▾` dropdown menu
    useEffect(() => {
      if (!cliMenuOpen) {
        return undefined;
      }
      const onPointerDownWindow = (ev: PointerEvent) => {
        const target = ev.target as Node | null;
        if (!target) {
          return;
        }
        if (
          cliMenuPopoverRef.current?.contains(target) ||
          cliMenuBtnRef.current?.contains(target)
        ) {
          return;
        }
        setCliMenuOpen(false);
      };
      const onKeyDownWindow = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          setCliMenuOpen(false);
          requestAnimationFrame(() => {
            const sid = activeSessionIdRef.current;
            const inst = sid ? instancesRef.current.get(sid) : null;
            inst?.term.focus();
          });
        }
      };
      window.addEventListener('pointerdown', onPointerDownWindow, true);
      window.addEventListener('keydown', onKeyDownWindow, true);
      return () => {
        window.removeEventListener('pointerdown', onPointerDownWindow, true);
        window.removeEventListener('keydown', onKeyDownWindow, true);
      };
    }, [cliMenuOpen]);

    const pullNativeFocusToTerminal = useCallback((targetSessionId?: string) => {
      const sid = targetSessionId ?? activeSessionIdRef.current;
      const immediateInst = sid ? instancesRef.current.get(sid) : null;
      if (immediateInst) {
        immediateInst.term.focus();
      }
      void window.gulugulu.focusMainRenderer(true).then(() => {
        const currentSid = targetSessionId ?? activeSessionIdRef.current;
        const inst = currentSid ? instancesRef.current.get(currentSid) : null;
        if (inst && visibleRef.current) {
          inst.term.focus();
        }
      });
    }, []);

    const isHostSlotVisibleAndMeasured = useCallback((hostEl: HTMLDivElement): boolean => {
      const stage = stageHostRef.current;
      if (!stage || stage.clientWidth < 40 || stage.clientHeight < 28) {
        return false;
      }
      if (!hostEl.isConnected || !hostEl.classList.contains('active')) {
        return false;
      }
      if (hostEl.clientWidth < 40 || hostEl.clientHeight < 28) {
        return false;
      }
      return window.getComputedStyle(hostEl).visibility === 'visible';
    }, []);

    const releaseInactiveWebglContexts = useCallback((keepSessionId: string) => {
      for (const inst of instancesRef.current.values()) {
        if (inst.sessionId !== keepSessionId && inst.webglAddon) {
          try {
            inst.webglAddon.dispose();
          } catch {
            // Ignore
          }
          inst.webglAddon = null;
          inst.rendererMode = 'dom-fallback';
        }
      }
    }, []);

    const enableWebglOnVisibleInstance = useCallback(
      (target: MountedXtermInstance) => {
        // Strictly never load WebglAddon while hostEl is `visibility: hidden` or unmeasured!
        // Loading WebglAddon on a hidden slot initializes a 0x0 WebGL2 canvas with an undefined char atlas.
        if (!visibleRef.current || !isHostSlotVisibleAndMeasured(target.hostEl)) {
          return;
        }

        releaseInactiveWebglContexts(target.sessionId);

        if (target.webglAddon) {
          const existingCanvas = target.hostEl.querySelector(
            '.xterm-screen canvas'
          ) as HTMLCanvasElement | null;
          if (
            target.webglAddon.textureAtlas &&
            existingCanvas &&
            existingCanvas.width > 0 &&
            existingCanvas.height > 0
          ) {
            return;
          }
          try {
            target.webglAddon.dispose();
          } catch {
            // Ignore
          }
          target.webglAddon = null;
          target.rendererMode = 'dom-fallback';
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
              try {
                target.term.refresh(0, Math.max(0, target.term.rows - 1));
              } catch {
                // Ignore
              }
            }
          });
          target.term.loadAddon(addon);

          const canvas = target.hostEl.querySelector(
            '.xterm-screen canvas'
          ) as HTMLCanvasElement | null;
          if (!addon.textureAtlas || !canvas || canvas.width <= 0 || canvas.height <= 0) {
            // Cleanly fall back to xterm's built-in DOM renderer so altScreen TUIs never render blank
            try {
              addon.dispose();
            } catch {
              // Ignore
            }
            target.webglAddon = null;
            target.rendererMode = 'dom-fallback';
            return;
          }

          target.webglAddon = addon;
          target.rendererMode = 'webgl';
        } catch {
          target.webglAddon = null;
          target.rendererMode = 'dom-fallback';
        }
      },
      [isHostSlotVisibleAndMeasured, releaseInactiveWebglContexts]
    );

    const syncVisibleInstanceLayoutAndPaint = useCallback(
      (targetSessionId?: string): boolean => {
        const sid = targetSessionId ?? activeSessionIdRef.current;
        if (!visibleRef.current || !sid) {
          return false;
        }
        const inst = instancesRef.current.get(sid);
        if (!inst || !isHostSlotVisibleAndMeasured(inst.hostEl)) {
          return false;
        }

        try {
          inst.fitAddon.fit();
          if (inst.term.cols >= 2 && inst.term.rows >= 1) {
            void window.gulugulu.ptyResize(inst.sessionId, inst.term.cols, inst.term.rows);
          }
        } catch {
          // Ignore transient fit errors
        }

        enableWebglOnVisibleInstance(inst);

        try {
          if (inst.term.rows >= 1) {
            inst.term.refresh(0, inst.term.rows - 1);
          }
        } catch {
          // Ignore refresh errors during unmount
        }
        return true;
      },
      [isHostSlotVisibleAndMeasured, enableWebglOnVisibleInstance]
    );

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
      (session: PtySessionSnapshot, markInitiallyActive = false): MountedXtermInstance | null => {
        const existing = instancesRef.current.get(session.sessionId);
        if (existing) {
          if (markInitiallyActive) {
            existing.hostEl.classList.add('active');
          }
          return existing;
        }
        const stage = stageHostRef.current;
        if (!stage) {
          return null;
        }

        const hostEl = document.createElement('div');
        hostEl.className = markInitiallyActive
          ? 'xterm-instance-slot active'
          : 'xterm-instance-slot';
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
          linkHandler: {
            activate: (_ev, uri) => {
              openLinkRef.current(session.cageId, uri);
            }
          },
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
            // Let global 3-state workspace layout shortcuts (Cmd+Shift+1 / Cmd+Shift+2 / Cmd+Shift+3) bubble
            if (
              ev.shiftKey &&
              (ev.code === 'Digit1' ||
                ev.code === 'Digit2' ||
                ev.code === 'Digit3' ||
                ev.key === '1' ||
                ev.key === '2' ||
                ev.key === '3' ||
                ev.key === '!' ||
                ev.key === '@' ||
                ev.key === '#')
            ) {
              return false;
            }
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
        const bufferChangeSub = term.buffer.onBufferChange(() => {
          requestAnimationFrame(() => {
            const cur = instancesRef.current.get(session.sessionId);
            if (!cur || !visibleRef.current || activeSessionIdRef.current !== session.sessionId) {
              return;
            }
            if (isHostSlotVisibleAndMeasured(cur.hostEl)) {
              enableWebglOnVisibleInstance(cur);
              if (cur.webglAddon) {
                try {
                  cur.webglAddon.clearTextureAtlas();
                } catch {
                  // Ignore
                }
              }
              try {
                if (cur.term.rows >= 1) {
                  cur.term.refresh(0, cur.term.rows - 1);
                }
              } catch {
                // Ignore
              }
            }
          });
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
            bufferChangeSub.dispose();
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
          const canvas = inst.hostEl.querySelector(
            '.xterm-screen canvas'
          ) as HTMLCanvasElement | null;
          const cRect = canvas ? canvas.getBoundingClientRect() : null;
          return {
            sessionId: inst.sessionId,
            cageId: inst.cageId,
            cols: inst.term.cols,
            rows: inst.term.rows,
            bufferType: inst.term.buffer.active.type === 'alternate' ? 'alternate' : 'normal',
            rendererMode: inst.rendererMode,
            hasDomFocus: Boolean(inst.term.textarea && document.activeElement === inst.term.textarea),
            webglCanvasWidth: canvas ? canvas.width : 0,
            webglCanvasHeight: canvas ? canvas.height : 0,
            webglCssWidth: cRect ? Math.round(cRect.width) : 0,
            webglCssHeight: cRect ? Math.round(cRect.height) : 0,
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
        },
        clickTextInViewport: async (
          sessionId: string,
          needle: string
        ): Promise<boolean> => {
          const inst = instancesRef.current.get(sessionId);
          if (!inst || !needle) {
            return false;
          }
          const screenEl = inst.hostEl.querySelector('.xterm-screen') as HTMLElement | null;
          if (!screenEl) {
            return false;
          }
          const rect = screenEl.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            return false;
          }

          const buf = inst.term.buffer.active;
          const ydisp = buf.viewportY;
          let targetCol = -1;
          let targetViewportRow = -1;
          for (let vRow = inst.term.rows - 1; vRow >= 0; vRow--) {
            const line = buf.getLine(ydisp + vRow);
            if (!line) {
              continue;
            }
            const txt = line.translateToString(false);
            const idx = txt.indexOf(needle);
            if (idx >= 0) {
              targetCol = idx + Math.min(1, needle.length - 1);
              targetViewportRow = vRow;
              break;
            }
          }
          if (targetCol < 0 || targetViewportRow < 0) {
            return false;
          }

          const cellW = rect.width / Math.max(1, inst.term.cols);
          const cellH = rect.height / Math.max(1, inst.term.rows);
          const clientX = Math.round(rect.left + (targetCol + 0.5) * cellW);
          const clientY = Math.round(rect.top + (targetViewportRow + 0.5) * cellH);
          const evInit: MouseEventInit = {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX,
            clientY,
            button: 0,
            buttons: 1
          };

          screenEl.dispatchEvent(new MouseEvent('mousemove', { ...evInit, buttons: 0 }));
          await new Promise((r) => setTimeout(r, 35));
          screenEl.dispatchEvent(new MouseEvent('mousedown', evInit));
          screenEl.dispatchEvent(new MouseEvent('mouseup', { ...evInit, buttons: 0 }));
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

        // Detect completion of in-PTY isolated `npm install -g` right before `exec` enters interactive CLI TUI
        if (evt.data && evt.data.byteLength > 0 && evt.data.byteLength <= 32768) {
          try {
            const snippet = ptyUtf8DecoderRef.current.decode(evt.data);
            if (snippet.includes('已安装就绪')) {
              scheduleCliToolsRefresh(evt.cageId, 80);
            }
          } catch {
            // Ignore partial UTF-8 chunk boundary decode errors
          }
        }
      });

      const unsubExit = window.gulugulu.onPtyExit((evt) => {
        exitedSessionIdsRef.current.add(evt.sessionId);
        setTabsByCage((prev) => {
          const cageTabs = prev[evt.cageId];
          if (!cageTabs) {
            return prev;
          }
          const next = {
            ...prev,
            [evt.cageId]: cageTabs.map((t) =>
              t.sessionId === evt.sessionId
                ? { ...t, exited: true, exitCode: evt.exitCode }
                : t
            )
          };
          tabsByCageRef.current = next;
          return next;
        });

        const inst = instancesRef.current.get(evt.sessionId);
        if (inst) {
          inst.term.writeln(
            `\r\n\x1b[90m[进程已退出，退出码 ${evt.exitCode} · 点击 × 关闭此标签页]\x1b[0m`
          );
        } else {
          pendingExitRef.current.set(evt.sessionId, evt.exitCode);
        }

        if (visibleRef.current && evt.cageId) {
          scheduleCliToolsRefresh(evt.cageId, 120);
        }
      });

      return () => {
        unsubData();
        unsubExit();
        for (const timer of cliRefreshTimersRef.current.values()) {
          window.clearTimeout(timer);
        }
        cliRefreshTimersRef.current.clear();
        for (const sid of [...instancesRef.current.keys()]) {
          destroyXtermInstance(sid);
        }
      };
    }, [destroyXtermInstance, scheduleCliToolsRefresh]);

    // Sync Dark / Light theme across all mounted xterm instances
    useEffect(() => {
      const palette = theme === 'light' ? XTERM_LIGHT_THEME : XTERM_DARK_THEME;
      for (const inst of instancesRef.current.values()) {
        inst.term.options.theme = palette;
      }
    }, [theme]);

    // Reconcile local xterm tabs with authoritative main-process `cages[cid].ptySessions` snapshots
    useEffect(() => {
      setTabsByCage((prev) => {
        let changed = false;
        const next: Record<CageId, PtySessionSnapshot[]> = {};

        for (const [cid, list] of Object.entries(prev)) {
          const cageSnap = cages[cid];
          if (!cageSnap || cageSnap.preflightStatus === 'blocked') {
            if (!cageSnap || list.length > 0) {
              changed = true;
              for (const item of list) {
                destroyXtermInstance(item.sessionId);
              }
            }
            if (cageSnap) {
              next[cid] = [];
            }
          }
        }

        for (const [cid, cageSnap] of Object.entries(cages)) {
          if (cageSnap.preflightStatus === 'blocked') {
            next[cid] = [];
            continue;
          }
          const authoritative = (cageSnap.ptySessions ?? []).filter(
            (s) => !closingSessionIdsRef.current.has(s.sessionId)
          );
          const prevList = prev[cid] ?? [];
          const authIds = new Set(authoritative.map((s) => s.sessionId));

          // Remove any destroyed/closed sessions no longer present in authoritative snapshot
          for (const oldItem of prevList) {
            if (!authIds.has(oldItem.sessionId)) {
              changed = true;
              destroyXtermInstance(oldItem.sessionId);
            }
          }

          if (
            prevList.length !== authoritative.length ||
            authoritative.some((s, idx) => {
              const p = prevList[idx];
              return (
                !p ||
                p.sessionId !== s.sessionId ||
                p.title !== s.title ||
                p.cols !== s.cols ||
                p.rows !== s.rows ||
                p.exited !== s.exited ||
                p.exitCode !== s.exitCode
              );
            })
          ) {
            changed = true;
            next[cid] = authoritative;
          } else {
            next[cid] = prevList;
          }
        }

        return changed ? next : prev;
      });
    }, [cages, destroyXtermInstance]);

    // Mount tab DOM slots, strictly toggle `.active` visibility FIRST, then fit + attach WebGL + refresh after layout measurement
    useEffect(() => {
      let newlyMountedActiveSid = '';
      for (const list of Object.values(tabsByCage)) {
        for (const tab of list) {
          const wasMounted = instancesRef.current.has(tab.sessionId);
          const isTargetActive = visible && tab.sessionId === activeSessionId;
          ensureXtermMounted(tab, isTargetActive);
          if (!wasMounted && isTargetActive) {
            newlyMountedActiveSid = tab.sessionId;
          }
        }
      }

      for (const inst of instancesRef.current.values()) {
        const isCurrent = visible && inst.sessionId === activeSessionId;
        inst.hostEl.classList.toggle('active', isCurrent);
      }

      if (newlyMountedActiveSid) {
        pullNativeFocusToTerminal(newlyMountedActiveSid);
      }

      if (!visible || !activeSessionId) {
        releaseInactiveWebglContexts('');
        return undefined;
      }

      releaseInactiveWebglContexts(activeSessionId);

      // Frame 0 + Frame 1 + Frame 2 sync: ensures `.active` (`visibility: visible`) and Chromium's
      // IntersectionObserver have both flushed before FitAddon, WebglAddon, and `term.refresh` run.
      let raf2: number | null = null;
      syncVisibleInstanceLayoutAndPaint(activeSessionId);
      const raf1 = requestAnimationFrame(() => {
        syncVisibleInstanceLayoutAndPaint(activeSessionId);
        raf2 = requestAnimationFrame(() => {
          syncVisibleInstanceLayoutAndPaint(activeSessionId);
        });
      });

      return () => {
        cancelAnimationFrame(raf1);
        if (raf2 !== null) {
          cancelAnimationFrame(raf2);
        }
      };
    }, [
      tabsByCage,
      visible,
      activeSessionId,
      widthPx,
      heightPx,
      codeOrientation,
      paneOrder,
      editorVisible,
      layoutMode,
      ensureXtermMounted,
      pullNativeFocusToTerminal,
      releaseInactiveWebglContexts,
      syncVisibleInstanceLayoutAndPaint
    ]);

    // Real-time ResizeObserver -> FitAddon -> TIOCSWINSZ / SIGWINCH -> explicit full row refresh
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
          syncVisibleInstanceLayoutAndPaint();
        });
      });
      observer.observe(stage);
      return () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
        }
        observer.disconnect();
      };
    }, [visible, syncVisibleInstanceLayoutAndPaint]);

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
        if (visibleRef.current && cageId === activeCageIdRef.current) {
          void window.gulugulu.focusMainRenderer(true);
        }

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

          // Focus after React commits `.active` on the newly mounted xterm slot
          requestAnimationFrame(() => {
            if (visibleRef.current && cageId === activeCageIdRef.current) {
              pullNativeFocusToTerminal(created.sessionId);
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
      [widthPx, pullNativeFocusToTerminal]
    );

    const ensureTabForCage = useCallback(
      async (cageId: CageId, preset: TerminalTabPreset = 'bash'): Promise<void> => {
        if (!cageId) {
          return;
        }
        // Only reuse an existing terminal session if it is STILL RUNNING (`!exited`) and of the SAME `preset`!
        // If all existing sessions of `preset` have exited, preserve their scrollback output tabs intact
        // and spawn a brand-new active interactive session.
        const authById = new Map(
          (cagesRef.current[cageId]?.ptySessions ?? []).map((s) => [s.sessionId, s])
        );
        const existing = tabsByCageRef.current[cageId] ?? [];
        const isLiveMatchingSession = (s: PtySessionSnapshot): boolean => {
          if (
            s.exited ||
            exitedSessionIdsRef.current.has(s.sessionId) ||
            closingSessionIdsRef.current.has(s.sessionId)
          ) {
            return false;
          }
          const auth = authById.get(s.sessionId);
          if (auth && auth.exited) {
            return false;
          }
          return s.preset === preset;
        };

        const preferredSid = activeSessionByCageRef.current[cageId];
        const preferredLive = preferredSid
          ? existing.find((s) => s.sessionId === preferredSid && isLiveMatchingSession(s))
          : undefined;
        const reusable = preferredLive ?? existing.find(isLiveMatchingSession);

        if (reusable) {
          setActiveSessionByCage((prev) => {
            if (prev[cageId] === reusable.sessionId) {
              return prev;
            }
            const next = { ...prev, [cageId]: reusable.sessionId };
            activeSessionByCageRef.current = next;
            return next;
          });
          requestAnimationFrame(() => {
            syncVisibleInstanceLayoutAndPaint(reusable.sessionId);
            pullNativeFocusToTerminal(reusable.sessionId);
          });
          return;
        }

        const flightKey = `${cageId}::${preset}`;
        const inFlight = ensureInFlightByCageRef.current.get(flightKey);
        if (inFlight) {
          await inFlight;
          return;
        }
        const task = openTabForCage(cageId, preset).finally(() => {
          ensureInFlightByCageRef.current.delete(flightKey);
        });
        ensureInFlightByCageRef.current.set(flightKey, task);
        await task;
      },
      [openTabForCage, syncVisibleInstanceLayoutAndPaint, pullNativeFocusToTerminal]
    );

    const handleCloseTab = useCallback(
      async (cageId: CageId, sessionId: string) => {
        closingSessionIdsRef.current.add(sessionId);
        destroyXtermInstance(sessionId);
        let nextFocusSid = '';
        setTabsByCage((prev) => {
          const remaining = (prev[cageId] ?? []).filter((t) => t.sessionId !== sessionId);
          setActiveSessionByCage((prevActive) => {
            if (prevActive[cageId] !== sessionId && remaining.some((t) => t.sessionId === prevActive[cageId])) {
              nextFocusSid = prevActive[cageId];
              return prevActive;
            }
            nextFocusSid = remaining[remaining.length - 1]?.sessionId ?? '';
            return {
              ...prevActive,
              [cageId]: nextFocusSid
            };
          });
          return {
            ...prev,
            [cageId]: remaining
          };
        });
        try {
          await window.gulugulu.ptyClose(sessionId);
        } catch {
          // Ignore close errors if session already terminated
        } finally {
          closingSessionIdsRef.current.delete(sessionId);
        }
        if (visibleRef.current && cageId === activeCageIdRef.current && nextFocusSid) {
          requestAnimationFrame(() => {
            pullNativeFocusToTerminal(nextFocusSid);
          });
        }
      },
      [destroyXtermInstance, pullNativeFocusToTerminal]
    );

    const focusActiveTerminal = useCallback(() => {
      pullNativeFocusToTerminal(activeSessionId);
    }, [activeSessionId, pullNativeFocusToTerminal]);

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
    const activeCliTools = useMemo(() => {
      const probed = activeCageId ? cliToolsByCage[activeCageId] : undefined;
      return probed && probed.length > 0 ? probed : DEFAULT_CLI_TOOLS_SNAPSHOT;
    }, [activeCageId, cliToolsByCage]);
    const activeCliById = useMemo(() => {
      const map = new Map<AiCliToolId, CageCliToolStatus>();
      for (const item of activeCliTools) {
        map.set(item.id, item);
      }
      return map;
    }, [activeCliTools]);
    const isCliRefreshing = activeCageId ? Boolean(cliLoadingByCage[activeCageId]) : false;
    const uninstallingToolId = activeCageId ? cliUninstallingByCage[activeCageId] ?? null : null;

    return (
      <section
        className={`terminal-split-pane ${visible ? 'visible' : 'hidden'}`}
        data-testid="terminal-split-pane"
        data-active-cage-id={activeCageId}
        aria-hidden={!visible}
        onPointerDownCapture={(e) => {
          if (visibleRef.current) {
            const targetEl = e.target as HTMLElement | null;
            if (!targetEl?.closest('button, input, select, a, [data-ai-cli-menu]')) {
              pullNativeFocusToTerminal();
            } else {
              void window.gulugulu.focusMainRenderer(true);
            }
          }
        }}
      >
        {/* Unified 33px Single-Line Terminal Bar: Multi-Tab Strip + [✦ agy] + [+ AI CLI ▾ | >_] */}
        <div className="terminal-pane-header" data-testid="terminal-pane-header">
          <div className="terminal-tabstrip" data-testid="terminal-tabstrip">
            <div ref={tabStripScrollRef} className="terminal-tabs-scroll">
              {activeCageTabs.length === 0 && !isSpawning && (
                <span className="terminal-idle-label">终端</span>
              )}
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
                    data-preset={tab.preset}
                    className={`terminal-tab-pill ${isSelected ? 'active' : ''} ${
                      tab.exited ? 'exited' : ''
                    }`}
                    onClick={() => {
                      setActiveSessionByCage((prev) => ({
                        ...prev,
                        [tab.cageId]: tab.sessionId
                      }));
                      requestAnimationFrame(() => {
                        pullNativeFocusToTerminal(tab.sessionId);
                      });
                    }}
                    title={`${tab.title} · cwd=${tab.cwd} · pid=${tab.guestPid}`}
                  >
                    <span className={`terminal-tab-icon ${tab.preset}`}>
                      {resolveTabPresetGlyph(tab.preset)}
                    </span>
                    <span className="terminal-tab-label">
                      {tab.preset === 'agy' && tab.title.startsWith('✦ ')
                        ? tab.title.slice(2)
                        : tab.title}
                    </span>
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
                      <IconCross size={11} />
                    </button>
                  </div>
                );
              })}
              {isSpawning && (
                <span className="terminal-spawning-chip" data-testid="terminal-spawning-indicator">
                  <IconSpinner size={11} />
                  <span>连接隔离终端…</span>
                </span>
              )}
            </div>
          </div>

          <div className="terminal-header-actions">
            <button
              type="button"
              data-testid="launch-agy-btn"
              className="terminal-agy-btn"
              disabled={!activeCage || isSpawning}
              onClick={() => {
                setCliMenuOpen(false);
                if (activeCage) {
                  void openTabForCage(activeCage.id, 'agy');
                }
              }}
              title="在当前笼子五重 Namespace 内新建并启动 Google Antigravity (内置 agy CLI)"
            >
              <IconSparkle size={11.5} />
              <span>Antigravity</span>
            </button>

            <div className="terminal-cli-split-control">
              <button
                ref={cliMenuBtnRef}
                type="button"
                data-testid="ai-cli-menu-btn"
                className={`terminal-cli-menu-btn ${cliMenuOpen ? 'open' : ''}`}
                disabled={!activeCage}
                aria-haspopup="menu"
                aria-expanded={cliMenuOpen}
                onClick={() => {
                  const nextOpen = !cliMenuOpen;
                  setCliMenuOpen(nextOpen);
                  if (
                    nextOpen &&
                    activeCage &&
                    activeCage.preflightStatus === 'passed' &&
                    !activeCage.hibernated
                  ) {
                    void refreshCliToolsForCage(activeCage.id);
                  }
                }}
                title="启动 Antigravity 或按需启用 Claude Code / Codex CLI / bash"
              >
                <span>+ AI CLI</span>
                <IconChevronDown
                  size={10}
                  className={`terminal-cli-chevron ${cliMenuOpen ? 'open' : ''}`}
                />
              </button>
              <button
                type="button"
                data-testid="new-bash-tab-btn"
                className="terminal-bash-quick-btn"
                disabled={!activeCage || isSpawning}
                onClick={() => {
                  setCliMenuOpen(false);
                  if (activeCage) {
                    void openTabForCage(activeCage.id, 'bash');
                  }
                }}
                title="在当前笼子内新建隔离 bash 登录终端"
                aria-label="新建隔离 bash 登录终端"
              >
                &gt;_
              </button>
            </div>

            <button
              type="button"
              data-testid="close-terminal-pane-btn"
              className="icon-ghost-btn small"
              onClick={onClosePanel}
              title="切回网页全屏 (⌘J)"
              aria-label="切回网页全屏"
            >
              <IconCross size={11} />
            </button>
          </div>
        </div>

        {/* Bounded Per-Cage AI CLI Popover Menu (strictly contained inside terminal pane, zero WebContentsView overlap) */}
        {cliMenuOpen && activeCage && (
          <div
            ref={cliMenuPopoverRef}
            role="menu"
            data-ai-cli-menu="true"
            data-testid="ai-cli-dropdown-menu"
            className="terminal-ai-cli-menu"
          >
            <div className="ai-cli-menu-header" data-testid="ai-cli-menu-note">
              <IconShield size={13} className="ai-cli-note-shield" />
              <span className="ai-cli-note-text">
                按笼独立安装并强制走本笼锁区代理，凭证跨笼 100% 隔离
              </span>
              <button
                type="button"
                data-testid="ai-cli-refresh-btn"
                className={`ai-cli-refresh-btn ${isCliRefreshing ? 'spinning' : ''}`}
                disabled={isCliRefreshing}
                onClick={() => {
                  void refreshCliToolsForCage(activeCage.id);
                }}
                title="刷新当前笼子 AI CLI 安装状态"
                aria-label="刷新当前笼子 AI CLI 安装状态"
              >
                <IconRefresh size={11.5} />
              </button>
            </div>

            <div className="ai-cli-menu-list">
              {MENU_CLI_TOOL_IDS.map((toolId) => {
                const tool =
                  activeCliById.get(toolId) ??
                  DEFAULT_CLI_TOOLS_SNAPSHOT.find((x) => x.id === toolId)!;
                const isUninstalling = uninstallingToolId === tool.id;
                const busy = isSpawning || Boolean(uninstallingToolId);

                return (
                  <div
                    key={tool.id}
                    className={`ai-cli-menu-row ${tool.installed ? 'installed' : 'uninstalled'}`}
                    data-testid={`ai-cli-item-${tool.id}`}
                    data-tool-id={tool.id}
                    data-installed={String(tool.installed)}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      data-testid={`ai-cli-launch-${tool.id}`}
                      className="ai-cli-menu-main-btn"
                      disabled={busy}
                      onClick={() => {
                        setCliMenuOpen(false);
                        void openTabForCage(activeCage.id, tool.id, {
                          cliAction: tool.installed || tool.preinstalled ? 'launch' : 'install'
                        });
                      }}
                      title={
                        tool.preinstalled
                          ? `在当前笼子启动 ${tool.name} (内置 ${tool.binaryName} CLI · ${tool.binaryPath || '/usr/local/bin/agy'})`
                          : tool.installed
                            ? `在当前笼子启动 ${tool.name} (${tool.binaryPath || tool.binaryName})`
                            : `经当前笼子锁区代理一键安装并自动启动 ${tool.name} (${tool.npmPackage})`
                      }
                    >
                      <span className={`ai-cli-tool-glyph ${tool.id}`} aria-hidden="true">
                        {tool.icon}
                      </span>
                      <span className="ai-cli-tool-copy">
                        <span className="ai-cli-tool-name">{tool.name}</span>
                        <span
                          className={`ai-cli-tool-status ${
                            isUninstalling
                              ? 'pending'
                              : tool.installed
                                ? 'installed'
                                : 'uninstalled'
                          }`}
                          data-testid={`ai-cli-status-${tool.id}`}
                        >
                          <span
                            className={`ai-cli-status-dot ${
                              isUninstalling
                                ? 'pending'
                                : tool.installed
                                  ? 'installed'
                                  : 'uninstalled'
                            }`}
                            aria-hidden="true"
                          />
                          <span>
                            {isUninstalling
                              ? '正在卸载…'
                              : tool.preinstalled
                                ? `内置 agy CLI${tool.version ? ` · v${tool.version}` : ''}`
                                : tool.installed
                                  ? `已安装${tool.version ? ` v${tool.version}` : ''}`
                                  : '未安装 · 点击一键启用'}
                          </span>
                        </span>
                      </span>
                    </button>

                    {tool.installed && !tool.preinstalled && (
                      <div className="ai-cli-row-actions">
                        <button
                          type="button"
                          data-testid={`ai-cli-upgrade-${tool.id}`}
                          className="ai-cli-icon-action"
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCliMenuOpen(false);
                            void openTabForCage(activeCage.id, tool.id, {
                              cliAction: 'upgrade'
                            });
                          }}
                          title={`升级 ${tool.name}`}
                          aria-label={`升级 ${tool.name}`}
                        >
                          <IconUpgradeArrow size={12.5} />
                        </button>
                        <button
                          type="button"
                          data-testid={`ai-cli-uninstall-${tool.id}`}
                          className="ai-cli-icon-action danger"
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleUninstallCliTool(activeCage.id, tool.id);
                          }}
                          title={`从当前笼子卸载 ${tool.name}`}
                          aria-label={`从当前笼子卸载 ${tool.name}`}
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="ai-cli-menu-divider" role="separator" />

              <div className="ai-cli-menu-row bash-row" data-testid="ai-cli-item-bash">
                <button
                  type="button"
                  role="menuitem"
                  data-testid="ai-cli-launch-bash"
                  className="ai-cli-menu-main-btn"
                  disabled={isSpawning}
                  onClick={() => {
                    setCliMenuOpen(false);
                    void openTabForCage(activeCage.id, 'bash');
                  }}
                  title="在当前笼子内新建隔离 bash 登录终端"
                >
                  <span className="ai-cli-tool-glyph bash" aria-hidden="true">
                    <IconTerminalPrompt size={14} />
                  </span>
                  <span className="ai-cli-tool-copy">
                    <span className="ai-cli-tool-name mono-text">bash</span>
                    <span className="ai-cli-tool-status bash-sub">
                      隔离登录终端 · 已注入本笼 CLI PATH
                    </span>
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {activeError && (
          <div className="terminal-error-banner" data-testid="terminal-error-banner">
            <span className="gc-with-icon">
              <IconAlertTriangle size={13} className="gc-tone-warn" />
              <span>{activeError}</span>
            </span>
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
            <span>{activeTabObj.cwd}</span>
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
                  {activeCage.profile.flag} {stripLeadingFlagEmoji(activeCage.profile.name)} · 五重 Namespace 隔离终端
                </div>
                <p className="terminal-empty-desc">
                  与右侧浏览器 100% 共享同一出口代理网关、<code>{activeCage.profile.timezone}</code>{' '}
                  时区与独立挂载的 <code>/workspace</code> 目录（若底座未启动将 ~0.7s 自动冷启动就绪）。
                </p>
                <div className="terminal-empty-actions">
                  <button
                    type="button"
                    data-testid="empty-launch-agy-btn"
                    className="btn-secondary small"
                    onClick={() => void openTabForCage(activeCage.id, 'agy')}
                  >
                    <IconSparkle size={12} />
                    <span>启动 Antigravity</span>
                  </button>
                  <button
                    type="button"
                    data-testid="empty-open-bash-btn"
                    className="btn-secondary small"
                    onClick={() => void openTabForCage(activeCage.id, 'bash')}
                  >
                    <IconPlus size={12} />
                    <span>新建 bash 终端</span>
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
