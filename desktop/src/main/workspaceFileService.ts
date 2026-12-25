import { shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_WORKSPACE_READ_FILE_BYTES,
  WORKSPACE_BINARY_SNIFF_BYTES,
  type CageId,
  type WorkspaceFsChangedEvent,
  type WorkspaceFsCreateInput,
  type WorkspaceFsDeleteInput,
  type WorkspaceFsDeleteResult,
  type WorkspaceFsEntry,
  type WorkspaceFsListDirInput,
  type WorkspaceFsReadFileInput,
  type WorkspaceFsReadFileResult,
  type WorkspaceFsRenameInput,
  type WorkspaceFsRevealInput,
  type WorkspaceFsRevealResult,
  type WorkspaceFsWriteFileInput,
  type WorkspaceFsWriteFileResult,
  type WorkspaceMount
} from '../shared/types';
import type { CageProfileStore } from './cageProfileStore';

export const ATOMIC_TEMP_FILE_PREFIX = '.gulugulu-atomic-';

export const DEFAULT_IGNORED_FS_NAMES = new Set<string>([
  '.git',
  'node_modules',
  '.DS_Store',
  '__pycache__',
  '.build'
]);

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
});

const DEFAULT_DEBOUNCE_MS = 45;
const DEFAULT_MAX_WAIT_MS = 90;

export interface InterceptedFinderRevealRecord {
  cageId: CageId;
  mountId: string;
  relativePath: string;
  hostPath: string;
  timestampMs: number;
}

export interface WorkspaceWatcherDiagnostic {
  key: string;
  cageId: CageId;
  mountId: string;
  mountName: string;
  hostRealPath: string;
}

interface ManagedMountWatcher {
  key: string;
  cageId: CageId;
  mountId: string;
  mountName: string;
  hostRealPath: string;
  watcher: fs.FSWatcher;
  closed: boolean;
  debounceTimer: NodeJS.Timeout | null;
  maxWaitTimer: NodeJS.Timeout | null;
  pendingPaths: Set<string>;
  pendingWildcard: boolean;
}

interface ResolvedExistingTarget {
  lexicalPath: string;
  realPath: string;
  lstat: fs.Stats;
  targetStat: fs.Stats;
  isSymlink: boolean;
}

export interface WorkspaceFileServiceOptions {
  profileStore: CageProfileStore;
  onFsChanged: (event: WorkspaceFsChangedEvent) => void;
  trashItem?: (fullPath: string) => Promise<void>;
  interceptRevealInFinder?: boolean;
  debounceMs?: number;
  maxWaitMs?: number;
}

export interface InspectedTextEncodingResult {
  isBinary: boolean;
  isUtf8: boolean;
  detectedEncoding: string;
  content: string;
}

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true
});

function isAllowedTextControlCodeUnit(codeUnit: number): boolean {
  return codeUnit === 0x09 || codeUnit === 0x0a || codeUnit === 0x0d;
}

function tryDecodeUtf16Strict(
  buf: Buffer,
  encoding: 'utf-16le' | 'utf-16be',
  hasBom: boolean
): string | null {
  if (buf.length < 2 || buf.length % 2 !== 0) {
    return null;
  }
  const startOffset = hasBom ? 2 : 0;
  if (!hasBom && buf.length - startOffset < 2) {
    return null;
  }
  const littleEndian = encoding === 'utf-16le';
  let zeroHighOrLowCount = 0;
  for (let i = startOffset; i < buf.length; i += 2) {
    const u16 = littleEndian
      ? buf[i] | (buf[i + 1] << 8)
      : (buf[i] << 8) | buf[i + 1];
    if (u16 === 0x0000 || u16 === 0xfffe || u16 === 0xffff) {
      return null;
    }
    if (u16 < 0x20 && !isAllowedTextControlCodeUnit(u16)) {
      return null;
    }
    if ((u16 & 0xff00) === 0) {
      zeroHighOrLowCount += 1;
    }
  }
  if (!hasBom && zeroHighOrLowCount === 0) {
    return null;
  }
  try {
    const slice = hasBom ? buf.subarray(2) : buf;
    const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
    const decoded = decoder.decode(slice);
    if (decoded.includes('\u0000')) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function inspectWorkspaceBufferEncoding(buf: Buffer): InspectedTextEncodingResult {
  if (buf.length === 0) {
    return {
      isBinary: false,
      isUtf8: true,
      detectedEncoding: 'UTF-8',
      content: ''
    };
  }

  // 1. Explicit UTF-16LE / UTF-16BE BOM check (excluding UTF-32LE `FF FE 00 00` / UTF-32BE `00 00 FE FF`)
  const isUtf32LeBom =
    buf.length >= 4 &&
    buf[0] === 0xff &&
    buf[1] === 0xfe &&
    buf[2] === 0x00 &&
    buf[3] === 0x00;
  if (!isUtf32LeBom && buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    const utf16LeText = tryDecodeUtf16Strict(buf, 'utf-16le', true);
    if (utf16LeText !== null) {
      return {
        isBinary: false,
        isUtf8: false,
        detectedEncoding: 'UTF-16LE',
        content: utf16LeText
      };
    }
  }

  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const utf16BeText = tryDecodeUtf16Strict(buf, 'utf-16be', true);
    if (utf16BeText !== null) {
      return {
        isBinary: false,
        isUtf8: false,
        detectedEncoding: 'UTF-16BE',
        content: utf16BeText
      };
    }
  }

  // 2. NUL-byte check: distinguish BOM-less UTF-16LE/BE text from binary files (PNG, ELF, Mach-O, etc.)
  const sniffLen = Math.min(buf.length, WORKSPACE_BINARY_SNIFF_BYTES);
  const hasNulInSniff = sniffLen > 0 && buf.subarray(0, sniffLen).includes(0x00);
  if (hasNulInSniff) {
    const bomlessLe = tryDecodeUtf16Strict(buf, 'utf-16le', false);
    if (bomlessLe !== null) {
      return {
        isBinary: false,
        isUtf8: false,
        detectedEncoding: 'UTF-16LE',
        content: bomlessLe
      };
    }
    const bomlessBe = tryDecodeUtf16Strict(buf, 'utf-16be', false);
    if (bomlessBe !== null) {
      return {
        isBinary: false,
        isUtf8: false,
        detectedEncoding: 'UTF-16BE',
        content: bomlessBe
      };
    }
    return {
      isBinary: true,
      isUtf8: false,
      detectedEncoding: 'BINARY',
      content: ''
    };
  }

  // 3. Strict UTF-8 validation (`fatal: true`) — NEVER silently coerce invalid UTF-8 bytes into U+FFFD!
  try {
    const utf8Content = STRICT_UTF8_DECODER.decode(buf);
    return {
      isBinary: false,
      isUtf8: true,
      detectedEncoding: 'UTF-8',
      content: utf8Content
    };
  } catch {
    // Fall through to legacy non-UTF-8 text detection
  }

  // 4. Lossless GBK / GB18030 / Legacy single-byte preview decoding for Read-Only Encoding Protection
  try {
    const gb18030Text = new TextDecoder('gb18030', { fatal: true }).decode(buf);
    let label = 'GB18030';
    try {
      new TextDecoder('gbk', { fatal: true }).decode(buf);
      label = 'GBK / GB18030';
    } catch {
      label = 'GB18030';
    }
    return {
      isBinary: false,
      isUtf8: false,
      detectedEncoding: label,
      content: gb18030Text
    };
  } catch {
    const latinPreview = new TextDecoder('windows-1252').decode(buf);
    return {
      isBinary: false,
      isUtf8: false,
      detectedEncoding: '非 UTF-8 (Latin-1 / 其他编码)',
      content: latinPreview
    };
  }
}

export function isRealPathInsideRoot(candidateRealPath: string, rootRealPath: string): boolean {
  if (candidateRealPath === rootRealPath) {
    return true;
  }
  const prefix = rootRealPath.endsWith(path.sep) ? rootRealPath : `${rootRealPath}${path.sep}`;
  return candidateRealPath.startsWith(prefix);
}

export function shouldIgnoreWorkspaceRelativePath(relativePath: string): boolean {
  if (!relativePath) {
    return false;
  }
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) {
    return false;
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (DEFAULT_IGNORED_FS_NAMES.has(seg) || seg.startsWith(ATOMIC_TEMP_FILE_PREFIX)) {
      return true;
    }
  }
  return false;
}

