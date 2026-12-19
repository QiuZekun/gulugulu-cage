import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import YAML from 'yaml';
import type {
  ProxyNodeSummary,
  ProxyPoolDeleteSourceResult,
  ProxyPoolImportLinksInput,
  ProxyPoolImportResult,
  ProxyPoolImportUrlInput,
  ProxyPoolSnapshot,
  ProxySkippedIssue,
  ProxySourceKind,
  ProxySourceSummary
} from '../shared/types';
import { formatHttpStatusLabel, openElectronNetStream } from './electronNetClient';

export const MAX_PROXY_IMPORT_BYTES = 8 * 1024 * 1024; // 8 MiB hard cap

export const LOOPBACK_UPSTREAM_REJECT_REASON =
  '不能将本机代理监听端口当作上游节点，请导入原始节点或订阅';

const SUBSCRIPTION_FETCH_USER_AGENT = 'clash.meta/v1.19.35 GuluguluCage/1.1';

const SUPPORTED_MIHOMO_PROTOCOLS = new Set<string>([
  'vless',
  'vmess',
  'trojan',
  'ss',
  'ssr',
  'hysteria2',
  'hysteria',
  'tuic',
  'socks5',
  'http',
  'snell',
  'wireguard',
  'anytls'
]);

const EXPLICIT_UNSUPPORTED_PROPRIETARY_PROTOCOLS = new Set<string>([
  'ninja',
  'nexo',
  'masque',
  'external',
  'tuic-v4-proprietary'
]);

const FORBIDDEN_EXACT_FIELD_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
  'ca',
  'ca-str',
  'certificate',
  'private-key',
  'interface-name',
  'routing-mark',
  'dialer-proxy-group'
]);

export interface SanitizedParsedProxyNode {
  name: string;
  type: string;
  server: string;
  port: number;
  countryCodeHint: string | null;
  importedDialerProxyName?: string;
  mihomoConfig: Record<string, unknown>;
  strippedDangerousKeys: string[];
}

export interface EncryptedConfigDetection {
  encrypted: boolean;
  format?: 'age' | 'flen' | 'binary';
  message?: string;
}

export interface ParseProxyPayloadOptions {
  formatHint?: 'auto' | 'clash-yaml' | 'surge-conf' | 'ssxng-json' | 'links';
  allowLoopbackForTesting?: boolean;
}

export interface ParsedProxyPayloadResult {
  nodes: SanitizedParsedProxyNode[];
  skippedIssues: ProxySkippedIssue[];
  managedSubscriptionUrl?: string;
  strippedDangerousKeyCount: number;
  encryptedError?: string;
}

export interface StoredProxyNodeRecord {
  id: string;
  sourceId: string;
  name: string;
  type: string;
  server: string;
  port: number;
  countryCodeHint: string | null;
  importedDialerProxyName?: string;
  latencyMs: number | null;
  lastTestedAt: string | null;
  mihomoConfig: Record<string, unknown>;
}

export interface StoredProxySourceRecord {
  id: string;
  kind: ProxySourceKind;
  name: string;
  clientName?: string;
  subscriptionUrl?: string;
  skippedCount: number;
  skippedIssues: ProxySkippedIssue[];
  createdAt: string;
  updatedAt: string;
  lastRefreshedAt?: string;
}

interface ProxyNodePoolDiskFile {
  schemaVersion: 1;
  updatedAt: string;
  sources: StoredProxySourceRecord[];
  nodes: StoredProxyNodeRecord[];
}

export interface ResolvedPoolNodeChain {
  targetNode: StoredProxyNodeRecord;
  /**
   * Ordered chain of nodes within the same source from outermost first-hop (`[0]`)
   * down to `targetNode` (`[chain.length - 1]`), verified 100% cycle-free.
   */
  orderedHops: StoredProxyNodeRecord[];
}

export interface SyncedPoolNodeSnapshot {
  id: string;
  name: string;
  type: string;
  server: string;
  port: number;
  countryCodeHint: string | null;
  importedDialerProxyName?: string;
  mihomoConfig: Record<string, unknown>;
}

export const CLOUD_SYNC_PROXY_SOURCE_NAME = '云端同步节点';

export function detectEncryptedConfigFormat(rawBuf: Buffer): EncryptedConfigDetection {
  if (rawBuf.length === 0) {
    return { encrypted: false };
  }
  const headSlice = rawBuf.subarray(0, Math.min(rawBuf.length, 4096));
  const asciiHead = headSlice.toString('latin1').trimStart();

  if (
    asciiHead.startsWith('age-encryption.org/v1') ||
    asciiHead.startsWith('-----BEGIN AGE ENCRYPTED FILE-----')
  ) {
    return {
      encrypted: true,
      format: 'age',
      message:
        '检测到 age 加密配置文件，Gulugulu Cage 不会尝试解密私有密钥。请在该代理客户端导出明文 Clash/Mihomo YAML，或复制原始订阅链接导入。'
    };
  }

  if (rawBuf.length >= 4 && rawBuf.subarray(0, 4).toString('latin1') === 'FLEN') {
    return {
      encrypted: true,
      format: 'flen',
      message:
        '检测到 FlClash (FLEN) 加密配置文件，无法直接解析。请在 FlClash 中复制原始机场订阅链接或导出明文 Clash YAML 导入。'
    };
  }

  // Detect NUL bytes indicating binary / SQLite / encrypted blob
  for (let i = 0; i < headSlice.length; i++) {
    if (headSlice[i] === 0x00) {
      return {
        encrypted: true,
        format: 'binary',
        message:
          '检测到私有二进制或加密格式配置文件，无法直接读取。请导出明文 Clash/Mihomo YAML 配置或使用原始订阅链接导入。'
      };
    }
  }

  return { encrypted: false };
}

export function isLoopbackOrUnspecifiedUpstreamServer(rawServer: string): boolean {
  const cleaned = rawServer.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleaned) {
    return true;
  }
  if (
    cleaned === 'localhost' ||
    cleaned.endsWith('.localhost') ||
    cleaned === '0.0.0.0' ||
    cleaned === '::' ||
    cleaned === '::1' ||
    cleaned === '0:0:0:0:0:0:0:1' ||
    cleaned === '0:0:0:0:0:0:0:0'
  ) {
    return true;
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(cleaned)) {
    return true;
  }
  if (cleaned.startsWith('::ffff:')) {
    const v4Part = cleaned.slice('::ffff:'.length);
    if (v4Part === '0.0.0.0' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4Part)) {
      return true;
    }
  }
  return false;
}

export function isDangerousProxyFieldKey(rawKey: string): boolean {
  const lower = rawKey.trim().toLowerCase();
  if (!lower) {
    return true;
  }
  if (FORBIDDEN_EXACT_FIELD_KEYS.has(lower)) {
    return true;
  }
  // Strip any key containing `path` EXCEPT exact `path` (used by WS / HTTP / h2 transport URI path)
  if (lower !== 'path' && lower.includes('path')) {
    return true;
  }
  return false;
}

/**
 * Recursively strips any field capable of reading local macOS host files or hijacking host routing
 * (`ca`, `certificate`, `private-key`, `interface-name`, `routing-mark`, and all `*path*` keys except `path`).
 */
export function sanitizeMihomoProxyObject(raw: Record<string, unknown>): {
  cleaned: Record<string, unknown>;
  strippedKeys: string[];
} {
  const strippedKeys: string[] = [];

  const sanitizeValue = (val: unknown, keyTrail: string): unknown => {
    if (val === null || val === undefined) {
      return undefined;
    }
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      return val;
    }
    if (Array.isArray(val)) {
      const cleanArr: unknown[] = [];
      for (let i = 0; i < val.length; i++) {
        const item = sanitizeValue(val[i], `${keyTrail}[${i}]`);
        if (item !== undefined) {
          cleanArr.push(item);
        }
      }
      return cleanArr;
    }
    if (typeof val === 'object') {
      const cleanObj = Object.create(null) as Record<string, unknown>;
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        const fullKey = keyTrail ? `${keyTrail}.${k}` : k;
        if (isDangerousProxyFieldKey(k)) {
          strippedKeys.push(fullKey);
          continue;
        }
        const cleanedChild = sanitizeValue(v, fullKey);
        if (cleanedChild !== undefined) {
          cleanObj[k] = cleanedChild;
        }
      }
      return { ...cleanObj };
    }
    return undefined;
  };

  const cleanedRoot = (sanitizeValue(raw, '') ?? {}) as Record<string, unknown>;
  return {
    cleaned: cleanedRoot,
    strippedKeys
  };
}

