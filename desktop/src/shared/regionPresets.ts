export interface RegionPreset {
  countryCode: string;
  countryName: string;
  countryNameZh: string;
  flag: string;
  defaultTimezone: string;
  timezoneOptions: string[];
  locale: string;
  cdpLocale: string;
  acceptLanguage: string;
  defaultStartUrl: string;
  defaultMockProxy?: string;
  expectedMockIp?: string;
  expectedMockDnsPop?: string;
}

export const DEFAULT_NURTURE_START_URL = 'https://gemini.google.com/app';

/**
 * Built-in high-frequency Google account region-locking templates (PRD v1.3 §5.1 / Step 1.4).
 * Selecting a template auto-fills canonical IANA timezone, BCP-47 locale, CDP ICU locale,
 * outgoing Accept-Language header, and default start URL, while allowing fine-grained
 * timezone adjustments within or across regions (e.g. America/Los_Angeles -> America/New_York).
 */
export const REGION_PRESETS: readonly RegionPreset[] = [
  {
    countryCode: 'IN',
    countryName: 'India',
    countryNameZh: '印度',
    flag: '🇮🇳',
    defaultTimezone: 'Asia/Kolkata',
    timezoneOptions: ['Asia/Kolkata'],
    locale: 'en-IN',
    cdpLocale: 'en_IN',
    acceptLanguage: 'en-IN,en;q=0.9',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://in',
    expectedMockIp: '103.21.244.10',
    expectedMockDnsPop: 'BOM-India'
  },
  {
    countryCode: 'US',
    countryName: 'United States',
    countryNameZh: '美国',
    flag: '🇺🇸',
    defaultTimezone: 'America/Los_Angeles',
    timezoneOptions: [
      'America/Los_Angeles',
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Phoenix',
      'Pacific/Honolulu'
    ],
    locale: 'en-US',
    cdpLocale: 'en_US',
    acceptLanguage: 'en-US,en;q=0.9',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://us',
    expectedMockIp: '104.28.14.20',
    expectedMockDnsPop: 'LAX-UnitedStates'
  },
  {
    countryCode: 'JP',
    countryName: 'Japan',
    countryNameZh: '日本',
    flag: '🇯🇵',
    defaultTimezone: 'Asia/Tokyo',
    timezoneOptions: ['Asia/Tokyo'],
    locale: 'ja-JP',
    cdpLocale: 'ja_JP',
    acceptLanguage: 'ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://jp',
    expectedMockIp: '133.242.18.30',
    expectedMockDnsPop: 'TYO-Japan'
  },
  {
    countryCode: 'SG',
    countryName: 'Singapore',
    countryNameZh: '新加坡',
    flag: '🇸🇬',
    defaultTimezone: 'Asia/Singapore',
    timezoneOptions: ['Asia/Singapore'],
    locale: 'en-SG',
    cdpLocale: 'en_SG',
    acceptLanguage: 'en-SG,en;q=0.9,zh-SG;q=0.8',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://sg',
    expectedMockIp: '103.6.84.40',
    expectedMockDnsPop: 'SIN-Singapore'
  },
  {
    countryCode: 'TR',
    countryName: 'Turkey',
    countryNameZh: '土耳其',
    flag: '🇹🇷',
    defaultTimezone: 'Europe/Istanbul',
    timezoneOptions: ['Europe/Istanbul'],
    locale: 'tr-TR',
    cdpLocale: 'tr_TR',
    acceptLanguage: 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://tr',
    expectedMockIp: '88.255.42.50',
    expectedMockDnsPop: 'IST-Turkey'
  },
  {
    countryCode: 'TW',
    countryName: 'Taiwan',
    countryNameZh: '台湾',
    flag: '🇹🇼',
    defaultTimezone: 'Asia/Taipei',
    timezoneOptions: ['Asia/Taipei'],
    locale: 'zh-TW',
    cdpLocale: 'zh_TW',
    acceptLanguage: 'zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://tw',
    expectedMockIp: '114.32.16.60',
    expectedMockDnsPop: 'TPE-Taiwan'
  },
  {
    countryCode: 'GB',
    countryName: 'United Kingdom',
    countryNameZh: '英国',
    flag: '🇬🇧',
    defaultTimezone: 'Europe/London',
    timezoneOptions: ['Europe/London'],
    locale: 'en-GB',
    cdpLocale: 'en_GB',
    acceptLanguage: 'en-GB,en;q=0.9',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://gb',
    expectedMockIp: '81.2.69.70',
    expectedMockDnsPop: 'LON-UnitedKingdom'
  },
  {
    countryCode: 'KR',
    countryName: 'South Korea',
    countryNameZh: '韩国',
    flag: '🇰🇷',
    defaultTimezone: 'Asia/Seoul',
    timezoneOptions: ['Asia/Seoul'],
    locale: 'ko-KR',
    cdpLocale: 'ko_KR',
    acceptLanguage: 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://kr',
    expectedMockIp: '211.234.64.80',
    expectedMockDnsPop: 'ICN-SouthKorea'
  },
  {
    countryCode: 'DE',
    countryName: 'Germany',
    countryNameZh: '德国',
    flag: '🇩🇪',
    defaultTimezone: 'Europe/Berlin',
    timezoneOptions: ['Europe/Berlin'],
    locale: 'de-DE',
    cdpLocale: 'de_DE',
    acceptLanguage: 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7',
    defaultStartUrl: DEFAULT_NURTURE_START_URL,
    defaultMockProxy: 'mock://de',
    expectedMockIp: '80.150.12.90',
    expectedMockDnsPop: 'FRA-Germany'
  }
] as const;

