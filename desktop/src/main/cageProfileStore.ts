import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildAcceptLanguage,
  countryCodeToFlag,
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  inferRegionDefaultsFromCountry,
  isSupportedMockRegion,
  isValidIanaTimezone,
  REGION_PRESETS,
  SUPPORTED_MOCK_REGIONS,
  toCdpLocale,
  type RegionPreset
} from '../shared/regionPresets';
import {
  APPLE_SILICON_HARDWARE_PROFILES,
  isValidFingerprintSeed,
  MOCK_INSPECT_URL,
  resolveFingerprintHardwareSlotIndex,
  type CageId,
  type CageProfileDTO,
  type CageRegionPreset,
  type CreateCageProfileInput,
  type ProxyConfigInput,
  type ProxyProtocol,
  type ProxyRoutingMode,
  type RelayProxyConfigInput,
  type RelayProxyProtocol,
  type UpdateCageProfileInput,
  type WorkspaceMount,
  type WorkspaceMountInput
} from '../shared/types';
import type { KeychainSecretStore } from './keychainSecretStore';

interface StoredCageRelayProxy {
  protocol: RelayProxyProtocol;
  host: string;
  port: number;
  username?: string;
  hasPassword: boolean;
}

interface StoredCageProfileProxy {
  mode: ProxyRoutingMode;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  hasPassword: boolean;
  relay?: StoredCageRelayProxy;
}

interface StoredCageProfile {
  id: CageId;
  name: string;
  countryCode: string;
  countryName: string;
  flag: string;
  timezone: string;
  locale: string;
  cdpLocale: string;
  acceptLanguage: string;
  startUrl: string;
  fingerprintSeed: string;
  fingerprintIsolationEnabled: boolean;
  proxy: StoredCageProfileProxy;
  workspaceMounts: WorkspaceMount[];
  createdAt: string;
  updatedAt: string;
}

interface ProfilesDiskFile {
  schemaVersion: 1;
  profiles: StoredCageProfile[];
}

interface ParsedRelayProxyInput {
  protocol: RelayProxyProtocol;
  host: string;
  port: number;
  username?: string;
  passwordProvided: boolean;
  password?: string;
  clearPassword: boolean;
}

interface ParsedProxyInput {
  mode: ProxyRoutingMode;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  passwordProvided: boolean;
  password?: string;
  clearPassword: boolean;
  relay?: ParsedRelayProxyInput;
}

export interface ResolvedCageProxyEndpoints {
  upstreamUrl: string;
  relayUrl?: string;
  redactedUrl: string;
}

const MOUNT_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function generateRandomFingerprintSeed(excludeSeeds?: Iterable<string>): string {
  const excluded = new Set<string>();
  const usedSlots = new Set<number>();
  if (excludeSeeds) {
    for (const item of excludeSeeds) {
      if (typeof item === 'string' && item.trim()) {
        const clean = item.trim().toLowerCase();
        excluded.add(clean);
        if (isValidFingerprintSeed(clean)) {
          usedSlots.add(resolveFingerprintHardwareSlotIndex(clean));
        }
      }
    }
  }
  const canAvoidSlotCollision = usedSlots.size < APPLE_SILICON_HARDWARE_PROFILES.length;
  for (let attempt = 0; attempt < 256; attempt++) {
    const candidate = crypto.randomBytes(32).toString('hex').toLowerCase();
    if (excluded.has(candidate)) {
      continue;
    }
    if (
      canAvoidSlotCollision &&
      usedSlots.has(resolveFingerprintHardwareSlotIndex(candidate))
    ) {
      continue;
    }
    return candidate;
  }
  const baseHex = crypto.randomBytes(30).toString('hex').toLowerCase();
  for (let suffixNum = 0; suffixNum < 65536; suffixNum++) {
    const candidate = `${baseHex}${suffixNum.toString(16).padStart(4, '0')}`;
    if (excluded.has(candidate)) {
      continue;
    }
    if (
      !canAvoidSlotCollision ||
      !usedSlots.has(resolveFingerprintHardwareSlotIndex(candidate))
    ) {
      return candidate;
    }
  }
  return crypto.randomBytes(32).toString('hex').toLowerCase();
}

export function deriveLegacyFingerprintSeed(
  cageId: CageId,
  excludeSeeds?: Iterable<string>
): string {
  const excluded = new Set<string>();
  const usedSlots = new Set<number>();
  if (excludeSeeds) {
    for (const item of excludeSeeds) {
      if (typeof item === 'string' && item.trim()) {
        const clean = item.trim().toLowerCase();
        excluded.add(clean);
        if (isValidFingerprintSeed(clean)) {
          usedSlots.add(resolveFingerprintHardwareSlotIndex(clean));
        }
      }
    }
  }
  const canAvoidSlotCollision = usedSlots.size < APPLE_SILICON_HARDWARE_PROFILES.length;
  for (let salt = 0; salt < 512; salt++) {
    const suffix = salt === 0 ? '' : `:${salt}`;
    const candidate = crypto
      .createHash('sha256')
      .update(`gulugulu-cage-fp-seed-v1:${cageId}${suffix}`, 'utf8')
      .digest('hex')
      .toLowerCase();
    if (excluded.has(candidate)) {
      continue;
    }
    if (
      !canAvoidSlotCollision ||
      !usedSlots.has(resolveFingerprintHardwareSlotIndex(candidate))
    ) {
      return candidate;
    }
  }
  return generateRandomFingerprintSeed(excluded);
}

export function sanitizeSuggestedMountName(rawBaseName: string): string {
  const cleaned = rawBaseName
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .replace(/-+$/g, '')
    .slice(0, 64);
  return cleaned && MOUNT_NAME_REGEX.test(cleaned) ? cleaned : 'project';
}

/**
 * Validates and canonicalizes an authorized macOS workspace host directory on the desktop side
 * (mirroring Swift `WorkspacePathGuard` defense-in-depth so dangerous roots like `/`, `/Users`,
 * `$HOME`, `$HOME/.ssh`, `$HOME/Library`, `/System`, `/etc`, `/private` are rejected immediately).
 */