export function validateSingleEntryName(rawName: unknown): string {
  if (typeof rawName !== 'string') {
    throw new Error('Entry name must be a string');
  }
  if (rawName.includes('\0')) {
    throw new Error('Security violation: null byte in entry name');
  }
  if (rawName.length === 0 || rawName.trim().length === 0) {
    throw new Error('Entry name must not be empty');
  }
  if (rawName === '.' || rawName === '..') {
    throw new Error(`Security violation: reserved entry name '${rawName}' is not allowed`);
  }
  if (rawName.includes('/') || rawName.includes('\\')) {
    throw new Error(`Invalid entry name '${rawName}': path separators are not allowed`);
  }
  if (Buffer.byteLength(rawName, 'utf8') > 255) {
    throw new Error('Entry name exceeds 255 UTF-8 bytes');
  }
  return rawName;
}

export function parseSafeRelativeSegments(
  rawRelativePath: unknown,
  options: { allowEmpty: boolean }
): { segments: string[]; normalizedRelativePath: string } {
  if (rawRelativePath === undefined || rawRelativePath === null) {
    if (options.allowEmpty) {
      return { segments: [], normalizedRelativePath: '' };
    }
    throw new Error('relativePath is required');
  }
  if (typeof rawRelativePath !== 'string') {
    throw new Error('relativePath must be a string');
  }
  if (rawRelativePath.includes('\0')) {
    throw new Error('Security violation: null byte in relativePath');
  }
  if (
    rawRelativePath.startsWith('/') ||
    rawRelativePath.startsWith('\\') ||
    rawRelativePath === '~' ||
    rawRelativePath.startsWith('~/') ||
    path.isAbsolute(rawRelativePath)
  ) {
    throw new Error(`Security violation: absolute path '${rawRelativePath}' is forbidden`);
  }
  if (rawRelativePath.includes('\\')) {
    throw new Error(`Security violation: backslash path separator in '${rawRelativePath}' is forbidden`);
  }

  if (rawRelativePath === '' || rawRelativePath === '.') {
    if (options.allowEmpty) {
      return { segments: [], normalizedRelativePath: '' };
    }
    throw new Error(
      'Security violation: operation cannot target the authorized workspace mount root'
    );
  }

  const segments = rawRelativePath.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(
        `Security violation: path traversal or invalid segment in '${rawRelativePath}'`
      );
    }
    validateSingleEntryName(seg);
  }

  return {
    segments,
    normalizedRelativePath: segments.join('/')
  };
}

function resolveDeepestExistingRealPrefix(candidateAbsPath: string): string {
  const normalized = path.resolve(candidateAbsPath);
  const trailingParts: string[] = [];
  let probe = normalized;

  while (true) {
    try {
      const realExisting = fs.realpathSync(probe);
      return trailingParts.length > 0
        ? path.resolve(realExisting, ...trailingParts.reverse())
        : realExisting;
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) {
        return normalized;
      }
      trailingParts.push(path.basename(probe));
      probe = parent;
    }
  }
}

export class WorkspaceFileService {
  private readonly profileStore: CageProfileStore;
  private readonly onFsChanged: (event: WorkspaceFsChangedEvent) => void;
  private trashItemFn: (fullPath: string) => Promise<void>;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private interceptRevealInFinder: boolean;
  private writeLockedForQuitOrUpdate = false;
  private disposed = false;

  private activeWatchedCageId: CageId | null = null;
  private readonly watchers = new Map<string, ManagedMountWatcher>();
  private readonly interceptedFinderReveals: InterceptedFinderRevealRecord[] = [];

