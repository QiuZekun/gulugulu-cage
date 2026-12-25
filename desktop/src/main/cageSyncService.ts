import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { session } from 'electron';
import { countryCodeToFlag, inferRegionDefaultsFromCountry } from '../shared/regionPresets';
import {
  PRESET_BOOKMARKS,
  sanitizeBookmarksList,
  type BookmarkPreset,
  type CageId,
  type CageProfileDTO,
  type CageSyncDeleteCloudResult,
  type CageSyncDirectoryMode,
  type CageSyncExportFileInput,
  type CageSyncExportFileResult,
  type CageSyncImportFileInput,
  type CageSyncImportFilePreview,
  type CageSyncImportFileResult,
  type CageSyncItemSummary,
  type CageSyncManifestEntry,
  type CageSyncManifestFile,
  type CageSyncPullInput,
  type CageSyncPullResult,
  type CageSyncPushInput,
  type CageSyncPushResult,
  type CageSyncSettingsPatch,
  type CageSyncStatusKind,
  type CageSyncStatusSnapshot,
  type GulucageEnvelopeHeader,
  type WorkbenchStateSnapshot
} from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';
import type { KeychainSecretStore } from './keychainSecretStore';
import type {
  ProxyNodePoolService,
  SyncedPoolNodeSnapshot
} from './proxyNodePoolService';

export const GULUCAGE_MAGIC = 'GULUCAGE_V1' as const;
export const GULUCAGE_SCHEMA_VERSION = 1 as const;
export const GULUCAGE_SCRYPT_N = 32768;
export const GULUCAGE_SCRYPT_R = 8;
export const GULUCAGE_SCRYPT_P = 1;
export const GULUCAGE_KEY_LEN = 32;
export const GULUCAGE_GCM_IV_BYTES = 12;
export const GULUCAGE_GCM_TAG_BYTES = 16;
export const GULUCAGE_SALT_BYTES = 32;
export const SYNC_MANIFEST_FILENAME = 'sync-manifest.json';
export const DEFAULT_ICLOUD_SYNC_SUBDIR = 'Gulugulu Cage Sync';

const MAX_GULUCAGE_FILE_BYTES = 32 * 1024 * 1024; // 32 MiB envelope cap
const MAX_DECOMPRESSED_JSON_BYTES = 48 * 1024 * 1024; // 48 MiB gunzip cap
const MAX_GUEST_TAR_COMPRESSED_BYTES = 8 * 1024 * 1024; // 8 MiB tar.gz cap
const MAX_GUEST_TAR_UNCOMPRESSED_BYTES = 24 * 1024 * 1024; // 24 MiB uncompressed cap
const MAX_SINGLE_CREDENTIAL_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB general single-file cap
const MAX_CLAUDE_PROJECTS_FILE_BYTES = 1024 * 1024; // 1 MiB .claude/projects cap
const MACHINE_ID_HEX_REGEX = /^[0-9a-f]{32}$/;
const CAGE_ID_SAFE_REGEX = /^[a-zA-Z0-9_-]{2,48}$/;

export interface SerializedCageCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  session: boolean;
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

export interface EncryptedCageProxySecretsPayload {
  included: boolean;
  exitPassword?: string | null;
  relayPassword?: string | null;
  poolNodes?: SyncedPoolNodeSnapshot[];
}

export interface EncryptedCageGuestStatePayload {
  machineId: string | null;
  homeTarGzB64: string;
  includedFiles: string[];
}

export interface DecryptedGulucagePayload {
  schemaVersion: 1;
  exportedAt: string;
  sourceDeviceName: string;
  sourceDeviceId: string;
  profile: CageProfileDTO;
  bookmarks: BookmarkPreset[];
  proxySecrets: EncryptedCageProxySecretsPayload;
  browserCookies: SerializedCageCookie[];
  guestState: EncryptedCageGuestStatePayload;
}

interface GulucageEnvelopeDiskFile extends GulucageEnvelopeHeader {
  ciphertextB64: string;
}

interface LocalCageSyncLedgerRecord {
  cageId: CageId;
  lastSyncedCloudSha256: string;
  lastSyncedCloudUpdatedAt: string;
  lastSyncedLocalUpdatedAt: string;
  lastSyncedLocalDigest: string;
  lastSyncedAt: string;
}

interface CageSyncSettingsDiskFile {
  schemaVersion: 1;
  deviceId: string;
  syncMode: CageSyncDirectoryMode;
  customSyncDir: string | null;
  rememberPassphraseInKeychain: boolean;
  includeProxySecretsDefault: boolean;
  cageLedger: Record<CageId, LocalCageSyncLedgerRecord>;
}

export interface CageSyncServiceDeps {
  userDataDir: string;
  keychainStore: KeychainSecretStore;
  getProfileStore: () => CageProfileStore | null;
  getPoolService: () => ProxyNodePoolService | null;
  getBrowserManager: () => CageBrowserManager | null;
  getEngineClient: () => EngineHostClient | null;
  isEngineUpgradeInProgress?: () => boolean;
  getFallbackBookmarks: () => BookmarkPreset[];
  saveFallbackBookmarks?: (bookmarks: BookmarkPreset[]) => BookmarkPreset[];
}

function atomicWritePrivateFile(filePath: string, content: string | Buffer): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  );
  let fd = -1;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    if (typeof content === 'string') {
      fs.writeFileSync(fd, content, 'utf8');
    } else {
      fs.writeFileSync(fd, content);
    }
    fs.fsyncSync(fd);
    fs.fchmodSync(fd, 0o600);
    fs.closeSync(fd);
    fd = -1;
    fs.renameSync(tmpPath, filePath);
    fs.chmodSync(filePath, 0o600);
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close cleanup errors
      }
    }
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore temp unlink errors
      }
    }
  }
}

function detectMacDeviceName(): string {
  const override = process.env.GULUGULU_DEVICE_NAME_OVERRIDE?.trim();
  if (override) {
    return override.slice(0, 80);
  }
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      if (out) {
        return out.slice(0, 80);
      }
    } catch {
      // Fall back to os.hostname()
    }
  }
  return (os.hostname() || 'Mac').slice(0, 80);
}

function resolveICloudCloudDocsRoot(): string {
  const envOverride = process.env.GULUGULU_ICLOUD_ROOT_OVERRIDE?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  return path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
}

export function buildGulucageHeaderAadBuffer(header: GulucageEnvelopeHeader): Buffer {
  const canonicalAad = JSON.stringify({
    magic: header.magic,
    schemaVersion: header.schemaVersion,
    cageId: header.cageId,
    cageName: header.cageName,
    countryCode: header.countryCode,
    flag: header.flag,
    updatedAt: header.updatedAt,
    sourceDeviceName: header.sourceDeviceName,
    ...(typeof header.sourceDeviceId === 'string'
      ? { sourceDeviceId: header.sourceDeviceId }
      : {}),
    ...(typeof header.hasProxySecrets === 'boolean'
      ? { hasProxySecrets: header.hasProxySecrets }
      : {}),
    ...(typeof header.cookieCount === 'number'
      ? { cookieCount: header.cookieCount }
      : {}),
    ...(typeof header.cliFileCount === 'number'
      ? { cliFileCount: header.cliFileCount }
      : {}),
    kdf: {
      alg: header.kdf.alg,
      N: header.kdf.N,
      r: header.kdf.r,
      p: header.kdf.p,
      saltB64: header.kdf.saltB64,
      keyLen: header.kdf.keyLen
    },
    cipher: header.cipher,
    ivB64: header.ivB64
  });
  return Buffer.from(canonicalAad, 'utf8');
}

function deriveScryptKeyAsync(
  passphrase: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keyLen: number }
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      passphrase.normalize('NFC'),
      salt,
      params.keyLen,
      {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: 128 * 1024 * 1024
      },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      }
    );
  });
}

function strictDecodeBase64(raw: string, fieldName: string): Buffer {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    throw new Error(`加密快照格式损坏：字段 ${fieldName} 不是有效的 Base64 编码`);
  }
  return Buffer.from(trimmed, 'base64');
}

