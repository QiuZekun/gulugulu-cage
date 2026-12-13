import fs from 'node:fs';
import path from 'node:path';

export interface CageWebLockConfig {
  cageId: string;
  timezone: string;
  locale: string;
  languages: string[];
  googleSignInUserAgent?: string;
}

export function buildLanguageListFromPreset(locale: string, acceptLanguage: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const pushClean = (raw: string) => {
    const token = raw.split(';')[0]?.trim();
    if (!token || token === '*') {
      return;
    }
    const norm = token.replace(/_/g, '-');
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  };

  if (locale) {
    pushClean(locale);
  }
  if (acceptLanguage) {
    for (const part of acceptLanguage.split(',')) {
      pushClean(part);
    }
  }
  const baseLang = (out[0] ?? 'en-US').split('-')[0];
  if (baseLang) {
    pushClean(baseLang);
  }
  if (out.length === 0) {
    out.push('en-US', 'en');
  }
  return out;
}

/**
 * Generates the pure Main-World JavaScript IIFE that locks IANA Timezone (`Intl.DateTimeFormat` +
 * `Date.prototype.*`) and Locale (`navigator.language` / `navigator.languages`) without attaching
 * CDP `wc.debugger` (preventing Google BotGuard `/v3/signin/rejected`), without touching native
 * `navigator.webdriver === false` or `Function.prototype.toString`, and leaving zero globals on `window`.
 */
