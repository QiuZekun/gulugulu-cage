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
