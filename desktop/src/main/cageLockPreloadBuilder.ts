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
  const applyCageWebLock = (cfg) => {
    const lockedTZ = cfg.timezone;
    const primaryLocale = cfg.locale;
    const frozenLanguages = Object.freeze(cfg.languages.slice());
    const FunctionToString = Function.prototype.toString;
    const JSONStringify = JSON.stringify;

    try {
      const navProtos = [];
      if (typeof Navigator !== 'undefined' && Navigator.prototype) {
        navProtos.push(Navigator.prototype);
      }
      if (typeof WorkerNavigator !== 'undefined' && WorkerNavigator.prototype) {
        navProtos.push(WorkerNavigator.prototype);
      }
      for (let i = 0; i < navProtos.length; i++) {
        const navProto = navProtos[i];
        Object.defineProperty(navProto, 'language', {
          get: function language() {
            return primaryLocale;
          },
          enumerable: true,
          configurable: true
        });
        Object.defineProperty(navProto, 'languages', {
          get: function languages() {
            return frozenLanguages;
          },
          enumerable: true,
          configurable: true
        });
      }

      if (cfg.googleSignInUserAgent && typeof Navigator !== 'undefined' && Navigator.prototype) {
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
    } catch (_) {}

    try {
      const ArrayIsArray = Array.isArray;
      const ObjectAssign = Object.assign;
      const ObjectDefineProperty = Object.defineProperty;
      const ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
      const ObjectSetPrototypeOf = Object.setPrototypeOf;
      const ReflectConstruct = Reflect.construct;

      const resolveEffectiveLocales = (locales) => {
        if (
          locales === undefined ||
          locales === null ||
          (ArrayIsArray(locales) && locales.length === 0)
        ) {
          return primaryLocale;
        }
        return locales;
      };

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
        const effectiveLocales = resolveEffectiveLocales(locales);
        const hasExplicitTZ =
          options !== undefined && options !== null && options.timeZone !== undefined;
        const effectiveOptions = hasExplicitTZ
          ? options
          : ObjectAssign({}, options || undefined, { timeZone: lockedTZ });
        const inst = new.target
          ? ReflectConstruct(NativeDTF, [effectiveLocales, effectiveOptions], new.target)
          : new NativeDTF(effectiveLocales, effectiveOptions);
        if (!hasExplicitTZ) {
          defaultZoneInstances.add(inst);
        }
        return inst;
      }

      DateTimeFormat.prototype = NativeDTF.prototype;
      ObjectSetPrototypeOf(DateTimeFormat, NativeDTF);
      ObjectDefineProperty(DateTimeFormat, 'name', {
        value: 'DateTimeFormat',
        configurable: true
      });
      ObjectDefineProperty(DateTimeFormat, 'length', {
        value: 0,
        configurable: true
      });
      ObjectDefineProperty(DateTimeFormat, 'supportedLocalesOf', {
        value: NativeDTF.supportedLocalesOf.bind(NativeDTF),
        writable: true,
        enumerable: false,
        configurable: true
      });
      ObjectDefineProperty(NativeDTF.prototype, 'constructor', {
        value: DateTimeFormat,
        writable: true,
        enumerable: false,
        configurable: true
      });
      ObjectDefineProperty(NativeDTF.prototype, 'resolvedOptions', {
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
      ObjectDefineProperty(Intl, 'DateTimeFormat', {
        value: DateTimeFormat,
        writable: true,
        enumerable: false,
        configurable: true
      });

      const wrapIntlConstructor = (ctorName) => {
        const NativeCtor = Intl[ctorName];
        if (typeof NativeCtor !== 'function') {
          return;
        }
        const nativeLengthDesc = ObjectGetOwnPropertyDescriptor(NativeCtor, 'length');
        const WrappedCtor = function (locales, options) {
          const effectiveLocales = resolveEffectiveLocales(locales);
          if (!new.target) {
            return arguments.length > 1
              ? NativeCtor(effectiveLocales, options)
              : NativeCtor(effectiveLocales);
          }
          const ctorArgs =
            arguments.length > 1 ? [effectiveLocales, options] : [effectiveLocales];
          return ReflectConstruct(NativeCtor, ctorArgs, new.target);
        };
        WrappedCtor.prototype = NativeCtor.prototype;
        ObjectSetPrototypeOf(WrappedCtor, NativeCtor);
        ObjectDefineProperty(WrappedCtor, 'name', {
          value: ctorName,
          writable: false,
          enumerable: false,
          configurable: true
        });
        if (nativeLengthDesc) {
          ObjectDefineProperty(WrappedCtor, 'length', nativeLengthDesc);
        }
        if (typeof NativeCtor.supportedLocalesOf === 'function') {
          const origSupported = NativeCtor.supportedLocalesOf;
          const supportedDesc = ObjectGetOwnPropertyDescriptor(
            NativeCtor,
            'supportedLocalesOf'
          );
          ObjectDefineProperty(WrappedCtor, 'supportedLocalesOf', {
            value: function supportedLocalesOf(locales, options) {
              return arguments.length > 1
                ? origSupported.call(NativeCtor, locales, options)
                : origSupported.call(NativeCtor, locales);
            },
            writable: supportedDesc ? Boolean(supportedDesc.writable) : true,
            enumerable: false,
            configurable: supportedDesc ? Boolean(supportedDesc.configurable) : true
          });
        }
        ObjectDefineProperty(NativeCtor.prototype, 'constructor', {
          value: WrappedCtor,
          writable: true,
          enumerable: false,
          configurable: true
        });
        ObjectDefineProperty(Intl, ctorName, {
          value: WrappedCtor,
          writable: true,
          enumerable: false,
          configurable: true
        });
      };

      const intlConstructorsToLock = [
        'NumberFormat',
        'Collator',
        'PluralRules',
        'RelativeTimeFormat',
        'ListFormat',
        'DisplayNames',
        'Segmenter',
        'DurationFormat'
      ];
      for (let i = 0; i < intlConstructorsToLock.length; i++) {
        wrapIntlConstructor(intlConstructorsToLock[i]);
      }

      const defineDateMethod = (name, fn) => {
        ObjectDefineProperty(OrigDate.prototype, name, {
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
        const lenDesc = ObjectGetOwnPropertyDescriptor(origFn, 'length');
        const wrapped = function (locales, options) {
          const effectiveLocales = resolveEffectiveLocales(locales);
          const hasExplicitTZ =
            options !== undefined && options !== null && options.timeZone !== undefined;
          const effectiveOptions = hasExplicitTZ
            ? options
            : ObjectAssign({}, options || undefined, { timeZone: lockedTZ });
          return origFn.call(this, effectiveLocales, effectiveOptions);
        };
        ObjectDefineProperty(wrapped, 'name', { value: name, configurable: true });
        if (lenDesc) {
          ObjectDefineProperty(wrapped, 'length', lenDesc);
        }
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

      const wrapPrototypeToLocaleString = (proto) => {
        if (!proto || typeof proto.toLocaleString !== 'function') {
          return;
        }
        const origFn = proto.toLocaleString;
        const lenDesc = ObjectGetOwnPropertyDescriptor(origFn, 'length');
        const wrapped = function toLocaleString(locales, options) {
          const effectiveLocales = resolveEffectiveLocales(locales);
          return arguments.length > 1
            ? origFn.call(this, effectiveLocales, options)
            : origFn.call(this, effectiveLocales);
        };
        if (lenDesc) {
          ObjectDefineProperty(wrapped, 'length', lenDesc);
        }
        ObjectDefineProperty(proto, 'toLocaleString', {
          value: wrapped,
          writable: true,
          enumerable: false,
          configurable: true
        });
      };

      if (typeof Number !== 'undefined') {
        wrapPrototypeToLocaleString(Number.prototype);
      }
      if (typeof BigInt !== 'undefined') {
        wrapPrototypeToLocaleString(BigInt.prototype);
      }
      if (typeof Array !== 'undefined') {
        wrapPrototypeToLocaleString(Array.prototype);
      }
      if (typeof Uint8Array !== 'undefined') {
        const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
        if (typedArrayProto && typedArrayProto !== Object.prototype) {
          wrapPrototypeToLocaleString(typedArrayProto);
        }
      }

      if (typeof String !== 'undefined' && String.prototype) {
        if (typeof String.prototype.localeCompare === 'function') {
          const OrigLocaleCompare = String.prototype.localeCompare;
          const lcLenDesc = ObjectGetOwnPropertyDescriptor(OrigLocaleCompare, 'length');
          const wrappedLocaleCompare = function localeCompare(that) {
            const rawLocales = arguments.length > 1 ? arguments[1] : undefined;
            const effectiveLocales = resolveEffectiveLocales(rawLocales);
            return arguments.length > 2
              ? OrigLocaleCompare.call(this, that, effectiveLocales, arguments[2])
              : OrigLocaleCompare.call(this, that, effectiveLocales);
          };
          if (lcLenDesc) {
            ObjectDefineProperty(wrappedLocaleCompare, 'length', lcLenDesc);
          }
          ObjectDefineProperty(String.prototype, 'localeCompare', {
            value: wrappedLocaleCompare,
            writable: true,
            enumerable: false,
            configurable: true
          });
        }

        if (typeof String.prototype.toLocaleLowerCase === 'function') {
          const OrigToLocaleLowerCase = String.prototype.toLocaleLowerCase;
          const llLenDesc = ObjectGetOwnPropertyDescriptor(OrigToLocaleLowerCase, 'length');
          const wrappedToLocaleLowerCase = function toLocaleLowerCase(locales) {
            return OrigToLocaleLowerCase.call(this, resolveEffectiveLocales(locales));
          };
          if (llLenDesc) {
            ObjectDefineProperty(wrappedToLocaleLowerCase, 'length', llLenDesc);
          }
          ObjectDefineProperty(String.prototype, 'toLocaleLowerCase', {
            value: wrappedToLocaleLowerCase,
            writable: true,
            enumerable: false,
            configurable: true
          });
        }

        if (typeof String.prototype.toLocaleUpperCase === 'function') {
          const OrigToLocaleUpperCase = String.prototype.toLocaleUpperCase;
          const luLenDesc = ObjectGetOwnPropertyDescriptor(OrigToLocaleUpperCase, 'length');
          const wrappedToLocaleUpperCase = function toLocaleUpperCase(locales) {
            return OrigToLocaleUpperCase.call(this, resolveEffectiveLocales(locales));
          };
          if (luLenDesc) {
            ObjectDefineProperty(wrappedToLocaleUpperCase, 'length', luLenDesc);
          }
          ObjectDefineProperty(String.prototype, 'toLocaleUpperCase', {
            value: wrappedToLocaleUpperCase,
            writable: true,
            enumerable: false,
            configurable: true
          });
        }
      }

      const globalScope =
        typeof globalThis !== 'undefined'
          ? globalThis
          : typeof self !== 'undefined'
            ? self
            : typeof window !== 'undefined'
              ? window
              : null;
      const OrigBlob =
        globalScope && typeof globalScope.Blob === 'function' ? globalScope.Blob : null;
      const OrigURL =
        globalScope && typeof globalScope.URL === 'function' ? globalScope.URL : null;
      const OrigCreateObjectURL =
        OrigURL && typeof OrigURL.createObjectURL === 'function'
          ? OrigURL.createObjectURL.bind(OrigURL)
          : null;
      const OrigRevokeObjectURL =
        OrigURL && typeof OrigURL.revokeObjectURL === 'function'
          ? OrigURL.revokeObjectURL.bind(OrigURL)
          : null;

      if (globalScope && OrigBlob && OrigURL && OrigCreateObjectURL && OrigRevokeObjectURL) {
        const ArraySlice = Array.prototype.slice;
        const OrigSetTimeout = typeof setTimeout === 'function' ? setTimeout : null;
        const NL = String.fromCharCode(10);
        const blobRegistry = new Map();
        let cachedWorkerPrefix = null;

        const getWorkerBootstrapPrefix = () => {
          if (cachedWorkerPrefix === null) {
            cachedWorkerPrefix =
              '(' +
              FunctionToString.call(applyCageWebLock) +
              ')(' +
              JSONStringify(cfg) +
              ');' +
              NL;
          }
          return cachedWorkerPrefix;
        };

        const createDesc = ObjectGetOwnPropertyDescriptor(OrigURL, 'createObjectURL');
        if (!createDesc || createDesc.configurable) {
          const createLenDesc = createDesc && createDesc.value
            ? ObjectGetOwnPropertyDescriptor(createDesc.value, 'length')
            : null;
          const wrappedCreateObjectURL = function createObjectURL(obj) {
            const url = OrigCreateObjectURL(obj);
            try {
              if (obj instanceof OrigBlob) {
                if (blobRegistry.size >= 256) {
                  const oldestKey = blobRegistry.keys().next().value;
                  if (oldestKey !== undefined) {
                    blobRegistry.delete(oldestKey);
                  }
                }
                blobRegistry.set(url, obj);
              }
            } catch (_) {}
            return url;
          };
          if (createLenDesc) {
            ObjectDefineProperty(wrappedCreateObjectURL, 'length', createLenDesc);
          }
          ObjectDefineProperty(OrigURL, 'createObjectURL', {
            value: wrappedCreateObjectURL,
            writable: createDesc ? Boolean(createDesc.writable) : true,
            enumerable: createDesc ? Boolean(createDesc.enumerable) : true,
            configurable: true
          });
        }

        const revokeDesc = ObjectGetOwnPropertyDescriptor(OrigURL, 'revokeObjectURL');
        if (!revokeDesc || revokeDesc.configurable) {
          const revokeLenDesc = revokeDesc && revokeDesc.value
            ? ObjectGetOwnPropertyDescriptor(revokeDesc.value, 'length')
            : null;
          const wrappedRevokeObjectURL = function revokeObjectURL(url) {
            try {
              blobRegistry.delete(String(url));
            } catch (_) {}
            return OrigRevokeObjectURL(url);
          };
          if (revokeLenDesc) {
            ObjectDefineProperty(wrappedRevokeObjectURL, 'length', revokeLenDesc);
          }
          ObjectDefineProperty(OrigURL, 'revokeObjectURL', {
            value: wrappedRevokeObjectURL,
            writable: revokeDesc ? Boolean(revokeDesc.writable) : true,
            enumerable: revokeDesc ? Boolean(revokeDesc.enumerable) : true,
            configurable: true
          });
        }

        const rewriteWorkerScriptUrl = (rawUrl) => {
          if (typeof rawUrl !== 'string' && !(rawUrl instanceof OrigURL)) {
            return null;
          }
          const urlStr = typeof rawUrl === 'string' ? rawUrl : rawUrl.href;
          if (urlStr.startsWith('blob:') && blobRegistry.has(urlStr)) {
            const origBlob = blobRegistry.get(urlStr);
            const mergedBlob = new OrigBlob(
              [getWorkerBootstrapPrefix(), origBlob],
              { type: origBlob.type || 'application/javascript' }
            );
            return {
              url: OrigCreateObjectURL(mergedBlob),
              revokeLater: true
            };
          }
          if (urlStr.startsWith('data:')) {
            const commaIdx = urlStr.indexOf(',');
            if (commaIdx > 4) {
              const header = urlStr.slice(0, commaIdx);
              const payload = urlStr.slice(commaIdx + 1);
              if (!/;base64/i.test(header)) {
                return {
                  url: header + ',' + encodeURIComponent(getWorkerBootstrapPrefix()) + payload,
                  revokeLater: false
                };
              }
            }
          }
          return null;
        };

        const wrapWorkerConstructor = (ctorName) => {
          const NativeWorkerCtor = globalScope[ctorName];
          if (typeof NativeWorkerCtor !== 'function') {
            return;
          }
          const workerLenDesc = ObjectGetOwnPropertyDescriptor(NativeWorkerCtor, 'length');
          const WrappedWorkerCtor = function (scriptURL, options) {
            if (!new.target) {
              return arguments.length > 1
                ? NativeWorkerCtor(scriptURL, options)
                : NativeWorkerCtor(scriptURL);
            }
            const origArgs = ArraySlice.call(arguments);
            let rewritten = null;
            try {
              rewritten = rewriteWorkerScriptUrl(scriptURL);
            } catch (_) {
              rewritten = null;
            }
            if (rewritten) {
              try {
                const nextArgs = origArgs.slice();
                nextArgs[0] = rewritten.url;
                const inst = ReflectConstruct(NativeWorkerCtor, nextArgs, new.target);
                if (rewritten.revokeLater && OrigSetTimeout) {
                  OrigSetTimeout(() => {
                    try {
                      OrigRevokeObjectURL(rewritten.url);
                    } catch (_) {}
                  }, 15000);
                }
                return inst;
              } catch (_) {
                if (rewritten.revokeLater) {
                  try {
                    OrigRevokeObjectURL(rewritten.url);
                  } catch (_) {}
                }
              }
            }
            return ReflectConstruct(NativeWorkerCtor, origArgs, new.target);
          };
          WrappedWorkerCtor.prototype = NativeWorkerCtor.prototype;
          ObjectSetPrototypeOf(WrappedWorkerCtor, NativeWorkerCtor);
          ObjectDefineProperty(WrappedWorkerCtor, 'name', {
            value: ctorName,
            writable: false,
            enumerable: false,
            configurable: true
          });
          if (workerLenDesc) {
            ObjectDefineProperty(WrappedWorkerCtor, 'length', workerLenDesc);
          }
          ObjectDefineProperty(NativeWorkerCtor.prototype, 'constructor', {
            value: WrappedWorkerCtor,
            writable: true,
            enumerable: false,
            configurable: true
          });
          ObjectDefineProperty(globalScope, ctorName, {
            value: WrappedWorkerCtor,
            writable: true,
            enumerable: false,
            configurable: true
          });
        };

        wrapWorkerConstructor('Worker');
        wrapWorkerConstructor('SharedWorker');
      }
    } catch (_) {}
  };

  applyCageWebLock(${serializedConfig});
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
if (typeof process !== 'undefined' && process.type === 'service-worker') {
  try {
    ${mainWorldCode};
  } catch (_) {}
} else {
  const { webFrame } = require('electron');
  if (webFrame && typeof webFrame.executeJavaScript === 'function') {
    void webFrame.executeJavaScript(${JSON.stringify(mainWorldCode)}, true).catch(() => {});
  }
}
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