export const SUPPORTED_MOCK_REGIONS = [
  'in',
  'us',
  'jp',
  'sg',
  'tr',
  'tw',
  'gb',
  'kr',
  'de'
] as const;

export type SupportedMockRegion = (typeof SUPPORTED_MOCK_REGIONS)[number];

export function isSupportedMockRegion(value: string): value is SupportedMockRegion {
  return (SUPPORTED_MOCK_REGIONS as readonly string[]).includes(value.trim().toLowerCase());
}

const PRESET_MAP: ReadonlyMap<string, RegionPreset> = new Map(
  REGION_PRESETS.map((preset) => [preset.countryCode.toUpperCase(), preset])
);

export function getRegionPreset(countryCode: string): RegionPreset | undefined {
  return PRESET_MAP.get(countryCode.trim().toUpperCase());
}

export function countryCodeToFlag(countryCode: string | null | undefined): string {
  const clean = (countryCode ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(clean)) {
    return '🌐';
  }
  const preset = PRESET_MAP.get(clean);
  if (preset) {
    return preset.flag;
  }
  const base = 0x1f1e6 - 65;
  return String.fromCodePoint(base + clean.charCodeAt(0), base + clean.charCodeAt(1));
}

export function toCdpLocale(bcp47Locale: string): string {
  return bcp47Locale.trim().replace(/-/g, '_');
}

export function buildAcceptLanguage(bcp47Locale: string): string {
  const trimmed = bcp47Locale.trim();
  const preset = REGION_PRESETS.find(
    (item) => item.locale.toLowerCase() === trimmed.toLowerCase()
  );
  if (preset) {
    return preset.acceptLanguage;
  }
  const primary = trimmed.split('-')[0] || 'en';
  if (primary.toLowerCase() === 'en') {
    return `${trimmed},en;q=0.9`;
  }
  return `${trimmed},${primary};q=0.9,en-US;q=0.8,en;q=0.7`;
}