  constructor(options: WorkspaceFileServiceOptions) {
    this.profileStore = options.profileStore;
    this.onFsChanged = options.onFsChanged;
    this.trashItemFn = options.trashItem ?? ((fullPath: string) => shell.trashItem(fullPath));
    this.interceptRevealInFinder = Boolean(options.interceptRevealInFinder);
    this.debounceMs = Math.max(15, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.maxWaitMs = Math.max(this.debounceMs, options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS);
  }

  public setTrashItemImplementation(fn?: (fullPath: string) => Promise<void>): void {
    this.trashItemFn = fn ?? ((fullPath: string) => shell.trashItem(fullPath));
  }

  public setInterceptRevealInFinder(enabled: boolean): void {
    this.interceptRevealInFinder = Boolean(enabled);
  }

  public setWriteLockedForQuitOrUpdate(locked: boolean): void {
    this.writeLockedForQuitOrUpdate = Boolean(locked);
  }

  public isWriteLockedForQuitOrUpdate(): boolean {
    return this.writeLockedForQuitOrUpdate;
  }

  private assertNotWriteLocked(): void {
    if (this.writeLockedForQuitOrUpdate) {
      throw new Error(
        'EDITOR_WRITE_LOCKED: 正在执行应用退出或原位升级，已锁定文件写入以保护数据完整'
      );
    }
  }

  public getInterceptedFinderReveals(): InterceptedFinderRevealRecord[] {
    return [...this.interceptedFinderReveals];
  }

  public clearInterceptedFinderReveals(): void {
    this.interceptedFinderReveals.length = 0;
  }

  public getActiveWatcherCount(): number {
    return this.watchers.size;
  }

  public getActiveWatcherCountForCage(cageId: CageId): number {
    let count = 0;
    for (const entry of this.watchers.values()) {
      if (entry.cageId === cageId && !entry.closed) {
        count += 1;
      }
    }
    return count;
  }

  public getWatcherDiagnostics(): WorkspaceWatcherDiagnostic[] {
    const list: WorkspaceWatcherDiagnostic[] = [];
    for (const entry of this.watchers.values()) {
      if (!entry.closed) {
        list.push({
          key: entry.key,
          cageId: entry.cageId,
          mountId: entry.mountId,
          mountName: entry.mountName,
          hostRealPath: entry.hostRealPath
        });
      }
    }
    return list;
  }

  /**
   * Synchronizes macOS native FSEvents (`fs.watch(..., { recursive: true })`) watchers so ONLY
   * the currently active cage's authorized `workspaceMounts` are watched.
   * Immediately closes and cleans up watchers from any inactive/removed cages or unmounted directories.
   */
  public syncWatchersForActiveCage(activeCageId: CageId | null | undefined): void {
    if (this.disposed) {
      return;
    }
    const targetCageId = (activeCageId ?? '').trim() || null;
    this.activeWatchedCageId = targetCageId;

    const desiredByKey = new Map<
      string,
      { cageId: CageId; mount: WorkspaceMount; hostRealPath: string }
    >();

    if (targetCageId) {
      const profile = this.profileStore.getProfile(targetCageId);
      if (profile) {
        for (const mount of profile.workspaceMounts) {
          try {
            if (!fs.existsSync(mount.hostPath)) {
              continue;
            }
            const realRoot = fs.realpathSync(mount.hostPath);
            const st = fs.statSync(realRoot);
            if (!st.isDirectory()) {
              continue;
            }
            const key = `${targetCageId}::${mount.id}`;
            desiredByKey.set(key, {
              cageId: targetCageId,
              mount,
              hostRealPath: realRoot
            });
          } catch {
            // Skip inaccessible or temporarily missing host directories cleanly
          }
        }
      }
    }

    // 1. Close & purge any watcher no longer belonging to the active cage's current mounts
    for (const [key, existing] of [...this.watchers.entries()]) {
      const desired = desiredByKey.get(key);
      if (!desired || desired.hostRealPath !== existing.hostRealPath) {
        this.closeWatcherEntry(existing);
        this.watchers.delete(key);
      }
    }

    // 2. Start macOS FSEvents recursive watchers for any newly active authorized mounts
    for (const [key, desired] of desiredByKey.entries()) {
      if (this.watchers.has(key)) {
        continue;
      }
      this.startMountWatcher(key, desired.cageId, desired.mount, desired.hostRealPath);
    }
  }

  public refreshWatchers(): void {
    this.syncWatchersForActiveCage(this.activeWatchedCageId);
  }

  public dispose(): void {
    this.disposed = true;
    this.activeWatchedCageId = null;
    for (const entry of [...this.watchers.values()]) {
      this.closeWatcherEntry(entry);
    }
    this.watchers.clear();
  }

  private startMountWatcher(
    key: string,
    cageId: CageId,
    mount: WorkspaceMount,
    hostRealPath: string
  ): void {
    let watcher: fs.FSWatcher;
    try {
      watcher = fs.watch(
        hostRealPath,
        { recursive: true, persistent: false },
        (_eventType, rawFilename) => {
          this.handleRawWatchEvent(entry, rawFilename);
        }
      );
    } catch {
      return;
    }

    const entry: ManagedMountWatcher = {
      key,
      cageId,
      mountId: mount.id,
      mountName: mount.name,
      hostRealPath,
      watcher,
      closed: false,
      debounceTimer: null,
      maxWaitTimer: null,
      pendingPaths: new Set<string>(),
      pendingWildcard: false
    };

    watcher.on('error', () => {
      this.closeWatcherEntry(entry);
      this.watchers.delete(key);
    });

    this.watchers.set(key, entry);
  }

  private handleRawWatchEvent(
    entry: ManagedMountWatcher,
    rawFilename: string | Buffer | null | undefined
  ): void {
    if (this.disposed || entry.closed || this.activeWatchedCageId !== entry.cageId) {
      return;
    }

    if (rawFilename === null || rawFilename === undefined) {
      entry.pendingWildcard = true;
    } else {
      const filenameStr = Buffer.isBuffer(rawFilename)
        ? rawFilename.toString('utf8')
        : String(rawFilename);
      const normalized = filenameStr
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+|\/+$/g, '');

      if (!normalized) {
        entry.pendingWildcard = true;
      } else {
        if (shouldIgnoreWorkspaceRelativePath(normalized)) {
          return;
        }
        entry.pendingPaths.add(normalized);
      }
    }

    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
    }
    entry.debounceTimer = setTimeout(() => {
      this.flushMountWatcherEvents(entry);
    }, this.debounceMs);
    entry.debounceTimer.unref();