function computeLocalProfileDigest(profile: CageProfileDTO): string {
  const canonical = JSON.stringify({
    id: profile.id,
    name: profile.name,
    countryCode: profile.countryCode,
    countryName: profile.countryName,
    timezone: profile.timezone,
    locale: profile.locale,
    acceptLanguage: profile.acceptLanguage,
    startUrl: profile.startUrl,
    fingerprintSeed: profile.fingerprintSeed ?? '',
    fingerprintIsolationEnabled: profile.fingerprintIsolationEnabled !== false,
    proxy: profile.proxy,
    hasProxyPassword: profile.hasProxyPassword,
    hasRelayProxyPassword: Boolean(profile.hasRelayProxyPassword),
    updatedAt: profile.updatedAt
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Pure-TypeScript host-side pre-firewall for Guest `home_tar_gz_b64` archives.
 * Audits every 512-byte POSIX/USTAR/PAX/GNU tar header in memory BEFORE touching any local
 * CageProfile, Keychain secret, Chromium Cookie store, or calling `gulugulu-engined`.
 * 100% blocks absolute paths, `..` traversal, symlinks/hardlinks, device/FIFO nodes, and
 * non-allowlisted home paths (complementing Layer-2 Python `tarfile` firewall inside Linux VM).
 */
export function auditGuestHomeTarGzBase64(homeTarGzB64: string): {
  fileCount: number;
  uncompressedBytes: number;
} {
  const trimmed = (homeTarGzB64 ?? '').trim();
  if (!trimmed) {
    return { fileCount: 0, uncompressedBytes: 0 };
  }
  if (trimmed.length > Math.ceil((MAX_GUEST_TAR_COMPRESSED_BYTES * 4) / 3) + 64) {
    throw new Error('CLI 凭证归档体积超过 8 MiB 安全上限');
  }
  const gzBuf = strictDecodeBase64(trimmed, 'guestState.homeTarGzB64');
  if (gzBuf.length > MAX_GUEST_TAR_COMPRESSED_BYTES) {
    throw new Error(`CLI 凭证压缩包 (${gzBuf.length} bytes) 超过 8 MiB 安全上限`);
  }

  let tarBuf: Buffer;
  try {
    tarBuf = zlib.gunzipSync(gzBuf, {
      maxOutputLength: MAX_GUEST_TAR_UNCOMPRESSED_BYTES + 2 * 1024 * 1024
    });
  } catch (err) {
    throw new Error(
      `CLI 凭证 tar.gz 解压校验失败：${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (tarBuf.length % 512 !== 0) {
    throw new Error('CLI 凭证 tar 归档块对齐损坏');
  }

  const validateAllowlistedRelPath = (rawName: string, isDir: boolean): number => {
    if (!rawName || rawName.includes('\0') || rawName.includes('\\')) {
      throw new Error(`安全防火墙拦截非法归档路径：${JSON.stringify(rawName)}`);
    }
    if (rawName.startsWith('/')) {
      throw new Error(`安全防火墙拦截绝对路径：${rawName}`);
    }
    const stripped = rawName.replace(/\/+$/, '');
    if (!stripped) {
      throw new Error(`安全防火墙拦截根路径条目：${rawName}`);
    }
    const rawParts = stripped.split('/');
    if (rawParts.includes('..')) {
      throw new Error(`安全防火墙拦截路径穿越 '..'：${rawName}`);
    }
    const parts = rawParts[0] === '.' && rawParts.length > 1 ? rawParts.slice(1) : rawParts;
    if (parts.length === 0 || parts.some((seg) => !seg || seg === '.' || seg === '..')) {
      throw new Error(`安全防火墙拦截畸形相对路径：${rawName}`);
    }

    const normRel = parts.join('/');
    if (normRel === '.gitconfig' || normRel === '.claude.json') {
      if (isDir) {
        throw new Error(`安全防火墙拦截目录伪装凭证文件：${normRel}`);
      }
      return MAX_SINGLE_CREDENTIAL_FILE_BYTES;
    }

    if (parts[0] === '.gemini') {
      if (parts.length === 1) {
        if (!isDir) {
          throw new Error('安全防火墙拦截非目录 .gemini 条目');
        }
        return 0;
      }
      if (parts.length === 2 && (parts[1] === 'oauth_creds.json' || parts[1] === 'settings.json')) {
        if (isDir) {
          throw new Error(`安全防火墙拦截非普通文件：${normRel}`);
        }
        return MAX_SINGLE_CREDENTIAL_FILE_BYTES;
      }
      if (parts.length >= 2 && (parts[1] === 'antigravity-cli' || parts[1] === 'config')) {
        return isDir ? 0 : MAX_SINGLE_CREDENTIAL_FILE_BYTES;
      }
      throw new Error(`安全防火墙拦截未授权 .gemini 路径：${normRel}`);
    }

    if (parts[0] === '.claude') {
      if (parts.length === 1) {
        if (!isDir) {
          throw new Error('安全防火墙拦截非目录 .claude 条目');
        }
        return 0;
      }
      if (parts[1] === 'debug' || parts[1] === 'cache' || parts[1] === 'todos') {
        throw new Error(`安全防火墙拦截已排除的 .claude 缓存/日志目录：${normRel}`);
      }
      const cap =
        parts[1] === 'projects'
          ? MAX_CLAUDE_PROJECTS_FILE_BYTES
          : MAX_SINGLE_CREDENTIAL_FILE_BYTES;
      return isDir ? 0 : cap;
    }

    if (parts[0] === '.codex') {
      if (parts.length === 1) {
        if (!isDir) {
          throw new Error('安全防火墙拦截非目录 .codex 条目');
        }
        return 0;
      }
      if (parts[1] === 'log' || parts[1] === 'cache' || parts[1] === 'tmp') {
        throw new Error(`安全防火墙拦截已排除的 .codex 缓存/日志目录：${normRel}`);
      }
      return isDir ? 0 : MAX_SINGLE_CREDENTIAL_FILE_BYTES;
    }

    throw new Error(`安全防火墙拦截非白名单 Home 路径：${normRel}`);
  };

  const readCString = (buf: Buffer, start: number, len: number): string => {
    const slice = buf.subarray(start, start + len);
    const nulIdx = slice.indexOf(0);
    const end = nulIdx >= 0 ? nulIdx : slice.length;
    return slice.subarray(0, end).toString('utf8');
  };

  const parseTarSize = (buf: Buffer, start: number, len: number): number => {
    const firstByte = buf[start];
    if ((firstByte & 0x80) !== 0) {
      // Base-256 GNU binary size encoding
      let val = 0;
      for (let i = start + 1; i < start + len; i++) {
        val = val * 256 + buf[i];
      }
      return val;
    }
    const oct = readCString(buf, start, len).trim();
    if (!oct) {
      return 0;
    }
    const parsed = parseInt(oct, 8);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`安全防火墙拦截非法 tar 大小字段：${oct}`);
    }
    return parsed;
  };

  const parsePaxRecords = (payload: Buffer): Record<string, string> => {
    const out: Record<string, string> = {};
    const text = payload.toString('utf8');
    let idx = 0;
    while (idx < text.length) {
      const spaceIdx = text.indexOf(' ', idx);
      if (spaceIdx < 0) {
        break;
      }
      const recLen = parseInt(text.slice(idx, spaceIdx), 10);
      if (!Number.isFinite(recLen) || recLen <= spaceIdx - idx + 1) {
        break;
      }
      const record = text.slice(spaceIdx + 1, idx + recLen - 1);
      const eqIdx = record.indexOf('=');
      if (eqIdx > 0) {
        out[record.slice(0, eqIdx)] = record.slice(eqIdx + 1);
      }
      idx += recLen;
    }
    return out;
  };

  let offset = 0;
  let pendingPaxPath: string | null = null;
  let pendingPaxLinkPath: string | null = null;
  let pendingGnuLongName: string | null = null;
  let pendingGnuLongLink: string | null = null;
  let fileCount = 0;
  let uncompressedBytes = 0;
  let entryCount = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;

    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) {
      continue;
    }

    const typeByte = header[156];
    const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    const size = parseTarSize(header, 124, 12);
    const paddedDataBytes = Math.ceil(size / 512) * 512;
    if (offset + paddedDataBytes > tarBuf.length) {
      throw new Error('CLI 凭证 tar 归档被截断或声明大小越界');
    }

    const dataSlice = tarBuf.subarray(offset, offset + size);
    offset += paddedDataBytes;

    if (typeFlag === 'g') {
      const pax = parsePaxRecords(dataSlice);
      if (pax.linkpath) {
        throw new Error(`安全防火墙拦截全局 PAX 链接条目：${pax.linkpath}`);
      }
      continue;
    }
    if (typeFlag === 'x') {
      const pax = parsePaxRecords(dataSlice);
      if (pax.path !== undefined) {
        pendingPaxPath = pax.path;
      }
      if (pax.linkpath !== undefined) {
        pendingPaxLinkPath = pax.linkpath;
      }
      continue;
    }
    if (typeFlag === 'L') {
      pendingGnuLongName = readCString(dataSlice, 0, dataSlice.length);
      continue;
    }
    if (typeFlag === 'K') {
      pendingGnuLongLink = readCString(dataSlice, 0, dataSlice.length);
      continue;
    }

    entryCount += 1;
    if (entryCount > 2048) {
      throw new Error('安全防火墙拦截超出 2048 条目上限的 tar 归档');
    }

    const baseName = readCString(header, 0, 100);
    const ustarMagic = readCString(header, 257, 5);
    const ustarPrefix = ustarMagic === 'ustar' ? readCString(header, 345, 155) : '';
    const headerName = ustarPrefix ? `${ustarPrefix}/${baseName}` : baseName;
    const effectiveName = pendingPaxPath ?? pendingGnuLongName ?? headerName;
    const effectiveLink =
      pendingPaxLinkPath ?? pendingGnuLongLink ?? readCString(header, 157, 100);

    pendingPaxPath = null;
    pendingPaxLinkPath = null;
    pendingGnuLongName = null;
    pendingGnuLongLink = null;

    if (typeFlag === '1' || typeFlag === '2' || effectiveLink) {
      throw new Error(
        `安全防火墙拦截软链接/硬链接条目：${effectiveName} -> ${effectiveLink || '(link)'}`
      );
    }

    if (typeFlag !== '0' && typeFlag !== '5') {
      throw new Error(
        `安全防火墙拦截特殊设备/FIFO 条目：${effectiveName} (type=${typeFlag})`
      );
    }

    const isDir = typeFlag === '5';
    const maxFileBytes = validateAllowlistedRelPath(effectiveName, isDir);
    if (!isDir) {
      if (size > maxFileBytes) {
        throw new Error(
          `安全防火墙拦截超大单文件：${effectiveName} (${size} > ${maxFileBytes} bytes)`
        );
      }
      uncompressedBytes += size;
      if (uncompressedBytes > MAX_GUEST_TAR_UNCOMPRESSED_BYTES) {
        throw new Error('安全防火墙拦截超过 24 MiB 未压缩总量的归档');
      }
      fileCount += 1;
    }
  }

  return { fileCount, uncompressedBytes };
}

export function cookieToElectronSetDetails(
  cookie: SerializedCageCookie,
  nowUnixSeconds: number
): Electron.CookiesSetDetails | null {
  if (!cookie || typeof cookie.name !== 'string' || !cookie.name.trim()) {
    return null;
  }
  if (typeof cookie.value !== 'string') {
    return null;
  }

  const name = cookie.name;
  const rawDomain = (cookie.domain ?? '').trim();
  const cleanHost = rawDomain.replace(/^\.+/, '');
  if (!cleanHost) {
    return null;
  }

  const isHostPrefix = name.startsWith('__Host-');
  const isSecurePrefix = isHostPrefix || name.startsWith('__Secure-');
  const sameSiteValid =
    cookie.sameSite === 'unspecified' ||
    cookie.sameSite === 'no_restriction' ||
    cookie.sameSite === 'lax' ||
    cookie.sameSite === 'strict'
      ? cookie.sameSite
      : undefined;

  const secure = Boolean(
    cookie.secure || isSecurePrefix || sameSiteValid === 'no_restriction'
  );
  const cookiePath = isHostPrefix
    ? '/'
    : typeof cookie.path === 'string' && cookie.path.startsWith('/')
      ? cookie.path
      : '/';

  const hostOnly = Boolean(cookie.hostOnly || isHostPrefix || !rawDomain.startsWith('.'));

  if (!cookie.session && typeof cookie.expirationDate === 'number') {
    if (!Number.isFinite(cookie.expirationDate) || cookie.expirationDate <= nowUnixSeconds + 1) {
      return null;
    }
  }

  const scheme = secure ? 'https' : 'http';
  const url = `${scheme}://${cleanHost}${cookiePath}`;

  const details: Electron.CookiesSetDetails = {
    url,
    name,
    value: cookie.value,
    path: cookiePath,
    secure,
    httpOnly: Boolean(cookie.httpOnly),
    ...(hostOnly ? {} : { domain: rawDomain }),
    ...(sameSiteValid ? { sameSite: sameSiteValid } : {}),
    ...(!cookie.session &&
    typeof cookie.expirationDate === 'number' &&
    Number.isFinite(cookie.expirationDate)
      ? { expirationDate: cookie.expirationDate }
      : {})
  };

  return details;
}

export class CageSyncService {
  private readonly settingsFilePath: string;
  private readonly deps: CageSyncServiceDeps;
  private settings: CageSyncSettingsDiskFile;

  constructor(deps: CageSyncServiceDeps) {
    this.deps = deps;
    this.settingsFilePath = path.join(deps.userDataDir, 'cage-sync-settings.json');
    this.settings = this.loadSettingsFromDisk();
  }

  private loadSettingsFromDisk(): CageSyncSettingsDiskFile {
    try {
      if (fs.existsSync(this.settingsFilePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.settingsFilePath, 'utf8')
        ) as Partial<CageSyncSettingsDiskFile>;
        if (parsed && typeof parsed === 'object') {
          const deviceId =
            typeof parsed.deviceId === 'string' && parsed.deviceId.trim().length >= 8
              ? parsed.deviceId.trim()
              : `mac-${crypto.randomBytes(8).toString('hex')}`;
          const syncMode: CageSyncDirectoryMode =
            parsed.syncMode === 'custom' && typeof parsed.customSyncDir === 'string' && parsed.customSyncDir.trim()
              ? 'custom'
              : 'icloud';
          const customSyncDir =
            typeof parsed.customSyncDir === 'string' && parsed.customSyncDir.trim()
              ? path.resolve(parsed.customSyncDir.trim())
              : null;
          const cageLedger: Record<CageId, LocalCageSyncLedgerRecord> = {};
          if (parsed.cageLedger && typeof parsed.cageLedger === 'object') {
            for (const [cid, rec] of Object.entries(parsed.cageLedger)) {
              if (rec && typeof rec === 'object' && typeof rec.lastSyncedCloudSha256 === 'string') {
                cageLedger[cid] = {
                  cageId: cid,
                  lastSyncedCloudSha256: rec.lastSyncedCloudSha256,
                  lastSyncedCloudUpdatedAt: String(rec.lastSyncedCloudUpdatedAt ?? ''),
                  lastSyncedLocalUpdatedAt: String(rec.lastSyncedLocalUpdatedAt ?? ''),
                  lastSyncedLocalDigest: String(rec.lastSyncedLocalDigest ?? ''),
                  lastSyncedAt: String(rec.lastSyncedAt ?? '')
                };
              }
            }
          }
          return {
            schemaVersion: 1,
            deviceId,
            syncMode,
            customSyncDir,
            rememberPassphraseInKeychain: parsed.rememberPassphraseInKeychain !== false,
            includeProxySecretsDefault: parsed.includeProxySecretsDefault !== false,
            cageLedger
          };
        }
      }
    } catch {
      // Ignore corrupt settings file and recreate clean defaults
    }

    const fresh: CageSyncSettingsDiskFile = {
      schemaVersion: 1,
      deviceId: `mac-${crypto.randomBytes(8).toString('hex')}`,
      syncMode: 'icloud',
      customSyncDir: null,
      rememberPassphraseInKeychain: true,
      includeProxySecretsDefault: true,
      cageLedger: {}
    };
    this.persistSettingsToDisk(fresh);
    return fresh;
  }

  private persistSettingsToDisk(next: CageSyncSettingsDiskFile = this.settings): void {
    this.settings = next;
    atomicWritePrivateFile(
      this.settingsFilePath,
      JSON.stringify(this.settings, null, 2) + '\n'
    );
  }

  public getDefaultICloudSyncDir(): { iCloudAvailable: boolean; dirPath: string } {
    const cloudDocsRoot = resolveICloudCloudDocsRoot();
    let iCloudAvailable = false;
    try {
      if (fs.existsSync(cloudDocsRoot) && fs.statSync(cloudDocsRoot).isDirectory()) {
        iCloudAvailable = true;
      }
    } catch {
      iCloudAvailable = false;
    }
    return {
      iCloudAvailable,
      dirPath: path.join(cloudDocsRoot, DEFAULT_ICLOUD_SYNC_SUBDIR)
    };
  }

  public getActiveSyncDir(): {
    iCloudAvailable: boolean;
    defaultICloudSyncDir: string;
    activeSyncDir: string;
    activeSyncDirExists: boolean;
  } {
    const { iCloudAvailable, dirPath: defaultICloudSyncDir } = this.getDefaultICloudSyncDir();
    const activeSyncDir =
      this.settings.syncMode === 'custom' && this.settings.customSyncDir
        ? this.settings.customSyncDir
        : defaultICloudSyncDir;
    let activeSyncDirExists = false;
    try {
      activeSyncDirExists =
        fs.existsSync(activeSyncDir) && fs.statSync(activeSyncDir).isDirectory();
    } catch {
      activeSyncDirExists = false;
    }
    return {
      iCloudAvailable,
      defaultICloudSyncDir,
      activeSyncDir,
      activeSyncDirExists
    };
  }

  private ensureActiveSyncDirReady(): string {
    const { iCloudAvailable, activeSyncDir } = this.getActiveSyncDir();
    if (this.settings.syncMode === 'icloud' && !iCloudAvailable) {
      throw new Error(
        '未检测到本机 macOS iCloud Drive 目录（~/Library/Mobile Documents/com~apple~CloudDocs）。请先在系统设置开启 iCloud 云盘，或点击「更换目录」选择自定义同步文件夹。'
      );
    }
    fs.mkdirSync(activeSyncDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(activeSyncDir, 0o700);
    } catch {
      // Ignore chmod errors on network/external volumes
    }
    return activeSyncDir;
  }

  public parseEnvelopeFromBuffer(
    rawBuf: Buffer,
    sourceLabel: string
  ): { header: GulucageEnvelopeHeader; ciphertext: Buffer } {
    if (rawBuf.length === 0) {
      throw new Error(`加密快照文件为空：${sourceLabel}`);
    }
    if (rawBuf.length > MAX_GULUCAGE_FILE_BYTES) {
      throw new Error(`加密快照文件超过 32 MiB 安全上限：${sourceLabel}`);
    }

    let parsed: Partial<GulucageEnvelopeDiskFile>;
    try {
      parsed = JSON.parse(rawBuf.toString('utf8')) as Partial<GulucageEnvelopeDiskFile>;
    } catch {
      throw new Error(`无法解析 .gulucage 加密封套（JSON 已损坏或被篡改）：${sourceLabel}`);
    }

    if (!parsed || typeof parsed !== 'object' || parsed.magic !== GULUCAGE_MAGIC) {
      throw new Error(`不支持的快照文件头（magic !== GULUCAGE_V1）：${sourceLabel}`);
    }
    if (parsed.schemaVersion !== GULUCAGE_SCHEMA_VERSION) {
      throw new Error(`不支持的快照 schemaVersion=${String(parsed.schemaVersion)}`);
    }
    if (parsed.cipher !== 'aes-256-gcm') {
      throw new Error(`不支持的加密算法 cipher=${String(parsed.cipher)}`);
    }

    const cageId = typeof parsed.cageId === 'string' ? parsed.cageId.trim() : '';
    if (!CAGE_ID_SAFE_REGEX.test(cageId)) {
      throw new Error(`快照头部 cageId 非法：${JSON.stringify(parsed.cageId)}`);
    }

    const kdf = parsed.kdf;
    if (
      !kdf ||
      typeof kdf !== 'object' ||
      kdf.alg !== 'scrypt' ||
      typeof kdf.N !== 'number' ||
      !Number.isInteger(kdf.N) ||
      kdf.N < 16384 ||
      kdf.N > 65536 ||
      (kdf.N & (kdf.N - 1)) !== 0 ||
      kdf.r !== 8 ||
      kdf.p !== 1 ||
      kdf.keyLen !== 32 ||
      typeof kdf.saltB64 !== 'string'
    ) {
      throw new Error('快照 KDF 参数非法或不受信任');
    }

    const saltBuf = strictDecodeBase64(kdf.saltB64, 'kdf.saltB64');
    if (saltBuf.length < 16 || saltBuf.length > 64) {
      throw new Error('快照 KDF salt 长度非法');
    }
    const ivBuf = strictDecodeBase64(String(parsed.ivB64 ?? ''), 'ivB64');
    if (ivBuf.length !== GULUCAGE_GCM_IV_BYTES) {
      throw new Error('快照 AES-256-GCM IV 长度非法');
    }
    const authTagBuf = strictDecodeBase64(String(parsed.authTagB64 ?? ''), 'authTagB64');
    if (authTagBuf.length !== GULUCAGE_GCM_TAG_BYTES) {
      throw new Error('快照 AES-256-GCM authTag 长度非法');
    }

    if (
      typeof parsed.ciphertextSha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(parsed.ciphertextSha256.trim())
    ) {
      throw new Error('快照 ciphertextSha256 摘要字段缺失或格式非法');
    }

    const ciphertext = strictDecodeBase64(
      String(parsed.ciphertextB64 ?? ''),
      'ciphertextB64'
    );
    if (ciphertext.length === 0) {
      throw new Error('快照密文负载为空');
    }

    const actualSha256 = crypto.createHash('sha256').update(ciphertext).digest('hex');
    if (actualSha256 !== parsed.ciphertextSha256.trim().toLowerCase()) {
      throw new Error(
        `快照完整性校验失败（ciphertextSha256 不匹配，密文已被损坏或篡改）`
      );
    }

    const countryCode =
      typeof parsed.countryCode === 'string' && /^[A-Z]{2}$/i.test(parsed.countryCode.trim())
        ? parsed.countryCode.trim().toUpperCase()
        : 'US';

    const header: GulucageEnvelopeHeader = {
      magic: GULUCAGE_MAGIC,
      schemaVersion: GULUCAGE_SCHEMA_VERSION,
      cageId,
      cageName: typeof parsed.cageName === 'string' ? parsed.cageName : cageId,
      countryCode,
      flag:
        typeof parsed.flag === 'string' && parsed.flag.trim()
          ? parsed.flag
          : countryCodeToFlag(countryCode),
      updatedAt:
        typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()
          ? parsed.updatedAt
          : '',
      sourceDeviceName:
        typeof parsed.sourceDeviceName === 'string' && parsed.sourceDeviceName.trim()
          ? parsed.sourceDeviceName
          : 'Unknown Mac',
      ...(typeof parsed.sourceDeviceId === 'string'
        ? { sourceDeviceId: parsed.sourceDeviceId }
        : {}),
      ...(typeof parsed.hasProxySecrets === 'boolean'
        ? { hasProxySecrets: parsed.hasProxySecrets }
        : {}),
      ...(typeof parsed.cookieCount === 'number'
        ? { cookieCount: parsed.cookieCount }
        : {}),
      ...(typeof parsed.cliFileCount === 'number'
        ? { cliFileCount: parsed.cliFileCount }
        : {}),
      kdf: {
        alg: 'scrypt',
        N: kdf.N,
        r: kdf.r,
        p: kdf.p,
        saltB64: kdf.saltB64.trim(),
        keyLen: 32
      },
      cipher: 'aes-256-gcm',
      ivB64: String(parsed.ivB64).trim(),
      authTagB64: String(parsed.authTagB64).trim(),
      ciphertextSha256: actualSha256
    };

    return { header, ciphertext };
  }

  private readCloudDirectorySnapshot(syncDir: string): {
    entries: Map<
      CageId,
      CageSyncManifestEntry & { placeholderOnly?: boolean }
    >;
  } {
    const entries = new Map<
      CageId,
      CageSyncManifestEntry & { placeholderOnly?: boolean }
    >();
    if (!fs.existsSync(syncDir)) {
      return { entries };
    }

    let manifestCages: Record<CageId, CageSyncManifestEntry> = {};
    const manifestPath = path.join(syncDir, SYNC_MANIFEST_FILENAME);
    try {
      if (fs.existsSync(manifestPath) && fs.lstatSync(manifestPath).isFile()) {
        const parsed = JSON.parse(
          fs.readFileSync(manifestPath, 'utf8')
        ) as Partial<CageSyncManifestFile>;
        if (parsed && parsed.cages && typeof parsed.cages === 'object') {
          manifestCages = parsed.cages;
        }
      }
    } catch {
      // Ignore corrupt manifest and rebuild view from .gulucage envelope headers on disk
    }

    let dirNames: string[] = [];
    try {
      dirNames = fs.readdirSync(syncDir);
    } catch {
      return { entries };
    }

    for (const fileName of dirNames) {
      if (fileName.endsWith('.gulucage') && !fileName.startsWith('.')) {
        const fullPath = path.join(syncDir, fileName);
        try {
          const st = fs.lstatSync(fullPath);
          if (!st.isFile()) {
            continue;
          }
          const rawBuf = fs.readFileSync(fullPath);
          const { header } = this.parseEnvelopeFromBuffer(rawBuf, fileName);
          const fallbackManifest = manifestCages[header.cageId];
          entries.set(header.cageId, {
            cageId: header.cageId,
            cageName: header.cageName,
            countryCode: header.countryCode,
            flag: header.flag,
            updatedAt: header.updatedAt,
            sourceDeviceName: header.sourceDeviceName,
            ...(header.sourceDeviceId ? { sourceDeviceId: header.sourceDeviceId } : {}),
            ciphertextSha256: header.ciphertextSha256,
            sizeBytes: st.size,
            hasProxySecrets:
              header.hasProxySecrets ?? fallbackManifest?.hasProxySecrets ?? true,
            cookieCount: header.cookieCount ?? fallbackManifest?.cookieCount ?? 0,
            cliFileCount: header.cliFileCount ?? fallbackManifest?.cliFileCount ?? 0
          });
        } catch {
          // Ignore unreadable / foreign files during status scan
        }
      } else if (fileName.startsWith('.') && fileName.endsWith('.gulucage.icloud')) {
        // Evicted iCloud placeholder not yet materialized locally; display metadata from sync-manifest.json
        const candidateId = fileName.slice(1, -'.gulucage.icloud'.length);
        const mf = manifestCages[candidateId];
        if (mf && CAGE_ID_SAFE_REGEX.test(candidateId) && !entries.has(candidateId)) {
          entries.set(candidateId, {
            ...mf,
            cageId: candidateId,
            placeholderOnly: true
          });
        }
      }
    }

    return { entries };
  }

  private writeSanitizedSyncManifest(syncDir: string): void {
    const { entries } = this.readCloudDirectorySnapshot(syncDir);
    const cagesRecord: Record<CageId, CageSyncManifestEntry> = {};
    for (const [cid, item] of entries.entries()) {
      cagesRecord[cid] = {
        cageId: item.cageId,
        cageName: item.cageName,
        countryCode: item.countryCode,
        flag: item.flag,
        updatedAt: item.updatedAt,
        sourceDeviceName: item.sourceDeviceName,
        ...(item.sourceDeviceId ? { sourceDeviceId: item.sourceDeviceId } : {}),
        ciphertextSha256: item.ciphertextSha256,
        sizeBytes: item.sizeBytes,
        hasProxySecrets: Boolean(item.hasProxySecrets),
        cookieCount: Number(item.cookieCount ?? 0),
        cliFileCount: Number(item.cliFileCount ?? 0)
      };
    }
    const manifest: CageSyncManifestFile = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      cages: cagesRecord
    };
    atomicWritePrivateFile(
      path.join(syncDir, SYNC_MANIFEST_FILENAME),
      JSON.stringify(manifest, null, 2) + '\n'
    );
  }

  private computeMergedItemSummary(
    localProfile: CageProfileDTO | null,
    cloudEntry: (CageSyncManifestEntry & { placeholderOnly?: boolean }) | null
  ): CageSyncItemSummary {
    const cageId = localProfile?.id ?? cloudEntry!.cageId;
    const countryCode = (
      localProfile?.countryCode ??
      cloudEntry?.countryCode ??
      'US'
    ).toUpperCase();
    const inferred = inferRegionDefaultsFromCountry(countryCode);
    const countryName = localProfile?.countryName || inferred.countryName;
    const flag =
      localProfile?.flag || cloudEntry?.flag || countryCodeToFlag(countryCode);
    const cageName = localProfile?.name ?? cloudEntry?.cageName ?? cageId;
    const ledger = this.settings.cageLedger[cageId] ?? null;

    let status: CageSyncStatusKind;
    let neverSyncedToCloud = false;
    let conflictReason: string | null = null;

    if (localProfile && !cloudEntry) {
      status = 'local_newer';
      neverSyncedToCloud = !ledger;
    } else if (!localProfile && cloudEntry) {
      status = 'cloud_only';
    } else {
      // Both localProfile and cloudEntry exist!
      const lp = localProfile!;
      const ce = cloudEntry!;
      const currentLocalDigest = computeLocalProfileDigest(lp);

      if (!ledger) {
        // Same cageId exists locally AND in cloud with no shared sync history on this Mac
        if (ce.sourceDeviceId && ce.sourceDeviceId === this.settings.deviceId) {
          const localMs = Date.parse(lp.updatedAt);
          const cloudMs = Date.parse(ce.updatedAt);
          status =
            Number.isFinite(localMs) && Number.isFinite(cloudMs) && localMs > cloudMs
              ? 'local_newer'
              : 'synced';
        } else {
          status = 'conflict';
          conflictReason = `本机已存在同 ID 笼子「${lp.name}」，且云端存在来自「${ce.sourceDeviceName}」的独立版本，需确认保留哪一方以防误覆盖。`;
        }
      } else {
        const localChanged =
          lp.updatedAt !== ledger.lastSyncedLocalUpdatedAt ||
          currentLocalDigest !== ledger.lastSyncedLocalDigest;
        const cloudChanged =
          ce.ciphertextSha256 !== ledger.lastSyncedCloudSha256;

        if (!localChanged && !cloudChanged) {
          status = 'synced';
        } else if (localChanged && !cloudChanged) {
          status = 'local_newer';
        } else if (!localChanged && cloudChanged) {
          status = 'cloud_newer';
        } else {
          status = 'conflict';
          conflictReason = `上次同步后，本机与「${ce.sourceDeviceName}」均修改了此笼子配置或凭证，请核对时间戳后选择覆盖方向。`;
        }
      }
    }

    return {
      cageId,
      cageName,
      countryCode,
      countryName,
      flag,
      status,
      hasLocal: Boolean(localProfile),
      hasCloud: Boolean(cloudEntry),
      neverSyncedToCloud,
      localUpdatedAt: localProfile?.updatedAt ?? null,
      localCageName: localProfile?.name ?? null,
      localRedactedProxy: localProfile?.redactedProxyUrl ?? null,
      localFingerprintPrefix: localProfile?.fingerprintSeed
        ? localProfile.fingerprintSeed.slice(0, 8)
        : null,
      cloudUpdatedAt: cloudEntry?.updatedAt ?? null,
      cloudCageName: cloudEntry?.cageName ?? null,
      cloudSourceDeviceName: cloudEntry?.sourceDeviceName ?? null,
      cloudSourceDeviceId: cloudEntry?.sourceDeviceId ?? null,
      cloudCiphertextSha256: cloudEntry?.ciphertextSha256 ?? null,
      cloudSizeBytes: cloudEntry?.sizeBytes ?? null,
      cloudHasProxySecrets: cloudEntry ? Boolean(cloudEntry.hasProxySecrets) : null,
      cloudCookieCount: cloudEntry ? Number(cloudEntry.cookieCount ?? 0) : null,
      cloudCliFileCount: cloudEntry ? Number(cloudEntry.cliFileCount ?? 0) : null,
      ...(cloudEntry?.placeholderOnly ? { cloudPlaceholderOnly: true } : {}),
      lastSyncedAt: ledger?.lastSyncedAt ?? null,
      conflictReason
    };
  }

  public async getStatus(): Promise<CageSyncStatusSnapshot> {
    const dirInfo = this.getActiveSyncDir();
    const hasSavedPassphrase = await this.deps.keychainStore
      .hasSyncPassphrase()
      .catch(() => false);

    const profileStore = this.deps.getProfileStore();
    const localProfiles = profileStore ? profileStore.listProfiles() : [];
    const localById = new Map<CageId, CageProfileDTO>();
    for (const p of localProfiles) {
      localById.set(p.id, p);
    }

    const { entries: cloudById } = this.readCloudDirectorySnapshot(dirInfo.activeSyncDir);

    const orderedIds: CageId[] = [];
    const seen = new Set<CageId>();
    for (const p of localProfiles) {
      orderedIds.push(p.id);
      seen.add(p.id);
    }
    const cloudExtra = [...cloudById.values()]
      .filter((c) => !seen.has(c.cageId))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    for (const extra of cloudExtra) {
      orderedIds.push(extra.cageId);
      seen.add(extra.cageId);
    }

    const items: CageSyncItemSummary[] = orderedIds.map((cid) =>
      this.computeMergedItemSummary(localById.get(cid) ?? null, cloudById.get(cid) ?? null)
    );

    let pendingPushCount = 0;
    let pendingPullCount = 0;
    let cloudOnlyCount = 0;
    let conflictCount = 0;
    for (const item of items) {
      if (item.status === 'local_newer') {
        pendingPushCount += 1;
      } else if (item.status === 'cloud_newer') {
        pendingPullCount += 1;
      } else if (item.status === 'cloud_only') {
        cloudOnlyCount += 1;
      } else if (item.status === 'conflict') {
        conflictCount += 1;
      }
    }

    return {
      iCloudAvailable: dirInfo.iCloudAvailable,
      defaultICloudSyncDir: dirInfo.defaultICloudSyncDir,
      syncMode: this.settings.syncMode,
      customSyncDir: this.settings.customSyncDir,
      activeSyncDir: dirInfo.activeSyncDir,
      activeSyncDirExists: dirInfo.activeSyncDirExists,
      deviceName: detectMacDeviceName(),
      deviceId: this.settings.deviceId,
      hasSavedPassphrase,
      rememberPassphraseInKeychain: this.settings.rememberPassphraseInKeychain,
      includeProxySecretsDefault: this.settings.includeProxySecretsDefault,
      pendingPushCount,
      pendingPullCount,
      cloudOnlyCount,
      conflictCount,
      actionableCount:
        pendingPushCount + pendingPullCount + cloudOnlyCount + conflictCount,
      items,
      checkedAt: new Date().toISOString()
    };
  }

  public async updateSettings(
    patch: CageSyncSettingsPatch
  ): Promise<CageSyncStatusSnapshot> {
    const next: CageSyncSettingsDiskFile = {
      ...this.settings,
      cageLedger: { ...this.settings.cageLedger }
    };

    if (patch.customSyncDir !== undefined) {
      if (patch.customSyncDir === null || patch.customSyncDir.trim() === '') {
        next.customSyncDir = null;
        if (patch.syncMode === undefined) {
          next.syncMode = 'icloud';
        }
      } else {
        const resolved = path.resolve(patch.customSyncDir.trim());
        fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
        if (!fs.statSync(resolved).isDirectory()) {
          throw new Error(`所选同步路径不是有效目录：${resolved}`);
        }
        next.customSyncDir = resolved;
        if (patch.syncMode === undefined) {
          next.syncMode = 'custom';
        }
      }
    }

    if (patch.syncMode === 'icloud') {
      next.syncMode = 'icloud';
    } else if (patch.syncMode === 'custom') {
      if (!next.customSyncDir) {
        throw new Error('切换到自定义同步目录前，请先选择一个文件夹路径');
      }
      next.syncMode = 'custom';
    }

    if (typeof patch.rememberPassphraseInKeychain === 'boolean') {
      next.rememberPassphraseInKeychain = patch.rememberPassphraseInKeychain;
      if (!patch.rememberPassphraseInKeychain) {
        await this.deps.keychainStore.deleteSyncPassphrase();
      }
    }

    if (typeof patch.includeProxySecretsDefault === 'boolean') {
      next.includeProxySecretsDefault = patch.includeProxySecretsDefault;
    }

    if (patch.clearSavedPassphrase) {
      await this.deps.keychainStore.deleteSyncPassphrase();
    } else if (typeof patch.passphrase === 'string' && patch.passphrase.length > 0) {
      if (patch.passphrase.length < 6) {
        throw new Error('同步加密口令长度至少需要 6 个字符');
      }
      await this.deps.keychainStore.setSyncPassphrase(patch.passphrase);
      next.rememberPassphraseInKeychain = true;
    }

    this.persistSettingsToDisk(next);
    return this.getStatus();
  }

  private async resolveEffectivePassphrase(
    providedPassphrase?: string,
    rememberPassphrase?: boolean
  ): Promise<string> {
    const provided = typeof providedPassphrase === 'string' ? providedPassphrase : '';
    if (provided.length > 0) {
      if (provided.length < 6) {
        throw new Error('同步加密口令长度至少需要 6 个字符');
      }
      if (rememberPassphrase) {
        await this.deps.keychainStore.setSyncPassphrase(provided);
        if (!this.settings.rememberPassphraseInKeychain) {
          this.persistSettingsToDisk({
            ...this.settings,
            rememberPassphraseInKeychain: true
          });
        }
      }
      return provided;
    }

    const saved = await this.deps.keychainStore.getSyncPassphrase();
    if (saved && saved.length >= 6) {
      return saved;
    }
    throw new Error('请输入同步加密口令（至少 6 位字符）以执行 AES-256-GCM 加解密');
  }

  private async exportCageBrowserCookies(cageId: CageId): Promise<SerializedCageCookie[]> {
    const ses = session.fromPartition(`persist:cage-${cageId}`);
    await ses.cookies.flushStore().catch(() => {});
    const rawCookies = await ses.cookies.get({});
    return rawCookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain ?? '',
      hostOnly: Boolean(c.hostOnly),
      path: c.path ?? '/',
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
      session: Boolean(c.session),
      ...(typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
        ? { expirationDate: c.expirationDate }
        : {}),
      ...(c.sameSite ? { sameSite: c.sameSite } : {})
    }));
  }

  private async restoreCageBrowserCookies(
    cageId: CageId,
    cookies: SerializedCageCookie[]
  ): Promise<number> {
    const ses = session.fromPartition(`persist:cage-${cageId}`);
    try {
      await ses.clearStorageData({ storages: ['cookies'] });
    } catch {
      const existing = await ses.cookies.get({}).catch(() => []);
      for (const oldCookie of existing) {
        const cleanHost = (oldCookie.domain || '').replace(/^\.+/, '');
        if (!cleanHost) {
          continue;
        }
        const scheme = oldCookie.secure ? 'https' : 'http';
        const p =
          oldCookie.path && oldCookie.path.startsWith('/') ? oldCookie.path : '/';
        await ses.cookies
          .remove(`${scheme}://${cleanHost}${p}`, oldCookie.name)
          .catch(() => {});
      }
    }

    const nowSec = Date.now() / 1000;
    let restoredCount = 0;
    for (const item of cookies) {
      const details = cookieToElectronSetDetails(item, nowSec);
      if (!details) {
        continue;
      }
      await ses.cookies.set(details);
      restoredCount += 1;
    }
    await ses.cookies.flushStore();
    return restoredCount;
  }

  private async buildEncryptedEnvelopeForLocalCage(params: {
    cageId: CageId;
    passphrase: string;
    includeProxySecrets: boolean;
  }): Promise<{
    envelopeText: string;
    header: GulucageEnvelopeHeader;
    profile: CageProfileDTO;
    cookieCount: number;
    cliFileCount: number;
  }> {
    const profileStore = this.deps.getProfileStore();
    if (!profileStore) {
      throw new Error('笼子配置存储尚未初始化');
    }
    const profile = profileStore.getProfile(params.cageId);
    if (!profile) {
      throw new Error(`未找到本地笼子（ID: ${params.cageId}）`);
    }

    const manager = this.deps.getBrowserManager();
    const bookmarks = sanitizeBookmarksList(
      manager ? manager.getBookmarks() : this.deps.getFallbackBookmarks()
    );

    // 1. Collect optional proxy secrets (manual Keychain passwords + bound pool node mihomoConfig chains)
    const proxySecrets: EncryptedCageProxySecretsPayload = {
      included: params.includeProxySecrets
    };
    if (params.includeProxySecrets) {
      if (profile.proxy.exitSource !== 'pool' && profile.hasProxyPassword) {
        proxySecrets.exitPassword = await this.deps.keychainStore.getProxyPassword(
          profile.id
        );
      }
      if (
        profile.proxy.mode === 'chain' &&
        profile.proxy.relaySource !== 'pool' &&
        profile.hasRelayProxyPassword
      ) {
        proxySecrets.relayPassword = await this.deps.keychainStore.getRelayProxyPassword(
          profile.id
        );
      }

      const poolService = this.deps.getPoolService();
      if (poolService) {
        const collectedById = new Map<string, SyncedPoolNodeSnapshot>();
        if (profile.proxy.exitSource === 'pool' && profile.proxy.exitNodeId) {
          for (const snap of poolService.exportSyncedNodeChainForBackup(
            profile.proxy.exitNodeId
          )) {
            collectedById.set(snap.id, snap);
          }
        }
        if (
          profile.proxy.mode === 'chain' &&
          profile.proxy.relaySource === 'pool' &&
          profile.proxy.relayNodeId
        ) {
          for (const snap of poolService.exportSyncedNodeChainForBackup(
            profile.proxy.relayNodeId
          )) {
            collectedById.set(snap.id, snap);
          }
        }
        if (collectedById.size > 0) {
          proxySecrets.poolNodes = [...collectedById.values()];
        }
      }
    }

    // 2. Collect decoded Chromium cookies in main-process memory (bypasses per-Mac Safe Storage key mismatch)
    const browserCookies = await this.exportCageBrowserCookies(profile.id);

    // 3. Collect lightweight allowlisted Linux CLI credentials & persistent `machine-id` via vsock
    let guestState: EncryptedCageGuestStatePayload = {
      machineId: null,
      homeTarGzB64: '',
      includedFiles: []
    };
    this.assertNotInEngineUpgrade('导出笼内 Linux CLI 持久化状态');
    const engineClient = this.deps.getEngineClient();
    if (engineClient) {
      const exported = await engineClient.exportCageState(profile.id, {
        autoBootVm: true,
        dataDiskPath:
          engineClient.getDataDiskPath() ??
          path.join(this.deps.userDataDir, 'cages-data.ext4')
      });
      guestState = {
        machineId: exported.machine_id ?? null,
        homeTarGzB64: exported.home_tar_gz_b64 ?? '',
        includedFiles: exported.included_files ?? []
      };
    }

    const deviceName = detectMacDeviceName();
    const snapshotTimestamp = new Date().toISOString();
    const profileWithBookmarks: CageProfileDTO = {
      ...profile,
      bookmarks
    };

    const clearPayload: DecryptedGulucagePayload = {
      schemaVersion: 1,
      exportedAt: snapshotTimestamp,
      sourceDeviceName: deviceName,
      sourceDeviceId: this.settings.deviceId,
      profile: profileWithBookmarks,
      bookmarks,
      proxySecrets,
      browserCookies,
      guestState
    };

    const compressedPlaintext = zlib.gzipSync(
      Buffer.from(JSON.stringify(clearPayload), 'utf8'),
      { level: 6 }
    );

    const salt = crypto.randomBytes(GULUCAGE_SALT_BYTES);
    const iv = crypto.randomBytes(GULUCAGE_GCM_IV_BYTES);
    const key = await deriveScryptKeyAsync(params.passphrase, salt, {
      N: GULUCAGE_SCRYPT_N,
      r: GULUCAGE_SCRYPT_R,
      p: GULUCAGE_SCRYPT_P,
      keyLen: GULUCAGE_KEY_LEN
    });

    const draftHeader: GulucageEnvelopeHeader = {
      magic: GULUCAGE_MAGIC,
      schemaVersion: GULUCAGE_SCHEMA_VERSION,
      cageId: profile.id,
      cageName: profile.name,
      countryCode: profile.countryCode,
      flag: profile.flag || countryCodeToFlag(profile.countryCode),
      updatedAt: snapshotTimestamp,
      sourceDeviceName: deviceName,
      sourceDeviceId: this.settings.deviceId,
      hasProxySecrets: params.includeProxySecrets,
      cookieCount: browserCookies.length,
      cliFileCount: guestState.includedFiles.length,
      kdf: {
        alg: 'scrypt',
        N: GULUCAGE_SCRYPT_N,
        r: GULUCAGE_SCRYPT_R,
        p: GULUCAGE_SCRYPT_P,
        saltB64: salt.toString('base64'),
        keyLen: GULUCAGE_KEY_LEN
      },
      cipher: 'aes-256-gcm',
      ivB64: iv.toString('base64'),
      authTagB64: '',
      ciphertextSha256: ''
    };

    const aadBuf = buildGulucageHeaderAadBuffer(draftHeader);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
      authTagLength: GULUCAGE_GCM_TAG_BYTES
    });
    key.fill(0);
    cipher.setAAD(aadBuf);
    const ciphertext = Buffer.concat([
      cipher.update(compressedPlaintext),
      cipher.final()
    ]);
    const authTag = cipher.getAuthTag();
    const ciphertextSha256 = crypto
      .createHash('sha256')
      .update(ciphertext)
      .digest('hex');

    const finalHeader: GulucageEnvelopeHeader = {
      ...draftHeader,
      authTagB64: authTag.toString('base64'),
      ciphertextSha256
    };

    const diskEnvelope: GulucageEnvelopeDiskFile = {
      ...finalHeader,
      ciphertextB64: ciphertext.toString('base64')
    };

    return {
      envelopeText: JSON.stringify(diskEnvelope, null, 2) + '\n',
      header: finalHeader,
      profile,
      cookieCount: browserCookies.length,
      cliFileCount: guestState.includedFiles.length
    };
  }

  private async decryptAndAuditEnvelopeBuffer(
    rawBuf: Buffer,
    passphrase: string,
    sourceLabel: string
  ): Promise<{
    header: GulucageEnvelopeHeader;
    payload: DecryptedGulucagePayload;
  }> {
    const { header, ciphertext } = this.parseEnvelopeFromBuffer(rawBuf, sourceLabel);
    const salt = Buffer.from(header.kdf.saltB64, 'base64');
    const iv = Buffer.from(header.ivB64, 'base64');
    const authTag = Buffer.from(header.authTagB64, 'base64');
    const aadBuf = buildGulucageHeaderAadBuffer(header);

    const key = await deriveScryptKeyAsync(passphrase, salt, {
      N: header.kdf.N,
      r: header.kdf.r,
      p: header.kdf.p,
      keyLen: header.kdf.keyLen
    });

    let compressedPlaintext: Buffer;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
        authTagLength: GULUCAGE_GCM_TAG_BYTES
      });
      decipher.setAAD(aadBuf);
      decipher.setAuthTag(authTag);
      compressedPlaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final()
      ]);
    } catch {
      throw new Error(
        'AES-256-GCM 解密或认证标签（AuthTag / AAD）校验失败：同步口令错误，或快照头部/密文已被篡改'
      );
    } finally {
      key.fill(0);
    }

    let decompressedBuf: Buffer;
    try {
      decompressedBuf = zlib.gunzipSync(compressedPlaintext, {
        maxOutputLength: MAX_DECOMPRESSED_JSON_BYTES
      });
    } catch (err) {
      throw new Error(
        `快照负载解压失败：${err instanceof Error ? err.message : String(err)}`
      );
    }

    let payload: DecryptedGulucagePayload;
    try {
      payload = JSON.parse(
        decompressedBuf.toString('utf8')
      ) as DecryptedGulucagePayload;
    } catch {
      throw new Error('快照解密后 JSON 结构损坏');
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.schemaVersion !== 1 ||
      !payload.profile ||
      typeof payload.profile !== 'object'
    ) {
      throw new Error('快照内部负载结构无效（缺少 profile 或 schemaVersion 不匹配）');
    }

    if (payload.profile.id !== header.cageId) {
      throw new Error(
        `快照一致性校验失败：内部 profile.id (${String(payload.profile.id)}) 与封套头部 cageId (${header.cageId}) 不一致`
      );
    }

    // Pre-validate optional Guest `machine-id` & pure-TS tar header firewall BEFORE touching ANY local state!
    const rawMid = payload.guestState?.machineId;
    if (rawMid !== null && rawMid !== undefined && String(rawMid).trim() !== '') {
      const cleanMid = String(rawMid).trim().toLowerCase();
      if (!MACHINE_ID_HEX_REGEX.test(cleanMid) || cleanMid === '0'.repeat(32)) {
        throw new Error(`快照内部 machineId 非法：${String(rawMid)}`);
      }
      payload.guestState.machineId = cleanMid;
    } else if (payload.guestState) {
      payload.guestState.machineId = null;
    }

    if (payload.guestState?.homeTarGzB64) {
      auditGuestHomeTarGzBase64(payload.guestState.homeTarGzB64);
    }

    if (!Array.isArray(payload.browserCookies)) {
      payload.browserCookies = [];
    }

    return { header, payload };
  }

  private assertNotInEngineUpgrade(actionLabel: string): void {
    if (this.deps.isEngineUpgradeInProgress?.()) {
      throw new Error(
        `ENGINE_UPGRADE_IN_PROGRESS: 无头隔离引擎正在执行安装或热升级事务，已暂时锁定「${actionLabel}」，升级期间禁止拉起旧 VM`
      );
    }
  }

  private async atomicallyApplyDecryptedPayload(
    header: GulucageEnvelopeHeader,
    payload: DecryptedGulucagePayload
  ): Promise<{
    profile: CageProfileDTO;
    restoredCookieCount: number;
    restoredCliFileCount: number;
    restoredMachineId: string | null;
    syncedPoolNodeCount: number;
    skippedWorkspaceMounts: string[];
    workbenchState?: WorkbenchStateSnapshot;
  }> {
    this.assertNotInEngineUpgrade('恢复加密笼子状态');
    const profileStore = this.deps.getProfileStore();
    if (!profileStore) {
      throw new Error('笼子配置存储尚未初始化');
    }
    const manager = this.deps.getBrowserManager();
    const poolService = this.deps.getPoolService();
    const engineClient = this.deps.getEngineClient();
    const cageId = header.cageId;

    // 1. Gracefully quiesce active tabs, PTYs, container & proxy gateway if cage already exists locally
    if (manager) {
      await manager.quiesceCageForStateRestore(cageId);
    } else if (engineClient) {
      await engineClient
        .destroyContainer(cageId, {
          purgeData: false,
          unbindGateway: true,
          clearWorkspaces: false
        })
        .catch(() => {});
    }

    // 2. Restore any encrypted Node Pool node snapshots (`"云端同步节点"`) BEFORE upserting profile
    let syncedPoolNodeCount = 0;
    if (
      payload.proxySecrets?.included &&
      Array.isArray(payload.proxySecrets.poolNodes) &&
      payload.proxySecrets.poolNodes.length > 0 &&
      poolService
    ) {
      const poolRes = poolService.restoreSyncedNodesFromBackup(
        payload.proxySecrets.poolNodes,
        {
          sourceDeviceName: header.sourceDeviceName
        }
      );
      syncedPoolNodeCount = poolRes.restoredNodeCount;
    }

    // 3. Upsert CageProfile (keeping exact `cageId` & `fingerprintSeed`) + write macOS Keychain passwords
    const { profile: restoredProfile, skippedWorkspaceMounts } =
      await profileStore.upsertSyncedProfile({
        profile: payload.profile,
        includeProxySecrets: Boolean(payload.proxySecrets?.included),
        exitPassword: payload.proxySecrets?.exitPassword ?? null,
        relayPassword: payload.proxySecrets?.relayPassword ?? null
      });

    // 4. Re-encrypt & commit all browser cookies into `persist:cage-<cageId>` via this Mac's Keychain
    const restoredCookieCount = await this.restoreCageBrowserCookies(
      cageId,
      payload.browserCookies
    );

    // 5. Atomically restore Guest `/data/cages/<cageId>/machine-id` & allowlisted Linux CLI credentials
    let restoredCliFileCount = 0;
    let restoredMachineId: string | null = payload.guestState?.machineId ?? null;
    this.assertNotInEngineUpgrade('导入笼内 Linux CLI 持久化状态');
    if (engineClient) {
      const importRes = await engineClient.importCageState({
        cage_id: cageId,
        machine_id: payload.guestState?.machineId ?? null,
        home_tar_gz_b64: payload.guestState?.homeTarGzB64 ?? '',
        stop_if_running: true,
        auto_boot_vm: true,
        data_disk_path:
          engineClient.getDataDiskPath() ??
          path.join(this.deps.userDataDir, 'cages-data.ext4')
      });
      restoredCliFileCount = importRes.restored_file_count;
      restoredMachineId = importRes.machine_id ?? restoredMachineId;
    }

    // 6. Refresh CageBrowserManager & merge custom bookmarks
    const incomingBookmarks =
      payload.bookmarks ?? payload.profile.bookmarks ?? PRESET_BOOKMARKS;
    let workbenchState: WorkbenchStateSnapshot | undefined;
    if (manager) {
      workbenchState = await manager.applyRestoredSyncedCageProfile(
        restoredProfile,
        incomingBookmarks
      );
    } else if (this.deps.saveFallbackBookmarks && Array.isArray(incomingBookmarks)) {
      const existing = this.deps.getFallbackBookmarks();
      const seen = new Set(existing.map((b) => b.url.trim().toLowerCase()));
      const merged = [...existing];
      for (const bm of sanitizeBookmarksList(incomingBookmarks)) {
        if (!seen.has(bm.url.trim().toLowerCase())) {
          seen.add(bm.url.trim().toLowerCase());
          merged.push(bm);
        }
      }
      this.deps.saveFallbackBookmarks(merged);
    }

    return {
      profile: restoredProfile,
      restoredCookieCount,
      restoredCliFileCount,
      restoredMachineId,
      syncedPoolNodeCount,
      skippedWorkspaceMounts,
      workbenchState
    };
  }

  private recordLedgerSynced(
    profile: CageProfileDTO,
    cloudSha256: string,
    cloudUpdatedAt: string
  ): void {
    const nextLedger: Record<CageId, LocalCageSyncLedgerRecord> = {
      ...this.settings.cageLedger,
      [profile.id]: {
        cageId: profile.id,
        lastSyncedCloudSha256: cloudSha256,
        lastSyncedCloudUpdatedAt: cloudUpdatedAt,
        lastSyncedLocalUpdatedAt: profile.updatedAt,
        lastSyncedLocalDigest: computeLocalProfileDigest(profile),
        lastSyncedAt: new Date().toISOString()
      }
    };
    this.persistSettingsToDisk({
      ...this.settings,
      cageLedger: nextLedger
    });
  }

  public async pushCage(input: CageSyncPushInput): Promise<CageSyncPushResult> {
    this.assertNotInEngineUpgrade('云同步推送笼子');
    const cageId = (input.cageId ?? '').trim();
    if (!CAGE_ID_SAFE_REGEX.test(cageId)) {
      throw new Error(`非法的笼子 ID：${String(input.cageId)}`);
    }

    const syncDir = this.ensureActiveSyncDirReady();
    const profileStore = this.deps.getProfileStore();
    const localProfile = profileStore?.getProfile(cageId) ?? null;
    if (!localProfile) {
      throw new Error(`未找到本地笼子（ID: ${cageId}）`);
    }

    const { entries: cloudById } = this.readCloudDirectorySnapshot(syncDir);
    const existingCloud = cloudById.get(cageId) ?? null;
    const itemSummary = this.computeMergedItemSummary(localProfile, existingCloud);

    // Block silent overwrite when both devices diverged (`conflict`) OR when cloud is strictly newer (`cloud_newer`)!
    if (
      !input.forceOverwriteConflict &&
      (itemSummary.status === 'conflict' || itemSummary.status === 'cloud_newer')
    ) {
      const conflictItem: CageSyncItemSummary =
        itemSummary.status === 'conflict'
          ? itemSummary
          : {
              ...itemSummary,
              status: 'conflict',
              conflictReason: `云端存在来自「${
                existingCloud?.sourceDeviceName ?? '其他 Mac'
              }」的较新版本（${
                existingCloud?.updatedAt ?? ''
              }），直接推送将覆盖云端登录态，请先确认覆盖方向。`
            };
      return {
        ok: false,
        conflict: true,
        conflictItem,
        cageId,
        status: await this.getStatus(),
        error: conflictItem.conflictReason ?? '检测到云端同步版本冲突，已阻止静默覆盖'
      };
    }

    const passphrase = await this.resolveEffectivePassphrase(
      input.passphrase,
      input.rememberPassphrase
    );
    const includeProxySecrets =
      typeof input.includeProxySecrets === 'boolean'
        ? input.includeProxySecrets
        : this.settings.includeProxySecretsDefault;

    const built = await this.buildEncryptedEnvelopeForLocalCage({
      cageId,
      passphrase,
      includeProxySecrets
    });

    const targetFilePath = path.join(syncDir, `${cageId}.gulucage`);
    atomicWritePrivateFile(targetFilePath, built.envelopeText);
    const writtenStat = fs.statSync(targetFilePath);

    this.recordLedgerSynced(
      built.profile,
      built.header.ciphertextSha256,
      built.header.updatedAt
    );
    this.writeSanitizedSyncManifest(syncDir);

    return {
      ok: true,
      cageId,
      filePath: targetFilePath,
      ciphertextSha256: built.header.ciphertextSha256,
      sizeBytes: writtenStat.size,
      cookieCount: built.cookieCount,
      cliFileCount: built.cliFileCount,
      hasProxySecrets: includeProxySecrets,
      status: await this.getStatus()
    };
  }

  public async pullCage(input: CageSyncPullInput): Promise<CageSyncPullResult> {
    this.assertNotInEngineUpgrade('云同步拉取笼子');
    const cageId = (input.cageId ?? '').trim();
    if (!CAGE_ID_SAFE_REGEX.test(cageId)) {
      throw new Error(`非法的笼子 ID：${String(input.cageId)}`);
    }

    const syncDir = this.ensureActiveSyncDirReady();
    const targetFilePath = path.join(syncDir, `${cageId}.gulucage`);
    const evictedPlaceholder = path.join(syncDir, `.${cageId}.gulucage.icloud`);

    if (!fs.existsSync(targetFilePath)) {
      if (fs.existsSync(evictedPlaceholder)) {
        try {
          execFileSync('/usr/bin/brctl', ['download', targetFilePath], {
            timeout: 3000,
            stdio: 'ignore'
          });
        } catch {
          // Best-effort iCloud materialization trigger
        }
        throw new Error(
          'iCloud Drive 正在从云端下载该笼子的加密快照，请等待数秒下载完成后重试'
        );
      }
      throw new Error(`同步目录中未找到笼子「${cageId}」的云端加密快照`);
    }

    const profileStore = this.deps.getProfileStore();
    const localProfile = profileStore?.getProfile(cageId) ?? null;
    const { entries: cloudById } = this.readCloudDirectorySnapshot(syncDir);
    const existingCloud = cloudById.get(cageId) ?? null;
    const itemSummary = this.computeMergedItemSummary(localProfile, existingCloud);

    // Block silent overwrite when local has unsynced modifications (`conflict` or `local_newer`)!
    if (
      !input.forceOverwriteConflict &&
      localProfile &&
      (itemSummary.status === 'conflict' || itemSummary.status === 'local_newer')
    ) {
      const conflictItem: CageSyncItemSummary =
        itemSummary.status === 'conflict'
          ? itemSummary
          : {
              ...itemSummary,
              status: 'conflict',
              conflictReason: `本机笼子「${localProfile.name}」包含尚未推送的本地修改（${localProfile.updatedAt}），从云端拉取将覆盖本机状态，请确认覆盖方向。`
            };
      return {
        ok: false,
        conflict: true,
        conflictItem,
        cageId,
        status: await this.getStatus(),
        error: conflictItem.conflictReason ?? '检测到本地与云端冲突，已阻止静默覆盖'
      };
    }

    const passphrase = await this.resolveEffectivePassphrase(
      input.passphrase,
      input.rememberPassphrase
    );
    const rawBuf = fs.readFileSync(targetFilePath);
    const { header, payload } = await this.decryptAndAuditEnvelopeBuffer(
      rawBuf,
      passphrase,
      `${cageId}.gulucage`
    );
    if (header.cageId !== cageId) {
      throw new Error(
        `快照文件与请求笼子 ID 不匹配（期望 ${cageId}，实际 ${header.cageId}）`
      );
    }

    const applied = await this.atomicallyApplyDecryptedPayload(header, payload);
    this.recordLedgerSynced(
      applied.profile,
      header.ciphertextSha256,
      header.updatedAt
    );

    return {
      ok: true,
      cageId,
      restoredCookieCount: applied.restoredCookieCount,
      restoredCliFileCount: applied.restoredCliFileCount,
      restoredMachineId: applied.restoredMachineId,
      syncedPoolNodeCount: applied.syncedPoolNodeCount,
      skippedWorkspaceMounts: applied.skippedWorkspaceMounts,
      status: await this.getStatus(),
      workbenchState: applied.workbenchState
    };
  }

  public async deleteCloudCage(cageId: CageId): Promise<CageSyncDeleteCloudResult> {
    const cleanId = (cageId ?? '').trim();
    if (!CAGE_ID_SAFE_REGEX.test(cleanId)) {
      throw new Error(`非法的笼子 ID：${String(cageId)}`);
    }
    const { activeSyncDir, activeSyncDirExists } = this.getActiveSyncDir();
    let deleted = false;
    if (activeSyncDirExists) {
      const targetFilePath = path.join(activeSyncDir, `${cleanId}.gulucage`);
      if (fs.existsSync(targetFilePath)) {
        fs.unlinkSync(targetFilePath);
        deleted = true;
      }
      this.writeSanitizedSyncManifest(activeSyncDir);
    }

    if (this.settings.cageLedger[cleanId]) {
      const nextLedger = { ...this.settings.cageLedger };
      delete nextLedger[cleanId];
      this.persistSettingsToDisk({
        ...this.settings,
        cageLedger: nextLedger
      });
    }

    return {
      ok: true,
      deleted,
      cageId: cleanId,
      status: await this.getStatus()
    };
  }

  public async exportToFile(
    input: CageSyncExportFileInput & { resolvedFilePath: string }
  ): Promise<CageSyncExportFileResult> {
    this.assertNotInEngineUpgrade('离线导出加密笼子快照');
    const cageId = (input.cageId ?? '').trim();
    if (!CAGE_ID_SAFE_REGEX.test(cageId)) {
      throw new Error(`非法的笼子 ID：${String(input.cageId)}`);
    }
    const passphrase = await this.resolveEffectivePassphrase(
      input.passphrase,
      input.rememberPassphrase
    );
    const includeProxySecrets =
      typeof input.includeProxySecrets === 'boolean'
        ? input.includeProxySecrets
        : this.settings.includeProxySecretsDefault;

    const built = await this.buildEncryptedEnvelopeForLocalCage({
      cageId,
      passphrase,
      includeProxySecrets
    });

    const targetPath = path.resolve(input.resolvedFilePath);
    atomicWritePrivateFile(targetPath, built.envelopeText);
    const st = fs.statSync(targetPath);

    return {
      ok: true,
      cageId,
      filePath: targetPath,
      ciphertextSha256: built.header.ciphertextSha256,
      sizeBytes: st.size,
      cookieCount: built.cookieCount,
      cliFileCount: built.cliFileCount,
      hasProxySecrets: includeProxySecrets,
      status: await this.getStatus()
    };
  }

  public previewOfflineFile(filePath: string): CageSyncImportFilePreview {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`所选 .gulucage 备份文件不存在：${resolved}`);
    }
    const st = fs.statSync(resolved);
    const rawBuf = fs.readFileSync(resolved);
    const { header } = this.parseEnvelopeFromBuffer(rawBuf, path.basename(resolved));

    const localProfile = this.deps.getProfileStore()?.getProfile(header.cageId) ?? null;
    return {
      filePath: resolved,
      sizeBytes: st.size,
      header,
      localExists: Boolean(localProfile),
      localUpdatedAt: localProfile?.updatedAt ?? null,
      localCageName: localProfile?.name ?? null,
      localRedactedProxy: localProfile?.redactedProxyUrl ?? null
    };
  }

  public async importFromFile(
    input: CageSyncImportFileInput & { resolvedFilePath: string }
  ): Promise<CageSyncImportFileResult> {
    this.assertNotInEngineUpgrade('离线导入加密笼子快照');
    const preview = this.previewOfflineFile(input.resolvedFilePath);
    if (input.previewOnly) {
      return {
        ok: true,
        previewOnly: true,
        preview,
        cageId: preview.header.cageId,
        status: await this.getStatus()
      };
    }

    if (preview.localExists && !input.forceOverwriteExisting) {
      return {
        ok: false,
        conflict: true,
        preview,
        cageId: preview.header.cageId,
        status: await this.getStatus(),
        error: `本机已存在同 ID 笼子「${
          preview.localCageName ?? preview.header.cageId
        }」，请确认覆盖后再执行离线导入`
      };
    }

    const passphrase = await this.resolveEffectivePassphrase(
      input.passphrase,
      input.rememberPassphrase
    );
    const rawBuf = fs.readFileSync(preview.filePath);
    const { header, payload } = await this.decryptAndAuditEnvelopeBuffer(
      rawBuf,
      passphrase,
      path.basename(preview.filePath)
    );

    const applied = await this.atomicallyApplyDecryptedPayload(header, payload);

    return {
      ok: true,
      preview,
      cageId: header.cageId,
      restoredCookieCount: applied.restoredCookieCount,
      restoredCliFileCount: applied.restoredCliFileCount,
      restoredMachineId: applied.restoredMachineId,
      syncedPoolNodeCount: applied.syncedPoolNodeCount,
      skippedWorkspaceMounts: applied.skippedWorkspaceMounts,
      status: await this.getStatus(),
      workbenchState: applied.workbenchState
    };
  }
}
