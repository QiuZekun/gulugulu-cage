import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { stripLeadingFlagEmoji } from './ProxyNodePoolPanel';
import type {
  CageId,
  CageProfileDTO,
  CageStateSnapshot,
  WorkspaceFsChangedEvent,
  WorkspaceFsEntry,
  WorkspaceFsEntryKind,
  WorkspaceMount,
  WorkspaceSelectedFile,
  WorkspaceTreeContextAction
} from '../shared/types';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCross,
  IconEdit,
  IconExternal,
  IconFile,
  IconFilePlus,
  IconFolder,
  IconFolderPlus,
  IconLink,
  IconPlus,
  IconRefresh
} from './Icons';

export interface WorkspaceFileTreePanelProps {
  widthPx: number;
  activeCage: CageStateSnapshot | null;
  mountingDirQuick: boolean;
  selectedFile: WorkspaceSelectedFile | null;
  onSelectFile: (file: WorkspaceSelectedFile | null) => void;
  onOpenFile?: (file: WorkspaceSelectedFile) => void;
  onBeforeRenameEntry?: (
    cageId: CageId,
    mountId: string,
    oldRelativePath: string
  ) => void;
  onEntryRenamed?: (payload: {
    cageId: CageId;
    mountId: string;
    oldRelativePath: string;
    newRelativePath: string;
    kind: WorkspaceFsEntryKind;
  }) => void;
  onCollapsePanel: () => void;
  onQuickMountDirectory: () => void;
  onOpenManageMountsModal: (profile: CageProfileDTO) => void;
  onUnmountWorkspace: (cageId: CageId, mountId: string) => Promise<void>;
}

interface InlineCreateState {
  cageId: CageId;
  mountId: string;
  parentRelPath: string;
  kind: WorkspaceFsEntryKind;
  draftName: string;
}

interface InlineRenameState {
  cageId: CageId;
  mountId: string;
  relativePath: string;
  kind: WorkspaceFsEntryKind;
  draftName: string;
}

interface PendingDeleteState {
  cageId: CageId;
  cageLabel: string;
  mountId: string;
  mountName: string;
  relativePath: string;
  name: string;
  kind: WorkspaceFsEntryKind;
  trashFailed?: boolean;
  trashError?: string;
}

function makeScopeKey(cageId: CageId, mountId: string): string {
  return `${cageId}::${mountId}`;
}

function parentRelPathOf(relativePath: string): string {
  const idx = relativePath.lastIndexOf('/');
  return idx === -1 ? '' : relativePath.slice(0, idx);
}

function resolveEntryGlyph(entry: WorkspaceFsEntry, isExpanded: boolean): React.JSX.Element {
  if (entry.kind === 'directory') {
    return <IconFolder size={13} open={isExpanded} />;
  }
  return <IconFile size={12.5} />;
}