export function validateAndCanonicalizeWorkspaceHostPath(rawHostPath: string): string {
  const trimmed = (rawHostPath ?? '').trim();
  if (!trimmed) {
    throw new Error('Workspace hostPath must not be empty');
  }
  const homeDir = os.homedir();
  const expanded =
    trimmed === '~'
      ? homeDir
      : trimmed.startsWith('~/')
        ? path.join(homeDir, trimmed.slice(2))
        : trimmed;

  if (!path.isAbsolute(expanded)) {
    throw new Error(`Workspace hostPath '${rawHostPath}' must be an absolute path`);
  }
  if (!fs.existsSync(expanded)) {
    throw new Error(`Workspace hostPath does not exist: ${expanded}`);
  }
  const canonicalPath = fs.realpathSync(expanded);
  const st = fs.statSync(canonicalPath);
  if (!st.isDirectory()) {
    throw new Error(`Workspace hostPath is not a directory: ${canonicalPath}`);
  }

  const exactForbidden = new Set([
    '/',
    '/Users',
    '/Users/Shared',
    '/private',
    '/tmp',
    '/private/tmp',
    '/var',
    '/private/var',
    '/private/var/folders'
  ]);
  const canonicalTmpRoot = fs.existsSync(os.tmpdir()) ? fs.realpathSync(os.tmpdir()) : os.tmpdir();
  exactForbidden.add(canonicalTmpRoot);

  if (exactForbidden.has(canonicalPath)) {
    throw new Error(
      `Security guardrail blocked mounting root/container directory '${canonicalPath}'; choose a specific project directory instead`
    );
  }

  const forbiddenPrefixes = [
    '/System',
    '/etc',
    '/private/etc',
    '/Library',
    '/Applications',
    '/Volumes',
    '/Network',
    '/dev',
    '/cores',
    '/bin',
    '/sbin',
    '/usr',
    '/opt',
    '/private/var/db',
    '/private/var/root',
    '/private/var/run',
    '/private/var/vm'
  ];
  for (const prefix of forbiddenPrefixes) {
    if (canonicalPath === prefix || canonicalPath.startsWith(`${prefix}/`)) {
      throw new Error(
        `Security guardrail blocked mounting system directory '${canonicalPath}'`
      );
    }
  }

  if (canonicalPath.startsWith('/private/var/')) {
    const segs = canonicalPath.split('/').filter(Boolean);
    const isSafeVarFoldersSubdir =
      canonicalPath.startsWith('/private/var/folders/') && segs.length >= 6;
    if (!isSafeVarFoldersSubdir) {
      throw new Error(
        `Security guardrail blocked mounting macOS '/private/var' directory '${canonicalPath}'`
      );
    }
  }

  const homeCandidates = new Set<string>();
  if (homeDir) {
    homeCandidates.add(homeDir);
    if (fs.existsSync(homeDir)) {
      homeCandidates.add(fs.realpathSync(homeDir));
    }
  }
  const pathParts = canonicalPath.split('/').filter(Boolean);
  if (pathParts.length >= 2 && pathParts[0] === 'Users' && pathParts[1] !== 'Shared') {
    homeCandidates.add(`/Users/${pathParts[1]}`);
  }

  const sensitiveHomeRels = [
    '.ssh',
    'Library',
    '.gnupg',
    '.aws',
    '.kube',
    '.config/gcloud',
    '.gemini',
    '.claude',
    '.docker',
    '.Trash'
  ];

  for (const homeRoot of homeCandidates) {
    if (canonicalPath === homeRoot) {
      throw new Error(
        `Security guardrail blocked mounting user home directory '${homeRoot}' ($HOME); choose a specific project subfolder instead`
      );
    }
    for (const rel of sensitiveHomeRels) {
      const target = path.join(homeRoot, rel);
      if (canonicalPath === target || canonicalPath.startsWith(`${target}/`)) {
        throw new Error(
          `Security guardrail blocked mounting sensitive directory '${target}'`
        );
      }
    }
  }

  return canonicalPath;
}

export function normalizeWorkspaceMountsInput(
  inputs: WorkspaceMountInput[] | undefined
): WorkspaceMount[] {
  if (!inputs || inputs.length === 0) {
    return [];
  }
  const seenNames = new Set<string>();
  const normalized: WorkspaceMount[] = [];

  for (const raw of inputs) {
    const canonicalHostPath = validateAndCanonicalizeWorkspaceHostPath(raw.hostPath);
    const baseSuggested = sanitizeSuggestedMountName(path.basename(canonicalHostPath));
    let mountName = (raw.name ?? '').trim() || baseSuggested;
    if (!MOUNT_NAME_REGEX.test(mountName) || mountName.includes('/') || mountName === '..') {
      throw new Error(
        `Invalid workspace mount name '${mountName}' (must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$)`
      );
    }
    if (seenNames.has(mountName)) {
      throw new Error(`Duplicate workspace mount name '${mountName}' in the same cage`);
    }
    seenNames.add(mountName);
    normalized.push({
      id: (raw.id ?? '').trim() || `ws-${crypto.randomBytes(4).toString('hex')}`,
      name: mountName,
      hostPath: canonicalHostPath,
      readOnly: Boolean(raw.readOnly)
    });
  }
  return normalized;
}

function sanitizeStoredWorkspaceMountsOnLoad(rawList: unknown): WorkspaceMount[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const out: WorkspaceMount[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Partial<WorkspaceMount>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const hostPath = typeof rec.hostPath === 'string' ? rec.hostPath.trim() : '';
    if (!name || !hostPath || !MOUNT_NAME_REGEX.test(name) || seen.has(name)) {
      continue;
    }
    seen.add(name);
    out.push({
      id:
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : `ws-${crypto.randomBytes(4).toString('hex')}`,
      name,
      hostPath,
      readOnly: Boolean(rec.readOnly)
    });
  }
  return out;
}