export function buildMainWorldLockScript(config: CageWebLockConfig): string {
  const serializedConfig = JSON.stringify({
    timezone: config.timezone,
    locale: config.locale,
    languages: config.languages,
    googleSignInUserAgent: config.googleSignInUserAgent || ''
  });

  return `(() => {
  'use strict';
  const cfg = ${serializedConfig};
  const lockedTZ = cfg.timezone;
  const primaryLocale = cfg.locale;
  const frozenLanguages = Object.freeze(cfg.languages.slice());

  try {
    if (typeof Navigator !== 'undefined' && Navigator.prototype) {
      Object.defineProperty(Navigator.prototype, 'language', {
        get: function language() {
          return primaryLocale;
        },
        enumerable: true,
        configurable: true
      });
      Object.defineProperty(Navigator.prototype, 'languages', {
        get: function languages() {
          return frozenLanguages;
        },
        enumerable: true,
        configurable: true
      });
      if (cfg.googleSignInUserAgent) {
        const host = (typeof location !== 'undefined' && location.hostname
          ? location.hostname
          : ''
        ).toLowerCase();
        const isGoogleSignInHost =
          host === 'accounts.google.com' ||
          host.endsWith('.accounts.google.com') ||
          host === 'accounts.youtube.com';
        if (isGoogleSignInHost) {
          const origUaDesc = Object.getOwnPropertyDescriptor(
            Navigator.prototype,
            'userAgent'
          );
          const origUaGetter = origUaDesc && origUaDesc.get;
          const isInteractiveSignInPath = (rawPath) => {
            const p = String(rawPath || '/').toLowerCase();
            if (
              p === '/o/oauth2' ||
              p.startsWith('/o/oauth2/') ||
              p === '/signin/oauth' ||
              p.startsWith('/signin/oauth/') ||
              p.startsWith('/_/signinoauth') ||
              p === '/accountchooser' ||
              p.startsWith('/accountchooser/') ||
              p === '/v3/signin/accountchooser' ||
              p.startsWith('/v3/signin/accountchooser/') ||
              p === '/oauthchooseaccount' ||
              p.startsWith('/oauthchooseaccount/') ||
              p === '/checkcookie' ||
              p.startsWith('/checkcookie/') ||
              p === '/listaccounts' ||
              p.startsWith('/listaccounts/') ||
              p === '/logout' ||
              p.startsWith('/logout/') ||
              p.startsWith('/gsi/')
            ) {
              return false;
            }
            return (
              p === '/servicelogin' ||
              p.startsWith('/servicelogin/') ||
              p === '/serviceloginauth' ||
              p.startsWith('/serviceloginauth/') ||
              p === '/v3/signin/identifier' ||
              p.startsWith('/v3/signin/identifier/') ||
              p === '/v3/signin/challenge' ||
              p.startsWith('/v3/signin/challenge/') ||
              p === '/v3/signin/confirmidentifier' ||
              p.startsWith('/v3/signin/confirmidentifier/') ||
              p === '/v3/signin/rejected' ||
              p.startsWith('/v3/signin/rejected/') ||
              p.startsWith('/v3/signin/_/') ||
              p.startsWith('/signin/v1/') ||
              p.startsWith('/signin/v2/') ||
              p.startsWith('/accounts/setsid')
            );
          };
          if (origUaGetter) {
            Object.defineProperty(Navigator.prototype, 'userAgent', {
              get: function userAgent() {
                const curPath =
                  typeof location !== 'undefined' && location.pathname
                    ? location.pathname
                    : '/';
                if (isInteractiveSignInPath(curPath)) {
                  return cfg.googleSignInUserAgent;
                }
                return origUaGetter.call(this);
              },
              enumerable: true,
              configurable: true
            });
          }
        }
      }
    }
  } catch (_) {}

  try {
    const OrigDate = Date;
    const OrigDateUTC = OrigDate.UTC;
    const OrigGetTime = OrigDate.prototype.getTime;
    const OrigGetUTCFullYear = OrigDate.prototype.getUTCFullYear;
    const OrigGetUTCMonth = OrigDate.prototype.getUTCMonth;
    const OrigGetUTCDate = OrigDate.prototype.getUTCDate;
    const OrigGetUTCDay = OrigDate.prototype.getUTCDay;
    const OrigGetUTCHours = OrigDate.prototype.getUTCHours;
    const OrigGetUTCMinutes = OrigDate.prototype.getUTCMinutes;
    const OrigGetUTCSeconds = OrigDate.prototype.getUTCSeconds;
    const OrigToLocaleString = OrigDate.prototype.toLocaleString;
    const OrigToLocaleDateString = OrigDate.prototype.toLocaleDateString;
    const OrigToLocaleTimeString = OrigDate.prototype.toLocaleTimeString;

    const NativeDTF = Intl.DateTimeFormat;
    const OrigResolvedOptions = NativeDTF.prototype.resolvedOptions;
    const defaultZoneInstances = new WeakSet();

    const partsFormatter = new NativeDTF('en-US', {
      timeZone: lockedTZ,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    const monthShortFormatter = new NativeDTF('en-US', {
      timeZone: lockedTZ,
      month: 'short'
    });
    const tzLongFormatter = new NativeDTF('en-US', {
      timeZone: lockedTZ,
      timeZoneName: 'long'
    });

    const pad2 = (n) => (n < 10 ? '0' + n : String(n));

    const extractClockFields = (epochMs) => {
      const parts = partsFormatter.formatToParts(epochMs);
      let weekday = 'Thu';
      let year = 1970;
      let month = 1;
      let day = 1;
      let hour = 0;
      let minute = 0;
      let second = 0;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        switch (p.type) {
          case 'weekday':
            weekday = p.value;
            break;
          case 'year':
            year = Number(p.value);
            break;
          case 'month':
            month = Number(p.value);
            break;
          case 'day':
            day = Number(p.value);
            break;
          case 'hour':
            hour = Number(p.value) % 24;
            break;
          case 'minute':
            minute = Number(p.value);
            break;
          case 'second':
            second = Number(p.value);
            break;
        }
      }
      return { weekday, year, month, day, hour, minute, second };
    };

    const computeOffsetMinutes = (epochMs) => {
      if (!Number.isFinite(epochMs)) {
        return NaN;
      }
      const f = extractClockFields(epochMs);
      const asUTC = OrigDateUTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second);
      const utcSec = Math.floor(epochMs / 1000) * 1000;
      const diff = Math.round((utcSec - asUTC) / 60000);
      return diff === 0 ? 0 : diff;
    };

    const shiftedDateForLocalGetters = (self) => {
      const t = OrigGetTime.call(self);
      if (!Number.isFinite(t)) {
        return null;
      }
      const off = computeOffsetMinutes(t);
      return new OrigDate(t - off * 60000);
    };

    const formatDatePart = (epochMs, fields) => {
      const monthName = monthShortFormatter.format(epochMs);
      const yearStr = fields.year < 0
        ? '-' + String(-fields.year).padStart(4, '0')
        : String(fields.year).padStart(4, '0');
      return fields.weekday + ' ' + monthName + ' ' + pad2(fields.day) + ' ' + yearStr;
    };

    const formatTimePart = (epochMs, fields) => {
      const off = -computeOffsetMinutes(epochMs);
      const sign = off >= 0 ? '+' : '-';
      const absOff = Math.abs(off);
      const hh = pad2(Math.floor(absOff / 60));
      const mm = pad2(absOff % 60);
      const tzParts = tzLongFormatter.formatToParts(epochMs);
      let tzLong = lockedTZ;
      for (let i = 0; i < tzParts.length; i++) {
        if (tzParts[i].type === 'timeZoneName') {
          tzLong = tzParts[i].value;
          break;
        }
      }
      return (
        pad2(fields.hour) +
        ':' +
        pad2(fields.minute) +
        ':' +
        pad2(fields.second) +
        ' GMT' +
        sign +
        hh +
        mm +
        ' (' +
        tzLong +
        ')'
      );
    };

    function DateTimeFormat(locales, options) {
      const effectiveLocales = locales === undefined ? primaryLocale : locales;
      const hasExplicitTZ =
        options !== undefined && options !== null && options.timeZone !== undefined;
      const effectiveOptions = hasExplicitTZ
        ? options
        : Object.assign({}, options || undefined, { timeZone: lockedTZ });
      const inst = new NativeDTF(effectiveLocales, effectiveOptions);
      if (!hasExplicitTZ) {
        defaultZoneInstances.add(inst);
      }
      return inst;
    }

    DateTimeFormat.prototype = NativeDTF.prototype;
    Object.setPrototypeOf(DateTimeFormat, NativeDTF);
    Object.defineProperty(DateTimeFormat, 'name', {
      value: 'DateTimeFormat',
      configurable: true
    });
    Object.defineProperty(DateTimeFormat, 'length', {
      value: 0,
      configurable: true
    });
    Object.defineProperty(DateTimeFormat, 'supportedLocalesOf', {
      value: NativeDTF.supportedLocalesOf.bind(NativeDTF),
      writable: true,
      enumerable: false,
      configurable: true
    });
    Object.defineProperty(NativeDTF.prototype, 'resolvedOptions', {
      value: function resolvedOptions() {
        const res = OrigResolvedOptions.call(this);
        if (defaultZoneInstances.has(this)) {
          res.timeZone = lockedTZ;
        }
        return res;
      },
      writable: true,
      enumerable: false,
      configurable: true
    });
    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: DateTimeFormat,
      writable: true,
      enumerable: false,
      configurable: true
    });

    const defineDateMethod = (name, fn) => {
      Object.defineProperty(OrigDate.prototype, name, {
        value: fn,
        writable: true,
        enumerable: false,
        configurable: true
      });
    };

    defineDateMethod('getTimezoneOffset', function getTimezoneOffset() {
      return computeOffsetMinutes(OrigGetTime.call(this));
    });

    defineDateMethod('toDateString', function toDateString() {
      const t = OrigGetTime.call(this);
      if (!Number.isFinite(t)) {
        return 'Invalid Date';
      }
      return formatDatePart(t, extractClockFields(t));
    });

    defineDateMethod('toTimeString', function toTimeString() {
      const t = OrigGetTime.call(this);
      if (!Number.isFinite(t)) {
        return 'Invalid Date';
      }
      return formatTimePart(t, extractClockFields(t));
    });

    defineDateMethod('toString', function toString() {
      const t = OrigGetTime.call(this);
      if (!Number.isFinite(t)) {
        return 'Invalid Date';
      }
      const f = extractClockFields(t);
      return formatDatePart(t, f) + ' ' + formatTimePart(t, f);
    });

    const wrapToLocale = (origFn, name) => {
      const wrapped = function (locales, options) {
        const effectiveLocales = locales === undefined ? primaryLocale : locales;
        const hasExplicitTZ =
          options !== undefined && options !== null && options.timeZone !== undefined;
        const effectiveOptions = hasExplicitTZ
          ? options
          : Object.assign({}, options || undefined, { timeZone: lockedTZ });
        return origFn.call(this, effectiveLocales, effectiveOptions);
      };
      Object.defineProperty(wrapped, 'name', { value: name, configurable: true });
      return wrapped;
    };

    defineDateMethod('toLocaleString', wrapToLocale(OrigToLocaleString, 'toLocaleString'));
    defineDateMethod('toLocaleDateString', wrapToLocale(OrigToLocaleDateString, 'toLocaleDateString'));
    defineDateMethod('toLocaleTimeString', wrapToLocale(OrigToLocaleTimeString, 'toLocaleTimeString'));

    defineDateMethod('getFullYear', function getFullYear() {
      const s = shiftedDateForLocalGetters(this);
      return s === null ? NaN : OrigGetUTCFullYear.call(s);
    });
    defineDateMethod('getMonth', function getMonth() {
      const s = shiftedDateForLocalGetters(this);
      return s === null ? NaN : OrigGetUTCMonth.call(s);
    });
    defineDateMethod('getDate', function getDate() {
      const s = shiftedDateForLocalGetters(this);
      return s === null ? NaN : OrigGetUTCDate.call(s);
    });
    defineDateMethod('getDay', function getDay() {
      const s = shiftedDateForLocalGetters(this);
      return s === null ? NaN : OrigGetUTCDay.call(s);
    });
    defineDateMethod('getHours', function getHours() {
      const s = shiftedDateForLocalGetters(this);
      return s === null ? NaN : OrigGetUTCHours.call(s);
    });
    defineDateMethod('getMinutes', function getMinutes() {
      const s = shiftedDateForLocalGetters(this);
      return s === null ? NaN : OrigGetUTCMinutes.call(s);
    });
    defineDateMethod('getSeconds', function getSeconds() {
      const s = shiftedDateForLocalGetters(this);
      return s === null ? NaN : OrigGetUTCSeconds.call(s);
    });
  } catch (_) {}

  return true;
})()`;
}

