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
  type ProxyHopSource,
  type ProxyProtocol,
  type ProxyRoutingMode,
  type RelayProxyConfigInput,
  type RelayProxyProtocol,
  type UpdateCageProfileInput,
  type WorkspaceMount,
  type WorkspaceMountInput
} from '../shared/types';
import type { KeychainSecretStore } from './keychainSecretStore';
import type {
  ManagedMihomoService,
  MihomoHopSpec,
  MihomoRouteSpec
} from './managedMihomoService';
import type { ProxyNodePoolService } from './proxyNodePoolService';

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
  exitSource?: ProxyHopSource;
  exitNodeId?: string;
  exitNodeName?: string;
  exitNodeProtocol?: string;
  relaySource?: ProxyHopSource;
  relayNodeId?: string;
  relayNodeName?: string;
  relayNodeProtocol?: string;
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
  exitSource: ProxyHopSource;
  exitNodeId?: string;
  exitNodeName?: string;
  exitNodeProtocol?: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  passwordProvided: boolean;
  password?: string;
  clearPassword: boolean;
  relaySource: ProxyHopSource;
  relayNodeId?: string;
  relayNodeName?: string;
  relayNodeProtocol?: string;
  relay?: ParsedRelayProxyInput;
}

export interface ResolvedCageProxyEndpoints {
  upstreamUrl: string;
  relayUrl?: string;
  redactedUrl: string;
  releaseEphemeral?: () => Promise<void>;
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

export function formatPoolHopRedactedLabel(
  nodeName?: string,
  nodeId?: string,
  nodeProtocol?: string
): string {
  const label = (nodeName ?? '').trim() || (nodeId ?? '').trim() || '未知节点';
  const proto = (nodeProtocol ?? '').trim();
  return `[节点池] ${label}${proto ? ` (${proto.toUpperCase()})` : ''}`;
}

export function formatStoredProxyRedactedDisplay(proxy: StoredCageProfileProxy): string {
  const isPoolExit = proxy.exitSource === 'pool' && Boolean(proxy.exitNodeId);
  const isChain =
    proxy.mode === 'chain' &&
    Boolean((proxy.relaySource === 'pool' && proxy.relayNodeId) || proxy.relay);
  const isPoolRelay =
    isChain && proxy.relaySource === 'pool' && Boolean(proxy.relayNodeId);

  if (!isPoolExit && !isPoolRelay) {
    return formatRedactedProxyChain(
      proxy,
      proxy.hasPassword,
      isChain ? proxy.relay : undefined,
      Boolean(proxy.relay?.hasPassword)
    );
  }

  const exitText = isPoolExit
    ? formatPoolHopRedactedLabel(
        proxy.exitNodeName,
        proxy.exitNodeId,
        proxy.exitNodeProtocol
      )
    : formatRedactedProxyUrl(proxy, proxy.hasPassword);

  if (!isChain) {
    return exitText;
  }

  const relayText = isPoolRelay
    ? formatPoolHopRedactedLabel(
        proxy.relayNodeName,
        proxy.relayNodeId,
        proxy.relayNodeProtocol
      )
    : proxy.relay
      ? formatRedactedProxyUrl(proxy.relay, Boolean(proxy.relay.hasPassword))
      : '[未知中转]';

  return `${relayText} → ${exitText}`;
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
): Omit<
  ParsedProxyInput,
  | 'mode'
  | 'exitSource'
  | 'exitNodeId'
  | 'exitNodeName'
  | 'exitNodeProtocol'
  | 'relaySource'
  | 'relayNodeId'
  | 'relayNodeName'
  | 'relayNodeProtocol'
  | 'relay'
> {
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
  const exitSource: ProxyHopSource = input.exitSource === 'pool' ? 'pool' : 'manual';
  const relaySource: ProxyHopSource = input.relaySource === 'pool' ? 'pool' : 'manual';
  const mode: ProxyRoutingMode =
    input.mode === 'chain' || input.mode === 'single'
      ? input.mode
      : input.relay || (relaySource === 'pool' && input.relayNodeId?.trim())
        ? 'chain'
        : 'single';

  let parsedExit: Omit<
    ParsedProxyInput,
    | 'mode'
    | 'exitSource'
    | 'exitNodeId'
    | 'exitNodeName'
    | 'exitNodeProtocol'
    | 'relaySource'
    | 'relayNodeId'
    | 'relayNodeName'
    | 'relayNodeProtocol'
    | 'relay'
  >;
  let exitNodeId: string | undefined;
  let exitNodeName: string | undefined;
  let exitNodeProtocol: string | undefined;

  if (exitSource === 'pool') {
    exitNodeId = (input.exitNodeId ?? '').trim();
    if (!exitNodeId) {
      throw new Error('选择节点池出口模式时，必须指定有效的出口节点 (exitNodeId)');
    }
    exitNodeName = input.exitNodeName?.trim() || undefined;
    exitNodeProtocol = input.exitNodeProtocol?.trim() || undefined;
    const rawFallbackHost = (input.host ?? '').trim();
    const safeHost =
      rawFallbackHost && !rawFallbackHost.includes('@') && !/[\s/\\]/.test(rawFallbackHost)
        ? rawFallbackHost
        : 'pool.node';
    const rawPort = Number(input.port);
    const safePort =
      Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 443;
    parsedExit = {
      protocol: 'socks5',
      host: safeHost,
      port: safePort,
      username: undefined,
      passwordProvided: false,
      password: undefined,
      clearPassword: true
    };
  } else {
    parsedExit = parseSingleHopProxyInput(input);
  }

  if (mode === 'chain') {
    if (exitSource === 'manual' && parsedExit.protocol === 'mock') {
      throw new Error('Chain proxy mode requires a SOCKS5 or HTTP exit proxy endpoint');
    }
    if (relaySource === 'pool') {
      const relayNodeId = (input.relayNodeId ?? '').trim();
      if (!relayNodeId) {
        throw new Error('链式代理选择节点池中转时，必须指定有效的中转节点 (relayNodeId)');
      }
      if (exitSource === 'pool' && exitNodeId === relayNodeId) {
        throw new Error('链式代理的中转节点与出口节点不能选择同一个节点');
      }
      return {
        mode: 'chain',
        exitSource,
        ...(exitNodeId ? { exitNodeId } : {}),
        ...(exitNodeName ? { exitNodeName } : {}),
        ...(exitNodeProtocol ? { exitNodeProtocol } : {}),
        ...parsedExit,
        relaySource: 'pool',
        relayNodeId,
        ...(input.relayNodeName?.trim() ? { relayNodeName: input.relayNodeName.trim() } : {}),
        ...(input.relayNodeProtocol?.trim()
          ? { relayNodeProtocol: input.relayNodeProtocol.trim() }
          : {})
      };
    }

    if (!input.relay) {
      throw new Error('Chain proxy mode requires first-hop relay proxy configuration');
    }
    const parsedRelay = parseRelayProxyConfigInput(input.relay);
    return {
      mode: 'chain',
      exitSource,
      ...(exitNodeId ? { exitNodeId } : {}),
      ...(exitNodeName ? { exitNodeName } : {}),
      ...(exitNodeProtocol ? { exitNodeProtocol } : {}),
      ...parsedExit,
      relaySource: 'manual',
      relay: parsedRelay
    };
  }

  return {
    mode: 'single',
    exitSource,
    ...(exitNodeId ? { exitNodeId } : {}),
    ...(exitNodeName ? { exitNodeName } : {}),
    ...(exitNodeProtocol ? { exitNodeProtocol } : {}),
    ...parsedExit,
    relaySource: 'manual'
  };
}

export interface CageProfileStoreOptions {
  userDataDir: string;
  keychainStore: KeychainSecretStore;
  poolService?: ProxyNodePoolService;
  mihomoService?: ManagedMihomoService;
}

export class CageProfileStore {
  public readonly userDataDir: string;
  public readonly profilesFilePath: string;
  public readonly keychainStore: KeychainSecretStore;
  private poolService?: ProxyNodePoolService;
  private mihomoService?: ManagedMihomoService;