export function maskProxyServerForDisplay(rawServer: string): string {
  const clean = rawServer.trim().replace(/^\[|\]$/g, '');
  if (!clean) {
    return '';
  }
  const atIdx = clean.lastIndexOf('@');
  const hostOnly = atIdx >= 0 ? clean.slice(atIdx + 1) : clean;
  const ipKind = net.isIP(hostOnly);
  if (ipKind === 4) {
    const parts = hostOnly.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.*.*`;
    }
  }
  if (ipKind === 6) {
    const segs = hostOnly.split(':').filter(Boolean);
    if (segs.length >= 2) {
      return `${segs[0]}:${segs[1]}::*`;
    }
    return '*::*';
  }
  return hostOnly.toLowerCase();
}

export function normalizeProxyServerForFingerprint(rawServer: string): string {
  let clean = (rawServer ?? '').trim();
  if (!clean) {
    return '';
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(clean)) {
    try {
      clean = new URL(clean).hostname;
    } catch {
      // Keep raw string fallback
    }
  }
  const atIdx = clean.lastIndexOf('@');
  if (atIdx >= 0) {
    clean = clean.slice(atIdx + 1);
  }
  clean = clean.trim();
  if (clean.startsWith('[')) {
    const closeIdx = clean.indexOf(']');
    if (closeIdx > 0) {
      clean = clean.slice(1, closeIdx);
    } else {
      clean = clean.replace(/^\[|\]$/g, '');
    }
  } else {
    const firstColon = clean.indexOf(':');
    const lastColon = clean.lastIndexOf(':');
    if (firstColon > 0 && firstColon === lastColon && /^\d+$/.test(clean.slice(firstColon + 1))) {
      clean = clean.slice(0, firstColon);
    }
  }
  return clean.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
}

export function computeProxyServerFingerprint(rawServer: string): string | undefined {
  const normalized = normalizeProxyServerForFingerprint(rawServer);
  if (!normalized) {
    return undefined;
  }
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12);
}

export function detectProxyNodeVisionFlow(
  type: string,
  mihomoConfig?: Record<string, unknown> | null
): boolean {
  if ((type ?? '').trim().toLowerCase() !== 'vless') {
    return false;
  }
  const rawFlow = mihomoConfig?.flow;
  return typeof rawFlow === 'string' && rawFlow.toLowerCase().includes('vision');
}

function extractUnicodeFlagCountryCode(text: string): string | null {
  const codePoints = Array.from(text);
  for (let i = 0; i + 1 < codePoints.length; i++) {
    const cp1 = codePoints[i].codePointAt(0) ?? 0;
    const cp2 = codePoints[i + 1].codePointAt(0) ?? 0;
    if (cp1 >= 0x1f1e6 && cp1 <= 0x1f1ff && cp2 >= 0x1f1e6 && cp2 <= 0x1f1ff) {
      const c1 = String.fromCharCode(65 + (cp1 - 0x1f1e6));
      const c2 = String.fromCharCode(65 + (cp2 - 0x1f1e6));
      const iso = `${c1}${c2}`;
      if (iso === 'UK') {
        return 'GB';
      }
      if (iso === 'UM') {
        return 'US';
      }
      if (iso === 'EU' || iso === 'UN') {
        continue;
      }
      return iso;
    }
  }
  return null;
}

interface CountryKeywordRule {
  code: string;
  substrings: string[];
  tokens: string[];
}

const COUNTRY_KEYWORD_RULES: readonly CountryKeywordRule[] = [
  {
    code: 'HK',
    substrings: ['香港', '深港', '沪港', '广港', '京港', 'hong kong', 'hongkong'],
    tokens: ['HK', 'HKG']
  },
  {
    code: 'TW',
    substrings: ['台湾', '台北', '新北', '高雄', '台中', '彰化', 'taiwan', 'taipei', 'kaohsiung'],
    tokens: ['TW', 'TPE', 'KHH']
  },
  {
    code: 'JP',
    substrings: ['日本', '东京', '大阪', '名古屋', '品川', '福冈', 'japan', 'tokyo', 'osaka', 'nagoya'],
    tokens: ['JP', 'JPN', 'NRT', 'HND', 'KIX', 'TYO', 'OSA']
  },
  {
    code: 'SG',
    substrings: ['新加坡', '狮城', 'singapore'],
    tokens: ['SG', 'SGP', 'SIN']
  },
  {
    code: 'US',
    substrings: [
      '美国',
      '美西',
      '美东',
      '洛杉矶',
      '圣何塞',
      '西雅图',
      '硅谷',
      '俄勒冈',
      '达拉斯',
      '芝加哥',
      '纽约',
      '亚特兰大',
      '凤凰城',
      '弗吉尼亚',
      '迈阿密',
      'united states',
      'america',
      'oregon',
      'los angeles',
      'san jose',
      'seattle',
      'silicon valley',
      'dallas',
      'chicago',
      'new york',
      'ashburn',
      'miami',
      'virginia',
      'california'
    ],
    tokens: ['US', 'USA', 'LA', 'LAX', 'SJC', 'SEA', 'ORD', 'DFW', 'JFK', 'EWR', 'IAD', 'PDX']
  },
  {
    code: 'IN',
    substrings: [
      '印度',
      '孟买',
      '新德里',
      '班加罗尔',
      '金奈',
      '海得拉巴',
      'india',
      'mumbai',
      'new delhi',
      'bangalore',
      'bengaluru',
      'chennai',
      'hyderabad'
    ],
    tokens: ['IN', 'IND', 'BOM', 'DEL', 'MAA', 'BLR']
  },
  {
    code: 'KR',
    substrings: ['韩国', '首尔', '春川', '釜山', 'korea', 'seoul', 'chuncheon', 'busan'],
    tokens: ['KR', 'KOR', 'ICN', 'SEL']
  },
  {
    code: 'GB',
    substrings: [
      '英国',
      '伦敦',
      '曼彻斯特',
      'united kingdom',
      'britain',
      'england',
      'london',
      'manchester'
    ],
    tokens: ['UK', 'GB', 'GBR', 'LHR', 'LON']
  },
  {
    code: 'DE',
    substrings: ['德国', '法兰克福', '柏林', '慕尼黑', 'germany', 'frankfurt', 'berlin', 'munich'],
    tokens: ['DE', 'DEU', 'FRA', 'MUC']
  },
  {
    code: 'FR',
    substrings: ['法国', '巴黎', '马赛', 'france', 'paris', 'marseille'],
    tokens: ['FR', 'FRA_FR', 'CDG', 'PAR']
  },
  {
    code: 'TR',
    substrings: ['土耳其', '伊斯坦布尔', '安卡拉', 'turkey', 'turkiye', 'istanbul', 'ankara'],
    tokens: ['TR', 'TUR', 'IST']
  },
  {
    code: 'NL',
    substrings: ['荷兰', '阿姆斯特丹', 'netherlands', 'holland', 'amsterdam'],
    tokens: ['NL', 'NLD', 'AMS']
  },
  {
    code: 'CA',
    substrings: ['加拿大', '多伦多', '温哥华', '蒙特利尔', 'canada', 'toronto', 'vancouver', 'montreal'],
    tokens: ['CA', 'CAN', 'YYZ', 'YVR', 'YUL']
  },
  {
    code: 'AU',
    substrings: ['澳大利亚', '澳洲', '悉尼', '墨尔本', 'australia', 'sydney', 'melbourne'],
    tokens: ['AU', 'AUS', 'SYD', 'MEL']
  },
  {
    code: 'MY',
    substrings: ['马来西亚', '大马', '吉隆坡', 'malaysia', 'kuala lumpur'],
    tokens: ['MY', 'MYS', 'KUL']
  },
  {
    code: 'TH',
    substrings: ['泰国', '曼谷', 'thailand', 'bangkok'],
    tokens: ['TH', 'THA', 'BKK']
  },
  {
    code: 'VN',
    substrings: ['越南', '胡志明', '河内', 'vietnam', 'ho chi minh', 'hanoi'],
    tokens: ['VN', 'VNM', 'SGN', 'HAN']
  },
  {
    code: 'PH',
    substrings: ['菲律宾', '马尼拉', 'philippines', 'manila'],
    tokens: ['PH', 'PHL', 'MNL']
  },
  {
    code: 'ID',
    substrings: ['印尼', '印度尼西亚', '雅加达', 'indonesia', 'jakarta'],
    tokens: ['ID', 'IDN', 'CGK']
  },
  {
    code: 'BR',
    substrings: ['巴西', '圣保罗', 'brazil', 'sao paulo'],
    tokens: ['BR', 'BRA', 'GRU']
  },
  {
    code: 'AR',
    substrings: ['阿根廷', '布宜诺斯艾利斯', 'argentina', 'buenos aires'],
    tokens: ['AR', 'ARG', 'EZE']
  },
  {
    code: 'AE',
    substrings: ['阿联酋', '迪拜', 'dubai', 'abu dhabi', 'emirates'],
    tokens: ['AE', 'UAE', 'DXB']
  },
  {
    code: 'CH',
    substrings: ['瑞士', '苏黎世', '日内瓦', 'switzerland', 'zurich', 'geneva'],
    tokens: ['CH', 'CHE', 'ZRH']
  },
  {
    code: 'SE',
    substrings: ['瑞典', '斯德哥尔摩', 'sweden', 'stockholm'],
    tokens: ['SE', 'SWE', 'ARN']
  },
  {
    code: 'IT',
    substrings: ['意大利', '米兰', '罗马', 'italy', 'milan', 'rome'],
    tokens: ['IT', 'ITA', 'MXP']
  },
  {
    code: 'ES',
    substrings: ['西班牙', '马德里', '巴塞罗那', 'spain', 'madrid', 'barcelona'],
    tokens: ['ES', 'ESP', 'MAD']
  },
  {
    code: 'RU',
    substrings: ['俄罗斯', '莫斯科', 'russia', 'moscow'],
    tokens: ['RU', 'RUS', 'SVO']
  }
];

export function inferCountryCodeFromNodeName(rawName: string): string | null {
  const trimmed = (rawName ?? '').trim();
  if (!trimmed) {
    return null;
  }

  // 1. Exact Unicode Regional Indicator flag emoji pair (e.g. 🇮🇳, 🇺🇸, 🇯🇵, 🇭🇰, 🇬🇧)
  const flagIso = extractUnicodeFlagCountryCode(trimmed);
  if (flagIso) {
    return flagIso;
  }

  // 2. Unambiguous CJK / multi-character English country & city keywords
  const lower = trimmed.toLowerCase();
  for (const rule of COUNTRY_KEYWORD_RULES) {
    for (const sub of rule.substrings) {
      if (lower.includes(sub)) {
        return rule.code;
      }
    }
  }

  // 3. Delimited uppercase / token codes (e.g. "HK-01", "[US] Node", "LA 02", "JP_IEPL_03", "UK1")
  // Split into alphabetic segments (stripping trailing digits like "HK01" -> "HK", "LA2" -> "LA")
  const rawTokens = trimmed
    .split(/[^A-Za-z]+/)
    .filter(Boolean);
  const alphaCandidates: string[] = [];
  for (const seg of trimmed.split(/[\s\-_|[\]()【】/·•:.,]+/)) {
    const m = /^([A-Za-z]{2,3})\d*$/.exec(seg.trim());
    if (m) {
      alphaCandidates.push(m[1]);
    }
  }
  const allTokens = [...alphaCandidates, ...rawTokens];
  // Prefer exact uppercase tokens first to avoid matching English words like "in" or "it" or "us" in lowercase prose
  for (const rule of COUNTRY_KEYWORD_RULES) {
    for (const tok of allTokens) {
      if (tok === tok.toUpperCase() && rule.tokens.includes(tok)) {
        return rule.code;
      }
    }
  }
  // Fallback case-insensitive match for 3-letter airport codes or standalone 2-letter prefix tokens
  const firstAlphaMatch = /^([A-Za-z]{2,3})(?:[\d\s\-_|[\]()【】]|$)/.exec(trimmed);
  if (firstAlphaMatch) {
    const prefixUpper = firstAlphaMatch[1].toUpperCase();
    for (const rule of COUNTRY_KEYWORD_RULES) {
      if (rule.tokens.includes(prefixUpper)) {
        return rule.code;
      }
    }
  }

  return null;
}

function safeBase64DecodeUtf8(raw: string): string | null {
  const compact = raw.replace(/\s+/g, '');
  if (compact.length < 8) {
    return null;
  }
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) {
    return null;
  }
  const std = compact.replace(/-/g, '+').replace(/_/g, '/');
  const padded = std.length % 4 === 0 ? std : std + '='.repeat(4 - (std.length % 4));
  try {
    const buf = Buffer.from(padded, 'base64');
    if (buf.length === 0) {
      return null;
    }
    // Check no NUL bytes in decoded text
    for (let i = 0; i < Math.min(buf.length, 512); i++) {
      if (buf[i] === 0x00) {
        return null;
      }
    }
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseBoolFlag(raw: string | null | undefined): boolean {
  if (!raw) {
    return false;
  }
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function parseShareUriLine(
  line: string,
  index: number
): { rawNode?: Record<string, unknown>; skipped?: ProxySkippedIssue } {
  const trimmed = line.trim();
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (!schemeMatch) {
    return {};
  }
  const scheme = schemeMatch[1].toLowerCase();

  if (EXPLICIT_UNSUPPORTED_PROPRIETARY_PROTOCOLS.has(scheme)) {
    return {
      skipped: {
        protocol: scheme,
        reason: `不支持客户端私有/魔改协议 '${scheme}'，已自动跳过`
      }
    };
  }

  // 1. VMess Base64 JSON (`vmess://eyJ...`) or URL-style VMess
  if (scheme === 'vmess') {
    const rest = trimmed.slice('vmess://'.length);
    const hashIdx = rest.indexOf('#');
    const payloadPart = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
    const hashName = hashIdx >= 0 ? safeDecodeURIComponent(rest.slice(hashIdx + 1)).trim() : '';
    const decodedJsonText = safeBase64DecodeUtf8(payloadPart);
    if (decodedJsonText && decodedJsonText.trim().startsWith('{')) {
      try {
        const j = JSON.parse(decodedJsonText) as Record<string, unknown>;
        const server = String(j.add ?? j.host ?? '').trim();
        const port = Number(j.port ?? 0);
        const uuid = String(j.id ?? '').trim();
        const name = String(j.ps ?? hashName ?? '').trim() || `VMess-${index + 1}`;
        const network = String(j.net ?? 'tcp').trim().toLowerCase() || 'tcp';
        const tlsVal = String(j.tls ?? '').trim().toLowerCase();
        const tls = tlsVal === 'tls' || tlsVal === 'true' || tlsVal === '1';
        const sni = String(j.sni ?? j.host ?? '').trim();
        const wsHost = String(j.host ?? '').trim();
        const wsPath = String(j.path ?? '').trim();
        const fp = String(j.fp ?? '').trim();

        const node: Record<string, unknown> = {
          name,
          type: 'vmess',
          server,
          port,
          uuid,
          alterId: Number.isFinite(Number(j.aid)) ? Number(j.aid) : 0,
          cipher: String(j.scy ?? 'auto').trim() || 'auto',
          udp: true,
          tls
        };
        if (sni) {
          node.servername = sni;
        }
        if (fp) {
          node['client-fingerprint'] = fp;
        }
        if (j.allowInsecure === true || j.allowInsecure === 1 || j.allowInsecure === '1') {
          node['skip-cert-verify'] = true;
        }
        if (network === 'ws' || network === 'httpupgrade') {
          node.network = 'ws';
          const wsOpts: Record<string, unknown> = {};
          if (wsPath) {
            wsOpts.path = wsPath;
          }
          if (wsHost) {
            wsOpts.headers = { Host: wsHost };
          }
          if (network === 'httpupgrade') {
            wsOpts['v2ray-http-upgrade'] = true;
          }
          if (Object.keys(wsOpts).length > 0) {
            node['ws-opts'] = wsOpts;
          }
        } else if (network === 'grpc') {
          node.network = 'grpc';
          if (wsPath) {
            node['grpc-opts'] = { 'grpc-service-name': wsPath };
          }
        } else if (network === 'h2') {
          node.network = 'h2';
          const h2Opts: Record<string, unknown> = {};
          if (wsPath) {
            h2Opts.path = wsPath;
          }
          if (wsHost) {
            h2Opts.host = [wsHost];
          }
          if (Object.keys(h2Opts).length > 0) {
            node['h2-opts'] = h2Opts;
          }
        }
        return { rawNode: node };
      } catch {
        return {
          skipped: {
            protocol: 'vmess',
            reason: 'VMess Base64 JSON 分享链接格式损坏，无法解析'
          }
        };
      }
    }
  }

  // 2. Shadowsocks (`ss://...`) SIP002 & Legacy full-Base64
  if (scheme === 'ss') {
    let working = trimmed.slice('ss://'.length);
    let name = '';
    const hashIdx = working.indexOf('#');
    if (hashIdx >= 0) {
      name = safeDecodeURIComponent(working.slice(hashIdx + 1)).trim();
      working = working.slice(0, hashIdx);
    }
    let queryStr = '';
    const qIdx = working.indexOf('?');
    if (qIdx >= 0) {
      queryStr = working.slice(qIdx + 1);
      working = working.slice(0, qIdx);
    }

    let userInfo = '';
    let hostPort = '';
    const atIdx = working.lastIndexOf('@');
    if (atIdx >= 0) {
      userInfo = working.slice(0, atIdx);
      hostPort = working.slice(atIdx + 1);
      const maybeDecoded = !userInfo.includes(':') ? safeBase64DecodeUtf8(userInfo) : null;
      if (maybeDecoded && maybeDecoded.includes(':')) {
        userInfo = maybeDecoded;
      } else {
        userInfo = safeDecodeURIComponent(userInfo);
      }
    } else {
      const fullDecoded = safeBase64DecodeUtf8(working);
      if (!fullDecoded || !fullDecoded.includes('@')) {
        return {
          skipped: {
            nodeName: name || undefined,
            protocol: 'ss',
            reason: 'Shadowsocks (ss://) 分享链接格式无效'
          }
        };
      }
      const fullAt = fullDecoded.lastIndexOf('@');
      userInfo = fullDecoded.slice(0, fullAt);
      hostPort = fullDecoded.slice(fullAt + 1);
    }

    const colonIdx = userInfo.indexOf(':');
    if (colonIdx <= 0) {
      return {
        skipped: {
          nodeName: name || undefined,
          protocol: 'ss',
          reason: 'Shadowsocks 分享链接缺少加密算法或密码'
        }
      };
    }
    const cipher = userInfo.slice(0, colonIdx).trim();
    const password = userInfo.slice(colonIdx + 1);

    let parsedHostUrl: URL;
    try {
      parsedHostUrl = new URL(`http://${hostPort.replace(/\/+$/, '')}`);
    } catch {
      return {
        skipped: {
          nodeName: name || undefined,
          protocol: 'ss',
          reason: 'Shadowsocks 分享链接服务器地址或端口无效'
        }
      };
    }
    const server = parsedHostUrl.hostname.replace(/^\[|\]$/g, '');
    const port = Number(parsedHostUrl.port);

    const node: Record<string, unknown> = {
      name: name || `SS-${server}-${port}`,
      type: 'ss',
      server,
      port,
      cipher,
      password,
      udp: true
    };

    if (queryStr) {
      const params = new URLSearchParams(queryStr);
      const rawPlugin = params.get('plugin');
      if (rawPlugin) {
        const parts = rawPlugin.split(';');
        const pluginHead = parts[0].trim().toLowerCase();
        const optsMap: Record<string, string> = {};
        for (let i = 1; i < parts.length; i++) {
          const eq = parts[i].indexOf('=');
          if (eq > 0) {
            optsMap[parts[i].slice(0, eq).trim()] = parts[i].slice(eq + 1).trim();
          } else if (parts[i].trim()) {
            optsMap[parts[i].trim()] = 'true';
          }
        }
        if (pluginHead.includes('obfs')) {
          node.plugin = 'obfs';
          node['plugin-opts'] = {
            mode: optsMap.obfs || optsMap.mode || 'http',
            ...(optsMap['obfs-host'] || optsMap.host
              ? { host: optsMap['obfs-host'] || optsMap.host }
              : {})
          };
        } else if (pluginHead.includes('v2ray-plugin')) {
          node.plugin = 'v2ray-plugin';
          node['plugin-opts'] = {
            mode: optsMap.mode || 'websocket',
            tls: Boolean(optsMap.tls),
            ...(optsMap.host ? { host: optsMap.host } : {}),
            ...(optsMap.path ? { path: optsMap.path } : {})
          };
        }
      }
    }

    return { rawNode: node };
  }

  // 3. Standard URL-based share links: vless://, trojan://, hysteria2://, hy2://, tuic://, socks5://, http://
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      skipped: {
        protocol: scheme,
        reason: `分享链接 URL 解析失败 (${scheme}://)`
      }
    };
  }

  const server = parsed.hostname.replace(/^\[|\]$/g, '').trim();
  const port = Number(parsed.port || (scheme === 'https' ? 443 : scheme === 'http' ? 80 : 0));
  const hashName = parsed.hash
    ? safeDecodeURIComponent(parsed.hash.replace(/^#/, '')).trim()
    : '';
  const username = safeDecodeURIComponent(parsed.username);
  const password = safeDecodeURIComponent(parsed.password);
  const sp = parsed.searchParams;

  if (scheme === 'vless') {
    const security = (sp.get('security') ?? 'none').trim().toLowerCase();
    const transport = (sp.get('type') ?? 'tcp').trim().toLowerCase();
    const sni = (sp.get('sni') ?? sp.get('peer') ?? sp.get('host') ?? '').trim();
    const fp = (sp.get('fp') ?? '').trim();
    const flow = (sp.get('flow') ?? '').trim();
    const pbk = (sp.get('pbk') ?? '').trim();
    const sid = (sp.get('sid') ?? '').trim();

    const node: Record<string, unknown> = {
      name: hashName || `VLESS-${server}-${port}`,
      type: 'vless',
      server,
      port,
      uuid: username,
      udp: true,
      tls: security === 'tls' || security === 'reality' || security === 'xtls'
    };
    if (sni) {
      node.servername = sni;
    }
    if (fp) {
      node['client-fingerprint'] = fp;
    }
    if (flow) {
      node.flow = flow;
    }
    if (parseBoolFlag(sp.get('allowInsecure')) || parseBoolFlag(sp.get('insecure'))) {
      node['skip-cert-verify'] = true;
    }
    if (security === 'reality' && pbk) {
      node['reality-opts'] = {
        'public-key': pbk,
        ...(sid ? { 'short-id': sid } : {})
      };
    }
    if (transport === 'ws' || transport === 'httpupgrade') {
      node.network = 'ws';
      const wsOpts: Record<string, unknown> = {};
      const wsPath = sp.get('path');
      const wsHost = sp.get('host');
      if (wsPath) {
        wsOpts.path = wsPath;
      }
      if (wsHost) {
        wsOpts.headers = { Host: wsHost };
      }
      if (transport === 'httpupgrade') {
        wsOpts['v2ray-http-upgrade'] = true;
      }
      if (Object.keys(wsOpts).length > 0) {
        node['ws-opts'] = wsOpts;
      }
    } else if (transport === 'grpc') {
      node.network = 'grpc';
      const svc = sp.get('serviceName') ?? sp.get('path');
      if (svc) {
        node['grpc-opts'] = { 'grpc-service-name': svc };
      }
    } else if (transport === 'h2') {
      node.network = 'h2';
      const h2Path = sp.get('path');
      const h2Host = sp.get('host');
      node['h2-opts'] = {
        ...(h2Path ? { path: h2Path } : {}),
        ...(h2Host ? { host: [h2Host] } : {})
      };
    }
    return { rawNode: node };
  }

  if (scheme === 'trojan') {
    const transport = (sp.get('type') ?? 'tcp').trim().toLowerCase();
    const sni = (sp.get('sni') ?? sp.get('peer') ?? sp.get('host') ?? '').trim();
    const fp = (sp.get('fp') ?? '').trim();
    const secret = password ? `${username}:${password}` : username;
    const node: Record<string, unknown> = {
      name: hashName || `Trojan-${server}-${port}`,
      type: 'trojan',
      server,
      port,
      password: secret,
      udp: true
    };
    if (sni) {
      node.sni = sni;
    }
    if (fp) {
      node['client-fingerprint'] = fp;
    }
    if (parseBoolFlag(sp.get('allowInsecure')) || parseBoolFlag(sp.get('insecure'))) {
      node['skip-cert-verify'] = true;
    }
    if (transport === 'ws' || transport === 'httpupgrade') {
      node.network = 'ws';
      const wsPath = sp.get('path');
      const wsHost = sp.get('host');
      node['ws-opts'] = {
        ...(wsPath ? { path: wsPath } : {}),
        ...(wsHost ? { headers: { Host: wsHost } } : {})
      };
    } else if (transport === 'grpc') {
      node.network = 'grpc';
      const svc = sp.get('serviceName') ?? sp.get('path');
      if (svc) {
        node['grpc-opts'] = { 'grpc-service-name': svc };
      }
    }
    return { rawNode: node };
  }

  if (scheme === 'hysteria2' || scheme === 'hy2') {
    const auth = password ? `${username}:${password}` : username;
    const sni = (sp.get('sni') ?? '').trim();
    const obfs = (sp.get('obfs') ?? '').trim();
    const obfsPassword = (sp.get('obfs-password') ?? '').trim();
    const mport = (sp.get('mport') ?? '').trim();
    const node: Record<string, unknown> = {
      name: hashName || `Hy2-${server}-${port}`,
      type: 'hysteria2',
      server,
      port,
      password: auth,
      udp: true
    };
    if (sni) {
      node.sni = sni;
    }
    if (parseBoolFlag(sp.get('insecure')) || parseBoolFlag(sp.get('allowInsecure'))) {
      node['skip-cert-verify'] = true;
    }
    if (obfs && obfs !== 'none') {
      node.obfs = obfs;
      if (obfsPassword) {
        node['obfs-password'] = obfsPassword;
      }
    }
    if (mport) {
      node.ports = mport;
    }
    return { rawNode: node };
  }

  if (scheme === 'tuic') {
    const sni = (sp.get('sni') ?? '').trim();
    const alpnRaw = (sp.get('alpn') ?? '').trim();
    const cc = (sp.get('congestion_control') ?? sp.get('congestion-controller') ?? '').trim();
    const udpMode = (sp.get('udp_relay_mode') ?? sp.get('udp-relay-mode') ?? '').trim();
    const node: Record<string, unknown> = {
      name: hashName || `TUIC-${server}-${port}`,
      type: 'tuic',
      server,
      port,
      udp: true
    };
    if (password) {
      node.uuid = username;
      node.password = password;
    } else {
      node.token = username;
    }
    if (sni) {
      node.sni = sni;
    }
    if (alpnRaw) {
      node.alpn = alpnRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (cc) {
      node['congestion-controller'] = cc;
    }
    if (udpMode) {
      node['udp-relay-mode'] = udpMode;
    }
    if (
      parseBoolFlag(sp.get('allow_insecure')) ||
      parseBoolFlag(sp.get('allowInsecure')) ||
      parseBoolFlag(sp.get('insecure'))
    ) {
      node['skip-cert-verify'] = true;
    }
    return { rawNode: node };
  }

  if (scheme === 'socks5' || scheme === 'socks5h' || scheme === 'socks') {
    const node: Record<string, unknown> = {
      name: hashName || `SOCKS5-${server}-${port}`,
      type: 'socks5',
      server,
      port,
      udp: true
    };
    if (username) {
      node.username = username;
    }
    if (password) {
      node.password = password;
    }
    if (parseBoolFlag(sp.get('tls'))) {
      node.tls = true;
    }
    if (parseBoolFlag(sp.get('skip-cert-verify')) || parseBoolFlag(sp.get('insecure'))) {
      node['skip-cert-verify'] = true;
    }
    return { rawNode: node };
  }

  if (scheme === 'http' || scheme === 'https') {
    const node: Record<string, unknown> = {
      name: hashName || `HTTP-${server}-${port}`,
      type: 'http',
      server,
      port,
      ...(scheme === 'https' ? { tls: true } : {})
    };
    if (username) {
      node.username = username;
    }
    if (password) {
      node.password = password;
    }
    if (parseBoolFlag(sp.get('skip-cert-verify')) || parseBoolFlag(sp.get('insecure'))) {
      node['skip-cert-verify'] = true;
    }
    return { rawNode: node };
  }

  return {
    skipped: {
      nodeName: hashName || undefined,
      protocol: scheme,
      reason: `不支持的分享链接协议 '${scheme}://'`
    }
  };
}

function splitSurgeArgs(rhs: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < rhs.length; i++) {
    const ch = rhs[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === ',' && !inQuotes) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
}

function parseSurgeConfText(text: string): {
  rawNodes: Record<string, unknown>[];
  skippedIssues: ProxySkippedIssue[];
  managedSubscriptionUrl?: string;
} {
  const rawNodes: Record<string, unknown>[] = [];
  const skippedIssues: ProxySkippedIssue[] = [];
  let managedSubscriptionUrl: string | undefined;

  const lines = text.split(/\r?\n/);
  let inProxySection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    if (line.startsWith('#!MANAGED-CONFIG')) {
      const m = /^#!MANAGED-CONFIG\s+(https?:\/\/\S+)/i.exec(line);
      if (m && m[1]) {
        managedSubscriptionUrl = m[1].trim();
      }
      continue;
    }
    if (line.startsWith('#') || line.startsWith('//') || line.startsWith(';')) {
      continue;
    }
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      inProxySection = secMatch[1].trim().toLowerCase() === 'proxy';
      continue;
    }
    if (!inProxySection) {
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const name = line.slice(0, eqIdx).trim();
    const rhs = line.slice(eqIdx + 1).trim();
    if (!name || !rhs) {
      continue;
    }

    const tokens = splitSurgeArgs(rhs);
    if (tokens.length === 0) {
      continue;
    }
    const protoRaw = tokens[0].toLowerCase();
    if (
      protoRaw === 'direct' ||
      protoRaw === 'reject' ||
      protoRaw === 'reject-tinygif' ||
      protoRaw === 'reject-drop'
    ) {
      continue;
    }
    if (
      EXPLICIT_UNSUPPORTED_PROPRIETARY_PROTOCOLS.has(protoRaw) ||
      protoRaw === 'wireguard'
    ) {
      skippedIssues.push({
        nodeName: name,
        protocol: protoRaw,
        reason:
          protoRaw === 'external'
            ? `已拦截 Surge external 本地可执行程序节点 '${name}'（安全边界禁止执行外部宿主进程）`
            : `不支持 Surge 专属/魔改协议 '${protoRaw}'，已自动跳过`
      });
      continue;
    }

    if (tokens.length < 3) {
      skippedIssues.push({
        nodeName: name,
        protocol: protoRaw,
        reason: `Surge 节点 '${name}' 缺少服务器或端口字段`
      });
      continue;
    }

    const server = tokens[1].trim();
    const port = Number(tokens[2].trim());
    const kv: Record<string, string> = {};
    const positionalExtras: string[] = [];
    for (let i = 3; i < tokens.length; i++) {
      const t = tokens[i];
      const kvEq = t.indexOf('=');
      if (kvEq > 0) {
        kv[t.slice(0, kvEq).trim().toLowerCase()] = t.slice(kvEq + 1).trim();
      } else if (t) {
        positionalExtras.push(t);
      }
    }

    const underlyingProxy = kv['underlying-proxy'] || kv['dialer-proxy'];
    const skipCert = parseBoolFlag(kv['skip-cert-verify']);
    const udpRelay = kv['udp-relay'] === undefined ? true : parseBoolFlag(kv['udp-relay']);
    const sni = kv.sni || kv['obfs-host'];

    if (protoRaw === 'ss' || protoRaw === 'custom') {
      if (protoRaw === 'custom') {
        skippedIssues.push({
          nodeName: name,
          protocol: 'custom',
          reason: `Surge 旧版 custom Shadowsocks 格式已弃用，请改用标准 ss 格式`
        });
        continue;
      }
      const node: Record<string, unknown> = {
        name,
        type: 'ss',
        server,
        port,
        cipher: kv['encrypt-method'] || 'aes-256-gcm',
        password: kv.password || '',
        udp: udpRelay
      };
      if (kv.obfs) {
        node.plugin = 'obfs';
        node['plugin-opts'] = {
          mode: kv.obfs,
          ...(kv['obfs-host'] ? { host: kv['obfs-host'] } : {})
        };
      }
      if (underlyingProxy) {
        node['dialer-proxy'] = underlyingProxy;
      }
      rawNodes.push(node);
    } else if (protoRaw === 'trojan') {
      const node: Record<string, unknown> = {
        name,
        type: 'trojan',
        server,
        port,
        password: kv.password || '',
        udp: udpRelay,
        ...(sni ? { sni } : {}),
        ...(skipCert ? { 'skip-cert-verify': true } : {})
      };
      if (parseBoolFlag(kv.ws)) {
        node.network = 'ws';
        node['ws-opts'] = {
          ...(kv['ws-path'] ? { path: kv['ws-path'] } : {})
        };
      }
      if (underlyingProxy) {
        node['dialer-proxy'] = underlyingProxy;
      }
      rawNodes.push(node);
    } else if (protoRaw === 'vmess') {
      const node: Record<string, unknown> = {
        name,
        type: 'vmess',
        server,
        port,
        uuid: kv.username || kv.uuid || '',
        alterId: 0,
        cipher: 'auto',
        udp: udpRelay,
        tls: parseBoolFlag(kv.tls),
        ...(sni ? { servername: sni } : {}),
        ...(skipCert ? { 'skip-cert-verify': true } : {})
      };
      if (parseBoolFlag(kv.ws)) {
        node.network = 'ws';
        node['ws-opts'] = {
          ...(kv['ws-path'] ? { path: kv['ws-path'] } : {})
        };
      }
      if (underlyingProxy) {
        node['dialer-proxy'] = underlyingProxy;
      }
      rawNodes.push(node);
    } else if (protoRaw === 'hysteria2' || protoRaw === 'hy2') {
      const node: Record<string, unknown> = {
        name,
        type: 'hysteria2',
        server,
        port,
        password: kv.password || '',
        udp: true,
        ...(sni ? { sni } : {}),
        ...(skipCert ? { 'skip-cert-verify': true } : {})
      };
      if (underlyingProxy) {
        node['dialer-proxy'] = underlyingProxy;
      }
      rawNodes.push(node);
    } else if (protoRaw === 'tuic' || protoRaw === 'tuic-v5') {
      const node: Record<string, unknown> = {
        name,
        type: 'tuic',
        server,
        port,
        udp: true,
        ...(kv.token ? { token: kv.token } : {}),
        ...(kv.uuid ? { uuid: kv.uuid } : {}),
        ...(kv.password ? { password: kv.password } : {}),
        ...(sni ? { sni } : {}),
        ...(skipCert ? { 'skip-cert-verify': true } : {})
      };
      if (underlyingProxy) {
        node['dialer-proxy'] = underlyingProxy;
      }
      rawNodes.push(node);
    } else if (protoRaw === 'socks5' || protoRaw === 'socks5-tls') {
      const username = kv.username ?? positionalExtras[0];
      const password = kv.password ?? positionalExtras[1];
      const node: Record<string, unknown> = {
        name,
        type: 'socks5',
        server,
        port,
        udp: udpRelay,
        ...(protoRaw === 'socks5-tls' || parseBoolFlag(kv.tls) ? { tls: true } : {}),
        ...(username ? { username } : {}),
        ...(password ? { password } : {}),
        ...(skipCert ? { 'skip-cert-verify': true } : {})
      };
      if (underlyingProxy) {
        node['dialer-proxy'] = underlyingProxy;
      }
      rawNodes.push(node);
    } else if (protoRaw === 'http' || protoRaw === 'https') {
      const username = kv.username ?? positionalExtras[0];
      const password = kv.password ?? positionalExtras[1];
      const node: Record<string, unknown> = {
        name,
        type: 'http',
        server,
        port,
        ...(protoRaw === 'https' || parseBoolFlag(kv.tls) ? { tls: true } : {}),
        ...(username ? { username } : {}),
        ...(password ? { password } : {}),
        ...(sni ? { sni } : {}),
        ...(skipCert ? { 'skip-cert-verify': true } : {})
      };
      if (underlyingProxy) {
        node['dialer-proxy'] = underlyingProxy;
      }
      rawNodes.push(node);
    } else if (protoRaw === 'snell') {
      const node: Record<string, unknown> = {
        name,
        type: 'snell',
        server,
        port,
        psk: kv.psk || '',
        ...(kv.version ? { version: Number(kv.version) } : {}),
        ...(underlyingProxy ? { 'dialer-proxy': underlyingProxy } : {})
      };
      rawNodes.push(node);
    } else {
      skippedIssues.push({
        nodeName: name,
        protocol: protoRaw,
        reason: `不支持的 Surge 节点协议 '${protoRaw}'，已自动跳过`
      });
    }
  }

  return { rawNodes, skippedIssues, managedSubscriptionUrl };
}

function parseShadowsocksXNgJson(text: string): {
  rawNodes: Record<string, unknown>[];
  skippedIssues: ProxySkippedIssue[];
} {
  const rawNodes: Record<string, unknown>[] = [];
  const skippedIssues: ProxySkippedIssue[] = [];
  const parsed = JSON.parse(text) as Record<string, unknown>;
  const profilesList = Array.isArray(parsed.ServerProfiles)
    ? parsed.ServerProfiles
    : Array.isArray(parsed.configs)
      ? parsed.configs
      : Array.isArray(parsed.servers)
        ? parsed.servers
        : [];

  for (let i = 0; i < profilesList.length; i++) {
    const item = profilesList[i];
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const server = String(rec.ServerHost ?? rec.server ?? '').trim();
    const port = Number(rec.ServerPort ?? rec.server_port ?? rec.port ?? 0);
    const cipher = String(rec.Method ?? rec.method ?? '').trim();
    const password = String(rec.Password ?? rec.password ?? '');
    const remark = String(rec.Remark ?? rec.remarks ?? rec.name ?? '').trim();
    rawNodes.push({
      name: remark || `SSX-NG-${i + 1}`,
      type: 'ss',
      server,
      port,
      cipher,
      password,
      udp: true
    });
  }

  return { rawNodes, skippedIssues };
}

function validateAndNormalizeRawMihomoNode(
  rawEntry: unknown,
  index: number,
  usedNames: Set<string>,
  allowLoopbackForTesting: boolean
): { node?: SanitizedParsedProxyNode; skipped?: ProxySkippedIssue } {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    return {
      skipped: {
        reason: `第 ${index + 1} 条节点配置不是合法对象`
      }
    };
  }

  const rawRec = rawEntry as Record<string, unknown>;
  const baseName = String(rawRec.name ?? '').trim() || `Node-${index + 1}`;
  let rawType = String(rawRec.type ?? '')
    .trim()
    .toLowerCase();
  if (rawType === 'hy2') {
    rawType = 'hysteria2';
  }

  if (!rawType) {
    return {
      skipped: {
        nodeName: baseName,
        reason: `节点 '${baseName}' 缺少协议类型 (type)`
      }
    };
  }

  if (EXPLICIT_UNSUPPORTED_PROPRIETARY_PROTOCOLS.has(rawType)) {
    return {
      skipped: {
        nodeName: baseName,
        protocol: rawType,
        reason: `不支持客户端私有/魔改协议 '${rawType}'，已自动跳过`
      }
    };
  }

  if (!SUPPORTED_MIHOMO_PROTOCOLS.has(rawType)) {
    return {
      skipped: {
        nodeName: baseName,
        protocol: rawType,
        reason: `不支持的节点协议 '${rawType}'，已自动跳过`
      }
    };
  }

  const server = String(rawRec.server ?? '')
    .trim()
    .replace(/^\[|\]$/g, '');
  if (!server || /[\s\0\r\n/\\@]/.test(server)) {
    return {
      skipped: {
        nodeName: baseName,
        protocol: rawType,
        reason: `节点 '${baseName}' 服务器地址 (server) 非法或为空`
      }
    };
  }

  if (!allowLoopbackForTesting && isLoopbackOrUnspecifiedUpstreamServer(server)) {
    return {
      skipped: {
        nodeName: baseName,
        protocol: rawType,
        reason: LOOPBACK_UPSTREAM_REJECT_REASON
      }
    };
  }

  const port = Number(rawRec.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      skipped: {
        nodeName: baseName,
        protocol: rawType,
        reason: `节点 '${baseName}' 端口号 (${String(rawRec.port)}) 无效`
      }
    };
  }

  // Protocol-specific required credential fields sanity check
  if ((rawType === 'vless' || rawType === 'vmess') && !String(rawRec.uuid ?? '').trim()) {
    return {
      skipped: {
        nodeName: baseName,
        protocol: rawType,
        reason: `节点 '${baseName}' (${rawType}) 缺少必需的 uuid 字段`
      }
    };
  }
  if (rawType === 'trojan' && !String(rawRec.password ?? '').length) {
    return {
      skipped: {
        nodeName: baseName,
        protocol: rawType,
        reason: `节点 '${baseName}' (trojan) 缺少必需的 password 字段`
      }
    };
  }
  if (
    rawType === 'ss' &&
    (!String(rawRec.cipher ?? '').trim() || rawRec.password === undefined)
  ) {
    return {
      skipped: {
        nodeName: baseName,
        protocol: rawType,
        reason: `节点 '${baseName}' (ss) 缺少必需的 cipher 或 password 字段`
      }
    };
  }

  const { cleaned, strippedKeys } = sanitizeMihomoProxyObject(rawRec);

  // Deduplicate node name within the same source
  let uniqueName = baseName;
  let dupSeq = 2;
  while (usedNames.has(uniqueName)) {
    uniqueName = `${baseName} #${dupSeq++}`;
  }
  usedNames.add(uniqueName);

  cleaned.name = uniqueName;
  cleaned.type = rawType;
  cleaned.server = server;
  cleaned.port = port;
  if (typeof rawRec.password === 'number' || typeof rawRec.password === 'boolean') {
    cleaned.password = String(rawRec.password);
  }

  let importedDialerProxyName: string | undefined;
  if (typeof cleaned['dialer-proxy'] === 'string' && cleaned['dialer-proxy'].trim()) {
    const dp = cleaned['dialer-proxy'].trim();
    if (dp === uniqueName || dp === baseName) {
      delete cleaned['dialer-proxy'];
      return {
        skipped: {
          nodeName: uniqueName,
          protocol: rawType,
          reason: `节点 '${uniqueName}' 的 dialer-proxy 指向自身（自环链路），已拦截`
        }
      };
    }
    importedDialerProxyName = dp;
    cleaned['dialer-proxy'] = dp;
  } else {
    delete cleaned['dialer-proxy'];
  }

  return {
    node: {
      name: uniqueName,
      type: rawType,
      server,
      port,
      countryCodeHint: inferCountryCodeFromNodeName(uniqueName),
      ...(importedDialerProxyName ? { importedDialerProxyName } : {}),
      mihomoConfig: cleaned,
      strippedDangerousKeys: strippedKeys
    }
  };
}

