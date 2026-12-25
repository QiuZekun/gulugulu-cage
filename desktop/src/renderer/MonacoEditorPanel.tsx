import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker&inline';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker&inline';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker&inline';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker&inline';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker&inline';
import {
  IconAlertTriangle,
  IconCross,
  IconExternal,
  IconFileText,
  IconLock,
  IconTrash,
  IconXCircle
} from './Icons';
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
  MAX_WORKSPACE_READ_FILE_BYTES,
  type CageId,
  type CageStateSnapshot,
  type CodeModeOrientation,
  type ThemeMode,
  type WorkspaceFsChangedEvent,
  type WorkspaceFsEntryKind,
  type WorkspaceSelectedFile
} from '../shared/types';
import { formatFileSizeShort } from './WorkspaceFileTreePanel';

const MONACO_DARK_THEME_NAME = 'gulugulu-obsidian-dark';
const MONACO_LIGHT_THEME_NAME = 'gulugulu-daylight-light';

let monacoBootstrapped = false;
let spawnedMonacoWorkerCount = 0;
const spawnedMonacoWorkerLabels: string[] = [];

function ensureMonacoEnvironmentBootstrapped(): void {
  if (monacoBootstrapped) {
    return;
  }
  monacoBootstrapped = true;

  // Silence internal Monaco/VS Code CancelablePromise rejections (`Canceled: Canceled`)
  // triggered when background language-service worker requests are cancelled on tab switch/dispose.
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason as { name?: string; message?: string } | null | undefined;
    if (reason && reason.name === 'Canceled' && reason.message === 'Canceled') {
      event.preventDefault();
    }
  });

  const globalSelf = globalThis as typeof globalThis & {
    MonacoEnvironment?: {
      getWorker: (workerId: string, label: string) => Worker;
    };
  };

  globalSelf.MonacoEnvironment = {
    getWorker(_workerId: string, label: string): Worker {
      spawnedMonacoWorkerCount += 1;
      spawnedMonacoWorkerLabels.push(label);
      if (label === 'json') {
        return new JsonWorker();
      }
      if (label === 'css' || label === 'scss' || label === 'less') {
        return new CssWorker();
      }
      if (label === 'html' || label === 'handlebars' || label === 'razor') {
        return new HtmlWorker();
      }
      if (label === 'typescript' || label === 'javascript') {
        return new TsWorker();
      }
      return new EditorWorker();
    }
  };

  monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
    target: monaco.languages.typescript.ScriptTarget.ESNext,
    module: monaco.languages.typescript.ModuleKind.ESNext,
    moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
    jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
    allowNonTsExtensions: true,
    allowJs: true,
    esModuleInterop: true
  });
  monaco.languages.typescript.javascriptDefaults.setCompilerOptions({
    target: monaco.languages.typescript.ScriptTarget.ESNext,
    module: monaco.languages.typescript.ModuleKind.ESNext,
    jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
    allowNonTsExtensions: true,
    allowJs: true
  });
  // Keep syntax checking active while avoiding false missing-module errors on standalone files
  monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
    noSemanticValidation: true,
    noSyntaxValidation: false
  });
  monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
    noSemanticValidation: true,
    noSyntaxValidation: false
  });

  monaco.editor.defineTheme(MONACO_DARK_THEME_NAME, {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#0f1013',
      'editorGutter.background': '#0f1013',
      'editor.lineHighlightBackground': '#16171c',
      'editor.lineHighlightBorder': '#16171c',
      'editor.selectionBackground': '#5b5ef047',
      'editor.inactiveSelectionBackground': '#5b5ef024',
      'editorLineNumber.foreground': '#555767',
      'editorLineNumber.activeForeground': '#d4d4dd',
      'editorCursor.foreground': '#a7a9ff',
      'editorIndentGuide.background1': '#ffffff10',
      'editorIndentGuide.activeBackground1': '#ffffff26',
      'editorWidget.background': '#18191d',
      'editorWidget.border': '#2a2b33',
      'editorSuggestWidget.background': '#18191d',
      'editorSuggestWidget.border': '#2a2b33',
      'editorSuggestWidget.selectedBackground': '#5b5ef033',
      'scrollbarSlider.background': '#ffffff14',
      'scrollbarSlider.hoverBackground': '#ffffff24',
      'scrollbarSlider.activeBackground': '#ffffff33',
      'input.background': '#0b0c0f',
      'input.border': '#2a2b33',
      'focusBorder': '#8185ff9e'
    }
  });

  monaco.editor.defineTheme(MONACO_LIGHT_THEME_NAME, {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#ffffff',
      'editorGutter.background': '#ffffff',
      'editor.lineHighlightBackground': '#f6f6f9',
      'editor.lineHighlightBorder': '#f6f6f9',
      'editor.selectionBackground': '#5154e32e',
      'editor.inactiveSelectionBackground': '#5154e317',
      'editorLineNumber.foreground': '#a0a1b0',
      'editorLineNumber.activeForeground': '#17171f',
      'editorCursor.foreground': '#5154e3',
      'editorIndentGuide.background1': '#18182c12',
      'editorIndentGuide.activeBackground1': '#18182c2b',
      'editorWidget.background': '#ffffff',
      'editorWidget.border': '#dcdce4',
      'editorSuggestWidget.background': '#ffffff',
      'editorSuggestWidget.border': '#dcdce4',
      'editorSuggestWidget.selectedBackground': '#5154e31f',
      'scrollbarSlider.background': '#18182c1a',
      'scrollbarSlider.hoverBackground': '#18182c2b',
      'scrollbarSlider.activeBackground': '#18182c3d',
      'input.background': '#f7f7f9',
      'input.border': '#dcdce4',
      'focusBorder': '#5154e380'
    }
  });
}

export interface DetectedLanguageMeta {
  languageId: string;
  badge: string;
  label: string;
}

export function detectMonacoLanguage(fileName: string): DetectedLanguageMeta {
  const base = fileName.split('/').pop() ?? fileName;
  const lower = base.toLowerCase();

  if (lower === 'dockerfile' || lower.startsWith('dockerfile.') || lower.endsWith('.dockerfile')) {
    return { languageId: 'dockerfile', badge: 'DOCKER', label: 'Dockerfile' };
  }
  if (lower === 'makefile' || lower === 'gnumakefile') {
    return { languageId: 'shell', badge: 'MAKE', label: 'Makefile' };
  }
  if (lower.endsWith('.tsx')) {
    return { languageId: 'typescript', badge: 'TSX', label: 'TypeScript React' };
  }
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return { languageId: 'typescript', badge: 'TS', label: 'TypeScript' };
  }
  if (lower.endsWith('.jsx')) {
    return { languageId: 'javascript', badge: 'JSX', label: 'JavaScript React' };
  }
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return { languageId: 'javascript', badge: 'JS', label: 'JavaScript' };
  }
  if (lower.endsWith('.py') || lower.endsWith('.pyw') || lower.endsWith('.pyi')) {
    return { languageId: 'python', badge: 'PY', label: 'Python' };
  }
  if (lower.endsWith('.swift')) {
    return { languageId: 'swift', badge: 'SWIFT', label: 'Swift' };
  }
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) {
    return { languageId: 'json', badge: 'JSON', label: 'JSON' };
  }
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.mdx')) {
    return { languageId: 'markdown', badge: 'MD', label: 'Markdown' };
  }
  if (lower.endsWith('.scss')) {
    return { languageId: 'scss', badge: 'SCSS', label: 'SCSS' };
  }
  if (lower.endsWith('.less')) {
    return { languageId: 'less', badge: 'LESS', label: 'Less' };
  }
  if (lower.endsWith('.css')) {
    return { languageId: 'css', badge: 'CSS', label: 'CSS' };
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return { languageId: 'html', badge: 'HTML', label: 'HTML' };
  }
  if (
    lower.endsWith('.sh') ||
    lower.endsWith('.bash') ||
    lower.endsWith('.zsh') ||
    lower === '.zshrc' ||
    lower === '.bashrc' ||
    lower.startsWith('.env')
  ) {
    return { languageId: 'shell', badge: 'SH', label: 'Shell' };
  }
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    return { languageId: 'yaml', badge: 'YAML', label: 'YAML' };
  }
  if (lower.endsWith('.go')) {
    return { languageId: 'go', badge: 'GO', label: 'Go' };
  }
  if (lower.endsWith('.rs')) {
    return { languageId: 'rust', badge: 'RS', label: 'Rust' };
  }
  if (
    lower.endsWith('.cpp') ||
    lower.endsWith('.cc') ||
    lower.endsWith('.cxx') ||
    lower.endsWith('.hpp') ||
    lower.endsWith('.hh') ||
    lower.endsWith('.mm')
  ) {
    return { languageId: 'cpp', badge: 'C++', label: 'C++' };
  }
  if (lower.endsWith('.c') || lower.endsWith('.h')) {
    return { languageId: 'c', badge: 'C', label: 'C' };
  }
  if (lower.endsWith('.sql')) {
    return { languageId: 'sql', badge: 'SQL', label: 'SQL' };
  }
  if (lower.endsWith('.xml') || lower.endsWith('.svg') || lower.endsWith('.plist')) {
    return { languageId: 'xml', badge: 'XML', label: 'XML' };
  }
  if (lower.endsWith('.toml') || lower.endsWith('.ini') || lower.endsWith('.cfg')) {
    return { languageId: 'ini', badge: 'CFG', label: 'Config' };
  }
  return { languageId: 'plaintext', badge: 'TXT', label: 'Plain Text' };
}

export type EditorTabContentKind = 'loading' | 'text' | 'binary' | 'too-large' | 'error';

export interface EditorTabConflictState {
  diskContent: string;
  diskSha256: string;
  diskMtimeMs: number;
  diskSizeBytes: number;
  diskIsBinary: boolean;
  diskTooLarge: boolean;
  detectedAtMs: number;
  dismissed: boolean;
}

export interface EditorTabState {
  docId: string;
  tabKey: string;
  cageId: CageId;
  mountId: string;
  mountName: string;
  guestMountPath: string;
  relativePath: string;
  guestFullPath: string;
  name: string;
  readOnly: boolean;
  nonUtf8ReadOnly: boolean;
  detectedEncoding: string;
  encodingWarning: string | null;
  isSymlink: boolean;
  languageId: string;
  languageBadge: string;
  languageLabel: string;
  contentKind: EditorTabContentKind;
  sizeBytes: number;
  mtimeMs: number;
  lastSavedSha256: string;
  savedContent: string;
  isDirty: boolean;
  isSaving: boolean;
  diskDeleted: boolean;
  conflict: EditorTabConflictState | null;
  errorMessage: string | null;
}

export interface MonacoTabDiagnostic {
  docId: string;
  tabKey: string;
  cageId: CageId;
  mountId: string;
  relativePath: string;
  guestFullPath: string;
  name: string;
  languageId: string;
  contentKind: EditorTabContentKind;
  readOnly: boolean;
  nonUtf8ReadOnly: boolean;
  detectedEncoding: string;
  encodingWarning: string | null;
  isDirty: boolean;
  diskDeleted: boolean;
  hasConflict: boolean;
  conflictDismissed: boolean;
  lineCount: number;
  sizeBytes: number;
  lastSavedSha256: string;
  value: string;
}

export interface MonacoActiveDiagnostic {
  mounted: boolean;
  themeName: string;
  activeCageId: CageId;
  activeTabKey: string;
  activeDocId: string | null;
  activeRelativePath: string | null;
  languageId: string | null;
  contentKind: EditorTabContentKind | null;
  readOnly: boolean;
  nonUtf8ReadOnly: boolean;
  detectedEncoding: string | null;
  encodingWarning: string | null;
  lineCount: number;
  value: string;
  isDirty: boolean;
  diskDeleted: boolean;
  hasConflict: boolean;
  conflictDismissed: boolean;
  cursorLineNumber: number;
  cursorColumn: number;
  scrollTop: number;
  visibleStartLine: number;
  visibleEndLine: number;
  hasEditorTextFocus: boolean;
  hasEditorWidgetFocus: boolean;
  findWidgetVisible: boolean;
  replaceWidgetVisible: boolean;
  hotReloadCount: number;
  lastHotReloadAtMs: number;
  spawnedWorkerCount: number;
  spawnedWorkerLabels: string[];
}

export interface DirtyDraftSummaryItem {
  docId: string;
  tabKey: string;
  cageId: CageId;
  cageName: string;
  cageFlag: string;
  mountId: string;
  mountName: string;
  relativePath: string;
  guestFullPath: string;
  name: string;
  diskDeleted: boolean;
  hasConflict: boolean;
  readOnly: boolean;
  nonUtf8ReadOnly: boolean;
}