export function isValidIanaTimezone(timezone: string): boolean {
  const trimmed = timezone.trim();
  if (!trimmed) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export interface InferredRegionDefaults {
  countryCode: string;
  countryName: string;
  countryNameZh: string;
  flag: string;
  timezone: string;
  timezoneOptions: string[];
  locale: string;
  cdpLocale: string;
  acceptLanguage: string;
  isBuiltinPreset: boolean;
}

interface CommonCountryMeta {
  countryName: string;
  countryNameZh: string;
  defaultTimezone: string;
  timezoneOptions?: string[];
  locale: string;
}

const COMMON_COUNTRY_DEFAULTS: Readonly<Record<string, CommonCountryMeta>> = {
  CA: {
    countryName: 'Canada',
    countryNameZh: '加拿大',
    defaultTimezone: 'America/Toronto',
    timezoneOptions: [
      'America/Toronto',
      'America/Vancouver',
      'America/Edmonton',
      'America/Winnipeg',
      'America/Halifax'
    ],
    locale: 'en-CA'
  },
  AU: {
    countryName: 'Australia',
    countryNameZh: '澳大利亚',
    defaultTimezone: 'Australia/Sydney',
    timezoneOptions: [
      'Australia/Sydney',
      'Australia/Melbourne',
      'Australia/Brisbane',
      'Australia/Perth'
    ],
    locale: 'en-AU'
  },
  DE: {
    countryName: 'Germany',
    countryNameZh: '德国',
    defaultTimezone: 'Europe/Berlin',
    locale: 'de-DE'
  },
  FR: {
    countryName: 'France',
    countryNameZh: '法国',
    defaultTimezone: 'Europe/Paris',
    locale: 'fr-FR'
  },
  MY: {
    countryName: 'Malaysia',
    countryNameZh: '马来西亚',
    defaultTimezone: 'Asia/Kuala_Lumpur',
    locale: 'en-MY'
  },
  BR: {
    countryName: 'Brazil',
    countryNameZh: '巴西',
    defaultTimezone: 'America/Sao_Paulo',
    locale: 'pt-BR'
  },
  HK: {
    countryName: 'Hong Kong',
    countryNameZh: '中国香港',
    defaultTimezone: 'Asia/Hong_Kong',
    locale: 'zh-HK'
  },
  MO: {
    countryName: 'Macao',
    countryNameZh: '中国澳门',
    defaultTimezone: 'Asia/Macau',
    locale: 'zh-MO'
  },
  NL: {
    countryName: 'Netherlands',
    countryNameZh: '荷兰',
    defaultTimezone: 'Europe/Amsterdam',
    locale: 'nl-NL'
  },
  ID: {
    countryName: 'Indonesia',
    countryNameZh: '印度尼西亚',
    defaultTimezone: 'Asia/Jakarta',
    locale: 'id-ID'
  },
  PH: {
    countryName: 'Philippines',
    countryNameZh: '菲律宾',
    defaultTimezone: 'Asia/Manila',
    locale: 'en-PH'
  },
  TH: {
    countryName: 'Thailand',
    countryNameZh: '泰国',
    defaultTimezone: 'Asia/Bangkok',
    locale: 'th-TH'
  },
  VN: {
    countryName: 'Vietnam',
    countryNameZh: '越南',
    defaultTimezone: 'Asia/Ho_Chi_Minh',
    locale: 'vi-VN'
  },
  IT: {
    countryName: 'Italy',
    countryNameZh: '意大利',
    defaultTimezone: 'Europe/Rome',
    locale: 'it-IT'
  },
  ES: {
    countryName: 'Spain',
    countryNameZh: '西班牙',
    defaultTimezone: 'Europe/Madrid',
    locale: 'es-ES'
  },
  PT: {
    countryName: 'Portugal',
    countryNameZh: '葡萄牙',
    defaultTimezone: 'Europe/Lisbon',
    locale: 'pt-PT'
  },
  CH: {
    countryName: 'Switzerland',
    countryNameZh: '瑞士',
    defaultTimezone: 'Europe/Zurich',
    locale: 'de-CH'
  },
  AT: {
    countryName: 'Austria',
    countryNameZh: '奥地利',
    defaultTimezone: 'Europe/Vienna',
    locale: 'de-AT'
  },
  BE: {
    countryName: 'Belgium',
    countryNameZh: '比利时',
    defaultTimezone: 'Europe/Brussels',
    locale: 'nl-BE'
  },
  SE: {
    countryName: 'Sweden',
    countryNameZh: '瑞典',
    defaultTimezone: 'Europe/Stockholm',
    locale: 'sv-SE'
  },
  NO: {
    countryName: 'Norway',
    countryNameZh: '挪威',
    defaultTimezone: 'Europe/Oslo',
    locale: 'nb-NO'
  },
  DK: {
    countryName: 'Denmark',
    countryNameZh: '丹麦',
    defaultTimezone: 'Europe/Copenhagen',
    locale: 'da-DK'
  },
  FI: {
    countryName: 'Finland',
    countryNameZh: '芬兰',
    defaultTimezone: 'Europe/Helsinki',
    locale: 'fi-FI'
  },
  PL: {
    countryName: 'Poland',
    countryNameZh: '波兰',
    defaultTimezone: 'Europe/Warsaw',
    locale: 'pl-PL'
  },
  CZ: {
    countryName: 'Czechia',
    countryNameZh: '捷克',
    defaultTimezone: 'Europe/Prague',
    locale: 'cs-CZ'
  },
  IE: {
    countryName: 'Ireland',
    countryNameZh: '爱尔兰',
    defaultTimezone: 'Europe/Dublin',
    locale: 'en-IE'
  },
  NZ: {
    countryName: 'New Zealand',
    countryNameZh: '新西兰',
    defaultTimezone: 'Pacific/Auckland',
    locale: 'en-NZ'
  },
  MX: {
    countryName: 'Mexico',
    countryNameZh: '墨西哥',
    defaultTimezone: 'America/Mexico_City',
    locale: 'es-MX'
  },
  AR: {
    countryName: 'Argentina',
    countryNameZh: '阿根廷',
    defaultTimezone: 'America/Argentina/Buenos_Aires',
    locale: 'es-AR'
  },
  CL: {
    countryName: 'Chile',
    countryNameZh: '智利',
    defaultTimezone: 'America/Santiago',
    locale: 'es-CL'
  },
  CO: {
    countryName: 'Colombia',
    countryNameZh: '哥伦比亚',
    defaultTimezone: 'America/Bogota',
    locale: 'es-CO'
  },
  AE: {
    countryName: 'United Arab Emirates',
    countryNameZh: '阿联酋',
    defaultTimezone: 'Asia/Dubai',
    locale: 'en-AE'
  },
  SA: {
    countryName: 'Saudi Arabia',
    countryNameZh: '沙特阿拉伯',
    defaultTimezone: 'Asia/Riyadh',
    locale: 'ar-SA'
  },
  IL: {
    countryName: 'Israel',
    countryNameZh: '以色列',
    defaultTimezone: 'Asia/Jerusalem',
    locale: 'en-IL'
  },
  ZA: {
    countryName: 'South Africa',
    countryNameZh: '南非',
    defaultTimezone: 'Africa/Johannesburg',
    locale: 'en-ZA'
  },
  NG: {
    countryName: 'Nigeria',
    countryNameZh: '尼日利亚',
    defaultTimezone: 'Africa/Lagos',
    locale: 'en-NG'
  },
  EG: {
    countryName: 'Egypt',
    countryNameZh: '埃及',
    defaultTimezone: 'Africa/Cairo',
    locale: 'ar-EG'
  },
  PK: {
    countryName: 'Pakistan',
    countryNameZh: '巴基斯坦',
    defaultTimezone: 'Asia/Karachi',
    locale: 'en-PK'
  },
  BD: {
    countryName: 'Bangladesh',
    countryNameZh: '孟加拉国',
    defaultTimezone: 'Asia/Dhaka',
    locale: 'en-BD'
  },
  RU: {
    countryName: 'Russia',
    countryNameZh: '俄罗斯',
    defaultTimezone: 'Europe/Moscow',
    locale: 'ru-RU'
  },
  UA: {
    countryName: 'Ukraine',
    countryNameZh: '乌克兰',
    defaultTimezone: 'Europe/Kyiv',
    locale: 'uk-UA'
  }
};

function lookupIntlRegionName(countryCode: string, lang: 'en' | 'zh-CN'): string | null {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const dn = new Intl.DisplayNames([lang], { type: 'region' });
      const resolved = dn.of(countryCode);
      if (resolved && resolved.trim() && resolved.toUpperCase() !== countryCode) {
        return resolved.trim();
      }
    }
  } catch {
    // Ignore Intl.DisplayNames fallback errors
  }
  return null;
}

