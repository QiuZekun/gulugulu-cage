import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildAcceptLanguage,
  countryCodeToFlag,
  DEFAULT_NURTURE_START_URL,
  getRegionPreset,
  isSupportedMockRegion,
  isValidIanaTimezone,
  REGION_PRESETS,
  SUPPORTED_MOCK_REGIONS,
  toCdpLocale,
  type RegionPreset
} from '../shared/regionPresets';
import {
  MOCK_INSPECT_URL,
  type CageId,
  type CageProfileDTO,
  type CageRegionPreset,
  type CreateCageProfileInput,
  type ProxyConfigInput,
  type ProxyProtocol,
  type UpdateCageProfileInput
} from '../shared/types';
import type { KeychainSecretStore } from './keychainSecretStore';

interface StoredCageProfileProxy {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  hasPassword: boolean;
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
  proxy: StoredCageProfileProxy;
  createdAt: string;
  updatedAt: string;
}

interface ProfilesDiskFile {
  schemaVersion: 1;
  profiles: StoredCageProfile[];
}

interface ParsedProxyInput {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  passwordProvided: boolean;
  password?: string;
  clearPassword: boolean;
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

export function parseProxyConfigInput(input: ProxyConfigInput): ParsedProxyInput {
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

  public async initialize(options: { liveMode: boolean }): Promise<CageProfileDTO[]> {
    fs.mkdirSync(this.userDataDir, { recursive: true, mode: 0o700 });

    if (fs.existsSync(this.profilesFilePath)) {
      const rawText = fs.readFileSync(this.profilesFilePath, 'utf8');
      const parsed = JSON.parse(rawText) as Partial<ProfilesDiskFile>;
      if (Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
        this.profiles = [];
        for (const item of parsed.profiles) {
          const hasKeychainSecret = await this.keychainStore.hasProxyPassword(item.id);
          this.profiles.push({
            ...item,
            proxy: {
              protocol: item.proxy.protocol,
              host: item.proxy.host,
              port: item.proxy.port,
              username: item.proxy.username,
              hasPassword: hasKeychainSecret
            }
          });
        }
        this.loaded = true;
        this.persistToDisk();
        return this.listProfiles();
      }
    }

    // Seed initial default India (cage-a) & United States (cage-b) cages on first boot.
    this.profiles = [];
    this.loaded = true;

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

    const timezone = (input.timezone?.trim() || regionPreset?.defaultTimezone || 'UTC').trim();
    if (!isValidIanaTimezone(timezone)) {
      throw new Error(`Invalid IANA timezone '${timezone}'`);
    }

    const locale = (input.locale?.trim() || regionPreset?.locale || 'en-US').trim();
    const cdpLocale = regionPreset && regionPreset.locale === locale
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

    const parsedProxy = parseProxyConfigInput(input.proxy);
    let hasPassword = false;
    if (parsedProxy.protocol !== 'mock' && parsedProxy.passwordProvided && parsedProxy.password) {
      await this.keychainStore.setProxyPassword(id, parsedProxy.password);
      hasPassword = true;
    } else {
      await this.keychainStore.deleteProxyPassword(id);
    }

    const now = new Date().toISOString();
    const stored: StoredCageProfile = {
      id,
      name,
      countryCode,
      countryName: regionPreset?.countryName ?? countryCode,
      flag: regionPreset?.flag ?? countryCodeToFlag(countryCode),
      timezone,
      locale,
      cdpLocale,
      acceptLanguage,
      startUrl,
      proxy: {
        protocol: parsedProxy.protocol,
        host: parsedProxy.host,
        port: parsedProxy.port,
        ...(parsedProxy.username ? { username: parsedProxy.username } : {}),
        hasPassword
      },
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

    const nextName = input.name !== undefined ? input.name.trim() : current.name;
    if (!nextName) {
      throw new Error('Cage profile name must not be empty');
    }

    const nextTimezone =
      input.timezone !== undefined
        ? input.timezone.trim()
        : countryChanged && regionPreset
          ? regionPreset.defaultTimezone
          : current.timezone;
    if (!isValidIanaTimezone(nextTimezone)) {
      throw new Error(`Invalid IANA timezone '${nextTimezone}'`);
    }

    const nextLocale =
      input.locale !== undefined
        ? input.locale.trim()
        : countryChanged && regionPreset
          ? regionPreset.locale
          : current.locale;
    const nextCdpLocale =
      regionPreset && regionPreset.locale === nextLocale
        ? regionPreset.cdpLocale
        : toCdpLocale(nextLocale);

    const nextAcceptLanguage =
      input.acceptLanguage !== undefined
        ? input.acceptLanguage.trim()
        : countryChanged && regionPreset
          ? regionPreset.acceptLanguage
          : nextLocale !== current.locale
            ? buildAcceptLanguage(nextLocale)
            : current.acceptLanguage;

    let nextStartUrl =
      input.startUrl !== undefined ? input.startUrl.trim() || current.startUrl : current.startUrl;

    let nextProxy: StoredCageProfileProxy = { ...current.proxy };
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

      nextProxy = {
        protocol: parsedProxy.protocol,
        host: parsedProxy.host,
        port: parsedProxy.port,
        ...(parsedProxy.username ? { username: parsedProxy.username } : {}),
        hasPassword
      };
    }

    const updated: StoredCageProfile = {
      ...current,
      name: nextName,
      countryCode: nextCountryCode,
      countryName: regionPreset?.countryName ?? nextCountryCode,
      flag: regionPreset?.flag ?? countryCodeToFlag(nextCountryCode),
      timezone: nextTimezone,
      locale: nextLocale,
      cdpLocale: nextCdpLocale,
      acceptLanguage: nextAcceptLanguage,
      startUrl: nextStartUrl,
      proxy: nextProxy,
      updatedAt: new Date().toISOString()
    };

    this.profiles[idx] = updated;
    this.persistToDisk();
    return this.toDTO(updated);
  }

  public async deleteProfile(cageId: CageId): Promise<boolean> {
    this.ensureLoaded();
    const idx = this.profiles.findIndex((p) => p.id === cageId);
    if (idx === -1) {
      // Ensure orphaned keychain entries are still cleaned up if requested
      await this.keychainStore.deleteProxyPassword(cageId);
      return false;
    }

    this.profiles.splice(idx, 1);
    await this.keychainStore.deleteProxyPassword(cageId);
    this.persistToDisk();
    return true;
  }

  /**
   * Resolves the upstream proxy URL in main-process memory by fetching any secret password
   * on-demand from macOS Keychain. NEVER persist or return this string to the renderer!
   */
  public async resolveUpstreamProxyUrl(cageId: CageId): Promise<string> {
    this.ensureLoaded();
    const stored = this.profiles.find((p) => p.id === cageId);
    if (!stored) {
      throw new Error(`Cage profile '${cageId}' not found`);
    }

    let password: string | null = null;
    if (stored.proxy.protocol !== 'mock' && stored.proxy.hasPassword) {
      password = await this.keychainStore.getProxyPassword(stored.id);
    }

    return buildUpstreamProxyUrl(stored.proxy, password);
  }

  /**
   * Resolves an ephemeral draft proxy configuration (e.g. from "一键测速" inside New/Edit modal)
   * in memory without writing anything to disk or Keychain. If editing an existing cage and
   * the user leaves the password field blank while `hasPassword` is true, reuses the existing Keychain secret.
   */
  public async resolveDraftUpstreamProxyUrl(
    proxyInput: ProxyConfigInput,
    existingCageId?: CageId
  ): Promise<{ upstreamUrl: string; redactedUrl: string }> {
    const parsed = parseProxyConfigInput(proxyInput);
    let secret: string | null = null;
    let hasPassword = false;

    if (parsed.protocol !== 'mock') {
      if (parsed.passwordProvided && parsed.password) {
        secret = parsed.password;
        hasPassword = true;
      } else if (!parsed.clearPassword && existingCageId) {
        const existing = this.profiles.find((p) => p.id === existingCageId);
        if (existing?.proxy.hasPassword) {
          secret = await this.keychainStore.getProxyPassword(existingCageId);
          hasPassword = secret !== null && secret.length > 0;
        }
      }
    }

    return {
      upstreamUrl: buildUpstreamProxyUrl(parsed, secret),
      redactedUrl: formatRedactedProxyUrl(parsed, hasPassword)
    };
  }

  private toDTO(stored: StoredCageProfile): CageProfileDTO {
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
      proxy: {
        protocol: stored.proxy.protocol,
        host: stored.proxy.host,
        port: stored.proxy.port,
        ...(stored.proxy.username ? { username: stored.proxy.username } : {})
      },
      hasProxyPassword: stored.proxy.hasPassword,
      redactedProxyUrl: formatRedactedProxyUrl(stored.proxy, stored.proxy.hasPassword),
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
        proxy: {
          protocol: p.proxy.protocol,
          host: p.proxy.host,
          port: p.proxy.port,
          ...(p.proxy.username ? { username: p.proxy.username } : {}),
          hasPassword: Boolean(p.proxy.hasPassword)
        },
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