export interface DirtyDraftFilter {
  cageId?: CageId;
  mountIds?: string[];
}

export interface SaveDirtyDraftsResult {
  ok: boolean;
  savedCount: number;
  failedItems: Array<{
    tabKey: string;
    cageId: CageId;
    relativePath: string;
    reason: string;
  }>;
}

declare global {
  interface Window {
    __guluMonacoDiagnostics?: {
      getActiveDiagnostic: () => MonacoActiveDiagnostic;
      listOpenTabs: (cageId?: CageId) => MonacoTabDiagnostic[];
      listAllOpenTabs: () => MonacoTabDiagnostic[];
      listDirtyDrafts: (filter?: DirtyDraftFilter) => DirtyDraftSummaryItem[];
      getLineContent: (lineNumber: number) => string | null;
      scrollToLine: (lineNumber: number) => boolean;
      focusAtPosition: (lineNumber: number, column: number) => boolean;
      replaceLineText: (lineNumber: number, newLineText: string) => boolean;
      appendTextToTab: (tabKey: string, suffix: string) => boolean;
      requestCloseTabByKey: (tabKey: string) => boolean;
      saveActiveTab: (force?: boolean) => Promise<boolean>;
      isQuitLocked: () => boolean;
      triggerFind: () => boolean;
      triggerReplace: () => boolean;
    };
  }
}

export interface MonacoEditorPanelHandle {
  openFileTab: (file: WorkspaceSelectedFile) => Promise<void>;
  notifyBeforeRename: (cageId: CageId, mountId: string, oldRelativePath: string) => void;
  renameOpenTabs: (
    cageId: CageId,
    mountId: string,
    oldRelativePath: string,
    newRelativePath: string,
    kind: WorkspaceFsEntryKind
  ) => void;
  hasEditorFocus: () => boolean;
  focusEditor: () => void;
  triggerFind: () => void;
  triggerReplace: () => void;
  saveActiveTab: (options?: {
    createIfMissing?: boolean;
    forceOverwrite?: boolean;
  }) => Promise<boolean>;
  listDirtyDrafts: (filter?: DirtyDraftFilter) => DirtyDraftSummaryItem[];
  saveDirtyDrafts: (filter?: DirtyDraftFilter) => Promise<SaveDirtyDraftsResult>;
  discardDirtyDrafts: (filter?: DirtyDraftFilter) => number;
  setQuitLocked: (locked: boolean, requestId?: string) => void;
  isQuitLocked: () => boolean;
}

export interface MonacoEditorPanelProps {
  visible: boolean;
  codeWorkspaceVisible: boolean;
  heightPx: number;
  widthPx?: number;
  orientation?: CodeModeOrientation;
  paneOrder?: 'editor-first' | 'terminal-first';
  fileTreeVisible: boolean;
  theme: ThemeMode;
  activeCage: CageStateSnapshot | null;
  cages: Record<CageId, CageStateSnapshot>;
  onExpandFileTree: () => void;
  onCollapseEditor: () => void;
  onActiveFileChange: (file: WorkspaceSelectedFile | null) => void;
}

function makeTabKey(cageId: CageId, mountId: string, relativePath: string): string {
  return `${cageId}::${mountId}::${relativePath}`;
}

function makeModelUri(
  cageId: CageId,
  mountId: string,
  relativePath: string,
  docId: string
): monaco.Uri {
  const cleanRel = relativePath.replace(/^\/+/, '');
  return monaco.Uri.from({
    scheme: 'inmemory',
    authority: `${encodeURIComponent(cageId)}.${encodeURIComponent(mountId)}.${encodeURIComponent(docId)}`,
    path: `/${cleanRel}`
  });
}

function parentDirOf(relativePath: string): string {
  const idx = relativePath.lastIndexOf('/');
  return idx === -1 ? '' : relativePath.slice(0, idx);
}

function tabToSelectedFile(tab: EditorTabState): WorkspaceSelectedFile {
  return {
    cageId: tab.cageId,
    mountId: tab.mountId,
    mountName: tab.mountName,
    guestMountPath: tab.guestMountPath,
    relativePath: tab.relativePath,
    guestFullPath: tab.guestFullPath,
    name: tab.name,
    sizeBytes: tab.sizeBytes,
    mtimeMs: tab.mtimeMs,
    readOnly: tab.readOnly,
    isSymlink: tab.isSymlink
  };
}