function strictEncodeUserInfo(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function formatRedactedProxyUrl(
  proxy: { protocol: ProxyProtocol; host: string; port: number; username?: string },
  hasPassword: boolean
): string {
  if (proxy.protocol === 'mock') {
    return `mock://${proxy.host.toLowerCase()}`;
  }
  const formattedHost =
    proxy.host.includes(':') && !proxy.host.startsWith('[') ? `[${proxy.host}]` : proxy.host;
  if (proxy.username) {
    const authPart = hasPassword ? `${proxy.username}:***` : proxy.username;
    return `${proxy.protocol}://${authPart}@${formattedHost}:${proxy.port}`;
  }
  if (hasPassword) {
    return `${proxy.protocol}://***@${formattedHost}:${proxy.port}`;
  }
  return `${proxy.protocol}://${formattedHost}:${proxy.port}`;
}

export function formatRedactedProxyChain(
  exitProxy: { protocol: ProxyProtocol; host: string; port: number; username?: string },
  hasExitPassword: boolean,
  relayProxy?: { protocol: RelayProxyProtocol; host: string; port: number; username?: string } | null,
  hasRelayPassword = false
): string {
  const exitRedacted = formatRedactedProxyUrl(exitProxy, hasExitPassword);
  if (relayProxy) {
    const relayRedacted = formatRedactedProxyUrl(relayProxy, hasRelayPassword);
    return `${relayRedacted} → ${exitRedacted}`;
  }
  return exitRedacted;
}

export function buildUpstreamProxyUrl(
  proxy: { protocol: ProxyProtocol; host: string; port: number; username?: string },
  secretPassword: string | null
): string {
  if (proxy.protocol === 'mock') {
    return `mock://${proxy.host.toLowerCase()}`;
  }
  const formattedHost =
    proxy.host.includes(':') && !proxy.host.startsWith('[') ? `[${proxy.host}]` : proxy.host;
  const user = proxy.username?.trim() ?? '';
  if (user) {
    const encUser = strictEncodeUserInfo(user);
    if (secretPassword !== null && secretPassword.length > 0) {
      const encPass = strictEncodeUserInfo(secretPassword);
      return `${proxy.protocol}://${encUser}:${encPass}@${formattedHost}:${proxy.port}`;
    }
    return `${proxy.protocol}://${encUser}@${formattedHost}:${proxy.port}`;
  }
  return `${proxy.protocol}://${formattedHost}:${proxy.port}`;
}

export function profileToRegionPreset(profile: CageProfileDTO): CageRegionPreset {
  const builtin = getRegionPreset(profile.countryCode);
  return {
    id: profile.id,
    name: profile.name,
    flag: profile.flag,
    countryCode: profile.countryCode,
    countryName: profile.countryName,
    timezone: profile.timezone,
    locale: profile.locale,
    cdpLocale: profile.cdpLocale,
    acceptLanguage: profile.acceptLanguage,
    defaultMockProxy:
      builtin?.defaultMockProxy ??
      (profile.countryCode === 'US' ? 'mock://us' : 'mock://in'),
    expectedMockIp: builtin?.expectedMockIp ?? '',
    expectedMockDnsPop: builtin?.expectedMockDnsPop ?? ''
  };
}

export function parseRelayProxyConfigInput(
  input: RelayProxyConfigInput
): ParsedRelayProxyInput {
  if (input.proxyUrl && input.proxyUrl.trim()) {
    const raw = input.proxyUrl.trim();
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(
        'Invalid relay proxy URL format (expected socks5://host:port or http://host:port)'
      );
    }
    const schemeRaw = parsed.protocol.replace(/:$/, '').toLowerCase();
    let protocol: RelayProxyProtocol;
    if (schemeRaw === 'socks5' || schemeRaw === 'socks5h') {
      protocol = 'socks5';
    } else if (schemeRaw === 'http') {
      protocol = 'http';
    } else {
      throw new Error(
        `Unsupported relay proxy protocol '${schemeRaw}' (supported: socks5, http)`
      );
    }
    const host = parsed.hostname.trim();
    const port = Number(parsed.port);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Relay proxy URL must specify a valid host and port (1-65535)');
    }
    const urlUser = parsed.username ? decodeURIComponent(parsed.username) : undefined;
    const urlPass = parsed.password ? decodeURIComponent(parsed.password) : undefined;
    const explicitUser = input.username !== undefined ? input.username.trim() : urlUser;
    const explicitPass = input.password !== undefined ? input.password : urlPass;
    return {
      protocol,
      host,
      port,
      username: explicitUser || undefined,
      passwordProvided: explicitPass !== undefined,
      password: explicitPass,
      clearPassword: Boolean(input.clearPassword)
    };
  }

  const protocol: RelayProxyProtocol = input.protocol ?? 'socks5';
  if (protocol !== 'socks5' && protocol !== 'http') {
    throw new Error(`Unsupported relay proxy protocol '${String(protocol)}' (supported: socks5, http)`);
  }

  const host = (input.host ?? '').trim();
  if (!host || host.includes('@') || /[\s/\\]/.test(host)) {
    throw new Error(
      'Relay proxy host must be a valid hostname or IP address without embedded credentials'
    );
  }

  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Relay proxy port must be an integer between 1 and 65535');
  }

  const username = input.username?.trim() || undefined;
  const hasExplicitPassword = input.password !== undefined && input.password.length > 0;
  return {
    protocol,
    host,
    port,
    username,
    passwordProvided: hasExplicitPassword,
    password: hasExplicitPassword ? input.password : undefined,
    clearPassword: Boolean(input.clearPassword) || (!username && !hasExplicitPassword)
  };
}

