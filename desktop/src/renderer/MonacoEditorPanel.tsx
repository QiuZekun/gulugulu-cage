import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker&inline';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker&inline';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker&inline';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker&inline';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker&inline';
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
      'editor.background': '#090b10',
      'editorGutter.background': '#090b10',
      'editor.lineHighlightBackground': '#111622',
      'editor.selectionBackground': '#6366f14d',
      'editor.inactiveSelectionBackground': '#6366f126',
      'editorLineNumber.foreground': '#526079',
      'editorLineNumber.activeForeground': '#c7d2fe',
      'editorCursor.foreground': '#818cf8',
      'editorWidget.background': '#0e131d',
      'editorWidget.border': '#293246',
      'input.background': '#07090e',
      'input.border': '#293246'
    }
  });

  monaco.editor.defineTheme(MONACO_LIGHT_THEME_NAME, {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#ffffff',
      'editorGutter.background': '#f8fafc',
      'editor.lineHighlightBackground': '#f1f5f9',
      'editor.selectionBackground': '#4f46e533',
      'editor.inactiveSelectionBackground': '#4f46e51a',
      'editorLineNumber.foreground': '#94a3b8',
      'editorLineNumber.activeForeground': '#334155',
      'editorCursor.foreground': '#4f46e5',
      'editorWidget.background': '#ffffff',
      'editorWidget.border': '#cbd5e1',
      'input.background': '#f8fafc',
      'input.border': '#cbd5e1'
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
  tabKey: string;
  cageId: CageId;
  mountId: string;
  mountName: string;
  guestMountPath: string;
  relativePath: string;
  guestFullPath: string;
  name: string;
  readOnly: boolean;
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
  tabKey: string;
  cageId: CageId;
  mountId: string;
  relativePath: string;
  guestFullPath: string;
  name: string;
  languageId: string;
  contentKind: EditorTabContentKind;
  isDirty: boolean;
  diskDeleted: boolean;
  hasConflict: boolean;
  conflictDismissed: boolean;
  lineCount: number;
  sizeBytes: number;
  lastSavedSha256: string;
}

export interface MonacoActiveDiagnostic {
  mounted: boolean;
  themeName: string;
  activeCageId: CageId;
  activeTabKey: string;
  activeRelativePath: string | null;
  languageId: string | null;
  contentKind: EditorTabContentKind | null;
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

declare global {
  interface Window {
    __guluMonacoDiagnostics?: {
      getActiveDiagnostic: () => MonacoActiveDiagnostic;
      listOpenTabs: (cageId?: CageId) => MonacoTabDiagnostic[];
      getLineContent: (lineNumber: number) => string | null;
      scrollToLine: (lineNumber: number) => boolean;
      focusAtPosition: (lineNumber: number, column: number) => boolean;
      replaceLineText: (lineNumber: number, newLineText: string) => boolean;
      saveActiveTab: (force?: boolean) => Promise<boolean>;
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
  saveActiveTab: (options?: { force?: boolean }) => Promise<boolean>;
}

export interface MonacoEditorPanelProps {
  visible: boolean;
  codeWorkspaceVisible: boolean;
  heightPx: number;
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

function makeModelUri(cageId: CageId, mountId: string, relativePath: string): monaco.Uri {
  const cleanRel = relativePath.replace(/^\/+/, '');
  return monaco.Uri.from({
    scheme: 'inmemory',
    authority: `${encodeURIComponent(cageId)}.${encodeURIComponent(mountId)}`,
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
    const modelSubsRef = useRef<Map<string, monaco.IDisposable>>(new Map());
    const viewStatesRef = useRef<Map<string, monaco.editor.ICodeEditorViewState | null>>(
      new Map()
    );
    const savedVersionIdRef = useRef<Map<string, number>>(new Map());
    const programmaticEditTabsRef = useRef<Set<string>>(new Set());
    const inFlightSavesRef = useRef<Map<string, { content: string }>>(new Map());
    const inFlightRenamePrefixesRef = useRef<Set<string>>(new Set());
    const openSeqByTabRef = useRef<Map<string, number>>(new Map());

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
        setTabsByCage((prevMap) => {
          const prevList = prevMap[cageId] ?? [];
          const nextList = updater(prevList);
          if (nextList === prevList) {
            return prevMap;
          }
          const nextMap = { ...prevMap, [cageId]: nextList };
          tabsByCageRef.current = nextMap;
          return nextMap;
        });
      },
      []
    );

    const setActiveKeyForCage = useCallback((cageId: CageId, nextTabKey: string) => {
      setActiveTabKeyByCage((prev) => {
        if (prev[cageId] === nextTabKey) {
          return prev;
        }
        const next = { ...prev, [cageId]: nextTabKey };
        activeTabKeyByCageRef.current = next;
        return next;
      });
    }, []);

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

    const saveTabByKey = useCallback(
      async (tabKey: string, options?: { force?: boolean }): Promise<boolean> => {
        if (!tabKey) {
          return false;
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
        if (
          !targetTab ||
          targetTab.contentKind !== 'text' ||
          !model ||
          targetTab.readOnly ||
          targetTab.isSaving
        ) {
          return false;
        }

        const forceWrite = Boolean(options?.force);
        // Clean tab with no external deletion or conflict: Cmd+S is a silent zero-side-effect no-op
        if (!forceWrite && !targetTab.isDirty && !targetTab.diskDeleted && !targetTab.conflict) {
          return true;
        }

        const contentToSave = model.getValue();
        const versionAtStart = model.getAlternativeVersionId();
        const cageId = targetTab.cageId;

        inFlightSavesRef.current.set(tabKey, { content: contentToSave });
        updateTabsForCage(cageId, (list) =>
          list.map((t) => (t.tabKey === tabKey ? { ...t, isSaving: true, errorMessage: null } : t))
        );

        try {
          const res = await window.gulugulu.workspaceWriteFile({
            cageId: targetTab.cageId,
            mountId: targetTab.mountId,
            relativePath: targetTab.relativePath,
            content: contentToSave,
            expectedSha256: forceWrite
              ? undefined
              : targetTab.lastSavedSha256 || undefined,
            force: forceWrite
          });

          if (!res.ok && res.conflict) {
            inFlightSavesRef.current.delete(tabKey);
            if (res.diskDeleted) {
              updateTabsForCage(cageId, (list) =>
                list.map((t) =>
                  t.tabKey === tabKey
                    ? { ...t, isSaving: false, diskDeleted: true, conflict: null }
                    : t
                )
              );
            } else {
              updateTabsForCage(cageId, (list) =>
                list.map((t) =>
                  t.tabKey === tabKey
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
            }
            return false;
          }

          if (!res.ok) {
            inFlightSavesRef.current.delete(tabKey);
            return false;
          }

          const curModel = modelsRef.current.get(tabKey);
          const stillDirty = Boolean(
            curModel &&
              curModel.getAlternativeVersionId() !== versionAtStart &&
              curModel.getValue() !== contentToSave
          );
          if (!stillDirty) {
            savedVersionIdRef.current.set(tabKey, versionAtStart);
          }

          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === tabKey
                ? {
                    ...t,
                    lastSavedSha256: res.sha256,
                    savedContent: contentToSave,
                    mtimeMs: res.mtimeMs,
                    sizeBytes: res.sizeBytes,
                    isDirty: stillDirty,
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
          triggerFlash('saved', '✓ 已保存', cageId);
          return true;
        } catch (err) {
          inFlightSavesRef.current.delete(tabKey);
          const msg = err instanceof Error ? err.message : String(err);
          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === tabKey ? { ...t, isSaving: false, errorMessage: msg } : t
            )
          );
          return false;
        }
      },
      [triggerFlash, updateTabsForCage]
    );

    const saveActiveTab = useCallback(
      async (options?: { force?: boolean }): Promise<boolean> => {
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
            const uri = makeModelUri(cageId, mountId, relativePath);
            monaco.editor.getModel(uri)?.dispose();
            model = monaco.editor.createModel(disk.content, tab.languageId, uri);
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

        const initialTab: EditorTabState = {
          tabKey,
          cageId,
          mountId,
          mountName: file.mountName,
          guestMountPath: file.guestMountPath,
          relativePath,
          guestFullPath: file.guestFullPath,
          name: file.name,
          readOnly: file.readOnly,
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
            (t) => t.tabKey === tabKey
          );
          if (!stillOpen) {
            return;
          }

          if (readRes.tooLarge) {
            updateTabsForCage(cageId, (list) =>
              list.map((t) =>
                t.tabKey === tabKey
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
                t.tabKey === tabKey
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

          const uri = makeModelUri(cageId, mountId, relativePath);
          const staleModel = monaco.editor.getModel(uri);
          if (staleModel) {
            staleModel.dispose();
          }
          const model = monaco.editor.createModel(readRes.content, lang.languageId, uri);
          modelsRef.current.set(tabKey, model);
          savedVersionIdRef.current.set(tabKey, model.getAlternativeVersionId());
          attachModelContentDirtyListener(tabKey, cageId, model);

          updateTabsForCage(cageId, (list) =>
            list.map((t) =>
              t.tabKey === tabKey
                ? {
                    ...t,
                    contentKind: 'text',
                    sizeBytes: readRes.sizeBytes,
                    mtimeMs: readRes.mtimeMs,
                    lastSavedSha256: readRes.sha256,
                    savedContent: readRes.content,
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
              t.tabKey === tabKey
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
        if (!forceDiscard && tab.isDirty && !tab.diskDeleted && tab.contentKind === 'text') {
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
            if (ed && currentBoundTabKeyRef.current === oldTabKey) {
              viewStatesRef.current.set(nextTabKey, ed.saveViewState());
              currentBoundTabKeyRef.current = nextTabKey;
            } else if (viewStatesRef.current.has(oldTabKey)) {
              viewStatesRef.current.set(
                nextTabKey,
                viewStatesRef.current.get(oldTabKey) ?? null
              );
            }
            viewStatesRef.current.delete(oldTabKey);

            const savedVer = savedVersionIdRef.current.get(oldTabKey);
            if (savedVer !== undefined) {
              savedVersionIdRef.current.set(nextTabKey, savedVer);
              savedVersionIdRef.current.delete(oldTabKey);
            }

            const oldSub = modelSubsRef.current.get(oldTabKey);
            if (oldSub) {
              modelSubsRef.current.delete(oldTabKey);
              oldSub.dispose();
            }

            const model = modelsRef.current.get(oldTabKey);
            if (model) {
              modelsRef.current.delete(oldTabKey);
              modelsRef.current.set(nextTabKey, model);
              if (nextLang.languageId !== tab.languageId) {
                monaco.editor.setModelLanguage(model, nextLang.languageId);
              }
              attachModelContentDirtyListener(nextTabKey, cageId, model);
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
      [attachModelContentDirtyListener, setActiveKeyForCage, updateTabsForCage]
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

      ed.updateOptions({ readOnly: activeTab.readOnly });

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
      activeTabKey,
      visible,
      codeWorkspaceVisible
    ]);

    // Re-layout when editor slot visibility or height changes
    useEffect(() => {
      if (!visible || !codeWorkspaceVisible) {
        return;
      }
      const raf = requestAnimationFrame(() => {
        const ed = editorRef.current;
        const container = monacoContainerRef.current;
        if (ed && container && container.clientWidth > 10 && container.clientHeight > 10) {
          ed.layout({ width: container.clientWidth, height: container.clientHeight });
        }
      });
      return () => cancelAnimationFrame(raf);
    }, [visible, codeWorkspaceVisible, heightPx, fileTreeVisible]);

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
              const uri = makeModelUri(cageId, mountId, relativePath);
              monaco.editor.getModel(uri)?.dispose();
              const freshModel = monaco.editor.createModel(
                disk.content,
                latestTab.languageId,
                uri
              );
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
    }, [attachModelContentDirtyListener, triggerFlash, updateTabsForCage]);

    // Expose read/interaction diagnostics for `--verify-step-3.3` automated verification
    useEffect(() => {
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
            activeRelativePath: curTab?.relativePath ?? null,
            languageId: model ? model.getLanguageId() : curTab?.languageId ?? null,
            contentKind: curTab?.contentKind ?? null,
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
          return list.map((t) => {
            const m = modelsRef.current.get(t.tabKey);
            return {
              tabKey: t.tabKey,
              cageId: t.cageId,
              mountId: t.mountId,
              relativePath: t.relativePath,
              guestFullPath: t.guestFullPath,
              name: t.name,
              languageId: m ? m.getLanguageId() : t.languageId,
              contentKind: t.contentKind,
              isDirty: t.isDirty,
              diskDeleted: t.diskDeleted,
              hasConflict: Boolean(t.conflict),
              conflictDismissed: Boolean(t.conflict?.dismissed),
              lineCount: m ? m.getLineCount() : 0,
              sizeBytes: t.sizeBytes,
              lastSavedSha256: t.lastSavedSha256
            };
          });
        },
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
          const ed = editorRef.current;
          const model = ed?.getModel();
          if (!ed || !model || lineNumber < 1 || lineNumber > model.getLineCount()) {
            return false;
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
        saveActiveTab: (force?: boolean) =>
          saveActiveTabRef.current({ force: Boolean(force) }),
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
    }, [triggerFind, triggerReplace]);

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
        saveActiveTab
      }),
      [
        openFileTab,
        notifyBeforeRename,
        renameOpenTabs,
        hasEditorFocus,
        pullNativeFocusToMonaco,
        triggerFind,
        triggerReplace,
        saveActiveTab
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
            ? {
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
            {!fileTreeVisible && (
              <button
                type="button"
                data-testid="editor-expand-filetree-btn"
                className="icon-ghost-btn small"
                onClick={onExpandFileTree}
                title="展开左侧项目文件树面板"
              >
                ⇥
              </button>
            )}

            {activeCageTabs.length === 0 ? (
              <div className="slot-pane-title-group">
                <span className="slot-pane-title">📝 代码编辑器</span>
                <span className="editor-slot-badge mono-text">Monaco Editor</span>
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
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="slot-pane-actions">
            <button
              type="button"
              data-testid="collapse-editor-btn"
              className="editor-collapse-btn"
              onClick={onCollapseEditor}
              title="一键收起编辑器容器位（保留所有打开标签与未保存修改），让下方 xterm.js 终端独占 100% 纵高畅跑 agy"
            >
              <span>收起编辑器</span>
              <span>▾</span>
            </button>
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
              <span className={`filetree-rw-tag ${activeTab.readOnly ? 'ro' : 'rw'}`}>
                {activeTab.readOnly ? 'RO' : 'RW'}
              </span>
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
                ↗ Finder
              </button>
            </div>
          </div>
        )}

        {/* Inline Unsaved-Close Confirmation Bar (Non-blocking, zero modal dialog) */}
        {pendingCloseTab && (
          <div
            className="monaco-inline-banner warn"
            data-testid="monaco-close-confirm-bar"
          >
            <span className="monaco-banner-text">
              📄 <code className="mono-text">{pendingCloseTab.name}</code>{' '}
              有未保存更改，关闭前是否保存？
            </span>
            <div className="monaco-banner-actions">
              {!pendingCloseTab.readOnly && (
                <button
                  type="button"
                  data-testid="monaco-close-save-btn"
                  className="monaco-banner-btn primary"
                  disabled={pendingCloseTab.isSaving}
                  onClick={() => {
                    void (async () => {
                      const ok = await saveTabByKey(pendingCloseTab.tabKey);
                      if (ok) {
                        closeTabImmediate(pendingCloseTab.cageId, pendingCloseTab.tabKey);
                      } else {
                        setPendingCloseTabKey(null);
                      }
                    })();
                  }}
                >
                  保存并关闭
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
                不保存直接关闭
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
              ⚠️ 此文件已被外部修改（如笼内 <code>agy</code>），当前编辑器有未保存更改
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
              {!activeTab.readOnly && (
                <button
                  type="button"
                  data-testid="monaco-conflict-overwrite-btn"
                  className="monaco-banner-btn primary"
                  disabled={activeTab.isSaving}
                  onClick={() => void saveTabByKey(activeTab.tabKey, { force: true })}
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
              🗑️ 文件已从磁盘删除（编辑器中仍保留当前内容）
            </span>
            <div className="monaco-banner-actions">
              {!activeTab.readOnly && activeTab.contentKind === 'text' && (
                <button
                  type="button"
                  data-testid="monaco-deleted-resave-btn"
                  className="monaco-banner-btn primary"
                  disabled={activeTab.isSaving}
                  onClick={() => void saveTabByKey(activeTab.tabKey, { force: true })}
                >
                  重新保存到磁盘
                </button>
              )}
              <button
                type="button"
                data-testid="monaco-deleted-close-btn"
                className="monaco-banner-btn danger"
                onClick={() => closeTabImmediate(activeTab.cageId, activeTab.tabKey)}
              >
                关闭标签页
              </button>
            </div>
          </div>
        )}

        {/* Write / Read Error Alert */}
        {activeTab && activeTab.errorMessage && activeTab.contentKind === 'text' && (
          <div className="monaco-inline-banner deleted" data-testid="monaco-error-banner">
            <span className="monaco-banner-text">❌ {activeTab.errorMessage}</span>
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
              <div className="editor-placeholder-card">
                <div className="editor-placeholder-top">
                  <span className="editor-placeholder-pill mono-text">
                    Monaco Editor · 100% Local Offline
                  </span>
                  {activeCage && activeCage.profile.workspaceMounts[0] && (
                    <span className="editor-workspace-tag mono-text">
                      📂 /workspace/{activeCage.profile.workspaceMounts[0].name}
                    </span>
                  )}
                </div>
                <p className="editor-placeholder-desc">
                  点击左侧项目文件树打开代码文件：支持多标签编辑、<code>⌘S</code> 保存、{' '}
                  <code>⌘F</code> / <code>⌥⌘F</code> 搜索替换，以及笼内 <code>agy</code>{' '}
                  改码自动热重载与未保存冲突保护。
                </p>
              </div>
            </div>
          )}

          {activeTab && activeTab.contentKind === 'loading' && (
            <div className="monaco-overlay-stage" data-testid="monaco-loading-state">
              <div className="editor-placeholder-card">
                <span className="mono-text">正在读取 {activeTab.guestFullPath}…</span>
              </div>
            </div>
          )}

          {activeTab && activeTab.contentKind === 'binary' && (
            <div className="monaco-overlay-stage" data-testid="monaco-binary-guard">
              <div className="editor-placeholder-card">
                <div className="editor-placeholder-top">
                  <span className="editor-placeholder-pill mono-text">
                    二进制文件保护 · 不可作为文本编辑
                  </span>
                  <span className="editor-workspace-tag mono-text">
                    {formatFileSizeShort(activeTab.sizeBytes)}
                  </span>
                </div>
                <p className="editor-placeholder-desc">
                  检测到 <code>{activeTab.name}</code> 包含二进制字节（NUL{' '}
                  <code>0x00</code>），已安全拦截避免 UTF-8 乱码损坏文件。
                </p>
              </div>
            </div>
          )}

          {activeTab && activeTab.contentKind === 'too-large' && (
            <div className="monaco-overlay-stage" data-testid="monaco-too-large-guard">
              <div className="editor-placeholder-card">
                <div className="editor-placeholder-top">
                  <span className="editor-placeholder-pill mono-text">
                    超大文件保护 · 超过 {formatFileSizeShort(MAX_WORKSPACE_READ_FILE_BYTES)}
                  </span>
                  <span className="editor-workspace-tag mono-text">
                    {formatFileSizeShort(activeTab.sizeBytes)}
                  </span>
                </div>
                <p className="editor-placeholder-desc">
                  <code>{activeTab.name}</code> 体积为{' '}
                  <strong>{formatFileSizeShort(activeTab.sizeBytes)}</strong>，超过内置编辑器
                  5 MB 安全上限，建议在下方隔离终端中使用流式工具查看。
                </p>
              </div>
            </div>
          )}

          {activeTab && activeTab.contentKind === 'error' && (
            <div className="monaco-overlay-stage" data-testid="monaco-error-state">
              <div className="editor-placeholder-card">
                <div className="editor-placeholder-top">
                  <span className="editor-placeholder-pill mono-text">读取失败</span>
                </div>
                <p className="editor-placeholder-desc">
                  无法打开 <code>{activeTab.guestFullPath}</code>：
                  {activeTab.errorMessage ?? '未知错误'}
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
                  : activeTab.diskDeleted
                    ? '磁盘已删除'
                    : activeTab.conflict && !activeTab.conflict.dismissed
                      ? '外部修改冲突'
                      : activeTab.isDirty
                        ? '● 未保存'
                        : '已同步'}
              </span>
              {activeTab.contentKind === 'text' && !activeTab.readOnly && (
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
                      force: activeTab.diskDeleted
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