export function formatFileSizeShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function WorkspaceFileTreePanel(
  props: WorkspaceFileTreePanelProps
): React.JSX.Element {
  const {
    widthPx,
    activeCage,
    mountingDirQuick,
    selectedFile,
    onSelectFile,
    onOpenFile,
    onBeforeRenameEntry,
    onEntryRenamed,
    onCollapsePanel,
    onQuickMountDirectory,
    onOpenManageMountsModal,
    onUnmountWorkspace
  } = props;

  // Per-(cageId::mountId) expanded directory relative paths ('' denotes mount root itself)
  const [expandedByScope, setExpandedByScope] = useState<Record<string, string[]>>({});
  const expandedByScopeRef = useRef<Record<string, string[]>>(expandedByScope);
  expandedByScopeRef.current = expandedByScope;

  // Per-(cageId::mountId) loaded directory children map: dirRelPath -> WorkspaceFsEntry[]
  const [entriesByScope, setEntriesByScope] = useState<
    Record<string, Record<string, WorkspaceFsEntry[]>>
  >({});
  const entriesByScopeRef = useRef<Record<string, Record<string, WorkspaceFsEntry[]>>>(
    entriesByScope
  );
  entriesByScopeRef.current = entriesByScope;

  const [inlineCreate, setInlineCreate] = useState<InlineCreateState | null>(null);
  const [inlineRename, setInlineRename] = useState<InlineRenameState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteState | null>(null);
  const pendingDeleteRef = useRef<PendingDeleteState | null>(null);
  pendingDeleteRef.current = pendingDelete;
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const deleteCancelBtnRef = useRef<HTMLButtonElement | null>(null);

  const createInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef<Map<string, number>>(new Map());

  const activeCageRef = useRef<CageStateSnapshot | null>(activeCage);
  activeCageRef.current = activeCage;
  const selectedFileRef = useRef<WorkspaceSelectedFile | null>(selectedFile);
  selectedFileRef.current = selectedFile;
  const onSelectFileRef = useRef(onSelectFile);
  onSelectFileRef.current = onSelectFile;

  const activeCageId = activeCage?.id ?? '';
  const activeMountsSignature = useMemo(
    () =>
      (activeCage?.profile.workspaceMounts ?? [])
        .map((m) => `${m.id}::${m.name}::${m.hostPath}::${m.readOnly ? '1' : '0'}`)
        .join('|'),
    [activeCage?.profile.workspaceMounts]
  );

  // Immediately clear pendingDelete, inlineRename, inlineCreate & transient error banner whenever
  // activeCage.id or activeCage.profile.workspaceMounts changes, and on component unmount.
  useEffect(() => {
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    setInlineRename(null);
    setInlineCreate(null);
    setTreeError(null);
    return () => {
      pendingDeleteRef.current = null;
      setPendingDelete(null);
      setInlineRename(null);
      setInlineCreate(null);
    };
  }, [activeCageId, activeMountsSignature]);

  useLayoutEffect(() => {
    if (!pendingDelete || actionBusy) {
      return;
    }
    void window.gulugulu.focusMainRenderer(true);
    deleteCancelBtnRef.current?.focus();
    const raf = requestAnimationFrame(() => {
      deleteCancelBtnRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [
    pendingDelete?.cageId,
    pendingDelete?.mountId,
    pendingDelete?.relativePath,
    pendingDelete?.trashFailed,
    actionBusy
  ]);

  const setScopeExpandedUpdater = useCallback(
    (scopeKey: string, updater: (prev: string[]) => string[]) => {
      setExpandedByScope((prevMap) => {
        const base = prevMap[scopeKey] ?? [''];
        const nextList = Array.from(new Set(updater(base)));
        const nextMap = {
          ...prevMap,
          [scopeKey]: nextList
        };
        expandedByScopeRef.current = nextMap;
        return nextMap;
      });
    },
    []
  );

  const buildSelectedFilePayload = useCallback(
    (
      cageId: CageId,
      mount: WorkspaceMount,
      entry: WorkspaceFsEntry
    ): WorkspaceSelectedFile => {
      const guestMountPath = `/workspace/${mount.name}`;
      return {
        cageId,
        mountId: mount.id,
        mountName: mount.name,
        guestMountPath,
        relativePath: entry.relativePath,
        guestFullPath: `${guestMountPath}/${entry.relativePath}`,
        name: entry.name,
        sizeBytes: entry.sizeBytes,
        mtimeMs: entry.mtimeMs,
        readOnly: mount.readOnly,
        isSymlink: entry.isSymlink
      };
    },
    []
  );

  const loadDirectoryEntries = useCallback(
    async (
      cageId: CageId,
      mountId: string,
      dirRelPath: string,
      options?: { silentError?: boolean }
    ): Promise<WorkspaceFsEntry[] | null> => {
      const scopeKey = makeScopeKey(cageId, mountId);
      const reqKey = `${scopeKey}::${dirRelPath}`;
      const seq = (reqSeqRef.current.get(reqKey) ?? 0) + 1;
      reqSeqRef.current.set(reqKey, seq);

      try {
        const list = await window.gulugulu.workspaceListDir({
          cageId,
          mountId,
          relativePath: dirRelPath
        });
        if (reqSeqRef.current.get(reqKey) !== seq) {
          return null;
        }

        setEntriesByScope((prev) => {
          const prevScope = prev[scopeKey] ?? {};
          const next = {
            ...prev,
            [scopeKey]: {
              ...prevScope,
              [dirRelPath]: list
            }
          };
          entriesByScopeRef.current = next;
          return next;
        });

        // Keep selected file metadata (sizeBytes / mtimeMs) live or clear if deleted
        const currentSel = selectedFileRef.current;
        if (
          currentSel &&
          currentSel.cageId === cageId &&
          currentSel.mountId === mountId &&
          parentRelPathOf(currentSel.relativePath) === dirRelPath
        ) {
          const updatedEntry = list.find(
            (e) => e.relativePath === currentSel.relativePath && e.kind === 'file'
          );
          if (!updatedEntry) {
            onSelectFileRef.current(null);
          } else if (
            updatedEntry.sizeBytes !== currentSel.sizeBytes ||
            updatedEntry.mtimeMs !== currentSel.mtimeMs ||
            updatedEntry.isSymlink !== currentSel.isSymlink
          ) {
            onSelectFileRef.current({
              ...currentSel,
              sizeBytes: updatedEntry.sizeBytes,
              mtimeMs: updatedEntry.mtimeMs,
              isSymlink: updatedEntry.isSymlink
            });
          }
        }

        return list;
      } catch (err) {
        if (reqSeqRef.current.get(reqKey) !== seq) {
          return null;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (dirRelPath !== '' && msg.includes('does not exist')) {
          // Prune deleted subdirectory cleanly without collapsing unrelated expanded folders
          setEntriesByScope((prev) => {
            const prevScope = prev[scopeKey];
            if (!prevScope) {
              return prev;
            }
            const nextScope: Record<string, WorkspaceFsEntry[]> = {};
            for (const [k, v] of Object.entries(prevScope)) {
              if (k !== dirRelPath && !k.startsWith(`${dirRelPath}/`)) {
                nextScope[k] = v;
              }
            }
            const next = { ...prev, [scopeKey]: nextScope };
            entriesByScopeRef.current = next;
            return next;
          });
          setScopeExpandedUpdater(scopeKey, (prevList) =>
            prevList.filter((d) => d !== dirRelPath && !d.startsWith(`${dirRelPath}/`))
          );
          const currentSel = selectedFileRef.current;
          if (
            currentSel &&
            currentSel.cageId === cageId &&
            currentSel.mountId === mountId &&
            (currentSel.relativePath === dirRelPath ||
              currentSel.relativePath.startsWith(`${dirRelPath}/`))
          ) {
            onSelectFileRef.current(null);
          }
          return null;
        }
        if (!options?.silentError) {
          setTreeError(msg);
        }
        return null;
      }
    },
    [setScopeExpandedUpdater]
  );

  // Initialize default root expansion & load any unloaded expanded directories for active cage's mounts
  useEffect(() => {
    if (!activeCage) {
      return;
    }
    const cageId = activeCage.id;
    for (const mount of activeCage.profile.workspaceMounts) {
      const scopeKey = makeScopeKey(cageId, mount.id);
      let expandedList = expandedByScopeRef.current[scopeKey];
      if (!expandedList) {
        expandedList = [''];
        setExpandedByScope((prev) => {
          if (prev[scopeKey]) {
            return prev;
          }
          const next = { ...prev, [scopeKey]: [''] };
          expandedByScopeRef.current = next;
          return next;
        });
      }
      const loadedDirs = entriesByScopeRef.current[scopeKey] ?? {};
      for (const expDir of expandedList) {
        if (loadedDirs[expDir] === undefined) {
          void loadDirectoryEntries(cageId, mount.id, expDir, { silentError: true });
        }
      }
    }
  }, [
    activeCage?.id,
    activeCage?.profile.workspaceMounts,
    loadDirectoryEntries
  ]);

  // Subscribe to main-process macOS FSEvents real-time changes (`workspace-fs:changed`)
  useEffect(() => {
    const unsubscribe = window.gulugulu.onWorkspaceFsChanged(
      (evt: WorkspaceFsChangedEvent) => {
        const curCage = activeCageRef.current;
        if (
          !curCage ||
          curCage.id !== evt.cageId ||
          !curCage.profile.workspaceMounts.some((m) => m.id === evt.mountId)
        ) {
          return;
        }
        const scopeKey = makeScopeKey(evt.cageId, evt.mountId);
        const expandedList = expandedByScopeRef.current[scopeKey] ?? [''];
        if (expandedList.length === 0) {
          return;
        }
        const isWildcard = evt.affectedDirs.includes('*');
        const dirsToRefresh = expandedList.filter((expDir) => {
          if (isWildcard) {
            return true;
          }
          if (evt.affectedDirs.includes(expDir)) {
            return true;
          }
          if (evt.changedRelativePaths.includes(expDir)) {
            return true;
          }
          if (
            expDir !== '' &&
            evt.changedRelativePaths.some(
              (p) => p === expDir || expDir.startsWith(`${expDir}/`)
            )
          ) {
            return true;
          }
          return false;
        });

        for (const dirRel of dirsToRefresh) {
          void loadDirectoryEntries(evt.cageId, evt.mountId, dirRel, {
            silentError: true
          });
        }
      }
    );

    return () => {
      unsubscribe();
    };
  }, [loadDirectoryEntries]);

  // Auto-focus inline create input without disturbing right-hand WebContentsView geometry
  useEffect(() => {
    if (!inlineCreate) {
      return;
    }
    void window.gulugulu.focusMainRenderer(false);
    const raf = requestAnimationFrame(() => {
      createInputRef.current?.focus();
      createInputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [inlineCreate?.cageId, inlineCreate?.mountId, inlineCreate?.parentRelPath, inlineCreate?.kind]);

  // Auto-focus inline rename input and pre-select filename stem
  useEffect(() => {
    if (!inlineRename) {
      return;
    }
    void window.gulugulu.focusMainRenderer(false);
    const raf = requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) {
        return;
      }
      input.focus();
      if (inlineRename.kind === 'file') {
        const dotIdx = inlineRename.draftName.lastIndexOf('.');
        if (dotIdx > 0) {
          input.setSelectionRange(0, dotIdx);
          return;
        }
      }
      input.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [inlineRename?.cageId, inlineRename?.mountId, inlineRename?.relativePath]);

  const handleToggleMountRoot = (cageId: CageId, mountId: string) => {
    const scopeKey = makeScopeKey(cageId, mountId);
    const current = expandedByScopeRef.current[scopeKey] ?? [''];
    const isRootOpen = current.includes('');
    if (isRootOpen) {
      setScopeExpandedUpdater(scopeKey, (prev) => prev.filter((d) => d !== ''));
    } else {
      setScopeExpandedUpdater(scopeKey, (prev) => ['', ...prev]);
      void loadDirectoryEntries(cageId, mountId, '');
    }
  };

  const handleToggleDirectory = (
    cageId: CageId,
    mountId: string,
    dirRelPath: string
  ) => {
    const scopeKey = makeScopeKey(cageId, mountId);
    const current = expandedByScopeRef.current[scopeKey] ?? [''];
    const isExpanded = current.includes(dirRelPath);
    if (isExpanded) {
      setScopeExpandedUpdater(scopeKey, (prev) => prev.filter((d) => d !== dirRelPath));
    } else {
      setScopeExpandedUpdater(scopeKey, (prev) => [...prev, dirRelPath]);
      void loadDirectoryEntries(cageId, mountId, dirRelPath);
    }
  };

  const handleRefreshMount = async (cageId: CageId, mountId: string) => {
    setTreeError(null);
    const scopeKey = makeScopeKey(cageId, mountId);
    const current = expandedByScopeRef.current[scopeKey] ?? [''];
    const targets = current.includes('') ? current : ['', ...current];
    await Promise.all(
      targets.map((dirRel) => loadDirectoryEntries(cageId, mountId, dirRel))
    );
  };

  const startInlineCreate = (
    cageId: CageId,
    mountId: string,
    parentRelPath: string,
    kind: WorkspaceFsEntryKind
  ) => {
    setTreeError(null);
    setInlineRename(null);
    setPendingDelete(null);
    const scopeKey = makeScopeKey(cageId, mountId);
    setScopeExpandedUpdater(scopeKey, (prev) => {
      const next = new Set(prev);
      next.add('');
      if (parentRelPath) {
        next.add(parentRelPath);
      }
      return [...next];
    });
    if (
      parentRelPath &&
      entriesByScopeRef.current[scopeKey]?.[parentRelPath] === undefined
    ) {
      void loadDirectoryEntries(cageId, mountId, parentRelPath);
    }
    setInlineCreate({
      cageId,
      mountId,
      parentRelPath,
      kind,
      draftName: ''
    });
  };

  const submitInlineCreate = async (e?: React.FormEvent) => {
    if (e) {
      e.preventDefault();
    }
    if (!inlineCreate || actionBusy) {
      return;
    }
    const liveCageForCreate = activeCageRef.current;
    if (
      !liveCageForCreate ||
      liveCageForCreate.id !== inlineCreate.cageId ||
      !liveCageForCreate.profile.workspaceMounts.some(
        (m) => m.id === inlineCreate.mountId && !m.readOnly
      )
    ) {
      setInlineCreate(null);
      return;
    }
    const trimmed = inlineCreate.draftName.trim();
    if (!trimmed) {
      setInlineCreate(null);
      return;
    }
    const targetRelPath = inlineCreate.parentRelPath
      ? `${inlineCreate.parentRelPath}/${trimmed}`
      : trimmed;

    setActionBusy(true);
    setTreeError(null);
    try {
      const created =
        inlineCreate.kind === 'file'
          ? await window.gulugulu.workspaceCreateFile({
              cageId: inlineCreate.cageId,
              mountId: inlineCreate.mountId,
              relativePath: targetRelPath
            })
          : await window.gulugulu.workspaceCreateDir({
              cageId: inlineCreate.cageId,
              mountId: inlineCreate.mountId,
              relativePath: targetRelPath
            });

      const scopeKey = makeScopeKey(inlineCreate.cageId, inlineCreate.mountId);
      setInlineCreate(null);
      await loadDirectoryEntries(
        inlineCreate.cageId,
        inlineCreate.mountId,
        inlineCreate.parentRelPath
      );

      if (created.kind === 'directory') {
        setScopeExpandedUpdater(scopeKey, (prev) => [...prev, created.relativePath]);
        await loadDirectoryEntries(
          inlineCreate.cageId,
          inlineCreate.mountId,
          created.relativePath
        );
      } else {
        const mount = activeCageRef.current?.profile.workspaceMounts.find(
          (m) => m.id === inlineCreate.mountId
        );
        if (mount && activeCageRef.current?.id === inlineCreate.cageId) {
          const payload = buildSelectedFilePayload(inlineCreate.cageId, mount, created);
          onSelectFile(payload);
          onOpenFile?.(payload);
        }
      }
    } catch (err) {
      setTreeError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const startInlineRename = (
    cageId: CageId,
    mountId: string,
    entry: WorkspaceFsEntry
  ) => {
    setTreeError(null);
    setInlineCreate(null);
    setPendingDelete(null);
    setInlineRename({
      cageId,
      mountId,
      relativePath: entry.relativePath,
      kind: entry.kind,
      draftName: entry.name
    });
  };

  const submitInlineRename = async (e?: React.FormEvent) => {
    if (e) {
      e.preventDefault();
    }
    if (!inlineRename || actionBusy) {
      return;
    }
    const liveCageForRename = activeCageRef.current;
    if (
      !liveCageForRename ||
      liveCageForRename.id !== inlineRename.cageId ||
      !liveCageForRename.profile.workspaceMounts.some(
        (m) => m.id === inlineRename.mountId && !m.readOnly
      )
    ) {
      setInlineRename(null);
      return;
    }
    const newName = inlineRename.draftName.trim();
    const oldLeaf = inlineRename.relativePath.split('/').pop() ?? '';
    if (!newName || newName === oldLeaf) {
      setInlineRename(null);
      return;
    }

    setActionBusy(true);
    setTreeError(null);
    try {
      const oldRel = inlineRename.relativePath;
      const parentRel = parentRelPathOf(oldRel);
      onBeforeRenameEntry?.(inlineRename.cageId, inlineRename.mountId, oldRel);
      const renamed = await window.gulugulu.workspaceRename({
        cageId: inlineRename.cageId,
        mountId: inlineRename.mountId,
        relativePath: oldRel,
        newName
      });
      onEntryRenamed?.({
        cageId: inlineRename.cageId,
        mountId: inlineRename.mountId,
        oldRelativePath: oldRel,
        newRelativePath: renamed.relativePath,
        kind: renamed.kind
      });

      const scopeKey = makeScopeKey(inlineRename.cageId, inlineRename.mountId);
      if (inlineRename.kind === 'directory') {
        // Preserve expanded state across renamed folder & any nested expanded folders
        setScopeExpandedUpdater(scopeKey, (prev) =>
          prev.map((d) => {
            if (d === oldRel) {
              return renamed.relativePath;
            }
            if (d.startsWith(`${oldRel}/`)) {
              return `${renamed.relativePath}${d.slice(oldRel.length)}`;
            }
            return d;
          })
        );
      }

      const currentSel = selectedFileRef.current;
      const mount = activeCageRef.current?.profile.workspaceMounts.find(
        (m) => m.id === inlineRename.mountId
      );
      if (
        currentSel &&
        mount &&
        currentSel.cageId === inlineRename.cageId &&
        currentSel.mountId === inlineRename.mountId
      ) {
        if (currentSel.relativePath === oldRel && renamed.kind === 'file') {
          onSelectFile(buildSelectedFilePayload(inlineRename.cageId, mount, renamed));
        } else if (currentSel.relativePath.startsWith(`${oldRel}/`)) {
          const nextRel = `${renamed.relativePath}${currentSel.relativePath.slice(
            oldRel.length
          )}`;
          const guestMountPath = `/workspace/${mount.name}`;
          onSelectFile({
            ...currentSel,
            relativePath: nextRel,
            guestFullPath: `${guestMountPath}/${nextRel}`
          });
        }
      }

      setInlineRename(null);
      await loadDirectoryEntries(inlineRename.cageId, inlineRename.mountId, parentRel);
      if (renamed.kind === 'directory') {
        const expNow = expandedByScopeRef.current[scopeKey] ?? [];
        if (expNow.includes(renamed.relativePath)) {
          await loadDirectoryEntries(
            inlineRename.cageId,
            inlineRename.mountId,
            renamed.relativePath
          );
        }
      }
    } catch (err) {
      setTreeError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const requestDeleteConfirmation = (
    cageId: CageId,
    mount: WorkspaceMount,
    entry: WorkspaceFsEntry
  ) => {
    const curCage = activeCageRef.current;
    if (!curCage || curCage.id !== cageId) {
      return;
    }
    const cageLabel = `${curCage.profile.flag} ${stripLeadingFlagEmoji(curCage.profile.name)}`.trim();
    setTreeError(null);
    setInlineCreate(null);
    setInlineRename(null);
    const nextPending: PendingDeleteState = {
      cageId,
      cageLabel,
      mountId: mount.id,
      mountName: mount.name,
      relativePath: entry.relativePath,
      name: entry.name,
      kind: entry.kind,
      trashFailed: false
    };
    pendingDeleteRef.current = nextPending;
    setPendingDelete(nextPending);
  };

  const confirmDelete = async (permanentDeleteConfirmed = false) => {
    const target = pendingDeleteRef.current;
    if (!target || actionBusy) {
      return;
    }
    // Mandatory pre-IPC cross-cage & mount ownership guard:
    // Immediately abort without calling delete IPC if user switched cages or unmounted this mount!
    const liveActiveCage = activeCageRef.current;
    const liveMount = liveActiveCage?.profile.workspaceMounts.find(
      (m) => m.id === target.mountId
    );
    if (
      !liveActiveCage ||
      target.cageId !== liveActiveCage.id ||
      !liveMount ||
      liveMount.readOnly
    ) {
      pendingDeleteRef.current = null;
      setPendingDelete(null);
      return;
    }
    if (permanentDeleteConfirmed && !target.trashFailed) {
      return;
    }

    setActionBusy(true);
    setTreeError(null);
    const scopeKey = makeScopeKey(target.cageId, target.mountId);
    const previousExpanded = expandedByScopeRef.current[scopeKey] ?? [''];

    // Prune deleted directory from expanded list BEFORE IPC delete fires its immediate mutation event
    // so the synchronous FSEvents/local mutation listener does not re-list a just-deleted directory.
    if (target.kind === 'directory') {
      setScopeExpandedUpdater(scopeKey, (prev) =>
        prev.filter(
          (d) =>
            d !== target.relativePath && !d.startsWith(`${target.relativePath}/`)
        )
      );
    }

    try {
      const delRes = await window.gulugulu.workspaceDelete({
        cageId: target.cageId,
        mountId: target.mountId,
        relativePath: target.relativePath,
        permanentDeleteConfirmed
      });

      if (!delRes.ok) {
        if (target.kind === 'directory') {
          setScopeExpandedUpdater(scopeKey, () => previousExpanded);
        }
        const errMsg =
          delRes.error ||
          delRes.trashError ||
          `无法将「${target.relativePath}」移入废纸篓（原文件已保留）`;
        setTreeError(errMsg);

        const stillSameCage =
          activeCageRef.current?.id === target.cageId &&
          Boolean(
            activeCageRef.current?.profile.workspaceMounts.some(
              (m) => m.id === target.mountId && !m.readOnly
            )
          );
        if (delRes.trashFailed && !permanentDeleteConfirmed && stillSameCage) {
          const escalated: PendingDeleteState = {
            ...target,
            trashFailed: true,
            trashError: delRes.trashError || errMsg
          };
          pendingDeleteRef.current = escalated;
          setPendingDelete(escalated);
        } else if (!stillSameCage) {
          pendingDeleteRef.current = null;
          setPendingDelete(null);
        }
        return;
      }

      const currentSel = selectedFileRef.current;
      if (
        currentSel &&
        currentSel.cageId === target.cageId &&
        currentSel.mountId === target.mountId &&
        (currentSel.relativePath === target.relativePath ||
          currentSel.relativePath.startsWith(`${target.relativePath}/`))
      ) {
        onSelectFile(null);
      }

      pendingDeleteRef.current = null;
      setPendingDelete(null);
      await loadDirectoryEntries(
        target.cageId,
        target.mountId,
        parentRelPathOf(target.relativePath)
      );
    } catch (err) {
      if (target.kind === 'directory') {
        setScopeExpandedUpdater(scopeKey, () => previousExpanded);
      }
      setTreeError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevealInFinder = async (
    cageId: CageId,
    mountId: string,
    relativePath = ''
  ) => {
    setTreeError(null);
    try {
      await window.gulugulu.workspaceRevealInFinder({
        cageId,
        mountId,
        relativePath
      });
    } catch (err) {
      setTreeError(err instanceof Error ? err.message : String(err));
    }
  };

  const dispatchContextAction = async (
    action: WorkspaceTreeContextAction | null,
    cageId: CageId,
    mount: WorkspaceMount,
    entry?: WorkspaceFsEntry
  ) => {
    if (!action) {
      return;
    }
    const targetRel = entry ? entry.relativePath : '';
    const createParentRel =
      !entry ? '' : entry.kind === 'directory' ? entry.relativePath : parentRelPathOf(entry.relativePath);

    if (action === 'new-file') {
      startInlineCreate(cageId, mount.id, createParentRel, 'file');
    } else if (action === 'new-folder') {
      startInlineCreate(cageId, mount.id, createParentRel, 'directory');
    } else if (action === 'rename' && entry) {
      startInlineRename(cageId, mount.id, entry);
    } else if (action === 'reveal-in-finder') {
      await handleRevealInFinder(cageId, mount.id, targetRel);
    } else if (action === 'refresh') {
      await handleRefreshMount(cageId, mount.id);
    } else if (action === 'delete' && entry) {
      requestDeleteConfirmation(cageId, mount, entry);
    } else if (action === 'unmount') {
      await onUnmountWorkspace(cageId, mount.id);
    }
  };

  const handleMountRootContextMenu = async (
    e: React.MouseEvent,
    cageId: CageId,
    mount: WorkspaceMount
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const action = await window.gulugulu.showWorkspaceContextMenu({
      cageId,
      mountId: mount.id,
      mountName: mount.name,
      relativePath: '',
      targetKind: 'mount',
      readOnly: mount.readOnly
    });
    await dispatchContextAction(action, cageId, mount);
  };

  const handleEntryContextMenu = async (
    e: React.MouseEvent,
    cageId: CageId,
    mount: WorkspaceMount,
    entry: WorkspaceFsEntry
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (entry.kind === 'file') {
      onSelectFile(buildSelectedFilePayload(cageId, mount, entry));
    }
    const action = await window.gulugulu.showWorkspaceContextMenu({
      cageId,
      mountId: mount.id,
      mountName: mount.name,
      relativePath: entry.relativePath,
      targetKind: entry.kind,
      readOnly: mount.readOnly
    });
    await dispatchContextAction(action, cageId, mount, entry);
  };

  const renderInlineCreateRow = (depth: number): React.JSX.Element | null => {
    if (!inlineCreate) {
      return null;
    }
    return (
      <form
        className="filetree-inline-form"
        style={{ paddingLeft: `${10 + depth * 14}px` }}
        data-testid="filetree-inline-create-form"
        onSubmit={(e) => void submitInlineCreate(e)}
      >
        <span className="filetree-node-icon">
          {inlineCreate.kind === 'directory' ? (
            <IconFolder size={13} />
          ) : (
            <IconFile size={12.5} />
          )}
        </span>
        <input
          ref={createInputRef}
          type="text"
          data-testid="filetree-inline-create-input"
          className="filetree-inline-input mono-text"
          placeholder={
            inlineCreate.kind === 'directory' ? '输入新文件夹名称…' : '输入新文件名称…'
          }
          value={inlineCreate.draftName}
          disabled={actionBusy}
          onChange={(e) =>
            setInlineCreate((prev) =>
              prev ? { ...prev, draftName: e.target.value } : null
            )
          }
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setInlineCreate(null);
            }
          }}
        />
        <button
          type="submit"
          data-testid="filetree-inline-create-submit"
          className="filetree-inline-btn ok"
          disabled={actionBusy}
          onMouseDown={(e) => e.preventDefault()}
          title="确认新建 (Enter)"
        >
          <IconCheck size={12} />
        </button>
        <button
          type="button"
          data-testid="filetree-inline-create-cancel"
          className="filetree-inline-btn"
          disabled={actionBusy}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setInlineCreate(null)}
          title="取消 (Esc)"
        >
          <IconCross size={12} />
        </button>
      </form>
    );
  };

  const renderDirectoryChildren = (
    cageId: CageId,
    mount: WorkspaceMount,
    dirRelPath: string,
    depth: number,
    expandedSet: Set<string>,
    scopeEntries: Record<string, WorkspaceFsEntry[]>
  ): React.JSX.Element => {
    const children = scopeEntries[dirRelPath];
    const showInlineCreateHere =
      inlineCreate !== null &&
      inlineCreate.cageId === cageId &&
      inlineCreate.mountId === mount.id &&
      inlineCreate.parentRelPath === dirRelPath;

    if (children === undefined) {
      return (
        <div
          className={`filetree-children-group ${depth > 0 ? 'nested' : ''}`}
          data-testid={`filetree-children-${mount.name}-${dirRelPath || '__root__'}`}
        >
          {showInlineCreateHere && renderInlineCreateRow(depth)}
          <div
            className="filetree-loading-row"
            style={{ paddingLeft: `${14 + depth * 14}px` }}
          >
            加载中…
          </div>
        </div>
      );
    }

    if (children.length === 0 && !showInlineCreateHere) {
      return (
        <div
          className={`filetree-children-group ${depth > 0 ? 'nested' : ''}`}
          data-testid={`filetree-children-${mount.name}-${dirRelPath || '__root__'}`}
        >
          {dirRelPath === '' && (
            <div
              className="filetree-empty-dir-hint"
              data-testid={`filetree-empty-dir-${mount.name}`}
            >
              空目录（悬停上方标题新建或在终端运行 agy）
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        className={`filetree-children-group ${depth > 0 ? 'nested' : ''}`}
        role="group"
        data-testid={`filetree-children-${mount.name}-${dirRelPath || '__root__'}`}
      >
        {showInlineCreateHere && renderInlineCreateRow(depth)}

        {children.map((entry) => {
          const isDir = entry.kind === 'directory';
          const isExpanded = isDir && expandedSet.has(entry.relativePath);
          const isSelected =
            !isDir &&
            selectedFile !== null &&
            selectedFile.cageId === cageId &&
            selectedFile.mountId === mount.id &&
            selectedFile.relativePath === entry.relativePath;

          const isRenamingThis =
            inlineRename !== null &&
            inlineRename.cageId === cageId &&
            inlineRename.mountId === mount.id &&
            inlineRename.relativePath === entry.relativePath;

          return (
            <div key={entry.relativePath} className="filetree-node-wrap">
              {isRenamingThis ? (
                <form
                  className="filetree-inline-form"
                  style={{ paddingLeft: `${10 + depth * 14}px` }}
                  data-testid="filetree-inline-rename-form"
                  onSubmit={(e) => void submitInlineRename(e)}
                >
                  <span className="filetree-node-icon">
                    {resolveEntryGlyph(entry, isExpanded)}
                  </span>
                  <input
                    ref={renameInputRef}
                    type="text"
                    data-testid="filetree-inline-rename-input"
                    className="filetree-inline-input mono-text"
                    value={inlineRename.draftName}
                    disabled={actionBusy}
                    onChange={(e) =>
                      setInlineRename((prev) =>
                        prev ? { ...prev, draftName: e.target.value } : null
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setInlineRename(null);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    data-testid="filetree-inline-rename-submit"
                    className="filetree-inline-btn ok"
                    disabled={actionBusy}
                    onMouseDown={(e) => e.preventDefault()}
                    title="确认重命名 (Enter)"
                  >
                    <IconCheck size={12} />
                  </button>
                  <button
                    type="button"
                    data-testid="filetree-inline-rename-cancel"
                    className="filetree-inline-btn"
                    disabled={actionBusy}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setInlineRename(null)}
                    title="取消重命名 (Esc)"
                  >
                    <IconCross size={12} />
                  </button>
                </form>
              ) : (
                <div
                  role="treeitem"
                  aria-expanded={isDir ? isExpanded : undefined}
                  aria-selected={isSelected}
                  tabIndex={0}
                  data-testid="filetree-node"
                  data-mount-id={mount.id}
                  data-mount-name={mount.name}
                  data-rel-path={entry.relativePath}
                  data-node-kind={entry.kind}
                  data-expanded={isDir ? String(isExpanded) : undefined}
                  data-selected={String(isSelected)}
                  className={`filetree-node-row ${isDir ? 'dir' : 'file'} ${
                    isSelected ? 'selected' : ''
                  }`}
                  style={{ paddingLeft: `${10 + depth * 14}px` }}
                  onClick={() => {
                    if (isDir) {
                      handleToggleDirectory(cageId, mount.id, entry.relativePath);
                    } else {
                      const payload = buildSelectedFilePayload(cageId, mount, entry);
                      onSelectFile(payload);
                      onOpenFile?.(payload);
                    }
                  }}
                  onContextMenu={(e) =>
                    void handleEntryContextMenu(e, cageId, mount, entry)
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (isDir) {
                        handleToggleDirectory(cageId, mount.id, entry.relativePath);
                      } else {
                        const payload = buildSelectedFilePayload(cageId, mount, entry);
                        onSelectFile(payload);
                        onOpenFile?.(payload);
                      }
                    }
                  }}
                  title={`/workspace/${mount.name}/${entry.relativePath}${
                    !isDir ? ` (${formatFileSizeShort(entry.sizeBytes)})` : ''
                  }`}
                >
                  <span className="filetree-chevron">
                    {isDir ? (
                      isExpanded ? (
                        <IconChevronDown size={10} />
                      ) : (
                        <IconChevronRight size={10} />
                      )
                    ) : null}
                  </span>
                  <span className="filetree-node-icon">
                    {resolveEntryGlyph(entry, isExpanded)}
                  </span>
                  <span className="filetree-node-name mono-text">{entry.name}</span>
                  {entry.isSymlink && (
                    <span className="filetree-symlink-tag" title="符号链接 (已通过沙盒边界校验)">
                      <IconLink size={10.5} />
                    </span>
                  )}

                  <div
                    className="filetree-hover-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isDir && !mount.readOnly && (
                      <>
                        <button
                          type="button"
                          data-testid="filetree-action-new-file"
                          className="filetree-mini-action-btn"
                          onClick={() =>
                            startInlineCreate(cageId, mount.id, entry.relativePath, 'file')
                          }
                          title="在此文件夹新建文件"
                        >
                          <IconFilePlus size={11.5} />
                        </button>
                        <button
                          type="button"
                          data-testid="filetree-action-new-dir"
                          className="filetree-mini-action-btn"
                          onClick={() =>
                            startInlineCreate(
                              cageId,
                              mount.id,
                              entry.relativePath,
                              'directory'
                            )
                          }
                          title="在此文件夹新建子文件夹"
                        >
                          <IconFolderPlus size={11.5} />
                        </button>
                      </>
                    )}
                    {!mount.readOnly && (
                      <button
                        type="button"
                        data-testid="filetree-action-rename"
                        className="filetree-mini-action-btn"
                        onClick={() => startInlineRename(cageId, mount.id, entry)}
                        title="重命名"
                      >
                        <IconEdit size={11.5} />
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="filetree-action-reveal"
                      className="filetree-mini-action-btn"
                      onClick={() =>
                        void handleRevealInFinder(cageId, mount.id, entry.relativePath)
                      }
                      title="在 Finder 中显示"
                    >
                      <IconExternal size={11} />
                    </button>
                    {!mount.readOnly && (
                      <button
                        type="button"
                        data-testid="filetree-action-delete"
                        className="filetree-mini-action-btn danger"
                        onClick={() =>
                          requestDeleteConfirmation(cageId, mount, entry)
                        }
                        title="删除（移入废纸篓）"
                      >
                        <IconCross size={11} />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {isDir &&
                isExpanded &&
                renderDirectoryChildren(
                  cageId,
                  mount,
                  entry.relativePath,
                  depth + 1,
                  expandedSet,
                  scopeEntries
                )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <aside
      className="filetree-slot-pane"
      style={{
        width: `${widthPx}px`,
        flex: `0 0 ${widthPx}px`
      }}
      data-testid="filetree-slot-pane"
    >
      <div className="slot-pane-header" data-testid="filetree-pane-header">
        <div className="slot-pane-title-group">
          <span className="slot-pane-title">项目文件树</span>
          {activeCage && activeCage.profile.workspaceMounts.length > 0 && (
            <span className="slot-count-quiet mono-text">
              {activeCage.profile.workspaceMounts.length}
            </span>
          )}
        </div>
        <div className="slot-pane-actions">
          <button
            type="button"
            data-testid="filetree-header-mount-btn"
            className="icon-ghost-btn small"
            disabled={!activeCage || mountingDirQuick}
            onClick={onQuickMountDirectory}
            title="挂载本地项目目录至当前笼子"
            aria-label="挂载本地目录"
          >
            <IconPlus size={12} />
          </button>
        </div>
      </div>

      {treeError && (
        <div className="filetree-alert-banner error" data-testid="filetree-error-banner">
          <span className="filetree-alert-text">{treeError}</span>
          <button
            type="button"
            className="filetree-alert-close"
            onClick={() => setTreeError(null)}
            aria-label="关闭提示"
          >
            <IconCross size={11} />
          </button>
        </div>
      )}

      {pendingDelete &&
        activeCage &&
        pendingDelete.cageId === activeCage.id &&
        activeCage.profile.workspaceMounts.some(
          (m) => m.id === pendingDelete.mountId && !m.readOnly
        ) && (
          <div
            className="filetree-delete-confirm-bar"
            data-testid="filetree-delete-confirm-bar"
            data-target-cage-id={pendingDelete.cageId}
            data-target-mount-id={pendingDelete.mountId}
            data-permanent-confirm={String(Boolean(pendingDelete.trashFailed))}
          >
            {pendingDelete.trashFailed ? (
              <div className="filetree-delete-confirm-text">
                <div>
                  <IconAlertTriangle size={13} className="gc-tone-warn" /> <strong>移入废纸篓失败</strong>，原{pendingDelete.kind === 'directory' ? '文件夹' : '文件'}已保留。是否<strong>永久删除</strong>？
                </div>
                <div>
                  笼子：<code className="mono-text">{pendingDelete.cageLabel}</code> · 项目：
                  <code className="mono-text">{pendingDelete.mountName}</code> · 路径：
                  <code className="mono-text">{pendingDelete.relativePath}</code>
                </div>
                <div>此操作将直接从宿主机磁盘抹除，<strong>不可恢复</strong>（无法从废纸篓找回）。</div>
              </div>
            ) : (
              <div className="filetree-delete-confirm-text">
                确认将笼子 <code className="mono-text">{pendingDelete.cageLabel}</code> 项目{' '}
                <code className="mono-text">{pendingDelete.mountName}</code> 中的
                {pendingDelete.kind === 'directory' ? '文件夹' : '文件'}{' '}
                <code className="mono-text">{pendingDelete.relativePath}</code> 移入废纸篓？
              </div>
            )}
            <div className="filetree-delete-confirm-actions">
              <button
                ref={deleteCancelBtnRef}
                type="button"
                data-testid="filetree-delete-cancel-btn"
                className="filetree-confirm-btn"
                disabled={actionBusy}
                onClick={() => {
                  pendingDeleteRef.current = null;
                  setPendingDelete(null);
                }}
              >
                取消
              </button>
              {pendingDelete.trashFailed ? (
                <button
                  type="button"
                  data-testid="filetree-permanent-delete-confirm-btn"
                  className="filetree-confirm-btn danger"
                  disabled={actionBusy}
                  onClick={() => void confirmDelete(true)}
                >
                  永久删除（不可恢复）
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="filetree-delete-confirm-btn"
                  className="filetree-confirm-btn danger"
                  disabled={actionBusy}
                  onClick={() => void confirmDelete(false)}
                >
                  删除
                </button>
              )}
            </div>
          </div>
        )}

      <div className="filetree-body" role="tree" data-testid="filetree-mounts-list">
        {!activeCage ? (
          <div className="filetree-empty-card">
            请先在左侧选择或新建 Google 账号锁区笼子。
          </div>
        ) : activeCage.profile.workspaceMounts.length === 0 ? (
          <div className="filetree-empty-card" data-testid="filetree-empty-mounts">
            <div className="filetree-empty-title">尚未授权本地项目目录</div>
            <p className="filetree-empty-desc">
              每个笼子仅能访问显式挂载到 <code>/workspace/&lt;项目&gt;</code>{' '}
              的目录，跨笼与宿主机 <code>~</code> 物理隔离。
            </p>
          </div>
        ) : (
          activeCage.profile.workspaceMounts.map((ws) => {
            const scopeKey = makeScopeKey(activeCage.id, ws.id);
            const expandedList = expandedByScope[scopeKey] ?? [''];
            const expandedSet = new Set(expandedList);
            const isRootExpanded = expandedSet.has('');
            const scopeEntries = entriesByScope[scopeKey] ?? {};

            return (
              <div
                key={ws.id}
                className="filetree-mount-section"
                data-testid={`filetree-mount-item-${ws.name}`}
                data-mount-id={ws.id}
                data-mount-expanded={String(isRootExpanded)}
              >
                <div
                  className="filetree-mount-header"
                  data-testid={`filetree-mount-header-${ws.name}`}
                  onContextMenu={(e) =>
                    void handleMountRootContextMenu(e, activeCage.id, ws)
                  }
                >
                  <button
                    type="button"
                    data-testid={`filetree-mount-toggle-${ws.name}`}
                    className="filetree-mount-toggle-btn"
                    onClick={() => handleToggleMountRoot(activeCage.id, ws.id)}
                    title={`${ws.name} · 笼内映射 /workspace/${ws.name}\n宿主机路径: ${ws.hostPath}`}
                  >
                    <span className="filetree-chevron">
                      {isRootExpanded ? (
                        <IconChevronDown size={10} />
                      ) : (
                        <IconChevronRight size={10} />
                      )}
                    </span>
                    <span className="filetree-folder-icon">
                      <IconFolder size={13.5} open={isRootExpanded} />
                    </span>
                    <span
                      className="filetree-mount-name"
                      data-testid={`filetree-mount-name-${ws.name}`}
                    >
                      {ws.name}
                    </span>
                    {ws.readOnly && (
                      <span className="filetree-ro-quiet mono-text">只读</span>
                    )}
                  </button>

                  <div className="filetree-root-actions">
                    <button
                      type="button"
                      data-testid={`filetree-root-new-file-${ws.name}`}
                      className="filetree-mini-action-btn"
                      disabled={ws.readOnly}
                      onClick={() =>
                        startInlineCreate(activeCage.id, ws.id, '', 'file')
                      }
                      title="在项目根目录新建文件"
                    >
                      <IconFilePlus size={12} />
                    </button>
                    <button
                      type="button"
                      data-testid={`filetree-root-new-dir-${ws.name}`}
                      className="filetree-mini-action-btn"
                      disabled={ws.readOnly}
                      onClick={() =>
                        startInlineCreate(activeCage.id, ws.id, '', 'directory')
                      }
                      title="在项目根目录新建文件夹"
                    >
                      <IconFolderPlus size={12} />
                    </button>
                    <button
                      type="button"
                      data-testid={`filetree-root-refresh-${ws.name}`}
                      className="filetree-mini-action-btn"
                      onClick={() => void handleRefreshMount(activeCage.id, ws.id)}
                      title="刷新此项目文件树"
                    >
                      <IconRefresh size={11.5} />
                    </button>
                    <button
                      type="button"
                      data-testid={`filetree-root-reveal-${ws.name}`}
                      className="filetree-mini-action-btn"
                      onClick={() => void handleRevealInFinder(activeCage.id, ws.id, '')}
                      title="在 Finder 中显示项目根目录"
                    >
                      <IconExternal size={11.5} />
                    </button>
                  </div>
                </div>

                <div
                  className="filetree-mount-subpath mono-text"
                  title={`宿主机路径: ${ws.hostPath}`}
                >
                  /workspace/{ws.name}
                </div>

                {isRootExpanded &&
                  renderDirectoryChildren(
                    activeCage.id,
                    ws,
                    '',
                    0,
                    expandedSet,
                    scopeEntries
                  )}
              </div>
            );
          })
        )}
      </div>

      <div className="filetree-footer" data-testid="filetree-footer">
        <button
          type="button"
          data-testid="filetree-add-mount-btn"
          className="filetree-mount-btn"
          disabled={!activeCage || mountingDirQuick}
          onClick={onQuickMountDirectory}
          title="选择本地项目文件夹并通过 VirtioFS 隔离挂载至当前笼子 /workspace/<名称>"
        >
          <IconPlus size={12} />
          <span>{mountingDirQuick ? '授权挂载中…' : '挂载本地目录'}</span>
        </button>
      </div>
    </aside>
  );
}