function parseSingleHopProxyInput(
  input: ProxyConfigInput
): Omit<ParsedProxyInput, 'mode' | 'relay'> {
  if (input.proxyUrl && input.proxyUrl.trim()) {
    const raw = input.proxyUrl.trim();
    const lower = raw.toLowerCase();
    if (lower.startsWith('mock://')) {
      const region = lower.slice('mock://'.length).replace(/\/+$/, '');
      if (!isSupportedMockRegion(region)) {
        throw new Error(
          `Unsupported built-in mock proxy region '${region}' (expected one of: ${SUPPORTED_MOCK_REGIONS.join(', ')})`
        );
      }
      return {
        protocol: 'mock',
        host: region,
        port: 0,
        username: undefined,
        passwordProvided: false,
        password: undefined,
        clearPassword: Boolean(input.clearPassword)
      };
    }

    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error('Invalid proxy URL format (expected socks5://host:port or http://host:port)');
    }

    const schemeRaw = parsed.protocol.replace(/:$/, '').toLowerCase();
    let protocol: ProxyProtocol;
    if (schemeRaw === 'socks5' || schemeRaw === 'socks5h') {
      protocol = 'socks5';
    } else if (schemeRaw === 'http') {
      protocol = 'http';
    } else {
      throw new Error(`Unsupported proxy protocol '${schemeRaw}' (supported: socks5, http, mock)`);
    }

    const host = parsed.hostname.trim();
    const port = Number(parsed.port);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Proxy URL must specify a valid host and port (1-65535)');
    }

    const urlUser = parsed.username ? decodeURIComponent(parsed.username) : undefined;
    const urlPass = parsed.password ? decodeURIComponent(parsed.password) : undefined;
    const explicitUser = input.username !== undefined ? input.username.trim() : urlUser;
    const explicitPass = input.password !== undefined ? input.password : urlPass;

    return {
      protocol,
      host,
      port,
      username: explicitUser || undefined,
      passwordProvided: explicitPass !== undefined,
      password: explicitPass,
      clearPassword: Boolean(input.clearPassword)
    };
  }

  const protocol: ProxyProtocol = input.protocol ?? 'socks5';
  if (protocol === 'mock') {
    const mockHost = (input.host ?? 'in').trim().toLowerCase();
    if (!isSupportedMockRegion(mockHost)) {
      throw new Error(
        `Unsupported built-in mock proxy region '${mockHost}' (expected one of: ${SUPPORTED_MOCK_REGIONS.join(', ')})`
      );
    }
    return {
      protocol: 'mock',
      host: mockHost,
      port: 0,
      username: undefined,
      passwordProvided: false,
      password: undefined,
      clearPassword: true
    };
  }

  if (protocol !== 'socks5' && protocol !== 'http') {
    throw new Error(`Unsupported proxy protocol '${String(protocol)}'`);
  }

  const host = (input.host ?? '').trim();
  if (!host || host.includes('@') || /[\s/\\]/.test(host)) {
    throw new Error('Proxy host must be a valid hostname or IP address without embedded credentials');
  }

  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Proxy port must be an integer between 1 and 65535');
  }

  const username = input.username?.trim() || undefined;
  const hasExplicitPassword = input.password !== undefined && input.password.length > 0;
  return {
    protocol,
    host,
    port,
    username,
    passwordProvided: hasExplicitPassword,
    password: hasExplicitPassword ? input.password : undefined,
    clearPassword: Boolean(input.clearPassword) || (!username && !hasExplicitPassword)
  };
}

export function parseProxyConfigInput(input: ProxyConfigInput): ParsedProxyInput {
  const mode: ProxyRoutingMode =
    input.mode === 'chain' || input.mode === 'single'
      ? input.mode
      : input.relay
        ? 'chain'
        : 'single';

  const parsedExit = parseSingleHopProxyInput(input);

  if (mode === 'chain') {
    if (parsedExit.protocol === 'mock') {
      throw new Error('Chain proxy mode requires a SOCKS5 or HTTP exit proxy endpoint');
    }
    if (!input.relay) {
      throw new Error('Chain proxy mode requires first-hop relay proxy configuration');
    }
    const parsedRelay = parseRelayProxyConfigInput(input.relay);
    return {
      mode: 'chain',
      ...parsedExit,
      relay: parsedRelay
    };
  }

  return {
    mode: 'single',
    ...parsedExit
  };
}

export interface CageProfileStoreOptions {
  userDataDir: string;
  keychainStore: KeychainSecretStore;
}

export class CageProfileStore {
  public readonly userDataDir: string;
  public readonly profilesFilePath: string;
  public readonly keychainStore: KeychainSecretStore;

  private profiles: StoredCageProfile[] = [];
  private loaded = false;

  constructor(options: CageProfileStoreOptions) {
    this.userDataDir = path.resolve(options.userDataDir);
    this.profilesFilePath = path.join(this.userDataDir, 'profiles.json');
    this.keychainStore = options.keychainStore;
  }

  public getRegionPresets(): RegionPreset[] {
    return [...REGION_PRESETS];
  }

  public async initialize(options: {
    liveMode: boolean;
    skipDefaultSeed?: boolean;
  }): Promise<CageProfileDTO[]> {
    fs.mkdirSync(this.userDataDir, { recursive: true, mode: 0o700 });

    if (fs.existsSync(this.profilesFilePath)) {
      const rawText = fs.readFileSync(this.profilesFilePath, 'utf8');
      const parsed = JSON.parse(rawText) as Partial<ProfilesDiskFile>;
      if (Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
        this.profiles = [];
        const assignedSeeds = new Set<string>();
        const assignedSlots = new Set<number>();
        for (const item of parsed.profiles) {
          const hasKeychainSecret = await this.keychainStore.hasProxyPassword(item.id);
          const rawProxy = item.proxy as Partial<StoredCageProfileProxy>;
          const rawRelay = rawProxy.relay;
          const isChain =
            (rawProxy.mode === 'chain' || (!rawProxy.mode && Boolean(rawRelay))) &&
            Boolean(
              rawRelay &&
                (rawRelay.protocol === 'socks5' || rawRelay.protocol === 'http') &&
                typeof rawRelay.host === 'string' &&
                rawRelay.host.trim().length > 0 &&
                Number.isInteger(rawRelay.port) &&
                rawRelay.port >= 1 &&
                rawRelay.port <= 65535
            );
          let normalizedRelay: StoredCageRelayProxy | undefined;
          if (isChain && rawRelay) {
            const hasRelaySecret = await this.keychainStore.hasRelayProxyPassword(item.id);
            normalizedRelay = {
              protocol: rawRelay.protocol,
              host: rawRelay.host.trim(),
              port: rawRelay.port,
              ...(rawRelay.username ? { username: rawRelay.username } : {}),
              hasPassword: hasRelaySecret
            };
          }
          const rawItem = item as Partial<StoredCageProfile>;
          let resolvedSeed: string;
          const rawCandidate = isValidFingerprintSeed(rawItem.fingerprintSeed)
            ? rawItem.fingerprintSeed.trim().toLowerCase()
            : '';
          const rawSlot = rawCandidate
            ? resolveFingerprintHardwareSlotIndex(rawCandidate)
            : -1;
          const canEnforceDistinctSlot =
            assignedSlots.size < APPLE_SILICON_HARDWARE_PROFILES.length;
          if (
            rawCandidate &&
            !assignedSeeds.has(rawCandidate) &&
            (!canEnforceDistinctSlot || !assignedSlots.has(rawSlot))
          ) {
            resolvedSeed = rawCandidate;
          } else {
            resolvedSeed = deriveLegacyFingerprintSeed(item.id, assignedSeeds);
          }
          assignedSeeds.add(resolvedSeed);
          assignedSlots.add(resolveFingerprintHardwareSlotIndex(resolvedSeed));
          const resolvedFpEnabled =
            typeof rawItem.fingerprintIsolationEnabled === 'boolean'
              ? rawItem.fingerprintIsolationEnabled
              : true;

          this.profiles.push({
            ...item,
            fingerprintSeed: resolvedSeed,
            fingerprintIsolationEnabled: resolvedFpEnabled,
            proxy: {
              mode: normalizedRelay ? 'chain' : 'single',
              protocol: item.proxy.protocol,
              host: item.proxy.host,
              port: item.proxy.port,
              ...(item.proxy.username ? { username: item.proxy.username } : {}),
              hasPassword: hasKeychainSecret,
              ...(normalizedRelay ? { relay: normalizedRelay } : {})
            },
            workspaceMounts: sanitizeStoredWorkspaceMountsOnLoad(rawItem.workspaceMounts)
          });
        }
        this.loaded = true;
        this.persistToDisk();
        return this.listProfiles();
      }
    }

    this.profiles = [];
    this.loaded = true;

    if (options.skipDefaultSeed) {
      return [];
    }

    return this.seedDefaultDemoProfiles({ liveMode: options.liveMode });
  }

