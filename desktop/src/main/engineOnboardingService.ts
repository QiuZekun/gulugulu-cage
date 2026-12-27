import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import {
  formatHttpStatusLabel,
  openElectronNetStream
} from './electronNetClient';
import type {
  EngineArtifactManifestEntry,
  EngineManifestSummary,
  EngineResolutionSource,
  OnboardingEnvironmentCheck,
  OnboardingHardwareCheckItem,
  OnboardingOfflineImportInput,
  OnboardingPhase,
  OnboardingProgressPayload,
  OnboardingStartDownloadInput,
  OnboardingStateSnapshot,
  OnboardingVerifyEngineResult
} from '../shared/types';

const execFileAsync = promisify(execFile);

export const DEFAULT_ENGINE_MANIFEST_URL =
  'https://github.com/QiuZekun/gulugulu-cage/releases/latest/download/manifest.json';

export const MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION = '0.2.2';

/**
 * Checks whether an engine image version (`imageVersion` in `manifest.json`) supports
 * safe persistent `/dev/vdb` (`/data`) user data disk mounting (`>= 0.2.2`).
 * Missing `imageVersion` or `< 0.2.2` images (including legacy `0.2.0` and pre-seal `0.2.1`)
 * MUST be rejected before booting the VM with `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED`.
 */
export function isEnginePersistentDataDiskVersionSupported(
  rawVersion: string | null | undefined
): boolean {
  if (typeof rawVersion !== 'string') {
    return false;
  }
  const cleaned = rawVersion.trim().replace(/^[vV]/, '');
  if (!cleaned) {
    return false;
  }
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(cleaned);
  if (!match) {
    return false;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return false;
  }
  if (major !== 0) {
    return major > 0;
  }
  if (minor !== 2) {
    return minor > 2;
  }
  return patch >= 2;
}

function formatManifestVersionLabel(rawVersion: string | null | undefined): string {
  const cleaned = typeof rawVersion === 'string' ? rawVersion.trim() : '';
  return cleaned ? `v${cleaned}` : '缺失 imageVersion';
}

export const RECOMMENDED_FREE_DISK_BYTES = 3 * 1024 * 1024 * 1024; // 3.0 GiB
const STREAM_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB streaming buffer (zero OOM on 2.0 GiB rootfs)
const HTTP_CONNECT_IDLE_TIMEOUT_MS = 30000;
const ONBOARDING_HTTP_USER_AGENT = 'GuluguluCage-Onboarding/1.0.1 (macOS; arm64)';
const PROGRESS_THROTTLE_MS = 75;
const TAR_BLOCK_SIZE = 512;

const SAFE_BASENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

export const CANONICAL_ENGINE_ARTIFACT_FILENAMES = {
  vmlinuz: 'vmlinuz',
  initrd: 'initrd.img',
  rootfs: 'rootfs.ext4'
} as const;

interface PersistedOnboardingDiskState {
  schemaVersion: 1;
  onboardingCompleted: boolean;
  completedAt: string | null;
  customManifestUrl?: string;
  engineSource?: EngineResolutionSource;
  installedImageVersion?: string | null;
  legacyEngineUpgradePending?: boolean;
}

interface StagingPartMetadata {
  url: string;
  manifestUrl: string;
  expectedSha256: string;
  totalBytes: number;
  etag: string | null;
  updatedAt: string;
}

export interface EngineResolutionResult {
  installed: boolean;
  engineDir: string | null;
  source: EngineResolutionSource;
  manifest: EngineManifestSummary | null;
  onboardingRequired: boolean;
  incompatibleLegacyEngine?: boolean;
  errorCode?: string | null;
}

export interface EngineOnboardingServiceOptions {
  userDataDir: string;
  repoRoot: string;
  engineHostBinaryPath: string;
  isPackaged?: boolean;
  hasExplicitRepoRoot?: boolean;
  explicitEngineDir?: string;
  simulateFreshInstall?: boolean;
  forceOnboarding?: boolean;
  getExistingCageCount?: () => number;
  onProgress?: (progress: OnboardingProgressPayload) => void;
  onStateChanged?: (snapshot: OnboardingStateSnapshot) => void;
  onEngineReadyToBoot?: (params: {
    engineDir: string;
    manifest: EngineManifestSummary;
    source: EngineResolutionSource;
    requireFreshColdBoot?: boolean;
  }) => Promise<void>;
  onStopEngineBeforeRollback?: () => Promise<void>;
}

function isSafeArtifactBasename(name: string): boolean {
  return (
    Boolean(name) &&
    SAFE_BASENAME_REGEX.test(name) &&
    !name.includes('/') &&
    !name.includes('\\') &&
    name !== '.' &&
    name !== '..'
  );
}

function parseArtifactEntry(
  raw: unknown,
  label: string,
  expectedCanonicalFilename?: string
): EngineArtifactManifestEntry {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`引擎清单缺少 ${label} 字段`);
  }
  const obj = raw as Record<string, unknown>;
  const rawFilename =
    typeof obj.filename === 'string' ? obj.filename : String(obj.filename ?? '');
  if (expectedCanonicalFilename !== undefined) {
    if (rawFilename !== expectedCanonicalFilename) {
      throw new Error(
        `ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: 引擎清单 ${label}.filename 必须严格为规范固定名 '${expectedCanonicalFilename}'（实际为 '${rawFilename}'）`
      );
    }
  }
  const filename =
    expectedCanonicalFilename !== undefined
      ? expectedCanonicalFilename
      : rawFilename.trim();
  if (!isSafeArtifactBasename(filename)) {
    throw new Error(`引擎清单 ${label}.filename 非法: '${filename}'`);
  }
  const sizeBytes = Number(obj.sizeBytes);
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) {
    throw new Error(`引擎清单 ${label}.sizeBytes 非法: '${String(obj.sizeBytes)}'`);
  }
  const sha256 = String(obj.sha256 ?? '')
    .trim()
    .toLowerCase();
  if (!SHA256_HEX_REGEX.test(sha256)) {
    throw new Error(`引擎清单 ${label}.sha256 不是有效的 64 位十六进制摘要`);
  }
  const compression =
    typeof obj.compression === 'string' && obj.compression.trim()
      ? obj.compression.trim()
      : undefined;
  const downloadUrl =
    typeof obj.downloadUrl === 'string' && obj.downloadUrl.trim()
      ? obj.downloadUrl.trim()
      : undefined;

  return {
    filename,
    sizeBytes,
    sha256,
    ...(compression ? { compression } : {}),
    ...(downloadUrl ? { downloadUrl } : {})
  };
}

function parseCanonicalBootArtifactEntry(
  artifactsObj: Record<string, unknown>,
  candidateKeys: readonly string[],
  label: string,
  canonicalFilename: string
): EngineArtifactManifestEntry {
  const presentKeys = candidateKeys.filter((k) => artifactsObj[k] !== undefined);
  if (presentKeys.length === 0) {
    throw new Error(`引擎清单缺少 ${label} 字段`);
  }
  if (presentKeys.length > 1) {
    throw new Error(
      `ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: 引擎清单 ${label} 存在重复别名字段 (${presentKeys.join(', ')})`
    );
  }
  return parseArtifactEntry(
    artifactsObj[presentKeys[0]],
    label,
    canonicalFilename
  );
}

export function normalizeValidSourceDigest(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  return SHA256_HEX_REGEX.test(raw) ? raw.toLowerCase() : undefined;
}

export function parseEngineManifest(rawInput: unknown): EngineManifestSummary {
  const parsed =
    typeof rawInput === 'string' ? (JSON.parse(rawInput) as unknown) : rawInput;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('manifest.json 格式无效（非 JSON 对象）');
  }
  const rec = parsed as Record<string, unknown>;
  const schemaVersion = Number(rec.schemaVersion ?? 1);
  if (schemaVersion !== 1 && schemaVersion !== 2) {
    throw new Error(`不支持的引擎清单版本 schemaVersion=${String(rec.schemaVersion)}`);
  }
  if (rec.headless === false) {
    throw new Error('引擎清单不是无头微内核镜像 (headless=false)');
  }
  const architecture = String(rec.architecture ?? 'arm64').trim();
  if (architecture !== 'arm64') {
    throw new Error(`引擎镜像架构不匹配：需要 arm64，实际为 ${architecture}`);
  }

  const archive = parseArtifactEntry(rec.archive, 'archive');
  const artifactsObj = rec.artifacts as Record<string, unknown> | undefined;
  if (!artifactsObj || typeof artifactsObj !== 'object') {
    throw new Error('manifest.json 缺少 artifacts 字段');
  }

  const vmlinuz = parseCanonicalBootArtifactEntry(
    artifactsObj,
    ['vmlinuz', 'kernel'],
    'artifacts.vmlinuz',
    CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz
  );
  const initrd = parseCanonicalBootArtifactEntry(
    artifactsObj,
    ['initrd', 'initrd.img'],
    'artifacts.initrd',
    CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd
  );
  const rootfs = parseCanonicalBootArtifactEntry(
    artifactsObj,
    ['rootfs', 'rootfs.ext4'],
    'artifacts.rootfs',
    CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs
  );

  const rawComponents = rec.components;
  const components: Record<string, string> = {};
  if (rawComponents && typeof rawComponents === 'object') {
    for (const [k, v] of Object.entries(rawComponents as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        components[k] = v.trim();
      }
    }
  }

  // P0-02 Strict Invariant: NEVER backfill a default version when `imageVersion` is missing!
  const rawImageVersion =
    typeof rec.imageVersion === 'string' ? rec.imageVersion.trim() : '';
  const normalizedSourceDigest = normalizeValidSourceDigest(rec.sourceDigest);

  return {
    schemaVersion,
    name: String(rec.name ?? 'gulugulu-engine').trim() || 'gulugulu-engine',
    imageVersion: rawImageVersion,
    headless: true,
    architecture,
    kernelVersion: String(rec.kernelVersion ?? 'linux-arm64-16k').trim(),
    ...(normalizedSourceDigest ? { sourceDigest: normalizedSourceDigest } : {}),
    ...(typeof rec.builtAtUTC === 'string' ? { builtAtUTC: rec.builtAtUTC } : {}),
    archive,
    artifacts: {
      vmlinuz,
      initrd,
      rootfs
    },
    components
  };
}

export async function computeStreamingSha256(
  filePath: string,
  options?: {
    onChunkBytes?: (chunkLen: number, cumulativeBytes: number) => void;
    shouldAbort?: () => boolean;
  }
): Promise<{ sizeBytes: number; sha256: string }> {
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;
  const rs = fs.createReadStream(filePath, { highWaterMark: STREAM_CHUNK_SIZE });
  try {
    for await (const rawChunk of rs) {
      if (options?.shouldAbort?.()) {
        rs.destroy();
        throw new Error('ABORTED');
      }
      const chunk = rawChunk as Buffer;
      sizeBytes += chunk.length;
      hash.update(chunk);
      options?.onChunkBytes?.(chunk.length, sizeBytes);
    }
  } finally {
    rs.destroy();
  }
  return {
    sizeBytes,
    sha256: hash.digest('hex').toLowerCase()
  };
}

export interface ArtifactStatWitness {
  dev: string;
  ino: string;
  size: string;
  mtimeNs: string;
  ctimeNs: string;
}

export interface EngineDirStatWitness {
  engineDir: string;
  vmlinuz: ArtifactStatWitness;
  initrd: ArtifactStatWitness;
  rootfs: ArtifactStatWitness;
}

export interface VerifiedEngineArtifactDigests {
  engineDir: string;
  manifest: EngineManifestSummary;
  identityKey: string;
  vmlinuz: { sha256: string; sizeBytes: number; witness: ArtifactStatWitness };
  initrd: { sha256: string; sizeBytes: number; witness: ArtifactStatWitness };
  rootfs: { sha256: string; sizeBytes: number; witness: ArtifactStatWitness };
  statWitness: EngineDirStatWitness;
}

export const TRUSTED_ENGINE_IDENTITIES_FILENAME = 'trusted-engine-identities.json';
export const TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION = 2 as const;

export interface TrustedEngineIdentityEntry {
  identityKey: string;
  vmlinuzSha256: string;
  vmlinuzSizeBytes: number;
  initrdSha256: string;
  initrdSizeBytes: number;
  rootfsSha256: string;
  rootfsSizeBytes: number;
  builtImageVersion: string;
  verifiedAt: string;
  lastStatWitness?: EngineDirStatWitness;
}

export interface TrustedEngineIdentityStoreFile {
  schemaVersion: typeof TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION;
  entries: Record<string, TrustedEngineIdentityEntry>;
}

const MAX_VERIFIED_FILE_DIGEST_CACHE_ENTRIES = 64;
const verifiedFileDigestByWitnessKey = new Map<
  string,
  { sha256: string; sizeBytes: number; witness: ArtifactStatWitness }
>();

function makeStatWitnessKey(w: ArtifactStatWitness): string {
  return `${w.dev}:${w.ino}:${w.size}:${w.mtimeNs}:${w.ctimeNs}`;
}

export function captureRegularFileStatWitness(filePath: string): {
  sizeBytes: number;
  witness: ArtifactStatWitness;
} {
  if (!fs.existsSync(filePath)) {
    throw new Error(`引擎组件文件不存在: ${filePath}`);
  }
  const st = fs.lstatSync(filePath, { bigint: true });
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new Error(`引擎组件不是合法普通文件或存在软链接异常: ${filePath}`);
  }
  const sizeNum = Number(st.size);
  if (!Number.isSafeInteger(sizeNum) || sizeNum <= 0) {
    throw new Error(`引擎组件文件大小异常: ${filePath} (${st.size.toString()})`);
  }
  return {
    sizeBytes: sizeNum,
    witness: {
      dev: st.dev.toString(),
      ino: st.ino.toString(),
      size: st.size.toString(),
      mtimeNs: st.mtimeNs.toString(),
      ctimeNs: st.ctimeNs.toString()
    }
  };
}

function recordVerifiedFileDigestWitness(
  witness: ArtifactStatWitness,
  sha256: string,
  sizeBytes: number
): void {
  const key = makeStatWitnessKey(witness);
  if (verifiedFileDigestByWitnessKey.has(key)) {
    verifiedFileDigestByWitnessKey.delete(key);
  }
  verifiedFileDigestByWitnessKey.set(key, {
    sha256: sha256.toLowerCase(),
    sizeBytes,
    witness
  });
  while (verifiedFileDigestByWitnessKey.size > MAX_VERIFIED_FILE_DIGEST_CACHE_ENTRIES) {
    const oldest = verifiedFileDigestByWitnessKey.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    verifiedFileDigestByWitnessKey.delete(oldest);
  }
}

async function resolveOrComputeRegularFileDigest(filePath: string): Promise<{
  sha256: string;
  sizeBytes: number;
  witness: ArtifactStatWitness;
}> {
  const pre = captureRegularFileStatWitness(filePath);
  const cached = verifiedFileDigestByWitnessKey.get(makeStatWitnessKey(pre.witness));
  if (cached && cached.sizeBytes === pre.sizeBytes) {
    return {
      sha256: cached.sha256,
      sizeBytes: cached.sizeBytes,
      witness: pre.witness
    };
  }
  const computed = await computeStreamingSha256(filePath);
  const post = captureRegularFileStatWitness(filePath);
  if (
    computed.sizeBytes !== post.sizeBytes ||
    makeStatWitnessKey(pre.witness) !== makeStatWitnessKey(post.witness)
  ) {
    throw new Error(
      `ARTIFACT_SHA256_MISMATCH: 计算引擎组件摘要期间检测到文件并发修改 (${filePath})`
    );
  }
  recordVerifiedFileDigestWitness(post.witness, computed.sha256, computed.sizeBytes);
  return {
    sha256: computed.sha256,
    sizeBytes: computed.sizeBytes,
    witness: post.witness
  };
}

/**
 * Computes SHA-256 digests and BigInt `lstat` witnesses strictly from the canonical fixed boot paths
 * (`<engineDir>/vmlinuz`, `<engineDir>/initrd.img`, `<engineDir>/rootfs.ext4`), guaranteeing 100%
 * path identity between Host digest verification and `EngineVMManager` VM boot loading.
 */
export async function computeEngineDirectoryArtifactsSha256(
  rawEngineDir: string
): Promise<{
  engineDir: string;
  identityKey: string;
  vmlinuz: { sha256: string; sizeBytes: number; witness: ArtifactStatWitness };
  initrd: { sha256: string; sizeBytes: number; witness: ArtifactStatWitness };
  rootfs: { sha256: string; sizeBytes: number; witness: ArtifactStatWitness };
  statWitness: EngineDirStatWitness;
}> {
  const cleanEngineDir = path.resolve(rawEngineDir);
  if (!fs.existsSync(cleanEngineDir)) {
    throw new Error(`引擎目录不存在: ${cleanEngineDir}`);
  }
  const dirSt = fs.lstatSync(cleanEngineDir);
  if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) {
    throw new Error(`引擎目录不是合法普通目录: ${cleanEngineDir}`);
  }

  const vmlinuz = await resolveOrComputeRegularFileDigest(
    path.join(cleanEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz)
  );
  const initrd = await resolveOrComputeRegularFileDigest(
    path.join(cleanEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd)
  );
  const rootfs = await resolveOrComputeRegularFileDigest(
    path.join(cleanEngineDir, CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs)
  );
  const identityKey = `${vmlinuz.sha256}:${initrd.sha256}:${rootfs.sha256}`;

  return {
    engineDir: cleanEngineDir,
    identityKey,
    vmlinuz,
    initrd,
    rootfs,
    statWitness: {
      engineDir: cleanEngineDir,
      vmlinuz: vmlinuz.witness,
      initrd: initrd.witness,
      rootfs: rootfs.witness
    }
  };
}