    if (!entry.maxWaitTimer) {
      entry.maxWaitTimer = setTimeout(() => {
        this.flushMountWatcherEvents(entry);
      }, this.maxWaitMs);
      entry.maxWaitTimer.unref();
    }
  }

  private flushMountWatcherEvents(entry: ManagedMountWatcher): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    if (entry.maxWaitTimer) {
      clearTimeout(entry.maxWaitTimer);
      entry.maxWaitTimer = null;
    }

    if (this.disposed || entry.closed || this.activeWatchedCageId !== entry.cageId) {
      entry.pendingPaths.clear();
      entry.pendingWildcard = false;
      return;
    }

    const changedPaths = [...entry.pendingPaths];
    const wildcard = entry.pendingWildcard;
    entry.pendingPaths.clear();
    entry.pendingWildcard = false;

    if (!wildcard && changedPaths.length === 0) {
      return;
    }

    const affectedDirsSet = new Set<string>();
    if (wildcard) {
      affectedDirsSet.add('');
      affectedDirsSet.add('*');
    }

    for (const rel of changedPaths) {
      const parent = path.posix.dirname(rel);
      affectedDirsSet.add(parent === '.' ? '' : parent);

      // On macOS FSEvents, directory-level coalesced events may report the directory path itself.
      const candidatePath = path.join(entry.hostRealPath, ...rel.split('/'));
      try {
        const lst = fs.lstatSync(candidatePath);
        if (lst.isDirectory()) {
          affectedDirsSet.add(rel);
        }
      } catch {
        // Entry was deleted or transient; renderer also matches expanded dirs against changedRelativePaths
      }
    }

    this.onFsChanged({
      cageId: entry.cageId,
      mountId: entry.mountId,
      changedRelativePaths: changedPaths.sort(),
      affectedDirs: [...affectedDirsSet].sort(),
      eventAtMs: Date.now()
    });
  }

  private closeWatcherEntry(entry: ManagedMountWatcher): void {
    if (entry.closed) {
      return;
    }
    entry.closed = true;
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    if (entry.maxWaitTimer) {
      clearTimeout(entry.maxWaitTimer);
      entry.maxWaitTimer = null;
    }
    entry.pendingPaths.clear();
    entry.pendingWildcard = false;
    try {
      entry.watcher.removeAllListeners();
      entry.watcher.close();
    } catch {
      // Ignore double-close
    }
  }

  // ===========================================================================
  // Authorization & Symlink Boundary Guardrails
  // ===========================================================================

  private requireAuthorizedMount(
    cageId: CageId,
    mountId: string,
    requireWritable: boolean
  ): { mount: WorkspaceMount; mountRootRealPath: string } {
    const cleanCageId = typeof cageId === 'string' ? cageId.trim() : '';
    const cleanMountId = typeof mountId === 'string' ? mountId.trim() : '';
    if (!cleanCageId || !cleanMountId) {
      throw new Error('Security violation: cageId and mountId are required');
    }

    const profile = this.profileStore.getProfile(cleanCageId);
    if (!profile) {
      throw new Error(`Security violation: unknown cage '${cleanCageId}'`);
    }

    const mount = profile.workspaceMounts.find((m) => m.id === cleanMountId);
    if (!mount) {
      throw new Error(
        `Security violation: workspace mount '${cleanMountId}' is not authorized for cage '${cleanCageId}'`
      );
    }

    if (requireWritable && mount.readOnly) {
      throw new Error(
        `Permission denied: workspace mount '${mount.name}' is mounted read-only`
      );
    }

    if (!fs.existsSync(mount.hostPath)) {
      throw new Error(`Authorized workspace directory does not exist on host: ${mount.hostPath}`);
    }

    const mountRootRealPath = fs.realpathSync(mount.hostPath);
    const rootStat = fs.statSync(mountRootRealPath);
    if (!rootStat.isDirectory()) {
      throw new Error(
        `Authorized workspace root is not a directory: ${mountRootRealPath}`
      );
    }

    return { mount, mountRootRealPath };
  }

  /**
   * Verifies that a symbolic link at `symlinkLexicalPath` resolves strictly inside `mountRootRealPath`
   * (handling both live symlinks via `fs.realpathSync` and dangling symlinks via `fs.readlinkSync`
   * + deepest existing real prefix resolution).
   */
  private verifySymlinkStaysInsideRoot(
    symlinkLexicalPath: string,
    mountRootRealPath: string,
    displayRelPath: string
  ): string {
    try {
      const realTarget = fs.realpathSync(symlinkLexicalPath);
      if (!isRealPathInsideRoot(realTarget, mountRootRealPath)) {
        throw new Error(
          `Security violation: symlink '${displayRelPath}' escapes authorized workspace root`
        );
      }
      return realTarget;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        throw err;
      }
      // Broken / dangling symlink: inspect raw link target and resolve against parent realpath
      const rawLink = fs.readlinkSync(symlinkLexicalPath, 'utf8');
      if (rawLink.includes('\0')) {
        throw new Error(
          `Security violation: symlink '${displayRelPath}' contains null byte`
        );
      }
      const parentReal = fs.realpathSync(path.dirname(symlinkLexicalPath));
      const candidateTarget = path.isAbsolute(rawLink)
        ? path.resolve(rawLink)
        : path.resolve(parentReal, rawLink);
      const canonicalBrokenTarget = resolveDeepestExistingRealPrefix(candidateTarget);
      if (!isRealPathInsideRoot(canonicalBrokenTarget, mountRootRealPath)) {
        throw new Error(
          `Security violation: broken symlink '${displayRelPath}' escapes authorized workspace root`
        );
      }
      return canonicalBrokenTarget;
    }
  }

  private resolveExistingTargetStrict(
    mountRootRealPath: string,
    segments: string[]
  ): ResolvedExistingTarget {
    if (segments.length === 0) {
      const st = fs.statSync(mountRootRealPath);
      return {
        lexicalPath: mountRootRealPath,
        realPath: mountRootRealPath,
        lstat: st,
        targetStat: st,
        isSymlink: false
      };
    }

    let currentRealDir = mountRootRealPath;

    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const nextLexical = path.join(currentRealDir, seg);
      if (!isRealPathInsideRoot(nextLexical, mountRootRealPath)) {
        throw new Error('Security violation: path escapes authorized workspace root');
      }
      let lst: fs.Stats;
      try {
        lst = fs.lstatSync(nextLexical);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
          throw new Error(
            `Parent directory '${segments.slice(0, i + 1).join('/')}' does not exist`
          );
        }
        throw err;
      }

      const relSoFar = segments.slice(0, i + 1).join('/');
      if (lst.isSymbolicLink()) {
        this.verifySymlinkStaysInsideRoot(nextLexical, mountRootRealPath, relSoFar);
      }

      const nextReal = fs.realpathSync(nextLexical);
      if (!isRealPathInsideRoot(nextReal, mountRootRealPath)) {
        throw new Error(
          `Security violation: ancestor '${relSoFar}' escapes authorized workspace root`
        );
      }
      const nextStat = fs.statSync(nextReal);
      if (!nextStat.isDirectory()) {
        throw new Error(`Ancestor '${relSoFar}' is not a directory`);
      }
      currentRealDir = nextReal;
    }

    const leafName = segments[segments.length - 1];
    const finalLexicalPath = path.join(currentRealDir, leafName);
    if (!isRealPathInsideRoot(finalLexicalPath, mountRootRealPath)) {
      throw new Error('Security violation: target path escapes authorized workspace root');
    }

    const displayRel = segments.join('/');
    let finalLstat: fs.Stats;
    try {
      finalLstat = fs.lstatSync(finalLexicalPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error(`Target '${displayRel}' does not exist`);
      }
      throw err;
    }

    const isSymlink = finalLstat.isSymbolicLink();
    if (isSymlink) {
      const verifiedReal = this.verifySymlinkStaysInsideRoot(
        finalLexicalPath,
        mountRootRealPath,
        displayRel
      );
      let targetStat = finalLstat;
      try {
        targetStat = fs.statSync(verifiedReal);
      } catch {
        // Dangling in-root symlink keeps lstat metadata
      }
      return {
        lexicalPath: finalLexicalPath,
        realPath: verifiedReal,
        lstat: finalLstat,
        targetStat,
        isSymlink: true
      };
    }

    const finalRealPath = fs.realpathSync(finalLexicalPath);
    if (!isRealPathInsideRoot(finalRealPath, mountRootRealPath)) {
      throw new Error(
        `Security violation: target '${displayRel}' escapes authorized workspace root`
      );
    }

    return {
      lexicalPath: finalLexicalPath,
      realPath: finalRealPath,
      lstat: finalLstat,
      targetStat: finalLstat,
      isSymlink: false
    };
  }

  private resolveParentDirForNewEntry(
    mountRootRealPath: string,
    segments: string[]
  ): { parentRealDir: string; leafName: string; targetLexicalPath: string } {
    if (segments.length === 0) {
      throw new Error(
        'Security violation: operation cannot target the authorized workspace mount root'
      );
    }
    const parentSegments = segments.slice(0, -1);
    const leafName = validateSingleEntryName(segments[segments.length - 1]);
    const parentResolved = this.resolveExistingTargetStrict(
      mountRootRealPath,
      parentSegments
    );
    if (!parentResolved.targetStat.isDirectory()) {
      throw new Error(
        `Parent '${parentSegments.join('/')}' is not a directory`
      );
    }
    const parentRealDir = parentResolved.realPath;
    if (!isRealPathInsideRoot(parentRealDir, mountRootRealPath)) {
      throw new Error('Security violation: parent directory escapes workspace root');
    }
    const targetLexicalPath = path.join(parentRealDir, leafName);
    if (
      targetLexicalPath === mountRootRealPath ||
      !isRealPathInsideRoot(targetLexicalPath, mountRootRealPath)
    ) {
      throw new Error('Security violation: target path escapes workspace root');
    }

    return { parentRealDir, leafName, targetLexicalPath };
  }

  private assertDestinationDoesNotExistOrEscapes(
    targetLexicalPath: string,
    mountRootRealPath: string,
    displayRelPath: string
  ): void {
    let existingLstat: fs.Stats | null = null;
    try {
      existingLstat = fs.lstatSync(targetLexicalPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return;
      }
      throw err;
    }

    if (existingLstat.isSymbolicLink()) {
      // Throws a security violation if existing symlink points outside mountRootRealPath
      this.verifySymlinkStaysInsideRoot(
        targetLexicalPath,
        mountRootRealPath,
        displayRelPath
      );
    }
    throw new Error(`Entry '${displayRelPath}' already exists`);
  }

  private buildFsEntryFromResolved(
    name: string,
    relativePath: string,
    resolved: ResolvedExistingTarget
  ): WorkspaceFsEntry {
    const isDir = resolved.targetStat.isDirectory();
    return {
      name,
      relativePath,
      kind: isDir ? 'directory' : 'file',
      sizeBytes: isDir ? 0 : resolved.targetStat.size,
      mtimeMs: Math.round(resolved.targetStat.mtimeMs),
      isSymlink: resolved.isSymlink
    };
  }

  private emitImmediateLocalMutation(
    cageId: CageId,
    mountId: string,
    changedRelativePaths: string[]
  ): void {
    if (this.disposed || this.activeWatchedCageId !== cageId) {
      return;
    }
    const affectedDirs = new Set<string>();
    for (const rel of changedRelativePaths) {
      const parent = path.posix.dirname(rel);
      affectedDirs.add(parent === '.' ? '' : parent);
    }
    this.onFsChanged({
      cageId,
      mountId,
      changedRelativePaths,
      affectedDirs: [...affectedDirs].sort(),
      eventAtMs: Date.now()
    });
  }

  // ===========================================================================
  // Public Workspace FS Operations (IPC Handlers)
  // ===========================================================================

  public listDir(input: WorkspaceFsListDirInput): WorkspaceFsEntry[] {
    const { mountRootRealPath } = this.requireAuthorizedMount(
      input.cageId,
      input.mountId,
      false
    );
    const { segments, normalizedRelativePath } = parseSafeRelativeSegments(
      input.relativePath ?? '',
      { allowEmpty: true }
    );

    const resolvedDir = this.resolveExistingTargetStrict(mountRootRealPath, segments);
    if (!resolvedDir.targetStat.isDirectory()) {
      throw new Error(`'${normalizedRelativePath}' is not a directory`);
    }

    const dirents = fs.readdirSync(resolvedDir.realPath, { withFileTypes: true });
    const entries: WorkspaceFsEntry[] = [];

    for (const dirent of dirents) {
      const entryName = dirent.name;
      if (
        DEFAULT_IGNORED_FS_NAMES.has(entryName) ||
        entryName.startsWith(ATOMIC_TEMP_FILE_PREFIX)
      ) {
        continue;
      }

      const entryRelPath = normalizedRelativePath
        ? `${normalizedRelativePath}/${entryName}`
        : entryName;
      const entryLexicalPath = path.join(resolvedDir.realPath, entryName);

      let lst: fs.Stats;
      try {
        lst = fs.lstatSync(entryLexicalPath);
      } catch {
        // Raced with concurrent deletion
        continue;
      }

      if (lst.isSymbolicLink()) {
        // Safe listing: only expose target directory/file stats if symlink stays strictly inside mountRootRealPath;
        // never traverse or leak host metadata of external symlinks during parent directory listing.
        let kind: 'directory' | 'file' = 'file';
        let sizeBytes = lst.size;
        let mtimeMs = Math.round(lst.mtimeMs);
        try {
          const symReal = fs.realpathSync(entryLexicalPath);
          if (isRealPathInsideRoot(symReal, mountRootRealPath)) {
            const symTargetStat = fs.statSync(symReal);
            kind = symTargetStat.isDirectory() ? 'directory' : 'file';
            sizeBytes = kind === 'directory' ? 0 : symTargetStat.size;
            mtimeMs = Math.round(symTargetStat.mtimeMs);
          }
        } catch {
          // Broken or unresolvable symlink stays a non-expandable file node with lstat info
        }

        entries.push({
          name: entryName,
          relativePath: entryRelPath,
          kind,
          sizeBytes,
          mtimeMs,
          isSymlink: true
        });
        continue;
      }

      const isDir = lst.isDirectory();
      entries.push({
        name: entryName,
        relativePath: entryRelPath,
        kind: isDir ? 'directory' : 'file',
        sizeBytes: isDir ? 0 : lst.size,
        mtimeMs: Math.round(lst.mtimeMs),
        isSymlink: false
      });
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === 'directory' ? -1 : 1;
      }
      const cmp = NATURAL_COLLATOR.compare(a.name, b.name);
      if (cmp !== 0) {
        return cmp;
      }
      return a.name.localeCompare(b.name);
    });

    return entries;
  }

  public createFile(input: WorkspaceFsCreateInput): WorkspaceFsEntry {
    this.assertNotWriteLocked();
    const { mountRootRealPath } = this.requireAuthorizedMount(
      input.cageId,
      input.mountId,
      true
    );
    const { segments, normalizedRelativePath } = parseSafeRelativeSegments(
      input.relativePath,
      { allowEmpty: false }
    );
    const { leafName, targetLexicalPath } = this.resolveParentDirForNewEntry(
      mountRootRealPath,
      segments
    );

    this.assertDestinationDoesNotExistOrEscapes(
      targetLexicalPath,
      mountRootRealPath,
      normalizedRelativePath
    );

    // Atomic O_CREAT | O_EXCL creation prevents TOCTOU races and silent overwrites
    const fd = fs.openSync(targetLexicalPath, 'wx', 0o644);
    fs.closeSync(fd);

    const createdResolved = this.resolveExistingTargetStrict(mountRootRealPath, segments);
    this.emitImmediateLocalMutation(input.cageId, input.mountId, [normalizedRelativePath]);
    return this.buildFsEntryFromResolved(
      leafName,
      normalizedRelativePath,
      createdResolved
    );
  }

  public createDir(input: WorkspaceFsCreateInput): WorkspaceFsEntry {
    this.assertNotWriteLocked();
    const { mountRootRealPath } = this.requireAuthorizedMount(
      input.cageId,
      input.mountId,
      true
    );
    const { segments, normalizedRelativePath } = parseSafeRelativeSegments(
      input.relativePath,
      { allowEmpty: false }
    );
    const { leafName, targetLexicalPath } = this.resolveParentDirForNewEntry(
      mountRootRealPath,
      segments
    );

    this.assertDestinationDoesNotExistOrEscapes(
      targetLexicalPath,
      mountRootRealPath,
      normalizedRelativePath
    );

    fs.mkdirSync(targetLexicalPath, { mode: 0o755 });

    const createdResolved = this.resolveExistingTargetStrict(mountRootRealPath, segments);
    this.emitImmediateLocalMutation(input.cageId, input.mountId, [normalizedRelativePath]);
    return this.buildFsEntryFromResolved(
      leafName,
      normalizedRelativePath,
      createdResolved
    );
  }

  public renameEntry(input: WorkspaceFsRenameInput): WorkspaceFsEntry {
    this.assertNotWriteLocked();
    const { mountRootRealPath } = this.requireAuthorizedMount(
      input.cageId,
      input.mountId,
      true
    );
    const srcParsed = parseSafeRelativeSegments(input.relativePath, {
      allowEmpty: false
    });
    const srcResolved = this.resolveExistingTargetStrict(
      mountRootRealPath,
      srcParsed.segments
    );

    if (
      srcResolved.lexicalPath === mountRootRealPath ||
      srcResolved.realPath === mountRootRealPath
    ) {
      throw new Error(
        'Security violation: cannot rename authorized workspace mount root'
      );
    }

    let destRawRel: string;
    if (typeof input.newRelativePath === 'string' && input.newRelativePath.length > 0) {
      destRawRel = input.newRelativePath;
    } else if (typeof input.newName === 'string') {
      const validLeaf = validateSingleEntryName(input.newName);
      const parentRel = path.posix.dirname(srcParsed.normalizedRelativePath);
      destRawRel = parentRel === '.' ? validLeaf : `${parentRel}/${validLeaf}`;
    } else {
      throw new Error('Either newName or newRelativePath is required for rename');
    }

    const dstParsed = parseSafeRelativeSegments(destRawRel, {
      allowEmpty: false
    });

    if (dstParsed.normalizedRelativePath === srcParsed.normalizedRelativePath) {
      return this.buildFsEntryFromResolved(
        dstParsed.segments[dstParsed.segments.length - 1],
        dstParsed.normalizedRelativePath,
        srcResolved
      );
    }

    const { leafName: dstLeafName, targetLexicalPath: dstLexicalPath } =
      this.resolveParentDirForNewEntry(mountRootRealPath, dstParsed.segments);

    // Prevent moving a directory into a subdirectory of itself
    if (
      srcResolved.targetStat.isDirectory() &&
      isRealPathInsideRoot(path.dirname(dstLexicalPath), srcResolved.realPath)
    ) {
      throw new Error('Cannot move a directory inside itself');
    }

    // Check destination collisions (while permitting APFS case-only rename of the exact same inode)
    let dstExistingLstat: fs.Stats | null = null;
    try {
      dstExistingLstat = fs.lstatSync(dstLexicalPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }

    if (dstExistingLstat) {
      if (dstExistingLstat.isSymbolicLink()) {
        this.verifySymlinkStaysInsideRoot(
          dstLexicalPath,
          mountRootRealPath,
          dstParsed.normalizedRelativePath
        );
      }
      const isCaseOnlySameInode =
        dstExistingLstat.dev === srcResolved.lstat.dev &&
        dstExistingLstat.ino === srcResolved.lstat.ino &&
        srcParsed.normalizedRelativePath.toLowerCase() ===
          dstParsed.normalizedRelativePath.toLowerCase();
      if (!isCaseOnlySameInode) {
        throw new Error(
          `Destination '${dstParsed.normalizedRelativePath}' already exists`
        );
      }
    }

    fs.renameSync(srcResolved.lexicalPath, dstLexicalPath);

    const renamedResolved = this.resolveExistingTargetStrict(
      mountRootRealPath,
      dstParsed.segments
    );
    this.emitImmediateLocalMutation(input.cageId, input.mountId, [
      srcParsed.normalizedRelativePath,
      dstParsed.normalizedRelativePath
    ]);

    return this.buildFsEntryFromResolved(
      dstLeafName,
      dstParsed.normalizedRelativePath,
      renamedResolved
    );
  }

  public async deleteEntry(
    input: WorkspaceFsDeleteInput
  ): Promise<WorkspaceFsDeleteResult> {
    this.assertNotWriteLocked();
    const { mountRootRealPath } = this.requireAuthorizedMount(
      input.cageId,
      input.mountId,
      true
    );
    const { segments, normalizedRelativePath } = parseSafeRelativeSegments(
      input.relativePath,
      { allowEmpty: false }
    );
    const resolved = this.resolveExistingTargetStrict(mountRootRealPath, segments);

    if (
      resolved.lexicalPath === mountRootRealPath ||
      (!resolved.isSymlink && resolved.realPath === mountRootRealPath)
    ) {
      throw new Error(
        'Security violation: deleting the authorized workspace mount root is strictly prohibited'
      );
    }

    const permanentDeleteConfirmed = input.permanentDeleteConfirmed === true;
    if (permanentDeleteConfirmed) {
      await fs.promises.rm(resolved.lexicalPath, {
        recursive: true,
        force: false
      });
      this.emitImmediateLocalMutation(input.cageId, input.mountId, [
        normalizedRelativePath
      ]);
      return {
        ok: true,
        deletedRelativePath: normalizedRelativePath,
        method: 'rm',
        trashFailed: false
      };
    }

    try {
      await this.trashItemFn(resolved.lexicalPath);
    } catch (trashErr) {
      // P0 Safety Redline: NEVER silently fall back to recursive `fs.promises.rm` when macOS Trash fails!
      // Keep the original file/directory 100% untouched on disk and return an explicit Chinese error.
      const rawReason =
        trashErr instanceof Error ? trashErr.message : String(trashErr);
      const errorMessage = `无法将「${normalizedRelativePath}」移入废纸篓（原文件/目录已完好保留，未执行任何删除）：${rawReason}`;
      return {
        ok: false,
        deletedRelativePath: normalizedRelativePath,
        trashFailed: true,
        trashError: rawReason,
        error: errorMessage
      };
    }

    this.emitImmediateLocalMutation(input.cageId, input.mountId, [normalizedRelativePath]);
    return {
      ok: true,
      deletedRelativePath: normalizedRelativePath,
      method: 'trash',
      trashFailed: false
    };
  }

  public revealInFinder(input: WorkspaceFsRevealInput): WorkspaceFsRevealResult {
    const { mountRootRealPath } = this.requireAuthorizedMount(
      input.cageId,
      input.mountId,
      false
    );
    const { segments, normalizedRelativePath } = parseSafeRelativeSegments(
      input.relativePath ?? '',
      { allowEmpty: true }
    );
    const resolved = this.resolveExistingTargetStrict(mountRootRealPath, segments);
    const revealedHostPath = resolved.isSymlink
      ? resolved.realPath
      : resolved.lexicalPath;

    if (!isRealPathInsideRoot(revealedHostPath, mountRootRealPath)) {
      throw new Error(
        'Security violation: target path escapes authorized workspace root'
      );
    }

    if (this.interceptRevealInFinder) {
      this.interceptedFinderReveals.push({
        cageId: input.cageId,
        mountId: input.mountId,
        relativePath: normalizedRelativePath,
        hostPath: revealedHostPath,
        timestampMs: Date.now()
      });
      return {
        ok: true,
        revealedHostPath,
        intercepted: true
      };
    }

    shell.showItemInFolder(revealedHostPath);
    return {
      ok: true,
      revealedHostPath,
      intercepted: false
    };
  }

  // ===========================================================================
  // Step 3.3: Safe Host File Read/Write + Binary/Size Guards + SHA-256 Lock
  // ===========================================================================

  private ensureParentDirStrict(
    mountRootRealPath: string,
    segments: string[],
    createMissingDirs: boolean
  ): { parentRealDir: string; leafName: string; targetLexicalPath: string } {
    if (!createMissingDirs) {
      return this.resolveParentDirForNewEntry(mountRootRealPath, segments);
    }

    if (segments.length === 0) {
      throw new Error(
        'Security violation: operation cannot target the authorized workspace mount root'
      );
    }

    const leafName = validateSingleEntryName(segments[segments.length - 1]);
    let currentRealDir = mountRootRealPath;

    for (let i = 0; i < segments.length - 1; i++) {
      const seg = validateSingleEntryName(segments[i]);
      const relSoFar = segments.slice(0, i + 1).join('/');
      const nextLexical = path.join(currentRealDir, seg);
      if (!isRealPathInsideRoot(nextLexical, mountRootRealPath)) {
        throw new Error('Security violation: path escapes authorized workspace root');
      }

      let lst: fs.Stats | null = null;
      try {
        lst = fs.lstatSync(nextLexical);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }

      if (!lst) {
        fs.mkdirSync(nextLexical, { mode: 0o755 });
      } else if (lst.isSymbolicLink()) {
        this.verifySymlinkStaysInsideRoot(nextLexical, mountRootRealPath, relSoFar);
      }

      const nextReal = fs.realpathSync(nextLexical);
      if (!isRealPathInsideRoot(nextReal, mountRootRealPath)) {
        throw new Error(
          `Security violation: ancestor '${relSoFar}' escapes authorized workspace root`
        );
      }
      const nextStat = fs.statSync(nextReal);
      if (!nextStat.isDirectory()) {
        throw new Error(`Ancestor '${relSoFar}' is not a directory`);
      }
      currentRealDir = nextReal;
    }

    const targetLexicalPath = path.join(currentRealDir, leafName);
    if (
      targetLexicalPath === mountRootRealPath ||
      !isRealPathInsideRoot(targetLexicalPath, mountRootRealPath)
    ) {
      throw new Error('Security violation: target path escapes workspace root');
    }

    return {
      parentRealDir: currentRealDir,
      leafName,
      targetLexicalPath
    };
  }

  public readFile(input: WorkspaceFsReadFileInput): WorkspaceFsReadFileResult {
    const { mountRootRealPath } = this.requireAuthorizedMount(
      input.cageId,
      input.mountId,
      false
    );
    const { segments, normalizedRelativePath } = parseSafeRelativeSegments(
      input.relativePath,
      { allowEmpty: false }
    );

    const resolved = this.resolveExistingTargetStrict(mountRootRealPath, segments);

    let targetStat = resolved.targetStat;
    if (resolved.isSymlink) {
      try {
        targetStat = fs.statSync(resolved.realPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
          throw new Error(`Target '${normalizedRelativePath}' does not exist`);
        }
        throw err;
      }
    }

    if (targetStat.isDirectory()) {
      throw new Error(`'${normalizedRelativePath}' is a directory, not a file`);
    }
    if (!targetStat.isFile()) {
      throw new Error(`'${normalizedRelativePath}' is not a regular file`);
    }

    const rawMax = Number(input.maxBytes);
    const maxBytes =
      Number.isFinite(rawMax) && rawMax > 0
        ? Math.min(20 * 1024 * 1024, Math.floor(rawMax))
        : MAX_WORKSPACE_READ_FILE_BYTES;

    const mtimeMs = Math.round(targetStat.mtimeMs);
    const statSizeBytes = targetStat.size;
    if (statSizeBytes > maxBytes) {
      return {
        content: '',
        mtimeMs,
        sizeBytes: statSizeBytes,
        sha256: '',
        isBinary: false,
        tooLarge: true
      };
    }

    const buf = fs.readFileSync(resolved.realPath);
    if (buf.length > maxBytes) {
      return {
        content: '',
        mtimeMs,
        sizeBytes: buf.length,
        sha256: '',
        isBinary: false,
        tooLarge: true
      };
    }

    const inspected = inspectWorkspaceBufferEncoding(buf);
    if (inspected.isBinary) {
      return {
        content: '',
        mtimeMs,
        sizeBytes: buf.length,
        sha256: '',
        isBinary: true,
        tooLarge: false,
        detectedEncoding: 'BINARY',
        nonUtf8ReadOnly: false
      };
    }

    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    if (!inspected.isUtf8) {
      const encodingWarning = `检测到非 UTF-8 文本编码（${inspected.detectedEncoding}），已自动进入只读编码保护模式，防止按 UTF-8 覆写破坏原文件字节。`;
      return {
        content: inspected.content,
        mtimeMs,
        sizeBytes: buf.length,
        sha256,
        isBinary: false,
        tooLarge: false,
        detectedEncoding: inspected.detectedEncoding,
        nonUtf8ReadOnly: true,
        encodingWarning
      };
    }

    return {
      content: inspected.content,
      mtimeMs,
      sizeBytes: buf.length,
      sha256,
      isBinary: false,
      tooLarge: false,
      detectedEncoding: 'UTF-8',
      nonUtf8ReadOnly: false
    };
  }

  private buildExistingFileConflictResult(params: {
    diskBuf: Buffer;
    mtimeMs: number;
    code: 'EEXIST' | 'SHA256_MISMATCH';
    recreatedOnDisk?: boolean;
    error?: string;
  }): WorkspaceFsWriteFileResult {
    const { diskBuf, mtimeMs, code, recreatedOnDisk, error } = params;
    const diskSha256 = crypto.createHash('sha256').update(diskBuf).digest('hex');
    const diskTooLarge = diskBuf.length > MAX_WORKSPACE_READ_FILE_BYTES;
    const diskInspected = !diskTooLarge
      ? inspectWorkspaceBufferEncoding(diskBuf)
      : null;
    const diskIsBinary = Boolean(diskInspected?.isBinary);
    const diskContent =
      diskInspected && !diskInspected.isBinary ? diskInspected.content : '';

    return {
      ok: false,
      conflict: true,
      code,
      ...(recreatedOnDisk ? { recreatedOnDisk: true } : {}),
      diskDeleted: false,
      diskContent,
      diskMtimeMs: Math.round(mtimeMs),
      diskSizeBytes: diskBuf.length,
      diskSha256,
      diskIsBinary,
      diskTooLarge,
      diskDetectedEncoding: diskInspected?.detectedEncoding,
      diskNonUtf8ReadOnly: Boolean(
        diskInspected && !diskInspected.isBinary && !diskInspected.isUtf8
      ),
      ...(error ? { error } : {})
    };
  }

  public writeFile(input: WorkspaceFsWriteFileInput): WorkspaceFsWriteFileResult {
    if (this.writeLockedForQuitOrUpdate) {
      return {
        ok: false,
        conflict: false,
        nonUtf8ReadOnly: false,
        editorLocked: true,
        error: '正在执行应用退出或原位升级，编辑器已锁定禁止新写入'
      };
    }
    if (!input || typeof input.content !== 'string') {
      throw new Error('File content must be a string');
    }
    const writeBuf = Buffer.from(input.content, 'utf8');
    if (writeBuf.length > 25 * 1024 * 1024) {
      throw new Error('File content exceeds maximum write limit (25 MB)');
    }

    const { mountRootRealPath } = this.requireAuthorizedMount(
      input.cageId,
      input.mountId,
      true
    );
    const { segments, normalizedRelativePath } = parseSafeRelativeSegments(
      input.relativePath,
      { allowEmpty: false }
    );

    const createIfMissing = input.createIfMissing === true;
    const forceOverwrite =
      !createIfMissing && (input.forceOverwrite === true || input.force === true);
    const { targetLexicalPath } = this.ensureParentDirStrict(
      mountRootRealPath,
      segments,
      createIfMissing || forceOverwrite
    );

    let existingLstat: fs.Stats | null = null;
    try {
      existingLstat = fs.lstatSync(targetLexicalPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }

    let writeTargetPath = targetLexicalPath;
    let existingTargetStat: fs.Stats | null = null;

    if (existingLstat) {
      if (existingLstat.isSymbolicLink()) {
        // Throws a security violation if symlink or broken symlink points outside mountRootRealPath
        const verifiedReal = this.verifySymlinkStaysInsideRoot(
          targetLexicalPath,
          mountRootRealPath,
          normalizedRelativePath
        );
        writeTargetPath = verifiedReal;
        try {
          existingTargetStat = fs.statSync(verifiedReal);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            throw err;
          }
          existingTargetStat = null;
        }
      } else {
        const finalReal = fs.realpathSync(targetLexicalPath);
        if (!isRealPathInsideRoot(finalReal, mountRootRealPath)) {
          throw new Error(
            `Security violation: target '${normalizedRelativePath}' escapes authorized workspace root`
          );
        }
        writeTargetPath = finalReal;
        existingTargetStat = existingLstat;
      }

      if (existingTargetStat && !createIfMissing) {
        if (existingTargetStat.isDirectory()) {
          throw new Error(`'${normalizedRelativePath}' is a directory, not a file`);
        }
        if (!existingTargetStat.isFile()) {
          throw new Error(`'${normalizedRelativePath}' is not a regular file`);
        }
      }
    }

    // P0-04 Exclusive Restore Guard (`createIfMissing: true` -> `O_CREAT | O_EXCL` / `'wx'`):
    // When restoring a file previously deleted from disk (`diskDeleted=true`), NEVER overwrite or
    // truncate any externally recreated same-named entry!
    if (createIfMissing) {
      if (existingLstat !== null) {
        const eexistMsg = `磁盘上已存在外部新建的同名文件「${normalizedRelativePath}」(EEXIST)，已阻止覆盖并完整保留外部新文件`;
        if (existingTargetStat && existingTargetStat.isFile()) {
          const recreatedBuf = fs.readFileSync(writeTargetPath);
          return this.buildExistingFileConflictResult({
            diskBuf: recreatedBuf,
            mtimeMs: existingTargetStat.mtimeMs,
            code: 'EEXIST',
            recreatedOnDisk: true,
            error: eexistMsg
          });
        }
        return {
          ok: false,
          conflict: true,
          code: 'EEXIST',
          recreatedOnDisk: true,
          diskDeleted: false,
          diskContent: '',
          diskMtimeMs: Math.round(existingLstat.mtimeMs),
          diskSizeBytes: 0,
          diskSha256: '',
          diskIsBinary: false,
          diskTooLarge: false,
          error: eexistMsg
        };
      }

      const writeDir = path.dirname(targetLexicalPath);
      if (!isRealPathInsideRoot(writeDir, mountRootRealPath)) {
        throw new Error(
          'Security violation: write directory escapes authorized workspace root'
        );
      }

      let exclFd: number | null = null;
      try {
        // Kernel-level `O_CREAT | O_EXCL | O_WRONLY` ('wx'): atomically fails with EEXIST on any TOCTOU race!
        exclFd = fs.openSync(targetLexicalPath, 'wx', 0o644);
        if (writeBuf.length > 0) {
          fs.writeSync(exclFd, writeBuf, 0, writeBuf.length, 0);
        }
        fs.fchmodSync(exclFd, 0o644);
        fs.fsyncSync(exclFd);
        fs.closeSync(exclFd);
        exclFd = null;
      } catch (err) {
        if (exclFd !== null) {
          try {
            fs.closeSync(exclFd);
          } catch {
            // Ignore close error
          }
          exclFd = null;
        }
        if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
          const eexistMsg = `磁盘上已存在外部新建的同名文件「${normalizedRelativePath}」(EEXIST)，已阻止覆盖并完整保留外部新文件`;
          try {
            const racedLstat = fs.lstatSync(targetLexicalPath);
            if (racedLstat.isFile()) {
              const racedReal = fs.realpathSync(targetLexicalPath);
              if (isRealPathInsideRoot(racedReal, mountRootRealPath)) {
                const recreatedBuf = fs.readFileSync(racedReal);
                return this.buildExistingFileConflictResult({
                  diskBuf: recreatedBuf,
                  mtimeMs: racedLstat.mtimeMs,
                  code: 'EEXIST',
                  recreatedOnDisk: true,
                  error: eexistMsg
                });
              }
            }
          } catch {
            // Fall back to empty conflict metadata if raced entry cannot be read as regular file
          }
          return {
            ok: false,
            conflict: true,
            code: 'EEXIST',
            recreatedOnDisk: true,
            diskDeleted: false,
            diskContent: '',
            diskMtimeMs: 0,
            diskSizeBytes: 0,
            diskSha256: '',
            diskIsBinary: false,
            diskTooLarge: false,
            error: eexistMsg
          };
        }
        throw err;
      }

      const afterCreatedStat = fs.statSync(targetLexicalPath);
      const createdSha256 = crypto.createHash('sha256').update(writeBuf).digest('hex');
      this.emitImmediateLocalMutation(input.cageId, input.mountId, [
        normalizedRelativePath
      ]);
      return {
        ok: true,
        conflict: false,
        mtimeMs: Math.round(afterCreatedStat.mtimeMs),
        sizeBytes: writeBuf.length,
        sha256: createdSha256
      };
    }

    // Existing disk bytes check:
    // 1. P1 Non-UTF-8 Lossless Encoding Guard: NEVER silently overwrite an existing non-UTF-8
    //    (GBK / GB18030 / UTF-16 / Binary) file with UTF-8 bytes unless explicitly opted in (`allowNonUtf8Overwrite === true`)!
    // 2. Optimistic Concurrency Lock Check (when forceOverwrite !== true and expectedSha256 is supplied).
    const expectedSha =
      typeof input.expectedSha256 === 'string'
        ? input.expectedSha256.trim().toLowerCase()
        : '';

    let existingDiskBuf: Buffer | null = null;
    if (existingTargetStat) {
      existingDiskBuf = fs.readFileSync(writeTargetPath);
      if (existingDiskBuf.length > 0 && input.allowNonUtf8Overwrite !== true) {
        const existingEncoding = inspectWorkspaceBufferEncoding(existingDiskBuf);
        if (!existingEncoding.isUtf8) {
          const encLabel = existingEncoding.isBinary
            ? '二进制 / 含 NUL 字节'
            : existingEncoding.detectedEncoding;
          return {
            ok: false,
            conflict: false,
            nonUtf8ReadOnly: true,
            detectedEncoding: encLabel,
            error: `已拦截写入：「${normalizedRelativePath}」原文件为非 UTF-8 编码（${encLabel}），处于只读编码保护态，禁止按 UTF-8 覆写破坏原文件字节。`
          };
        }
      }
    }

    if (!forceOverwrite && expectedSha.length > 0) {
      if (!existingTargetStat || !existingDiskBuf) {
        return {
          ok: false,
          conflict: true,
          code: 'DISK_DELETED',
          diskDeleted: true,
          diskContent: '',
          diskMtimeMs: 0,
          diskSizeBytes: 0,
          diskSha256: '',
          diskIsBinary: false,
          diskTooLarge: false
        };
      }

      const diskBuf = existingDiskBuf;
      const diskSha256 = crypto.createHash('sha256').update(diskBuf).digest('hex');
      if (diskSha256 !== expectedSha) {
        return this.buildExistingFileConflictResult({
          diskBuf,
          mtimeMs: existingTargetStat.mtimeMs,
          code: 'SHA256_MISMATCH'
        });
      }
    }

    const writeDir = path.dirname(writeTargetPath);
    if (!isRealPathInsideRoot(writeDir, mountRootRealPath)) {
      throw new Error('Security violation: write directory escapes authorized workspace root');
    }

    const preservedMode = existingTargetStat
      ? existingTargetStat.mode & 0o777 || 0o644
      : 0o644;

    if (existingTargetStat) {
      // Permission- & inode-preserving write back for existing files:
      // Writing in-place + ftruncate + fsync keeps the APFS inode stable so Linux Guest
      // VirtioFS (`agy`, python, git) observes updated bytes with 0ms FUSE dentry cache lag.
      let fd: number | null = null;
      try {
        fd = fs.openSync(writeTargetPath, 'r+');
        if (writeBuf.length > 0) {
          fs.writeSync(fd, writeBuf, 0, writeBuf.length, 0);
        }
        fs.ftruncateSync(fd, writeBuf.length);
        fs.fchmodSync(fd, preservedMode);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
      } catch (err) {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // Ignore close error
          }
        }
        throw err;
      }
    } else {
      // Atomic temp-file + fsync + rename when creating/restoring a non-existent target file
      const nonce = crypto.randomBytes(6).toString('hex');
      const tmpPath = path.join(
        writeDir,
        `${ATOMIC_TEMP_FILE_PREFIX}${process.pid}-${nonce}.tmp`
      );

      let fd: number | null = null;
      try {
        fd = fs.openSync(tmpPath, 'wx', preservedMode);
        if (writeBuf.length > 0) {
          fs.writeSync(fd, writeBuf, 0, writeBuf.length, 0);
        }
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        fs.chmodSync(tmpPath, preservedMode);
        fs.renameSync(tmpPath, writeTargetPath);
      } catch (err) {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // Ignore close error
          }
        }
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // Ignore temp file cleanup error
        }
        throw err;
      }
    }

    const afterStat = fs.statSync(writeTargetPath);
    const sha256 = crypto.createHash('sha256').update(writeBuf).digest('hex');
    this.emitImmediateLocalMutation(input.cageId, input.mountId, [normalizedRelativePath]);

    return {
      ok: true,
      conflict: false,
      mtimeMs: Math.round(afterStat.mtimeMs),
      sizeBytes: writeBuf.length,
      sha256
    };
  }
}