  public async seedDefaultDemoProfiles(options: {
    liveMode: boolean;
  }): Promise<CageProfileDTO[]> {
    this.ensureLoaded();
    if (this.profiles.length > 0) {
      return this.listProfiles();
    }

    const defaultStartUrl = options.liveMode ? DEFAULT_NURTURE_START_URL : MOCK_INSPECT_URL;
    const cageAProxyInput: ProxyConfigInput = options.liveMode
      ? { proxyUrl: process.env.CAGE_A_PROXY?.trim() || '' }
      : { proxyUrl: 'mock://in' };
    const cageBProxyInput: ProxyConfigInput = options.liveMode
      ? { proxyUrl: process.env.CAGE_B_PROXY?.trim() || '' }
      : { proxyUrl: 'mock://us' };

    await this.createProfile({
      id: 'cage-a',
      name: 'Cage A (IN)',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      acceptLanguage: 'en-IN,en;q=0.9',
      startUrl: defaultStartUrl,
      proxy: cageAProxyInput
    });

    await this.createProfile({
      id: 'cage-b',
      name: 'Cage B (US)',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      acceptLanguage: 'en-US,en;q=0.9',
      startUrl: defaultStartUrl,
      proxy: cageBProxyInput
    });

    return this.listProfiles();
  }

  public listProfiles(): CageProfileDTO[] {
    this.ensureLoaded();
    return this.profiles.map((item) => this.toDTO(item));
  }

  public getProfile(cageId: CageId): CageProfileDTO | null {
    this.ensureLoaded();
    const found = this.profiles.find((p) => p.id === cageId);
    return found ? this.toDTO(found) : null;
  }

  public async createProfile(input: CreateCageProfileInput): Promise<CageProfileDTO> {
    this.ensureLoaded();

    const countryCode = input.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw new Error(`Invalid ISO-2 countryCode '${input.countryCode}'`);
    }

    const regionPreset = getRegionPreset(countryCode);
    const inferredRegion = inferRegionDefaultsFromCountry(countryCode, input.timezone);
    const id = input.id?.trim() || this.generateCageId(countryCode);
    if (!/^[a-zA-Z0-9_-]{2,48}$/.test(id)) {
      throw new Error(`Invalid profile id '${id}' (use 2-48 alphanumeric, '-' or '_' characters)`);
    }
    if (this.profiles.some((p) => p.id === id)) {
      throw new Error(`Cage profile '${id}' already exists`);
    }

    const name = input.name.trim();
    if (!name) {
      throw new Error('Cage profile name must not be empty');
    }

    const countryName = (input.countryName?.trim() || inferredRegion.countryName).trim();

    const timezone = (input.timezone?.trim() || inferredRegion.timezone || 'UTC').trim();
    if (!isValidIanaTimezone(timezone)) {
      throw new Error(`Invalid IANA timezone '${timezone}'`);
    }

    const locale = (input.locale?.trim() || inferredRegion.locale || 'en-US').trim();
    const cdpLocale =
      regionPreset && regionPreset.locale === locale
        ? regionPreset.cdpLocale
        : toCdpLocale(locale);
    const acceptLanguage = (
      input.acceptLanguage?.trim() ||
      (regionPreset && regionPreset.locale === locale
        ? regionPreset.acceptLanguage
        : buildAcceptLanguage(locale))
    ).trim();
    const startUrl = (
      input.startUrl?.trim() ||
      regionPreset?.defaultStartUrl ||
      DEFAULT_NURTURE_START_URL
    ).trim();

    const normalizedWorkspaces = normalizeWorkspaceMountsInput(input.workspaceMounts);
    const parsedProxy = parseProxyConfigInput(input.proxy);
    let hasPassword = false;
    if (parsedProxy.protocol !== 'mock' && parsedProxy.passwordProvided && parsedProxy.password) {
      await this.keychainStore.setProxyPassword(id, parsedProxy.password);
      hasPassword = true;
    } else {
      await this.keychainStore.deleteProxyPassword(id);
    }

    let storedRelay: StoredCageRelayProxy | undefined;
    if (parsedProxy.mode === 'chain' && parsedProxy.relay) {
      let hasRelayPassword = false;
      if (parsedProxy.relay.passwordProvided && parsedProxy.relay.password) {
        await this.keychainStore.setRelayProxyPassword(id, parsedProxy.relay.password);
        hasRelayPassword = true;
      } else {
        await this.keychainStore.deleteRelayProxyPassword(id);
      }
      storedRelay = {
        protocol: parsedProxy.relay.protocol,
        host: parsedProxy.relay.host,
        port: parsedProxy.relay.port,
        ...(parsedProxy.relay.username ? { username: parsedProxy.relay.username } : {}),
        hasPassword: hasRelayPassword
      };
    } else {
      await this.keychainStore.deleteRelayProxyPassword(id);
    }