export async function resolveVerifiedEngineArtifactDigests(
  rawEngineDir: string
): Promise<VerifiedEngineArtifactDigests> {
  const cleanEngineDir = path.resolve(rawEngineDir);
  if (!fs.existsSync(cleanEngineDir)) {
    throw new Error(`引擎目录不存在: ${cleanEngineDir}`);
  }
  const dirSt = fs.lstatSync(cleanEngineDir);
  if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) {
    throw new Error(`引擎目录不是合法普通目录: ${cleanEngineDir}`);
  }

  const manifestPath = path.join(cleanEngineDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 引擎目录缺少 manifest.json (${manifestPath})`
    );
  }
  const manifestSt = fs.lstatSync(manifestPath);
  if (!manifestSt.isFile() || manifestSt.isSymbolicLink() || manifestSt.size > 1024 * 1024) {
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: manifest.json 不是合法普通文件 (${manifestPath})`
    );
  }
  const manifest = parseEngineManifest(fs.readFileSync(manifestPath, 'utf8'));
  if (!isEnginePersistentDataDiskVersionSupported(manifest.imageVersion)) {
    throw new Error(
      `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 引擎清单版本 (${formatManifestVersionLabel(
        manifest.imageVersion
      )}) 低于最低持久化数据盘安全要求 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}`
    );
  }

  const computed = await computeEngineDirectoryArtifactsSha256(cleanEngineDir);
  const assertMatchesManifest = (
    canonicalName: string,
    actual: { sha256: string; sizeBytes: number },
    expected: EngineArtifactManifestEntry
  ): void => {
    if (expected.filename !== canonicalName) {
      throw new Error(
        `ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: 引擎清单组件文件名必须严格为 '${canonicalName}'（实际为 '${expected.filename}'）`
      );
    }
    if (actual.sizeBytes !== expected.sizeBytes) {
      throw new Error(
        `ARTIFACT_SHA256_MISMATCH: 引擎组件 ${canonicalName} 大小与清单不符（期望 ${expected.sizeBytes}，实际 ${actual.sizeBytes}）`
      );
    }
    if (actual.sha256 !== expected.sha256.toLowerCase()) {
      throw new Error(
        `ARTIFACT_SHA256_MISMATCH: 引擎组件 ${canonicalName} SHA-256 与清单不符（期望 ${expected.sha256.slice(
          0,
          12
        )}…，实际 ${actual.sha256.slice(0, 12)}…）`
      );
    }
  };

  assertMatchesManifest(
    CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz,
    computed.vmlinuz,
    manifest.artifacts.vmlinuz
  );
  assertMatchesManifest(
    CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd,
    computed.initrd,
    manifest.artifacts.initrd
  );
  assertMatchesManifest(
    CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs,
    computed.rootfs,
    manifest.artifacts.rootfs
  );

  return {
    engineDir: cleanEngineDir,
    manifest,
    identityKey: computed.identityKey,
    vmlinuz: computed.vmlinuz,
    initrd: computed.initrd,
    rootfs: computed.rootfs,
    statWitness: computed.statWitness
  };
}

export function readTrustedEngineIdentities(
  storeFilePath: string
): TrustedEngineIdentityStoreFile {
  const empty: TrustedEngineIdentityStoreFile = {
    schemaVersion: TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION,
    entries: {}
  };
  try {
    if (!storeFilePath || !fs.existsSync(storeFilePath)) {
      return empty;
    }
    const st = fs.lstatSync(storeFilePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > 4 * 1024 * 1024) {
      return empty;
    }
    const parsed = JSON.parse(fs.readFileSync(storeFilePath, 'utf8')) as {
      schemaVersion?: unknown;
      entries?: unknown;
    };
    // Strictly accept ONLY schemaVersion === 2; any legacy RC3 schemaVersion: 1 or other version
    // is treated as expired/invalidated so canonical-path diskless identity preflight must re-run.
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schemaVersion !== TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION
    ) {
      return empty;
    }
    const rawEntries = parsed.entries;
    if (!rawEntries || typeof rawEntries !== 'object') {
      return empty;
    }
    const validEntries: Record<string, TrustedEngineIdentityEntry> = {};
    for (const [k, rawVal] of Object.entries(rawEntries)) {
      if (!rawVal || typeof rawVal !== 'object') {
        continue;
      }
      const val = rawVal as Partial<TrustedEngineIdentityEntry>;
      const vSha = String(val.vmlinuzSha256 ?? '').trim().toLowerCase();
      const iSha = String(val.initrdSha256 ?? '').trim().toLowerCase();
      const rSha = String(val.rootfsSha256 ?? '').trim().toLowerCase();
      const vSize = Number(val.vmlinuzSizeBytes);
      const iSize = Number(val.initrdSizeBytes);
      const rSize = Number(val.rootfsSizeBytes);
      const builtVer = typeof val.builtImageVersion === 'string' ? val.builtImageVersion.trim() : '';
      const expectedKey = `${vSha}:${iSha}:${rSha}`;
      if (
        !SHA256_HEX_REGEX.test(vSha) ||
        !SHA256_HEX_REGEX.test(iSha) ||
        !SHA256_HEX_REGEX.test(rSha) ||
        k.toLowerCase() !== expectedKey ||
        !Number.isSafeInteger(vSize) ||
        vSize <= 0 ||
        !Number.isSafeInteger(iSize) ||
        iSize <= 0 ||
        !Number.isSafeInteger(rSize) ||
        rSize <= 0 ||
        !builtVer
      ) {
        continue;
      }
      validEntries[expectedKey] = {
        identityKey: expectedKey,
        vmlinuzSha256: vSha,
        vmlinuzSizeBytes: vSize,
        initrdSha256: iSha,
        initrdSizeBytes: iSize,
        rootfsSha256: rSha,
        rootfsSizeBytes: rSize,
        builtImageVersion: builtVer,
        verifiedAt:
          typeof val.verifiedAt === 'string' && val.verifiedAt.trim()
            ? val.verifiedAt.trim()
            : new Date().toISOString(),
        ...(val.lastStatWitness && typeof val.lastStatWitness === 'object'
          ? { lastStatWitness: val.lastStatWitness }
          : {})
      };
    }
    return {
      schemaVersion: TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION,
      entries: validEntries
    };
  } catch {
    return empty;
  }
}

export function writeTrustedEngineIdentity(
  storeFilePath: string,
  entry: TrustedEngineIdentityEntry
): void {
  const cleanStorePath = path.resolve(storeFilePath);
  const parentDir = path.dirname(cleanStorePath);
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(cleanStorePath)) {
    const existingSt = fs.lstatSync(cleanStorePath);
    if (existingSt.isSymbolicLink() || !existingSt.isFile()) {
      fs.rmSync(cleanStorePath, { recursive: true, force: true });
    }
  }

  const current = readTrustedEngineIdentities(cleanStorePath);
  current.entries[entry.identityKey] = entry;
  const allEntries = Object.values(current.entries).sort((a, b) =>
    a.verifiedAt.localeCompare(b.verifiedAt)
  );
  const trimmedEntries: Record<string, TrustedEngineIdentityEntry> = {};
  for (const item of allEntries.slice(-32)) {
    trimmedEntries[item.identityKey] = item;
  }
  const payload: TrustedEngineIdentityStoreFile = {
    schemaVersion: TRUSTED_ENGINE_IDENTITIES_SCHEMA_VERSION,
    entries: trimmedEntries
  };

  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = `${cleanStorePath}.${process.pid}.${nonce}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600
  });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, cleanStorePath);
}

/**
 * Verifies an installed engine directory (`manifest.json` + `vmlinuz` + `initrd.img` + `rootfs.ext4`)
 * using fast `lstat` pre-checks followed by full streaming SHA-256 verification.
 */
export async function verifyEngineDirectoryIntegrity(
  engineDir: string,
  options?: {
    onProgressBytes?: (verifiedBytes: number, totalBytes: number, currentFile: string) => void;
    shouldAbort?: () => boolean;
  }
): Promise<{
  ok: boolean;
  manifest: EngineManifestSummary | null;
  error: string | null;
}> {
  try {
    if (!engineDir || !fs.existsSync(engineDir)) {
      return { ok: false, manifest: null, error: `目录不存在: ${engineDir}` };
    }
    const dirStat = fs.lstatSync(engineDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return { ok: false, manifest: null, error: `引擎路径不是有效目录: ${engineDir}` };
    }

    const manifestPath = path.join(engineDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return { ok: false, manifest: null, error: `缺少 manifest.json (${manifestPath})` };
    }
    const manifestStat = fs.lstatSync(manifestPath);
    if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.size > 1024 * 1024) {
      return { ok: false, manifest: null, error: 'manifest.json 不是合法普通文件' };
    }

    const manifest = parseEngineManifest(fs.readFileSync(manifestPath, 'utf8'));
    const requiredEntries: Array<{
      canonicalFilename: string;
      entry: EngineArtifactManifestEntry;
    }> = [
      {
        canonicalFilename: CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz,
        entry: manifest.artifacts.vmlinuz
      },
      {
        canonicalFilename: CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd,
        entry: manifest.artifacts.initrd
      },
      {
        canonicalFilename: CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs,
        entry: manifest.artifacts.rootfs
      }
    ];

    // Fast 0.1ms lstat size & regular-file precheck before streaming SHA-256 (strictly canonical fixed paths)
    let totalExpectedBytes = 0;
    for (const { canonicalFilename, entry: item } of requiredEntries) {
      if (item.filename !== canonicalFilename) {
        return {
          ok: false,
          manifest: null,
          error: `ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: 引擎清单组件文件名必须严格为 '${canonicalFilename}'（实际为 '${item.filename}'）`
        };
      }
      const targetPath = path.join(engineDir, canonicalFilename);
      if (!fs.existsSync(targetPath)) {
        return {
          ok: false,
          manifest: null,
          error: `缺少核心引擎组件 ${canonicalFilename}`
        };
      }
      const st = fs.lstatSync(targetPath);
      if (!st.isFile() || st.isSymbolicLink()) {
        return {
          ok: false,
          manifest: null,
          error: `引擎组件 ${canonicalFilename} 非普通文件或存在软链接异常`
        };
      }
      if (st.size !== item.sizeBytes) {
        return {
          ok: false,
          manifest: null,
          error: `引擎组件 ${canonicalFilename} 字节数不匹配（期望 ${item.sizeBytes}，实际 ${st.size}）`
        };
      }
      totalExpectedBytes += item.sizeBytes;
    }

    // Full streaming SHA-256 verification across all 3 canonical bootable artifacts
    let cumulativeVerified = 0;
    for (const { canonicalFilename, entry: item } of requiredEntries) {
      const targetPath = path.join(engineDir, canonicalFilename);
      const preWitness = captureRegularFileStatWitness(targetPath);
      const baseBeforeFile = cumulativeVerified;
      const actual = await computeStreamingSha256(targetPath, {
        shouldAbort: options?.shouldAbort,
        onChunkBytes: (_chunkLen, fileBytes) => {
          options?.onProgressBytes?.(
            baseBeforeFile + fileBytes,
            totalExpectedBytes,
            canonicalFilename
          );
        }
      });
      cumulativeVerified = baseBeforeFile + actual.sizeBytes;
      if (actual.sizeBytes !== item.sizeBytes) {
        return {
          ok: false,
          manifest: null,
          error: `引擎组件 ${canonicalFilename} 读取字节数不匹配（期望 ${item.sizeBytes}，实际 ${actual.sizeBytes}）`
        };
      }
      if (actual.sha256 !== item.sha256.toLowerCase()) {
        return {
          ok: false,
          manifest: null,
          error: `引擎组件 ${canonicalFilename} SHA-256 校验失败（期望 ${item.sha256.slice(0, 12)}…，实际 ${actual.sha256.slice(0, 12)}…）`
        };
      }
      const postWitness = captureRegularFileStatWitness(targetPath);
      if (
        makeStatWitnessKey(preWitness.witness) === makeStatWitnessKey(postWitness.witness)
      ) {
        recordVerifiedFileDigestWitness(
          postWitness.witness,
          actual.sha256,
          actual.sizeBytes
        );
      }
    }

    return { ok: true, manifest, error: null };
  } catch (err) {
    if (err instanceof Error && err.message === 'ABORTED') {
      throw err;
    }
    return {
      ok: false,
      manifest: null,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

function isAllZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < block.length; i++) {
    if (block[i] !== 0) {
      return false;
    }
  }
  return true;
}

function readNullTerminatedTarField(buf: Buffer): string {
  const nulIdx = buf.indexOf(0);
  const slice = nulIdx === -1 ? buf : buf.subarray(0, nulIdx);
  return slice.toString('utf8');
}

function verifyTarHeaderChecksum(block: Buffer): boolean {
  const chksumField = readNullTerminatedTarField(block.subarray(148, 156)).trim();
  if (!chksumField || !/^[0-7]+$/.test(chksumField)) {
    return false;
  }
  const expected = parseInt(chksumField, 8);
  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : block[i];
    unsignedSum += byte;
    signedSum += byte > 127 ? byte - 256 : byte;
  }
  return expected === unsignedSum || expected === signedSum;
}

function parseTarOctalOrBase256Size(field: Buffer): number {
  if ((field[0] & 0x80) !== 0) {
    // Base-256 big-endian binary extension
    let val = BigInt(field[0] & 0x7f);
    for (let i = 1; i < field.length; i++) {
      val = (val << 8n) | BigInt(field[i]);
    }
    const asNum = Number(val);
    if (!Number.isSafeInteger(asNum) || asNum < 0) {
      throw new Error('TAR_SECURITY_VIOLATION: 归档条目体积超出安全整数范围');
    }
    return asNum;
  }
  const text = readNullTerminatedTarField(field).trim();
  if (!text) {
    return 0;
  }
  if (!/^[0-7]+$/.test(text)) {
    throw new Error(`TAR_SECURITY_VIOLATION: 非法 tar 八进制长度字段 '${text}'`);
  }
  const parsed = parseInt(text, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error('TAR_SECURITY_VIOLATION: 非法 tar 条目长度');
  }
  return parsed;
}

function parsePaxRecords(payload: Buffer): Array<{ key: string; value: string }> {
  const records: Array<{ key: string; value: string }> = [];
  let byteOffset = 0;
  while (byteOffset < payload.length) {
    if (payload[byteOffset] === 0) {
      break;
    }
    const spaceIdx = payload.indexOf(0x20, byteOffset);
    if (spaceIdx === -1) {
      throw new Error('TAR_SECURITY_VIOLATION: PAX 扩展头格式损坏（缺少空格分隔）');
    }
    const lenStr = payload.subarray(byteOffset, spaceIdx).toString('ascii');
    const byteLen = Number(lenStr);
    if (
      !Number.isInteger(byteLen) ||
      byteLen <= 0 ||
      byteOffset + byteLen > payload.length
    ) {
      throw new Error(`TAR_SECURITY_VIOLATION: PAX 扩展头记录长度非法 '${lenStr}'`);
    }
    const recBuf = payload.subarray(byteOffset, byteOffset + byteLen);
    if (recBuf[recBuf.length - 1] !== 0x0a) {
      throw new Error('TAR_SECURITY_VIOLATION: PAX 扩展头格式损坏（未以换行结尾）');
    }
    const bodyStr = recBuf
      .subarray(spaceIdx - byteOffset + 1, recBuf.length - 1)
      .toString('utf8');
    const eq = bodyStr.indexOf('=');
    if (eq === -1) {
      throw new Error('TAR_SECURITY_VIOLATION: PAX 扩展头格式损坏（缺少等号）');
    }
    records.push({
      key: bodyStr.slice(0, eq),
      value: bodyStr.slice(eq + 1)
    });
    byteOffset += byteLen;
  }
  return records;
}

function validateSafeTarEntryPath(
  rawPath: string,
  isDirectory: boolean,
  allowedFilenames: ReadonlySet<string>
): string {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\')) {
    throw new Error(`TAR_SECURITY_VIOLATION: 拦截非法 tar 路径 '${rawPath}'`);
  }
  if (rawPath.startsWith('/') || rawPath.startsWith('~')) {
    throw new Error(`TAR_SECURITY_VIOLATION: 拦截绝对路径穿越 '${rawPath}'`);
  }
  const segments = rawPath.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`TAR_SECURITY_VIOLATION: 拦截目录穿越 (tar-slip) '${rawPath}'`);
    }
  }
  const stripped = rawPath.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  if (isDirectory) {
    if (stripped === '' || stripped === '.') {
      return '.';
    }
    throw new Error(`TAR_SECURITY_VIOLATION: 引擎归档不允许包含子目录 '${rawPath}'`);
  }
  if (!stripped || stripped.includes('/') || !allowedFilenames.has(stripped)) {
    throw new Error(
      `TAR_SECURITY_VIOLATION: 引擎归档包含未声明的文件 '${rawPath}'`
    );
  }
  return stripped;
}

/**
 * Inline 512-byte ustar / PAX / GNU tar header firewall Transform stream.
 * Inspects every tar header block BEFORE forwarding a single byte of that header to `/usr/bin/tar`,
 * blocking tar-slip (`..`), absolute paths (`/…`), symlinks, hardlinks, PAX `linkpath`, and device nodes,
 * while passing validated file payload chunks through at zero-copy stream speed.
 */
export class TarHeaderSecurityTransform extends Transform {
  private readonly allowedFilenames: ReadonlySet<string>;
  private mode: 'header' | 'meta' | 'data' = 'header';
  private headerBuf = Buffer.alloc(TAR_BLOCK_SIZE);
  private headerFilled = 0;

  private savedMetaHeaderBlock: Buffer | null = null;
  private metaTypeflag = 0;
  private metaActualBytes = 0;
  private metaPaddedBytes = 0;
  private metaBuf: Buffer | null = null;
  private metaFilled = 0;

  private remainingDataBytes = 0;
  private pendingPaxPath: string | null = null;
  private pendingPaxSparseName: string | null = null;
  private pendingPaxSize: number | null = null;
  private pendingGnuLongName: string | null = null;
  public readonly validatedFiles = new Set<string>();

  constructor(allowedFilenames: Iterable<string>) {
    super();
    this.allowedFilenames = new Set(allowedFilenames);
  }

  public override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: TransformCallback
  ): void {
    try {
      let offset = 0;
      while (offset < chunk.length) {
        if (this.mode === 'data') {
          const toForward = Math.min(chunk.length - offset, this.remainingDataBytes);
          this.push(chunk.subarray(offset, offset + toForward));
          offset += toForward;
          this.remainingDataBytes -= toForward;
          if (this.remainingDataBytes === 0) {
            this.mode = 'header';
          }
          continue;
        }

        if (this.mode === 'meta') {
          const target = this.metaBuf!;
          const needed = this.metaPaddedBytes - this.metaFilled;
          const toCopy = Math.min(chunk.length - offset, needed);
          chunk.copy(target, this.metaFilled, offset, offset + toCopy);
          this.metaFilled += toCopy;
          offset += toCopy;

          if (this.metaFilled === this.metaPaddedBytes) {
            const payload = target.subarray(0, this.metaActualBytes);
            if (this.metaTypeflag === 0x4c /* 'L' GNU longname */) {
              this.pendingGnuLongName = readNullTerminatedTarField(payload);
            } else {
              const paxRecords = parsePaxRecords(payload);
              for (const rec of paxRecords) {
                if (rec.key === 'linkpath' && rec.value.length > 0) {
                  throw new Error(
                    `TAR_SECURITY_VIOLATION: 拦截 PAX linkpath 链接 '${rec.value}'`
                  );
                }
                if (rec.key === 'path' && this.metaTypeflag === 0x78 /* local 'x' */) {
                  this.pendingPaxPath = rec.value;
                }
                if (rec.key === 'GNU.sparse.name' && this.metaTypeflag === 0x78 /* local 'x' */) {
                  this.pendingPaxSparseName = rec.value;
                }
                if (rec.key === 'size' && this.metaTypeflag === 0x78 /* local 'x' */) {
                  const parsedPaxSize = Number(rec.value);
                  if (!Number.isSafeInteger(parsedPaxSize) || parsedPaxSize < 0) {
                    throw new Error(`TAR_SECURITY_VIOLATION: PAX size 字段非法 '${rec.value}'`);
                  }
                  this.pendingPaxSize = parsedPaxSize;
                }
              }
            }
            this.push(this.savedMetaHeaderBlock!);
            this.push(target);
            this.savedMetaHeaderBlock = null;
            this.metaBuf = null;
            this.metaFilled = 0;
            this.mode = 'header';
          }
          continue;
        }

        // this.mode === 'header'
        const needed = TAR_BLOCK_SIZE - this.headerFilled;
        const toCopy = Math.min(chunk.length - offset, needed);
        chunk.copy(this.headerBuf, this.headerFilled, offset, offset + toCopy);
        this.headerFilled += toCopy;
        offset += toCopy;

        if (this.headerFilled === TAR_BLOCK_SIZE) {
          this.headerFilled = 0;
          this.inspectHeaderBlock(this.headerBuf);
        }
      }
      callback();
    } catch (err) {
      callback(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private inspectHeaderBlock(block: Buffer): void {
    if (isAllZeroBlock(block)) {
      this.push(Buffer.from(block));
      return;
    }

    if (!verifyTarHeaderChecksum(block)) {
      throw new Error('TAR_SECURITY_VIOLATION: tar 归档头校验和无效（归档已损坏或格式非法）');
    }

    const rawEntrySize = parseTarOctalOrBase256Size(block.subarray(124, 136));
    const typeflag = block[156];
    const isMetaHeader = typeflag === 0x78 || typeflag === 0x67 || typeflag === 0x4c;
    const entrySize = !isMetaHeader && this.pendingPaxSize !== null ? this.pendingPaxSize : rawEntrySize;
    if (!isMetaHeader) {
      this.pendingPaxSize = null;
    }
    const paddedSize = Math.ceil(entrySize / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    const linkname = readNullTerminatedTarField(block.subarray(157, 257)).trim();
    if (linkname.length > 0) {
      throw new Error(`TAR_SECURITY_VIOLATION: 拦截 tar 软硬链接目标 '${linkname}'`);
    }

    // PAX extended headers ('x' / 'g') or GNU LongLink/LongName ('L')
    if (typeflag === 0x78 || typeflag === 0x67 || typeflag === 0x4c) {
      if (entrySize > 1024 * 1024) {
        throw new Error('TAR_SECURITY_VIOLATION: tar 扩展元数据头超出 1MB 限制');
      }
      if (paddedSize === 0) {
        this.push(Buffer.from(block));
        return;
      }
      this.savedMetaHeaderBlock = Buffer.from(block);
      this.metaTypeflag = typeflag;
      this.metaActualBytes = entrySize;
      this.metaPaddedBytes = paddedSize;
      this.metaBuf = Buffer.alloc(paddedSize);
      this.metaFilled = 0;
      this.mode = 'meta';
      return;
    }

    const isRegularFile = typeflag === 0 || typeflag === 0x30 || typeflag === 0x37;
    const isDirectory = typeflag === 0x35;
    if (!isRegularFile && !isDirectory) {
      const charDesc =
        typeflag >= 0x20 && typeflag <= 0x7e
          ? `'${String.fromCharCode(typeflag)}'`
          : `0x${typeflag.toString(16)}`;
      throw new Error(
        `TAR_SECURITY_VIOLATION: 拦截高危 tar 条目类型 (${charDesc}，严禁软链接/硬链接/设备节点)`
      );
    }

    const namePart = readNullTerminatedTarField(block.subarray(0, 100));
    const prefixPart = readNullTerminatedTarField(block.subarray(345, 500));
    const ustarPath = prefixPart ? `${prefixPart}/${namePart}` : namePart;
    const effectiveRawPath =
      this.pendingPaxPath ??
      this.pendingPaxSparseName ??
      this.pendingGnuLongName ??
      ustarPath;
    this.pendingPaxPath = null;
    this.pendingPaxSparseName = null;
    this.pendingGnuLongName = null;

    const normalizedName = validateSafeTarEntryPath(
      effectiveRawPath,
      isDirectory,
      this.allowedFilenames
    );
    if (isRegularFile) {
      this.validatedFiles.add(normalizedName);
    }

    this.push(Buffer.from(block));
    if (paddedSize > 0) {
      this.remainingDataBytes = paddedSize;
      this.mode = 'data';
    }
  }

  public override _flush(callback: TransformCallback): void {
    if (this.mode !== 'header' || this.headerFilled !== 0) {
      callback(new Error('TAR_TRUNCATED: 引擎归档流被截断，未完整结束'));
      return;
    }
    callback();
  }
}

/**
 * Zero-Homebrew / Zero-external-zstd streaming `.tar.zst` extractor:
 * Streams compressed file -> Electron Node.js native `zlib.createZstdDecompress()`
 * -> `TarHeaderSecurityTransform` (tar-slip & symlink firewall)
 * -> `/usr/bin/tar --no-same-owner --no-same-permissions -xf - -C <destDir>` under `PATH=/usr/bin:/bin`.
 */
export async function extractEngineTarZstZeroDep(params: {
  archivePath: string;
  destDir: string;
  allowedFilenames: Iterable<string>;
  onCompressedProgress?: (compressedBytesRead: number, totalCompressedBytes: number) => void;
  shouldAbort?: () => boolean;
}): Promise<void> {
  if (typeof zlib.createZstdDecompress !== 'function') {
    throw new Error(
      '当前内置 Node.js 运行时缺少原生 zlib.createZstdDecompress 支持'
    );
  }
  const systemTarBin = '/usr/bin/tar';
  if (!fs.existsSync(systemTarBin)) {
    throw new Error('未找到 macOS 系统自带解包工具 /usr/bin/tar');
  }

  const totalCompressedBytes = fs.statSync(params.archivePath).size;
  fs.mkdirSync(params.destDir, { recursive: true, mode: 0o700 });

  // Strictly strip Homebrew /usr/local/bin & /opt/homebrew/bin so extraction is 100% proven zero-dep!
  const tarProc: ChildProcess = spawn(
    systemTarBin,
    ['-S', '--no-same-owner', '--no-same-permissions', '-xf', '-', '-C', params.destDir],
    {
      env: {
        PATH: '/usr/bin:/bin',
        LC_ALL: 'C'
      },
      stdio: ['pipe', 'ignore', 'pipe']
    }
  );

  let tarStderr = '';
  tarProc.stderr?.setEncoding('utf8');
  tarProc.stderr?.on('data', (chunk: string) => {
    if (tarStderr.length < 4096) {
      tarStderr += chunk;
    }
  });

  // Prevent unhandled EPIPE on tarProc.stdin if tar exits early on invalid input
  tarProc.stdin?.on('error', () => {});

  const tarExitPromise = new Promise<void>((resolve, reject) => {
    tarProc.once('error', (err) => {
      reject(new Error(`启动系统解包器失败: ${err.message}`));
    });
    tarProc.once('close', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `系统解包器退出异常 (code=${String(code)}, signal=${String(signal)}): ${tarStderr.trim()}`
          )
        );
      }
    });
  });

  let compressedRead = 0;
  const progressCounter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (params.shouldAbort?.()) {
        cb(new Error('ABORTED'));
        return;
      }
      compressedRead += chunk.length;
      params.onCompressedProgress?.(compressedRead, totalCompressedBytes);
      cb(null, chunk);
    }
  });

  const zstdStream = zlib.createZstdDecompress();
  const tarGuard = new TarHeaderSecurityTransform(params.allowedFilenames);

  try {
    await Promise.all([
      pipeline(
        fs.createReadStream(params.archivePath, { highWaterMark: STREAM_CHUNK_SIZE }),
        progressCounter,
        zstdStream,
        tarGuard,
        tarProc.stdin!
      ),
      tarExitPromise
    ]);
  } catch (err) {
    if (tarProc.exitCode === null && !tarProc.killed) {
      try {
        tarProc.kill('SIGKILL');
      } catch {
        // Ignore kill race
      }
    }
    await tarExitPromise.catch(() => {});
    throw err;
  }

  // Defense-in-depth post-extraction directory audit: verify zero symlinks or subdirectories landed
  const entries = fs.readdirSync(params.destDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(params.destDir, entry.name);
    const lst = fs.lstatSync(full);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new Error(
        `TAR_SECURITY_VIOLATION: 解压目录发现非常规文件或软链接 '${entry.name}'`
      );
    }
  }
}

function normalizeManifestEndpointUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return DEFAULT_ENGINE_MANIFEST_URL;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`无效的下载源 URL 格式: '${trimmed}'`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`仅支持 https:// 或 http:// 下载源协议（当前: ${parsed.protocol}）`);
  }
  if (parsed.pathname.endsWith('/')) {
    parsed.pathname = `${parsed.pathname}manifest.json`;
  }
  return parsed.toString();
}

