import { shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  formatHttpStatusLabel,
  openElectronNetStream
} from './electronNetClient';
import type {
  AppUpdateProgressPayload,
  AppUpdaterCheckOptions,
  AppUpdaterOpenDmgResult,
  AppUpdaterPhase,
  AppUpdaterSettingsPatch,
  AppUpdaterStateSnapshot,
  EngineManifestSummary,
  OnboardingProgressPayload,
  RemoteAppReleaseInfo
} from '../shared/types';
import {
  computeStreamingSha256,
  parseEngineManifest
} from './engineOnboardingService';

const execFileAsync = promisify(execFile);

export const DEFAULT_GITHUB_RELEASES_LATEST_URL =
  'https://api.github.com/repos/QiuZekun/gulugulu-cage/releases/latest';

export const EXPECTED_APP_BUNDLE_IDENTIFIER = 'com.gulugulu.cage';
export const EXPECTED_APP_BUNDLE_DISPLAY_NAME = 'Gulugulu Cage.app';

const HTTP_CONNECT_IDLE_TIMEOUT_MS = 30000;
const UPDATER_HTTP_USER_AGENT = 'GuluguluCage-Updater/1.0.1 (macOS; arm64)';
const PROGRESS_THROTTLE_MS = 75;
const SAFE_DMG_FILENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.dmg$/i;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

interface PersistedUpdaterSettings {
  schemaVersion: 1;
  autoCheckOnStartup: boolean;
  customFeedUrl: string;
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<number | string>;
  rawNormalized: string;
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^[vV]/, '');
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  const prerelease: Array<number | string> = [];
  if (match[4]) {
    const parts = match[4].split('.');
    for (const part of parts) {
      if (!part) {
        return null;
      }
      if (/^\d+$/.test(part)) {
        const asNum = Number(part);
        if (!Number.isSafeInteger(asNum)) {
          return null;
        }
        prerelease.push(asNum);
      } else {
        prerelease.push(part);
      }
    }
  }
  return {
    major,
    minor,
    patch,
    prerelease,
    rawNormalized: match[4]
      ? `${major}.${minor}.${patch}-${match[4]}`
      : `${major}.${minor}.${patch}`
  };
}

/**
 * Strict SemVer 2.0.0 comparator:
 * returns `1` if `a > b`, `0` if `a === b`, `-1` if `a < b`.
 */
export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) {
    throw new Error(`非法 Semver 版本号对比: '${aRaw}' vs '${bRaw}'`);
  }
  if (a.major !== b.major) {
    return a.major > b.major ? 1 : -1;
  }
  if (a.minor !== b.minor) {
    return a.minor > b.minor ? 1 : -1;
  }
  if (a.patch !== b.patch) {
    return a.patch > b.patch ? 1 : -1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) {
    return 0;
  }
  if (a.prerelease.length === 0) {
    return 1;
  }
  if (b.prerelease.length === 0) {
    return -1;
  }
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    if (i >= a.prerelease.length) {
      return -1;
    }
    if (i >= b.prerelease.length) {
      return 1;
    }
    const ta = a.prerelease[i];
    const tb = b.prerelease[i];
    if (ta === tb) {
      continue;
    }
    const aIsNum = typeof ta === 'number';
    const bIsNum = typeof tb === 'number';
    if (aIsNum && bIsNum) {
      return ta > tb ? 1 : -1;
    }
    if (aIsNum !== bIsNum) {
      // Per SemVer 2.0.0 §11.4.1: numeric identifiers always have lower precedence than non-numeric
      return aIsNum ? -1 : 1;
    }
    return String(ta) > String(tb) ? 1 : -1;
  }
  return 0;
}

export function parseSha256SumsText(content: string): Map<string, string> {
  const result = new Map<string, string>();
  const lines = String(content ?? '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) {
      continue;
    }
    const digest = match[1].toLowerCase();
    const rawTarget = match[2].trim().replace(/^(\.\/)+/, '');
    const baseName = path.posix.basename(rawTarget.replace(/\\/g, '/'));
    if (baseName) {
      result.set(baseName, digest);
    }
  }
  return result;
}

/**
 * Walks upward from `execPath` and resolves the outermost `.app` bundle directory
 * (e.g. `/Applications/Gulugulu Cage.app` from `/Applications/Gulugulu Cage.app/Contents/MacOS/Gulugulu Cage`).
 */
export function resolveCurrentAppBundlePath(execPath = process.execPath): string | null {
  if (!execPath || process.platform !== 'darwin') {
    return null;
  }
  const resolved = path.resolve(execPath);
  const parts = resolved.split(path.sep);
  for (let i = 1; i < parts.length; i++) {
    if (parts[i].toLowerCase().endsWith('.app')) {
      const candidate = parts.slice(0, i + 1).join(path.sep) || path.sep;
      const contentsDir = path.join(candidate, 'Contents');
      if (resolved.startsWith(contentsDir + path.sep)) {
        return candidate;
      }
    }
  }
  return null;
}

function normalizeUpdateFeedUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return DEFAULT_GITHUB_RELEASES_LATEST_URL;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`无效的更新源 URL 格式: '${trimmed}'`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`更新源仅支持 https:// 或 http:// 协议（当前: ${parsed.protocol}）`);
  }
  if (parsed.pathname.endsWith('/')) {
    parsed.pathname = `${parsed.pathname}latest.json`;
  }
  return parsed.toString();
}

export async function fetchTextWithRedirects(
  targetUrl: string,
  signal: AbortSignal,
  acceptHeader = 'application/vnd.github+json, application/json, text/plain, */*',
  maxBytes = 4 * 1024 * 1024,
  timeoutMs = HTTP_CONNECT_IDLE_TIMEOUT_MS
): Promise<{ bodyText: string; status: number }> {
  const stream = await openElectronNetStream({
    url: targetUrl,
    headers: { Accept: acceptHeader },
    userAgent: UPDATER_HTTP_USER_AGENT,
    signal,
    timeoutMs,
    timeoutErrorMessage: `连接更新服务器超时（${Math.round(timeoutMs / 1000)}s），请检查网络、macOS 系统代理或配置镜像地址（URL: ${targetUrl}）`
  });

  if (stream.status < 200 || stream.status >= 300) {
    await stream.cancel();
    throw new Error(
      `请求更新源失败（${formatHttpStatusLabel(stream.status, stream.statusText)}，URL: ${targetUrl}）`
    );
  }

  const bodyText = await stream.readBodyText({
    maxBytes,
    overflowErrorMessage: '更新清单响应体积超出安全上限'
  });

  return {
    bodyText,
    status: stream.status
  };
}