/**
 * Writes an owner-only (`0600`) CommonJS frame preload script for a specific cage session
 * that injects the cage's IANA timezone & locale locks into every main frame and subframe
 * prior to any page script execution.
 */
export function writeCageSessionPreloadFile(
  preloadBaseDir: string,
  config: CageWebLockConfig
): string {
  fs.mkdirSync(preloadBaseDir, { recursive: true, mode: 0o700 });
  const safeId = config.cageId.replace(/[^A-Za-z0-9._-]/g, '_');
  const filePath = path.join(preloadBaseDir, `cage-web-lock-${safeId}.cjs`);
  const mainWorldCode = buildMainWorldLockScript(config);

  const fileContents = `'use strict';
const { webFrame } = require('electron');
void webFrame.executeJavaScript(${JSON.stringify(mainWorldCode)}, true).catch(() => {});
`;

  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, fileContents, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);
  return filePath;
}

/**
 * Extracts an OAuth 2.0 loopback (`127.0.0.1` / `localhost` / `[::1]`) callback port (`1024..65535`)
 * from `redirect_uri` (including nested `AccountChooser?continue=...` URLs up to depth 3).
 */
export function extractOAuthLoopbackCallbackPort(rawUrl: string, depth = 0): number | null {
  if (depth > 3 || !rawUrl) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const redirectKeys = ['redirect_uri', 'redirect_url', 'callback_url', 'callback'];
  for (const [key, val] of parsed.searchParams.entries()) {
    if (!redirectKeys.includes(key.toLowerCase()) || !val) {
      continue;
    }
    const candidates = [val.trim()];
    try {
      const dec = decodeURIComponent(val.trim());
      if (dec !== val.trim()) {
        candidates.push(dec);
      }
    } catch {
      // Ignore malformed percent-encoding
    }
    for (const cand of candidates) {
      try {
        const rUrl = new URL(cand);
        const host = rUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
        const port = Number(rUrl.port);
        if (
          rUrl.protocol === 'http:' &&
          (host === '127.0.0.1' || host === 'localhost' || host === '::1') &&
          Number.isInteger(port) &&
          port >= 1024 &&
          port <= 65535
        ) {
          return port;
        }
      } catch {
        // Ignore non-URL parameter
      }
    }
  }

  const nestedKeys = ['continue', 'next', 'return_to', 'authurl'];
  for (const [key, val] of parsed.searchParams.entries()) {
    if (!nestedKeys.includes(key.toLowerCase()) || !val) {
      continue;
    }
    const directFound = extractOAuthLoopbackCallbackPort(val, depth + 1);
    if (directFound !== null) {
      return directFound;
    }
    try {
      const dec = decodeURIComponent(val);
      if (dec !== val) {
        const decFound = extractOAuthLoopbackCallbackPort(dec, depth + 1);
        if (decFound !== null) {
          return decFound;
        }
      }
    } catch {
      // Ignore
    }
  }

  return null;
}