/**
 * Resolves the engine `.tar.zst` archive URL from `manifest.json`.
 *
 * When `manifest.archive.downloadUrl` does not specify an explicit absolute URL,
 * resolution MUST strictly use `requestedManifestUrl` (e.g.
 * `https://github.com/<owner>/<repo>/releases/latest/download/manifest.json`),
 * NEVER a cross-domain or异路径 302 object-storage redirect target
 * (such as `https://release-assets.githubusercontent.com/github-production-release-asset/<id>/<uuid>?sig=...`).
 */
export function resolveArchiveUrlFromManifest(
  manifest: EngineManifestSummary,
  requestedManifestUrl: string
): string {
  const normalizedBaseUrl = normalizeManifestEndpointUrl(requestedManifestUrl);
  if (manifest.archive.downloadUrl) {
    return new URL(manifest.archive.downloadUrl, normalizedBaseUrl).toString();
  }
  return new URL(manifest.archive.filename, normalizedBaseUrl).toString();
}

export async function fetchJsonWithRedirects(
  targetUrl: string,
  signal: AbortSignal,
  timeoutMs = HTTP_CONNECT_IDLE_TIMEOUT_MS
): Promise<{ bodyText: string; status: number }> {
  const stream = await openElectronNetStream({
    url: targetUrl,
    headers: { Accept: 'application/json, */*' },
    userAgent: ONBOARDING_HTTP_USER_AGENT,
    signal,
    timeoutMs,
    timeoutErrorMessage: `连接下载服务器超时（${Math.round(timeoutMs / 1000)}s），请检查网络、macOS 系统代理或切换镜像源（URL: ${targetUrl}）`
  });

  if (stream.status < 200 || stream.status >= 300) {
    await stream.cancel();
    throw new Error(
      `拉取引擎清单失败（${formatHttpStatusLabel(stream.status, stream.statusText)}，URL: ${targetUrl}）`
    );
  }

  const bodyText = await stream.readBodyText({
    maxBytes: 2 * 1024 * 1024,
    overflowErrorMessage: '引擎清单体积异常超出 2MB 限制'
  });

  return {
    bodyText,
    status: stream.status
  };
}

function mapDarwinMajorToFriendlyMacos(darwinMajor: number): string {
  if (darwinMajor >= 25) return 'macOS 26+';
  if (darwinMajor === 24) return 'macOS 15 Sequoia';
  if (darwinMajor === 23) return 'macOS 14 Sonoma';
  if (darwinMajor === 22) return 'macOS 13 Ventura';
  return `Darwin ${darwinMajor}`;
}

export class EngineOnboardingService {
  private readonly options: EngineOnboardingServiceOptions;
  public readonly userDataEngineDir: string;
  public readonly stagingDir: string;
  private readonly stateFilePath: string;

  private onboardingRequired = false;
  private onboardingActive = false;
  private onboardingCompleted = false;
  private completedAt: string | null = null;
  private legacyEngineUpgradePending = false;
  private customManifestUrl = '';
  private engineInstalled = false;
  private engineFilesVerified = false;
  private engineReady = false;
  private commitInProgress = false;
  private engineUpgradeInProgress = false;
  private externalEngineUpgradeLock = false;
  private engineSource: EngineResolutionSource = 'none';
  private activeEngineDir: string | null = null;
  private installedManifest: EngineManifestSummary | null = null;
  private environmentCheck: OnboardingEnvironmentCheck | null = null;
  private diskSpaceProbeOverride: ((targetDir: string) => number) | null = null;
  private bootOverrideForTesting:
    | ((params: {
        engineDir: string;
        manifest: EngineManifestSummary;
        source: EngineResolutionSource;
        requireFreshColdBoot?: boolean;
      }) => Promise<void>)
    | null = null;
  private stopBeforeRollbackOverrideForTesting: (() => Promise<void>) | null = null;

  private progress: OnboardingProgressPayload;
  private lastProgressEmitMs = 0;
  private activeAbortController: AbortController | null = null;
  private pendingAbortReason: 'pause' | 'cancel' | null = null;
  private activeTaskPromise: Promise<OnboardingStateSnapshot> | null = null;
  private transientProgressObserver: ((progress: OnboardingProgressPayload) => void) | null =
    null;

  constructor(options: EngineOnboardingServiceOptions) {
    this.options = options;
    this.userDataEngineDir = path.join(options.userDataDir, 'engine');
    this.stagingDir = path.join(options.userDataDir, 'engine-staging');
    this.stateFilePath = path.join(options.userDataDir, 'onboarding-state.json');

    this.loadPersistedState();

    const initialPartBytes = this.detectAnyExistingPartBytes();
    this.progress = {
      phase: initialPartBytes > 0 ? 'paused' : 'idle',
      downloadedBytes: initialPartBytes,
      totalBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      resumedFromBytes: 0,
      canResume: initialPartBytes > 0,
      canRetryBoot: false,
      message:
        initialPartBytes > 0
          ? '检测到上次未完成的下载进度，点击「继续下载」即可断点续传'
          : '准备就绪，一键自动部署内置 AI 隔离引擎',
      error: null,
      errorCode: null,
      archiveFilename: null,
      imageVersion: null,
      manifestUrl: this.getEffectiveManifestUrl(),
      archiveUrl: null,
      httpStatusCode: null,
      usedHttpRange206: false,
      updatedAt: new Date().toISOString()
    };
  }

  private loadPersistedState(): void {
    try {
      if (!fs.existsSync(this.stateFilePath)) {
        return;
      }
      const raw = JSON.parse(
        fs.readFileSync(this.stateFilePath, 'utf8')
      ) as Partial<PersistedOnboardingDiskState>;
      if (typeof raw.onboardingCompleted === 'boolean') {
        this.onboardingCompleted = raw.onboardingCompleted;
      }
      if (typeof raw.completedAt === 'string') {
        this.completedAt = raw.completedAt;
      }
      if (typeof raw.customManifestUrl === 'string') {
        this.customManifestUrl = raw.customManifestUrl.trim();
      }
      if (typeof raw.legacyEngineUpgradePending === 'boolean') {
        this.legacyEngineUpgradePending = raw.legacyEngineUpgradePending;
      }
    } catch {
      // Ignore corrupt onboarding-state.json and fall back to fresh state
    }
  }