    const existingSeeds = this.profiles.map((p) => p.fingerprintSeed);
    const existingSlots = new Set(
      existingSeeds.map((s) => resolveFingerprintHardwareSlotIndex(s))
    );
    const canAvoidSlotOnCreate =
      existingSlots.size < APPLE_SILICON_HARDWARE_PROFILES.length;
    let fingerprintSeed: string;
    if (input.fingerprintSeed !== undefined && input.fingerprintSeed.trim().length > 0) {
      if (!isValidFingerprintSeed(input.fingerprintSeed)) {
        throw new Error(
          `Invalid fingerprintSeed '${input.fingerprintSeed}' (expected 64-character hex string)`
        );
      }
      const candidate = input.fingerprintSeed.trim().toLowerCase();
      const candidateSlot = resolveFingerprintHardwareSlotIndex(candidate);
      fingerprintSeed =
        existingSeeds.includes(candidate) ||
        (canAvoidSlotOnCreate && existingSlots.has(candidateSlot))
          ? generateRandomFingerprintSeed(existingSeeds)
          : candidate;
    } else {
      fingerprintSeed = generateRandomFingerprintSeed(existingSeeds);
    }
    const fingerprintIsolationEnabled =
      typeof input.fingerprintIsolationEnabled === 'boolean'
        ? input.fingerprintIsolationEnabled
        : true;

    const now = new Date().toISOString();
    const stored: StoredCageProfile = {
      id,
      name,
      countryCode,
      countryName,
      flag: inferredRegion.flag || countryCodeToFlag(countryCode),
      timezone,
      locale,
      cdpLocale,
      acceptLanguage,
      startUrl,
      fingerprintSeed,
      fingerprintIsolationEnabled,
      proxy: {
        mode: storedRelay ? 'chain' : 'single',
        protocol: parsedProxy.protocol,
        host: parsedProxy.host,
        port: parsedProxy.port,
        ...(parsedProxy.username ? { username: parsedProxy.username } : {}),
        hasPassword,
        ...(storedRelay ? { relay: storedRelay } : {})
      },
      workspaceMounts: normalizedWorkspaces,
      createdAt: now,
      updatedAt: now
    };