/**
 * Strictly matches ONLY Google Sign-In / OAuth authentication hosts (`accounts.google.com`,
 * `*.accounts.google.com`, `accounts.youtube.com`).
 */
export function isGoogleSignInHostUrl(rawUrl: string): boolean {
  if (!rawUrl) {
    return false;
  }
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'accounts.google.com' ||
      host.endsWith('.accounts.google.com') ||
      host === 'accounts.youtube.com'
    );
  } catch {
    return false;
  }
}

function isGoogleOAuthOrAccountChooserPathname(rawPathname: string): boolean {
  const p = (rawPathname || '/').toLowerCase();
  return (
    p === '/o/oauth2' ||
    p.startsWith('/o/oauth2/') ||
    p === '/signin/oauth' ||
    p.startsWith('/signin/oauth/') ||
    p.startsWith('/_/signinoauth') ||
    p === '/accountchooser' ||
    p.startsWith('/accountchooser/') ||
    p === '/v3/signin/accountchooser' ||
    p.startsWith('/v3/signin/accountchooser/') ||
    p === '/oauthchooseaccount' ||
    p.startsWith('/oauthchooseaccount/') ||
    p === '/checkcookie' ||
    p.startsWith('/checkcookie/') ||
    p === '/listaccounts' ||
    p.startsWith('/listaccounts/') ||
    p === '/logout' ||
    p.startsWith('/logout/') ||
    p.startsWith('/gsi/')
  );
}