  private persistState(): void {
    try {
      fs.mkdirSync(this.options.userDataDir, { recursive: true, mode: 0o700 });
      const payload: PersistedOnboardingDiskState = {
        schemaVersion: 1,
        onboardingCompleted: this.onboardingCompleted,
        completedAt: this.completedAt,
        ...(this.customManifestUrl ? { customManifestUrl: this.customManifestUrl } : {}),
        ...(this.legacyEngineUpgradePending ? { legacyEngineUpgradePending: true } : {}),
        engineSource: this.engineSource,
        installedImageVersion: this.installedManifest?.imageVersion ?? null
      };
      const tmp = `${this.stateFilePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600
      });
      fs.renameSync(tmp, this.stateFilePath);
    } catch {
      // Ignore transient disk write failures during shutdown
    }
  }

  public resolveExistingCageCount(): number {
    try {
      const fromHook = this.options.getExistingCageCount?.();
      if (typeof fromHook === 'number' && Number.isInteger(fromHook) && fromHook >= 0) {
        return fromHook;
      }
    } catch {
      // Fall back to reading persisted profiles.json directly
    }
    try {
      const profilesFile = path.join(this.options.userDataDir, 'profiles.json');
      if (!fs.existsSync(profilesFile)) {
        return 0;
      }
      const st = fs.lstatSync(profilesFile);
      if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > 16 * 1024 * 1024) {
        return 0;
      }
      const parsed = JSON.parse(fs.readFileSync(profilesFile, 'utf8')) as {
        profiles?: unknown;
      };
      return Array.isArray(parsed?.profiles) ? parsed.profiles.length : 0;
    } catch {
      return 0;
    }
  }

  public isLegacyEngineUpgradeActive(): boolean {
    return (
      !this.options.forceOnboarding &&
      this.resolveExistingCageCount() > 0 &&
      this.legacyEngineUpgradePending
    );
  }

  private detectAnyExistingPartBytes(): number {
    try {
      if (!fs.existsSync(this.stagingDir)) {
        return 0;
      }
      for (const name of fs.readdirSync(this.stagingDir)) {
        if (name.endsWith('.part')) {
          const st = fs.lstatSync(path.join(this.stagingDir, name));
          if (st.isFile() && st.size > 0) {
            return st.size;
          }
        }
      }
    } catch {
      // Ignore
    }
    return 0;
  }

  public getDefaultManifestUrl(): string {
    const envUrl = process.env.GULUGULU_ENGINE_MANIFEST_URL?.trim();
    return envUrl ? normalizeManifestEndpointUrl(envUrl) : DEFAULT_ENGINE_MANIFEST_URL;
  }

  public getEffectiveManifestUrl(): string {
    if (this.customManifestUrl.trim()) {
      return normalizeManifestEndpointUrl(this.customManifestUrl);
    }
    return this.getDefaultManifestUrl();
  }

  public setCustomManifestUrl(rawUrl: string): OnboardingStateSnapshot {
    const trimmed = (rawUrl ?? '').trim();
    if (trimmed) {
      // Validate syntax immediately so UI can show instant feedback
      normalizeManifestEndpointUrl(trimmed);
    }
    this.customManifestUrl = trimmed;
    this.persistState();
    this.progress = {
      ...this.progress,
      manifestUrl: this.getEffectiveManifestUrl(),
      updatedAt: new Date().toISOString()
    };
    return this.emitStateSnapshot();
  }

  /**
   * Resolves the engine directory according to the strict 4-tier priority order:
   * 1. Explicit `--engine-dir <dir>` passing `manifest.json` + 3 artifacts SHA-256 check
   * 2. `<userData>/engine/` passing `manifest.json` + 3 artifacts SHA-256 check
   * 3. If NOT `--simulate-fresh-install` / `--force-onboarding`, `<repoRoot>/.build/engine/` passing integrity check
   * 4. Otherwise: enter zero-threshold Onboarding Wizard (`engineInstalled = false`, zero daemon/WebContentsView started)
   */
  public async initializeAndResolveEngine(): Promise<EngineResolutionResult> {
    await this.runEnvironmentCheck();

    // Priority 1: Explicit --engine-dir <dir>
    if (this.options.explicitEngineDir) {
      const check = await verifyEngineDirectoryIntegrity(this.options.explicitEngineDir);
      if (!check.ok && check.error?.startsWith('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT:')) {
        this.recordInitialBootFailure(check.error);
        return {
          installed: false,
          engineDir: null,
          source: 'none',
          manifest: null,
          onboardingRequired: true,
          incompatibleLegacyEngine: true,
          errorCode: 'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
        };
      }
      if (check.ok && check.manifest) {
        if (!isEnginePersistentDataDiskVersionSupported(check.manifest.imageVersion)) {
          this.installedManifest = check.manifest;
          this.recordIncompatibleDataDiskEngine(
            `指定引擎目录版本 (${formatManifestVersionLabel(
              check.manifest.imageVersion
            )}) 低于最低持久化数据盘安全要求 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}`
          );
          return {
            installed: false,
            engineDir: null,
            source: 'none',
            manifest: check.manifest,
            onboardingRequired: true,
            incompatibleLegacyEngine: true,
            errorCode: 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
          };
        }
        this.engineFilesVerified = true;
        this.engineInstalled = true;
        this.engineReady = true;
        this.activeEngineDir = this.options.explicitEngineDir;
        this.engineSource = 'explicit-cli';
        this.installedManifest = check.manifest;
        this.onboardingRequired = Boolean(this.options.forceOnboarding);
        this.onboardingActive = this.onboardingRequired;
        this.onboardingCompleted = !this.onboardingRequired;
        this.setReadyProgress(check.manifest, '已加载指定引擎目录');
        return {
          installed: true,
          engineDir: this.activeEngineDir,
          source: this.engineSource,
          manifest: check.manifest,
          onboardingRequired: this.onboardingRequired
        };
      }
    }

    // Priority 2: Persistent <userData>/engine/
    const userEngineCheck = await verifyEngineDirectoryIntegrity(this.userDataEngineDir);
    if (
      !userEngineCheck.ok &&
      userEngineCheck.error?.startsWith('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT:')
    ) {
      this.recordInitialBootFailure(userEngineCheck.error);
      return {
        installed: false,
        engineDir: null,
        source: 'none',
        manifest: null,
        onboardingRequired: true,
        incompatibleLegacyEngine: true,
        errorCode: 'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
      };
    }
    if (userEngineCheck.ok && userEngineCheck.manifest) {
      if (!isEnginePersistentDataDiskVersionSupported(userEngineCheck.manifest.imageVersion)) {
        // P0-02: Block missing imageVersion or < 0.2.2 engine BEFORE starting VM or mounting real /dev/vdb!
        this.installedManifest = userEngineCheck.manifest;
        this.recordIncompatibleDataDiskEngine(
          `本地旧版引擎 (${formatManifestVersionLabel(
            userEngineCheck.manifest.imageVersion
          )}) 低于持久化数据盘安全准入要求（要求 ≥ v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}）`
        );
        return {
          installed: false,
          engineDir: null,
          source: 'none',
          manifest: userEngineCheck.manifest,
          onboardingRequired: true,
          incompatibleLegacyEngine: true,
          errorCode: 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
        };
      }

      this.engineFilesVerified = true;
      this.engineInstalled = true;
      this.engineReady = true;
      this.activeEngineDir = this.userDataEngineDir;
      this.engineSource = 'userdata-engine';
      this.installedManifest = userEngineCheck.manifest;

      const hasPersistedFile = fs.existsSync(this.stateFilePath);
      const existingCages = this.resolveExistingCageCount();
      if (
        !this.options.forceOnboarding &&
        existingCages > 0 &&
        this.legacyEngineUpgradePending
      ) {
        this.legacyEngineUpgradePending = false;
        this.onboardingCompleted = true;
        this.completedAt = this.completedAt ?? new Date().toISOString();
        this.persistState();
      }
      const mustShowOnboarding =
        Boolean(this.options.forceOnboarding) ||
        (hasPersistedFile && !this.onboardingCompleted);

      if (!mustShowOnboarding && !this.onboardingCompleted) {
        this.legacyEngineUpgradePending = false;
        this.onboardingCompleted = true;
        this.completedAt = this.completedAt ?? new Date().toISOString();
        this.persistState();
      }

      this.onboardingRequired = mustShowOnboarding;
      this.onboardingActive = mustShowOnboarding;
      this.setReadyProgress(
        userEngineCheck.manifest,
        '内置 AI 隔离引擎已就绪（SHA-256 完整性校验通过）'
      );
      return {
        installed: true,
        engineDir: this.activeEngineDir,
        source: this.engineSource,
        manifest: userEngineCheck.manifest,
        onboardingRequired: mustShowOnboarding
      };
    }

    // Priority 3: Local developer repo <repoRoot>/.build/engine/
    // Strictly skipped when running as a standalone packaged .app without explicit --repo-root,
    // or under --simulate-fresh-install / --force-onboarding.
    const allowDevRepoEngineFallback =
      !this.options.isPackaged || Boolean(this.options.hasExplicitRepoRoot);
    if (
      allowDevRepoEngineFallback &&
      this.options.repoRoot &&
      !this.options.simulateFreshInstall &&
      !this.options.forceOnboarding
    ) {
      const repoEngineDir = path.join(this.options.repoRoot, '.build', 'engine');
      const repoCheck = await verifyEngineDirectoryIntegrity(repoEngineDir);
      if (repoCheck.ok && repoCheck.manifest) {
        if (!isEnginePersistentDataDiskVersionSupported(repoCheck.manifest.imageVersion)) {
          this.installedManifest = repoCheck.manifest;
          this.recordIncompatibleDataDiskEngine(
            `本地开发缓存引擎 (${formatManifestVersionLabel(
              repoCheck.manifest.imageVersion
            )}) 低于最低持久化数据盘安全要求 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}`
          );
          return {
            installed: false,
            engineDir: null,
            source: 'none',
            manifest: repoCheck.manifest,
            onboardingRequired: true,
            incompatibleLegacyEngine: true,
            errorCode: 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
          };
        }
        this.engineFilesVerified = true;
        this.engineInstalled = true;
        this.engineReady = true;
        this.activeEngineDir = repoEngineDir;
        this.engineSource = 'dev-repo';
        this.installedManifest = repoCheck.manifest;
        this.onboardingRequired = false;
        this.onboardingActive = false;
        this.setReadyProgress(repoCheck.manifest, '开发者本地引擎缓存校验通过');
        return {
          installed: true,
          engineDir: this.activeEngineDir,
          source: this.engineSource,
          manifest: repoCheck.manifest,
          onboardingRequired: false
        };
      }
    }

    // Priority 4: Brand-new user / --simulate-fresh-install -> enter Onboarding Wizard!
    const existingCagesInP4 = this.resolveExistingCageCount();
    this.engineFilesVerified = false;
    this.engineInstalled = false;
    this.engineReady = false;
    this.activeEngineDir = null;
    this.engineSource = 'none';
    this.installedManifest = null;
    this.onboardingRequired = true;
    this.onboardingActive = true;
    this.onboardingCompleted = false;
    this.completedAt = null;
    if (!this.options.forceOnboarding && existingCagesInP4 > 0) {
      this.legacyEngineUpgradePending = true;
    }
    this.persistState();

    return {
      installed: false,
      engineDir: null,
      source: 'none',
      manifest: null,
      onboardingRequired: true
    };
  }

  private setReadyProgress(manifest: EngineManifestSummary, message: string): void {
    this.progress = {
      ...this.progress,
      phase: 'ready',
      downloadedBytes: manifest.archive.sizeBytes,
      totalBytes: manifest.archive.sizeBytes,
      percent: 100,
      speedBytesPerSec: 0,
      etaSeconds: 0,
      canResume: false,
      canRetryBoot: false,
      message,
      error: null,
      errorCode: null,
      archiveFilename: manifest.archive.filename,
      imageVersion: manifest.imageVersion,
      manifestUrl: this.getEffectiveManifestUrl(),
      updatedAt: new Date().toISOString()
    };
  }

  public setDiskSpaceProbeOverrideForTesting(
    fn: ((targetDir: string) => number) | null
  ): void {
    this.diskSpaceProbeOverride = fn;
  }

  public setEngineBootHookOverrideForTesting(
    fn:
      | ((params: {
          engineDir: string;
          manifest: EngineManifestSummary;
          source: EngineResolutionSource;
          requireFreshColdBoot?: boolean;
        }) => Promise<void>)
      | null
  ): void {
    this.bootOverrideForTesting = fn;
  }

  public setEngineStopBeforeRollbackOverrideForTesting(
    fn: (() => Promise<void>) | null
  ): void {
    this.stopBeforeRollbackOverrideForTesting = fn;
  }

  public isCommitInProgress(): boolean {
    return this.commitInProgress;
  }

  public isEngineUpgradeInProgress(): boolean {
    return this.engineUpgradeInProgress || this.externalEngineUpgradeLock;
  }

  public setExternalEngineUpgradeLock(locked: boolean): void {
    this.externalEngineUpgradeLock = Boolean(locked);
  }

  public recordIncompatibleDataDiskEngine(errOrDetail?: unknown): OnboardingStateSnapshot {
    const rawDetail =
      errOrDetail instanceof Error
        ? errOrDetail.message
        : typeof errOrDetail === 'string' && errOrDetail.trim()
          ? errOrDetail.trim()
          : '当前无头引擎版本不支持 /dev/vdb 持久化数据盘挂载';
    const cleanDetail = rawDetail.replace(
      /^ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED:\s*/,
      ''
    );
    const fullError = `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: ${cleanDetail}`;
    const existingCages = this.resolveExistingCageCount();
    this.engineFilesVerified = false;
    this.engineInstalled = false;
    this.engineReady = false;
    this.activeEngineDir = null;
    this.engineSource = 'none';
    this.onboardingRequired = true;
    this.onboardingActive = true;
    this.onboardingCompleted = false;
    if (!this.options.forceOnboarding && existingCages > 0) {
      this.legacyEngineUpgradePending = true;
    }
    this.persistState();
    this.emitProgress(
      {
        phase: 'error',
        downloadedBytes: 0,
        percent: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        canResume: false,
        canRetryBoot: false,
        errorCode: 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED',
        error: fullError,
        message:
          existingCages > 0 && !this.options.forceOnboarding
            ? `检测到本地旧版引擎（${cleanDetail}），您原有的 ${existingCages} 个笼子、Cookie 与代理配置均已完整保留；点击下方按钮升级至 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}+ 后将自动返回工作台`
            : `检测到旧版引擎不支持持久化数据盘保护（${cleanDetail}），已阻断写入临时盘，请点击下方按钮一键升级引擎至 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}+`
      },
      true
    );
    return this.emitStateSnapshot();
  }

  public recordInitialBootFailure(err: unknown): OnboardingStateSnapshot {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.includes('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT')) {
      const cleanDetail = rawMsg.replace(
        /^.*ENGINE_MANIFEST_NONCANONICAL_ARTIFACT:\s*/,
        ''
      );
      const fullError = `ENGINE_MANIFEST_NONCANONICAL_ARTIFACT: ${cleanDetail}`;
      this.engineFilesVerified = false;
      this.engineInstalled = false;
      this.engineReady = false;
      this.activeEngineDir = null;
      this.engineSource = 'none';
      this.onboardingRequired = true;
      this.onboardingActive = true;
      this.onboardingCompleted = false;
      if (!this.options.forceOnboarding && this.resolveExistingCageCount() > 0) {
        this.legacyEngineUpgradePending = true;
      }
      this.persistState();
      this.emitProgress(
        {
          phase: 'error',
          downloadedBytes: 0,
          percent: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          canResume: false,
          canRetryBoot: false,
          errorCode: 'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT',
          error: fullError,
          message: `检测到非法引擎清单组件文件名（${cleanDetail}），已在无盘预检与挂载用户数据盘前直接拒绝`
        },
        true
      );
      return this.emitStateSnapshot();
    }
    if (rawMsg.includes('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED')) {
      return this.recordIncompatibleDataDiskEngine(rawMsg);
    }
    if (rawMsg.includes('ENGINE_VERSION_MISMATCH')) {
      const cleanDetail = rawMsg.replace(/^ENGINE_VERSION_MISMATCH:\s*/, '');
      const fullError = `ENGINE_VERSION_MISMATCH: ${cleanDetail}`;
      this.engineFilesVerified = false;
      this.engineInstalled = false;
      this.engineReady = false;
      this.activeEngineDir = null;
      this.engineSource = 'none';
      this.onboardingRequired = true;
      this.onboardingActive = true;
      this.onboardingCompleted = false;
      if (!this.options.forceOnboarding && this.resolveExistingCageCount() > 0) {
        this.legacyEngineUpgradePending = true;
      }
      this.persistState();
      this.emitProgress(
        {
          phase: 'error',
          downloadedBytes: 0,
          percent: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          canResume: false,
          canRetryBoot: false,
          errorCode: 'ENGINE_VERSION_MISMATCH',
          error: fullError,
          message: `检测到引擎镜像固化版本与清单不一致（${cleanDetail}），已在挂载用户数据盘前拦截，请重新部署或升级引擎`
        },
        true
      );
      return this.emitStateSnapshot();
    }
    const isDataDiskMountFault = rawMsg.includes('DATA_DISK_NOT_MOUNTED');
    this.engineFilesVerified = true;
    this.engineInstalled = false;
    this.engineReady = false;
    this.emitProgress(
      {
        phase: 'error',
        percent: 100,
        speedBytesPerSec: 0,
        etaSeconds: null,
        canResume: false,
        canRetryBoot: true,
        errorCode: isDataDiskMountFault ? 'DATA_DISK_NOT_MOUNTED' : 'ENGINE_BOOT_FAILED',
        error: rawMsg,
        message: isDataDiskMountFault
          ? `持久化用户数据盘 (/dev/vdb) 损坏或挂载故障（${rawMsg.replace(
              /^DATA_DISK_NOT_MOUNTED:\s*/,
              ''
            )}），已阻断静默降级至临时盘；请排查数据盘状态后重试启动`
          : `引擎镜像文件已校验通过，但启动虚拟化底座失败（${rawMsg}），请点击重试启动（无需重复下载）`
      },
      true
    );
    return this.emitStateSnapshot();
  }

  private async invokeEngineReadyToBoot(params: {
    engineDir: string;
    manifest: EngineManifestSummary;
    source: EngineResolutionSource;
    requireFreshColdBoot?: boolean;
  }): Promise<void> {
    if (this.bootOverrideForTesting) {
      await this.bootOverrideForTesting(params);
      return;
    }
    if (this.options.onEngineReadyToBoot) {
      await this.options.onEngineReadyToBoot(params);
    }
  }

  private async invokeStopEngineBeforeRollback(): Promise<void> {
    if (this.stopBeforeRollbackOverrideForTesting) {
      await this.stopBeforeRollbackOverrideForTesting();
      return;
    }
    if (this.options.onStopEngineBeforeRollback) {
      await this.options.onStopEngineBeforeRollback();
    }
  }

  public async recheckEnvironment(): Promise<OnboardingEnvironmentCheck> {
    return this.runEnvironmentCheck({ emitState: true });
  }

  /**
   * Executes beginner-friendly zero-jargon hardware & zero-dependency readiness checks:
   * 1. Apple Silicon (`arm64`)
   * 2. macOS 14.0 Sonoma+ (`Darwin >= 23`)
   * 3. Built-in signed `gulugulu-engine-host` with `com.apple.security.virtualization` (zero Docker / Xcode / CLI needed)
   * 4. Available disk space (`>= 3.0 GB` recommended)
   */
  public async runEnvironmentCheck(options?: {
    emitState?: boolean;
  }): Promise<OnboardingEnvironmentCheck> {
    const arch = process.arch;
    const isAppleSilicon = arch === 'arm64';
    const rawCpuModel = os.cpus()[0]?.model?.trim() || 'Apple Silicon';
    const cpuModel = rawCpuModel.replace(/\s+/g, ' ');

    const darwinRelease = os.release();
    const darwinMajor = Number(darwinRelease.split('.')[0]) || 0;
    const isMacosSupported = process.platform === 'darwin' && darwinMajor >= 23;

    let macosVersion = mapDarwinMajorToFriendlyMacos(darwinMajor);
    if (fs.existsSync('/usr/bin/sw_vers')) {
      try {
        const { stdout } = await execFileAsync(
          '/usr/bin/sw_vers',
          ['-productVersion'],
          {
            env: { PATH: '/usr/bin:/bin' },
            timeout: 3000
          }
        );
        const ver = stdout.trim();
        if (ver) {
          macosVersion = `macOS ${ver}`;
        }
      } catch {
        // Fallback to Darwin major mapping
      }
    }

    const binPath = this.options.engineHostBinaryPath;
    let engineHostExists = false;
    let hasVirtualizationEntitlement = false;
    if (binPath && fs.existsSync(binPath)) {
      try {
        fs.accessSync(binPath, fs.constants.X_OK);
        engineHostExists = true;
      } catch {
        engineHostExists = false;
      }
    }

    if (engineHostExists && fs.existsSync('/usr/bin/codesign')) {
      try {
        await execFileAsync('/usr/bin/codesign', ['--verify', '--strict', binPath], {
          env: { PATH: '/usr/bin:/bin' },
          timeout: 5000
        });
        const { stdout, stderr } = await execFileAsync(
          '/usr/bin/codesign',
          ['-d', '--entitlements', '-', '--xml', binPath],
          {
            env: { PATH: '/usr/bin:/bin' },
            timeout: 5000
          }
        );
        const xml = `${stdout}\n${stderr}`;
        hasVirtualizationEntitlement = xml.includes(
          'com.apple.security.virtualization'
        );
      } catch {
        hasVirtualizationEntitlement = false;
      }
    }

    let diskProbeDir = this.options.userDataDir;
    while (diskProbeDir && !fs.existsSync(diskProbeDir)) {
      const parent = path.dirname(diskProbeDir);
      if (parent === diskProbeDir) {
        diskProbeDir = '/';
        break;
      }
      diskProbeDir = parent;
    }

    let availableDiskBytes = 0;
    if (this.diskSpaceProbeOverride) {
      try {
        availableDiskBytes = Math.max(
          0,
          Number(this.diskSpaceProbeOverride(diskProbeDir || '/')) || 0
        );
      } catch {
        availableDiskBytes = 0;
      }
    } else {
      try {
        const stfs = fs.statfsSync(diskProbeDir || '/');
        availableDiskBytes = Number(stfs.bavail) * Number(stfs.bsize);
      } catch {
        availableDiskBytes = 0;
      }
    }
    const availableDiskGB = Number(
      (availableDiskBytes / (1024 * 1024 * 1024)).toFixed(1)
    );
    const recommendedDiskGB = Number(
      (RECOMMENDED_FREE_DISK_BYTES / (1024 * 1024 * 1024)).toFixed(1)
    );
    const hasEnoughDiskSpace = availableDiskBytes >= RECOMMENDED_FREE_DISK_BYTES;

    const items: OnboardingHardwareCheckItem[] = [
      {
        id: 'apple-silicon',
        ok: isAppleSilicon,
        title: 'Apple 芯片加速',
        summary: isAppleSilicon
          ? `已检测到 ${cpuModel}（原生支持 120fps 画面与超省内存隔离）`
          : `当前芯片架构 (${arch}) 不受支持，仅支持 Apple Silicon (M1/M2/M3/M4+)`,
        detail: `${cpuModel} · ${arch}`
      },
      {
        id: 'macos-version',
        ok: isMacosSupported,
        title: 'macOS 系统版本',
        summary: isMacosSupported
          ? `${macosVersion}（满足 macOS 14.0 Sonoma 及以上系统要求）`
          : `当前系统 (${macosVersion}) 版本过低，请升级至 macOS 14.0 Sonoma 或更高版本`,
        detail: `${macosVersion} (Darwin ${darwinRelease})`
      },
      {
        id: 'builtin-virtualization',
        ok: engineHostExists && hasVirtualizationEntitlement,
        title: '内置苹果原生虚拟化底座',
        summary:
          engineHostExists && hasVirtualizationEntitlement
            ? '已内置苹果原生虚拟化引擎，无需安装 Docker、Xcode 或任何命令行工具'
            : !engineHostExists
              ? '未找到内置虚拟化组件 gulugulu-engine-host'
              : '内置虚拟化组件缺少 Apple Virtualization 权限签名',
        detail:
          engineHostExists && hasVirtualizationEntitlement
            ? 'Apple Virtualization.framework 原生签名就绪'
            : binPath
      },
      {
        id: 'disk-space',
        ok: hasEnoughDiskSpace,
        title: '磁盘可用空间',
        summary: hasEnoughDiskSpace
          ? `剩余可用 ${availableDiskGB.toFixed(1)} GB（引擎完整部署仅需约 2.3 GB，建议 ≥ ${recommendedDiskGB.toFixed(0)} GB）`
          : `磁盘剩余空间仅 ${availableDiskGB.toFixed(1)} GB，建议至少预留 ${recommendedDiskGB.toFixed(0)} GB 可用空间`,
        detail: `${availableDiskGB.toFixed(1)} GB 可用`
      }
    ];

    const allPassed = items.every((item) => item.ok);
    const result: OnboardingEnvironmentCheck = {
      allPassed,
      arch,
      cpuModel,
      isAppleSilicon,
      darwinRelease,
      darwinMajor,
      macosVersion,
      isMacosSupported,
      engineHostBinaryPath: binPath,
      engineHostExists,
      hasVirtualizationEntitlement,
      targetDiskPath: diskProbeDir,
      availableDiskBytes,
      availableDiskGB,
      recommendedDiskBytes: RECOMMENDED_FREE_DISK_BYTES,
      recommendedDiskGB,
      hasEnoughDiskSpace,
      items,
      checkedAt: new Date().toISOString()
    };
    this.environmentCheck = result;
    if (
      result.allPassed &&
      this.progress.phase === 'error' &&
      this.progress.errorCode === 'ENV_CHECK_FAILED'
    ) {
      const existingPartBytes = this.detectAnyExistingPartBytes();
      this.progress = {
        ...this.progress,
        phase: existingPartBytes > 0 ? 'paused' : 'idle',
        canResume: existingPartBytes > 0,
        canRetryBoot: Boolean(this.engineFilesVerified && !this.engineReady),
        error: null,
        errorCode: null,
        message:
          this.engineFilesVerified && !this.engineReady
            ? '环境自检已通过，本地引擎文件已校验，点击「重试启动虚拟化引擎」即可继续'
            : existingPartBytes > 0
              ? '环境自检已通过，点击「继续下载」即可断点续传'
              : '运行环境与磁盘空间自检通过，现在可以一键部署内置 AI 隔离引擎',
        updatedAt: new Date().toISOString()
      };
      this.options.onProgress?.({ ...this.progress });
    }
    if (options?.emitState) {
      this.emitStateSnapshot();
    }
    return result;
  }

  public isOnboardingActive(): boolean {
    return this.onboardingActive;
  }

  public isEngineInstalled(): boolean {
    return this.engineInstalled;
  }

  public getActiveEngineDir(): string | null {
    return this.activeEngineDir;
  }

  public markOnboardingCompleted(): OnboardingStateSnapshot {
    this.legacyEngineUpgradePending = false;
    this.onboardingCompleted = true;
    this.onboardingActive = false;
    this.onboardingRequired = false;
    this.completedAt = new Date().toISOString();
    this.persistState();
    return this.emitStateSnapshot();
  }

  public getStateSnapshot(): OnboardingStateSnapshot {
    const env =
      this.environmentCheck ??
      ({
        allPassed: false,
        arch: process.arch,
        cpuModel: 'Apple Silicon',
        isAppleSilicon: process.arch === 'arm64',
        darwinRelease: os.release(),
        darwinMajor: Number(os.release().split('.')[0]) || 0,
        macosVersion: 'macOS',
        isMacosSupported: true,
        engineHostBinaryPath: this.options.engineHostBinaryPath,
        engineHostExists: false,
        hasVirtualizationEntitlement: false,
        targetDiskPath: this.options.userDataDir,
        availableDiskBytes: 0,
        availableDiskGB: 0,
        recommendedDiskBytes: RECOMMENDED_FREE_DISK_BYTES,
        recommendedDiskGB: 3,
        hasEnoughDiskSpace: false,
        items: [],
        checkedAt: new Date().toISOString()
      } satisfies OnboardingEnvironmentCheck);

    let effectiveUrl = DEFAULT_ENGINE_MANIFEST_URL;
    try {
      effectiveUrl = this.getEffectiveManifestUrl();
    } catch {
      effectiveUrl = this.customManifestUrl || DEFAULT_ENGINE_MANIFEST_URL;
    }

    const existingCageCount = this.resolveExistingCageCount();
    return {
      onboardingRequired: this.onboardingRequired,
      onboardingActive: this.onboardingActive,
      onboardingCompleted: this.onboardingCompleted,
      completedAt: this.completedAt,
      simulateFreshInstall: Boolean(this.options.simulateFreshInstall),
      existingCageCount,
      legacyEngineUpgrade:
        !this.options.forceOnboarding &&
        existingCageCount > 0 &&
        this.legacyEngineUpgradePending,
      engineInstalled: this.engineInstalled,
      engineFilesVerified: this.engineFilesVerified,
      engineReady: this.engineReady,
      engineSource: this.engineSource,
      activeEngineDir: this.activeEngineDir,
      userDataEngineDir: this.userDataEngineDir,
      stagingDir: this.stagingDir,
      defaultManifestUrl: this.getDefaultManifestUrl(),
      effectiveManifestUrl: effectiveUrl,
      customManifestUrl: this.customManifestUrl,
      installedManifest: this.installedManifest,
      environmentCheck: env,
      progress: { ...this.progress }
    };
  }

  private emitProgress(
    patch: Partial<OnboardingProgressPayload>,
    forceEmit = false
  ): void {
    const nowMs = Date.now();
    const phaseChanged = patch.phase !== undefined && patch.phase !== this.progress.phase;
    this.progress = {
      ...this.progress,
      ...patch,
      updatedAt: new Date(nowMs).toISOString()
    };

    if (forceEmit || phaseChanged || nowMs - this.lastProgressEmitMs >= PROGRESS_THROTTLE_MS) {
      this.lastProgressEmitMs = nowMs;
      this.options.onProgress?.({ ...this.progress });
      this.transientProgressObserver?.({ ...this.progress });
      if (forceEmit || phaseChanged) {
        this.options.onStateChanged?.(this.getStateSnapshot());
      }
    }
  }

  private emitStateSnapshot(): OnboardingStateSnapshot {
    const snap = this.getStateSnapshot();
    this.options.onStateChanged?.(snap);
    return snap;
  }

  public async pauseDownload(): Promise<OnboardingStateSnapshot> {
    if (this.activeAbortController && this.progress.phase === 'downloading') {
      this.pendingAbortReason = 'pause';
      this.activeAbortController.abort();
      if (this.activeTaskPromise) {
        await this.activeTaskPromise.catch(() => {});
      }
    }
    return this.getStateSnapshot();
  }

  private isAbortOrCancelRequested(signal?: AbortSignal): boolean {
    return Boolean(
      signal?.aborted ||
        this.pendingAbortReason === 'cancel' ||
        this.pendingAbortReason === 'pause'
    );
  }

  public async cancelDownload(): Promise<OnboardingStateSnapshot> {
    if (this.commitInProgress) {
      if (this.activeTaskPromise) {
        await this.activeTaskPromise.catch(() => {});
      }
      return this.getStateSnapshot();
    }

    if (this.activeAbortController && this.activeTaskPromise) {
      this.pendingAbortReason = 'cancel';
      this.activeAbortController.abort();
      await this.activeTaskPromise.catch(() => {});
      this.cleanupStagingDirectory();
      return this.getStateSnapshot();
    }

    this.cleanupStagingDirectory();
    this.emitProgress(
      {
        phase: 'idle',
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        resumedFromBytes: 0,
        canResume: false,
        canRetryBoot: Boolean(this.engineFilesVerified && !this.engineReady),
        usedHttpRange206: false,
        httpStatusCode: null,
        message: '已取消下载并清理暂存文件',
        error: null,
        errorCode: null
      },
      true
    );
    return this.getStateSnapshot();
  }

  private cleanupStagingDirectory(): void {
    try {
      if (fs.existsSync(this.stagingDir)) {
        fs.rmSync(this.stagingDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup race
    }
  }

  private cleanupPartFiles(partPath: string, partMetaPath: string): void {
    for (const candidate of [partPath, partMetaPath, `${partPath}.meta.json`]) {
      if (!candidate) {
        continue;
      }
      try {
        fs.rmSync(candidate, { force: true });
      } catch {
        // Ignore
      }
    }
  }

  public getInstalledManifestSummary(): EngineManifestSummary | null {
    try {
      const userManifestPath = path.join(this.userDataEngineDir, 'manifest.json');
      if (fs.existsSync(userManifestPath) && fs.lstatSync(userManifestPath).isFile()) {
        const parsed = parseEngineManifest(fs.readFileSync(userManifestPath, 'utf8'));
        this.installedManifest = parsed;
        return parsed;
      }
    } catch {
      // Fall back to in-memory resolved manifest
    }
    return this.installedManifest;
  }

  public async installEngineUpdateFromManifestUrl(
    manifestUrl: string,
    options?: {
      onProgress?: (progress: OnboardingProgressPayload) => void;
      signal?: AbortSignal;
    }
  ): Promise<OnboardingStateSnapshot> {
    if (this.activeTaskPromise) {
      return this.activeTaskPromise;
    }
    const normalizedUrl = normalizeManifestEndpointUrl(manifestUrl);
    this.transientProgressObserver = options?.onProgress ?? null;
    const task = this.runDownloadAndInstallPipeline(normalizedUrl, options?.signal);
    this.activeTaskPromise = task;
    try {
      return await task;
    } finally {
      if (this.activeTaskPromise === task) {
        this.activeTaskPromise = null;
      }
      this.transientProgressObserver = null;
    }
  }

  public async retryBootVerifiedEngine(): Promise<OnboardingStateSnapshot> {
    if (this.activeTaskPromise) {
      return this.activeTaskPromise;
    }
    const task = this.runRetryBootVerifiedEngine();
    this.activeTaskPromise = task;
    try {
      return await task;
    } finally {
      if (this.activeTaskPromise === task) {
        this.activeTaskPromise = null;
      }
    }
  }

  private async runRetryBootVerifiedEngine(): Promise<OnboardingStateSnapshot> {
    const env = await this.runEnvironmentCheck({ emitState: true });
    if (!env.allPassed) {
      const failed = env.items.find((i) => !i.ok);
      this.emitProgress(
        {
          phase: 'error',
          canResume: false,
          canRetryBoot: true,
          errorCode: 'ENV_CHECK_FAILED',
          error: failed?.summary || '系统环境自检未通过',
          message: failed?.summary || '系统环境自检未通过'
        },
        true
      );
      return this.getStateSnapshot();
    }

    const targetDir = this.activeEngineDir ?? this.userDataEngineDir;
    const verify = await verifyEngineDirectoryIntegrity(targetDir);
    if (!verify.ok || !verify.manifest) {
      if (verify.error?.startsWith('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT:')) {
        return this.recordInitialBootFailure(verify.error);
      }
      this.engineFilesVerified = false;
      this.engineInstalled = false;
      this.engineReady = false;
      const errMsg = `本地引擎镜像不完整（${verify.error ?? '校验失败'}），请重新下载部署`;
      this.emitProgress(
        {
          phase: 'error',
          percent: 0,
          downloadedBytes: 0,
          canResume: false,
          canRetryBoot: false,
          errorCode: 'ARTIFACT_SHA256_MISMATCH',
          error: errMsg,
          message: errMsg
        },
        true
      );
      return this.getStateSnapshot();
    }

    const manifest = verify.manifest;
    if (!isEnginePersistentDataDiskVersionSupported(manifest.imageVersion)) {
      return this.recordIncompatibleDataDiskEngine(
        `本地引擎版本 (${formatManifestVersionLabel(
          manifest.imageVersion
        )}) 低于最低持久化数据盘安全要求 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}`
      );
    }
    const source: EngineResolutionSource =
      this.engineSource !== 'none' ? this.engineSource : 'userdata-engine';
    this.engineFilesVerified = true;
    this.commitInProgress = true;
    this.engineUpgradeInProgress = true;
    try {
      this.emitProgress(
        {
          phase: 'files-verified',
          downloadedBytes: manifest.archive.sizeBytes,
          totalBytes: manifest.archive.sizeBytes,
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          canResume: false,
          canRetryBoot: false,
          imageVersion: manifest.imageVersion,
          archiveFilename: manifest.archive.filename,
          message: '本地引擎镜像文件已通过完整性核验，准备启动虚拟化底座…',
          error: null,
          errorCode: null
        },
        true
      );

      this.emitProgress(
        {
          phase: 'starting-engine',
          downloadedBytes: manifest.archive.sizeBytes,
          totalBytes: manifest.archive.sizeBytes,
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          canResume: false,
          canRetryBoot: false,
          imageVersion: manifest.imageVersion,
          archiveFilename: manifest.archive.filename,
          message: '引擎启动中：正在拉起内置无头虚拟化底座（免重复下载）…',
          error: null,
          errorCode: null
        },
        true
      );

      await this.invokeEngineReadyToBoot({
        engineDir: targetDir,
        manifest,
        source
      });

      this.engineFilesVerified = true;
      this.engineInstalled = true;
      this.engineReady = true;
      this.activeEngineDir = targetDir;
      this.engineSource = source;
      this.installedManifest = manifest;
      this.persistState();

      this.emitProgress(
        {
          phase: 'ready',
          downloadedBytes: manifest.archive.sizeBytes,
          totalBytes: manifest.archive.sizeBytes,
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          canResume: false,
          canRetryBoot: false,
          imageVersion: manifest.imageVersion,
          archiveFilename: manifest.archive.filename,
          message: this.isLegacyEngineUpgradeActive()
            ? '安全持久化隔离引擎已升级就绪！正在恢复原有笼子并自动返回工作台…'
            : '内置 AI 隔离引擎已就绪！现在可以创建你的第一个锁区 Google 笼子。',
          error: null,
          errorCode: null
        },
        true
      );
      return this.getStateSnapshot();
    } catch (bootErr) {
      const bootMsg = bootErr instanceof Error ? bootErr.message : String(bootErr);
      if (
        bootMsg.includes('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT') ||
        bootMsg.includes('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED') ||
        bootMsg.includes('ENGINE_VERSION_MISMATCH')
      ) {
        return this.recordInitialBootFailure(bootErr);
      }
      const isDataDiskMountFault = bootMsg.includes('DATA_DISK_NOT_MOUNTED');
      this.engineFilesVerified = true;
      this.engineInstalled = false;
      this.engineReady = false;
      this.activeEngineDir = targetDir;
      this.installedManifest = manifest;
      this.emitProgress(
        {
          phase: 'error',
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: null,
          canResume: false,
          canRetryBoot: true,
          imageVersion: manifest.imageVersion,
          archiveFilename: manifest.archive.filename,
          errorCode: isDataDiskMountFault ? 'DATA_DISK_NOT_MOUNTED' : 'ENGINE_BOOT_FAILED',
          error: bootMsg,
          message: isDataDiskMountFault
            ? `持久化用户数据盘 (/dev/vdb) 损坏或挂载故障（${bootMsg.replace(
                /^DATA_DISK_NOT_MOUNTED:\s*/,
                ''
              )}），已阻断静默降级至临时盘；请排查数据盘状态后重试启动`
            : `引擎文件已通过 SHA-256 校验，但启动虚拟化底座失败（${bootMsg}），请点击重试启动（无需重复下载）`
        },
        true
      );
      return this.getStateSnapshot();
    } finally {
      this.commitInProgress = false;
      this.engineUpgradeInProgress = false;
    }
  }

  public async startDownload(
    input?: OnboardingStartDownloadInput
  ): Promise<OnboardingStateSnapshot> {
    if (this.activeTaskPromise) {
      return this.activeTaskPromise;
    }

    if (
      !input?.manifestUrl &&
      this.engineFilesVerified &&
      !this.engineReady &&
      this.progress.errorCode === 'ENGINE_BOOT_FAILED' &&
      fs.existsSync(path.join(this.userDataEngineDir, 'manifest.json'))
    ) {
      return this.retryBootVerifiedEngine();
    }

    if (input?.manifestUrl !== undefined) {
      this.setCustomManifestUrl(input.manifestUrl);
    }

    const task = this.runDownloadAndInstallPipeline();
    this.activeTaskPromise = task;
    try {
      return await task;
    } finally {
      if (this.activeTaskPromise === task) {
        this.activeTaskPromise = null;
      }
    }
  }

  private async runDownloadAndInstallPipeline(
    explicitManifestUrl?: string,
    externalSignal?: AbortSignal
  ): Promise<OnboardingStateSnapshot> {
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.pendingAbortReason = (externalSignal?.aborted ? 'cancel' : null) as
      | 'pause'
      | 'cancel'
      | null;
    this.engineUpgradeInProgress = true;

    let detachExternalAbort: (() => void) | null = null;
    if (externalSignal) {
      if (externalSignal.aborted) {
        abortController.abort();
      } else {
        const onExtAbort = () => {
          if (!this.pendingAbortReason) {
            this.pendingAbortReason = 'cancel';
          }
          abortController.abort();
        };
        externalSignal.addEventListener('abort', onExtAbort, { once: true });
        detachExternalAbort = () => {
          externalSignal.removeEventListener('abort', onExtAbort);
        };
      }
    }

    let partPath = '';
    let partMetaPath = '';
    let expectedArchiveBytes = 0;
    let archiveDownloadCompleted = false;

    try {
      if (this.isAbortOrCancelRequested(abortController.signal)) {
        throw new Error('ABORTED');
      }
      this.emitProgress(
        {
          phase: 'checking',
          speedBytesPerSec: 0,
          etaSeconds: null,
          canRetryBoot: false,
          error: null,
          errorCode: null,
          message: '正在检查本机运行环境与可用磁盘空间…'
        },
        true
      );

      const env = await this.runEnvironmentCheck({ emitState: true });
      if (!env.allPassed) {
        const failed = env.items.find((i) => !i.ok);
        this.emitProgress(
          {
            phase: 'error',
            canResume: false,
            canRetryBoot: false,
            errorCode: 'ENV_CHECK_FAILED',
            error: failed?.summary || '系统环境自检未通过',
            message: failed?.summary || '系统环境自检未通过'
          },
          true
        );
        return this.getStateSnapshot();
      }

      const requestedManifestUrl = explicitManifestUrl
        ? normalizeManifestEndpointUrl(explicitManifestUrl)
        : this.getEffectiveManifestUrl();
      this.emitProgress(
        {
          phase: 'fetching-manifest',
          manifestUrl: requestedManifestUrl,
          speedBytesPerSec: 0,
          etaSeconds: null,
          canRetryBoot: false,
          error: null,
          errorCode: null,
          message: '正在获取引擎版本与安全校验清单 (manifest.json)…'
        },
        true
      );

      const { bodyText } = await fetchJsonWithRedirects(
        requestedManifestUrl,
        abortController.signal
      );
      const rawManifestObj = JSON.parse(bodyText) as Record<string, unknown>;
      const manifest = parseEngineManifest(rawManifestObj);
      if (!isEnginePersistentDataDiskVersionSupported(manifest.imageVersion)) {
        throw new Error(
          `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 目标引擎清单版本 (${formatManifestVersionLabel(
            manifest.imageVersion
          )}) 低于 /dev/vdb 持久化数据盘安全准入要求，请升级至 v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}+`
        );
      }
      expectedArchiveBytes = manifest.archive.sizeBytes;
      const archiveUrl = resolveArchiveUrlFromManifest(manifest, requestedManifestUrl);

      fs.mkdirSync(this.stagingDir, { recursive: true, mode: 0o700 });
      partPath = path.join(this.stagingDir, `${manifest.archive.filename}.part`);
      partMetaPath = `${partPath}.json`;

      await this.downloadArchiveWithRangeSupport({
        manifest,
        manifestUrl: requestedManifestUrl,
        archiveUrl,
        partPath,
        partMetaPath,
        signal: abortController.signal
      });
      archiveDownloadCompleted = true;

      if (this.isAbortOrCancelRequested(abortController.signal)) {
        throw new Error('ABORTED');
      }

      // Strictly stream-verify archive SHA-256 & byte size BEFORE any decompression!
      this.emitProgress(
        {
          phase: 'verifying-archive',
          downloadedBytes: manifest.archive.sizeBytes,
          totalBytes: manifest.archive.sizeBytes,
          percent: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          canResume: false,
          canRetryBoot: false,
          message: '下载完成，正在执行安装包 SHA-256 防篡改完整性校验…',
          error: null,
          errorCode: null
        },
        true
      );

      const archiveDigest = await computeStreamingSha256(partPath, {
        shouldAbort: () => this.isAbortOrCancelRequested(abortController.signal),
        onChunkBytes: (_len, cumulative) => {
          const pct = Math.min(
            100,
            Math.round((cumulative / Math.max(1, manifest.archive.sizeBytes)) * 100)
          );
          this.emitProgress({
            phase: 'verifying-archive',
            percent: pct,
            message: `正在校验引擎安装包完整性 (${pct}%)…`
          });
        }
      });

      if (this.isAbortOrCancelRequested(abortController.signal)) {
        throw new Error('ABORTED');
      }

      if (
        archiveDigest.sizeBytes !== manifest.archive.sizeBytes ||
        archiveDigest.sha256 !== manifest.archive.sha256.toLowerCase()
      ) {
        // Tampered / corrupted archive: IMMEDIATELY wipe damaged .part + metadata and block extraction!
        this.cleanupPartFiles(partPath, partMetaPath);
        this.cleanupStagingDirectory();
        const mismatchMsg = `安装包安全校验未通过（SHA-256 不匹配：期望 ${manifest.archive.sha256.slice(0, 12)}…，实际 ${archiveDigest.sha256.slice(0, 12)}…）。已自动清理损坏缓存，请点击重试。`;
        this.emitProgress(
          {
            phase: 'error',
            downloadedBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            resumedFromBytes: 0,
            canResume: false,
            canRetryBoot: false,
            errorCode: 'ARCHIVE_SHA256_MISMATCH',
            error: `ARCHIVE_SHA256_MISMATCH: ${mismatchMsg}`,
            message: mismatchMsg
          },
          true
        );
        return this.getStateSnapshot();
      }

      // Extract & verify 3 bootable artifacts, atomically swap into <userData>/engine, and boot daemon!
      await this.extractVerifyAndActivateEngine({
        archivePath: partPath,
        manifest,
        rawManifestObj,
        source: 'download',
        signal: abortController.signal
      });

      return this.getStateSnapshot();
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const existingBytes =
        partPath && fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;

      const abortReason = this.pendingAbortReason as 'pause' | 'cancel' | null;
      if (abortReason === 'pause' && !archiveDownloadCompleted) {
        const total = expectedArchiveBytes || this.progress.totalBytes;
        const pct =
          total > 0 ? Math.min(99, Math.round((existingBytes / total) * 100)) : 0;
        this.emitProgress(
          {
            phase: 'paused',
            downloadedBytes: existingBytes,
            percent: pct,
            speedBytesPerSec: 0,
            etaSeconds: null,
            canResume: existingBytes > 0,
            canRetryBoot: false,
            message: '下载已暂停，已保留当前进度，随时点击「继续下载」可断点续传',
            error: null,
            errorCode: null
          },
          true
        );
        return this.getStateSnapshot();
      }

      if (this.pendingAbortReason === 'cancel' || rawMsg === 'ABORTED') {
        if (partPath || partMetaPath) {
          this.cleanupPartFiles(partPath, partMetaPath);
        }
        this.cleanupStagingDirectory();
        this.emitProgress(
          {
            phase: 'idle',
            downloadedBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            resumedFromBytes: 0,
            canResume: false,
            canRetryBoot: Boolean(this.engineFilesVerified && !this.engineReady),
            message: '已取消下载并清理暂存文件',
            error: null,
            errorCode: null
          },
          true
        );
        return this.getStateSnapshot();
      }

      if (
        rawMsg.startsWith('ENGINE_BOOT_FAILED_ROLLED_BACK:') ||
        rawMsg.startsWith('ENGINE_BOOT_FAILED_ROLLBACK_ERROR:') ||
        rawMsg.startsWith('ENGINE_ROLLBACK_ABORTED_STOP_FAILED:')
      ) {
        if (partPath || partMetaPath) {
          this.cleanupPartFiles(partPath, partMetaPath);
        }
        this.cleanupStagingDirectory();
        const code = rawMsg.split(':', 1)[0];
        const cleanMsg = rawMsg.replace(/^[A-Z0-9_]+:\s*/, '');
        this.emitProgress(
          {
            phase: 'error',
            downloadedBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            resumedFromBytes: 0,
            canResume: false,
            canRetryBoot: false,
            imageVersion: this.installedManifest?.imageVersion ?? null,
            errorCode: code,
            error: rawMsg,
            message: cleanMsg
          },
          true
        );
        return this.getStateSnapshot();
      }

      if (rawMsg.startsWith('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT:')) {
        if (partPath || partMetaPath) {
          this.cleanupPartFiles(partPath, partMetaPath);
        }
        this.cleanupStagingDirectory();
        const cleanMsg = rawMsg.replace(
          /^ENGINE_MANIFEST_NONCANONICAL_ARTIFACT:\s*/,
          ''
        );
        this.emitProgress(
          {
            phase: 'error',
            downloadedBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            resumedFromBytes: 0,
            canResume: false,
            canRetryBoot: false,
            errorCode: 'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT',
            error: rawMsg,
            message: cleanMsg
          },
          true
        );
        return this.getStateSnapshot();
      }

      if (rawMsg.startsWith('ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED:')) {
        if (partPath || partMetaPath) {
          this.cleanupPartFiles(partPath, partMetaPath);
        }
        this.cleanupStagingDirectory();
        const cleanMsg = rawMsg.replace(
          /^ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED:\s*/,
          ''
        );
        this.emitProgress(
          {
            phase: 'error',
            downloadedBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            resumedFromBytes: 0,
            canResume: false,
            canRetryBoot: false,
            errorCode: 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED',
            error: rawMsg,
            message: cleanMsg
          },
          true
        );
        return this.getStateSnapshot();
      }

      if (rawMsg.startsWith('ENGINE_BOOT_FAILED:')) {
        if (partPath || partMetaPath) {
          this.cleanupPartFiles(partPath, partMetaPath);
        }
        this.cleanupStagingDirectory();
        const cleanMsg = rawMsg.replace(/^ENGINE_BOOT_FAILED:\s*/, '');
        this.emitProgress(
          {
            phase: 'error',
            percent: 100,
            speedBytesPerSec: 0,
            etaSeconds: null,
            resumedFromBytes: 0,
            canResume: false,
            canRetryBoot: true,
            errorCode: 'ENGINE_BOOT_FAILED',
            error: rawMsg,
            message: `${cleanMsg}（文件已校验通过，点击「重试启动虚拟化引擎」即可，无需重复下载）`
          },
          true
        );
        return this.getStateSnapshot();
      }

      const isVerificationOrArchiveCorruption =
        rawMsg.startsWith('ARTIFACT_SHA256_MISMATCH') ||
        rawMsg.startsWith('ARCHIVE_SHA256_MISMATCH') ||
        rawMsg.startsWith('TAR_SECURITY_VIOLATION') ||
        rawMsg.startsWith('TAR_TRUNCATED') ||
        archiveDownloadCompleted;

      if (isVerificationOrArchiveCorruption) {
        // Hard integrity invariant: NEVER classify SHA-256 / archive corruption as resumable network interruption!
        if (partPath || partMetaPath) {
          this.cleanupPartFiles(partPath, partMetaPath);
        }
        this.cleanupStagingDirectory();
        const explicitCodeMatch = /^([A-Z0-9_]+):\s*/.exec(rawMsg);
        const errorCode = explicitCodeMatch ? explicitCodeMatch[1] : 'EXTRACT_FAILED';
        const cleanMsg = rawMsg.replace(/^[A-Z0-9_]+:\s*/, '');
        this.emitProgress(
          {
            phase: 'error',
            downloadedBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            resumedFromBytes: 0,
            canResume: false,
            canRetryBoot: false,
            errorCode,
            error: rawMsg,
            message: `${cleanMsg}（已自动清理损坏缓存，请点击重新下载）`
          },
          true
        );
        return this.getStateSnapshot();
      }

      const total = expectedArchiveBytes || this.progress.totalBytes;
      const canResume = existingBytes > 0 && (total <= 0 || existingBytes < total);
      if (!canResume && (partPath || partMetaPath)) {
        this.cleanupPartFiles(partPath, partMetaPath);
      }
      const pct =
        canResume && total > 0
          ? Math.min(99, Math.round((existingBytes / total) * 100))
          : 0;
      const friendlyMsg = canResume
        ? `网络连接中断（已安全保留 ${(existingBytes / (1024 * 1024)).toFixed(1)} MB 进度），点击「继续下载」即可断点续传`
        : rawMsg;

      this.emitProgress(
        {
          phase: 'error',
          downloadedBytes: canResume ? existingBytes : 0,
          percent: pct,
          speedBytesPerSec: 0,
          etaSeconds: null,
          canResume,
          canRetryBoot: false,
          errorCode: canResume ? 'NETWORK_INTERRUPTED' : 'DOWNLOAD_FAILED',
          error: rawMsg,
          message: friendlyMsg
        },
        true
      );
      return this.getStateSnapshot();
    } finally {
      detachExternalAbort?.();
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }
      this.pendingAbortReason = null;
      this.engineUpgradeInProgress = false;
    }
  }

  private readPartMetadata(partMetaPath: string): StagingPartMetadata | null {
    try {
      if (!fs.existsSync(partMetaPath)) {
        return null;
      }
      const parsed = JSON.parse(
        fs.readFileSync(partMetaPath, 'utf8')
      ) as Partial<StagingPartMetadata>;
      if (
        typeof parsed.expectedSha256 === 'string' &&
        typeof parsed.totalBytes === 'number' &&
        typeof parsed.url === 'string'
      ) {
        return {
          url: parsed.url,
          manifestUrl: String(parsed.manifestUrl ?? ''),
          expectedSha256: parsed.expectedSha256.toLowerCase(),
          totalBytes: parsed.totalBytes,
          etag: typeof parsed.etag === 'string' ? parsed.etag : null,
          updatedAt: String(parsed.updatedAt ?? '')
        };
      }
    } catch {
      // Ignore corrupt .part.json
    }
    return null;
  }

  private writePartMetadata(partMetaPath: string, meta: StagingPartMetadata): void {
    const tmp = `${partMetaPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
    fs.renameSync(tmp, partMetaPath);
  }

  private async downloadArchiveWithRangeSupport(params: {
    manifest: EngineManifestSummary;
    manifestUrl: string;
    archiveUrl: string;
    partPath: string;
    partMetaPath: string;
    signal: AbortSignal;
    allowRetryWithoutRange?: boolean;
  }): Promise<void> {
    const { manifest, manifestUrl, archiveUrl, partPath, partMetaPath, signal } = params;
    const allowRetryWithoutRange = params.allowRetryWithoutRange ?? true;
    const expectedTotalBytes = manifest.archive.sizeBytes;
    const expectedSha256 = manifest.archive.sha256.toLowerCase();

    let existingBytes = 0;
    const savedMeta = this.readPartMetadata(partMetaPath);
    if (fs.existsSync(partPath)) {
      const st = fs.lstatSync(partPath);
      if (
        st.isFile() &&
        !st.isSymbolicLink() &&
        savedMeta &&
        savedMeta.expectedSha256 === expectedSha256 &&
        savedMeta.totalBytes === expectedTotalBytes &&
        st.size > 0 &&
        st.size <= expectedTotalBytes
      ) {
        existingBytes = st.size;
      } else {
        this.cleanupPartFiles(partPath, partMetaPath);
        existingBytes = 0;
      }
    } else if (savedMeta) {
      this.cleanupPartFiles(partPath, partMetaPath);
    }

    if (existingBytes === expectedTotalBytes && existingBytes > 0) {
      this.emitProgress(
        {
          phase: 'downloading',
          downloadedBytes: expectedTotalBytes,
          totalBytes: expectedTotalBytes,
          percent: 100,
          resumedFromBytes: existingBytes,
          archiveFilename: manifest.archive.filename,
          imageVersion: manifest.imageVersion,
          archiveUrl,
          message: '本地已存在完整下载缓存，即将校验完整性…'
        },
        true
      );
      return;
    }

    const reqHeaders: Record<string, string> = {};
    if (existingBytes > 0) {
      reqHeaders.Range = `bytes=${existingBytes}-`;
    }

    const stream = await openElectronNetStream({
      url: archiveUrl,
      headers: reqHeaders,
      userAgent: ONBOARDING_HTTP_USER_AGENT,
      signal,
      timeoutMs: HTTP_CONNECT_IDLE_TIMEOUT_MS,
      timeoutErrorMessage: `连接下载服务器超时（30s），请检查网络、macOS 系统代理或切换镜像源（URL: ${archiveUrl}）`
    });
    const status = stream.status;

    if (status === 416 && existingBytes > 0 && allowRetryWithoutRange) {
      await stream.cancel();
      this.cleanupPartFiles(partPath, partMetaPath);
      await this.downloadArchiveWithRangeSupport({
        ...params,
        allowRetryWithoutRange: false
      });
      return;
    }

    if (status !== 200 && status !== 206) {
      await stream.cancel();
      throw new Error(
        `引擎包下载失败（${formatHttpStatusLabel(status, stream.statusText)}，URL: ${archiveUrl}）`
      );
    }

    const rawEtagHeader = stream.headers.get('etag');
    const responseEtag =
      typeof rawEtagHeader === 'string' && rawEtagHeader.trim()
        ? rawEtagHeader.trim()
        : null;

    let appendMode = false;
    let resumedFromBytes = 0;
    let usedHttpRange206 = false;

    if (status === 206 && existingBytes > 0) {
      // Verify ETag didn't change on the same URL & Content-Range starts at existingBytes
      const etagChanged =
        Boolean(savedMeta?.etag && responseEtag) &&
        savedMeta!.url === archiveUrl &&
        savedMeta!.etag !== responseEtag;

      let rangeStartValid = true;
      const contentRange = stream.headers.get('content-range');
      if (typeof contentRange === 'string' && contentRange.trim()) {
        const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim());
        if (!match || Number(match[1]) !== existingBytes) {
          rangeStartValid = false;
        }
      }

      if ((etagChanged || !rangeStartValid) && allowRetryWithoutRange) {
        await stream.cancel();
        this.cleanupPartFiles(partPath, partMetaPath);
        await this.downloadArchiveWithRangeSupport({
          ...params,
          allowRetryWithoutRange: false
        });
        return;
      }

      appendMode = true;
      resumedFromBytes = existingBytes;
      usedHttpRange206 = true;
    } else {
      // Server returned 200 OK (fresh start or server doesn't support Range): safely overwrite from 0
      appendMode = false;
      resumedFromBytes = 0;
      existingBytes = 0;
      usedHttpRange206 = false;
    }

    this.writePartMetadata(partMetaPath, {
      url: archiveUrl,
      manifestUrl,
      expectedSha256,
      totalBytes: expectedTotalBytes,
      etag: responseEtag ?? savedMeta?.etag ?? null,
      updatedAt: new Date().toISOString()
    });

    let downloadedBytes = resumedFromBytes;
    const initialPct = Math.min(
      99,
      Math.round((downloadedBytes / Math.max(1, expectedTotalBytes)) * 100)
    );

    this.emitProgress(
      {
        phase: 'downloading',
        downloadedBytes,
        totalBytes: expectedTotalBytes,
        percent: initialPct,
        speedBytesPerSec: 0,
        etaSeconds: null,
        resumedFromBytes,
        canResume: true,
        archiveFilename: manifest.archive.filename,
        imageVersion: manifest.imageVersion,
        manifestUrl,
        archiveUrl,
        httpStatusCode: status,
        usedHttpRange206,
        message:
          resumedFromBytes > 0
            ? `已从 ${(resumedFromBytes / (1024 * 1024)).toFixed(1)} MB 处断点续传 (HTTP 206)…`
            : '正在高速下载内置 AI 隔离引擎包…',
        error: null,
        errorCode: null
      },
      true
    );

    const ws = fs.createWriteStream(partPath, {
      flags: appendMode ? 'a' : 'w',
      mode: 0o600
    });

    const attemptStartMs = Date.now();
    let lastSpeedSampleMs = attemptStartMs;
    let lastSpeedSampleBytes = downloadedBytes;
    let smoothedSpeed = 0;

    const finalTotalBytes = await stream.readBodyToWriteStream({
      ws,
      initialBytes: resumedFromBytes,
      maxTotalBytes: expectedTotalBytes,
      onProgress: (cumulativeBytes) => {
        downloadedBytes = cumulativeBytes;
        const now = Date.now();
        const dtSec = (now - lastSpeedSampleMs) / 1000;
        if (dtSec >= 0.25) {
          const instantSpeed = (downloadedBytes - lastSpeedSampleBytes) / dtSec;
          smoothedSpeed =
            smoothedSpeed > 0
              ? smoothedSpeed * 0.65 + instantSpeed * 0.35
              : instantSpeed;
          lastSpeedSampleMs = now;
          lastSpeedSampleBytes = downloadedBytes;
        } else if (smoothedSpeed === 0 && now > attemptStartMs) {
          smoothedSpeed =
            ((downloadedBytes - resumedFromBytes) * 1000) /
            Math.max(1, now - attemptStartMs);
        }

        const remaining = Math.max(0, expectedTotalBytes - downloadedBytes);
        const etaSeconds =
          smoothedSpeed > 1024 ? Math.max(0, Math.ceil(remaining / smoothedSpeed)) : null;
        const pct = Math.min(
          100,
          Math.round((downloadedBytes / Math.max(1, expectedTotalBytes)) * 100)
        );

        this.emitProgress({
          phase: 'downloading',
          downloadedBytes,
          totalBytes: expectedTotalBytes,
          percent: pct,
          speedBytesPerSec: Math.round(smoothedSpeed),
          etaSeconds,
          resumedFromBytes,
          httpStatusCode: status,
          usedHttpRange206,
          message:
            resumedFromBytes > 0
              ? `断点续传下载中 (${pct}%)…`
              : `正在下载引擎组件包 (${pct}%)…`
        });
      }
    });

    if (finalTotalBytes !== expectedTotalBytes) {
      throw new Error(
        `下载连接提前断开（已接收 ${finalTotalBytes} / ${expectedTotalBytes} 字节，URL: ${archiveUrl}）`
      );
    }
  }

  public async importOfflineEngine(
    input: OnboardingOfflineImportInput
  ): Promise<OnboardingStateSnapshot> {
    if (this.activeTaskPromise) {
      return this.activeTaskPromise;
    }

    const task = this.runOfflineImportPipeline(input);
    this.activeTaskPromise = task;
    try {
      return await task;
    } finally {
      if (this.activeTaskPromise === task) {
        this.activeTaskPromise = null;
      }
    }
  }

  private async runOfflineImportPipeline(
    input: OnboardingOfflineImportInput
  ): Promise<OnboardingStateSnapshot> {
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.pendingAbortReason = null;
    this.engineUpgradeInProgress = true;

    try {
      this.emitProgress(
        {
          phase: 'checking',
          speedBytesPerSec: 0,
          etaSeconds: null,
          error: null,
          errorCode: null,
          message: '正在校验本地环境与离线引擎包…'
        },
        true
      );

      const env = await this.runEnvironmentCheck();
      if (!env.allPassed) {
        const failed = env.items.find((i) => !i.ok);
        throw new Error(failed?.summary || '本机环境自检未通过');
      }

      // Case A: Directory offline import (either extracted engine dir OR folder containing manifest.json + .tar.zst)
      if (input.directoryPath && !input.archivePath) {
        const dirPath = path.resolve(input.directoryPath);
        if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
          throw new Error(`所选离线目录不存在: ${dirPath}`);
        }
        const manifestPath = input.manifestPath
          ? path.resolve(input.manifestPath)
          : path.join(dirPath, 'manifest.json');
        if (!fs.existsSync(manifestPath)) {
          throw new Error(`在目录中未找到 manifest.json 清单文件: ${manifestPath}`);
        }
        const rawManifestObj = JSON.parse(
          fs.readFileSync(manifestPath, 'utf8')
        ) as Record<string, unknown>;
        const manifest = parseEngineManifest(rawManifestObj);
        if (!isEnginePersistentDataDiskVersionSupported(manifest.imageVersion)) {
          throw new Error(
            `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 离线引擎版本 (${formatManifestVersionLabel(
              manifest.imageVersion
            )}) 低于 /dev/vdb 持久化数据盘安全准入要求（要求 ≥ v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}）`
          );
        }

        const hasExtractedArtifacts =
          fs.existsSync(path.join(dirPath, CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz)) &&
          fs.existsSync(path.join(dirPath, CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd)) &&
          fs.existsSync(path.join(dirPath, CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs));
        const candidateArchive = path.join(dirPath, manifest.archive.filename);

        if (!hasExtractedArtifacts && fs.existsSync(candidateArchive)) {
          return await this.importArchiveWithManifest(
            candidateArchive,
            manifest,
            rawManifestObj,
            abortController.signal
          );
        }

        return await this.importExtractedDirectoryWithManifest(
          dirPath,
          manifest,
          rawManifestObj,
          abortController.signal
        );
      }

      // Case B: Archive (.tar.zst) + manifest.json offline import
      if (!input.archivePath) {
        throw new Error('请选择有效的离线引擎压缩包 (.tar.zst) 或引擎目录');
      }
      const archivePath = path.resolve(input.archivePath);
      if (!fs.existsSync(archivePath) || !fs.lstatSync(archivePath).isFile()) {
        throw new Error(`离线压缩包不存在或不是普通文件: ${archivePath}`);
      }
      const manifestPath = input.manifestPath
        ? path.resolve(input.manifestPath)
        : path.join(path.dirname(archivePath), 'manifest.json');
      if (!fs.existsSync(manifestPath) || !fs.lstatSync(manifestPath).isFile()) {
        throw new Error(
          `未找到配套的 manifest.json 校验清单（请将 manifest.json 放在压缩包同目录或手动选择）`
        );
      }
      const rawManifestObj = JSON.parse(
        fs.readFileSync(manifestPath, 'utf8')
      ) as Record<string, unknown>;
      const manifest = parseEngineManifest(rawManifestObj);
      if (!isEnginePersistentDataDiskVersionSupported(manifest.imageVersion)) {
        throw new Error(
          `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 离线引擎包版本 (${formatManifestVersionLabel(
            manifest.imageVersion
          )}) 低于 /dev/vdb 持久化数据盘安全准入要求（要求 ≥ v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}）`
        );
      }
      return await this.importArchiveWithManifest(
        archivePath,
        manifest,
        rawManifestObj,
        abortController.signal
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.pendingAbortReason === 'cancel' || msg === 'ABORTED') {
        this.cleanupStagingDirectory();
        this.emitProgress(
          {
            phase: 'idle',
            downloadedBytes: 0,
            percent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            resumedFromBytes: 0,
            canResume: false,
            canRetryBoot: Boolean(this.engineFilesVerified && !this.engineReady),
            message: '已取消离线导入并清理暂存文件',
            error: null,
            errorCode: null
          },
          true
        );
        return this.getStateSnapshot();
      }
      const codeMatch = /^([A-Z0-9_]+):\s*/.exec(msg);
      const errorCode = codeMatch ? codeMatch[1] : 'OFFLINE_IMPORT_FAILED';
      const canRetryBoot = errorCode === 'ENGINE_BOOT_FAILED';
      this.emitProgress(
        {
          phase: 'error',
          speedBytesPerSec: 0,
          etaSeconds: null,
          canResume: false,
          canRetryBoot,
          errorCode,
          error: msg,
          message: canRetryBoot
            ? `${msg.replace(/^ENGINE_BOOT_FAILED:\s*/, '')}（文件已校验通过，点击「重试启动虚拟化引擎」即可）`
            : msg
        },
        true
      );
      return this.getStateSnapshot();
    } finally {
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }
      this.pendingAbortReason = null;
      this.engineUpgradeInProgress = false;
    }
  }

  private async importArchiveWithManifest(
    archivePath: string,
    manifest: EngineManifestSummary,
    rawManifestObj: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<OnboardingStateSnapshot> {
    const st = fs.lstatSync(archivePath);
    if (st.size !== manifest.archive.sizeBytes) {
      throw new Error(
        `ARCHIVE_SHA256_MISMATCH: 离线包大小与清单不符（期望 ${manifest.archive.sizeBytes} 字节，实际 ${st.size} 字节）`
      );
    }

    this.emitProgress(
      {
        phase: 'verifying-archive',
        downloadedBytes: manifest.archive.sizeBytes,
        totalBytes: manifest.archive.sizeBytes,
        percent: 0,
        archiveFilename: manifest.archive.filename,
        imageVersion: manifest.imageVersion,
        message: '正在对本地离线引擎包执行 SHA-256 完整性校验…',
        error: null,
        errorCode: null
      },
      true
    );

    const digest = await computeStreamingSha256(archivePath, {
      shouldAbort: () => signal.aborted,
      onChunkBytes: (_len, cumulative) => {
        const pct = Math.min(
          100,
          Math.round((cumulative / Math.max(1, manifest.archive.sizeBytes)) * 100)
        );
        this.emitProgress({
          phase: 'verifying-archive',
          percent: pct,
          message: `正在校验离线包 SHA-256 (${pct}%)…`
        });
      }
    });

    if (
      digest.sizeBytes !== manifest.archive.sizeBytes ||
      digest.sha256 !== manifest.archive.sha256.toLowerCase()
    ) {
      throw new Error(
        `ARCHIVE_SHA256_MISMATCH: 离线安装包 SHA-256 校验失败（期望 ${manifest.archive.sha256.slice(0, 12)}…，实际 ${digest.sha256.slice(0, 12)}…），已拦截导入`
      );
    }

    await this.extractVerifyAndActivateEngine({
      archivePath,
      manifest,
      rawManifestObj,
      source: 'offline-archive',
      signal
    });
    return this.getStateSnapshot();
  }

  private async importExtractedDirectoryWithManifest(
    sourceDir: string,
    manifest: EngineManifestSummary,
    rawManifestObj: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<OnboardingStateSnapshot> {
    fs.mkdirSync(this.stagingDir, { recursive: true, mode: 0o700 });
    const nonce = crypto.randomBytes(4).toString('hex');
    const stagingExtractDir = path.join(this.stagingDir, `import-dir-${nonce}`);
    fs.mkdirSync(stagingExtractDir, { recursive: true, mode: 0o700 });

    try {
      this.emitProgress(
        {
          phase: 'extracting',
          percent: 20,
          imageVersion: manifest.imageVersion,
          message: '正在复制本地引擎目录组件至安全暂存区…',
          error: null,
          errorCode: null
        },
        true
      );

      const requiredCanonicalNames = [
        CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz,
        CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd,
        CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs
      ];
      for (const canonicalName of requiredCanonicalNames) {
        if (signal.aborted) {
          throw new Error('ABORTED');
        }
        const srcFile = path.join(sourceDir, canonicalName);
        if (!fs.existsSync(srcFile)) {
          throw new Error(`所选目录缺少核心引擎文件: ${canonicalName}`);
        }
        const srcStat = fs.lstatSync(srcFile);
        if (!srcStat.isFile() || srcStat.isSymbolicLink()) {
          throw new Error(`所选目录中的 ${canonicalName} 不是合法普通文件`);
        }
        const dstFile = path.join(stagingExtractDir, canonicalName);
        try {
          fs.copyFileSync(srcFile, dstFile, fs.constants.COPYFILE_FICLONE);
        } catch {
          fs.copyFileSync(srcFile, dstFile);
        }
        fs.chmodSync(dstFile, 0o644);
      }

      await this.verifyStagedArtifactsSwapAndBoot({
        stagingExtractDir,
        manifest,
        rawManifestObj,
        source: 'offline-directory',
        signal
      });
      return this.getStateSnapshot();
    } catch (err) {
      try {
        fs.rmSync(stagingExtractDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
      throw err;
    }
  }

  private async extractVerifyAndActivateEngine(params: {
    archivePath: string;
    manifest: EngineManifestSummary;
    rawManifestObj?: Record<string, unknown>;
    source: EngineResolutionSource;
    signal: AbortSignal;
  }): Promise<void> {
    const { archivePath, manifest, rawManifestObj, source, signal } = params;
    fs.mkdirSync(this.stagingDir, { recursive: true, mode: 0o700 });
    const nonce = crypto.randomBytes(4).toString('hex');
    const stagingExtractDir = path.join(this.stagingDir, `extract-${nonce}`);

    try {
      this.emitProgress(
        {
          phase: 'extracting',
          percent: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          message: '正在使用内置引擎流式解压系统镜像（零外部依赖）…',
          error: null,
          errorCode: null
        },
        true
      );

      const allowedFilenames = [
        CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz,
        CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd,
        CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs,
        'manifest.json'
      ];

      await extractEngineTarZstZeroDep({
        archivePath,
        destDir: stagingExtractDir,
        allowedFilenames,
        shouldAbort: () => this.isAbortOrCancelRequested(signal),
        onCompressedProgress: (readBytes, totalBytes) => {
          const pct = Math.min(
            100,
            Math.round((readBytes / Math.max(1, totalBytes)) * 100)
          );
          this.emitProgress({
            phase: 'extracting',
            percent: pct,
            message: `正在流式解压无头隔离引擎镜像 (${pct}%)…`
          });
        }
      });

      if (this.isAbortOrCancelRequested(signal)) {
        throw new Error('ABORTED');
      }

      await this.verifyStagedArtifactsSwapAndBoot({
        stagingExtractDir,
        manifest,
        rawManifestObj,
        source,
        signal
      });
    } catch (err) {
      try {
        if (fs.existsSync(stagingExtractDir)) {
          fs.rmSync(stagingExtractDir, { recursive: true, force: true });
        }
      } catch {
        // Ignore
      }
      throw err;
    }
  }

  private async verifyStagedArtifactsSwapAndBoot(params: {
    stagingExtractDir: string;
    manifest: EngineManifestSummary;
    rawManifestObj?: Record<string, unknown>;
    source: EngineResolutionSource;
    signal?: AbortSignal;
  }): Promise<void> {
    const { stagingExtractDir, manifest, rawManifestObj, source, signal } = params;

    if (this.isAbortOrCancelRequested(signal)) {
      throw new Error('ABORTED');
    }

    this.emitProgress(
      {
        phase: 'verifying-artifacts',
        percent: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        canRetryBoot: false,
        message: '正在逐一校验内核与根文件系统 SHA-256 签名…',
        error: null,
        errorCode: null
      },
      true
    );

    const stagedManifestPath = path.join(stagingExtractDir, 'manifest.json');
    const manifestToPersist = rawManifestObj ?? manifest;
    fs.writeFileSync(
      stagedManifestPath,
      JSON.stringify(manifestToPersist, null, 2) + '\n',
      {
        encoding: 'utf8',
        mode: 0o644
      }
    );

    const artifactVerify = await verifyEngineDirectoryIntegrity(stagingExtractDir, {
      shouldAbort: () => this.isAbortOrCancelRequested(signal),
      onProgressBytes: (verified, total, currentFile) => {
        const pct = Math.min(100, Math.round((verified / Math.max(1, total)) * 100));
        this.emitProgress({
          phase: 'verifying-artifacts',
          percent: pct,
          message: `正在校验核心镜像组件 ${currentFile} (${pct}%)…`
        });
      }
    });

    if (this.isAbortOrCancelRequested(signal)) {
      throw new Error('ABORTED');
    }

    if (!artifactVerify.ok) {
      if (artifactVerify.error?.startsWith('ENGINE_MANIFEST_NONCANONICAL_ARTIFACT:')) {
        throw new Error(artifactVerify.error);
      }
      throw new Error(
        `ARTIFACT_SHA256_MISMATCH: 解压后核心组件校验未通过：${artifactVerify.error ?? '未知错误'}`
      );
    }

    if (
      !artifactVerify.manifest ||
      !isEnginePersistentDataDiskVersionSupported(artifactVerify.manifest.imageVersion)
    ) {
      throw new Error(
        `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 待激活引擎清单版本 (${formatManifestVersionLabel(
          artifactVerify.manifest?.imageVersion
        )}) 低于 /dev/vdb 持久化数据盘安全准入要求（要求 ≥ v${MIN_PERSISTENT_DATA_DISK_ENGINE_VERSION}）`
      );
    }

    for (const item of [
      CANONICAL_ENGINE_ARTIFACT_FILENAMES.vmlinuz,
      CANONICAL_ENGINE_ARTIFACT_FILENAMES.initrd,
      CANONICAL_ENGINE_ARTIFACT_FILENAMES.rootfs,
      'manifest.json'
    ]) {
      fs.chmodSync(path.join(stagingExtractDir, item), 0o644);
    }
    fs.chmodSync(stagingExtractDir, 0o755);

    // Final atomic cancellation gate right before swapping <userData>/engine/
    if (this.isAbortOrCancelRequested(signal)) {
      throw new Error('ABORTED');
    }

    this.commitInProgress = true;
    try {
      const prevSnapshot = {
        engineInstalled: this.engineInstalled,
        engineFilesVerified: this.engineFilesVerified,
        engineReady: this.engineReady,
        activeEngineDir: this.activeEngineDir,
        engineSource: this.engineSource,
        installedManifest: this.installedManifest
      };

      fs.mkdirSync(path.dirname(this.userDataEngineDir), { recursive: true, mode: 0o700 });
      const backupNonce = crypto.randomBytes(4).toString('hex');
      const prevBackupDir = `${this.userDataEngineDir}.prev-${backupNonce}`;
      let hadExistingEngineDir = false;

      if (fs.existsSync(this.userDataEngineDir)) {
        if (!prevSnapshot.installedManifest) {
          try {
            const rawExisting = fs.readFileSync(
              path.join(this.userDataEngineDir, 'manifest.json'),
              'utf8'
            );
            prevSnapshot.installedManifest = parseEngineManifest(rawExisting);
          } catch {
            // Ignore unreadable previous manifest
          }
        }
        fs.renameSync(this.userDataEngineDir, prevBackupDir);
        hadExistingEngineDir = true;
      }

      try {
        fs.renameSync(stagingExtractDir, this.userDataEngineDir);
      } catch (swapErr) {
        if (hadExistingEngineDir && fs.existsSync(prevBackupDir)) {
          try {
            fs.renameSync(prevBackupDir, this.userDataEngineDir);
          } catch {
            // Ignore rollback failure
          }
        }
        throw swapErr;
      }

      // Note: Do NOT delete `prevBackupDir` and do NOT persist final `engineInstalled = true` /
      // `installedManifest = manifest` until `onEngineReadyToBoot` actually boots and passes health check!
      if (!hadExistingEngineDir) {
        this.engineFilesVerified = true;
        this.engineInstalled = false;
        this.engineReady = false;
      }

      this.emitProgress(
        {
          phase: 'files-verified',
          downloadedBytes: manifest.archive.sizeBytes,
          totalBytes: manifest.archive.sizeBytes,
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          canResume: false,
          canRetryBoot: false,
          imageVersion: manifest.imageVersion,
          archiveFilename: manifest.archive.filename,
          message: '核心镜像文件已全部通过 SHA-256 校验，准备启动虚拟化底座…',
          error: null,
          errorCode: null
        },
        true
      );

      this.emitProgress(
        {
          phase: 'starting-engine',
          downloadedBytes: manifest.archive.sizeBytes,
          totalBytes: manifest.archive.sizeBytes,
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          canResume: false,
          canRetryBoot: false,
          imageVersion: manifest.imageVersion,
          archiveFilename: manifest.archive.filename,
          message: '引擎启动中：正在拉起内置无头虚拟化底座…',
          error: null,
          errorCode: null
        },
        true
      );

      try {
        await this.invokeEngineReadyToBoot({
          engineDir: this.userDataEngineDir,
          manifest,
          source,
          requireFreshColdBoot: true
        });
      } catch (bootErr) {
        const bootMsg = bootErr instanceof Error ? bootErr.message : String(bootErr);

        if (hadExistingEngineDir && fs.existsSync(prevBackupDir)) {
          // P1-02 Transactional Upgrade Rollback:
          // 0. FIRST stop & destroy any faulty running new VM BEFORE restoring prevBackupDir!
          //    NEVER swallow stop errors: if stopping the faulty VM fails or cannot be confirmed stopped,
          //    IMMEDIATELY abort directory swap while keeping BOTH new & prevBackupDir intact!
          try {
            await this.invokeStopEngineBeforeRollback();
          } catch (stopErr) {
            const stopMsg =
              stopErr instanceof Error ? stopErr.message : String(stopErr);
            this.engineReady = false;
            this.engineInstalled = false;
            this.engineFilesVerified = false;
            throw new Error(
              `ENGINE_ROLLBACK_ABORTED_STOP_FAILED: 新版引擎 (v${manifest.imageVersion}) 启动失败（${bootMsg}），且回滚前停止故障 VM 失败（${stopMsg}）；为防止挂载中强行换盘损坏镜像，已中止目录替换并保留备份目录 (${path.basename(
                prevBackupDir
              )})`
            );
          }

          // 1. Evict faulty new engine directory
          const brokenTempDir = `${this.userDataEngineDir}.broken-${backupNonce}`;
          try {
            if (fs.existsSync(this.userDataEngineDir)) {
              fs.renameSync(this.userDataEngineDir, brokenTempDir);
              fs.rmSync(brokenTempDir, { recursive: true, force: true });
            }
          } catch {
            try {
              fs.rmSync(this.userDataEngineDir, { recursive: true, force: true });
            } catch {
              // Ignore
            }
          }

          // 2. Atomically restore prevBackupDir -> userDataEngineDir
          fs.renameSync(prevBackupDir, this.userDataEngineDir);

          // 3. Restore in-memory & persisted state back to previous manifest
          let restoredManifest = prevSnapshot.installedManifest;
          try {
            const rawRestored = fs.readFileSync(
              path.join(this.userDataEngineDir, 'manifest.json'),
              'utf8'
            );
            restoredManifest = parseEngineManifest(rawRestored);
          } catch {
            // Keep prevSnapshot.installedManifest
          }

          const restoredCompatible = Boolean(
            restoredManifest &&
              isEnginePersistentDataDiskVersionSupported(restoredManifest.imageVersion)
          );
          this.engineFilesVerified =
            restoredCompatible &&
            (Boolean(restoredManifest) || prevSnapshot.engineFilesVerified);
          this.engineInstalled =
            restoredCompatible &&
            (prevSnapshot.engineInstalled || Boolean(restoredManifest));
          this.engineReady = false;
          this.activeEngineDir = restoredCompatible
            ? prevSnapshot.activeEngineDir ?? this.userDataEngineDir
            : null;
          this.engineSource = restoredCompatible
            ? prevSnapshot.engineSource !== 'none'
              ? prevSnapshot.engineSource
              : 'userdata-engine'
            : 'none';
          this.installedManifest = restoredManifest;
          this.persistState();
          this.cleanupStagingDirectory();

          // 4. Cold-boot restored previous engine (when >= 0.2.1 compatible) and confirm it genuinely boots cleanly
          let rollbackRebootErr: string | null = null;
          if (restoredManifest && restoredCompatible) {
            try {
              await this.invokeEngineReadyToBoot({
                engineDir: this.userDataEngineDir,
                manifest: restoredManifest,
                source: this.engineSource,
                requireFreshColdBoot: true
              });
              this.engineReady = true;
            } catch (rbErr) {
              rollbackRebootErr =
                rbErr instanceof Error ? rbErr.message : String(rbErr);
            }
          } else if (restoredManifest && !restoredCompatible) {
            rollbackRebootErr = `ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED: 旧版引擎 v${restoredManifest.imageVersion} 不支持 /dev/vdb 持久化数据盘`;
          }

          if (rollbackRebootErr) {
            throw new Error(
              `ENGINE_BOOT_FAILED_ROLLBACK_ERROR: 新版引擎 (v${manifest.imageVersion}) 启动失败（${bootMsg}），已还原旧版 v${restoredManifest?.imageVersion ?? 'unknown'} 文件但旧版重启异常（${rollbackRebootErr}）`
            );
          }

          throw new Error(
            `ENGINE_BOOT_FAILED_ROLLED_BACK: 新版引擎 (v${manifest.imageVersion}) 启动失败（${bootMsg}），已自动无损回滚至旧版 v${restoredManifest?.imageVersion ?? 'unknown'} 并恢复运行`
          );
        }

        // First-time fresh install / offline import boot failure:
        // 0. Stop any faulty running VM (NEVER swallow stop failures if identity rejection requires evicting <userData>/engine).
        let freshStopErrMsg = '';
        try {
          await this.invokeStopEngineBeforeRollback();
        } catch (stopErr) {
          freshStopErrMsg =
            stopErr instanceof Error ? stopErr.message : String(stopErr);
        }
        this.cleanupStagingDirectory();
        const isNonCanonicalArtifact = bootMsg.includes(
          'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
        );
        const isIdentityUnsupported = bootMsg.includes(
          'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
        );
        const isIdentityMismatch = bootMsg.includes('ENGINE_VERSION_MISMATCH');
        if (isNonCanonicalArtifact || isIdentityUnsupported || isIdentityMismatch) {
          if (freshStopErrMsg) {
            this.engineFilesVerified = false;
            this.engineInstalled = false;
            this.engineReady = false;
            throw new Error(
              `ENGINE_STOP_BEFORE_ROLLBACK_FAILED: 未受信镜像预检/启动被拒（${bootMsg}），且停机清理异常（${freshStopErrMsg}）；为防止挂载中删盘已中止目录清理`
            );
          }
          try {
            if (fs.existsSync(this.userDataEngineDir)) {
              fs.rmSync(this.userDataEngineDir, { recursive: true, force: true });
            }
          } catch {
            // Ignore cleanup race
          }
          this.engineFilesVerified = false;
          this.engineInstalled = false;
          this.engineReady = false;
          this.activeEngineDir = null;
          this.engineSource = 'none';
          this.installedManifest = null;
          this.onboardingRequired = true;
          this.onboardingActive = true;
          this.onboardingCompleted = false;
          this.persistState();
          const codePrefix = isNonCanonicalArtifact
            ? 'ENGINE_MANIFEST_NONCANONICAL_ARTIFACT'
            : isIdentityUnsupported
              ? 'ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED'
              : 'ENGINE_VERSION_MISMATCH';
          throw new Error(
            bootMsg.startsWith(`${codePrefix}:`)
              ? bootMsg
              : `${codePrefix}: ${bootMsg}`
          );
        }
        this.engineFilesVerified = true;
        this.engineInstalled = false;
        this.engineReady = false;
        this.activeEngineDir = this.userDataEngineDir;
        this.engineSource = source;
        this.installedManifest = manifest;
        throw new Error(
          `ENGINE_BOOT_FAILED: 引擎文件已通过 SHA-256 校验，但启动虚拟化底座失败：${bootMsg}${
            freshStopErrMsg ? `（停机清理异常：${freshStopErrMsg}）` : ''
          }`
        );
      }

      // New engine booted and passed health check: commit state & remove old backup + staging!
      this.engineFilesVerified = true;
      this.engineInstalled = true;
      this.engineReady = true;
      this.activeEngineDir = this.userDataEngineDir;
      this.engineSource = source;
      this.installedManifest = manifest;
      this.persistState();

      if (hadExistingEngineDir && fs.existsSync(prevBackupDir)) {
        try {
          fs.rmSync(prevBackupDir, { recursive: true, force: true });
        } catch {
          // Ignore old engine backup cleanup error
        }
      }
      this.cleanupStagingDirectory();

      this.emitProgress(
        {
          phase: 'ready',
          downloadedBytes: manifest.archive.sizeBytes,
          totalBytes: manifest.archive.sizeBytes,
          percent: 100,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          canResume: false,
          canRetryBoot: false,
          imageVersion: manifest.imageVersion,
          archiveFilename: manifest.archive.filename,
          message: this.isLegacyEngineUpgradeActive()
            ? '安全持久化隔离引擎已升级就绪！正在恢复原有笼子并自动返回工作台…'
            : '内置 AI 隔离引擎已就绪！现在可以创建你的第一个锁区 Google 笼子。',
          error: null,
          errorCode: null
        },
        true
      );
    } finally {
      this.commitInProgress = false;
    }
  }

  public async reverifyActiveEngine(): Promise<OnboardingVerifyEngineResult> {
    const t0 = Date.now();
    const targetDir = this.activeEngineDir ?? this.userDataEngineDir;
    const res = await verifyEngineDirectoryIntegrity(targetDir);
    const elapsedMs = Date.now() - t0;
    if (res.ok && res.manifest) {
      this.installedManifest = res.manifest;
    }
    return {
      ok: res.ok,
      engineDir: targetDir,
      manifest: res.manifest,
      elapsedMs,
      error: res.error
    };
  }
}