    this.profiles.push(stored);
    this.persistToDisk();
    return this.toDTO(stored);
  }

  public async updateProfile(input: UpdateCageProfileInput): Promise<CageProfileDTO> {
    this.ensureLoaded();
    const idx = this.profiles.findIndex((p) => p.id === input.id);
    if (idx === -1) {
      throw new Error(`Cage profile '${input.id}' not found`);
    }

    const current = this.profiles[idx];
    const nextCountryCode = input.countryCode
      ? input.countryCode.trim().toUpperCase()
      : current.countryCode;
    if (!/^[A-Z]{2}$/.test(nextCountryCode)) {
      throw new Error(`Invalid ISO-2 countryCode '${nextCountryCode}'`);
    }

    const countryChanged = nextCountryCode !== current.countryCode;
    const regionPreset = getRegionPreset(nextCountryCode);
    const inferredRegion = inferRegionDefaultsFromCountry(nextCountryCode, input.timezone);

    const nextName = input.name !== undefined ? input.name.trim() : current.name;
    if (!nextName) {
      throw new Error('Cage profile name must not be empty');
    }

    const nextCountryName =
      input.countryName !== undefined
        ? input.countryName.trim() || inferredRegion.countryName
        : countryChanged
          ? inferredRegion.countryName
          : current.countryName || inferredRegion.countryName;

    const nextTimezone =
      input.timezone !== undefined
        ? input.timezone.trim()
        : countryChanged
          ? inferredRegion.timezone
          : current.timezone;
    if (!isValidIanaTimezone(nextTimezone)) {
      throw new Error(`Invalid IANA timezone '${nextTimezone}'`);
    }

    const nextLocale =
      input.locale !== undefined
        ? input.locale.trim()
        : countryChanged
          ? inferredRegion.locale
          : current.locale;
    const nextCdpLocale =
      regionPreset && regionPreset.locale === nextLocale
        ? regionPreset.cdpLocale
        : toCdpLocale(nextLocale);

    const nextAcceptLanguage =
      input.acceptLanguage !== undefined
        ? input.acceptLanguage.trim()
        : countryChanged
          ? inferredRegion.acceptLanguage
          : nextLocale !== current.locale
            ? buildAcceptLanguage(nextLocale)
            : current.acceptLanguage;

    let nextStartUrl =
      input.startUrl !== undefined ? input.startUrl.trim() || current.startUrl : current.startUrl;

    let nextProxy: StoredCageProfileProxy = {
      ...current.proxy,
      ...(current.proxy.relay ? { relay: { ...current.proxy.relay } } : {})
    };
    if (input.proxy) {
      const parsedProxy = parseProxyConfigInput(input.proxy);
      let hasPassword = current.proxy.hasPassword;

      if (
        parsedProxy.protocol !== 'mock' &&
        nextStartUrl.toLowerCase().includes('whoami.cage.test') &&
        input.startUrl === undefined
      ) {
        nextStartUrl = regionPreset?.defaultStartUrl ?? DEFAULT_NURTURE_START_URL;
      }

      if (parsedProxy.protocol === 'mock' || parsedProxy.clearPassword) {
        await this.keychainStore.deleteProxyPassword(current.id);
        hasPassword = false;
      } else if (parsedProxy.passwordProvided) {
        if (parsedProxy.password && parsedProxy.password.length > 0) {
          await this.keychainStore.setProxyPassword(current.id, parsedProxy.password);
          hasPassword = true;
        } else {
          await this.keychainStore.deleteProxyPassword(current.id);
          hasPassword = false;
        }
      }

      let nextRelay: StoredCageRelayProxy | undefined;
      if (parsedProxy.mode === 'chain' && parsedProxy.relay) {
        let hasRelayPassword = Boolean(current.proxy.relay?.hasPassword);
        if (parsedProxy.relay.clearPassword) {
          await this.keychainStore.deleteRelayProxyPassword(current.id);
          hasRelayPassword = false;
        } else if (parsedProxy.relay.passwordProvided) {
          if (parsedProxy.relay.password && parsedProxy.relay.password.length > 0) {
            await this.keychainStore.setRelayProxyPassword(current.id, parsedProxy.relay.password);
            hasRelayPassword = true;
          } else {
            await this.keychainStore.deleteRelayProxyPassword(current.id);
            hasRelayPassword = false;
          }
        }
        nextRelay = {
          protocol: parsedProxy.relay.protocol,
          host: parsedProxy.relay.host,
          port: parsedProxy.relay.port,
          ...(parsedProxy.relay.username ? { username: parsedProxy.relay.username } : {}),
          hasPassword: hasRelayPassword
        };
      } else {
        // Switching back to single-node mode: deterministically wipe any stored relay Keychain secret
        await this.keychainStore.deleteRelayProxyPassword(current.id);
      }

      nextProxy = {
        mode: nextRelay ? 'chain' : 'single',
        protocol: parsedProxy.protocol,
        host: parsedProxy.host,
        port: parsedProxy.port,
        ...(parsedProxy.username ? { username: parsedProxy.username } : {}),
        hasPassword,
        ...(nextRelay ? { relay: nextRelay } : {})
      };
    }

    const nextWorkspaceMounts =
      input.workspaceMounts !== undefined
        ? normalizeWorkspaceMountsInput(input.workspaceMounts)
        : current.workspaceMounts;

    const otherSeeds = this.profiles
      .filter((p) => p.id !== current.id)
      .map((p) => p.fingerprintSeed);
    let nextFingerprintSeed = current.fingerprintSeed;
    if (input.regenerateFingerprintSeed) {
      nextFingerprintSeed = generateRandomFingerprintSeed([...otherSeeds, current.fingerprintSeed]);
    } else if (input.fingerprintSeed !== undefined && input.fingerprintSeed.trim().length > 0) {
      if (!isValidFingerprintSeed(input.fingerprintSeed)) {
        throw new Error(
          `Invalid fingerprintSeed '${input.fingerprintSeed}' (expected 64-character hex string)`
        );
      }
      const candidate = input.fingerprintSeed.trim().toLowerCase();
      if (otherSeeds.includes(candidate)) {
        throw new Error(
          `Fingerprint seed collides with another existing cage profile; choose a unique 64-hex seed`
        );
      }
      nextFingerprintSeed = candidate;
    }
    const nextFingerprintIsolationEnabled =
      typeof input.fingerprintIsolationEnabled === 'boolean'
        ? input.fingerprintIsolationEnabled
        : current.fingerprintIsolationEnabled !== false;

    const updated: StoredCageProfile = {
      ...current,
      name: nextName,
      countryCode: nextCountryCode,
      countryName: nextCountryName,
      flag: inferredRegion.flag || countryCodeToFlag(nextCountryCode),
      timezone: nextTimezone,
      locale: nextLocale,
      cdpLocale: nextCdpLocale,
      acceptLanguage: nextAcceptLanguage,
      startUrl: nextStartUrl,
      fingerprintSeed: nextFingerprintSeed,
      fingerprintIsolationEnabled: nextFingerprintIsolationEnabled,
      proxy: nextProxy,
      workspaceMounts: nextWorkspaceMounts,
      updatedAt: new Date().toISOString()
    };

    this.profiles[idx] = updated;
    this.persistToDisk();
    return this.toDTO(updated);
  }

  public async resetFingerprintSeed(cageId: CageId): Promise<CageProfileDTO> {
    return this.updateProfile({
      id: cageId,
      regenerateFingerprintSeed: true
    });
  }

  public async deleteProfile(cageId: CageId): Promise<boolean> {
    this.ensureLoaded();
    const idx = this.profiles.findIndex((p) => p.id === cageId);
    if (idx === -1) {
      // Ensure orphaned keychain entries are still cleaned up if requested
      await this.keychainStore.deleteProxyPassword(cageId);
      await this.keychainStore.deleteRelayProxyPassword(cageId);
      return false;
    }

    this.profiles.splice(idx, 1);
    await this.keychainStore.deleteProxyPassword(cageId);
    await this.keychainStore.deleteRelayProxyPassword(cageId);
    this.persistToDisk();
    return true;
  }

  /**
   * Resolves both exit (`upstreamUrl`) and optional first-hop (`relayUrl`) proxy URLs in main-process
   * memory by fetching any secret passwords on-demand from macOS Keychain (`<id>` and `cage:<id>:relay`).
   * NEVER persist or return credential-bearing URLs to the renderer!
   */
  public async resolveUpstreamProxyEndpoints(
    cageId: CageId
  ): Promise<ResolvedCageProxyEndpoints> {
    this.ensureLoaded();
    const stored = this.profiles.find((p) => p.id === cageId);
    if (!stored) {
      throw new Error(`Cage profile '${cageId}' not found`);
    }

    let exitPassword: string | null = null;
    if (stored.proxy.protocol !== 'mock' && stored.proxy.hasPassword) {
      exitPassword = await this.keychainStore.getProxyPassword(stored.id);
    }

    const upstreamUrl = buildUpstreamProxyUrl(stored.proxy, exitPassword);

    if (stored.proxy.mode === 'chain' && stored.proxy.relay) {
      let relayPassword: string | null = null;
      if (stored.proxy.relay.hasPassword) {
        relayPassword = await this.keychainStore.getRelayProxyPassword(stored.id);
      }
      const relayUrl = buildUpstreamProxyUrl(stored.proxy.relay, relayPassword);
      return {
        upstreamUrl,
        relayUrl,
        redactedUrl: formatRedactedProxyChain(
          stored.proxy,
          stored.proxy.hasPassword,
          stored.proxy.relay,
          stored.proxy.relay.hasPassword
        )
      };
    }

    return {
      upstreamUrl,
      redactedUrl: formatRedactedProxyUrl(stored.proxy, stored.proxy.hasPassword)
    };
  }

  /**
   * Resolves the upstream proxy URL in main-process memory by fetching any secret password
   * on-demand from macOS Keychain. NEVER persist or return this string to the renderer!
   */
  public async resolveUpstreamProxyUrl(cageId: CageId): Promise<string> {
    const resolved = await this.resolveUpstreamProxyEndpoints(cageId);
    return resolved.upstreamUrl;
  }

  /**
   * Resolves an ephemeral draft proxy configuration (single-node or 2-hop chain) in memory
   * without writing anything to disk or Keychain. When editing an existing cage and a password
   * field is left blank while `hasPassword` is true, reuses the stored Keychain secret.
   */
  public async resolveDraftUpstreamProxyEndpoints(
    proxyInput: ProxyConfigInput,
    existingCageId?: CageId
  ): Promise<ResolvedCageProxyEndpoints> {
    const parsed = parseProxyConfigInput(proxyInput);
    const existing = existingCageId
      ? this.profiles.find((p) => p.id === existingCageId)
      : undefined;

    let exitSecret: string | null = null;
    let hasExitPassword = false;

    if (parsed.protocol !== 'mock') {
      if (parsed.passwordProvided && parsed.password) {
        exitSecret = parsed.password;
        hasExitPassword = true;
      } else if (!parsed.clearPassword && existingCageId && existing?.proxy.hasPassword) {
        exitSecret = await this.keychainStore.getProxyPassword(existingCageId);
        hasExitPassword = exitSecret !== null && exitSecret.length > 0;
      }
    }

    const upstreamUrl = buildUpstreamProxyUrl(parsed, exitSecret);

    if (parsed.mode === 'chain' && parsed.relay) {
      let relaySecret: string | null = null;
      let hasRelayPassword = false;
      if (parsed.relay.passwordProvided && parsed.relay.password) {
        relaySecret = parsed.relay.password;
        hasRelayPassword = true;
      } else if (
        !parsed.relay.clearPassword &&
        existingCageId &&
        existing?.proxy.relay?.hasPassword
      ) {
        relaySecret = await this.keychainStore.getRelayProxyPassword(existingCageId);
        hasRelayPassword = relaySecret !== null && relaySecret.length > 0;
      }
      const relayUrl = buildUpstreamProxyUrl(parsed.relay, relaySecret);
      return {
        upstreamUrl,
        relayUrl,
        redactedUrl: formatRedactedProxyChain(
          parsed,
          hasExitPassword,
          parsed.relay,
          hasRelayPassword
        )
      };
    }

    return {
      upstreamUrl,
      redactedUrl: formatRedactedProxyUrl(parsed, hasExitPassword)
    };
  }

  public async resolveDraftUpstreamProxyUrl(
    proxyInput: ProxyConfigInput,
    existingCageId?: CageId
  ): Promise<{ upstreamUrl: string; redactedUrl: string }> {
    const resolved = await this.resolveDraftUpstreamProxyEndpoints(proxyInput, existingCageId);
    return {
      upstreamUrl: resolved.upstreamUrl,
      redactedUrl: resolved.redactedUrl
    };
  }

  private toDTO(stored: StoredCageProfile): CageProfileDTO {
    const isChain = stored.proxy.mode === 'chain' && Boolean(stored.proxy.relay);
    const relay = isChain ? stored.proxy.relay : undefined;
    return {
      id: stored.id,
      name: stored.name,
      countryCode: stored.countryCode,
      countryName: stored.countryName,
      flag: stored.flag,
      timezone: stored.timezone,
      locale: stored.locale,
      cdpLocale: stored.cdpLocale,
      acceptLanguage: stored.acceptLanguage,
      startUrl: stored.startUrl,
      fingerprintSeed: stored.fingerprintSeed,
      fingerprintIsolationEnabled: stored.fingerprintIsolationEnabled !== false,
      proxy: {
        mode: isChain ? 'chain' : 'single',
        protocol: stored.proxy.protocol,
        host: stored.proxy.host,
        port: stored.proxy.port,
        ...(stored.proxy.username ? { username: stored.proxy.username } : {}),
        ...(relay
          ? {
              relay: {
                protocol: relay.protocol,
                host: relay.host,
                port: relay.port,
                ...(relay.username ? { username: relay.username } : {}),
                hasPassword: Boolean(relay.hasPassword)
              }
            }
          : {})
      },
      hasProxyPassword: stored.proxy.hasPassword,
      hasRelayProxyPassword: Boolean(relay?.hasPassword),
      redactedProxyUrl: formatRedactedProxyChain(
        stored.proxy,
        stored.proxy.hasPassword,
        relay,
        Boolean(relay?.hasPassword)
      ),
      workspaceMounts: (stored.workspaceMounts ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        hostPath: m.hostPath,
        readOnly: Boolean(m.readOnly)
      })),
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt
    };
  }

  private persistToDisk(): void {
    fs.mkdirSync(this.userDataDir, { recursive: true, mode: 0o700 });

    // Defense-in-depth assertion: verify zero secret fields exist before serializing to disk.
    const cleanProfiles: StoredCageProfile[] = this.profiles.map((p) => {
      if (p.proxy.host.includes('@')) {
        throw new Error(`Security invariant violation: proxy.host for '${p.id}' contains '@'`);
      }
      if (p.proxy.relay?.host.includes('@')) {
        throw new Error(
          `Security invariant violation: proxy.relay.host for '${p.id}' contains '@'`
        );
      }
      const isChain = p.proxy.mode === 'chain' && Boolean(p.proxy.relay);
      return {
        id: p.id,
        name: p.name,
        countryCode: p.countryCode,
        countryName: p.countryName,
        flag: p.flag,
        timezone: p.timezone,
        locale: p.locale,
        cdpLocale: p.cdpLocale,
        acceptLanguage: p.acceptLanguage,
        startUrl: p.startUrl,
        fingerprintSeed: p.fingerprintSeed,
        fingerprintIsolationEnabled: p.fingerprintIsolationEnabled !== false,
        proxy: {
          mode: isChain ? 'chain' : 'single',
          protocol: p.proxy.protocol,
          host: p.proxy.host,
          port: p.proxy.port,
          ...(p.proxy.username ? { username: p.proxy.username } : {}),
          hasPassword: Boolean(p.proxy.hasPassword),
          ...(isChain && p.proxy.relay
            ? {
                relay: {
                  protocol: p.proxy.relay.protocol,
                  host: p.proxy.relay.host,
                  port: p.proxy.relay.port,
                  ...(p.proxy.relay.username ? { username: p.proxy.relay.username } : {}),
                  hasPassword: Boolean(p.proxy.relay.hasPassword)
                }
              }
            : {})
        },
        workspaceMounts: (p.workspaceMounts ?? []).map((m) => ({
          id: m.id,
          name: m.name,
          hostPath: m.hostPath,
          readOnly: Boolean(m.readOnly)
        })),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt
      };
    });

    const payload: ProfilesDiskFile = {
      schemaVersion: 1,
      profiles: cleanProfiles
    };
    const serialized = JSON.stringify(payload, null, 2) + '\n';
    const tmpPath = `${this.profilesFilePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, this.profilesFilePath);
  }

  private generateCageId(countryCode: string): string {
    const suffix = crypto.randomBytes(3).toString('hex');
    return `cage-${countryCode.toLowerCase()}-${suffix}`;
  }

  private ensureLoaded(): void {
    if (!this.loaded) {
      throw new Error('CageProfileStore has not been initialized yet');
    }
  }
}