export function parseAndSanitizeProxyPayload(
  rawInput: Buffer | string,
  options: ParseProxyPayloadOptions = {}
): ParsedProxyPayloadResult {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput, 'utf8');
  if (buf.byteLength > MAX_PROXY_IMPORT_BYTES) {
    throw new Error(
      `导入配置大小（${(buf.byteLength / (1024 * 1024)).toFixed(2)} MiB）超出 8 MiB 安全上限，已拒绝解析`
    );
  }

  const enc = detectEncryptedConfigFormat(buf);
  if (enc.encrypted) {
    return {
      nodes: [],
      skippedIssues: [],
      strippedDangerousKeyCount: 0,
      encryptedError: enc.message
    };
  }

  const allowLoopbackForTesting =
    options.allowLoopbackForTesting === true ||
    process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM === '1';

  const text = buf.toString('utf8').replace(/^\uFEFF/, '');
  const trimmed = text.trim();
  if (!trimmed) {
    return {
      nodes: [],
      skippedIssues: [],
      strippedDangerousKeyCount: 0
    };
  }

  const hint = options.formatHint ?? 'auto';
  let rawEntries: unknown[] = [];
  const skippedIssues: ProxySkippedIssue[] = [];
  let managedSubscriptionUrl: string | undefined;

  const looksLikeShareUriList = (s: string): boolean =>
    /^(vless|vmess|trojan|ss|ssr|hysteria2|hy2|tuic|socks5|socks5h|socks|https?|ninja|nexo|masque):\/\//im.test(
      s
    );

  const looksLikeSurgeConf = (s: string): boolean =>
    /^\[Proxy\]\s*$/im.test(s) || /^#!MANAGED-CONFIG\s+/im.test(s);

  if (hint === 'ssxng-json' || (hint === 'auto' && trimmed.startsWith('{') && /"ServerProfiles"\s*:/.test(trimmed))) {
    const ssx = parseShadowsocksXNgJson(trimmed);
    rawEntries = ssx.rawNodes;
    skippedIssues.push(...ssx.skippedIssues);
  } else if (hint === 'surge-conf' || (hint === 'auto' && looksLikeSurgeConf(trimmed))) {
    const surge = parseSurgeConfText(trimmed);
    rawEntries = surge.rawNodes;
    skippedIssues.push(...surge.skippedIssues);
    managedSubscriptionUrl = surge.managedSubscriptionUrl;
  } else if (hint === 'links' || (hint === 'auto' && !/\bproxies\s*:/i.test(trimmed))) {
    let linesText = trimmed;
    if (!looksLikeShareUriList(linesText)) {
      const maybeDecoded = safeBase64DecodeUtf8(linesText);
      if (maybeDecoded && (looksLikeShareUriList(maybeDecoded) || /\bproxies\s*:/i.test(maybeDecoded))) {
        if (/\bproxies\s*:/i.test(maybeDecoded) && hint === 'auto') {
          return parseAndSanitizeProxyPayload(maybeDecoded, {
            ...options,
            formatHint: 'clash-yaml'
          });
        }
        linesText = maybeDecoded;
      } else if (hint === 'auto') {
        // Might still be valid YAML without `proxies:` top-level regex match on single line
        try {
          const doc = YAML.parse(trimmed, { maxAliasCount: 64 }) as unknown;
          if (doc && typeof doc === 'object' && Array.isArray((doc as Record<string, unknown>).proxies)) {
            rawEntries = (doc as Record<string, unknown>).proxies as unknown[];
            linesText = '';
          }
        } catch {
          // Fall through to line-by-line parser
        }
      }
    }

    if (linesText) {
      const lines = linesText.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#') || line.startsWith('//')) {
          continue;
        }
        const parsedUri = parseShareUriLine(line, i);
        if (parsedUri.rawNode) {
          rawEntries.push(parsedUri.rawNode);
        } else if (parsedUri.skipped) {
          skippedIssues.push(parsedUri.skipped);
        }
      }
    }
  } else {
    // Safe zero-JS YAML parser (`yaml` package with alias bomb guard)
    let doc: unknown;
    try {
      doc = YAML.parse(trimmed, { maxAliasCount: 64 });
    } catch (err) {
      throw new Error(
        `YAML 配置语法解析失败：${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (doc && typeof doc === 'object' && !Array.isArray(doc)) {
      const rec = doc as Record<string, unknown>;
      if (Array.isArray(rec.proxies)) {
        rawEntries = rec.proxies;
      }
    } else if (Array.isArray(doc)) {
      rawEntries = doc;
    }
  }

  const usedNames = new Set<string>();
  const prelimNodes: SanitizedParsedProxyNode[] = [];
  let strippedDangerousKeyCount = 0;

  for (let i = 0; i < rawEntries.length; i++) {
    const res = validateAndNormalizeRawMihomoNode(
      rawEntries[i],
      i,
      usedNames,
      allowLoopbackForTesting
    );
    if (res.node) {
      strippedDangerousKeyCount += res.node.strippedDangerousKeys.length;
      prelimNodes.push(res.node);
    } else if (res.skipped) {
      skippedIssues.push(res.skipped);
    }
  }

  // Verify imported `dialer-proxy` references within this payload are acyclic and exist
  const byName = new Map<string, SanitizedParsedProxyNode>(
    prelimNodes.map((n) => [n.name, n])
  );
  const validNodes: SanitizedParsedProxyNode[] = [];

  for (const node of prelimNodes) {
    if (!node.importedDialerProxyName) {
      validNodes.push(node);
      continue;
    }
    const visited = new Set<string>([node.name]);
    let curName: string | undefined = node.importedDialerProxyName;
    let chainInvalidReason: string | null = null;
    let depth = 0;
    while (curName) {
      depth += 1;
      if (depth > 8) {
        chainInvalidReason = `节点 '${node.name}' 的 dialer-proxy 链条跳数超过 8 跳安全上限`;
        break;
      }
      if (visited.has(curName)) {
        chainInvalidReason = `节点 '${node.name}' 的 dialer-proxy 存在循环引用链路 (${curName})`;
        break;
      }
      const target = byName.get(curName);
      if (!target) {
        chainInvalidReason = `节点 '${node.name}' 引用的前置中转节点 '${curName}' 不存在或已被安全策略过滤`;
        break;
      }
      visited.add(curName);
      curName = target.importedDialerProxyName;
    }

    if (chainInvalidReason) {
      skippedIssues.push({
        nodeName: node.name,
        protocol: node.type,
        reason: chainInvalidReason
      });
    } else {
      validNodes.push(node);
    }
  }

  return {
    nodes: validNodes,
    skippedIssues,
    ...(managedSubscriptionUrl ? { managedSubscriptionUrl } : {}),
    strippedDangerousKeyCount
  };
}

function extractSafeSubscriptionHost(rawUrl?: string): string | undefined {
  if (!rawUrl) {
    return undefined;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  } catch {
    return undefined;
  }
}

export interface ProxyNodePoolServiceOptions {
  userDataDir: string;
}

export class ProxyNodePoolService {
  public readonly userDataDir: string;
  public readonly poolFilePath: string;

  private sources: StoredProxySourceRecord[] = [];
  private nodes: StoredProxyNodeRecord[] = [];
  private updatedAt: string = new Date().toISOString();
  private loaded = false;

  constructor(options: ProxyNodePoolServiceOptions) {
    this.userDataDir = path.resolve(options.userDataDir);
    this.poolFilePath = path.join(this.userDataDir, 'proxy-node-pool.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (this.loaded) {
      return;
    }
    this.loaded = true;
    fs.mkdirSync(this.userDataDir, { recursive: true, mode: 0o700 });

    if (!fs.existsSync(this.poolFilePath)) {
      return;
    }

    try {
      // Enforce 0600 on existing pool file
      try {
        fs.chmodSync(this.poolFilePath, 0o600);
      } catch {
        // Ignore chmod failure on read-only test mounts
      }
      const raw = fs.readFileSync(this.poolFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ProxyNodePoolDiskFile>;
      if (Array.isArray(parsed.sources)) {
        this.sources = parsed.sources.filter(
          (s): s is StoredProxySourceRecord =>
            Boolean(s && typeof s === 'object' && typeof s.id === 'string' && typeof s.name === 'string')
        );
      }
      if (Array.isArray(parsed.nodes)) {
        const allowLoopback = process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM === '1';
        const revalidated: StoredProxyNodeRecord[] = [];
        for (const item of parsed.nodes) {
          if (
            !item ||
            typeof item !== 'object' ||
            typeof item.id !== 'string' ||
            typeof item.sourceId !== 'string' ||
            typeof item.server !== 'string' ||
            !item.mihomoConfig ||
            typeof item.mihomoConfig !== 'object'
          ) {
            continue;
          }
          if (!allowLoopback && isLoopbackOrUnspecifiedUpstreamServer(item.server)) {
            continue;
          }
          const { cleaned } = sanitizeMihomoProxyObject(item.mihomoConfig);
          revalidated.push({
            ...item,
            countryCodeHint:
              item.countryCodeHint !== undefined
                ? item.countryCodeHint
                : inferCountryCodeFromNodeName(item.name),
            latencyMs: typeof item.latencyMs === 'number' ? item.latencyMs : null,
            lastTestedAt: typeof item.lastTestedAt === 'string' ? item.lastTestedAt : null,
            mihomoConfig: cleaned
          });
        }
        this.nodes = revalidated;
      }
      if (typeof parsed.updatedAt === 'string' && parsed.updatedAt) {
        this.updatedAt = parsed.updatedAt;
      }
    } catch {
      // Corrupt file fallback: reset in-memory pool cleanly without crashing boot
      this.sources = [];
      this.nodes = [];
    }
  }

  /**
   * Persists `<userData>/proxy-node-pool.json` strictly with `0600` permissions
   * using atomic `.tmp + fsync + rename`.
   */
  private persistToDisk(): void {
    fs.mkdirSync(this.userDataDir, { recursive: true, mode: 0o700 });
    this.updatedAt = new Date().toISOString();

    const payload: ProxyNodePoolDiskFile = {
      schemaVersion: 1,
      updatedAt: this.updatedAt,
      sources: this.sources,
      nodes: this.nodes
    };

    const serialized = JSON.stringify(payload, null, 2) + '\n';
    const tmpPath = `${this.poolFilePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;

    const fd = fs.openSync(
      tmpPath,
      fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_WRONLY,
      0o600
    );
    try {
      fs.writeFileSync(fd, serialized, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, this.poolFilePath);
    fs.chmodSync(this.poolFilePath, 0o600);
  }

  private toSourceSummary(source: StoredProxySourceRecord): ProxySourceSummary {
    const nodeCount = this.nodes.filter((n) => n.sourceId === source.id).length;
    const subscriptionHost = extractSafeSubscriptionHost(source.subscriptionUrl);
    return {
      id: source.id,
      kind: source.kind,
      name: source.name,
      ...(source.clientName ? { clientName: source.clientName } : {}),
      ...(subscriptionHost ? { subscriptionHost } : {}),
      refreshable: Boolean(source.subscriptionUrl),
      nodeCount,
      skippedCount: source.skippedCount,
      skippedIssues: source.skippedIssues.slice(0, 50),
      createdAt: source.createdAt,
      updatedAt: source.updatedAt,
      ...(source.lastRefreshedAt ? { lastRefreshedAt: source.lastRefreshedAt } : {})
    };
  }

  private toNodeSummary(
    node: StoredProxyNodeRecord,
    sourceById: Map<string, StoredProxySourceRecord>
  ): ProxyNodeSummary {
    const src = sourceById.get(node.sourceId);
    const serverFingerprint = computeProxyServerFingerprint(node.server);
    return {
      id: node.id,
      sourceId: node.sourceId,
      sourceName: src?.name ?? '未知来源',
      ...(src?.clientName ? { clientName: src.clientName } : {}),
      name: node.name,
      type: node.type,
      serverMasked: maskProxyServerForDisplay(node.server),
      ...(serverFingerprint ? { serverFingerprint } : {}),
      usesVisionFlow: detectProxyNodeVisionFlow(node.type, node.mihomoConfig),
      port: node.port,
      countryCodeHint: node.countryCodeHint,
      hasImportedChain: Boolean(node.importedDialerProxyName),
      latencyMs: node.latencyMs,
      lastTestedAt: node.lastTestedAt
    };
  }

  public getSnapshot(): ProxyPoolSnapshot {
    const sourceById = new Map(this.sources.map((s) => [s.id, s]));
    return {
      sources: this.sources.map((s) => this.toSourceSummary(s)),
      nodes: this.nodes.map((n) => this.toNodeSummary(n, sourceById)),
      totalNodes: this.nodes.length,
      updatedAt: this.updatedAt
    };
  }

  public getNodeSummaryById(nodeId: string): ProxyNodeSummary | null {
    const found = this.nodes.find((n) => n.id === nodeId);
    if (!found) {
      return null;
    }
    const sourceById = new Map(this.sources.map((s) => [s.id, s]));
    return this.toNodeSummary(found, sourceById);
  }

  /**
   * Main-process internal lookup (NEVER expose raw return value over IPC).
   */
  public getInternalNodeById(nodeId: string): StoredProxyNodeRecord | null {
    const found = this.nodes.find((n) => n.id === nodeId);
    if (!found) {
      return null;
    }
    return {
      ...found,
      mihomoConfig: structuredClone(found.mihomoConfig)
    };
  }

  /**
   * Resolves a pool node and unrolls any imported `dialer-proxy` chain within the same `sourceId`,
   * guaranteeing cycle-free hop ordering from first-hop (`orderedHops[0]`) to `targetNode`.
   */
  public resolveNodeWithImportedChain(nodeId: string): ResolvedPoolNodeChain {
    const target = this.nodes.find((n) => n.id === nodeId);
    if (!target) {
      throw new Error(`节点池中未找到所选节点（ID: ${nodeId}），该节点可能已被删除，请重新选择代理节点`);
    }

    const sameSourceByName = new Map<string, StoredProxyNodeRecord>();
    for (const item of this.nodes) {
      if (item.sourceId === target.sourceId) {
        sameSourceByName.set(item.name, item);
      }
    }

    const reversedChain: StoredProxyNodeRecord[] = [target];
    const visitedIds = new Set<string>([target.id]);
    let curDialerName = target.importedDialerProxyName;

    while (curDialerName) {
      if (reversedChain.length > 8) {
        throw new Error(`节点 "${target.name}" 的导入链式跳数超出 8 跳安全上限`);
      }
      const parent = sameSourceByName.get(curDialerName);
      if (!parent) {
        throw new Error(
          `节点 "${target.name}" 依赖的前置中转节点 "${curDialerName}" 在当前节点池来源中不存在`
        );
      }
      if (visitedIds.has(parent.id)) {
        throw new Error(`节点 "${target.name}" 的前置 dialer-proxy 存在循环引用链路`);
      }
      visitedIds.add(parent.id);
      reversedChain.push(parent);
      curDialerName = parent.importedDialerProxyName;
    }

    const orderedHops = reversedChain.reverse().map((item) => ({
      ...item,
      mihomoConfig: structuredClone(item.mihomoConfig)
    }));

    return {
      targetNode: orderedHops[orderedHops.length - 1],
      orderedHops
    };
  }

  private upsertSourceWithParsedNodes(params: {
    existingSourceId?: string;
    kind: ProxySourceKind;
    name: string;
    clientName?: string;
    subscriptionUrl?: string;
    parsed: ParsedProxyPayloadResult;
  }): ProxyPoolImportResult {
    const { parsed } = params;
    if (parsed.encryptedError) {
      throw new Error(parsed.encryptedError);
    }
    if (parsed.nodes.length === 0) {
      const topReason = parsed.skippedIssues[0]?.reason;
      throw new Error(
        topReason
          ? `未找到可用代理节点：${topReason}`
          : '未在该配置中解析到任何受支持的代理节点'
      );
    }

    const now = new Date().toISOString();
    let source: StoredProxySourceRecord;

    const existingIdx = params.existingSourceId
      ? this.sources.findIndex((s) => s.id === params.existingSourceId)
      : -1;

    // Preserve node IDs on refresh when `(name, type)` matches so bound CageProfiles never break!
    const priorNodeIdByKey = new Map<string, StoredProxyNodeRecord>();
    if (existingIdx >= 0) {
      const existingSource = this.sources[existingIdx];
      for (const oldNode of this.nodes) {
        if (oldNode.sourceId === existingSource.id) {
          priorNodeIdByKey.set(`${oldNode.type}::${oldNode.name}`, oldNode);
        }
      }
      source = {
        ...existingSource,
        name: params.name.trim() || existingSource.name,
        skippedCount: parsed.skippedIssues.length,
        skippedIssues: parsed.skippedIssues.slice(0, 100),
        updatedAt: now,
        lastRefreshedAt: now
      };
      this.sources[existingIdx] = source;
      this.nodes = this.nodes.filter((n) => n.sourceId !== source.id);
    } else {
      source = {
        id: `psrc-${crypto.randomBytes(6).toString('hex')}`,
        kind: params.kind,
        name: params.name.trim() || '导入节点源',
        ...(params.clientName ? { clientName: params.clientName } : {}),
        ...(params.subscriptionUrl ? { subscriptionUrl: params.subscriptionUrl } : {}),
        skippedCount: parsed.skippedIssues.length,
        skippedIssues: parsed.skippedIssues.slice(0, 100),
        createdAt: now,
        updatedAt: now,
        ...(params.subscriptionUrl ? { lastRefreshedAt: now } : {})
      };
      this.sources.push(source);
    }

    const insertedRecords: StoredProxyNodeRecord[] = [];
    for (const item of parsed.nodes) {
      const prior = priorNodeIdByKey.get(`${item.type}::${item.name}`);
      const nodeRecord: StoredProxyNodeRecord = {
        id: prior?.id ?? `pnode-${crypto.randomBytes(6).toString('hex')}`,
        sourceId: source.id,
        name: item.name,
        type: item.type,
        server: item.server,
        port: item.port,
        countryCodeHint: item.countryCodeHint,
        ...(item.importedDialerProxyName
          ? { importedDialerProxyName: item.importedDialerProxyName }
          : {}),
        latencyMs: prior?.latencyMs ?? null,
        lastTestedAt: prior?.lastTestedAt ?? null,
        mihomoConfig: structuredClone(item.mihomoConfig)
      };
      this.nodes.push(nodeRecord);
      insertedRecords.push(nodeRecord);
    }

    this.persistToDisk();

    const sourceById = new Map(this.sources.map((s) => [s.id, s]));
    const importedSummaries = insertedRecords.map((n) => this.toNodeSummary(n, sourceById));
    const warning =
      parsed.skippedIssues.length > 0
        ? `成功导入 ${importedSummaries.length} 个节点，自动跳过 ${parsed.skippedIssues.length} 个不兼容或受限项`
        : undefined;

    return {
      ok: true,
      source: this.toSourceSummary(source),
      importedNodes: importedSummaries,
      importedCount: importedSummaries.length,
      skippedCount: parsed.skippedIssues.length,
      skippedIssues: parsed.skippedIssues.slice(0, 50),
      ...(warning ? { warning } : {}),
      pool: this.getSnapshot()
    };
  }

  public importPreParsedClientSource(params: {
    clientName: string;
    configName: string;
    subscriptionUrl?: string;
    parsed: ParsedProxyPayloadResult;
  }): ProxyPoolImportResult {
    return this.upsertSourceWithParsedNodes({
      kind: 'client',
      name: `${params.clientName} · ${params.configName}`,
      clientName: params.clientName,
      subscriptionUrl: params.subscriptionUrl,
      parsed: params.parsed
    });
  }

  private async fetchSubscriptionPayload(rawUrl: string): Promise<{
    bodyText: string;
    suggestedName: string;
  }> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl.trim());
    } catch {
      throw new Error('无效的订阅链接格式，请输入以 https:// 或 http:// 开头的完整订阅地址');
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error(`订阅链接仅支持 https:// 或 http:// 协议（当前为 ${parsedUrl.protocol}）`);
    }

    const abortController = new AbortController();
    const stream = await openElectronNetStream({
      url: parsedUrl.toString(),
      userAgent: SUBSCRIPTION_FETCH_USER_AGENT,
      signal: abortController.signal,
      timeoutMs: 25000,
      timeoutErrorMessage: '拉取远程订阅超时（25s），请检查网络连接或 macOS 系统代理设置'
    });

    if (stream.status < 200 || stream.status >= 300) {
      await stream.cancel();
      throw new Error(
        `拉取订阅失败（${formatHttpStatusLabel(stream.status, stream.statusText)}）`
      );
    }

    const contentDisp = stream.headers.get('content-disposition') ?? '';
    let suggestedName = parsedUrl.hostname;
    const utf8Star = /filename\*=UTF-8''([^;\r\n]+)/i.exec(contentDisp);
    const plainName = /filename="?([^";\r\n]+)"?/i.exec(contentDisp);
    if (utf8Star?.[1]) {
      suggestedName = safeDecodeURIComponent(utf8Star[1]).replace(/\.(ya?ml|conf|txt)$/i, '');
    } else if (plainName?.[1]) {
      suggestedName = plainName[1].trim().replace(/\.(ya?ml|conf|txt)$/i, '');
    }

    const bodyText = await stream.readBodyText({
      maxBytes: MAX_PROXY_IMPORT_BYTES,
      overflowErrorMessage: '远程订阅响应超过 8 MiB 安全上限，已中止下载'
    });

    return {
      bodyText,
      suggestedName: suggestedName.trim() || parsedUrl.hostname
    };
  }

  public async importFromSubscriptionUrl(
    input: ProxyPoolImportUrlInput,
    options?: ParseProxyPayloadOptions
  ): Promise<ProxyPoolImportResult> {
    const cleanUrl = (input.url ?? '').trim();
    if (!cleanUrl) {
      throw new Error('订阅链接不能为空');
    }
    const { bodyText, suggestedName } = await this.fetchSubscriptionPayload(cleanUrl);
    const parsed = parseAndSanitizeProxyPayload(bodyText, options);
    const finalName = input.name?.trim() || `订阅 · ${suggestedName}`;

    return this.upsertSourceWithParsedNodes({
      kind: 'subscription',
      name: finalName,
      subscriptionUrl: cleanUrl,
      parsed
    });
  }

  public importFromLocalFilePath(
    filePath: string,
    customName?: string,
    options?: ParseProxyPayloadOptions
  ): ProxyPoolImportResult {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error('所选本地配置文件不存在');
    }
    const st = fs.statSync(resolved);
    if (!st.isFile()) {
      throw new Error('所选路径不是有效的配置文件');
    }
    if (st.size > MAX_PROXY_IMPORT_BYTES) {
      throw new Error(
        `配置文件大小（${(st.size / (1024 * 1024)).toFixed(2)} MiB）超过 8 MiB 安全上限`
      );
    }

    const rawBuf = fs.readFileSync(resolved);
    const ext = path.extname(resolved).toLowerCase();
    const formatHint: ParseProxyPayloadOptions['formatHint'] =
      options?.formatHint ??
      (ext === '.conf' ? 'surge-conf' : ext === '.yaml' || ext === '.yml' ? 'clash-yaml' : 'auto');
    const parsed = parseAndSanitizeProxyPayload(rawBuf, {
      ...options,
      formatHint
    });

    const baseName = path.basename(resolved, path.extname(resolved));
    return this.upsertSourceWithParsedNodes({
      kind: 'file',
      name: customName?.trim() || `文件 · ${baseName}`,
      subscriptionUrl: parsed.managedSubscriptionUrl,
      parsed
    });
  }

  public importFromShareLinks(
    input: ProxyPoolImportLinksInput,
    options?: ParseProxyPayloadOptions
  ): ProxyPoolImportResult {
    const content = input.content ?? '';
    if (!content.trim()) {
      throw new Error('请粘贴至少一条代理分享链接或 Base64 节点列表');
    }
    const parsed = parseAndSanitizeProxyPayload(content, {
      ...options,
      formatHint: options?.formatHint ?? 'auto'
    });
    const timestampTag = new Date().toISOString().slice(5, 16).replace('T', ' ');
    return this.upsertSourceWithParsedNodes({
      kind: 'links',
      name: input.name?.trim() || `分享链接 (${timestampTag})`,
      parsed
    });
  }

  public async refreshSource(
    sourceId: string,
    options?: ParseProxyPayloadOptions
  ): Promise<ProxyPoolImportResult> {
    const existing = this.sources.find((s) => s.id === sourceId);
    if (!existing) {
      throw new Error(`未找到节点来源 (ID: ${sourceId})`);
    }
    if (!existing.subscriptionUrl) {
      throw new Error(`节点来源 "${existing.name}" 不包含远程订阅地址，无法在线刷新`);
    }

    const { bodyText } = await this.fetchSubscriptionPayload(existing.subscriptionUrl);
    const parsed = parseAndSanitizeProxyPayload(bodyText, options);

    return this.upsertSourceWithParsedNodes({
      existingSourceId: existing.id,
      kind: existing.kind,
      name: existing.name,
      clientName: existing.clientName,
      subscriptionUrl: existing.subscriptionUrl,
      parsed
    });
  }

  public deleteSource(sourceId: string): ProxyPoolDeleteSourceResult {
    const idx = this.sources.findIndex((s) => s.id === sourceId);
    if (idx === -1) {
      return {
        ok: false,
        deletedSourceId: sourceId,
        removedNodeCount: 0,
        pool: this.getSnapshot()
      };
    }

    this.sources.splice(idx, 1);
    const beforeCount = this.nodes.length;
    this.nodes = this.nodes.filter((n) => n.sourceId !== sourceId);
    const removedNodeCount = beforeCount - this.nodes.length;
    this.persistToDisk();

    return {
      ok: true,
      deletedSourceId: sourceId,
      removedNodeCount,
      pool: this.getSnapshot()
    };
  }

  public updateNodeLatencies(
    updates: Array<{ nodeId: string; latencyMs: number | null; testedAt: string }>
  ): ProxyPoolSnapshot {
    if (updates.length === 0) {
      return this.getSnapshot();
    }
    const byId = new Map(updates.map((u) => [u.nodeId, u]));
    let changed = false;
    for (const node of this.nodes) {
      const hit = byId.get(node.id);
      if (hit) {
        node.latencyMs = hit.latencyMs;
        node.lastTestedAt = hit.testedAt;
        changed = true;
      }
    }
    if (changed) {
      this.persistToDisk();
    }
    return this.getSnapshot();
  }

  /**
   * Step 6.2: Exports the ordered `mihomoConfig` snapshot chain for a bound pool node
   * so it can be encrypted inside `<cageId>.gulucage` (`proxySecrets.poolNodes`).
   */
  public exportSyncedNodeChainForBackup(nodeId: string): SyncedPoolNodeSnapshot[] {
    const cleanId = (nodeId ?? '').trim();
    if (!cleanId) {
      return [];
    }
    const found = this.nodes.find((n) => n.id === cleanId);
    if (!found) {
      return [];
    }
    const chain = this.resolveNodeWithImportedChain(cleanId);
    return chain.orderedHops.map((hop) => ({
      id: hop.id,
      name: hop.name,
      type: hop.type,
      server: hop.server,
      port: hop.port,
      countryCodeHint: hop.countryCodeHint,
      ...(hop.importedDialerProxyName
        ? { importedDialerProxyName: hop.importedDialerProxyName }
        : {}),
      mihomoConfig: structuredClone(hop.mihomoConfig)
    }));
  }

  /**
   * Step 6.2: Ensures all encrypted pool node snapshots referenced by a restored `.gulucage`
   * exist in this Mac's `ProxyNodePoolService`. If a node is missing on this Mac (e.g., another Mac
   * without Clash Verge imported), creates/reuses a `"云端同步节点"` source and inserts the sanitized
   * node preserving its exact `id` so the restored CageProfile connects immediately out-of-the-box.
   */
  public restoreSyncedNodesFromBackup(
    snapshots: SyncedPoolNodeSnapshot[],
    options?: {
      sourceDeviceName?: string;
      allowLoopbackForTesting?: boolean;
    }
  ): { restoredNodeCount: number; sourceId: string | null } {
    if (!Array.isArray(snapshots) || snapshots.length === 0) {
      return { restoredNodeCount: 0, sourceId: null };
    }

    const allowLoopback =
      Boolean(options?.allowLoopbackForTesting) ||
      process.env.GULUGULU_ALLOW_LOOPBACK_POOL_NODE === '1' ||
      process.env.GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM === '1';

    let syncSource =
      this.sources.find(
        (s) =>
          s.name === CLOUD_SYNC_PROXY_SOURCE_NAME ||
          s.clientName === 'iCloud 加密同步'
      ) ?? null;

    let restoredNodeCount = 0;
    const now = new Date().toISOString();

    for (const snap of snapshots) {
      if (!snap || typeof snap !== 'object') {
        continue;
      }
      const nodeId = typeof snap.id === 'string' ? snap.id.trim() : '';
      const name = typeof snap.name === 'string' ? snap.name.trim() : '';
      const type = typeof snap.type === 'string' ? snap.type.trim().toLowerCase() : '';
      const server = typeof snap.server === 'string' ? snap.server.trim() : '';
      const port = Number(snap.port);

      if (
        !nodeId ||
        !/^[A-Za-z0-9_-]{3,64}$/.test(nodeId) ||
        !name ||
        !SUPPORTED_MIHOMO_PROTOCOLS.has(type) ||
        !server ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535
      ) {
        throw new Error(`云端同步节点配置无效或协议不受支持（${name || nodeId || 'unknown'}）`);
      }

      if (!allowLoopback && isLoopbackOrUnspecifiedUpstreamServer(server)) {
        throw new Error(`云端同步节点安全校验拦截：${LOOPBACK_UPSTREAM_REJECT_REASON}`);
      }

      if (!snap.mihomoConfig || typeof snap.mihomoConfig !== 'object') {
        throw new Error(`云端同步节点「${name}」缺少 mihomoConfig 数据`);
      }

      // If this Mac already has the exact pool node ID, keep existing local node intact.
      if (this.nodes.some((existing) => existing.id === nodeId)) {
        continue;
      }

      const { cleaned } = sanitizeMihomoProxyObject(snap.mihomoConfig);
      delete cleaned['dialer-proxy'];
      cleaned.name = name;
      cleaned.type = type;
      cleaned.server = server;
      cleaned.port = port;

      if (!syncSource) {
        syncSource = {
          id: `psrc-cloud-${crypto.randomBytes(4).toString('hex')}`,
          kind: 'links',
          name: CLOUD_SYNC_PROXY_SOURCE_NAME,
          clientName: 'iCloud 加密同步',
          skippedCount: 0,
          skippedIssues: [],
          createdAt: now,
          updatedAt: now
        };
        this.sources.push(syncSource);
      } else {
        syncSource.updatedAt = now;
      }

      const record: StoredProxyNodeRecord = {
        id: nodeId,
        sourceId: syncSource.id,
        name,
        type,
        server,
        port,
        countryCodeHint:
          typeof snap.countryCodeHint === 'string' &&
          /^[A-Z]{2}$/i.test(snap.countryCodeHint.trim())
            ? snap.countryCodeHint.trim().toUpperCase()
            : null,
        ...(typeof snap.importedDialerProxyName === 'string' &&
        snap.importedDialerProxyName.trim()
          ? { importedDialerProxyName: snap.importedDialerProxyName.trim() }
          : {}),
        latencyMs: null,
        lastTestedAt: null,
        mihomoConfig: JSON.parse(JSON.stringify(cleaned)) as Record<string, unknown>
      };
      this.nodes.push(record);
      restoredNodeCount += 1;
    }

    if (restoredNodeCount > 0) {
      this.persistToDisk();
    }

    return {
      restoredNodeCount,
      sourceId: syncSource?.id ?? null
    };
  }
}