export const MonacoEditorPanel = forwardRef<MonacoEditorPanelHandle, MonacoEditorPanelProps>(
  function MonacoEditorPanel(props, ref): React.JSX.Element {
    const {
      visible,
      codeWorkspaceVisible,
      heightPx,
      widthPx,
      orientation = 'vertical',
      paneOrder = 'editor-first',
      fileTreeVisible,
      theme,
      activeCage,
      cages,
      onExpandFileTree,
      onCollapseEditor,
      onActiveFileChange
    } = props;

    ensureMonacoEnvironmentBootstrapped();

    const [tabsByCage, setTabsByCage] = useState<Record<CageId, EditorTabState[]>>({});
    const [activeTabKeyByCage, setActiveTabKeyByCage] = useState<Record<CageId, string>>({});
    const [pendingCloseTabKey, setPendingCloseTabKey] = useState<string | null>(null);
    const [quitLocked, setQuitLockedState] = useState<boolean>(false);
    const quitLockedRef = useRef<boolean>(false);
    const activeQuitLockRequestIdRef = useRef<string | null>(null);
    const cancelledQuitRequestIdsRef = useRef<Set<string>>(new Set());
    const [cursorPos, setCursorPos] = useState<{ lineNumber: number; column: number }>({
      lineNumber: 1,
      column: 1
    });
    const [statusFlash, setStatusFlash] = useState<{
      kind: 'saved' | 'hot-reload';
      text: string;
      cageId: CageId;
    } | null>(null);

    const paneRootRef = useRef<HTMLElement | null>(null);
    const monacoContainerRef = useRef<HTMLDivElement | null>(null);
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const currentBoundTabKeyRef = useRef<string>('');

    const modelsRef = useRef<Map<string, monaco.editor.ITextModel>>(new Map());
    const modelOwnerDocIdRef = useRef<WeakMap<monaco.editor.ITextModel, string>>(
      new WeakMap()
    );
    const nextDocSeqRef = useRef<number>(1);
    const modelSubsRef = useRef<Map<string, monaco.IDisposable>>(new Map());
    const viewStatesRef = useRef<Map<string, monaco.editor.ICodeEditorViewState | null>>(
      new Map()
    );
    const savedVersionIdRef = useRef<Map<string, number>>(new Map());
    const programmaticEditTabsRef = useRef<Set<string>>(new Set());
    const inFlightSavesRef = useRef<Map<string, { content: string }>>(new Map());
    const inFlightRenamePrefixesRef = useRef<Set<string>>(new Set());
    const openSeqByTabRef = useRef<Map<string, number>>(new Map());
    const cagesRef = useRef<Record<CageId, CageStateSnapshot>>(cages);
    cagesRef.current = cages;

    const hotReloadStatsRef = useRef<{ count: number; lastAtMs: number }>({
      count: 0,
      lastAtMs: 0
    });
    const flashTimerRef = useRef<number | null>(null);

    const tabsByCageRef = useRef<Record<CageId, EditorTabState[]>>(tabsByCage);
    tabsByCageRef.current = tabsByCage;
    const activeTabKeyByCageRef = useRef<Record<CageId, string>>(activeTabKeyByCage);
    activeTabKeyByCageRef.current = activeTabKeyByCage;

    const visibleRef = useRef<boolean>(visible && codeWorkspaceVisible);
    visibleRef.current = visible && codeWorkspaceVisible;
    const themeRef = useRef<ThemeMode>(theme);
    themeRef.current = theme;
    const onActiveFileChangeRef = useRef(onActiveFileChange);
    onActiveFileChangeRef.current = onActiveFileChange;

    const activeCageId = activeCage?.id ?? '';
    const activeCageIdRef = useRef<CageId>(activeCageId);
    activeCageIdRef.current = activeCageId;

    const activeCageTabs = useMemo(
      () => (activeCageId ? tabsByCage[activeCageId] ?? [] : []),
      [activeCageId, tabsByCage]
    );

    const activeTabKey = useMemo(() => {
      if (!activeCageId || activeCageTabs.length === 0) {
        return '';
      }
      const preferred = activeTabKeyByCage[activeCageId];
      if (preferred && activeCageTabs.some((t) => t.tabKey === preferred)) {
        return preferred;
      }
      return activeCageTabs[0].tabKey;
    }, [activeCageId, activeCageTabs, activeTabKeyByCage]);

    const activeTabKeyRef = useRef<string>(activeTabKey);
    activeTabKeyRef.current = activeTabKey;

    const activeTab = useMemo(
      () => activeCageTabs.find((t) => t.tabKey === activeTabKey) ?? null,
      [activeCageTabs, activeTabKey]
    );

    // Compute duplicate basenames in active cage so tabs with identical filenames show disambiguating directory
    const duplicateNamesInActiveCage = useMemo(() => {
      const counts = new Map<string, number>();
      for (const t of activeCageTabs) {
        counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
      }
      const dupes = new Set<string>();
      for (const [name, count] of counts.entries()) {
        if (count > 1) {
          dupes.add(name);
        }
      }
      return dupes;
    }, [activeCageTabs]);

    const triggerFlash = useCallback(
      (kind: 'saved' | 'hot-reload', text: string, cageId: CageId) => {
        if (flashTimerRef.current !== null) {
          window.clearTimeout(flashTimerRef.current);
        }
        setStatusFlash({ kind, text, cageId });
        flashTimerRef.current = window.setTimeout(() => {
          flashTimerRef.current = null;
          setStatusFlash(null);
        }, 3600);
      },
      []
    );

    useEffect(() => {
      return () => {
        if (flashTimerRef.current !== null) {
          window.clearTimeout(flashTimerRef.current);
          flashTimerRef.current = null;
        }
      };
    }, []);

    const updateTabsForCage = useCallback(
      (cageId: CageId, updater: (prev: EditorTabState[]) => EditorTabState[]) => {
        const prevMap = tabsByCageRef.current;
        const prevList = prevMap[cageId] ?? [];
        const nextList = updater(prevList);
        if (nextList === prevList) {
          return;
        }
        const nextMap = { ...prevMap, [cageId]: nextList };
        tabsByCageRef.current = nextMap;
        setTabsByCage(nextMap);
      },
      []
    );

    const setActiveKeyForCage = useCallback((cageId: CageId, nextTabKey: string) => {
      const prev = activeTabKeyByCageRef.current;
      if (prev[cageId] === nextTabKey) {
        return;
      }
      const next = { ...prev, [cageId]: nextTabKey };
      activeTabKeyByCageRef.current = next;
      setActiveTabKeyByCage(next);
    }, []);

    const disposeStaleUriModelIfUnowned = useCallback(
      (uri: monaco.Uri, currentTabKey: string, currentDocId: string) => {
        const stale = monaco.editor.getModel(uri);
        if (!stale || stale.isDisposed()) {
          return;
        }
        for (const [k, m] of modelsRef.current.entries()) {
          if (m === stale && k !== currentTabKey) {
            // Strictly owned by another live tab (e.g. renamed file); NEVER dispose!
            return;
          }
        }
        const ownerDocId = modelOwnerDocIdRef.current.get(stale);
        if (ownerDocId && ownerDocId !== currentDocId) {
          const anyTabWithOwner = Object.values(tabsByCageRef.current).some((list) =>
            list.some((t) => t.docId === ownerDocId && t.tabKey !== currentTabKey)
          );
          if (anyTabWithOwner) {
            return;
          }
        }
        try {
          stale.dispose();
        } catch {
          // Ignore
        }
      },
      []
    );

    const disposeTabResources = useCallback((tabKey: string) => {
      openSeqByTabRef.current.delete(tabKey);
      inFlightSavesRef.current.delete(tabKey);
      programmaticEditTabsRef.current.delete(tabKey);
      savedVersionIdRef.current.delete(tabKey);
      viewStatesRef.current.delete(tabKey);

      const sub = modelSubsRef.current.get(tabKey);
      if (sub) {
        modelSubsRef.current.delete(tabKey);
        try {
          sub.dispose();
        } catch {
          // Ignore
        }
      }

      const model = modelsRef.current.get(tabKey);
      if (model) {
        modelsRef.current.delete(tabKey);
        if (editorRef.current && editorRef.current.getModel() === model) {
          editorRef.current.setModel(null);
          currentBoundTabKeyRef.current = '';
        }
        try {
          model.dispose();
        } catch {
          // Ignore
        }
      }
    }, []);

    const attachModelContentDirtyListener = useCallback(
      (tabKey: string, cageId: CageId, model: monaco.editor.ITextModel) => {
        const existingSub = modelSubsRef.current.get(tabKey);
        if (existingSub) {
          try {
            existingSub.dispose();
          } catch {
            // Ignore
          }
        }

        const sub = model.onDidChangeContent(() => {
          if (programmaticEditTabsRef.current.has(tabKey)) {
            return;
          }
          const savedVer = savedVersionIdRef.current.get(tabKey);
          const curVer = model.getAlternativeVersionId();

          updateTabsForCage(cageId, (list) => {
            let changed = false;
            const next = list.map((t) => {
              if (t.tabKey !== tabKey) {
                return t;
              }
              const nextDirty = t.diskDeleted
                ? true
                : savedVer !== undefined && curVer === savedVer
                  ? false
                  : model.getValue() !== t.savedContent;
              if (t.isDirty === nextDirty) {
                return t;
              }
              changed = true;
              return { ...t, isDirty: nextDirty };
            });
            return changed ? next : list;
          });
        });

        modelSubsRef.current.set(tabKey, sub);
      },
      [updateTabsForCage]
    );

    const pullNativeFocusToMonaco = useCallback(() => {
      const ed = editorRef.current;
      if (ed && visibleRef.current && ed.getModel()) {
        ed.focus();
      }
      void window.gulugulu.focusMainRenderer(true).then(() => {
        const curEd = editorRef.current;
        if (curEd && visibleRef.current && curEd.getModel()) {
          curEd.focus();
        }
      });
    }, []);

    const hasEditorFocus = useCallback((): boolean => {
      const ed = editorRef.current;
      if (ed && (ed.hasTextFocus() || ed.hasWidgetFocus())) {
        return true;
      }
      const root = paneRootRef.current;
      const activeEl = document.activeElement;
      return Boolean(root && activeEl && root.contains(activeEl));
    }, []);

    const triggerFind = useCallback(() => {
      const ed = editorRef.current;
      if (!ed || !ed.getModel()) {
        return;
      }
      void window.gulugulu.focusMainRenderer(true);
      ed.focus();
      ed.trigger('gulugulu-shortcut', 'actions.find', null);
    }, []);

    const triggerReplace = useCallback(() => {
      const ed = editorRef.current;
      if (!ed || !ed.getModel()) {
        return;
      }
      void window.gulugulu.focusMainRenderer(true);
      ed.focus();
      ed.trigger('gulugulu-shortcut', 'editor.action.startFindReplaceAction', null);
    }, []);

    interface SaveTabOutcome {
      savedToDisk: boolean;
      cleanAfterSave: boolean;
      error?: string;
    }

    const setQuitLocked = useCallback((locked: boolean, requestId?: string) => {
      const cleanReqId =
        typeof requestId === 'string' && requestId.trim() ? requestId.trim() : null;
      if (!locked && cleanReqId) {
        if (cancelledQuitRequestIdsRef.current.size >= 512) {
          const oldest = cancelledQuitRequestIdsRef.current.values().next().value;
          if (oldest) {
            cancelledQuitRequestIdsRef.current.delete(oldest);
          }
        }
        cancelledQuitRequestIdsRef.current.add(cleanReqId);
      }
      if (locked && cleanReqId && cancelledQuitRequestIdsRef.current.has(cleanReqId)) {
        // Stale/expired requestId was already cancelled by main process — refuse to lock editor!
        return;
      }
      if (
        !locked &&
        cleanReqId &&
        activeQuitLockRequestIdRef.current &&
        activeQuitLockRequestIdRef.current !== cleanReqId
      ) {
        return;
      }
      const next = Boolean(locked);
      quitLockedRef.current = next;
      activeQuitLockRequestIdRef.current = next ? cleanReqId : null;
      setQuitLockedState(next);
      const ed = editorRef.current;
      if (ed) {
        if (next) {
          ed.updateOptions({ readOnly: true });
        } else {
          const curCid = activeCageIdRef.current;
          const curKey = activeTabKeyRef.current;
          const curTab = (tabsByCageRef.current[curCid] ?? []).find(
            (t) => t.tabKey === curKey
          );
          ed.updateOptions({
            readOnly: Boolean(curTab?.readOnly || curTab?.nonUtf8ReadOnly)
          });
        }
      }
    }, []);

    const isQuitLocked = useCallback(() => {
      if (
        quitLockedRef.current &&
        activeQuitLockRequestIdRef.current &&
        cancelledQuitRequestIdsRef.current.has(activeQuitLockRequestIdRef.current)
      ) {
        setQuitLocked(false);
        return false;
      }
      return quitLockedRef.current;
    }, [setQuitLocked]);

    const saveTabWithOutcome = useCallback(
      async (
        tabKey: string,
        options?: {
          createIfMissing?: boolean;
          forceOverwrite?: boolean;
        }
      ): Promise<SaveTabOutcome> => {
        if (
          quitLockedRef.current &&
          activeQuitLockRequestIdRef.current &&
          cancelledQuitRequestIdsRef.current.has(activeQuitLockRequestIdRef.current)
        ) {
          setQuitLocked(false);
        }
        if (quitLockedRef.current) {
          return {
            savedToDisk: false,
            cleanAfterSave: false,
            error: '应用正在退出或升级替换中，编辑器已锁定禁止新写入'
          };
        }
        if (!tabKey) {
          return { savedToDisk: false, cleanAfterSave: false, error: '无效的编辑器标签页' };
        }
        let targetTab: EditorTabState | undefined;
        for (const list of Object.values(tabsByCageRef.current)) {
          const found = list.find((t) => t.tabKey === tabKey);
          if (found) {
            targetTab = found;
            break;
          }
        }
        const model = modelsRef.current.get(tabKey);
        if (!targetTab || targetTab.contentKind !== 'text' || !model) {
          return {
            savedToDisk: false,
            cleanAfterSave: false,
            error: '当前标签页无可保存文本内容'
          };
        }
        if (targetTab.readOnly || targetTab.nonUtf8ReadOnly) {
          const roMsg =
            targetTab.encodingWarning ||
            '当前文件处于只读或非 UTF-8 编码保护状态，已拦截写入以保护原文件';
          updateTabsForCage(targetTab.cageId, (list) =>
            list.map((t) => (t.tabKey === tabKey ? { ...t, errorMessage: roMsg } : t))
          );
          return { savedToDisk: false, cleanAfterSave: false, error: roMsg };
        }
        if (targetTab.isSaving) {
          return {
            savedToDisk: false,
            cleanAfterSave: false,
            error: '当前标签页正在保存中，请稍候重试'
          };
        }

        // P0-04 Invariant:
        // - Whenever a tab is marked `diskDeleted === true`, strictly use exclusive `createIfMissing`
        //   (`O_CREAT | O_EXCL` / `'wx'`) so externally recreated same-name files are NEVER truncated!
        // - `forceOverwrite` / `force: true` is ONLY permitted when the user explicitly clicks the
        //   conflict banner's "覆盖保存我的版本" button while an active conflict exists (`targetTab.conflict !== null && !targetTab.diskDeleted`).
        const explicitForceOverwrite = Boolean(
          !options?.createIfMissing &&
            options?.forceOverwrite === true &&
            targetTab.conflict !== null &&
            !targetTab.diskDeleted
        );
        const useCreateIfMissing = Boolean(
          options?.createIfMissing || (targetTab.diskDeleted && !explicitForceOverwrite)
        );
        // Clean tab with no external deletion or conflict: Cmd+S is a silent zero-side-effect no-op
        if (
          !useCreateIfMissing &&
          !explicitForceOverwrite &&
          !targetTab.isDirty &&
          !targetTab.diskDeleted &&
          !targetTab.conflict
        ) {
          return { savedToDisk: true, cleanAfterSave: true };
        }

        const contentToSave = model.getValue();
        const modelAtStart = model;
        const versionAtStart = model.getAlternativeVersionId();
        const docIdAtStart = targetTab.docId;
        const cageId = targetTab.cageId;

        inFlightSavesRef.current.set(tabKey, { content: contentToSave });
        updateTabsForCage(cageId, (list) =>
          list.map((t) => (t.tabKey === tabKey ? { ...t, isSaving: true, errorMessage: null } : t))
        );

        const resolveCurrentTabKey = (): string => {
          const cageList = tabsByCageRef.current[cageId] ?? [];
          const byDocId = cageList.find((t) => t.docId === docIdAtStart);
          return byDocId ? byDocId.tabKey : tabKey;
        };

        try {
          const res = await window.gulugulu.workspaceWriteFile({
            cageId: targetTab.cageId,
            mountId: targetTab.mountId,
            relativePath: targetTab.relativePath,
            content: contentToSave,
            expectedSha256:
              useCreateIfMissing || explicitForceOverwrite
                ? undefined
                : targetTab.lastSavedSha256 || undefined,
            createIfMissing: useCreateIfMissing || undefined,
            forceOverwrite: explicitForceOverwrite || undefined,
            force: explicitForceOverwrite || undefined
          });

          const resolvedKey = resolveCurrentTabKey();

          if (!res.ok && 'conflict' in res && res.conflict) {
            inFlightSavesRef.current.delete(tabKey);
            inFlightSavesRef.current.delete(resolvedKey);
            if (res.diskDeleted) {
              updateTabsForCage(cageId, (list) =>
                list.map((t) =>
                  t.tabKey === resolvedKey
                    ? { ...t, isSaving: false, diskDeleted: true, conflict: null }
                    : t
                )
              );
              return {
                savedToDisk: false,
                cleanAfterSave: false,
                error: '文件已被外部从磁盘删除，请确认恢复写入磁盘'
              };
            }
            const conflictReason =
              ('error' in res && typeof res.error === 'string' && res.error) ||
              ('code' in res && res.code === 'EEXIST'
                ? '磁盘上已存在外部新建的同名文件 (EEXIST)，已阻止覆盖以保护新文件'
                : '文件存在外部修改冲突，请先在编辑器中处理冲突');
            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === resolvedKey
                  ? {
                      ...t,
                      isSaving: false,
                      diskDeleted: false,
                      conflict: {
                        diskContent: res.diskContent,
                        diskSha256: res.diskSha256,
                        diskMtimeMs: res.diskMtimeMs,
                        diskSizeBytes: res.diskSizeBytes ?? res.diskContent.length,
                        diskIsBinary: Boolean(res.diskIsBinary),
                        diskTooLarge: Boolean(res.diskTooLarge),
                        detectedAtMs: Date.now(),
                        dismissed: false
                      }
                    }
                  : t
              )
            );
            return {
              savedToDisk: false,
              cleanAfterSave: false,
              error: conflictReason
            };
          }

          if (!res.ok) {
            inFlightSavesRef.current.delete(tabKey);
            inFlightSavesRef.current.delete(resolvedKey);
            const encProtected = 'nonUtf8ReadOnly' in res && Boolean(res.nonUtf8ReadOnly);
            const errMsg =
              'error' in res && res.error ? res.error : '写入磁盘失败';
            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === resolvedKey
                  ? {
                      ...t,
                      isSaving: false,
                      nonUtf8ReadOnly: encProtected || t.nonUtf8ReadOnly,
                      detectedEncoding:
                        'detectedEncoding' in res && res.detectedEncoding
                          ? res.detectedEncoding
                          : t.detectedEncoding,
                      encodingWarning: encProtected ? errMsg : t.encodingWarning,
                      errorMessage: errMsg
                    }
                  : t
              )
            );
            return { savedToDisk: false, cleanAfterSave: false, error: errMsg };
          }

          const curModel = modelsRef.current.get(resolvedKey);
          // Strict alternativeVersionId guard:
          // If the model version changed while async workspaceWriteFile was in flight,
          // NEVER mark clean and NEVER allow "Save & Close" to close the tab and drop newly typed lines!
          const versionChangedDuringSave = Boolean(
            !curModel || curModel.getAlternativeVersionId() !== versionAtStart
          );
          if (!versionChangedDuringSave && curModel === modelAtStart) {
            savedVersionIdRef.current.set(resolvedKey, versionAtStart);
          } else {
            savedVersionIdRef.current.set(resolvedKey, -1);
          }

          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === resolvedKey
                ? {
                    ...t,
                    lastSavedSha256: res.sha256,
                    savedContent: contentToSave,
                    mtimeMs: res.mtimeMs,
                    sizeBytes: res.sizeBytes,
                    isDirty: versionChangedDuringSave,
                    isSaving: false,
                    diskDeleted: false,
                    conflict: null,
                    errorMessage: null
                  }
                : t
            )
          );
          // Clear inFlightSaves slightly after updating lastSavedSha256 so trailing FSEvents always match lastSavedSha256
          inFlightSavesRef.current.delete(tabKey);
          inFlightSavesRef.current.delete(resolvedKey);

          if (versionChangedDuringSave) {
            triggerFlash(
              'saved',
              '保存期间有新输入，保留未保存状态',
              cageId
            );
            return { savedToDisk: true, cleanAfterSave: false };
          }

          triggerFlash('saved', '✓ 已保存', cageId);
          return { savedToDisk: true, cleanAfterSave: true };
        } catch (err) {
          const resolvedKey = resolveCurrentTabKey();
          inFlightSavesRef.current.delete(tabKey);
          inFlightSavesRef.current.delete(resolvedKey);
          const msg = err instanceof Error ? err.message : String(err);
          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === resolvedKey ? { ...t, isSaving: false, errorMessage: msg } : t
            )
          );
          return { savedToDisk: false, cleanAfterSave: false, error: msg };
        }
      },
      [setQuitLocked, triggerFlash, updateTabsForCage]
    );

    const saveTabByKey = useCallback(
      async (
        tabKey: string,
        options?: {
          createIfMissing?: boolean;
          forceOverwrite?: boolean;
        }
      ): Promise<boolean> => {
        const outcome = await saveTabWithOutcome(tabKey, options);
        return outcome.savedToDisk;
      },
      [saveTabWithOutcome]
    );

    const saveActiveTab = useCallback(
      async (options?: {
        createIfMissing?: boolean;
        forceOverwrite?: boolean;
      }): Promise<boolean> => {
        return saveTabByKey(activeTabKeyRef.current, options);
      },
      [saveTabByKey]
    );

    const saveActiveTabRef = useRef(saveActiveTab);
    saveActiveTabRef.current = saveActiveTab;

    const loadDiskLatestIntoTab = useCallback(
      async (tab: EditorTabState) => {
        const { tabKey, cageId, mountId, relativePath } = tab;
        try {
          const disk = await window.gulugulu.workspaceReadFile({
            cageId,
            mountId,
            relativePath
          });

          if (disk.tooLarge || disk.isBinary) {
            const existingModel = modelsRef.current.get(tabKey);
            if (existingModel) {
              if (editorRef.current?.getModel() === existingModel) {
                editorRef.current.setModel(null);
                currentBoundTabKeyRef.current = '';
              }
              modelSubsRef.current.get(tabKey)?.dispose();
              modelSubsRef.current.delete(tabKey);
              existingModel.dispose();
              modelsRef.current.delete(tabKey);
            }
            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === tabKey
                  ? {
                      ...t,
                      contentKind: disk.tooLarge ? 'too-large' : 'binary',
                      sizeBytes: disk.sizeBytes,
                      mtimeMs: disk.mtimeMs,
                      lastSavedSha256: '',
                      savedContent: '',
                      isDirty: false,
                      diskDeleted: false,
                      conflict: null,
                      errorMessage: null
                    }
                  : t
              )
            );
            return;
          }

          let model = modelsRef.current.get(tabKey);
          const ed = editorRef.current;
          const isCurrentlyBound = Boolean(ed && currentBoundTabKeyRef.current === tabKey);
          const savedViewState = isCurrentlyBound
            ? ed?.saveViewState() ?? null
            : viewStatesRef.current.get(tabKey) ?? null;

          if (!model || model.isDisposed()) {
            const uri = makeModelUri(cageId, mountId, relativePath, tab.docId);
            disposeStaleUriModelIfUnowned(uri, tabKey, tab.docId);
            model = monaco.editor.createModel(disk.content, tab.languageId, uri);
            modelOwnerDocIdRef.current.set(model, tab.docId);
            modelsRef.current.set(tabKey, model);
            attachModelContentDirtyListener(tabKey, cageId, model);
          } else {
            programmaticEditTabsRef.current.add(tabKey);
            try {
              model.setValue(disk.content);
            } finally {
              programmaticEditTabsRef.current.delete(tabKey);
            }
          }

          savedVersionIdRef.current.set(tabKey, model.getAlternativeVersionId());
          if (isCurrentlyBound && ed) {
            if (ed.getModel() !== model) {
              ed.setModel(model);
            }
            if (savedViewState) {
              ed.restoreViewState(savedViewState);
            }
          } else if (savedViewState) {
            viewStatesRef.current.set(tabKey, savedViewState);
          }

          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === tabKey
                ? {
                    ...t,
                    contentKind: 'text',
                    sizeBytes: disk.sizeBytes,
                    mtimeMs: disk.mtimeMs,
                    lastSavedSha256: disk.sha256,
                    savedContent: disk.content,
                    nonUtf8ReadOnly: Boolean(disk.nonUtf8ReadOnly),
                    detectedEncoding: disk.detectedEncoding || 'UTF-8',
                    encodingWarning: disk.encodingWarning ?? null,
                    isDirty: false,
                    diskDeleted: false,
                    conflict: null,
                    errorMessage: null
                  }
                : t
            )
          );
          triggerFlash('hot-reload', '↻ 已载入磁盘最新版', cageId);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes('does not exist')) {
            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === tabKey ? { ...t, diskDeleted: true, conflict: null } : t
              )
            );
          } else {
            updateTabsForCage(cageId, (list) =>
              list.map((t) => (t.tabKey === tabKey ? { ...t, errorMessage: msg } : t))
            );
          }
        }
      },
      [attachModelContentDirtyListener, triggerFlash, updateTabsForCage]
    );

    const openFileTab = useCallback(
      async (file: WorkspaceSelectedFile): Promise<void> => {
        const { cageId, mountId, relativePath } = file;
        const tabKey = makeTabKey(cageId, mountId, relativePath);
        const existingList = tabsByCageRef.current[cageId] ?? [];
        const existingTab = existingList.find((t) => t.tabKey === tabKey);

        if (existingTab && existingTab.contentKind !== 'error') {
          setActiveKeyForCage(cageId, tabKey);
          requestAnimationFrame(() => {
            pullNativeFocusToMonaco();
          });
          return;
        }

        const lang = detectMonacoLanguage(file.name);
        const seq = (openSeqByTabRef.current.get(tabKey) ?? 0) + 1;
        openSeqByTabRef.current.set(tabKey, seq);
        const docId = existingTab?.docId ?? `doc-${nextDocSeqRef.current++}`;

        const initialTab: EditorTabState = {
          docId,
          tabKey,
          cageId,
          mountId,
          mountName: file.mountName,
          guestMountPath: file.guestMountPath,
          relativePath,
          guestFullPath: file.guestFullPath,
          name: file.name,
          readOnly: file.readOnly,
          nonUtf8ReadOnly: false,
          detectedEncoding: 'UTF-8',
          encodingWarning: null,
          isSymlink: file.isSymlink,
          languageId: lang.languageId,
          languageBadge: lang.badge,
          languageLabel: lang.label,
          contentKind: 'loading',
          sizeBytes: file.sizeBytes,
          mtimeMs: file.mtimeMs,
          lastSavedSha256: '',
          savedContent: '',
          isDirty: false,
          isSaving: false,
          diskDeleted: false,
          conflict: null,
          errorMessage: null
        };

        updateTabsForCage(cageId, (list) => {
          const idx = list.findIndex((t) => t.tabKey === tabKey);
          if (idx >= 0) {
            const copy = [...list];
            copy[idx] = initialTab;
            return copy;
          }
          return [...list, initialTab];
        });
        setActiveKeyForCage(cageId, tabKey);

        try {
          const readRes = await window.gulugulu.workspaceReadFile({
            cageId,
            mountId,
            relativePath
          });
          if (openSeqByTabRef.current.get(tabKey) !== seq) {
            return;
          }
          const stillOpen = (tabsByCageRef.current[cageId] ?? []).some(
            (t) => t.tabKey === tabKey && t.docId === docId
          );
          if (!stillOpen) {
            return;
          }

          if (readRes.tooLarge) {
            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === tabKey && t.docId === docId
                  ? {
                      ...t,
                      contentKind: 'too-large',
                      sizeBytes: readRes.sizeBytes,
                      mtimeMs: readRes.mtimeMs
                    }
                  : t
              )
            );
            return;
          }

          if (readRes.isBinary) {
            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === tabKey && t.docId === docId
                  ? {
                      ...t,
                      contentKind: 'binary',
                      sizeBytes: readRes.sizeBytes,
                      mtimeMs: readRes.mtimeMs
                    }
                  : t
              )
            );
            return;
          }

          const uri = makeModelUri(cageId, mountId, relativePath, docId);
          disposeStaleUriModelIfUnowned(uri, tabKey, docId);
          const model = monaco.editor.createModel(readRes.content, lang.languageId, uri);
          modelOwnerDocIdRef.current.set(model, docId);
          modelsRef.current.set(tabKey, model);
          savedVersionIdRef.current.set(tabKey, model.getAlternativeVersionId());
          attachModelContentDirtyListener(tabKey, cageId, model);

          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === tabKey && t.docId === docId
                ? {
                    ...t,
                    contentKind: 'text',
                    sizeBytes: readRes.sizeBytes,
                    mtimeMs: readRes.mtimeMs,
                    lastSavedSha256: readRes.sha256,
                    savedContent: readRes.content,
                    nonUtf8ReadOnly: Boolean(readRes.nonUtf8ReadOnly),
                    detectedEncoding: readRes.detectedEncoding || 'UTF-8',
                    encodingWarning: readRes.encodingWarning ?? null,
                    isDirty: false,
                    diskDeleted: false,
                    conflict: null,
                    errorMessage: null
                  }
                : t
            )
          );
        } catch (err) {
          if (openSeqByTabRef.current.get(tabKey) !== seq) {
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === tabKey && t.docId === docId
                ? {
                    ...t,
                    contentKind: 'error',
                    errorMessage: msg
                  }
                : t
            )
          );
        }
      },
      [
        attachModelContentDirtyListener,
        disposeStaleUriModelIfUnowned,
        pullNativeFocusToMonaco,
        setActiveKeyForCage,
        updateTabsForCage
      ]
    );

    const closeTabImmediate = useCallback(
      (cageId: CageId, tabKey: string) => {
        setPendingCloseTabKey((prev) => (prev === tabKey ? null : prev));
        const list = tabsByCageRef.current[cageId] ?? [];
        const idx = list.findIndex((t) => t.tabKey === tabKey);
        if (idx === -1) {
          return;
        }
        const remaining = list.filter((t) => t.tabKey !== tabKey);
        disposeTabResources(tabKey);
        updateTabsForCage(cageId, () => remaining);

        const curActive = activeTabKeyByCageRef.current[cageId];
        if (!curActive || curActive === tabKey) {
          const nextTab = remaining[Math.min(idx, remaining.length - 1)] ?? null;
          setActiveKeyForCage(cageId, nextTab ? nextTab.tabKey : '');
        }
      },
      [disposeTabResources, setActiveKeyForCage, updateTabsForCage]
    );

    const requestCloseTab = useCallback(
      (tab: EditorTabState, forceDiscard = false) => {
        // P1 Draft Protection: NEVER skip unsaved confirmation even when `tab.diskDeleted === true`!
        if (!forceDiscard && tab.isDirty && tab.contentKind === 'text') {
          setActiveKeyForCage(tab.cageId, tab.tabKey);
          setPendingCloseTabKey(tab.tabKey);
          return;
        }
        closeTabImmediate(tab.cageId, tab.tabKey);
      },
      [closeTabImmediate, setActiveKeyForCage]
    );

    const notifyBeforeRename = useCallback(
      (cageId: CageId, mountId: string, oldRelativePath: string) => {
        const prefixKey = makeTabKey(cageId, mountId, oldRelativePath);
        inFlightRenamePrefixesRef.current.add(prefixKey);
        window.setTimeout(() => {
          inFlightRenamePrefixesRef.current.delete(prefixKey);
        }, 1200);
      },
      []
    );

    const renameOpenTabs = useCallback(
      (
        cageId: CageId,
        mountId: string,
        oldRelativePath: string,
        newRelativePath: string,
        kind: WorkspaceFsEntryKind
      ) => {
        inFlightRenamePrefixesRef.current.delete(
          makeTabKey(cageId, mountId, oldRelativePath)
        );
        const currentList = tabsByCageRef.current[cageId] ?? [];
        if (currentList.length === 0) {
          return;
        }

        let activeKeyReplacement: { from: string; to: string } | null = null;
        let anyRenamed = false;

        const nextList = currentList.map((tab) => {
          if (tab.mountId !== mountId) {
            return tab;
          }
          const exactMatch = tab.relativePath === oldRelativePath;
          const nestedMatch =
            kind === 'directory' && tab.relativePath.startsWith(`${oldRelativePath}/`);
          if (!exactMatch && !nestedMatch) {
            return tab;
          }

          anyRenamed = true;
          const nextRel = exactMatch
            ? newRelativePath
            : `${newRelativePath}${tab.relativePath.slice(oldRelativePath.length)}`;
          const nextName = nextRel.split('/').pop() ?? nextRel;
          const nextTabKey = makeTabKey(cageId, mountId, nextRel);
          const nextGuestFullPath = `${tab.guestMountPath}/${nextRel}`;
          const nextLang = detectMonacoLanguage(nextName);
          const oldTabKey = tab.tabKey;

          if (oldTabKey !== nextTabKey) {
            const ed = editorRef.current;
            const wasBoundToEditor = Boolean(
              ed && currentBoundTabKeyRef.current === oldTabKey
            );
            const capturedViewState = wasBoundToEditor
              ? ed?.saveViewState() ?? null
              : viewStatesRef.current.get(oldTabKey) ?? null;
            viewStatesRef.current.delete(oldTabKey);
            if (capturedViewState) {
              viewStatesRef.current.set(nextTabKey, capturedViewState);
            }

            savedVersionIdRef.current.delete(oldTabKey);

            const inFlight = inFlightSavesRef.current.get(oldTabKey);
            if (inFlight) {
              inFlightSavesRef.current.delete(oldTabKey);
              inFlightSavesRef.current.set(nextTabKey, inFlight);
            }

            const oldSub = modelSubsRef.current.get(oldTabKey);
            if (oldSub) {
              modelSubsRef.current.delete(oldTabKey);
              oldSub.dispose();
            }

            const oldModel = modelsRef.current.get(oldTabKey);
            if (oldModel && !oldModel.isDisposed()) {
              modelsRef.current.delete(oldTabKey);
              const nextUri = makeModelUri(cageId, mountId, nextRel, tab.docId);
              disposeStaleUriModelIfUnowned(nextUri, nextTabKey, tab.docId);
              const migratedModel = monaco.editor.createModel(
                oldModel.getValue(),
                nextLang.languageId,
                nextUri
              );
              modelOwnerDocIdRef.current.set(migratedModel, tab.docId);
              modelsRef.current.set(nextTabKey, migratedModel);
              savedVersionIdRef.current.set(
                nextTabKey,
                tab.isDirty ? -1 : migratedModel.getAlternativeVersionId()
              );
              if (wasBoundToEditor && ed) {
                ed.setModel(migratedModel);
                currentBoundTabKeyRef.current = nextTabKey;
                if (capturedViewState) {
                  ed.restoreViewState(capturedViewState);
                }
              }
              try {
                oldModel.dispose();
              } catch {
                // Ignore
              }
              attachModelContentDirtyListener(nextTabKey, cageId, migratedModel);
            } else if (wasBoundToEditor) {
              currentBoundTabKeyRef.current = nextTabKey;
            }

            if (activeTabKeyByCageRef.current[cageId] === oldTabKey) {
              activeKeyReplacement = { from: oldTabKey, to: nextTabKey };
            }
            setPendingCloseTabKey((prev) => (prev === oldTabKey ? nextTabKey : prev));
          }

          return {
            ...tab,
            tabKey: nextTabKey,
            relativePath: nextRel,
            guestFullPath: nextGuestFullPath,
            name: nextName,
            languageId: nextLang.languageId,
            languageBadge: nextLang.badge,
            languageLabel: nextLang.label,
            diskDeleted: false
          };
        });

        if (anyRenamed) {
          updateTabsForCage(cageId, () => nextList);
          if (activeKeyReplacement) {
            setActiveKeyForCage(cageId, (activeKeyReplacement as { to: string }).to);
          }
        }
      },
      [
        attachModelContentDirtyListener,
        disposeStaleUriModelIfUnowned,
        setActiveKeyForCage,
        updateTabsForCage
      ]
    );

    // Mount standalone Monaco Editor instance once & wire ResizeObserver + shortcuts
    useEffect(() => {
      const container = monacoContainerRef.current;
      if (!container) {
        return;
      }

      const ed = monaco.editor.create(container, {
        model: null,
        theme:
          themeRef.current === 'light' ? MONACO_LIGHT_THEME_NAME : MONACO_DARK_THEME_NAME,
        automaticLayout: false,
        lineNumbers: 'on',
        bracketPairColorization: { enabled: true },
        guides: { bracketPairs: true, indentation: true },
        smoothScrolling: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        renderWhitespace: 'selection',
        wordWrap: 'off',
        tabSize: 2,
        insertSpaces: true,
        fontFamily: "ui-monospace, 'SF Mono', Menlo, Monaco, 'PingFang SC', monospace",
        fontSize: 12.5,
        lineHeight: 19,
        padding: { top: 8, bottom: 8 },
        fixedOverflowWidgets: false
      });

      editorRef.current = ed;

      // Explicit Cmd+S binding inside Monaco keybinding table
      ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        void saveActiveTabRef.current();
      });

      const focusSub = ed.onDidFocusEditorWidget(() => {
        void window.gulugulu.focusMainRenderer(true);
      });

      const cursorSub = ed.onDidChangeCursorPosition((e) => {
        setCursorPos({
          lineNumber: e.position.lineNumber,
          column: e.position.column
        });
      });

      let rafId: number | null = null;
      const syncLayout = () => {
        if (!visibleRef.current) {
          return;
        }
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w > 10 && h > 10) {
          ed.layout({ width: w, height: h });
        }
      };

      const resizeObserver = new ResizeObserver(() => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
        }
        rafId = requestAnimationFrame(() => {
          rafId = null;
          syncLayout();
        });
      });
      resizeObserver.observe(container);
      syncLayout();

      return () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
        }
        resizeObserver.disconnect();
        focusSub.dispose();
        cursorSub.dispose();
        editorRef.current = null;
        currentBoundTabKeyRef.current = '';
        ed.dispose();

        for (const sub of modelSubsRef.current.values()) {
          try {
            sub.dispose();
          } catch {
            // Ignore
          }
        }
        modelSubsRef.current.clear();
        for (const model of modelsRef.current.values()) {
          try {
            model.dispose();
          } catch {
            // Ignore
          }
        }
        modelsRef.current.clear();
        viewStatesRef.current.clear();
        savedVersionIdRef.current.clear();
      };
    }, []);

    // Live Dark / Light theme sync
    useEffect(() => {
      monaco.editor.setTheme(
        theme === 'light' ? MONACO_LIGHT_THEME_NAME : MONACO_DARK_THEME_NAME
      );
    }, [theme]);

    // Bind active tab's ITextModel & restore per-tab viewState when switching tabs or switching cages
    useEffect(() => {
      const ed = editorRef.current;
      if (!ed) {
        return;
      }

      const prevKey = currentBoundTabKeyRef.current;
      if (prevKey && prevKey !== activeTabKey && modelsRef.current.has(prevKey)) {
        viewStatesRef.current.set(prevKey, ed.saveViewState());
      }

      if (!activeTab || activeTab.contentKind !== 'text') {
        if (ed.getModel() !== null) {
          ed.setModel(null);
        }
        currentBoundTabKeyRef.current = '';
        setCursorPos({ lineNumber: 1, column: 1 });
        return;
      }

      const targetModel = modelsRef.current.get(activeTab.tabKey) ?? null;
      if (!targetModel) {
        return;
      }

      if (ed.getModel() !== targetModel || currentBoundTabKeyRef.current !== activeTab.tabKey) {
        ed.setModel(targetModel);
        currentBoundTabKeyRef.current = activeTab.tabKey;
        const savedView = viewStatesRef.current.get(activeTab.tabKey);
        if (savedView) {
          ed.restoreViewState(savedView);
        }
        const pos = ed.getPosition();
        setCursorPos({
          lineNumber: pos?.lineNumber ?? 1,
          column: pos?.column ?? 1
        });
      }

      ed.updateOptions({
        readOnly: Boolean(
          quitLocked || activeTab.readOnly || activeTab.nonUtf8ReadOnly
        )
      });

      const container = monacoContainerRef.current;
      if (visible && codeWorkspaceVisible && container) {
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w > 10 && h > 10) {
          ed.layout({ width: w, height: h });
        }
      }
    }, [
      activeTab?.tabKey,
      activeTab?.contentKind,
      activeTab?.readOnly,
      activeTab?.nonUtf8ReadOnly,
      activeTabKey,
      quitLocked,
      visible,
      codeWorkspaceVisible
    ]);

    // Re-layout when editor slot visibility, orientation, order, width, or height changes
    useEffect(() => {
      if (!visible || !codeWorkspaceVisible) {
        return;
      }
      const layoutNow = () => {
        const ed = editorRef.current;
        const container = monacoContainerRef.current;
        if (ed && container && container.clientWidth > 10 && container.clientHeight > 10) {
          ed.layout({ width: container.clientWidth, height: container.clientHeight });
        }
      };
      layoutNow();
      let raf2: number | null = null;
      const raf1 = requestAnimationFrame(() => {
        layoutNow();
        raf2 = requestAnimationFrame(() => {
          layoutNow();
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2 !== null) {
          cancelAnimationFrame(raf2);
        }
      };
    }, [
      visible,
      codeWorkspaceVisible,
      heightPx,
      widthPx,
      orientation,
      paneOrder,
      fileTreeVisible
    ]);

    // Synchronize active editor tab selection back to WorkspaceFileTreePanel highlight
    useEffect(() => {
      if (!activeCageId) {
        return;
      }
      onActiveFileChangeRef.current(activeTab ? tabToSelectedFile(activeTab) : null);
    }, [
      activeCageId,
      activeTab?.tabKey,
      activeTab?.relativePath,
      activeTab?.sizeBytes,
      activeTab?.mtimeMs
    ]);

    // Clean up tabs & models for deleted cages or unmounted workspace directories
    useEffect(() => {
      const currentMap = tabsByCageRef.current;
      let mapMutated = false;
      const nextMap: Record<CageId, EditorTabState[]> = {};

      for (const [cid, list] of Object.entries(currentMap)) {
        const cageSnap = cages[cid];
        if (!cageSnap) {
          if (list.length > 0) {
            mapMutated = true;
            for (const t of list) {
              disposeTabResources(t.tabKey);
            }
          }
          continue;
        }
        const validMountIds = new Set(cageSnap.profile.workspaceMounts.map((m) => m.id));
        const kept: EditorTabState[] = [];
        for (const t of list) {
          if (validMountIds.has(t.mountId)) {
            kept.push(t);
          } else {
            mapMutated = true;
            disposeTabResources(t.tabKey);
          }
        }
        nextMap[cid] = kept.length === list.length ? list : kept;
      }

      if (mapMutated) {
        tabsByCageRef.current = nextMap;
        setTabsByCage(nextMap);
      }
    }, [cages, disposeTabResources]);

    // Subscribe to Step 3.2 `workspace-fs:changed` (macOS FSEvents) for real-time hot-reload & conflict protection
    useEffect(() => {
      const checkTabAgainstDisk = async (tabSnap: EditorTabState) => {
        const { tabKey, cageId, mountId, relativePath } = tabSnap;

        // Skip if a FileTree UI rename on this exact path or ancestor is currently in flight
        for (const renamingPrefix of inFlightRenamePrefixesRef.current) {
          if (tabKey === renamingPrefix || tabKey.startsWith(`${renamingPrefix}/`)) {
            return;
          }
        }

        try {
          const disk = await window.gulugulu.workspaceReadFile({
            cageId,
            mountId,
            relativePath
          });

          const latestTab = (tabsByCageRef.current[cageId] ?? []).find(
            (t) => t.tabKey === tabKey
          );
          if (!latestTab || latestTab.contentKind === 'loading') {
            return;
          }

          // 1. Self-save echo suppression (both post-save SHA-256 and in-flight save content)
          const inFlight = inFlightSavesRef.current.get(tabKey);
          if (!disk.isBinary && !disk.tooLarge) {
            if (
              disk.sha256 === latestTab.lastSavedSha256 &&
              !latestTab.diskDeleted &&
              !latestTab.conflict
            ) {
              return;
            }
            if (inFlight && disk.content === inFlight.content) {
              return;
            }
          }

          const model = modelsRef.current.get(tabKey);

          // 2. Clean tab (`!isDirty`) -> Automatic seamless hot-reload preserving cursor & scroll viewState!
          if (!latestTab.isDirty) {
            if (disk.tooLarge || disk.isBinary) {
              if (model) {
                if (editorRef.current?.getModel() === model) {
                  editorRef.current.setModel(null);
                  currentBoundTabKeyRef.current = '';
                }
                modelSubsRef.current.get(tabKey)?.dispose();
                modelSubsRef.current.delete(tabKey);
                model.dispose();
                modelsRef.current.delete(tabKey);
              }
              updateTabsForCage(cageId, (list) =>
                list.map((t) =>
                  t.tabKey === tabKey
                    ? {
                        ...t,
                        contentKind: disk.tooLarge ? 'too-large' : 'binary',
                        sizeBytes: disk.sizeBytes,
                        mtimeMs: disk.mtimeMs,
                        lastSavedSha256: '',
                        savedContent: '',
                        isDirty: false,
                        diskDeleted: false,
                        conflict: null
                      }
                    : t
                )
              );
              return;
            }

            const ed = editorRef.current;
            const isBound = Boolean(ed && currentBoundTabKeyRef.current === tabKey);
            const preservedViewState = isBound
              ? ed?.saveViewState() ?? null
              : viewStatesRef.current.get(tabKey) ?? null;

            if (model && !model.isDisposed()) {
              if (model.getValue() !== disk.content) {
                programmaticEditTabsRef.current.add(tabKey);
                try {
                  model.setValue(disk.content);
                } finally {
                  programmaticEditTabsRef.current.delete(tabKey);
                }
                if (isBound && ed && preservedViewState) {
                  ed.restoreViewState(preservedViewState);
                } else if (preservedViewState) {
                  viewStatesRef.current.set(tabKey, preservedViewState);
                }
              }
              savedVersionIdRef.current.set(tabKey, model.getAlternativeVersionId());
            } else {
              const uri = makeModelUri(cageId, mountId, relativePath, latestTab.docId);
              disposeStaleUriModelIfUnowned(uri, tabKey, latestTab.docId);
              const freshModel = monaco.editor.createModel(
                disk.content,
                latestTab.languageId,
                uri
              );
              modelOwnerDocIdRef.current.set(freshModel, latestTab.docId);
              modelsRef.current.set(tabKey, freshModel);
              savedVersionIdRef.current.set(tabKey, freshModel.getAlternativeVersionId());
              attachModelContentDirtyListener(tabKey, cageId, freshModel);
            }

            hotReloadStatsRef.current = {
              count: hotReloadStatsRef.current.count + 1,
              lastAtMs: Date.now()
            };

            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === tabKey
                  ? {
                      ...t,
                      contentKind: 'text',
                      sizeBytes: disk.sizeBytes,
                      mtimeMs: disk.mtimeMs,
                      lastSavedSha256: disk.sha256,
                      savedContent: disk.content,
                      nonUtf8ReadOnly: Boolean(disk.nonUtf8ReadOnly),
                      detectedEncoding: disk.detectedEncoding || 'UTF-8',
                      encodingWarning: disk.encodingWarning ?? null,
                      isDirty: false,
                      diskDeleted: false,
                      conflict: null,
                      errorMessage: null
                    }
                  : t
              )
            );
            triggerFlash('hot-reload', '↻ 已热重载外部修改', cageId);
            return;
          }

          // 3. Dirty tab (`isDirty === true`) -> NEVER silently overwrite user's unsaved code!
          const currentEditorValue = model ? model.getValue() : '';
          if (
            !disk.isBinary &&
            !disk.tooLarge &&
            disk.content === currentEditorValue &&
            !latestTab.conflict
          ) {
            // External disk now matches user's exact buffer
            if (model) {
              savedVersionIdRef.current.set(tabKey, model.getAlternativeVersionId());
            }
            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === tabKey
                  ? {
                      ...t,
                      lastSavedSha256: disk.sha256,
                      savedContent: disk.content,
                      sizeBytes: disk.sizeBytes,
                      mtimeMs: disk.mtimeMs,
                      isDirty: false,
                      diskDeleted: false,
                      conflict: null
                    }
                  : t
              )
            );
            return;
          }

          updateTabsForCage(cageId, (list) =>
            list.map((t) => {
              if (t.tabKey !== tabKey) {
                return t;
              }
              const samePendingSha =
                t.conflict !== null &&
                disk.sha256 !== '' &&
                t.conflict.diskSha256 === disk.sha256;
              return {
                ...t,
                diskDeleted: false,
                conflict: {
                  diskContent: disk.content,
                  diskSha256: disk.sha256,
                  diskMtimeMs: disk.mtimeMs,
                  diskSizeBytes: disk.sizeBytes,
                  diskIsBinary: disk.isBinary,
                  diskTooLarge: disk.tooLarge,
                  detectedAtMs: Date.now(),
                  // Re-alert whenever external disk changes to a brand new version
                  dismissed: samePendingSha ? Boolean(t.conflict?.dismissed) : false
                }
              };
            })
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('does not exist')) {
            return;
          }
          // Re-check rename suppression after async read rejection
          for (const renamingPrefix of inFlightRenamePrefixesRef.current) {
            if (tabKey === renamingPrefix || tabKey.startsWith(`${renamingPrefix}/`)) {
              return;
            }
          }
          // 4. External Deletion: keep tab & unsaved code intact and surface lightweight deleted banner
          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === tabKey
                ? {
                    ...t,
                    diskDeleted: true,
                    conflict: null
                  }
                : t
            )
          );
        }
      };

      const unsub = window.gulugulu.onWorkspaceFsChanged((evt: WorkspaceFsChangedEvent) => {
        const openTabs = tabsByCageRef.current[evt.cageId] ?? [];
        if (openTabs.length === 0) {
          return;
        }
        const isWildcard = evt.affectedDirs.includes('*');
        const candidates = openTabs.filter((tab) => {
          if (tab.mountId !== evt.mountId || tab.contentKind === 'loading') {
            return false;
          }
          if (isWildcard) {
            return true;
          }
          if (evt.changedRelativePaths.includes(tab.relativePath)) {
            return true;
          }
          const tabParent = parentDirOf(tab.relativePath);
          if (evt.affectedDirs.includes(tabParent)) {
            return true;
          }
          return evt.changedRelativePaths.some(
            (p) => tab.relativePath === p || tab.relativePath.startsWith(`${p}/`)
          );
        });

        for (const tab of candidates) {
          void checkTabAgainstDisk(tab);
        }
      });

      return () => {
        unsub();
      };
    }, [
      attachModelContentDirtyListener,
      disposeStaleUriModelIfUnowned,
      triggerFlash,
      updateTabsForCage
    ]);

    const listDirtyDrafts = useCallback((filter?: DirtyDraftFilter): DirtyDraftSummaryItem[] => {
      const mountSet =
        filter?.mountIds && filter.mountIds.length > 0
          ? new Set(filter.mountIds)
          : null;
      const out: DirtyDraftSummaryItem[] = [];
      for (const [cid, list] of Object.entries(tabsByCageRef.current)) {
        if (filter?.cageId && cid !== filter.cageId) {
          continue;
        }
        const cageSnap = cagesRef.current[cid];
        const cageName = cageSnap?.profile.name ?? cid;
        const cageFlag = cageSnap?.profile.flag ?? '🌐';
        for (const tab of list) {
          if (!tab.isDirty || tab.contentKind !== 'text') {
            continue;
          }
          if (mountSet && !mountSet.has(tab.mountId)) {
            continue;
          }
          out.push({
            docId: tab.docId,
            tabKey: tab.tabKey,
            cageId: tab.cageId,
            cageName,
            cageFlag,
            mountId: tab.mountId,
            mountName: tab.mountName,
            relativePath: tab.relativePath,
            guestFullPath: tab.guestFullPath,
            name: tab.name,
            diskDeleted: tab.diskDeleted,
            hasConflict: Boolean(tab.conflict),
            readOnly: tab.readOnly,
            nonUtf8ReadOnly: tab.nonUtf8ReadOnly
          });
        }
      }
      return out;
    }, []);

    const saveDirtyDrafts = useCallback(
      async (filter?: DirtyDraftFilter): Promise<SaveDirtyDraftsResult> => {
        const targets = listDirtyDrafts(filter);
        let savedCount = 0;
        const failedItems: SaveDirtyDraftsResult['failedItems'] = [];

        for (const item of targets) {
          // P0-04: Batch "Save All & Continue" MUST ONLY use `createIfMissing` for `diskDeleted=true` tabs,
          // NEVER `forceOverwrite`, so an externally recreated same-name file returns `EEXIST` conflict!
          const outcome = await saveTabWithOutcome(item.tabKey, {
            createIfMissing: item.diskDeleted
          });
          if (outcome.savedToDisk && outcome.cleanAfterSave) {
            savedCount += 1;
          } else {
            failedItems.push({
              tabKey: item.tabKey,
              cageId: item.cageId,
              relativePath: item.relativePath,
              reason:
                outcome.error ||
                (!outcome.cleanAfterSave
                  ? '保存期间检测到新输入内容，仍存在未保存更改'
                  : '保存未成功')
            });
          }
        }

        // Re-verify zero remaining dirty drafts in the requested scope (e.g. if user typed during save)
        const remainingDirty = listDirtyDrafts(filter);
        for (const rem of remainingDirty) {
          if (!failedItems.some((f) => f.tabKey === rem.tabKey)) {
            failedItems.push({
              tabKey: rem.tabKey,
              cageId: rem.cageId,
              relativePath: rem.relativePath,
              reason: '保存期间检测到新未保存修改'
            });
          }
        }

        return {
          ok: failedItems.length === 0,
          savedCount,
          failedItems
        };
      },
      [listDirtyDrafts, saveTabWithOutcome]
    );

    const discardDirtyDrafts = useCallback(
      (filter?: DirtyDraftFilter): number => {
        const targets = listDirtyDrafts(filter);
        for (const item of targets) {
          closeTabImmediate(item.cageId, item.tabKey);
        }
        return targets.length;
      },
      [closeTabImmediate, listDirtyDrafts]
    );

    // Expose read/interaction diagnostics for `--verify-step-3.3` & `--verify-step-6.2.7` automated verification
    useEffect(() => {
      const toTabDiag = (t: EditorTabState): MonacoTabDiagnostic => {
        const m = modelsRef.current.get(t.tabKey);
        return {
          docId: t.docId,
          tabKey: t.tabKey,
          cageId: t.cageId,
          mountId: t.mountId,
          relativePath: t.relativePath,
          guestFullPath: t.guestFullPath,
          name: t.name,
          languageId: m ? m.getLanguageId() : t.languageId,
          contentKind: t.contentKind,
          readOnly: t.readOnly,
          nonUtf8ReadOnly: t.nonUtf8ReadOnly,
          detectedEncoding: t.detectedEncoding,
          encodingWarning: t.encodingWarning,
          isDirty: t.isDirty,
          diskDeleted: t.diskDeleted,
          hasConflict: Boolean(t.conflict),
          conflictDismissed: Boolean(t.conflict?.dismissed),
          lineCount: m ? m.getLineCount() : 0,
          sizeBytes: t.sizeBytes,
          lastSavedSha256: t.lastSavedSha256,
          value: m ? m.getValue() : ''
        };
      };

      window.__guluMonacoDiagnostics = {
        getActiveDiagnostic: (): MonacoActiveDiagnostic => {
          const ed = editorRef.current;
          const curCid = activeCageIdRef.current;
          const curKey = activeTabKeyRef.current;
          const curTab = (tabsByCageRef.current[curCid] ?? []).find(
            (t) => t.tabKey === curKey
          );
          const model = curKey ? modelsRef.current.get(curKey) ?? null : null;
          const pos = ed?.getPosition();
          const visRanges = ed?.getVisibleRanges() ?? [];
          const findWidgetEl = monacoContainerRef.current?.querySelector(
            '.editor-widget.find-widget'
          ) as HTMLElement | null;
          const findWidgetVisible = Boolean(
            findWidgetEl && findWidgetEl.classList.contains('visible')
          );
          const replaceWidgetVisible = Boolean(
            findWidgetVisible && findWidgetEl?.classList.contains('replaceToggled')
          );

          return {
            mounted: Boolean(ed),
            themeName:
              themeRef.current === 'light'
                ? MONACO_LIGHT_THEME_NAME
                : MONACO_DARK_THEME_NAME,
            activeCageId: curCid,
            activeTabKey: curKey,
            activeDocId: curTab?.docId ?? null,
            activeRelativePath: curTab?.relativePath ?? null,
            languageId: model ? model.getLanguageId() : curTab?.languageId ?? null,
            contentKind: curTab?.contentKind ?? null,
            readOnly: Boolean(curTab?.readOnly),
            nonUtf8ReadOnly: Boolean(curTab?.nonUtf8ReadOnly),
            detectedEncoding: curTab?.detectedEncoding ?? null,
            encodingWarning: curTab?.encodingWarning ?? null,
            lineCount: model ? model.getLineCount() : 0,
            value: model ? model.getValue() : '',
            isDirty: Boolean(curTab?.isDirty),
            diskDeleted: Boolean(curTab?.diskDeleted),
            hasConflict: Boolean(curTab?.conflict),
            conflictDismissed: Boolean(curTab?.conflict?.dismissed),
            cursorLineNumber: pos?.lineNumber ?? 1,
            cursorColumn: pos?.column ?? 1,
            scrollTop: ed ? Math.round(ed.getScrollTop()) : 0,
            visibleStartLine: visRanges[0]?.startLineNumber ?? 0,
            visibleEndLine: visRanges[visRanges.length - 1]?.endLineNumber ?? 0,
            hasEditorTextFocus: Boolean(ed?.hasTextFocus()),
            hasEditorWidgetFocus: Boolean(ed?.hasWidgetFocus()),
            findWidgetVisible,
            replaceWidgetVisible,
            hotReloadCount: hotReloadStatsRef.current.count,
            lastHotReloadAtMs: hotReloadStatsRef.current.lastAtMs,
            spawnedWorkerCount: spawnedMonacoWorkerCount,
            spawnedWorkerLabels: [...spawnedMonacoWorkerLabels]
          };
        },
        listOpenTabs: (cageId?: CageId): MonacoTabDiagnostic[] => {
          const cid = cageId ?? activeCageIdRef.current;
          const list = tabsByCageRef.current[cid] ?? [];
          return list.map(toTabDiag);
        },
        listAllOpenTabs: (): MonacoTabDiagnostic[] => {
          const all: MonacoTabDiagnostic[] = [];
          for (const list of Object.values(tabsByCageRef.current)) {
            for (const t of list) {
              all.push(toTabDiag(t));
            }
          }
          return all;
        },
        listDirtyDrafts: (filter?: DirtyDraftFilter): DirtyDraftSummaryItem[] =>
          listDirtyDrafts(filter),
        getLineContent: (lineNumber: number): string | null => {
          const model = activeTabKeyRef.current
            ? modelsRef.current.get(activeTabKeyRef.current)
            : null;
          if (!model || lineNumber < 1 || lineNumber > model.getLineCount()) {
            return null;
          }
          return model.getLineContent(lineNumber);
        },
        scrollToLine: (lineNumber: number): boolean => {
          const ed = editorRef.current;
          const model = ed?.getModel();
          if (!ed || !model) {
            return false;
          }
          const clamped = Math.max(1, Math.min(model.getLineCount(), lineNumber));
          ed.revealLineInCenter(clamped, monaco.editor.ScrollType.Immediate);
          return true;
        },
        focusAtPosition: (lineNumber: number, column: number): boolean => {
          const ed = editorRef.current;
          const model = ed?.getModel();
          if (!ed || !model) {
            return false;
          }
          void window.gulugulu.focusMainRenderer(true);
          ed.setPosition({ lineNumber, column });
          ed.revealLineInCenter(lineNumber, monaco.editor.ScrollType.Immediate);
          ed.focus();
          return true;
        },
        replaceLineText: (lineNumber: number, newLineText: string): boolean => {
          if (quitLockedRef.current) {
            return false;
          }
          const curKey = activeTabKeyRef.current;
          const curCid = activeCageIdRef.current;
          const curTab = (tabsByCageRef.current[curCid] ?? []).find(
            (t) => t.tabKey === curKey
          );
          if (curTab?.readOnly || curTab?.nonUtf8ReadOnly) {
            return false;
          }
          const ed = editorRef.current;
          const model =
            (curKey ? modelsRef.current.get(curKey) : null) ?? ed?.getModel() ?? null;
          if (
            !ed ||
            !model ||
            model.isDisposed() ||
            lineNumber < 1 ||
            lineNumber > model.getLineCount()
          ) {
            return false;
          }
          if (curKey && ed.getModel() !== model) {
            ed.setModel(model);
            currentBoundTabKeyRef.current = curKey;
          }
          void window.gulugulu.focusMainRenderer(true);
          const maxCol = model.getLineMaxColumn(lineNumber);
          ed.focus();
          ed.executeEdits('gulugulu-verify', [
            {
              range: new monaco.Range(lineNumber, 1, lineNumber, maxCol),
              text: newLineText,
              forceMoveMarkers: true
            }
          ]);
          ed.setPosition({ lineNumber, column: newLineText.length + 1 });
          return true;
        },
        appendTextToTab: (tabKey: string, suffix: string): boolean => {
          if (quitLockedRef.current) {
            return false;
          }
          let foundTab: EditorTabState | undefined;
          for (const list of Object.values(tabsByCageRef.current)) {
            foundTab = list.find((t) => t.tabKey === tabKey);
            if (foundTab) {
              break;
            }
          }
          if (!foundTab || foundTab.readOnly || foundTab.nonUtf8ReadOnly) {
            return false;
          }
          const model = modelsRef.current.get(tabKey);
          if (!model || model.isDisposed()) {
            return false;
          }
          const lastLine = model.getLineCount();
          const lastCol = model.getLineMaxColumn(lastLine);
          model.pushEditOperations(
            [],
            [
              {
                range: new monaco.Range(lastLine, lastCol, lastLine, lastCol),
                text: suffix,
                forceMoveMarkers: true
              }
            ],
            () => null
          );
          return true;
        },
        requestCloseTabByKey: (tabKey: string): boolean => {
          for (const list of Object.values(tabsByCageRef.current)) {
            const found = list.find((t) => t.tabKey === tabKey);
            if (found) {
              requestCloseTab(found);
              return true;
            }
          }
          return false;
        },
        saveActiveTab: (force?: boolean) =>
          saveActiveTabRef.current({ forceOverwrite: Boolean(force) }),
        isQuitLocked: () => quitLockedRef.current,
        triggerFind: () => {
          triggerFind();
          return true;
        },
        triggerReplace: () => {
          triggerReplace();
          return true;
        }
      };

      return () => {
        delete window.__guluMonacoDiagnostics;
      };
    }, [listDirtyDrafts, requestCloseTab, triggerFind, triggerReplace]);

    useImperativeHandle(
      ref,
      () => ({
        openFileTab,
        notifyBeforeRename,
        renameOpenTabs,
        hasEditorFocus,
        focusEditor: pullNativeFocusToMonaco,
        triggerFind,
        triggerReplace,
        saveActiveTab,
        listDirtyDrafts,
        saveDirtyDrafts,
        discardDirtyDrafts,
        setQuitLocked,
        isQuitLocked
      }),
      [
        openFileTab,
        notifyBeforeRename,
        renameOpenTabs,
        hasEditorFocus,
        pullNativeFocusToMonaco,
        triggerFind,
        triggerReplace,
        saveActiveTab,
        listDirtyDrafts,
        saveDirtyDrafts,
        discardDirtyDrafts,
        setQuitLocked,
        isQuitLocked
      ]
    );

    const handlePaneKeyDownCapture = useCallback(
      (e: React.KeyboardEvent<HTMLElement>) => {
        if (!e.metaKey || e.ctrlKey) {
          return;
        }
        const key = e.key.toLowerCase();
        // Cmd+S -> save active Monaco tab
        if (!e.altKey && !e.shiftKey && key === 's') {
          e.preventDefault();
          e.stopPropagation();
          void saveActiveTab();
          return;
        }
        // Alt+Cmd+F -> Monaco native Find & Replace float widget
        if (e.altKey && !e.shiftKey && (key === 'f' || e.code === 'KeyF')) {
          e.preventDefault();
          e.stopPropagation();
          triggerReplace();
          return;
        }
        // Cmd+F -> Monaco native Find float widget (never leaks to browser Find bar)
        if (!e.altKey && !e.shiftKey && key === 'f') {
          e.preventDefault();
          e.stopPropagation();
          triggerFind();
        }
      },
      [saveActiveTab, triggerFind, triggerReplace]
    );

    const pendingCloseTab = useMemo(
      () =>
        pendingCloseTabKey
          ? activeCageTabs.find((t) => t.tabKey === pendingCloseTabKey) ?? null
          : null,
      [activeCageTabs, pendingCloseTabKey]
    );

    const showTextCanvas = Boolean(activeTab && activeTab.contentKind === 'text');
    const visibleFlash =
      statusFlash && statusFlash.cageId === activeCageId ? statusFlash : null;

    return (
      <section
        ref={paneRootRef}
        className="editor-slot-pane monaco-editor-pane"
        style={
          visible
            ? orientation === 'horizontal' && typeof widthPx === 'number' && widthPx > 0
              ? {
                  width: `${widthPx}px`,
                  height: '100%',
                  flex: `0 0 ${widthPx}px`
                }
              : {
                  width: '100%',
                  height: `${heightPx}px`,
                  flex: `0 0 ${heightPx}px`
                }
            : { display: 'none' }
        }
        data-testid="editor-slot-pane"
        data-active-cage-id={activeCageId}
        aria-hidden={!visible}
        onPointerDownCapture={() => {
          if (visibleRef.current) {
            void window.gulugulu.focusMainRenderer(true);
          }
        }}
        onKeyDownCapture={handlePaneKeyDownCapture}
      >
        {/* Top Multi-File Tab Bar + Collapse Button */}
        <div className="slot-pane-header monaco-tabbar-header" data-testid="editor-pane-header">
          <div className="monaco-header-left">
            {activeCageTabs.length === 0 ? (
              <div className="slot-pane-title-group">
                <span className="slot-pane-title">代码编辑器</span>
              </div>
            ) : (
              <div
                className="monaco-tabs-strip"
                role="tablist"
                aria-label="Open Workspace Files"
                data-testid="monaco-tabs-strip"
              >
                {activeCageTabs.map((tab, idx) => {
                  const isActive = tab.tabKey === activeTabKey;
                  const showDisambiguator = duplicateNamesInActiveCage.has(tab.name);
                  const parentRel = parentDirOf(tab.relativePath);
                  const disambiguator = showDisambiguator
                    ? parentRel || tab.mountName
                    : null;

                  return (
                    <div
                      key={tab.tabKey}
                      role="tab"
                      tabIndex={0}
                      aria-selected={isActive}
                      data-testid="monaco-file-tab"
                      data-tab-index={idx}
                      data-rel-path={tab.relativePath}
                      data-dirty={String(tab.isDirty)}
                      data-deleted={String(tab.diskDeleted)}
                      className={`monaco-tab-item ${isActive ? 'active' : ''} ${
                        tab.isDirty ? 'dirty' : ''
                      } ${tab.diskDeleted ? 'deleted' : ''}`}
                      onClick={() => {
                        setActiveKeyForCage(tab.cageId, tab.tabKey);
                        requestAnimationFrame(() => {
                          pullNativeFocusToMonaco();
                        });
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                        }
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          e.stopPropagation();
                          requestCloseTab(tab);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setActiveKeyForCage(tab.cageId, tab.tabKey);
                        }
                      }}
                      title={`${tab.guestFullPath}${tab.isDirty ? ' (未保存修改)' : ''}${
                        tab.diskDeleted ? ' (已从磁盘删除)' : ''
                      }`}
                    >
                      <span className="monaco-tab-lang-badge mono-text">
                        {tab.languageBadge}
                      </span>
                      <span className="monaco-tab-filename mono-text">{tab.name}</span>
                      {disambiguator && (
                        <span className="monaco-tab-subpath mono-text">
                          {disambiguator}
                        </span>
                      )}
                      {tab.diskDeleted && (
                        <span className="monaco-tab-deleted-tag">已删</span>
                      )}
                      {tab.isDirty && (
                        <span
                          className="monaco-tab-dirty-dot"
                          data-testid="monaco-tab-dirty-dot"
                          title="有未保存修改 (⌘S 保存)"
                        />
                      )}
                      <button
                        type="button"
                        data-testid="monaco-tab-close-btn"
                        className="monaco-tab-close-btn"
                        aria-label={`关闭 ${tab.name}`}
                        title="关闭标签页（中键也可关闭）"
                        onClick={(e) => {
                          e.stopPropagation();
                          requestCloseTab(tab);
                        }}
                      >
                        <IconCross size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Active File Path Breadcrumb & Quick Finder Reveal */}
        {activeTab && (
          <div className="monaco-breadcrumb-bar mono-text" data-testid="monaco-breadcrumb-bar">
            <div className="monaco-breadcrumb-left">
              <span
                className="monaco-breadcrumb-guest"
                data-testid="editor-selected-guest-path"
                title={activeTab.guestFullPath}
              >
                {activeTab.guestFullPath}
              </span>
              <span className="monaco-breadcrumb-sep">·</span>
              <code
                className="monaco-breadcrumb-rel"
                data-testid="editor-selected-relative-path"
              >
                {activeTab.relativePath}
              </code>
              {(activeTab.readOnly || activeTab.nonUtf8ReadOnly) && (
                <span className="filetree-ro-quiet mono-text">
                  {activeTab.nonUtf8ReadOnly
                    ? `${activeTab.detectedEncoding} 只读保护`
                    : '只读'}
                </span>
              )}
            </div>

            <div className="monaco-breadcrumb-right">
              <button
                type="button"
                data-testid="editor-selected-reveal-btn"
                className="monaco-mini-link-btn"
                onClick={() =>
                  void window.gulugulu.workspaceRevealInFinder({
                    cageId: activeTab.cageId,
                    mountId: activeTab.mountId,
                    relativePath: activeTab.relativePath
                  })
                }
                title="在 macOS Finder 中定位此文件"
              >
                <span className="gc-with-icon">
                  <IconExternal size={11} />
                  <span>Finder</span>
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Non-UTF-8 Lossless Encoding Read-Only Protection Banner */}
        {activeTab && activeTab.nonUtf8ReadOnly && activeTab.contentKind === 'text' && (
          <div
            className="monaco-inline-banner warn"
            data-testid="monaco-encoding-banner"
          >
            <span className="monaco-banner-text">
              <IconLock size={12} className="gc-tone-warn" />{' '}
              {activeTab.encodingWarning ||
                `检测到非 UTF-8 编码（${activeTab.detectedEncoding}），已进入只读编码保护模式，防止写回破坏原文件字节。`}
            </span>
          </div>
        )}

        {/* Inline Unsaved-Close Confirmation Bar (Non-blocking, zero modal dialog) */}
        {pendingCloseTab && (
          <div
            className="monaco-inline-banner warn"
            data-testid="monaco-close-confirm-bar"
          >
            <span className="monaco-banner-text">
              <IconFileText size={12.5} className="gc-tone-warn" />{' '}
              <code className="mono-text">{pendingCloseTab.name}</code>{' '}
              {pendingCloseTab.diskDeleted
                ? '已从磁盘删除且含未保存草稿，关闭前是否恢复写入磁盘？'
                : '有未保存更改，关闭前是否保存？'}
            </span>
            <div className="monaco-banner-actions">
              {!pendingCloseTab.readOnly && !pendingCloseTab.nonUtf8ReadOnly && (
                <button
                  type="button"
                  data-testid="monaco-close-save-btn"
                  className="monaco-banner-btn primary"
                  disabled={pendingCloseTab.isSaving}
                  onClick={() => {
                    void (async () => {
                      const targetKey = pendingCloseTab.tabKey;
                      const targetCageId = pendingCloseTab.cageId;
                      const outcome = await saveTabWithOutcome(targetKey, {
                        createIfMissing: pendingCloseTab.diskDeleted
                      });
                      if (outcome.savedToDisk && outcome.cleanAfterSave) {
                        closeTabImmediate(targetCageId, targetKey);
                      } else {
                        // Never close tab if save failed OR user typed new lines while async write was in-flight!
                        setPendingCloseTabKey(null);
                      }
                    })();
                  }}
                >
                  {pendingCloseTab.diskDeleted ? '恢复写入磁盘并关闭' : '保存并关闭'}
                </button>
              )}
              <button
                type="button"
                data-testid="monaco-close-discard-btn"
                className="monaco-banner-btn danger"
                onClick={() =>
                  closeTabImmediate(pendingCloseTab.cageId, pendingCloseTab.tabKey)
                }
              >
                {pendingCloseTab.diskDeleted ? '放弃修改并关闭' : '不保存直接关闭'}
              </button>
              <button
                type="button"
                data-testid="monaco-close-cancel-btn"
                className="monaco-banner-btn"
                onClick={() => setPendingCloseTabKey(null)}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* External Modification Conflict Protection Banner (`isDirty` + Disk Modified by agy) */}
        {activeTab && activeTab.conflict && !activeTab.conflict.dismissed && (
          <div
            className="monaco-inline-banner conflict"
            data-testid="monaco-conflict-banner"
          >
            <span className="monaco-banner-text">
              <IconAlertTriangle size={13} className="gc-tone-warn" /> 此文件已被外部修改（如笼内 <code>agy</code>），当前编辑器有未保存更改
            </span>
            <div className="monaco-banner-actions">
              <button
                type="button"
                data-testid="monaco-conflict-load-disk-btn"
                className="monaco-banner-btn"
                onClick={() => void loadDiskLatestIntoTab(activeTab)}
              >
                载入磁盘最新版
              </button>
              {!activeTab.readOnly && !activeTab.nonUtf8ReadOnly && (
                <button
                  type="button"
                  data-testid="monaco-conflict-overwrite-btn"
                  className="monaco-banner-btn primary"
                  disabled={activeTab.isSaving}
                  onClick={() =>
                    void saveTabByKey(activeTab.tabKey, { forceOverwrite: true })
                  }
                >
                  覆盖保存我的版本
                </button>
              )}
              <button
                type="button"
                data-testid="monaco-conflict-ignore-btn"
                className="monaco-banner-btn subtle"
                onClick={() =>
                  updateTabsForCage(activeTab.cageId, (list) =>
                    list.map((t) =>
                      t.tabKey === activeTab.tabKey && t.conflict
                        ? { ...t, conflict: { ...t.conflict, dismissed: true } }
                        : t
                    )
                  )
                }
              >
                忽略
              </button>
            </div>
          </div>
        )}

        {/* External Deletion Protection Banner */}
        {activeTab && activeTab.diskDeleted && (
          <div
            className="monaco-inline-banner deleted"
            data-testid="monaco-deleted-banner"
          >
            <span className="monaco-banner-text">
              <IconTrash size={12.5} className="gc-tone-danger" /> 文件已从磁盘删除（编辑器中仍保留当前{activeTab.isDirty ? '未保存草稿' : '内容'}）
            </span>
            <div className="monaco-banner-actions">
              {!activeTab.readOnly &&
                !activeTab.nonUtf8ReadOnly &&
                activeTab.contentKind === 'text' && (
                  <button
                    type="button"
                    data-testid="monaco-deleted-resave-btn"
                    className="monaco-banner-btn primary"
                    disabled={activeTab.isSaving}
                    onClick={() =>
                      void saveTabByKey(activeTab.tabKey, { createIfMissing: true })
                    }
                  >
                    重新保存到磁盘
                  </button>
                )}
              <button
                type="button"
                data-testid="monaco-deleted-close-btn"
                className="monaco-banner-btn danger"
                onClick={() => requestCloseTab(activeTab)}
              >
                关闭标签页
              </button>
            </div>
          </div>
        )}

        {/* Write / Read Error Alert */}
        {activeTab && activeTab.errorMessage && activeTab.contentKind === 'text' && (
          <div className="monaco-inline-banner deleted" data-testid="monaco-error-banner">
            <span className="monaco-banner-text">
              <IconXCircle size={13} className="gc-tone-danger" /> {activeTab.errorMessage}
            </span>
            <div className="monaco-banner-actions">
              <button
                type="button"
                className="monaco-banner-btn"
                onClick={() =>
                  updateTabsForCage(activeTab.cageId, (list) =>
                    list.map((t) =>
                      t.tabKey === activeTab.tabKey ? { ...t, errorMessage: null } : t
                    )
                  )
                }
              >
                关闭提示
              </button>
            </div>
          </div>
        )}

        {/* Main Editor Stage: Persistent Monaco DOM Host + Empty / Binary / Oversized Overlays */}
        <div className="monaco-stage-body" data-testid="editor-slot-body">
          <div
            ref={monacoContainerRef}
            className="monaco-canvas-host"
            data-testid="monaco-canvas-host"
            style={{
              visibility: showTextCanvas ? 'visible' : 'hidden',
              pointerEvents: showTextCanvas ? 'auto' : 'none'
            }}
          />

          {!activeTab && (
            <div className="monaco-overlay-stage" data-testid="monaco-empty-state">
              <div className="editor-quiet-empty">
                <div className="editor-quiet-title">
                  {activeCage && activeCage.profile.workspaceMounts[0]
                    ? `/workspace/${activeCage.profile.workspaceMounts[0].name}`
                    : '代码编辑器就绪'}
                </div>
                <p className="editor-quiet-desc">
                  从左侧文件树选择文件打开 · <code>⌘S</code> 保存 · <code>⌘F</code> 搜索 · 协同{' '}
                  <code>agy</code> 自动热重载
                </p>
              </div>
            </div>
          )}

          {activeTab && activeTab.contentKind === 'loading' && (
            <div className="monaco-overlay-stage" data-testid="monaco-loading-state">
              <div className="editor-quiet-empty">
                <span className="mono-text">正在读取 {activeTab.guestFullPath}…</span>
              </div>
            </div>
          )}

          {activeTab && activeTab.contentKind === 'binary' && (
            <div className="monaco-overlay-stage" data-testid="monaco-binary-guard">
              <div className="editor-quiet-empty">
                <div className="editor-quiet-title">
                  二进制文件保护 ({formatFileSizeShort(activeTab.sizeBytes)})
                </div>
                <p className="editor-quiet-desc">
                  检测到 <code>{activeTab.name}</code> 含二进制字节（NUL <code>0x00</code>），已拦截文本编辑以防文件损坏。
                </p>
              </div>
            </div>
          )}

          {activeTab && activeTab.contentKind === 'too-large' && (
            <div className="monaco-overlay-stage" data-testid="monaco-too-large-guard">
              <div className="editor-quiet-empty">
                <div className="editor-quiet-title">
                  超大文件保护 ({formatFileSizeShort(activeTab.sizeBytes)})
                </div>
                <p className="editor-quiet-desc">
                  <code>{activeTab.name}</code> 超过内置编辑器{' '}
                  {formatFileSizeShort(MAX_WORKSPACE_READ_FILE_BYTES)} 上限，请在下方终端中用流式命令查看。
                </p>
              </div>
            </div>
          )}

          {activeTab && activeTab.contentKind === 'error' && (
            <div className="monaco-overlay-stage" data-testid="monaco-error-state">
              <div className="editor-quiet-empty">
                <div className="editor-quiet-title">读取文件失败</div>
                <p className="editor-quiet-desc">
                  无法打开 <code>{activeTab.guestFullPath}</code>：{activeTab.errorMessage ?? '未知错误'}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Minimalist Bottom Editor Status Bar */}
        {activeTab && (
          <div className="monaco-statusbar mono-text" data-testid="monaco-statusbar">
            <div className="monaco-statusbar-left">
              {activeTab.contentKind === 'text' && (
                <span data-testid="monaco-cursor-pos">
                  Ln {cursorPos.lineNumber}, Col {cursorPos.column}
                </span>
              )}
              <span data-testid="monaco-language-label">{activeTab.languageLabel}</span>
              {activeTab.contentKind === 'text' && (
                <span data-testid="monaco-encoding-label">
                  {activeTab.nonUtf8ReadOnly
                    ? `${activeTab.detectedEncoding} · 只读保护`
                    : activeTab.detectedEncoding || 'UTF-8'}
                </span>
              )}
              <span data-testid="editor-selected-file-meta">
                {formatFileSizeShort(activeTab.sizeBytes)}
              </span>
              {visibleFlash && (
                <span
                  className={`monaco-flash-pill ${visibleFlash.kind}`}
                  data-testid={
                    visibleFlash.kind === 'hot-reload'
                      ? 'monaco-hot-reload-toast'
                      : 'monaco-save-toast'
                  }
                >
                  {visibleFlash.text}
                </span>
              )}
            </div>

            <div className="monaco-statusbar-right">
              <span
                className={`monaco-dirty-status ${activeTab.isDirty ? 'dirty' : 'clean'}`}
                data-testid="monaco-save-status"
              >
                {activeTab.isSaving
                  ? '保存中…'
                  : activeTab.nonUtf8ReadOnly
                    ? '编码只读保护'
                    : activeTab.diskDeleted
                      ? '磁盘已删除'
                      : activeTab.conflict && !activeTab.conflict.dismissed
                        ? '外部修改冲突'
                        : activeTab.isDirty
                          ? '● 未保存'
                          : '已同步'}
              </span>
              {activeTab.contentKind === 'text' &&
                !activeTab.readOnly &&
                !activeTab.nonUtf8ReadOnly && (
                  <button
                    type="button"
                    data-testid="monaco-save-btn"
                    className={`monaco-save-btn ${
                      activeTab.isDirty || activeTab.diskDeleted ? 'active' : ''
                    }`}
                    disabled={
                      activeTab.isSaving || (!activeTab.isDirty && !activeTab.diskDeleted)
                    }
                    onClick={() =>
                      void saveTabByKey(activeTab.tabKey, {
                        createIfMissing: activeTab.diskDeleted
                      })
                    }
                    title="保存当前文件到宿主机授权目录并同步至笼内 /workspace (⌘S)"
                  >
                    保存 ⌘S
                  </button>
                )}
            </div>
          </div>
        )}
      </section>
    );
  }
);