/**
 * Infers region-locking defaults (flag, English & Chinese names, exact IANA timezone,
 * BCP-47 locale, CDP locale, and Accept-Language) from any ISO-2 country code, prioritizing
 * the GeoIP-detected city IANA `detectedTimezone` whenever valid.
 */
export function inferRegionDefaultsFromCountry(
  countryCode: string,
  detectedTimezone?: string | null
): InferredRegionDefaults {
  const clean = (countryCode ?? '').trim().toUpperCase();
  const validDetectedTz =
    detectedTimezone && isValidIanaTimezone(detectedTimezone)
      ? detectedTimezone.trim()
      : null;

  const preset = PRESET_MAP.get(clean);
  if (preset) {
    const timezone = validDetectedTz ?? preset.defaultTimezone;
    const timezoneOptions = preset.timezoneOptions.includes(timezone)
      ? [...preset.timezoneOptions]
      : [timezone, ...preset.timezoneOptions];
    return {
      countryCode: preset.countryCode,
      countryName: preset.countryName,
      countryNameZh: preset.countryNameZh,
      flag: preset.flag,
      timezone,
      timezoneOptions,
      locale: preset.locale,
      cdpLocale: preset.cdpLocale,
      acceptLanguage: preset.acceptLanguage,
      isBuiltinPreset: true
    };
  }

  const validIso2 = /^[A-Z]{2}$/.test(clean);
  const normalizedCode = validIso2 ? clean : 'US';
  const common = COMMON_COUNTRY_DEFAULTS[normalizedCode];
  const flag = countryCodeToFlag(normalizedCode);

  const countryName =
    common?.countryName ?? lookupIntlRegionName(normalizedCode, 'en') ?? normalizedCode;
  const countryNameZh =
    common?.countryNameZh ?? lookupIntlRegionName(normalizedCode, 'zh-CN') ?? countryName;

  const fallbackTz =
    common?.defaultTimezone && isValidIanaTimezone(common.defaultTimezone)
      ? common.defaultTimezone
      : 'UTC';
  const timezone = validDetectedTz ?? fallbackTz;
  const baseOptions = common?.timezoneOptions ?? [fallbackTz];
  const timezoneOptions = baseOptions.includes(timezone)
    ? [...baseOptions]
    : [timezone, ...baseOptions];

  const locale = common?.locale ?? `en-${normalizedCode}`;
  const cdpLocale = toCdpLocale(locale);
  const acceptLanguage = buildAcceptLanguage(locale);

  return {
    countryCode: normalizedCode,
    countryName,
    countryNameZh,
    flag,
    timezone,
    timezoneOptions,
    locale,
    cdpLocale,
    acceptLanguage,
    isBuiltinPreset: false
  };
}