  private profiles: StoredCageProfile[] = [];
  private loaded = false;

  constructor(options: CageProfileStoreOptions) {
    this.userDataDir = path.resolve(options.userDataDir);
    this.profilesFilePath = path.join(this.userDataDir, 'profiles.json');
    this.keychainStore = options.keychainStore;
    this.poolService = options.poolService;
    this.mihomoService = options.mihomoService;
  }

  public attachProxyPoolServices(services: {
    poolService: ProxyNodePoolService;
    mihomoService: ManagedMihomoService;
  }): void {
    this.poolService = services.poolService;
    this.mihomoService = services.mihomoService;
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
          const rawProxy = item.proxy as Partial<StoredCageProfileProxy>;
          const exitSource: ProxyHopSource =
            rawProxy.exitSource === 'pool' &&
            typeof rawProxy.exitNodeId === 'string' &&
            rawProxy.exitNodeId.trim().length > 0
              ? 'pool'
              : 'manual';
          const hasKeychainSecret =
            exitSource === 'manual'
              ? await this.keychainStore.hasProxyPassword(item.id)
              : false;

          const rawRelay = rawProxy.relay;
          const hasPoolRelay =
            rawProxy.relaySource === 'pool' &&
            typeof rawProxy.relayNodeId === 'string' &&
            rawProxy.relayNodeId.trim().length > 0;
          const hasManualRelay = Boolean(
            rawRelay &&
              (rawRelay.protocol === 'socks5' || rawRelay.protocol === 'http') &&
              typeof rawRelay.host === 'string' &&
              rawRelay.host.trim().length > 0 &&
              Number.isInteger(rawRelay.port) &&
              rawRelay.port >= 1 &&
              rawRelay.port <= 65535
          );
          const isChain =
            (rawProxy.mode === 'chain' || (!rawProxy.mode && (hasPoolRelay || hasManualRelay))) &&
            (hasPoolRelay || hasManualRelay);

          let normalizedRelay: StoredCageRelayProxy | undefined;
          const relaySource: ProxyHopSource =
            isChain && hasPoolRelay ? 'pool' : 'manual';
          if (isChain && relaySource === 'manual' && rawRelay) {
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

          const liveExitNode =
            exitSource === 'pool' && rawProxy.exitNodeId
              ? this.poolService?.getNodeSummaryById(rawProxy.exitNodeId.trim()) ?? null
              : null;
          const liveRelayNode =
            isChain && relaySource === 'pool' && rawProxy.relayNodeId
              ? this.poolService?.getNodeSummaryById(rawProxy.relayNodeId.trim()) ?? null
              : null;

          this.profiles.push({
            ...item,
            fingerprintSeed: resolvedSeed,
            fingerprintIsolationEnabled: resolvedFpEnabled,
            proxy: {
              mode: isChain ? 'chain' : 'single',
              protocol:
                rawProxy.protocol === 'http' ||
                rawProxy.protocol === 'mock' ||
                rawProxy.protocol === 'socks5'
                  ? rawProxy.protocol
                  : 'socks5',
              host:
                typeof rawProxy.host === 'string' && rawProxy.host.trim()
                  ? rawProxy.host.trim()
                  : liveExitNode?.serverMasked || 'pool.node',
              port:
                typeof rawProxy.port === 'number' && Number.isFinite(rawProxy.port)
                  ? rawProxy.port
                  : liveExitNode?.port || 443,
              ...(exitSource === 'manual' && rawProxy.username
                ? { username: rawProxy.username }
                : {}),
              hasPassword: hasKeychainSecret,
              exitSource,
              ...(exitSource === 'pool' && rawProxy.exitNodeId
                ? {
                    exitNodeId: rawProxy.exitNodeId.trim(),
                    ...(liveExitNode?.name || rawProxy.exitNodeName
                      ? { exitNodeName: liveExitNode?.name || rawProxy.exitNodeName }
                      : {}),
                    ...(liveExitNode?.type || rawProxy.exitNodeProtocol
                      ? { exitNodeProtocol: liveExitNode?.type || rawProxy.exitNodeProtocol }
                      : {})
                  }
                : {}),
              ...(isChain
                ? {
                    relaySource,
                    ...(relaySource === 'pool' && rawProxy.relayNodeId
                      ? {
                          relayNodeId: rawProxy.relayNodeId.trim(),
                          ...(liveRelayNode?.name || rawProxy.relayNodeName
                            ? { relayNodeName: liveRelayNode?.name || rawProxy.relayNodeName }
                            : {}),
                          ...(liveRelayNode?.type || rawProxy.relayNodeProtocol
                            ? {
                                relayNodeProtocol:
                                  liveRelayNode?.type || rawProxy.relayNodeProtocol
                              }
                            : {})
                        }
                      : {}),
                    ...(normalizedRelay ? { relay: normalizedRelay } : {})
                  }
                : {})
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
    const resolvedSnapshots = this.resolvePoolNodeDisplaySnapshots(parsedProxy, true);

    let hasPassword = false;
    if (
      parsedProxy.exitSource === 'manual' &&
      parsedProxy.protocol !== 'mock' &&
      parsedProxy.passwordProvided &&
      parsedProxy.password
    ) {
      await this.keychainStore.setProxyPassword(id, parsedProxy.password);
      hasPassword = true;
    } else {
      await this.keychainStore.deleteProxyPassword(id);
    }

    let storedRelay: StoredCageRelayProxy | undefined;
    const isChainMode =
      parsedProxy.mode === 'chain' &&
      Boolean(
        (parsedProxy.relaySource === 'pool' && parsedProxy.relayNodeId) ||
          parsedProxy.relay
      );

    if (isChainMode && parsedProxy.relaySource === 'manual' && parsedProxy.relay) {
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
        mode: isChainMode ? 'chain' : 'single',
        protocol: parsedProxy.protocol,
        host: resolvedSnapshots.exitHost ?? parsedProxy.host,
        port: resolvedSnapshots.exitPort ?? parsedProxy.port,
        ...(parsedProxy.exitSource === 'manual' && parsedProxy.username
          ? { username: parsedProxy.username }
          : {}),
        hasPassword,
        exitSource: parsedProxy.exitSource,
        ...(parsedProxy.exitSource === 'pool' && parsedProxy.exitNodeId
          ? {
              exitNodeId: parsedProxy.exitNodeId,
              ...(resolvedSnapshots.exitNodeName
                ? { exitNodeName: resolvedSnapshots.exitNodeName }
                : {}),
              ...(resolvedSnapshots.exitNodeProtocol
                ? { exitNodeProtocol: resolvedSnapshots.exitNodeProtocol }
                : {})
            }
          : {}),
        ...(isChainMode
          ? {
              relaySource: parsedProxy.relaySource,
              ...(parsedProxy.relaySource === 'pool' && parsedProxy.relayNodeId
                ? {
                    relayNodeId: parsedProxy.relayNodeId,
                    ...(resolvedSnapshots.relayNodeName
                      ? { relayNodeName: resolvedSnapshots.relayNodeName }
                      : {}),
                    ...(resolvedSnapshots.relayNodeProtocol
                      ? { relayNodeProtocol: resolvedSnapshots.relayNodeProtocol }
                      : {})
                  }
                : {}),
              ...(storedRelay ? { relay: storedRelay } : {})
            }
          : {})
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
      const resolvedSnapshots = this.resolvePoolNodeDisplaySnapshots(parsedProxy, true);
      let hasPassword = current.proxy.hasPassword;

      if (
        (parsedProxy.exitSource === 'pool' || parsedProxy.protocol !== 'mock') &&
        nextStartUrl.toLowerCase().includes('whoami.cage.test') &&
        input.startUrl === undefined
      ) {
        nextStartUrl = regionPreset?.defaultStartUrl ?? DEFAULT_NURTURE_START_URL;
      }

      if (
        parsedProxy.exitSource === 'pool' ||
        parsedProxy.protocol === 'mock' ||
        parsedProxy.clearPassword
      ) {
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

      const isChainMode =
        parsedProxy.mode === 'chain' &&
        Boolean(
          (parsedProxy.relaySource === 'pool' && parsedProxy.relayNodeId) ||
            parsedProxy.relay
        );

      let nextRelay: StoredCageRelayProxy | undefined;
      if (isChainMode && parsedProxy.relaySource === 'manual' && parsedProxy.relay) {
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
        // Switching back to single-node mode or pool-relay mode: deterministically wipe manual relay Keychain secret
        await this.keychainStore.deleteRelayProxyPassword(current.id);
      }

      // If updated profile no longer uses any pool hop, release any bound mihomo route for this cage
      const usesPoolNow =
        parsedProxy.exitSource === 'pool' ||
        (isChainMode && parsedProxy.relaySource === 'pool');
      if (!usesPoolNow && this.mihomoService) {
        await this.mihomoService.releaseCageRoute(current.id);
      }

      nextProxy = {
        mode: isChainMode ? 'chain' : 'single',
        protocol: parsedProxy.protocol,
        host: resolvedSnapshots.exitHost ?? parsedProxy.host,
        port: resolvedSnapshots.exitPort ?? parsedProxy.port,
        ...(parsedProxy.exitSource === 'manual' && parsedProxy.username
          ? { username: parsedProxy.username }
          : {}),
        hasPassword,
        exitSource: parsedProxy.exitSource,
        ...(parsedProxy.exitSource === 'pool' && parsedProxy.exitNodeId
          ? {
              exitNodeId: parsedProxy.exitNodeId,
              ...(resolvedSnapshots.exitNodeName
                ? { exitNodeName: resolvedSnapshots.exitNodeName }
                : {}),
              ...(resolvedSnapshots.exitNodeProtocol
                ? { exitNodeProtocol: resolvedSnapshots.exitNodeProtocol }
                : {})
            }
          : {}),
        ...(isChainMode
          ? {
              relaySource: parsedProxy.relaySource,
              ...(parsedProxy.relaySource === 'pool' && parsedProxy.relayNodeId
                ? {
                    relayNodeId: parsedProxy.relayNodeId,
                    ...(resolvedSnapshots.relayNodeName
                      ? { relayNodeName: resolvedSnapshots.relayNodeName }
                      : {}),
                    ...(resolvedSnapshots.relayNodeProtocol
                      ? { relayNodeProtocol: resolvedSnapshots.relayNodeProtocol }
                      : {})
                  }
                : {}),
              ...(nextRelay ? { relay: nextRelay } : {})
            }
          : {})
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
      // Ensure orphaned keychain entries & mihomo routes are still cleaned up if requested
      await this.mihomoService?.releaseCageRoute(cageId);
      await this.keychainStore.deleteProxyPassword(cageId);
      await this.keychainStore.deleteRelayProxyPassword(cageId);
      return false;
    }

    this.profiles.splice(idx, 1);
    await this.mihomoService?.releaseCageRoute(cageId);
    await this.keychainStore.deleteProxyPassword(cageId);
    await this.keychainStore.deleteRelayProxyPassword(cageId);
    this.persistToDisk();
    return true;
  }

  /**
   * Step 6.2: Atomically creates or updates a `CageProfile` from a verified `.gulucage` snapshot,
   * preserving its exact `id`, `fingerprintSeed`, `fingerprintIsolationEnabled`, `createdAt`, and `updatedAt`,
   * writing manual proxy/relay secrets into this Mac's Keychain, and skipping any workspace mounts
   * whose `hostPath` does not exist on the target Mac.
   */
  public async upsertSyncedProfile(params: {
    profile: CageProfileDTO;
    includeProxySecrets: boolean;
    exitPassword?: string | null;
    relayPassword?: string | null;
  }): Promise<{ profile: CageProfileDTO; skippedWorkspaceMounts: string[] }> {
    this.ensureLoaded();

    const incoming = params.profile;
    const id = (incoming.id ?? '').trim();
    if (!/^[a-zA-Z0-9_-]{2,48}$/.test(id)) {
      throw new Error(`Invalid synced cage profile id '${id}'`);
    }

    const countryCode = (incoming.countryCode ?? '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw new Error(`Invalid synced ISO-2 countryCode '${incoming.countryCode}'`);
    }

    const name = (incoming.name ?? '').trim();
    if (!name) {
      throw new Error('Synced cage profile name must not be empty');
    }

    const regionPreset = getRegionPreset(countryCode);
    const inferredRegion = inferRegionDefaultsFromCountry(countryCode, incoming.timezone);
    const countryName = (incoming.countryName?.trim() || inferredRegion.countryName).trim();

    const timezone = (incoming.timezone?.trim() || inferredRegion.timezone || 'UTC').trim();
    if (!isValidIanaTimezone(timezone)) {
      throw new Error(`Invalid synced IANA timezone '${timezone}'`);
    }

    const locale = (incoming.locale?.trim() || inferredRegion.locale || 'en-US').trim();
    const cdpLocale =
      regionPreset && regionPreset.locale === locale
        ? regionPreset.cdpLocale
        : toCdpLocale(locale);
    const acceptLanguage = (
      incoming.acceptLanguage?.trim() ||
      (regionPreset && regionPreset.locale === locale
        ? regionPreset.acceptLanguage
        : buildAcceptLanguage(locale))
    ).trim();
    const startUrl = (
      incoming.startUrl?.trim() ||
      regionPreset?.defaultStartUrl ||
      DEFAULT_NURTURE_START_URL
    ).trim();

    // Preserve exact 64-hex fingerprintSeed across Macs so Canvas/WebGL/Audio & Apple Silicon slot stay 100% identical!
    const existingIdx = this.profiles.findIndex((p) => p.id === id);
    const existingStored = existingIdx >= 0 ? this.profiles[existingIdx] : null;

    let fingerprintSeed: string;
    if (incoming.fingerprintSeed && incoming.fingerprintSeed.trim().length > 0) {
      if (!isValidFingerprintSeed(incoming.fingerprintSeed)) {
        throw new Error(
          `Invalid synced fingerprintSeed '${incoming.fingerprintSeed}' (expected 64-character hex string)`
        );
      }
      fingerprintSeed = incoming.fingerprintSeed.trim().toLowerCase();
    } else if (existingStored?.fingerprintSeed) {
      fingerprintSeed = existingStored.fingerprintSeed;
    } else {
      fingerprintSeed = deriveLegacyFingerprintSeed(
        id,
        this.profiles.map((p) => p.fingerprintSeed)
      );
    }

    const fingerprintIsolationEnabled =
      typeof incoming.fingerprintIsolationEnabled === 'boolean'
        ? incoming.fingerprintIsolationEnabled
        : true;

    const validWorkspaceInputs: WorkspaceMountInput[] = [];
    const skippedWorkspaceMounts: string[] = [];
    for (const m of incoming.workspaceMounts ?? []) {
      if (!m || typeof m.hostPath !== 'string' || !m.hostPath.trim()) {
        continue;
      }
      try {
        const canonical = validateAndCanonicalizeWorkspaceHostPath(m.hostPath);
        validWorkspaceInputs.push({
          id: m.id,
          name: m.name,
          hostPath: canonical,
          readOnly: Boolean(m.readOnly)
        });
      } catch {
        skippedWorkspaceMounts.push(m.hostPath);
      }
    }
    const normalizedWorkspaces = normalizeWorkspaceMountsInput(validWorkspaceInputs);

    const rawProxy = incoming.proxy;
    if (!rawProxy || typeof rawProxy !== 'object') {
      throw new Error(`Synced cage '${id}' is missing proxy configuration`);
    }

    const proxyInput: ProxyConfigInput = {
      mode: rawProxy.mode === 'chain' ? 'chain' : 'single',
      protocol: rawProxy.protocol,
      host: rawProxy.host,
      port: rawProxy.port,
      ...(rawProxy.username ? { username: rawProxy.username } : {}),
      exitSource: rawProxy.exitSource === 'pool' ? 'pool' : 'manual',
      ...(rawProxy.exitNodeId ? { exitNodeId: rawProxy.exitNodeId } : {}),
      ...(rawProxy.exitNodeName ? { exitNodeName: rawProxy.exitNodeName } : {}),
      ...(rawProxy.exitNodeProtocol ? { exitNodeProtocol: rawProxy.exitNodeProtocol } : {}),
      ...(rawProxy.mode === 'chain'
        ? {
            relaySource: rawProxy.relaySource === 'pool' ? 'pool' : 'manual',
            ...(rawProxy.relayNodeId ? { relayNodeId: rawProxy.relayNodeId } : {}),
            ...(rawProxy.relayNodeName ? { relayNodeName: rawProxy.relayNodeName } : {}),
            ...(rawProxy.relayNodeProtocol
              ? { relayNodeProtocol: rawProxy.relayNodeProtocol }
              : {}),
            ...(rawProxy.relay
              ? {
                  relay: {
                    protocol: rawProxy.relay.protocol,
                    host: rawProxy.relay.host,
                    port: rawProxy.relay.port,
                    ...(rawProxy.relay.username ? { username: rawProxy.relay.username } : {})
                  }
                }
              : {})
          }
        : {})
    };

    const parsedProxy = parseProxyConfigInput(proxyInput);
    // Allow non-strict pool presence only when `includeProxySecrets` was explicitly unchecked by user
    const resolvedSnapshots = this.resolvePoolNodeDisplaySnapshots(
      parsedProxy,
      params.includeProxySecrets
    );

    let hasPassword = false;
    if (parsedProxy.exitSource === 'manual' && parsedProxy.protocol !== 'mock') {
      if (params.includeProxySecrets) {
        if (params.exitPassword && params.exitPassword.length > 0) {
          await this.keychainStore.setProxyPassword(id, params.exitPassword);
          hasPassword = true;
        } else {
          await this.keychainStore.deleteProxyPassword(id);
          hasPassword = false;
        }
      } else if (existingStored) {
        hasPassword = Boolean(existingStored.proxy.hasPassword);
      } else {
        await this.keychainStore.deleteProxyPassword(id);
        hasPassword = false;
      }
    } else {
      await this.keychainStore.deleteProxyPassword(id);
      hasPassword = false;
    }

    const isChainMode =
      parsedProxy.mode === 'chain' &&
      Boolean(
        (parsedProxy.relaySource === 'pool' && parsedProxy.relayNodeId) ||
          parsedProxy.relay
      );

    let storedRelay: StoredCageRelayProxy | undefined;
    if (isChainMode && parsedProxy.relaySource === 'manual' && parsedProxy.relay) {
      let hasRelayPassword = false;
      if (params.includeProxySecrets) {
        if (params.relayPassword && params.relayPassword.length > 0) {
          await this.keychainStore.setRelayProxyPassword(id, params.relayPassword);
          hasRelayPassword = true;
        } else {
          await this.keychainStore.deleteRelayProxyPassword(id);
          hasRelayPassword = false;
        }
      } else if (existingStored?.proxy.relay) {
        hasRelayPassword = Boolean(existingStored.proxy.relay.hasPassword);
      } else {
        await this.keychainStore.deleteRelayProxyPassword(id);
        hasRelayPassword = false;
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

    await this.mihomoService?.releaseCageRoute(id);

    const nowIso = new Date().toISOString();
    const createdAt =
      typeof incoming.createdAt === 'string' && !Number.isNaN(Date.parse(incoming.createdAt))
        ? incoming.createdAt
        : existingStored?.createdAt ?? nowIso;
    const updatedAt =
      typeof incoming.updatedAt === 'string' && !Number.isNaN(Date.parse(incoming.updatedAt))
        ? incoming.updatedAt
        : nowIso;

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
        mode: isChainMode ? 'chain' : 'single',
        protocol: parsedProxy.protocol,
        host: resolvedSnapshots.exitHost ?? parsedProxy.host,
        port: resolvedSnapshots.exitPort ?? parsedProxy.port,
        ...(parsedProxy.exitSource === 'manual' && parsedProxy.username
          ? { username: parsedProxy.username }
          : {}),
        hasPassword,
        exitSource: parsedProxy.exitSource,
        ...(parsedProxy.exitSource === 'pool' && parsedProxy.exitNodeId
          ? {
              exitNodeId: parsedProxy.exitNodeId,
              ...(resolvedSnapshots.exitNodeName
                ? { exitNodeName: resolvedSnapshots.exitNodeName }
                : {}),
              ...(resolvedSnapshots.exitNodeProtocol
                ? { exitNodeProtocol: resolvedSnapshots.exitNodeProtocol }
                : {})
            }
          : {}),
        ...(isChainMode
          ? {
              relaySource: parsedProxy.relaySource,
              ...(parsedProxy.relaySource === 'pool' && parsedProxy.relayNodeId
                ? {
                    relayNodeId: parsedProxy.relayNodeId,
                    ...(resolvedSnapshots.relayNodeName
                      ? { relayNodeName: resolvedSnapshots.relayNodeName }
                      : {}),
                    ...(resolvedSnapshots.relayNodeProtocol
                      ? { relayNodeProtocol: resolvedSnapshots.relayNodeProtocol }
                      : {})
                  }
                : {}),
              ...(storedRelay ? { relay: storedRelay } : {})
            }
          : {})
      },
      workspaceMounts: normalizedWorkspaces,
      createdAt,
      updatedAt
    };

    if (existingIdx >= 0) {
      this.profiles[existingIdx] = stored;
    } else {
      this.profiles.push(stored);
    }
    this.persistToDisk();

    return {
      profile: this.toDTO(stored),
      skippedWorkspaceMounts
    };
  }

  private resolvePoolNodeDisplaySnapshots(
    parsed: ParsedProxyInput,
    strictRequirePresent: boolean
  ): {
    exitNodeName?: string;
    exitNodeProtocol?: string;
    exitHost?: string;
    exitPort?: number;
    relayNodeName?: string;
    relayNodeProtocol?: string;
  } {
    let exitNodeName = parsed.exitNodeName;
    let exitNodeProtocol = parsed.exitNodeProtocol;
    let exitHost: string | undefined;
    let exitPort: number | undefined;
    let relayNodeName = parsed.relayNodeName;
    let relayNodeProtocol = parsed.relayNodeProtocol;

    if (parsed.exitSource === 'pool' && parsed.exitNodeId) {
      if (this.poolService) {
        const node = this.poolService.getNodeSummaryById(parsed.exitNodeId);
        if (!node && strictRequirePresent) {
          throw new Error(
            `所选出口节点「${exitNodeName || parsed.exitNodeId}」不在当前节点池中，请重新选择代理节点`
          );
        }
        if (node) {
          exitNodeName = node.name;
          exitNodeProtocol = node.type;
          exitHost = node.serverMasked || 'pool.node';
          exitPort = node.port || 443;
        }
      }
    }

    if (parsed.mode === 'chain' && parsed.relaySource === 'pool' && parsed.relayNodeId) {
      if (this.poolService) {
        const rNode = this.poolService.getNodeSummaryById(parsed.relayNodeId);
        if (!rNode && strictRequirePresent) {
          throw new Error(
            `所选前置中转节点「${relayNodeName || parsed.relayNodeId}」不在当前节点池中，请重新选择中转节点`
          );
        }
        if (rNode) {
          relayNodeName = rNode.name;
          relayNodeProtocol = rNode.type;
        }
      }
    }

    return {
      exitNodeName,
      exitNodeProtocol,
      exitHost,
      exitPort,
      relayNodeName,
      relayNodeProtocol
    };
  }

  /**
   * Resolves both exit (`upstreamUrl`) and optional first-hop (`relayUrl`) proxy URLs in main-process
   * memory by fetching any secret passwords on-demand from macOS Keychain (`<id>` and `cage:<id>:relay`),
   * OR lazily binding an isolated `IN-USER` loopback SOCKS5 route on `ManagedMihomoService` when any hop
   * uses an imported Node Pool node (`exitSource === 'pool'` or `relaySource === 'pool'`).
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

    const isPoolExit =
      stored.proxy.exitSource === 'pool' && Boolean(stored.proxy.exitNodeId);
    const isPoolRelay =
      stored.proxy.mode === 'chain' &&
      stored.proxy.relaySource === 'pool' &&
      Boolean(stored.proxy.relayNodeId);

    // Pure manual path (single manual node OR manual relay -> manual exit): ZERO mihomo process overhead!
    if (!isPoolExit && !isPoolRelay) {
      if (this.mihomoService) {
        await this.mihomoService.releaseCageRoute(stored.id);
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

    if (!this.poolService || !this.mihomoService) {
      throw new Error('内置 mihomo 节点池服务尚未初始化，无法解析节点池代理');
    }

    let exitHop: MihomoHopSpec;
    if (isPoolExit && stored.proxy.exitNodeId) {
      const liveExit = this.poolService.getNodeSummaryById(stored.proxy.exitNodeId);
      if (!liveExit) {
        throw new Error(
          `所选出口节点「${stored.proxy.exitNodeName || stored.proxy.exitNodeId}」已从节点池删除，请在编辑笼子中重新选择代理节点`
        );
      }
      exitHop = {
        source: 'pool',
        nodeId: stored.proxy.exitNodeId
      };
    } else {
      if (stored.proxy.protocol === 'mock') {
        throw new Error('链式代理模式不支持 mock 出口节点');
      }
      let exitPassword: string | null = null;
      if (stored.proxy.hasPassword) {
        exitPassword = await this.keychainStore.getProxyPassword(stored.id);
      }
      exitHop = {
        source: 'manual',
        protocol: stored.proxy.protocol,
        host: stored.proxy.host,
        port: stored.proxy.port,
        ...(stored.proxy.username ? { username: stored.proxy.username } : {}),
        password: exitPassword
      };
    }

    let relayHop: MihomoHopSpec | undefined;
    if (stored.proxy.mode === 'chain') {
      if (isPoolRelay && stored.proxy.relayNodeId) {
        const liveRelay = this.poolService.getNodeSummaryById(stored.proxy.relayNodeId);
        if (!liveRelay) {
          throw new Error(
            `所选前置中转节点「${stored.proxy.relayNodeName || stored.proxy.relayNodeId}」已从节点池删除，请在编辑笼子中重新选择中转节点`
          );
        }
        relayHop = {
          source: 'pool',
          nodeId: stored.proxy.relayNodeId
        };
      } else if (stored.proxy.relay) {
        let relayPassword: string | null = null;
        if (stored.proxy.relay.hasPassword) {
          relayPassword = await this.keychainStore.getRelayProxyPassword(stored.id);
        }
        relayHop = {
          source: 'manual',
          protocol: stored.proxy.relay.protocol,
          host: stored.proxy.relay.host,
          port: stored.proxy.relay.port,
          ...(stored.proxy.relay.username ? { username: stored.proxy.relay.username } : {}),
          password: relayPassword
        };
      } else {
        throw new Error('链式代理模式缺少前置中转节点配置');
      }
    }

    const spec: MihomoRouteSpec = {
      mode: stored.proxy.mode === 'chain' ? 'chain' : 'single',
      exit: exitHop,
      ...(relayHop ? { relay: relayHop } : {})
    };

    const bound = await this.mihomoService.bindCageRoute(stored.id, spec);
    return {
      upstreamUrl: bound.socks5Url,
      redactedUrl: bound.redactedLabel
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

    const isPoolExit = parsed.exitSource === 'pool' && Boolean(parsed.exitNodeId);
    const isPoolRelay =
      parsed.mode === 'chain' &&
      parsed.relaySource === 'pool' &&
      Boolean(parsed.relayNodeId);

    // Pure manual draft probe: ZERO mihomo process overhead
    if (!isPoolExit && !isPoolRelay) {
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

    if (!this.poolService || !this.mihomoService) {
      throw new Error('内置 mihomo 节点池服务尚未初始化，无法检测节点池代理');
    }

    let exitHop: MihomoHopSpec;
    if (isPoolExit && parsed.exitNodeId) {
      const liveExit = this.poolService.getNodeSummaryById(parsed.exitNodeId);
      if (!liveExit) {
        throw new Error(
          `所选出口节点「${parsed.exitNodeName || parsed.exitNodeId}」不在当前节点池中，请重新选择`
        );
      }
      exitHop = {
        source: 'pool',
        nodeId: parsed.exitNodeId
      };
    } else {
      if (parsed.protocol === 'mock') {
        throw new Error('链式代理模式不支持 mock 出口节点');
      }
      let exitSecret: string | null = null;
      if (parsed.passwordProvided && parsed.password) {
        exitSecret = parsed.password;
      } else if (
        !parsed.clearPassword &&
        existingCageId &&
        existing?.proxy.exitSource !== 'pool' &&
        existing?.proxy.hasPassword
      ) {
        exitSecret = await this.keychainStore.getProxyPassword(existingCageId);
      }
      exitHop = {
        source: 'manual',
        protocol: parsed.protocol,
        host: parsed.host,
        port: parsed.port,
        ...(parsed.username ? { username: parsed.username } : {}),
        password: exitSecret
      };
    }

    let relayHop: MihomoHopSpec | undefined;
    if (parsed.mode === 'chain') {
      if (isPoolRelay && parsed.relayNodeId) {
        const liveRelay = this.poolService.getNodeSummaryById(parsed.relayNodeId);
        if (!liveRelay) {
          throw new Error(
            `所选前置中转节点「${parsed.relayNodeName || parsed.relayNodeId}」不在当前节点池中，请重新选择`
          );
        }
        relayHop = {
          source: 'pool',
          nodeId: parsed.relayNodeId
        };
      } else if (parsed.relay) {
        let relaySecret: string | null = null;
        if (parsed.relay.passwordProvided && parsed.relay.password) {
          relaySecret = parsed.relay.password;
        } else if (
          !parsed.relay.clearPassword &&
          existingCageId &&
          existing?.proxy.relaySource !== 'pool' &&
          existing?.proxy.relay?.hasPassword
        ) {
          relaySecret = await this.keychainStore.getRelayProxyPassword(existingCageId);
        }
        relayHop = {
          source: 'manual',
          protocol: parsed.relay.protocol,
          host: parsed.relay.host,
          port: parsed.relay.port,
          ...(parsed.relay.username ? { username: parsed.relay.username } : {}),
          password: relaySecret
        };
      } else {
        throw new Error('链式代理模式缺少前置中转节点配置');
      }
    }

    const lease = await this.mihomoService.acquireEphemeralRoute({
      mode: parsed.mode === 'chain' ? 'chain' : 'single',
      exit: exitHop,
      ...(relayHop ? { relay: relayHop } : {})
    });

    return {
      upstreamUrl: lease.socks5Url,
      redactedUrl: lease.redactedLabel,
      releaseEphemeral: lease.release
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
    const exitSource: ProxyHopSource =
      stored.proxy.exitSource === 'pool' && stored.proxy.exitNodeId ? 'pool' : 'manual';
    const hasPoolRelay =
      stored.proxy.relaySource === 'pool' && Boolean(stored.proxy.relayNodeId);
    const isChain =
      stored.proxy.mode === 'chain' && (hasPoolRelay || Boolean(stored.proxy.relay));
    const relaySource: ProxyHopSource = isChain && hasPoolRelay ? 'pool' : 'manual';
    const relay = isChain && relaySource === 'manual' ? stored.proxy.relay : undefined;

    const liveExitNode =
      exitSource === 'pool' && stored.proxy.exitNodeId
        ? this.poolService?.getNodeSummaryById(stored.proxy.exitNodeId) ?? null
        : null;
    const liveRelayNode =
      isChain && relaySource === 'pool' && stored.proxy.relayNodeId
        ? this.poolService?.getNodeSummaryById(stored.proxy.relayNodeId) ?? null
        : null;

    const exitNodeName = liveExitNode?.name ?? stored.proxy.exitNodeName;
    const exitNodeProtocol = liveExitNode?.type ?? stored.proxy.exitNodeProtocol;
    const relayNodeName = liveRelayNode?.name ?? stored.proxy.relayNodeName;
    const relayNodeProtocol = liveRelayNode?.type ?? stored.proxy.relayNodeProtocol;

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
        ...(exitSource === 'manual' && stored.proxy.username
          ? { username: stored.proxy.username }
          : {}),
        exitSource,
        ...(exitSource === 'pool' && stored.proxy.exitNodeId
          ? {
              exitNodeId: stored.proxy.exitNodeId,
              ...(exitNodeName ? { exitNodeName } : {}),
              ...(exitNodeProtocol ? { exitNodeProtocol } : {})
            }
          : {}),
        ...(isChain
          ? {
              relaySource,
              ...(relaySource === 'pool' && stored.proxy.relayNodeId
                ? {
                    relayNodeId: stored.proxy.relayNodeId,
                    ...(relayNodeName ? { relayNodeName } : {}),
                    ...(relayNodeProtocol ? { relayNodeProtocol } : {})
                  }
                : {}),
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
            }
          : {})
      },
      hasProxyPassword: exitSource === 'manual' ? stored.proxy.hasPassword : false,
      hasRelayProxyPassword: Boolean(relay?.hasPassword),
      redactedProxyUrl: formatStoredProxyRedactedDisplay({
        ...stored.proxy,
        exitSource,
        exitNodeName,
        exitNodeProtocol,
        relaySource,
        relayNodeName,
        relayNodeProtocol
      }),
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
      const exitSource: ProxyHopSource =
        p.proxy.exitSource === 'pool' && p.proxy.exitNodeId ? 'pool' : 'manual';
      const hasPoolRelay =
        p.proxy.relaySource === 'pool' && Boolean(p.proxy.relayNodeId);
      const isChain =
        p.proxy.mode === 'chain' && (hasPoolRelay || Boolean(p.proxy.relay));
      const relaySource: ProxyHopSource = isChain && hasPoolRelay ? 'pool' : 'manual';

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
          ...(exitSource === 'manual' && p.proxy.username
            ? { username: p.proxy.username }
            : {}),
          hasPassword: exitSource === 'manual' ? Boolean(p.proxy.hasPassword) : false,
          ...(exitSource === 'pool' && p.proxy.exitNodeId
            ? {
                exitSource: 'pool',
                exitNodeId: p.proxy.exitNodeId,
                ...(p.proxy.exitNodeName ? { exitNodeName: p.proxy.exitNodeName } : {}),
                ...(p.proxy.exitNodeProtocol
                  ? { exitNodeProtocol: p.proxy.exitNodeProtocol }
                  : {})
              }
            : {}),
          ...(isChain
            ? {
                ...(relaySource === 'pool' && p.proxy.relayNodeId
                  ? {
                      relaySource: 'pool',
                      relayNodeId: p.proxy.relayNodeId,
                      ...(p.proxy.relayNodeName ? { relayNodeName: p.proxy.relayNodeName } : {}),
                      ...(p.proxy.relayNodeProtocol
                        ? { relayNodeProtocol: p.proxy.relayNodeProtocol }
                        : {})
                    }
                  : {}),
                ...(relaySource === 'manual' && p.proxy.relay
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