async function parsePlistBufferToJson<T = Record<string, unknown>>(
  plistXmlOrBin: Buffer
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const proc = spawn('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const outChunks: Buffer[] = [];
    let errText = '';

    proc.stdout.on('data', (c: Buffer) => outChunks.push(c));
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (c: string) => {
      if (errText.length < 2048) {
        errText += c;
      }
    });
    proc.stdin.on('error', () => {});
    proc.once('error', (err) => reject(err));
    proc.once('close', (code) => {
      if (code !== 0) {
        reject(new Error(`plutil 解析 plist 失败 (code=${String(code)}): ${errText.trim()}`));
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(outChunks).toString('utf8')) as T;
        resolve(parsed);
      } catch (err) {
        reject(
          new Error(
            `解析 plist JSON 输出失败: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    });

    proc.stdin.end(plistXmlOrBin);
  });
}

async function readPlistFileAsJson<T = Record<string, unknown>>(
  plistPath: string
): Promise<T> {
  const { stdout } = await execFileAsync(
    '/usr/bin/plutil',
    ['-convert', 'json', '-o', '-', plistPath],
    {
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024
    }
  );
  return JSON.parse(stdout) as T;
}

function parseReleaseFeedPayload(
  rawJsonText: string,
  baseFeedUrl: string
): {
  release: RemoteAppReleaseInfo;
  embeddedEngineManifest: EngineManifestSummary | null;
} {
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawJsonText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('非 JSON 对象');
    }
    obj = parsed as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      `更新源返回的 JSON 格式无效: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const rawTag = String(obj.tag_name ?? obj.tagName ?? obj.version ?? '').trim();
  if (!rawTag) {
    throw new Error('更新清单缺少 tag_name / version 字段');
  }
  const semver = parseSemver(rawTag);
  if (!semver) {
    throw new Error(`更新清单版本号不符合 Semver 规范: '${rawTag}'`);
  }

  const releaseName =
    String(obj.name ?? obj.releaseName ?? `Gulugulu Cage v${semver.rawNormalized}`).trim() ||
    `Gulugulu Cage v${semver.rawNormalized}`;
  const releaseNotes = String(obj.body ?? obj.releaseNotes ?? '').trim();
  const publishedAt =
    typeof obj.published_at === 'string'
      ? obj.published_at
      : typeof obj.publishedAt === 'string'
        ? obj.publishedAt
        : null;
  const htmlUrl =
    typeof obj.html_url === 'string'
      ? obj.html_url
      : typeof obj.htmlUrl === 'string'
        ? obj.htmlUrl
        : null;

  let dmgFilename: string | null = null;
  let dmgDownloadUrl: string | null = null;
  let dmgSizeBytes = 0;
  let sha256SumsUrl: string | null = null;
  let engineManifestUrl: string | null = null;

  if (Array.isArray(obj.assets)) {
    interface AssetCandidate {
      name: string;
      url: string;
      size: number;
    }
    const dmgCandidates: AssetCandidate[] = [];

    for (const rawAsset of obj.assets) {
      if (!rawAsset || typeof rawAsset !== 'object') {
        continue;
      }
      const rec = rawAsset as Record<string, unknown>;
      const name = String(rec.name ?? '').trim();
      const rawDownloadUrl = String(
        rec.browser_download_url ?? rec.download_url ?? rec.url ?? ''
      ).trim();
      if (!name || !rawDownloadUrl) {
        continue;
      }
      const resolvedUrl = new URL(rawDownloadUrl, baseFeedUrl).toString();
      const size = Number(rec.size ?? rec.sizeBytes ?? 0);

      if (name.toLowerCase() === 'sha256sums.txt') {
        sha256SumsUrl = resolvedUrl;
      } else if (name.toLowerCase() === 'manifest.json') {
        engineManifestUrl = resolvedUrl;
      } else if (name.toLowerCase().endsWith('.dmg')) {
        dmgCandidates.push({
          name,
          url: resolvedUrl,
          size: Number.isFinite(size) && size > 0 ? Math.round(size) : 0
        });
      }
    }

    // Prefer arm64 DMG when multiple DMGs exist
    const chosenDmg =
      dmgCandidates.find((a) => /arm64\.dmg$/i.test(a.name)) ?? dmgCandidates[0] ?? null;
    if (chosenDmg) {
      dmgFilename = chosenDmg.name;
      dmgDownloadUrl = chosenDmg.url;
      dmgSizeBytes = chosenDmg.size;
    }
  }

  // Support custom simplified JSON mirror manifests as well
  if (!dmgDownloadUrl && typeof obj.dmgUrl === 'string' && obj.dmgUrl.trim()) {
    dmgDownloadUrl = new URL(obj.dmgUrl.trim(), baseFeedUrl).toString();
    const urlPathName = path.posix.basename(new URL(dmgDownloadUrl).pathname);
    dmgFilename =
      typeof obj.dmgFilename === 'string' && obj.dmgFilename.trim()
        ? obj.dmgFilename.trim()
        : urlPathName || `Gulugulu-Cage-${semver.rawNormalized}-arm64.dmg`;
  }
  if (dmgSizeBytes <= 0) {
    const altSize = Number(obj.dmgSizeBytes ?? obj.dmgSize ?? obj.sizeBytes ?? 0);
    if (Number.isFinite(altSize) && altSize > 0) {
      dmgSizeBytes = Math.round(altSize);
    }
  }
  if (!sha256SumsUrl && typeof obj.sha256SumsUrl === 'string' && obj.sha256SumsUrl.trim()) {
    sha256SumsUrl = new URL(obj.sha256SumsUrl.trim(), baseFeedUrl).toString();
  }
  if (
    !engineManifestUrl &&
    typeof obj.engineManifestUrl === 'string' &&
    obj.engineManifestUrl.trim()
  ) {
    engineManifestUrl = new URL(obj.engineManifestUrl.trim(), baseFeedUrl).toString();
  }

  let inlineDmgSha256: string | null = null;
  if (typeof obj.dmgSha256 === 'string' && SHA256_HEX_REGEX.test(obj.dmgSha256.trim())) {
    inlineDmgSha256 = obj.dmgSha256.trim().toLowerCase();
  }

  let embeddedEngineManifest: EngineManifestSummary | null = null;
  if (obj.engineManifest && typeof obj.engineManifest === 'object') {
    embeddedEngineManifest = parseEngineManifest(obj.engineManifest);
  }

  return {
    release: {
      tagName: rawTag.startsWith('v') || rawTag.startsWith('V') ? rawTag : `v${semver.rawNormalized}`,
      version: semver.rawNormalized,
      releaseName,
      releaseNotes,
      publishedAt,
      htmlUrl,
      dmgFilename,
      dmgDownloadUrl,
      dmgSizeBytes,
      sha256SumsUrl,
      inlineDmgSha256,
      engineManifestUrl
    },
    embeddedEngineManifest
  };
}

function timingSafeEqualHex64(aHex: string, bHex: string): boolean {
  const a = aHex.trim().toLowerCase();
  const b = bHex.trim().toLowerCase();
  if (!SHA256_HEX_REGEX.test(a) || !SHA256_HEX_REGEX.test(b)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

async function detachDmgVolumeSafely(
  mountPoint: string | null,
  devEntry: string | null
): Promise<void> {
  const target = mountPoint || devEntry;
  if (!target) {
    return;
  }
  try {
    await execFileAsync('/usr/bin/hdiutil', ['detach', target, '-quiet'], {
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      timeout: 15000
    });
    return;
  } catch {
    // Fallback to force detach
  }
  for (const candidate of [mountPoint, devEntry]) {
    if (!candidate) {
      continue;
    }
    try {
      await execFileAsync('/usr/bin/hdiutil', ['detach', candidate, '-force'], {
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
        timeout: 15000
      });
      return;
    } catch {
      // Ignore already-detached error
    }
  }
}

async function verifyVirtualizationDaemonBinary(engineHostPath: string): Promise<void> {
  if (!fs.existsSync(engineHostPath)) {
    throw new Error(
      `BUNDLE_AUDIT_FAILED: 安装包缺少内置虚拟化守护进程 (${engineHostPath})`
    );
  }
  const st = fs.lstatSync(engineHostPath);
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new Error(
      'BUNDLE_AUDIT_FAILED: 内置 gulugulu-engine-host 不是合法普通可执行文件'
    );
  }
  fs.accessSync(engineHostPath, fs.constants.X_OK);

  await execFileAsync('/usr/bin/codesign', ['--verify', '--strict', engineHostPath], {
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    timeout: 15000
  });

  const { stdout, stderr } = await execFileAsync(
    '/usr/bin/codesign',
    ['-d', '--entitlements', '-', '--xml', engineHostPath],
    {
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      timeout: 15000
    }
  );
  const entXml = `${stdout}\n${stderr}`;
  if (
    !entXml.includes('com.apple.security.virtualization') ||
    !/<key>\s*com\.apple\.security\.virtualization\s*<\/key>\s*<true\s*\/>/i.test(entXml)
  ) {
    throw new Error(
      'BUNDLE_AUDIT_FAILED: 安装包内 gulugulu-engine-host 缺少 com.apple.security.virtualization 虚拟化权限签名'
    );
  }
}

function isParentDirectoryWritable(dirPath: string): {
  writable: boolean;
  readOnlyVolume: boolean;
  reason?: string;
} {
  try {
    const resolved = fs.realpathSync(dirPath);
    if (
      resolved.startsWith('/Volumes/') ||
      dirPath.startsWith('/Volumes/') ||
      resolved.includes('/AppTranslocation/') ||
      dirPath.includes('/AppTranslocation/')
    ) {
      return {
        writable: false,
        readOnlyVolume: true,
        reason:
          '当前应用正在只读镜像卷（DMG）或系统隔离目录中运行，请先将 Gulugulu Cage.app 拖入 /Applications（应用程序）目录，或点击直接打开已校验的 DMG。'
      };
    }
    fs.accessSync(resolved, fs.constants.W_OK | fs.constants.X_OK);
    return { writable: true, readOnlyVolume: false };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code ?? '';
    const isRo = code === 'EROFS';
    return {
      writable: false,
      readOnlyVolume: isRo,
      reason: isRo
        ? '当前应用所在磁盘卷为只读状态，请先将 Gulugulu Cage.app 移至 /Applications 目录，或点击打开已校验的 DMG。'
        : `当前应用所在目录（${dirPath}）缺少写入权限，已为您完成 SHA-256 校验，请点击打开 DMG 拖入 Applications 完成更新。`
    };
  }
}

export const DETACHED_ATOMIC_SWAP_SCRIPT = `#!/bin/sh
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"

OLD_PID="$1"
TARGET_APP="$2"
STAGING_APP="$3"
BACKUP_APP="$4"
DMG_FILE="$5"
SELF_SCRIPT="$6"
LOG_FILE="$7"
BG_OPEN="$8"
shift 8

log_msg() {
  printf '[%s] %s\\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$1" >> "$LOG_FILE" 2>/dev/null || true
}

log_msg "Updater helper started (oldPid=$OLD_PID, target=$TARGET_APP)"

WAITED=0
while kill -0 "$OLD_PID" 2>/dev/null; do
  if [ "$WAITED" -eq 200 ]; then
    log_msg "Old PID $OLD_PID still alive after 20s; sending SIGTERM..."
    kill -TERM "$OLD_PID" 2>/dev/null || true
  fi
  if [ "$WAITED" -ge 300 ]; then
    log_msg "ERROR: Old PID $OLD_PID did not exit within 30s; preserving existing app and cleaning staging."
    rm -rf "$STAGING_APP" 2>/dev/null || true
    rm -f "$SELF_SCRIPT" 2>/dev/null || true
    exit 1
  fi
  /bin/sleep 0.1
  WAITED=$((WAITED + 1))
done

log_msg "Old PID $OLD_PID exited cleanly after \${WAITED}x100ms."

if [ ! -d "$STAGING_APP" ]; then
  log_msg "ERROR: Staged app bundle missing at $STAGING_APP"
  rm -f "$SELF_SCRIPT" 2>/dev/null || true
  exit 1
fi

rm -rf "$BACKUP_APP" 2>/dev/null || true

if [ -e "$TARGET_APP" ]; then
  if ! /bin/mv "$TARGET_APP" "$BACKUP_APP" 2>>"$LOG_FILE"; then
    log_msg "ERROR: Failed moving existing app to backup; aborting cleanly."
    rm -rf "$STAGING_APP" 2>/dev/null || true
    rm -f "$SELF_SCRIPT" 2>/dev/null || true
    exit 1
  fi
fi

if ! /bin/mv "$STAGING_APP" "$TARGET_APP" 2>>"$LOG_FILE"; then
  log_msg "ERROR: Failed moving staged app into target path; rolling back backup immediately!"
  if [ -e "$BACKUP_APP" ] && [ ! -e "$TARGET_APP" ]; then
    /bin/mv "$BACKUP_APP" "$TARGET_APP" 2>>"$LOG_FILE" || true
  fi
  rm -rf "$STAGING_APP" 2>/dev/null || true
  rm -f "$SELF_SCRIPT" 2>/dev/null || true
  exit 1
fi

log_msg "Atomic swap complete: $TARGET_APP replaced."

# Refresh macOS LaunchServices icon cache asynchronously in a detached background subshell
# so a slow or wedged macOS lsd / lsregister NEVER blocks /usr/bin/open relaunch!
/usr/bin/touch "$TARGET_APP" "$TARGET_APP/Contents/Info.plist" 2>/dev/null || true
(/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$TARGET_APP" >/dev/null 2>&1 || true) </dev/null >/dev/null 2>&1 &
log_msg "Triggered asynchronous LaunchServices icon cache refresh for $TARGET_APP."

rm -rf "$BACKUP_APP" 2>/dev/null || true
if [ -n "$DMG_FILE" ]; then
  rm -f "$DMG_FILE" "\${DMG_FILE}.part" 2>/dev/null || true
fi

OPEN_FLAGS="-n"
if [ "$BG_OPEN" = "1" ]; then
  OPEN_FLAGS="-n -g"
fi

LAUNCHED=0
if [ "$#" -gt 0 ]; then
  if /usr/bin/open $OPEN_FLAGS "$TARGET_APP" "$@" >>"$LOG_FILE" 2>&1; then
    LAUNCHED=1
    log_msg "Relaunched updated app via /usr/bin/open $OPEN_FLAGS (with args)."
  fi
else
  if /usr/bin/open $OPEN_FLAGS "$TARGET_APP" >>"$LOG_FILE" 2>&1; then
    LAUNCHED=1
    log_msg "Relaunched updated app via /usr/bin/open $OPEN_FLAGS."
  fi
fi

if [ "$LAUNCHED" -ne 1 ]; then
  APP_EXEC="$TARGET_APP/Contents/MacOS/Gulugulu Cage"
  if [ -x "$APP_EXEC" ]; then
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --env)
          if [ "$#" -ge 2 ]; then
            export "$2"
            shift 2
          else
            shift
          fi
          ;;
        --args)
          shift
          break
          ;;
        *)
          break
          ;;
      esac
    done
    nohup "$APP_EXEC" "$@" >/dev/null 2>&1 &
    log_msg "Relaunched updated app via direct executable fallback ($APP_EXEC)."
  fi
fi

rm -f "$SELF_SCRIPT" 2>/dev/null || true
exit 0
`;

export interface AppUpdateServiceOptions {
  userDataDir: string;
  currentAppVersion: string;
  isPackaged: boolean;
  execPath?: string;
  backgroundRelaunch?: boolean;
  getRelaunchOpenArguments?: () => string[];
  getLocalEngineManifest: () => EngineManifestSummary | null;
  runEngineUpdateInstall: (params: {
    manifestUrl: string;
    signal: AbortSignal;
    onProgress: (progress: OnboardingProgressPayload) => void;
  }) => Promise<EngineManifestSummary | null>;
  cancelEngineUpdateDownload?: () => Promise<void>;
  confirmUnsavedDraftsBeforeInstall?: (options: {
    lockEditorOnProceed: boolean;
  }) => Promise<{ proceed: boolean; reason?: string }>;
  unlockEditorAfterAbortedInstall?: () => Promise<void>;
  onProgress?: (progress: AppUpdateProgressPayload) => void;
  onStateChanged?: (snapshot: AppUpdaterStateSnapshot) => void;
  onRequestGracefulQuit: () => Promise<void>;
}

export class AppUpdateService {
  private readonly options: AppUpdateServiceOptions;
  public readonly updatesDir: string;
  private readonly settingsFilePath: string;
  private readonly appBundlePath: string | null;

  private autoCheckOnStartup = true;
  private customFeedUrl = '';
  private lastCheckedAt: string | null = null;

  private appUpdateAvailable = false;
  private remoteRelease: RemoteAppReleaseInfo | null = null;

  private engineUpdateAvailable = false;
  private engineUpdateReason: 'none' | 'version-bump' | 'sha256-changed' = 'none';
  private remoteEngineManifest: EngineManifestSummary | null = null;
  private remoteEngineManifestUrl: string | null = null;

  private downloadedDmgPath: string | null = null;
  private verifiedDmgSha256: string | null = null;
  private canOpenDmg = false;

  private progress: AppUpdateProgressPayload;
  private lastProgressEmitMs = 0;
  private activeAbortController: AbortController | null = null;
  private activeTaskPromise: Promise<AppUpdaterStateSnapshot> | null = null;
  private cancelledByUser = false;

  constructor(options: AppUpdateServiceOptions) {
    this.options = options;
    this.updatesDir = path.join(options.userDataDir, 'updates');
    this.settingsFilePath = path.join(options.userDataDir, 'updater-settings.json');
    this.appBundlePath = options.isPackaged
      ? resolveCurrentAppBundlePath(options.execPath ?? process.execPath)
      : null;

    this.loadPersistedSettings();

    this.progress = {
      phase: 'idle',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      message: '当前应用与无头隔离引擎准备就绪',
      error: null,
      errorCode: null,
      updatedAt: new Date().toISOString()
    };
  }

  private loadPersistedSettings(): void {
    try {
      if (!fs.existsSync(this.settingsFilePath)) {
        return;
      }
      const raw = JSON.parse(
        fs.readFileSync(this.settingsFilePath, 'utf8')
      ) as Partial<PersistedUpdaterSettings>;
      if (typeof raw.autoCheckOnStartup === 'boolean') {
        this.autoCheckOnStartup = raw.autoCheckOnStartup;
      }
      if (typeof raw.customFeedUrl === 'string') {
        this.customFeedUrl = raw.customFeedUrl.trim();
      }
    } catch {
      // Ignore corrupt updater-settings.json and fall back to defaults
    }
  }

  private persistSettings(): void {
    try {
      fs.mkdirSync(this.options.userDataDir, { recursive: true, mode: 0o700 });
      const payload: PersistedUpdaterSettings = {
        schemaVersion: 1,
        autoCheckOnStartup: this.autoCheckOnStartup,
        customFeedUrl: this.customFeedUrl
      };
      const tmp = `${this.settingsFilePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600
      });
      fs.renameSync(tmp, this.settingsFilePath);
    } catch {
      // Ignore transient disk write failures
    }
  }

  public getDefaultFeedUrl(): string {
    const envUrl = process.env.GULUGULU_UPDATE_FEED_URL?.trim();
    return envUrl ? normalizeUpdateFeedUrl(envUrl) : DEFAULT_GITHUB_RELEASES_LATEST_URL;
  }

  public getEffectiveFeedUrl(): string {
    if (this.customFeedUrl.trim()) {
      return normalizeUpdateFeedUrl(this.customFeedUrl);
    }
    return this.getDefaultFeedUrl();
  }

  public shouldAutoCheckOnStartup(): boolean {
    return this.autoCheckOnStartup;
  }

  private readDeployedEngineManifest(): EngineManifestSummary | null {
    try {
      const userDataManifest = path.join(
        this.options.userDataDir,
        'engine',
        'manifest.json'
      );
      if (fs.existsSync(userDataManifest) && fs.lstatSync(userDataManifest).isFile()) {
        return parseEngineManifest(fs.readFileSync(userDataManifest, 'utf8'));
      }
    } catch {
      // Fall through
    }
    return this.options.getLocalEngineManifest();
  }

  private reconcileEngineUpdateWithLocal(
    localEngine: EngineManifestSummary | null
  ): boolean {
    if (
      !localEngine ||
      !this.remoteEngineManifest ||
      !this.engineUpdateAvailable ||
      this.progress.phase === 'updating-engine'
    ) {
      return false;
    }
    const { hasNewerEngine, engineReason } = AppUpdateService.compareEngineManifests(
      localEngine,
      this.remoteEngineManifest
    );
    if (hasNewerEngine) {
      if (this.engineUpdateReason !== engineReason) {
        this.engineUpdateReason = engineReason;
        return true;
      }
      return false;
    }

    this.engineUpdateAvailable = false;
    this.engineUpdateReason = 'none';
    if (!this.appUpdateAvailable) {
      if (this.progress.phase === 'available' || this.progress.phase === 'up-to-date') {
        this.progress = {
          ...this.progress,
          phase: this.progress.phase === 'up-to-date' ? 'up-to-date' : 'idle',
          downloadedBytes: 0,
          totalBytes: 0,
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: null,
          error: null,
          errorCode: null,
          message: `当前已是最新版本（应用 v${this.options.currentAppVersion} · 引擎 v${localEngine.imageVersion}）`,
          updatedAt: new Date().toISOString()
        };
      }
    } else if (this.remoteRelease && this.progress.phase === 'available') {
      this.progress = {
        ...this.progress,
        message: `发现可用更新：应用 v${this.remoteRelease.version}`,
        updatedAt: new Date().toISOString()
      };
    }
    return true;
  }

  public syncWithDeployedEngineManifest(options?: {
    emit?: boolean;
  }): AppUpdaterStateSnapshot {
    const localEngine = this.readDeployedEngineManifest();
    this.reconcileEngineUpdateWithLocal(localEngine);
    if (options?.emit === false) {
      return this.getStateSnapshot();
    }
    return this.emitStateSnapshot();
  }

  public static compareEngineManifests(
    localEngine: EngineManifestSummary | null,
    remoteEngine: EngineManifestSummary | null
  ): {
    hasNewerEngine: boolean;
    engineReason: 'none' | 'version-bump' | 'sha256-changed';
  } {
    if (!localEngine || !remoteEngine) {
      return { hasNewerEngine: false, engineReason: 'none' };
    }
    const localDigest = localEngine.sourceDigest?.trim().toLowerCase() || '';
    const remoteDigest = remoteEngine.sourceDigest?.trim().toLowerCase() || '';
    const localSha = localEngine.archive.sha256.trim().toLowerCase();
    const remoteSha = remoteEngine.archive.sha256.trim().toLowerCase();

    const compareSameVersion = (): {
      hasNewerEngine: boolean;
      engineReason: 'none' | 'sha256-changed';
    } => {
      if (localDigest && remoteDigest) {
        if (localDigest === remoteDigest) {
          return { hasNewerEngine: false, engineReason: 'none' };
        }
        return { hasNewerEngine: true, engineReason: 'sha256-changed' };
      }
      if (remoteSha !== localSha) {
        return { hasNewerEngine: true, engineReason: 'sha256-changed' };
      }
      return { hasNewerEngine: false, engineReason: 'none' };
    };

    const localVerParsed = parseSemver(localEngine.imageVersion);
    const remoteVerParsed = parseSemver(remoteEngine.imageVersion);
    if (localVerParsed && remoteVerParsed) {
      const engCmp = compareSemver(
        remoteEngine.imageVersion,
        localEngine.imageVersion
      );
      if (engCmp > 0) {
        return { hasNewerEngine: true, engineReason: 'version-bump' };
      }
      if (engCmp < 0) {
        return { hasNewerEngine: false, engineReason: 'none' };
      }
      return compareSameVersion();
    }

    if (remoteEngine.imageVersion !== localEngine.imageVersion) {
      return { hasNewerEngine: true, engineReason: 'version-bump' };
    }
    return compareSameVersion();
  }

  public getStateSnapshot(): AppUpdaterStateSnapshot {
    const localEngine = this.readDeployedEngineManifest();
    this.reconcileEngineUpdateWithLocal(localEngine);
    let effectiveFeedUrl = DEFAULT_GITHUB_RELEASES_LATEST_URL;
    try {
      effectiveFeedUrl = this.getEffectiveFeedUrl();
    } catch {
      effectiveFeedUrl = this.customFeedUrl || DEFAULT_GITHUB_RELEASES_LATEST_URL;
    }

    return {
      isPackaged: this.options.isPackaged,
      appBundlePath: this.appBundlePath,
      currentAppVersion: this.options.currentAppVersion,
      currentEngineVersion: localEngine?.imageVersion ?? null,
      currentEngineSha256: localEngine?.archive.sha256 ?? null,
      autoCheckOnStartup: this.autoCheckOnStartup,
      defaultFeedUrl: this.getDefaultFeedUrl(),
      customFeedUrl: this.customFeedUrl,
      effectiveFeedUrl,
      lastCheckedAt: this.lastCheckedAt,
      appUpdateAvailable: this.appUpdateAvailable,
      remoteAppVersion: this.remoteRelease?.version ?? null,
      remoteRelease: this.remoteRelease ? { ...this.remoteRelease } : null,
      engineUpdateAvailable: this.engineUpdateAvailable,
      engineUpdateReason: this.engineUpdateReason,
      remoteEngineVersion: this.remoteEngineManifest?.imageVersion ?? null,
      remoteEngineSha256: this.remoteEngineManifest?.archive.sha256 ?? null,
      remoteEngineSizeBytes: this.remoteEngineManifest?.archive.sizeBytes ?? 0,
      remoteEngineManifestUrl: this.remoteEngineManifestUrl,
      downloadedDmgPath: this.downloadedDmgPath,
      verifiedDmgSha256: this.verifiedDmgSha256,
      canOpenDmg: Boolean(
        this.canOpenDmg && this.downloadedDmgPath && fs.existsSync(this.downloadedDmgPath)
      ),
      progress: { ...this.progress }
    };
  }

  private emitProgress(
    patch: Partial<AppUpdateProgressPayload>,
    forceEmit = false
  ): void {
    const nowMs = Date.now();
    const phaseChanged = patch.phase !== undefined && patch.phase !== this.progress.phase;
    this.progress = {
      ...this.progress,
      ...patch,
      updatedAt: new Date(nowMs).toISOString()
    };

    if (
      forceEmit ||
      phaseChanged ||
      nowMs - this.lastProgressEmitMs >= PROGRESS_THROTTLE_MS
    ) {
      this.lastProgressEmitMs = nowMs;
      this.options.onProgress?.({ ...this.progress });
      if (forceEmit || phaseChanged) {
        this.options.onStateChanged?.(this.getStateSnapshot());
      }
    }
  }

  private emitStateSnapshot(): AppUpdaterStateSnapshot {
    const snap = this.getStateSnapshot();
    this.options.onStateChanged?.(snap);
    return snap;
  }

  public updateSettings(patch: AppUpdaterSettingsPatch): AppUpdaterStateSnapshot {
    if (typeof patch.autoCheckOnStartup === 'boolean') {
      this.autoCheckOnStartup = patch.autoCheckOnStartup;
    }
    if (typeof patch.customFeedUrl === 'string') {
      const trimmed = patch.customFeedUrl.trim();
      if (trimmed) {
        normalizeUpdateFeedUrl(trimmed);
      }
      this.customFeedUrl = trimmed;
    }
    this.persistSettings();
    return this.emitStateSnapshot();
  }

  public async cancelActiveDownload(): Promise<AppUpdaterStateSnapshot> {
    const wasUpdatingEngine = this.progress.phase === 'updating-engine';
    this.cancelledByUser = true;
    if (wasUpdatingEngine && this.options.cancelEngineUpdateDownload) {
      await this.options.cancelEngineUpdateDownload().catch(() => {});
    }
    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    if (this.activeTaskPromise) {
      await this.activeTaskPromise.catch(() => {});
    }
    this.cleanupPartFilesInUpdatesDir();
    if (
      wasUpdatingEngine &&
      (!this.engineUpdateAvailable ||
        this.progress.errorCode === 'ENGINE_BOOT_FAILED_ROLLED_BACK' ||
        this.progress.errorCode === 'ENGINE_BOOT_FAILED_ROLLBACK_ERROR')
    ) {
      return this.getStateSnapshot();
    }
    const nextPhase: AppUpdaterPhase =
      this.appUpdateAvailable || this.engineUpdateAvailable ? 'available' : 'idle';
    this.emitProgress(
      {
        phase: nextPhase,
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        message: '已取消下载并清理临时文件',
        error: null,
        errorCode: null
      },
      true
    );
    return this.getStateSnapshot();
  }

  private cleanupPartFilesInUpdatesDir(): void {
    try {
      if (!fs.existsSync(this.updatesDir)) {
        return;
      }
      for (const entry of fs.readdirSync(this.updatesDir)) {
        if (entry.endsWith('.part')) {
          fs.rmSync(path.join(this.updatesDir, entry), { force: true });
        }
      }
    } catch {
      // Ignore cleanup race
    }
  }

  public async checkForUpdates(
    options?: AppUpdaterCheckOptions
  ): Promise<AppUpdaterStateSnapshot> {
    if (this.activeTaskPromise) {
      return this.activeTaskPromise;
    }

    const silent = Boolean(options?.silent);
    if (typeof options?.feedUrl === 'string') {
      this.updateSettings({ customFeedUrl: options.feedUrl });
    }

    const task = this.runCheckForUpdates(silent);
    this.activeTaskPromise = task;
    try {
      return await task;
    } finally {
      if (this.activeTaskPromise === task) {
        this.activeTaskPromise = null;
      }
    }
  }

  private async runCheckForUpdates(silent: boolean): Promise<AppUpdaterStateSnapshot> {
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.cancelledByUser = false;

    try {
      const feedUrl = this.getEffectiveFeedUrl();
      if (!silent) {
        this.emitProgress(
          {
            phase: 'checking',
            downloadedBytes: 0,
            totalBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            error: null,
            errorCode: null,
            message: '正在检查应用与无头引擎最新版本…'
          },
          true
        );
      }

      // Strictly resolve relative asset URLs (dmgUrl / sha256SumsUrl / engineManifestUrl)
      // against the requested `feedUrl`, NEVER against a 302-redirected cross-domain CDN blob URL!
      const { bodyText } = await fetchTextWithRedirects(
        feedUrl,
        abortController.signal
      );
      const { release, embeddedEngineManifest } = parseReleaseFeedPayload(
        bodyText,
        feedUrl
      );

      // 1. App Semver comparison
      const appCmp = compareSemver(release.version, this.options.currentAppVersion);
      const hasNewerApp = appCmp > 0 && Boolean(release.dmgDownloadUrl);

      // 2. Headless Engine manifest comparison (never waste bandwidth re-downloading ~230MB if unchanged!)
      let fetchedRemoteEngine: EngineManifestSummary | null = embeddedEngineManifest;
      const effectiveRemoteManifestUrl = release.engineManifestUrl;

      if (!fetchedRemoteEngine && effectiveRemoteManifestUrl) {
        try {
          const { bodyText: manifestText } = await fetchTextWithRedirects(
            effectiveRemoteManifestUrl,
            abortController.signal,
            'application/json, */*'
          );
          fetchedRemoteEngine = parseEngineManifest(manifestText);
        } catch (manifestErr) {
          if (!silent) {
            console.warn(
              `[gulugulu-updater] Remote engine manifest fetch skipped: ${
                manifestErr instanceof Error ? manifestErr.message : String(manifestErr)
              }`
            );
          }
        }
      }

      const localEngine = this.readDeployedEngineManifest();
      const { hasNewerEngine, engineReason } = AppUpdateService.compareEngineManifests(
        localEngine,
        fetchedRemoteEngine
      );

      this.remoteRelease = release;
      this.appUpdateAvailable = hasNewerApp;
      this.remoteEngineManifest = fetchedRemoteEngine;
      this.remoteEngineManifestUrl = effectiveRemoteManifestUrl;
      this.engineUpdateAvailable = hasNewerEngine;
      this.engineUpdateReason = engineReason;
      this.lastCheckedAt = new Date().toISOString();

      if (hasNewerApp || hasNewerEngine) {
        const summaryParts: string[] = [];
        if (hasNewerApp) {
          summaryParts.push(`应用 v${release.version}`);
        }
        if (hasNewerEngine && fetchedRemoteEngine) {
          summaryParts.push(`引擎底座 v${fetchedRemoteEngine.imageVersion}`);
        }
        this.emitProgress(
          {
            phase: 'available',
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            error: null,
            errorCode: null,
            message: `发现可用更新：${summaryParts.join(' + ')}`
          },
          true
        );
      } else {
        this.emitProgress(
          {
            phase: silent ? 'idle' : 'up-to-date',
            percent: 100,
            speedBytesPerSec: 0,
            etaSeconds: null,
            error: null,
            errorCode: null,
            message: `当前已是最新版本（应用 v${this.options.currentAppVersion}${
              localEngine ? ` · 引擎 v${localEngine.imageVersion}` : ''
            }）`
          },
          true
        );
      }

      return this.getStateSnapshot();
    } catch (err) {
      if (silent || this.cancelledByUser) {
        // Silent background check MUST degrade silently without alarming or interrupting the user
        return this.getStateSnapshot();
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.emitProgress(
        {
          phase: 'error',
          speedBytesPerSec: 0,
          etaSeconds: null,
          errorCode: 'CHECK_FAILED',
          error: msg,
          message: `检查更新失败：${msg}`
        },
        true
      );
      return this.getStateSnapshot();
    } finally {
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }
    }
  }

  public async downloadAndInstallAppUpdate(): Promise<AppUpdaterStateSnapshot> {
    if (this.activeTaskPromise) {
      return this.activeTaskPromise;
    }

    const task = this.runAppDownloadVerifyAndInstall();
    this.activeTaskPromise = task;
    try {
      return await task;
    } finally {
      if (this.activeTaskPromise === task) {
        this.activeTaskPromise = null;
      }
    }
  }

  private async runAppDownloadVerifyAndInstall(): Promise<AppUpdaterStateSnapshot> {
    if (!this.remoteRelease || !this.appUpdateAvailable) {
      await this.runCheckForUpdates(false);
    }

    const release = this.remoteRelease;
    if (!release || !this.appUpdateAvailable || !release.dmgDownloadUrl) {
      this.emitProgress(
        {
          phase: 'up-to-date',
          error: null,
          errorCode: null,
          message: `当前应用已是最新版本 (v${this.options.currentAppVersion})`
        },
        true
      );
      return this.getStateSnapshot();
    }

    const rawFilename =
      release.dmgFilename || `Gulugulu-Cage-${release.version}-arm64.dmg`;
    const dmgFilename = path.posix.basename(rawFilename.replace(/\\/g, '/'));
    if (!SAFE_DMG_FILENAME_REGEX.test(dmgFilename) || dmgFilename.includes('..')) {
      const badMsg = `拒绝下载非法安装包文件名: '${rawFilename}'`;
      this.emitProgress(
        {
          phase: 'error',
          errorCode: 'UNSAFE_DMG_FILENAME',
          error: badMsg,
          message: badMsg
        },
        true
      );
      return this.getStateSnapshot();
    }

    // P0-03 Pre-check: intercept dirty drafts across all cages (including background cages)
    // right when the user clicks "一键下载并安装更新" so cancelling/conflict never wastes download or swaps!
    if (this.options.confirmUnsavedDraftsBeforeInstall) {
      const preGuard = await this.options.confirmUnsavedDraftsBeforeInstall({
        lockEditorOnProceed: false
      });
      if (!preGuard.proceed) {
        this.emitProgress(
          {
            phase: 'available',
            downloadedBytes: 0,
            totalBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            error: null,
            errorCode: 'UPDATE_ABORTED_UNSAVED_DRAFTS',
            message: '已取消应用更新安装（已为您保留未保存代码草稿）'
          },
          true
        );
        return this.getStateSnapshot();
      }
    }

    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.cancelledByUser = false;

    fs.mkdirSync(this.updatesDir, { recursive: true, mode: 0o700 });
    const partPath = path.join(this.updatesDir, `${dmgFilename}.part`);
    const finalDmgPath = path.join(this.updatesDir, dmgFilename);
    this.downloadedDmgPath = null;
    this.verifiedDmgSha256 = null;
    this.canOpenDmg = false;

    try {
      fs.rmSync(partPath, { force: true });
      fs.rmSync(finalDmgPath, { force: true });

      // 1. Stream download .dmg -> <userData>/updates/<filename>.part
      const downloadedSize = await this.streamDownloadDmg({
        downloadUrl: release.dmgDownloadUrl,
        expectedBytes: release.dmgSizeBytes,
        partPath,
        version: release.version,
        signal: abortController.signal
      });

      // 2. Fetch SHA256SUMS.txt & verify SHA-256 BEFORE any mount or installation
      this.emitProgress(
        {
          phase: 'verifying-sha256',
          downloadedBytes: downloadedSize,
          totalBytes: downloadedSize,
          percent: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          error: null,
          errorCode: null,
          message: '正在获取 SHA256SUMS.txt 并校验安装包防篡改摘要…'
        },
        true
      );

      let expectedSha256: string | null = null;
      if (release.sha256SumsUrl) {
        const { bodyText: sumsText } = await fetchTextWithRedirects(
          release.sha256SumsUrl,
          abortController.signal,
          'text/plain, */*',
          512 * 1024
        );
        const sumsMap = parseSha256SumsText(sumsText);
        expectedSha256 = sumsMap.get(dmgFilename) ?? null;
        if (!expectedSha256 && sumsMap.size === 1) {
          for (const [k, v] of sumsMap.entries()) {
            if (k.toLowerCase().endsWith('.dmg')) {
              expectedSha256 = v;
              break;
            }
          }
        }
      } else if (release.inlineDmgSha256) {
        expectedSha256 = release.inlineDmgSha256;
      }

      if (!expectedSha256 || !SHA256_HEX_REGEX.test(expectedSha256)) {
        fs.rmSync(partPath, { force: true });
        throw new Error(
          `SHA256_MANIFEST_MISSING: 未在 SHA256SUMS.txt 中找到 ${dmgFilename} 的有效 SHA-256 校验摘要，已拒绝安装`
        );
      }

      const actualDigest = await computeStreamingSha256(partPath, {
        shouldAbort: () => abortController.signal.aborted,
        onChunkBytes: (_len, cumulative) => {
          const pct = Math.min(
            100,
            Math.round((cumulative / Math.max(1, downloadedSize)) * 100)
          );
          this.emitProgress({
            phase: 'verifying-sha256',
            downloadedBytes: downloadedSize,
            totalBytes: downloadedSize,
            percent: pct,
            message: `正在执行安装包 SHA-256 完整性强校验 (${pct}%)…`
          });
        }
      });

      if (
        !timingSafeEqualHex64(actualDigest.sha256, expectedSha256) ||
        (release.dmgSizeBytes > 0 && actualDigest.sizeBytes !== release.dmgSizeBytes)
      ) {
        // Hard security invariant: immediately delete tampered/corrupted file and abort!
        fs.rmSync(partPath, { force: true });
        fs.rmSync(finalDmgPath, { force: true });
        const tamperMsg = `DMG_SHA256_MISMATCH: 安装包 SHA-256 校验失败（期望 ${expectedSha256.slice(
          0,
          12
        )}…，实际 ${actualDigest.sha256.slice(
          0,
          12
        )}…），文件可能损坏或遭篡改，已立即销毁并终止安装！`;
        this.emitProgress(
          {
            phase: 'error',
            downloadedBytes: 0,
            totalBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            errorCode: 'DMG_SHA256_MISMATCH',
            error: tamperMsg,
            message: tamperMsg
          },
          true
        );
        return this.getStateSnapshot();
      }

      fs.renameSync(partPath, finalDmgPath);
      this.verifiedDmgSha256 = expectedSha256;

      // 3. Silently mount DMG read-only via `hdiutil attach -nobrowse -readonly -plist` & audit bundle
      this.emitProgress(
        {
          phase: 'auditing-dmg',
          downloadedBytes: downloadedSize,
          totalBytes: downloadedSize,
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: null,
          message: 'SHA-256 校验通过，正在静默挂载并审计应用签名与虚拟化权限…'
        },
        true
      );

      let mountPoint: string | null = null;
      let rootDevEntry: string | null = null;
      let stagedUpdateAppPath: string | null = null;

      try {
        const { stdout: attachPlistStdout } = await execFileAsync(
          '/usr/bin/hdiutil',
          ['attach', '-nobrowse', '-readonly', '-plist', finalDmgPath],
          {
            env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
            encoding: 'buffer',
            timeout: 45000,
            maxBuffer: 4 * 1024 * 1024
          }
        );

        const attachInfo = await parsePlistBufferToJson<{
          'system-entities'?: Array<Record<string, unknown>>;
        }>(attachPlistStdout);
        const entities = Array.isArray(attachInfo['system-entities'])
          ? attachInfo['system-entities']
          : [];
        for (const ent of entities) {
          if (typeof ent['dev-entry'] === 'string' && !rootDevEntry) {
            rootDevEntry = ent['dev-entry'];
          }
          if (typeof ent['mount-point'] === 'string' && ent['mount-point'].trim()) {
            mountPoint = ent['mount-point'].trim();
            if (typeof ent['dev-entry'] === 'string') {
              rootDevEntry = ent['dev-entry'];
            }
            break;
          }
        }

        if (!mountPoint || !fs.existsSync(mountPoint)) {
          throw new Error('DMG_MOUNT_FAILED: 无法静默挂载更新镜像卷');
        }

        const mountedAppPath = path.join(mountPoint, EXPECTED_APP_BUNDLE_DISPLAY_NAME);
        if (!fs.existsSync(mountedAppPath)) {
          throw new Error(
            `BUNDLE_AUDIT_FAILED: 镜像卷内未找到 ${EXPECTED_APP_BUNDLE_DISPLAY_NAME}`
          );
        }
        const mountedAppStat = fs.lstatSync(mountedAppPath);
        if (!mountedAppStat.isDirectory() || mountedAppStat.isSymbolicLink()) {
          throw new Error(
            `BUNDLE_AUDIT_FAILED: 镜像卷内 ${EXPECTED_APP_BUNDLE_DISPLAY_NAME} 不是合法目录`
          );
        }

        // 3a. Verify Info.plist CFBundleIdentifier & version >= expectedVersion
        const infoPlistPath = path.join(mountedAppPath, 'Contents', 'Info.plist');
        if (!fs.existsSync(infoPlistPath)) {
          throw new Error('BUNDLE_AUDIT_FAILED: 应用包缺少 Contents/Info.plist');
        }
        const infoPlist = await readPlistFileAsJson<Record<string, unknown>>(infoPlistPath);
        const bundleId = String(infoPlist.CFBundleIdentifier ?? '').trim();
        if (bundleId !== EXPECTED_APP_BUNDLE_IDENTIFIER) {
          throw new Error(
            `BUNDLE_AUDIT_FAILED: 应用 Bundle Identifier 不匹配（期望 ${EXPECTED_APP_BUNDLE_IDENTIFIER}，实际 '${bundleId}'）`
          );
        }
        const bundleShortVer = String(infoPlist.CFBundleShortVersionString ?? '').trim();
        if (!parseSemver(bundleShortVer)) {
          throw new Error(
            `BUNDLE_AUDIT_FAILED: Info.plist 版本号非法 ('${bundleShortVer}')`
          );
        }
        if (compareSemver(bundleShortVer, release.version) < 0) {
          throw new Error(
            `BUNDLE_AUDIT_FAILED: 安装包内版本 (${bundleShortVer}) 低于期望版本 (${release.version})`
          );
        }
        if (compareSemver(bundleShortVer, this.options.currentAppVersion) <= 0) {
          throw new Error(
            `BUNDLE_AUDIT_FAILED: 安装包内版本 (${bundleShortVer}) 未高于当前运行版本 (${this.options.currentAppVersion})`
          );
        }

        // Also check inner Contents/Resources/app/package.json version if present
        const innerPkgPath = path.join(
          mountedAppPath,
          'Contents',
          'Resources',
          'app',
          'package.json'
        );
        if (fs.existsSync(innerPkgPath)) {
          const innerPkg = JSON.parse(fs.readFileSync(innerPkgPath, 'utf8')) as {
            version?: string;
          };
          if (
            typeof innerPkg.version === 'string' &&
            (!parseSemver(innerPkg.version) ||
              compareSemver(innerPkg.version, release.version) < 0)
          ) {
            throw new Error(
              `BUNDLE_AUDIT_FAILED: 内嵌 package.json 版本 (${innerPkg.version}) 与目标版本 (${release.version}) 不一致`
            );
          }
        }

        // 3b. Verify embedded gulugulu-engine-host exists, passes strict codesign & retains com.apple.security.virtualization
        const embeddedEngineHost = path.join(
          mountedAppPath,
          'Contents',
          'Resources',
          'bin',
          'gulugulu-engine-host'
        );
        await verifyVirtualizationDaemonBinary(embeddedEngineHost);

        // 3c. Verify outer Gulugulu Cage.app deep codesign seal
        await execFileAsync(
          '/usr/bin/codesign',
          ['--verify', '--deep', '--strict', mountedAppPath],
          {
            env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
            timeout: 30000
          }
        );

        // 4. Dev-mode protection (!app.isPackaged): NEVER overwrite node_modules/electron!
        if (!this.options.isPackaged) {
          this.downloadedDmgPath = finalDmgPath;
          this.canOpenDmg = true;
          this.emitProgress(
            {
              phase: 'ready-to-open-dmg',
              percent: 100,
              speedBytesPerSec: 0,
              etaSeconds: null,
              error: null,
              errorCode: null,
              message:
                '当前为源码开发模式，已为您校验并准备好安装包（可点击打开 DMG）'
            },
            true
          );
          return this.getStateSnapshot();
        }

        // 5. Standalone Packaged Mode: check target .app location & write permissions
        const targetAppPath = this.appBundlePath;
        if (!targetAppPath) {
          this.downloadedDmgPath = finalDmgPath;
          this.canOpenDmg = true;
          this.emitProgress(
            {
              phase: 'ready-to-open-dmg',
              percent: 100,
              message:
                '未能解析当前 .app 包路径，已为您完成全部安全校验，请点击直接打开 DMG 手动拖入 Applications。'
            },
            true
          );
          return this.getStateSnapshot();
        }

        const parentDir = path.dirname(targetAppPath);
        const writeCheck = isParentDirectoryWritable(parentDir);
        if (!writeCheck.writable) {
          this.downloadedDmgPath = finalDmgPath;
          this.canOpenDmg = true;
          this.emitProgress(
            {
              phase: 'ready-to-open-dmg',
              percent: 100,
              error: null,
              errorCode: null,
              message:
                writeCheck.reason ??
                '目标目录无写权限，请先拖入 /Applications 或点击直接打开已校验的 DMG。'
            },
            true
          );
          return this.getStateSnapshot();
        }

        // 6. Stage new Gulugulu Cage.app next to current .app via `ditto` & verify integrity on target volume
        const candidateStagingPath = path.join(
          parentDir,
          `.GuluguluCage.update-${process.pid}.app`
        );
        this.emitProgress(
          {
            phase: 'installing',
            percent: 100,
            speedBytesPerSec: 0,
            etaSeconds: null,
            message: `正在将 Gulugulu Cage v${release.version} 写入同级安全暂存目录…`
          },
          true
        );

        try {
          fs.rmSync(candidateStagingPath, { recursive: true, force: true });
          await execFileAsync('/usr/bin/ditto', [mountedAppPath, candidateStagingPath], {
            env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
            timeout: 90000
          });
          // Strip stray quarantine xattrs if present while preserving inside-out code signatures
          await execFileAsync('/usr/bin/xattr', ['-cr', candidateStagingPath], {
            env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
            timeout: 15000
          }).catch(() => {});

          await verifyVirtualizationDaemonBinary(
            path.join(
              candidateStagingPath,
              'Contents',
              'Resources',
              'bin',
              'gulugulu-engine-host'
            )
          );
          await execFileAsync(
            '/usr/bin/codesign',
            ['--verify', '--deep', '--strict', candidateStagingPath],
            {
              env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
              timeout: 30000
            }
          );
          stagedUpdateAppPath = candidateStagingPath;
        } catch (stageErr) {
          try {
            fs.rmSync(candidateStagingPath, { recursive: true, force: true });
          } catch {
            // Ignore cleanup failure
          }
          const errMsg = stageErr instanceof Error ? stageErr.message : String(stageErr);
          if (/EACCES|EPERM|EROFS|Permission denied|Read-only file system/i.test(errMsg)) {
            this.downloadedDmgPath = finalDmgPath;
            this.canOpenDmg = true;
            this.emitProgress(
              {
                phase: 'ready-to-open-dmg',
                percent: 100,
                error: null,
                errorCode: null,
                message: `应用所在目录（${parentDir}）无法直接覆盖写入，已为您完成 SHA-256 强校验，请点击打开 DMG 拖入 /Applications 更新。`
              },
              true
            );
            return this.getStateSnapshot();
          }
          throw stageErr;
        }
      } finally {
        await detachDmgVolumeSafely(mountPoint, rootDevEntry);
      }

      if (!stagedUpdateAppPath || !this.appBundlePath) {
        return this.getStateSnapshot();
      }

      // 7. P0-03 Final Atomic Unsaved-Draft Guard + Editor Write Lock BEFORE spawning swap helper!
      //    If the user edited any file during DMG download, or cancels / save fails, NEVER spawn swap helper and NEVER exit!
      if (this.options.confirmUnsavedDraftsBeforeInstall) {
        const finalGuard = await this.options.confirmUnsavedDraftsBeforeInstall({
          lockEditorOnProceed: true
        });
        if (!finalGuard.proceed) {
          try {
            fs.rmSync(stagedUpdateAppPath, { recursive: true, force: true });
          } catch {
            // Ignore cleanup race
          }
          await this.options.unlockEditorAfterAbortedInstall?.().catch(() => {});
          this.emitProgress(
            {
              phase: 'available',
              downloadedBytes: 0,
              totalBytes: 0,
              percent: 0,
              speedBytesPerSec: 0,
              etaSeconds: null,
              error: null,
              errorCode: 'UPDATE_ABORTED_UNSAVED_DRAFTS',
              message: '未保存草稿未完成保存，已中止替换升级并继续保持应用运行'
            },
            true
          );
          return this.getStateSnapshot();
        }
      }

      // 8. Spawn detached atomic swap & relaunch helper, then gracefully shut down old app!
      const targetAppPath = this.appBundlePath;
      const parentDir = path.dirname(targetAppPath);
      const backupAppPath = path.join(parentDir, `.GuluguluCage.backup-${process.pid}.app`);
      const helperScriptPath = path.join(
        this.updatesDir,
        `apply-update-${process.pid}.sh`
      );
      const helperLogPath = path.join(this.updatesDir, 'last-update.log');

      let helperSpawned = false;
      try {
        fs.writeFileSync(helperScriptPath, DETACHED_ATOMIC_SWAP_SCRIPT, {
          encoding: 'utf8',
          mode: 0o700
        });

        const openExtraArgs = this.options.getRelaunchOpenArguments?.() ?? [];
        const bgFlag = this.options.backgroundRelaunch ? '1' : '0';

        const helperChild = spawn(
          '/bin/sh',
          [
            helperScriptPath,
            String(process.pid),
            targetAppPath,
            stagedUpdateAppPath,
            backupAppPath,
            finalDmgPath,
            helperScriptPath,
            helperLogPath,
            bgFlag,
            ...openExtraArgs
          ],
          {
            cwd: '/tmp',
            detached: true,
            stdio: 'ignore',
            env: {
              PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
              LC_ALL: 'C'
            }
          }
        );
        helperChild.unref();
        helperSpawned = true;
      } finally {
        if (!helperSpawned) {
          await this.options.unlockEditorAfterAbortedInstall?.().catch(() => {});
        }
      }

      this.emitProgress(
        {
          phase: 'restarting',
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          error: null,
          errorCode: null,
          message: `校验完成，正在原位升级至 v${release.version} 并自动重启…`
        },
        true
      );

      // Defer graceful shutdown slightly so IPC response & synchronous verify report flush cleanly first
      setTimeout(() => {
        void this.options.onRequestGracefulQuit();
      }, 150);

      return this.getStateSnapshot();
    } catch (err) {
      try {
        fs.rmSync(partPath, { force: true });
      } catch {
        // Ignore
      }
      if (!this.canOpenDmg) {
        try {
          fs.rmSync(finalDmgPath, { force: true });
        } catch {
          // Ignore
        }
      }

      if (this.cancelledByUser) {
        this.emitProgress(
          {
            phase: this.appUpdateAvailable ? 'available' : 'idle',
            downloadedBytes: 0,
            totalBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            error: null,
            errorCode: null,
            message: '已取消应用更新下载'
          },
          true
        );
        return this.getStateSnapshot();
      }

      const rawMsg = err instanceof Error ? err.message : String(err);
      const codeMatch = /^([A-Z0-9_]+):\s*/.exec(rawMsg);
      const errorCode = codeMatch ? codeMatch[1] : 'INSTALL_FAILED';
      this.emitProgress(
        {
          phase: 'error',
          speedBytesPerSec: 0,
          etaSeconds: null,
          errorCode,
          error: rawMsg,
          message: rawMsg
        },
        true
      );
      return this.getStateSnapshot();
    } finally {
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }
    }
  }

  private async streamDownloadDmg(params: {
    downloadUrl: string;
    expectedBytes: number;
    partPath: string;
    version: string;
    signal: AbortSignal;
  }): Promise<number> {
    const { downloadUrl, expectedBytes, partPath, version, signal } = params;
    const stream = await openElectronNetStream({
      url: downloadUrl,
      userAgent: UPDATER_HTTP_USER_AGENT,
      signal,
      timeoutMs: HTTP_CONNECT_IDLE_TIMEOUT_MS,
      timeoutErrorMessage: `连接更新服务器超时（30s），请检查网络、macOS 系统代理或配置镜像地址（URL: ${downloadUrl}）`
    });
    const status = stream.status;
    if (status !== 200 && status !== 206) {
      await stream.cancel();
      throw new Error(
        `DOWNLOAD_HTTP_${status}: 下载安装包失败（${formatHttpStatusLabel(status, stream.statusText)}，URL: ${downloadUrl}）`
      );
    }

    const contentLengthHeader = Number(stream.headers.get('content-length') ?? 0);
    const totalBytes =
      expectedBytes > 0
        ? expectedBytes
        : Number.isFinite(contentLengthHeader) && contentLengthHeader > 0
          ? Math.round(contentLengthHeader)
          : 0;

    this.emitProgress(
      {
        phase: 'downloading',
        downloadedBytes: 0,
        totalBytes,
        percent: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        error: null,
        errorCode: null,
        message: `正在下载 Gulugulu Cage v${version} 安装包…`
      },
      true
    );

    const ws = fs.createWriteStream(partPath, { flags: 'w', mode: 0o600 });
    const startMs = Date.now();
    let lastSampleMs = startMs;
    let lastSampleBytes = 0;
    let smoothedSpeed = 0;

    const downloadedBytes = await stream.readBodyToWriteStream({
      ws,
      initialBytes: 0,
      maxTotalBytes: expectedBytes > 0 ? expectedBytes : 0,
      onProgress: (cumulativeBytes) => {
        const now = Date.now();
        const dtSec = (now - lastSampleMs) / 1000;
        if (dtSec >= 0.25) {
          const instant = (cumulativeBytes - lastSampleBytes) / dtSec;
          smoothedSpeed =
            smoothedSpeed > 0 ? smoothedSpeed * 0.65 + instant * 0.35 : instant;
          lastSampleMs = now;
          lastSampleBytes = cumulativeBytes;
        } else if (smoothedSpeed === 0 && now > startMs) {
          smoothedSpeed = (cumulativeBytes * 1000) / Math.max(1, now - startMs);
        }

        const pct =
          totalBytes > 0
            ? Math.min(100, Math.round((cumulativeBytes / totalBytes) * 100))
            : 0;
        const remaining =
          totalBytes > 0 ? Math.max(0, totalBytes - cumulativeBytes) : 0;
        const etaSeconds =
          totalBytes > 0 && smoothedSpeed > 1024
            ? Math.max(0, Math.ceil(remaining / smoothedSpeed))
            : null;

        this.emitProgress({
          phase: 'downloading',
          downloadedBytes: cumulativeBytes,
          totalBytes,
          percent: pct,
          speedBytesPerSec: Math.round(smoothedSpeed),
          etaSeconds,
          message:
            totalBytes > 0
              ? `正在下载 Gulugulu Cage v${version} (${pct}%)…`
              : `正在下载 Gulugulu Cage v${version}…`
        });
      }
    });

    if (totalBytes > 0 && downloadedBytes !== totalBytes) {
      throw new Error(
        `下载未完整结束（已接收 ${downloadedBytes} / ${totalBytes} 字节，URL: ${downloadUrl}）`
      );
    }

    if (downloadedBytes <= 0) {
      throw new Error(`DOWNLOAD_EMPTY: 下载的安装包为空文件（URL: ${downloadUrl}）`);
    }
    return downloadedBytes;
  }

  public async installEngineUpdate(): Promise<AppUpdaterStateSnapshot> {
    if (this.activeTaskPromise) {
      return this.activeTaskPromise;
    }

    const task = this.runEngineUpdate();
    this.activeTaskPromise = task;
    try {
      return await task;
    } finally {
      if (this.activeTaskPromise === task) {
        this.activeTaskPromise = null;
      }
    }
  }

  private async runEngineUpdate(): Promise<AppUpdaterStateSnapshot> {
    if (!this.engineUpdateAvailable || !this.remoteEngineManifestUrl) {
      await this.runCheckForUpdates(false);
    }
    if (!this.engineUpdateAvailable || !this.remoteEngineManifestUrl) {
      const localEngine = this.readDeployedEngineManifest();
      this.emitProgress(
        {
          phase: this.appUpdateAvailable ? 'available' : 'up-to-date',
          error: null,
          errorCode: null,
          message: `无头引擎底座已是最新版本${
            localEngine ? ` (v${localEngine.imageVersion})` : ''
          }`
        },
        true
      );
      return this.getStateSnapshot();
    }

    // P1-03: Create a single transaction-wide AbortController BEFORE VM shutdown begins
    // so clicking Cancel while `stopHeadlessVM` is in-flight is NEVER overwritten by a later AbortController!
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.cancelledByUser = false;

    try {
      this.emitProgress(
        {
          phase: 'updating-engine',
          downloadedBytes: 0,
          totalBytes: this.remoteEngineManifest?.archive.sizeBytes ?? 0,
          percent: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          error: null,
          errorCode: null,
          message: '正在优雅停止当前无头微内核 VM 并准备更新引擎底座…'
        },
        true
      );

      const installedManifest = await this.options.runEngineUpdateInstall({
        manifestUrl: this.remoteEngineManifestUrl,
        signal: abortController.signal,
        onProgress: (p) => {
          this.emitProgress({
            phase: 'updating-engine',
            downloadedBytes: p.downloadedBytes,
            totalBytes: p.totalBytes,
            percent: p.percent,
            speedBytesPerSec: p.speedBytesPerSec,
            etaSeconds: p.etaSeconds,
            message: p.message
          });
        }
      });

      if (!installedManifest) {
        throw new Error('ENGINE_UPDATE_FAILED: 无头引擎底座更新未完成');
      }

      this.engineUpdateAvailable = false;
      this.engineUpdateReason = 'none';
      this.emitProgress(
        {
          phase: this.appUpdateAvailable ? 'available' : 'up-to-date',
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          error: null,
          errorCode: null,
          message: this.appUpdateAvailable
            ? `引擎底座已升级至 v${installedManifest.imageVersion} 并重新上线（应用 v${
                this.remoteRelease?.version ?? ''
              } 可继续更新）`
            : `引擎底座已无损升级至 v${installedManifest.imageVersion} 并重新启动`
        },
        true
      );
      return this.getStateSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg === 'ENGINE_UPDATE_CANCELLED' ||
        msg.startsWith('ENGINE_UPDATE_CANCELLED:')
      ) {
        const nextPhase: AppUpdaterPhase =
          this.appUpdateAvailable || this.engineUpdateAvailable ? 'available' : 'idle';
        this.emitProgress(
          {
            phase: nextPhase,
            downloadedBytes: 0,
            totalBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            error: null,
            errorCode: null,
            message: '已取消下载并清理临时文件'
          },
          true
        );
        return this.getStateSnapshot();
      }
      const codeMatch = /^([A-Z0-9_]+):\s*/.exec(msg);
      const errorCode = codeMatch ? codeMatch[1] : 'ENGINE_UPDATE_FAILED';
      const cleanMsg = msg.replace(/^[A-Z0-9_]+:\s*/, '');
      this.emitProgress(
        {
          phase: 'error',
          speedBytesPerSec: 0,
          etaSeconds: null,
          errorCode,
          error: msg,
          message: `更新引擎底座失败：${cleanMsg}`
        },
        true
      );
      return this.getStateSnapshot();
    } finally {
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }
    }
  }

  public async openVerifiedDmg(): Promise<AppUpdaterOpenDmgResult> {
    if (!this.downloadedDmgPath || !fs.existsSync(this.downloadedDmgPath)) {
      return {
        ok: false,
        path: null,
        error: '本地未找到已校验的 DMG 安装包，请重新下载更新'
      };
    }
    const openErr = await shell.openPath(this.downloadedDmgPath);
    if (openErr) {
      shell.showItemInFolder(this.downloadedDmgPath);
      return {
        ok: true,
        path: this.downloadedDmgPath
      };
    }
    return {
      ok: true,
      path: this.downloadedDmgPath
    };
  }
}