function isInteractiveGoogleSignInPagePathname(rawPathname: string): boolean {
  const p = (rawPathname || '/').toLowerCase();
  if (isGoogleOAuthOrAccountChooserPathname(p)) {
    return false;
  }
  return (
    p === '/servicelogin' ||
    p.startsWith('/servicelogin/') ||
    p === '/serviceloginauth' ||
    p.startsWith('/serviceloginauth/') ||
    p === '/v3/signin/identifier' ||
    p.startsWith('/v3/signin/identifier/') ||
    p === '/v3/signin/challenge' ||
    p.startsWith('/v3/signin/challenge/') ||
    p === '/v3/signin/confirmidentifier' ||
    p.startsWith('/v3/signin/confirmidentifier/') ||
    p === '/v3/signin/rejected' ||
    p.startsWith('/v3/signin/rejected/') ||
    p.startsWith('/v3/signin/_/') ||
    p.startsWith('/signin/v1/') ||
    p.startsWith('/signin/v2/') ||
    p.startsWith('/accounts/setsid')
  );
}

function isInteractiveGoogleSignInSubresourcePathname(rawPathname: string): boolean {
  const p = (rawPathname || '/').toLowerCase();
  return (
    p.startsWith('/_/signin/') ||
    p.startsWith('/_/lookup/') ||
    p.startsWith('/_/boq-identity/') ||
    p.startsWith('/_/mss/boq-identity/')
  );
}

/**
 * Path-level UA routing decision for `accounts.google.com` / `accounts.youtube.com`:
 *
 * - Returns `false` (forcing clean standard modern Chrome UA + full Chrome `Sec-CH-UA`) on ALL
 *   OAuth 2.0 & AccountChooser paths (`/o/oauth2/*`, `/signin/oauth/*`, `/_/SigninOAuth*`,
 *   `/AccountChooser`, `/v3/signin/accountchooser`, `/CheckCookie`, `/ListAccounts`, `/Logout`)
 *   and any subrequests whose `referrerUrl` is on `/o/oauth2/*` or `/signin/oauth/*`, preventing
 *   Google from downgrading `agy` OAuth to `GeneralOAuthLite` / `/signin/oauth/legacy/consent`
 *   -> `myaccount.google.com/not-supported`.
 * - Returns `true` ONLY on interactive email/password credential entry paths (`/ServiceLogin`,
 *   `/ServiceLoginAuth`, `/v3/signin/identifier`, `/v3/signin/challenge`, `/v3/signin/confirmidentifier`,
 *   `/signin/v2/*`, and their `/_/signin/` XHRs).
 */
export function shouldUseGoogleSignInCompatUa(
  rawUrl: string,
  referrerUrl?: string
): boolean {
  if (!rawUrl || !isGoogleSignInHostUrl(rawUrl)) {
    return false;
  }
  let targetUrl: URL;
  try {
    targetUrl = new URL(rawUrl);
  } catch {
    return false;
  }

  const pathname = targetUrl.pathname || '/';
  if (isGoogleOAuthOrAccountChooserPathname(pathname)) {
    return false;
  }

  if (isInteractiveGoogleSignInPagePathname(pathname)) {
    return true;
  }

  if (isInteractiveGoogleSignInSubresourcePathname(pathname)) {
    if (!referrerUrl) {
      return false;
    }
    try {
      const refUrl = new URL(referrerUrl);
      if (!isGoogleSignInHostUrl(referrerUrl)) {
        return false;
      }
      if (isGoogleOAuthOrAccountChooserPathname(refUrl.pathname)) {
        return false;
      }
      return isInteractiveGoogleSignInPagePathname(refUrl.pathname);
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Returns `true` for Google authentication & account management hosts where attaching a CDP
 * debugger must always be prevented / auto-detached.
 */
export function isGoogleAuthHostUrl(rawUrl: string): boolean {
  if (!rawUrl) {
    return false;
  }
  if (isGoogleSignInHostUrl(rawUrl)) {
    return true;
  }
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'myaccount.google.com' || host === 'gds.google.com';
  } catch {
    return false;
  }
}
