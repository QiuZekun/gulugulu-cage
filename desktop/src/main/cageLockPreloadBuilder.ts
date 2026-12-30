import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isValidFingerprintSeed,
  resolveFingerprintHardwareProfile
} from '../shared/types';

export interface CageWebLockConfig {
  cageId: string;
  timezone: string;
  locale: string;
  languages: string[];
  googleSignInUserAgent?: string;
  fingerprintSeed?: string;
  fingerprintIsolationEnabled?: boolean;
  passkeyGetEventToken?: string;
  passkeyCreateEventToken?: string;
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
 * `Date.prototype.*`), Locale (`navigator.language` / `navigator.languages`), and deterministic
 * per-cage hardware fingerprint perturbations (Canvas 2D + WebGL/WebGL2 + AudioContext across main
 * frames, `iframe` subframes, and Workers) without attaching CDP `wc.debugger` (preventing Google
 * BotGuard `/v3/signin/rejected`), without touching native `navigator.webdriver === false` or
 * `Function.prototype.toString`, and leaving zero globals on `window`.
 */
export function buildMainWorldLockScript(config: CageWebLockConfig): string {
  const cleanSeed =
    typeof config.fingerprintSeed === 'string' ? config.fingerprintSeed.trim().toLowerCase() : '';
  const fpEnabled = config.fingerprintIsolationEnabled !== false;
  const validSeed = isValidFingerprintSeed(cleanSeed) ? cleanSeed : '';
  const hwProfile = fpEnabled && validSeed ? resolveFingerprintHardwareProfile(validSeed) : null;
  const serializedConfig = JSON.stringify({
    timezone: config.timezone,
    locale: config.locale,
    languages: config.languages,
    googleSignInUserAgent: config.googleSignInUserAgent || '',
    fingerprintSeed: validSeed,
    fingerprintIsolationEnabled: fpEnabled,
    webglUnmaskedVendor: hwProfile ? hwProfile.unmaskedVendor : '',
    webglAngleRenderer: hwProfile ? hwProfile.angleRenderer : '',
    hardwareConcurrency: hwProfile ? hwProfile.hardwareConcurrency : 0
  });
  const serializedPasskeyGetToken = JSON.stringify(config.passkeyGetEventToken || '');
  const serializedPasskeyCreateToken = JSON.stringify(
    config.passkeyCreateEventToken || ''
  );

  return `(() => {
  'use strict';
  const FunctionToString = Function.prototype.toString;
  const ObjectProtoToString = Object.prototype.toString;
  const JSONStringify = JSON.stringify;
  const MathImul = Math.imul;
  const MathFloor = Math.floor;
  const MathMin = Math.min;
  const MathMax = Math.max;
  const NumberIsFinite = Number.isFinite;
  const parseIntFn = parseInt;
  const sharedPerturbedAudioBuffers = new WeakSet();
  const cloakedFnToStrings = new WeakMap();
  const PASSKEY_GET_TOKEN = ${serializedPasskeyGetToken};
  const PASSKEY_CREATE_TOKEN = ${serializedPasskeyCreateToken};
  const TopGlobal =
    typeof globalThis !== 'undefined'
      ? globalThis
      : typeof self !== 'undefined'
        ? self
        : typeof window !== 'undefined'
          ? window
          : null;
  const TopOrigEvent =
    TopGlobal && typeof TopGlobal.Event === 'function' ? TopGlobal.Event : null;
  const TopOrigDispatchEvent =
    TopGlobal &&
    TopGlobal.EventTarget &&
    TopGlobal.EventTarget.prototype &&
    typeof TopGlobal.EventTarget.prototype.dispatchEvent === 'function'
      ? TopGlobal.EventTarget.prototype.dispatchEvent
      : null;
  const notifyPasskeyChallenge = (kind) => {
    try {
      const token = kind === 'create' ? PASSKEY_CREATE_TOKEN : PASSKEY_GET_TOKEN;
      if (token && TopGlobal && TopOrigEvent && TopOrigDispatchEvent) {
        TopOrigDispatchEvent.call(TopGlobal, new TopOrigEvent(token));
      }
    } catch (_) {}
  };

  const isRealmAlreadyLocked = (targetWin) => {
    try {
      if (!targetWin) {
        return true;
      }
      const navCtor =
        typeof targetWin.Navigator === 'function'
          ? targetWin.Navigator
          : typeof targetWin.WorkerNavigator === 'function'
            ? targetWin.WorkerNavigator
            : null;
      if (!navCtor || !navCtor.prototype) {
        return false;
      }
      const desc = targetWin.Object.getOwnPropertyDescriptor(navCtor.prototype, 'language');
      if (!desc || typeof desc.get !== 'function') {
        return false;
      }
      return FunctionToString.call(desc.get).indexOf('[native code]') === -1;
    } catch (_) {
      return true;
    }
  };

  const applyCageWebLock = (cfg, explicitGlobal) => {
    const G =
      explicitGlobal ||
      (typeof globalThis !== 'undefined'
        ? globalThis
        : typeof self !== 'undefined'
          ? self
          : typeof window !== 'undefined'
            ? window
            : null);
    if (!G || isRealmAlreadyLocked(G)) {
      return;
    }

    const lockedTZ = cfg.timezone;
    const primaryLocale = cfg.locale;
    const GObject = G.Object || Object;
    const frozenLanguages = GObject.freeze(cfg.languages.slice());

    const registerNativeToString = (wrappedFn, origFn, fallbackName) => {
      if (typeof wrappedFn !== 'function') {
        return wrappedFn;
      }
      let nativeSrc = '';
      if (typeof origFn === 'function') {
        try {
          nativeSrc = FunctionToString.call(origFn);
        } catch (_) {
          nativeSrc = '';
        }
      }
      if (!nativeSrc || nativeSrc.indexOf('[native code]') === -1) {
        const fnName =
          typeof fallbackName === 'string'
            ? fallbackName
            : typeof origFn === 'function' && typeof origFn.name === 'string'
              ? origFn.name
              : '';
        nativeSrc = 'function ' + fnName + '() { [native code] }';
      }
      cloakedFnToStrings.set(wrappedFn, nativeSrc);
      return wrappedFn;
    };

    try {
      const GFunction = G.Function || Function;
      const GFnProto = GFunction && GFunction.prototype ? GFunction.prototype : null;
      if (GFnProto && typeof GFnProto.toString === 'function') {
        const origToStringDesc = GObject.getOwnPropertyDescriptor(GFnProto, 'toString');
        const origToString =
          origToStringDesc && typeof origToStringDesc.value === 'function'
            ? origToStringDesc.value
            : GFnProto.toString;
        if (!cloakedFnToStrings.has(origToString)) {
          const tsNameDesc = GObject.getOwnPropertyDescriptor(origToString, 'name');
          const tsLenDesc = GObject.getOwnPropertyDescriptor(origToString, 'length');
          const wrappedToString = ({
            toString() {
              if (typeof this === 'function' && cloakedFnToStrings.has(this)) {
                return cloakedFnToStrings.get(this);
              }
              return FunctionToString.apply(this, arguments);
            }
          }).toString;
          if (tsNameDesc && tsNameDesc.configurable) {
            GObject.defineProperty(wrappedToString, 'name', tsNameDesc);
          }
          if (tsLenDesc && tsLenDesc.configurable) {
            GObject.defineProperty(wrappedToString, 'length', tsLenDesc);
          }
          registerNativeToString(wrappedToString, origToString, 'toString');
          GObject.defineProperty(GFnProto, 'toString', {
            value: wrappedToString,
            writable: origToStringDesc ? Boolean(origToStringDesc.writable) : true,
            enumerable: origToStringDesc ? Boolean(origToStringDesc.enumerable) : false,
            configurable: origToStringDesc ? Boolean(origToStringDesc.configurable) : true
          });
        }
      }
    } catch (_) {}

    // =========================================================================
    // Layer 1: Passkey / WebAuthn Graceful Degradation (Prevent Electron Hang)
    // =========================================================================
    try {
      const GPromise = G.Promise || Promise;
      const GDOMException =
        typeof G.DOMException === 'function'
          ? G.DOMException
          : typeof DOMException === 'function'
            ? DOMException
            : null;

      const defineCloakedMethod = (targetObj, propName, buildFn) => {
        if (!targetObj) {
          return;
        }
        const desc = GObject.getOwnPropertyDescriptor(targetObj, propName);
        const origFn =
          desc && typeof desc.value === 'function'
            ? desc.value
            : typeof targetObj[propName] === 'function'
              ? targetObj[propName]
              : null;
        if (!origFn || (desc && !desc.configurable && !desc.writable)) {
          return;
        }
        const nameDesc = GObject.getOwnPropertyDescriptor(origFn, 'name');
        const lenDesc = GObject.getOwnPropertyDescriptor(origFn, 'length');
        const wrapped = buildFn(origFn);
        if (nameDesc && nameDesc.configurable) {
          GObject.defineProperty(wrapped, 'name', nameDesc);
        }
        if (lenDesc && lenDesc.configurable) {
          GObject.defineProperty(wrapped, 'length', lenDesc);
        }
        registerNativeToString(wrapped, origFn, propName);
        GObject.defineProperty(targetObj, propName, {
          value: wrapped,
          writable: desc ? Boolean(desc.writable) : true,
          enumerable: desc ? Boolean(desc.enumerable) : true,
          configurable: desc ? Boolean(desc.configurable) : true
        });
      };

      if (typeof G.PublicKeyCredential === 'function') {
        const PubKeyCred = G.PublicKeyCredential;

        if (typeof PubKeyCred.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
          defineCloakedMethod(
            PubKeyCred,
            'isUserVerifyingPlatformAuthenticatorAvailable',
            () =>
              ({
                isUserVerifyingPlatformAuthenticatorAvailable() {
                  return GPromise.resolve(false);
                }
              }).isUserVerifyingPlatformAuthenticatorAvailable
          );
        }

        if (typeof PubKeyCred.isConditionalMediationAvailable === 'function') {
          defineCloakedMethod(
            PubKeyCred,
            'isConditionalMediationAvailable',
            () =>
              ({
                isConditionalMediationAvailable() {
                  return GPromise.resolve(false);
                }
              }).isConditionalMediationAvailable
          );
        }

        if (typeof PubKeyCred.getClientCapabilities === 'function') {
          defineCloakedMethod(
            PubKeyCred,
            'getClientCapabilities',
            (origGetCaps) =>
              ({
                getClientCapabilities() {
                  const applyDisabledFlags = (rawCaps) => {
                    const out =
                      rawCaps && typeof rawCaps === 'object'
                        ? GObject.assign({}, rawCaps)
                        : {};
                    out.userVerifyingPlatformAuthenticator = false;
                    out.conditionalGet = false;
                    out.conditionalCreate = false;
                    out.hybridTransport = false;
                    out.passkeyPlatformAuthenticator = false;
                    return out;
                  };
                  try {
                    const nativePromise = GPromise.resolve(
                      origGetCaps.apply(this, arguments)
                    ).catch(() => ({}));
                    const fallbackPromise = new GPromise((resolve) => {
                      const setTimer =
                        typeof G.setTimeout === 'function' ? G.setTimeout : setTimeout;
                      setTimer(() => resolve({}), 120);
                    });
                    return GPromise.race([nativePromise, fallbackPromise]).then(
                      applyDisabledFlags,
                      () => applyDisabledFlags({})
                    );
                  } catch (_) {
                    return GPromise.resolve(applyDisabledFlags({}));
                  }
                }
              }).getClientCapabilities
          );
        }
      }

      const credProto =
        typeof G.CredentialsContainer === 'function' && G.CredentialsContainer.prototype
          ? G.CredentialsContainer.prototype
          : G.navigator &&
              G.navigator.credentials &&
              typeof G.navigator.credentials === 'object'
            ? GObject.getPrototypeOf(G.navigator.credentials)
            : null;

      if (credProto) {
        const buildNotAllowedRejection = () => {
          const msg = 'The operation either timed out or was not allowed.';
          const err = GDOMException
            ? new GDOMException(msg, 'NotAllowedError')
            : GObject.assign(new (G.Error || Error)(msg), { name: 'NotAllowedError' });
          return GPromise.reject(err);
        };

        const hasPublicKeyOption = (options) => {
          try {
            return Boolean(
              options !== null &&
                typeof options === 'object' &&
                'publicKey' in options &&
                options.publicKey
            );
          } catch (_) {
            return false;
          }
        };

        if (typeof credProto.get === 'function') {
          defineCloakedMethod(credProto, 'get', (origGet) =>
            ({
              get(options) {
                if (
                  typeof G.CredentialsContainer === 'function' &&
                  !(this instanceof G.CredentialsContainer)
                ) {
                  return origGet.apply(this, arguments);
                }
                if (hasPublicKeyOption(options)) {
                  notifyPasskeyChallenge('get');
                  return buildNotAllowedRejection();
                }
                return origGet.apply(this, arguments);
              }
            }).get
          );
        }

        if (typeof credProto.create === 'function') {
          defineCloakedMethod(credProto, 'create', (origCreate) =>
            ({
              create(options) {
                if (
                  typeof G.CredentialsContainer === 'function' &&
                  !(this instanceof G.CredentialsContainer)
                ) {
                  return origCreate.apply(this, arguments);
                }
                if (hasPublicKeyOption(options)) {
                  notifyPasskeyChallenge('create');
                  return buildNotAllowedRejection();
                }
                return origCreate.apply(this, arguments);
              }
            }).create
          );
        }
      }
    } catch (_) {}

    try {
      const navProtos = [];
      if (typeof G.Navigator !== 'undefined' && G.Navigator.prototype) {
        navProtos.push(G.Navigator.prototype);
      }
      if (typeof G.WorkerNavigator !== 'undefined' && G.WorkerNavigator.prototype) {
        navProtos.push(G.WorkerNavigator.prototype);
      }
      for (let i = 0; i < navProtos.length; i++) {
        const navProto = navProtos[i];
        GObject.defineProperty(navProto, 'language', {
          get: function language() {
            return primaryLocale;
          },
          enumerable: true,
          configurable: true
        });
        GObject.defineProperty(navProto, 'languages', {
          get: function languages() {
            return frozenLanguages;
          },
          enumerable: true,
          configurable: true
        });

        if (
          cfg.fingerprintIsolationEnabled !== false &&
          typeof cfg.hardwareConcurrency === 'number' &&
          cfg.hardwareConcurrency > 0
        ) {
          const targetCores = cfg.hardwareConcurrency >>> 0;
          const hcDesc = GObject.getOwnPropertyDescriptor(navProto, 'hardwareConcurrency');
          if (hcDesc && typeof hcDesc.get === 'function' && hcDesc.configurable) {
            const origHcGet = hcDesc.get;
            const hcNameDesc = GObject.getOwnPropertyDescriptor(origHcGet, 'name');
            const hcLenDesc = GObject.getOwnPropertyDescriptor(origHcGet, 'length');
            const wrappedHcGet = ({
              hardwareConcurrency() {
                origHcGet.call(this);
                return targetCores;
              }
            }).hardwareConcurrency;
            if (hcNameDesc && hcNameDesc.configurable) {
              GObject.defineProperty(wrappedHcGet, 'name', hcNameDesc);
            }
            if (hcLenDesc && hcLenDesc.configurable) {
              GObject.defineProperty(wrappedHcGet, 'length', hcLenDesc);
            }
            GObject.defineProperty(navProto, 'hardwareConcurrency', {
              get: wrappedHcGet,
              set: undefined,
              enumerable: Boolean(hcDesc.enumerable),
              configurable: true
            });
          }
        }
      }

      if (cfg.googleSignInUserAgent && typeof G.Navigator !== 'undefined' && G.Navigator.prototype) {
        const loc = G.location;
        const host = (loc && loc.hostname ? loc.hostname : '').toLowerCase();
        const isGoogleSignInHost =
          host === 'accounts.google.com' ||
          host.endsWith('.accounts.google.com') ||
          host === 'accounts.youtube.com';
        if (isGoogleSignInHost) {
          const origUaDesc = GObject.getOwnPropertyDescriptor(
            G.Navigator.prototype,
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
            GObject.defineProperty(G.Navigator.prototype, 'userAgent', {
              get: function userAgent() {
                const curLoc = G.location;
                const curPath = curLoc && curLoc.pathname ? curLoc.pathname : '/';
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
      const GArray = G.Array || Array;
      const GReflect = G.Reflect || Reflect;
      const GIntl = G.Intl || Intl;
      const ArrayIsArray = GArray.isArray;
      const ObjectAssign = GObject.assign;
      const ObjectDefineProperty = GObject.defineProperty;
      const ObjectGetOwnPropertyDescriptor = GObject.getOwnPropertyDescriptor;
      const ObjectSetPrototypeOf = GObject.setPrototypeOf;
      const ReflectConstruct = GReflect.construct;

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

      const OrigDate = G.Date || Date;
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

      const NativeDTF = GIntl.DateTimeFormat;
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
      ObjectDefineProperty(GIntl, 'DateTimeFormat', {
        value: DateTimeFormat,
        writable: true,
        enumerable: false,
        configurable: true
      });

      const wrapIntlConstructor = (ctorName) => {
        const NativeCtor = GIntl[ctorName];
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
        ObjectDefineProperty(GIntl, ctorName, {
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

      if (typeof G.Number !== 'undefined') {
        wrapPrototypeToLocaleString(G.Number.prototype);
      }
      if (typeof G.BigInt !== 'undefined') {
        wrapPrototypeToLocaleString(G.BigInt.prototype);
      }
      if (typeof G.Array !== 'undefined') {
        wrapPrototypeToLocaleString(G.Array.prototype);
      }
      if (typeof G.Uint8Array !== 'undefined') {
        const typedArrayProto = GObject.getPrototypeOf(G.Uint8Array.prototype);
        if (typedArrayProto && typedArrayProto !== GObject.prototype) {
          wrapPrototypeToLocaleString(typedArrayProto);
        }
      }

      if (typeof G.String !== 'undefined' && G.String.prototype) {
        const GStringProto = G.String.prototype;
        if (typeof GStringProto.localeCompare === 'function') {
          const OrigLocaleCompare = GStringProto.localeCompare;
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
          ObjectDefineProperty(GStringProto, 'localeCompare', {
            value: wrappedLocaleCompare,
            writable: true,
            enumerable: false,
            configurable: true
          });
        }

        if (typeof GStringProto.toLocaleLowerCase === 'function') {
          const OrigToLocaleLowerCase = GStringProto.toLocaleLowerCase;
          const llLenDesc = ObjectGetOwnPropertyDescriptor(OrigToLocaleLowerCase, 'length');
          const wrappedToLocaleLowerCase = function toLocaleLowerCase(locales) {
            return OrigToLocaleLowerCase.call(this, resolveEffectiveLocales(locales));
          };
          if (llLenDesc) {
            ObjectDefineProperty(wrappedToLocaleLowerCase, 'length', llLenDesc);
          }
          ObjectDefineProperty(GStringProto, 'toLocaleLowerCase', {
            value: wrappedToLocaleLowerCase,
            writable: true,
            enumerable: false,
            configurable: true
          });
        }

        if (typeof GStringProto.toLocaleUpperCase === 'function') {
          const OrigToLocaleUpperCase = GStringProto.toLocaleUpperCase;
          const luLenDesc = ObjectGetOwnPropertyDescriptor(OrigToLocaleUpperCase, 'length');
          const wrappedToLocaleUpperCase = function toLocaleUpperCase(locales) {
            return OrigToLocaleUpperCase.call(this, resolveEffectiveLocales(locales));
          };
          if (luLenDesc) {
            ObjectDefineProperty(wrappedToLocaleUpperCase, 'length', luLenDesc);
          }
          ObjectDefineProperty(GStringProto, 'toLocaleUpperCase', {
            value: wrappedToLocaleUpperCase,
            writable: true,
            enumerable: false,
            configurable: true
          });
        }
      }

      const globalScope = G;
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
              '(() => {' +
              NL +
              'const FunctionToString = Function.prototype.toString;' +
              NL +
              'const ObjectProtoToString = Object.prototype.toString;' +
              NL +
              'const JSONStringify = JSON.stringify;' +
              NL +
              'const MathImul = Math.imul;' +
              NL +
              'const MathFloor = Math.floor;' +
              NL +
              'const MathMin = Math.min;' +
              NL +
              'const MathMax = Math.max;' +
              NL +
              'const NumberIsFinite = Number.isFinite;' +
              NL +
              'const parseIntFn = parseInt;' +
              NL +
              'const sharedPerturbedAudioBuffers = new WeakSet();' +
              NL +
              'const cloakedFnToStrings = new WeakMap();' +
              NL +
              'const notifyPasskeyChallenge = () => {};' +
              NL +
              'const isRealmAlreadyLocked = ' +
              FunctionToString.call(isRealmAlreadyLocked) +
              ';' +
              NL +
              'const applyCageWebLock = ' +
              FunctionToString.call(applyCageWebLock) +
              ';' +
              NL +
              'applyCageWebLock(' +
              JSONStringify(cfg) +
              ');' +
              NL +
              '})();' +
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

      // Synchronously lock un-navigated same-origin about:blank / srcdoc iframes on first access
      if (typeof G.HTMLIFrameElement === 'function' && G.HTMLIFrameElement.prototype) {
        const iframeProto = G.HTMLIFrameElement.prototype;
        const cwDesc = ObjectGetOwnPropertyDescriptor(iframeProto, 'contentWindow');
        if (cwDesc && typeof cwDesc.get === 'function' && cwDesc.configurable) {
          const origCwGet = cwDesc.get;
          const cwNameDesc = ObjectGetOwnPropertyDescriptor(origCwGet, 'name');
          const cwLenDesc = ObjectGetOwnPropertyDescriptor(origCwGet, 'length');
          const wrappedCwGet = ({
            contentWindow() {
              const subWin = origCwGet.call(this);
              if (subWin) {
                try {
                  if (!isRealmAlreadyLocked(subWin)) {
                    applyCageWebLock(cfg, subWin);
                  }
                } catch (_) {}
              }
              return subWin;
            }
          }).contentWindow;
          if (cwNameDesc && cwNameDesc.configurable) {
            ObjectDefineProperty(wrappedCwGet, 'name', cwNameDesc);
          }
          if (cwLenDesc && cwLenDesc.configurable) {
            ObjectDefineProperty(wrappedCwGet, 'length', cwLenDesc);
          }
          ObjectDefineProperty(iframeProto, 'contentWindow', {
            get: wrappedCwGet,
            set: cwDesc.set,
            enumerable: Boolean(cwDesc.enumerable),
            configurable: true
          });
        }

        const cdDesc = ObjectGetOwnPropertyDescriptor(iframeProto, 'contentDocument');
        if (cdDesc && typeof cdDesc.get === 'function' && cdDesc.configurable) {
          const origCdGet = cdDesc.get;
          const cdNameDesc = ObjectGetOwnPropertyDescriptor(origCdGet, 'name');
          const cdLenDesc = ObjectGetOwnPropertyDescriptor(origCdGet, 'length');
          const wrappedCdGet = ({
            contentDocument() {
              const subDoc = origCdGet.call(this);
              if (subDoc && subDoc.defaultView) {
                try {
                  if (!isRealmAlreadyLocked(subDoc.defaultView)) {
                    applyCageWebLock(cfg, subDoc.defaultView);
                  }
                } catch (_) {}
              }
              return subDoc;
            }
          }).contentDocument;
          if (cdNameDesc && cdNameDesc.configurable) {
            ObjectDefineProperty(wrappedCdGet, 'name', cdNameDesc);
          }
          if (cdLenDesc && cdLenDesc.configurable) {
            ObjectDefineProperty(wrappedCdGet, 'length', cdLenDesc);
          }
          ObjectDefineProperty(iframeProto, 'contentDocument', {
            get: wrappedCdGet,
            set: cdDesc.set,
            enumerable: Boolean(cdDesc.enumerable),
            configurable: true
          });
        }
      }

      // =========================================================================
      // Deterministic Per-Cage Hardware Fingerprint Isolation
      // (Canvas 2D + WebGL / WebGL2 + AudioContext / OfflineAudioContext)
      // =========================================================================
      if (
        cfg.fingerprintIsolationEnabled !== false &&
        typeof cfg.fingerprintSeed === 'string' &&
        /^[0-9a-f]{64}$/.test(cfg.fingerprintSeed)
      ) {
        const fmix32 = (h) => {
          h ^= h >>> 16;
          h = MathImul(h, 0x85ebca6b);
          h ^= h >>> 13;
          h = MathImul(h, 0xc2b2ae35);
          h ^= h >>> 16;
          return h >>> 0;
        };

        const seedHex = cfg.fingerprintSeed;
        const w0 = parseIntFn(seedHex.slice(0, 8), 16) >>> 0;
        const w1 = parseIntFn(seedHex.slice(8, 16), 16) >>> 0;
        const w2 = parseIntFn(seedHex.slice(16, 24), 16) >>> 0;
        const w3 = parseIntFn(seedHex.slice(24, 32), 16) >>> 0;
        const w4 = parseIntFn(seedHex.slice(32, 40), 16) >>> 0;
        const w5 = parseIntFn(seedHex.slice(40, 48), 16) >>> 0;
        const w6 = parseIntFn(seedHex.slice(48, 56), 16) >>> 0;
        const w7 = parseIntFn(seedHex.slice(56, 64), 16) >>> 0;

        const baseK0 = fmix32(w0 ^ fmix32(w4 ^ 0x9e3779b9));
        const baseK1 = fmix32(w1 ^ fmix32(w5 ^ 0x7f4a7c15));
        const baseK2 = fmix32(w2 ^ fmix32(w6 ^ 0xf39cc060));
        const baseK3 = fmix32(w3 ^ fmix32(w7 ^ 0x5cedc834));

        // 128-bit SFC32 PRNG keyed deterministically per operation (stateless across calls)
        const makeSeededPrng = (domainTag, dimA, dimB, extraTag) => {
          let a = fmix32(baseK0 ^ (domainTag >>> 0));
          let b = fmix32(baseK1 ^ (dimA >>> 0));
          let c = fmix32(baseK2 ^ (dimB >>> 0));
          let d = fmix32(baseK3 ^ (extraTag >>> 0));
          const nextU32 = () => {
            a >>>= 0;
            b >>>= 0;
            c >>>= 0;
            d >>>= 0;
            const t = (((a + b) | 0) + d) >>> 0;
            d = (d + 1) >>> 0;
            a = b ^ (b >>> 9);
            b = (c + (c << 3)) >>> 0;
            c = ((c << 21) | (c >>> 11)) >>> 0;
            c = (c + t) >>> 0;
            return t;
          };
          for (let warm = 0; warm < 12; warm++) {
            nextU32();
          }
          return nextU32;
        };

        const defineWebIdlMethod = (proto, methodName, buildWrapper) => {
          if (!proto) {
            return null;
          }
          const propDesc = ObjectGetOwnPropertyDescriptor(proto, methodName);
          const origFn =
            propDesc && typeof propDesc.value === 'function'
              ? propDesc.value
              : typeof proto[methodName] === 'function'
                ? proto[methodName]
                : null;
          if (!origFn || (propDesc && !propDesc.configurable && !propDesc.writable)) {
            return null;
          }
          const lenDesc = ObjectGetOwnPropertyDescriptor(origFn, 'length');
          const nameDesc = ObjectGetOwnPropertyDescriptor(origFn, 'name');
          const wrapped = buildWrapper(origFn);
          if (nameDesc && nameDesc.configurable) {
            ObjectDefineProperty(wrapped, 'name', nameDesc);
          }
          if (lenDesc && lenDesc.configurable) {
            ObjectDefineProperty(wrapped, 'length', lenDesc);
          }
          registerNativeToString(wrapped, origFn, methodName);
          ObjectDefineProperty(proto, methodName, {
            value: wrapped,
            writable: propDesc ? Boolean(propDesc.writable) : true,
            enumerable: propDesc ? Boolean(propDesc.enumerable) : true,
            configurable: propDesc ? Boolean(propDesc.configurable) : true
          });
          return origFn;
        };

        const DOMAIN_CANVAS_2D = 0x43324431;
        const DOMAIN_WEBGL_U8 = 0x57474c31;
        const DOMAIN_WEBGL_F32 = 0x57474c46;
        const DOMAIN_AUDIO_F32 = 0x41554431;

        // Perturbs 4..8 deterministic non-transparent pixels in a COPY buffer by +-1 in RGB
        // (never touching Alpha, skipping blank/transparent or tiny <4x4 / <16px buffers).
        // Returns array of perturbed pixel indices (0..pixelCount-1) or null if skipped.
        const perturbPixelBytes = (
          buf,
          startOffset,
          pixelCount,
          channels,
          width,
          height,
          domainTag
        ) => {
          if (width < 4 || height < 4 || pixelCount < 16) {
            return null;
          }
          const avail = MathFloor((buf.length - startOffset) / channels);
          if (avail < 16) {
            return null;
          }
          const total = MathMin(pixelCount, avail);
          const colorPool = [];
          const opaquePool = [];
          const stride = total > 65536 ? MathMax(1, MathFloor(total / 32768)) : 1;

          const collectPass = (step, maxScan) => {
            const limit = MathMin(total, maxScan);
            for (let p = 0; p < limit; p += step) {
              const off = startOffset + p * channels;
              const a = channels === 4 ? buf[off + 3] : 255;
              if (a === 0) {
                continue;
              }
              const r = buf[off];
              const g = buf[off + 1];
              const b = buf[off + 2];
              if (a === 255 && (r > 0 || g > 0 || b > 0)) {
                if (colorPool.length < 512) {
                  colorPool.push(p);
                }
              } else if (r > 0 || g > 0 || b > 0 || a > 0) {
                if (opaquePool.length < 512) {
                  opaquePool.push(p);
                }
              }
              if (colorPool.length >= 512 && opaquePool.length >= 512) {
                break;
              }
            }
          };

          collectPass(stride, total);
          if (stride > 1 && colorPool.length < 8 && opaquePool.length < 8) {
            colorPool.length = 0;
            opaquePool.length = 0;
            collectPass(1, 262144);
          }

          const pool = colorPool.length >= 4 ? colorPool : opaquePool;
          if (pool.length < 4) {
            return null;
          }

          const pFirst = startOffset + pool[0] * channels;
          const pMid = startOffset + pool[pool.length >> 1] * channels;
          const pLast = startOffset + pool[pool.length - 1] * channels;
          const sig =
            (pool.length ^
              ((buf[pFirst] << 16) | (buf[pMid + 1] << 8) | buf[pLast + 2])) >>>
            0;
          const rng = makeSeededPrng(domainTag, width, height, sig);

          const targetCount = MathMin(8, pool.length);
          const chosenPixels = [];
          let guard = 0;
          while (chosenPixels.length < targetCount && guard < 64) {
            guard++;
            const cand = pool[rng() % pool.length];
            let dup = false;
            for (let k = 0; k < chosenPixels.length; k++) {
              if (chosenPixels[k] === cand) {
                dup = true;
                break;
              }
            }
            if (!dup) {
              chosenPixels.push(cand);
            }
          }

          for (let i = 0; i < chosenPixels.length; i++) {
            const pIdx = chosenPixels[i];
            const off = startOffset + pIdx * channels;
            const chMask = (rng() % 7) + 1;
            for (let c = 0; c < 3; c++) {
              if ((chMask & (1 << c)) === 0) {
                continue;
              }
              const v = buf[off + c];
              if (v <= 0) {
                buf[off + c] = 1;
              } else if (v >= 255) {
                buf[off + c] = 254;
              } else {
                buf[off + c] = v + ((rng() & 1) === 0 ? 1 : -1);
              }
            }
          }
          return chosenPixels;
        };

        // 1. Canvas 2D (+ WebGL canvas toDataURL / toBlob readout path)
        const OrigHTMLCanvas =
          typeof G.HTMLCanvasElement === 'function' ? G.HTMLCanvasElement : null;
        const OrigCtx2D =
          typeof G.CanvasRenderingContext2D === 'function'
            ? G.CanvasRenderingContext2D
            : null;
        const OrigDocProto =
          typeof G.Document === 'function' && G.Document.prototype
            ? G.Document.prototype
            : null;
        const origCreateElement =
          OrigDocProto && typeof OrigDocProto.createElement === 'function'
            ? OrigDocProto.createElement
            : null;
        const origCanvasGetContext =
          OrigHTMLCanvas &&
          OrigHTMLCanvas.prototype &&
          typeof OrigHTMLCanvas.prototype.getContext === 'function'
            ? OrigHTMLCanvas.prototype.getContext
            : null;
        const origDrawImage2D =
          OrigCtx2D &&
          OrigCtx2D.prototype &&
          typeof OrigCtx2D.prototype.drawImage === 'function'
            ? OrigCtx2D.prototype.drawImage
            : null;
        const origGetImageData2D =
          OrigCtx2D &&
          OrigCtx2D.prototype &&
          typeof OrigCtx2D.prototype.getImageData === 'function'
            ? OrigCtx2D.prototype.getImageData
            : null;
        const origPutImageData2D =
          OrigCtx2D &&
          OrigCtx2D.prototype &&
          typeof OrigCtx2D.prototype.putImageData === 'function'
            ? OrigCtx2D.prototype.putImageData
            : null;

        if (OrigCtx2D && OrigCtx2D.prototype && origGetImageData2D) {
          defineWebIdlMethod(OrigCtx2D.prototype, 'getImageData', (origFn) =>
            ({
              getImageData() {
                const imgData = origFn.apply(this, arguments);
                try {
                  if (imgData && imgData.data) {
                    const w = imgData.width >>> 0;
                    const h = imgData.height >>> 0;
                    perturbPixelBytes(
                      imgData.data,
                      0,
                      w * h,
                      4,
                      w,
                      h,
                      DOMAIN_CANVAS_2D
                    );
                  }
                } catch (_) {}
                return imgData;
              }
            }).getImageData
          );
        }

        const buildPerturbedScratchCanvas = (sourceCanvas) => {
          if (
            !sourceCanvas ||
            !origCreateElement ||
            !origCanvasGetContext ||
            !origDrawImage2D ||
            !origGetImageData2D ||
            !origPutImageData2D
          ) {
            return null;
          }
          const doc =
            (sourceCanvas.ownerDocument &&
              typeof sourceCanvas.ownerDocument.createElement === 'function'
              ? sourceCanvas.ownerDocument
              : G.document) || null;
          if (!doc) {
            return null;
          }
          const w = sourceCanvas.width >>> 0;
          const h = sourceCanvas.height >>> 0;
          if (w < 4 || h < 4 || w * h < 16 || w > 8192 || h > 8192) {
            return null;
          }
          const scratch = origCreateElement.call(doc, 'canvas');
          scratch.width = w;
          scratch.height = h;
          const sCtx = origCanvasGetContext.call(scratch, '2d', {
            willReadFrequently: true
          });
          if (!sCtx) {
            return null;
          }
          sCtx.imageSmoothingEnabled = false;
          origDrawImage2D.call(sCtx, sourceCanvas, 0, 0);
          const imgData = origGetImageData2D.call(sCtx, 0, 0, w, h);
          const touched = perturbPixelBytes(
            imgData.data,
            0,
            w * h,
            4,
            w,
            h,
            DOMAIN_CANVAS_2D
          );
          if (!touched || touched.length === 0) {
            return null;
          }
          for (let i = 0; i < touched.length; i++) {
            const pIdx = touched[i];
            const px = pIdx % w;
            const py = MathFloor(pIdx / w);
            origPutImageData2D.call(sCtx, imgData, 0, 0, px, py, 1, 1);
          }
          return scratch;
        };

        if (OrigHTMLCanvas && OrigHTMLCanvas.prototype) {
          defineWebIdlMethod(OrigHTMLCanvas.prototype, 'toDataURL', (origFn) =>
            ({
              toDataURL() {
                let scratch = null;
                try {
                  scratch = buildPerturbedScratchCanvas(this);
                } catch (_) {
                  scratch = null;
                }
                return origFn.apply(scratch || this, arguments);
              }
            }).toDataURL
          );

          defineWebIdlMethod(OrigHTMLCanvas.prototype, 'toBlob', (origFn) =>
            ({
              toBlob(callback) {
                if (typeof callback !== 'function') {
                  return origFn.apply(this, arguments);
                }
                let scratch = null;
                try {
                  scratch = buildPerturbedScratchCanvas(this);
                } catch (_) {
                  scratch = null;
                }
                return origFn.apply(scratch || this, arguments);
              }
            }).toBlob
          );
        }

        // OffscreenCanvas (Main Thread & Web Workers)
        const OrigOffscreen =
          typeof G.OffscreenCanvas === 'function' ? G.OffscreenCanvas : null;
        const OrigOffscreenCtx2D =
          typeof G.OffscreenCanvasRenderingContext2D === 'function'
            ? G.OffscreenCanvasRenderingContext2D
            : null;
        const origOffGetContext =
          OrigOffscreen &&
          OrigOffscreen.prototype &&
          typeof OrigOffscreen.prototype.getContext === 'function'
            ? OrigOffscreen.prototype.getContext
            : null;
        const origOffDrawImage =
          OrigOffscreenCtx2D &&
          OrigOffscreenCtx2D.prototype &&
          typeof OrigOffscreenCtx2D.prototype.drawImage === 'function'
            ? OrigOffscreenCtx2D.prototype.drawImage
            : null;
        const origOffGetImageData =
          OrigOffscreenCtx2D &&
          OrigOffscreenCtx2D.prototype &&
          typeof OrigOffscreenCtx2D.prototype.getImageData === 'function'
            ? OrigOffscreenCtx2D.prototype.getImageData
            : null;
        const origOffPutImageData =
          OrigOffscreenCtx2D &&
          OrigOffscreenCtx2D.prototype &&
          typeof OrigOffscreenCtx2D.prototype.putImageData === 'function'
            ? OrigOffscreenCtx2D.prototype.putImageData
            : null;

        if (OrigOffscreenCtx2D && OrigOffscreenCtx2D.prototype && origOffGetImageData) {
          defineWebIdlMethod(OrigOffscreenCtx2D.prototype, 'getImageData', (origFn) =>
            ({
              getImageData() {
                const imgData = origFn.apply(this, arguments);
                try {
                  if (imgData && imgData.data) {
                    const w = imgData.width >>> 0;
                    const h = imgData.height >>> 0;
                    perturbPixelBytes(
                      imgData.data,
                      0,
                      w * h,
                      4,
                      w,
                      h,
                      DOMAIN_CANVAS_2D
                    );
                  }
                } catch (_) {}
                return imgData;
              }
            }).getImageData
          );
        }

        if (
          OrigOffscreen &&
          OrigOffscreen.prototype &&
          typeof OrigOffscreen.prototype.convertToBlob === 'function'
        ) {
          defineWebIdlMethod(OrigOffscreen.prototype, 'convertToBlob', (origFn) =>
            ({
              convertToBlob() {
                let scratch = null;
                try {
                  if (
                    origOffGetContext &&
                    origOffDrawImage &&
                    origOffGetImageData &&
                    origOffPutImageData
                  ) {
                    const w = this.width >>> 0;
                    const h = this.height >>> 0;
                    if (w >= 4 && h >= 4 && w * h >= 16 && w <= 8192 && h <= 8192) {
                      const candScratch = new OrigOffscreen(w, h);
                      const sCtx = origOffGetContext.call(candScratch, '2d', {
                        willReadFrequently: true
                      });
                      if (sCtx) {
                        sCtx.imageSmoothingEnabled = false;
                        origOffDrawImage.call(sCtx, this, 0, 0);
                        const imgData = origOffGetImageData.call(sCtx, 0, 0, w, h);
                        const touched = perturbPixelBytes(
                          imgData.data,
                          0,
                          w * h,
                          4,
                          w,
                          h,
                          DOMAIN_CANVAS_2D
                        );
                        if (touched && touched.length > 0) {
                          for (let i = 0; i < touched.length; i++) {
                            const pIdx = touched[i];
                            origOffPutImageData.call(
                              sCtx,
                              imgData,
                              0,
                              0,
                              pIdx % w,
                              MathFloor(pIdx / w),
                              1,
                              1
                            );
                          }
                          scratch = candScratch;
                        }
                      }
                    }
                  }
                } catch (_) {
                  scratch = null;
                }
                return origFn.apply(scratch || this, arguments);
              }
            }).convertToBlob
          );
        }

        // 2. WebGL / WebGL2 getParameter (deterministic authentic Apple Silicon ANGLE Metal profile) & readPixels
        const wrapWebGlContextProto = (glProto) => {
          if (!glProto) {
            return;
          }
          if (cfg.webglAngleRenderer && typeof glProto.getParameter === 'function') {
            defineWebIdlMethod(glProto, 'getParameter', (origFn) =>
              ({
                getParameter(pname) {
                  const nativeVal = origFn.apply(this, arguments);
                  if (pname === 0x9246 && typeof nativeVal === 'string') {
                    return cfg.webglAngleRenderer;
                  }
                  if (
                    pname === 0x9245 &&
                    typeof nativeVal === 'string' &&
                    cfg.webglUnmaskedVendor
                  ) {
                    return cfg.webglUnmaskedVendor;
                  }
                  if (
                    pname === 0x1f01 &&
                    typeof nativeVal === 'string' &&
                    nativeVal.indexOf('ANGLE Metal Renderer:') !== -1
                  ) {
                    return cfg.webglAngleRenderer;
                  }
                  return nativeVal;
                }
              }).getParameter
            );
          }

          if (typeof glProto.readPixels !== 'function') {
            return;
          }
          defineWebIdlMethod(glProto, 'readPixels', (origFn) =>
            ({
              readPixels(x, y, width, height, format, type, dstData) {
                const ret = origFn.apply(this, arguments);
                try {
                  if (!dstData || typeof dstData !== 'object') {
                    return ret;
                  }
                  const w = width >>> 0;
                  const h = height >>> 0;
                  if (w < 4 || h < 4 || w * h < 16) {
                    return ret;
                  }
                  const channels = format === 0x1908 ? 4 : format === 0x1907 ? 3 : 0;
                  if (channels === 0) {
                    return ret;
                  }
                  const dstOffset =
                    arguments.length >= 8 && typeof arguments[7] === 'number'
                      ? arguments[7] >>> 0
                      : 0;
                  const tag = ObjectProtoToString.call(dstData);
                  if (
                    type === 0x1401 &&
                    (tag === '[object Uint8Array]' || tag === '[object Uint8ClampedArray]')
                  ) {
                    perturbPixelBytes(
                      dstData,
                      dstOffset,
                      w * h,
                      channels,
                      w,
                      h,
                      DOMAIN_WEBGL_U8
                    );
                  } else if (type === 0x1406 && tag === '[object Float32Array]') {
                    const avail = MathFloor((dstData.length - dstOffset) / channels);
                    const total = MathMin(w * h, avail);
                    if (total >= 16) {
                      const pool = [];
                      const step = total > 65536 ? MathMax(1, MathFloor(total / 32768)) : 1;
                      for (let p = 0; p < total && pool.length < 512; p += step) {
                        const off = dstOffset + p * channels;
                        const r = dstData[off];
                        const g = dstData[off + 1];
                        const b = dstData[off + 2];
                        const a = channels === 4 ? dstData[off + 3] : 1;
                        if (
                          NumberIsFinite(r) &&
                          NumberIsFinite(g) &&
                          NumberIsFinite(b) &&
                          (r !== 0 || g !== 0 || b !== 0 || a !== 0)
                        ) {
                          pool.push(p);
                        }
                      }
                      if (pool.length >= 4) {
                        const rng = makeSeededPrng(DOMAIN_WEBGL_F32, w, h, pool.length);
                        const targetCount = MathMin(8, pool.length);
                        const chosen = [];
                        let guard = 0;
                        while (chosen.length < targetCount && guard < 64) {
                          guard++;
                          const cand = pool[rng() % pool.length];
                          if (chosen.indexOf(cand) === -1) {
                            chosen.push(cand);
                          }
                        }
                        for (let i = 0; i < chosen.length; i++) {
                          const off = dstOffset + chosen[i] * channels;
                          const chMask = (rng() % 7) + 1;
                          for (let c = 0; c < 3; c++) {
                            if ((chMask & (1 << c)) === 0) {
                              continue;
                            }
                            const v = dstData[off + c];
                            if (!NumberIsFinite(v)) {
                              continue;
                            }
                            const mag = ((rng() % 7) + 2) * 1e-5;
                            let delta = (rng() & 1) === 0 ? mag : -mag;
                            if (v >= 0 && v <= 1 && (v + delta < 0 || v + delta > 1)) {
                              delta = -delta;
                            }
                            dstData[off + c] = v + delta;
                          }
                        }
                      }
                    }
                  }
                } catch (_) {}
                return ret;
              }
            }).readPixels
          );
        };

        if (typeof G.WebGLRenderingContext === 'function') {
          wrapWebGlContextProto(G.WebGLRenderingContext.prototype);
        }
        if (typeof G.WebGL2RenderingContext === 'function') {
          wrapWebGlContextProto(G.WebGL2RenderingContext.prototype);
        }

        // 3. AudioContext / OfflineAudioContext (idempotent WeakSet per AudioBuffer, ~1e-7 offset)
        const OrigAudioBuffer =
          typeof G.AudioBuffer === 'function' ? G.AudioBuffer : null;
        const OrigOfflineAudioCtx =
          typeof G.OfflineAudioContext === 'function'
            ? G.OfflineAudioContext
            : typeof G.webkitOfflineAudioContext === 'function'
              ? G.webkitOfflineAudioContext
              : null;
        const origGetChannelData =
          OrigAudioBuffer &&
          OrigAudioBuffer.prototype &&
          typeof OrigAudioBuffer.prototype.getChannelData === 'function'
            ? OrigAudioBuffer.prototype.getChannelData
            : null;

        if (OrigAudioBuffer && OrigAudioBuffer.prototype && origGetChannelData) {
          const perturbAudioBufferOnce = (audioBuf) => {
            if (
              !audioBuf ||
              typeof audioBuf !== 'object' ||
              sharedPerturbedAudioBuffers.has(audioBuf)
            ) {
              return audioBuf;
            }
            const numCh = audioBuf.numberOfChannels >>> 0;
            const len = audioBuf.length >>> 0;
            if (numCh === 0 || len < 32) {
              return audioBuf;
            }

            // Do not mark or dirty freshly allocated all-zero silent buffers before audio renders
            const channels = [];
            let hasNonZeroSample = false;
            for (let ch = 0; ch < numCh; ch++) {
              const arr = origGetChannelData.call(audioBuf, ch);
              channels.push(arr);
              if (!hasNonZeroSample && arr && arr.length > 0) {
                const probeStep = arr.length > 2048 ? MathMax(1, MathFloor(arr.length / 1024)) : 1;
                for (let i = 0; i < arr.length; i += probeStep) {
                  if (arr[i] !== 0 && NumberIsFinite(arr[i])) {
                    hasNonZeroSample = true;
                    break;
                  }
                }
                if (!hasNonZeroSample && arr.length > 4500) {
                  const winEnd = MathMin(arr.length, 5000);
                  for (let i = 4500; i < winEnd; i++) {
                    if (arr[i] !== 0 && NumberIsFinite(arr[i])) {
                      hasNonZeroSample = true;
                      break;
                    }
                  }
                }
              }
            }
            if (!hasNonZeroSample) {
              return audioBuf;
            }

            sharedPerturbedAudioBuffers.add(audioBuf);

            const applySampleOffsets = (arr, pool, rng, maxPicks) => {
              if (pool.length < 4) {
                return;
              }
              const picks = MathMin(maxPicks, pool.length);
              const chosen = [];
              let guard = 0;
              while (chosen.length < picks && guard < 96) {
                guard++;
                const cand = pool[rng() % pool.length];
                if (chosen.indexOf(cand) === -1) {
                  chosen.push(cand);
                }
              }
              for (let k = 0; k < chosen.length; k++) {
                const idx = chosen[k];
                const v = arr[idx];
                if (!NumberIsFinite(v) || v === 0) {
                  continue;
                }
                // 2e-7..9e-7 (> 1.68 * Float32_ULP(1.0) so Float32 bit representation always changes,
                // yet <-120 dBFS / 100x below 16-bit PCM LSB so 100% physically inaudible).
                const mag = ((rng() % 8) + 2) * 1e-7;
                if (v >= 0) {
                  arr[idx] = v > 0.999 ? v - mag : v + mag;
                } else {
                  arr[idx] = v < -0.999 ? v + mag : v - mag;
                }
              }
            };

            for (let ch = 0; ch < channels.length; ch++) {
              const arr = channels[ch];
              if (!arr || arr.length < 32) {
                continue;
              }
              const rng = makeSeededPrng(DOMAIN_AUDIO_F32, len, numCh, ch);

              // Window 1: Standard [4500, 5000) oscillator/compressor fingerprint window
              if (arr.length > 4500) {
                const winEnd = MathMin(arr.length, 5000);
                const winPool = [];
                for (let i = 4500; i < winEnd; i++) {
                  if (arr[i] !== 0 && NumberIsFinite(arr[i])) {
                    winPool.push(i);
                  }
                }
                applySampleOffsets(arr, winPool, rng, 12);
              }

              // Window 2: Full-buffer sparse deterministic indices outside [4500, 5000)
              const fullPool = [];
              const fullStep = arr.length > 4096 ? MathMax(1, MathFloor(arr.length / 512)) : 1;
              for (let i = 0; i < arr.length && fullPool.length < 512; i += fullStep) {
                if (i >= 4500 && i < 5000) {
                  continue;
                }
                if (arr[i] !== 0 && NumberIsFinite(arr[i])) {
                  fullPool.push(i);
                }
              }
              applySampleOffsets(arr, fullPool, rng, 12);
            }
            return audioBuf;
          };

          defineWebIdlMethod(OrigAudioBuffer.prototype, 'getChannelData', (origFn) =>
            ({
              getChannelData() {
                const res = origFn.apply(this, arguments);
                try {
                  perturbAudioBufferOnce(this);
                } catch (_) {}
                return res;
              }
            }).getChannelData
          );

          if (typeof OrigAudioBuffer.prototype.copyFromChannel === 'function') {
            defineWebIdlMethod(OrigAudioBuffer.prototype, 'copyFromChannel', (origFn) =>
              ({
                copyFromChannel() {
                  if (ObjectProtoToString.call(this) === '[object AudioBuffer]') {
                    try {
                      perturbAudioBufferOnce(this);
                    } catch (_) {}
                  }
                  return origFn.apply(this, arguments);
                }
              }).copyFromChannel
            );
          }

          if (
            OrigOfflineAudioCtx &&
            OrigOfflineAudioCtx.prototype &&
            typeof OrigOfflineAudioCtx.prototype.startRendering === 'function'
          ) {
            defineWebIdlMethod(OrigOfflineAudioCtx.prototype, 'startRendering', (origFn) =>
              ({
                startRendering() {
                  const p = origFn.apply(this, arguments);
                  if (p && typeof p.then === 'function') {
                    return p.then((renderedBuf) => {
                      try {
                        perturbAudioBufferOnce(renderedBuf);
                      } catch (_) {}
                      return renderedBuf;
                    });
                  }
                  return p;
                }
              }).startRendering
            );
          }
        }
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
  const tokenSeed = `${config.cageId}:${config.fingerprintSeed || config.timezone}:${config.locale}`;
  const getToken =
    config.passkeyGetEventToken ||
    'pk_' +
      crypto
        .createHash('sha256')
        .update(`passkey-get-v6:${tokenSeed}`, 'utf8')
        .digest('hex')
        .slice(0, 28);
  const createToken =
    config.passkeyCreateEventToken ||
    'pk_' +
      crypto
        .createHash('sha256')
        .update(`passkey-create-v6:${tokenSeed}`, 'utf8')
        .digest('hex')
        .slice(0, 28);
  const mainWorldCode = buildMainWorldLockScript({
    ...config,
    passkeyGetEventToken: getToken,
    passkeyCreateEventToken: createToken
  });
  const digest8 = crypto
    .createHash('sha256')
    .update(mainWorldCode, 'utf8')
    .digest('hex')
    .slice(0, 8);
  const prefix = `cage-web-lock-${safeId}`;
  const targetFileName = `${prefix}-${digest8}.cjs`;
  const filePath = path.join(preloadBaseDir, targetFileName);

  const fileContents = `'use strict';
if (typeof process !== 'undefined' && process.type === 'service-worker') {
  try {
    ${mainWorldCode};
  } catch (_) {}
} else {
  const { ipcRenderer, webFrame } = require('electron');
  if (
    ipcRenderer &&
    typeof ipcRenderer.send === 'function' &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    const forwardPasskeyChallenge = (kind) => {
      try {
        ipcRenderer.send('cage:passkey-challenge-detected', {
          kind,
          url: String(window.location && window.location.href ? window.location.href : '')
        });
      } catch (_) {}
    };
    window.addEventListener(
      ${JSON.stringify(getToken)},
      (ev) => {
        if (ev && typeof ev.stopImmediatePropagation === 'function') {
          ev.stopImmediatePropagation();
        }
        forwardPasskeyChallenge('get');
      },
      true
    );
    window.addEventListener(
      ${JSON.stringify(createToken)},
      (ev) => {
        if (ev && typeof ev.stopImmediatePropagation === 'function') {
          ev.stopImmediatePropagation();
        }
        forwardPasskeyChallenge('create');
      },
      true
    );
  }
  if (webFrame && typeof webFrame.executeJavaScript === 'function') {
    void webFrame.executeJavaScript(${JSON.stringify(mainWorldCode)}, true).catch(() => {});
  }
}
`;

  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, fileContents, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);

  try {
    for (const entry of fs.readdirSync(preloadBaseDir)) {
      if (
        entry !== targetFileName &&
        (entry === `${prefix}.cjs` || (entry.startsWith(`${prefix}-`) && entry.endsWith('.cjs')))
      ) {
        fs.rmSync(path.join(preloadBaseDir, entry), { force: true });
      }
    }
  } catch {
    // Ignore stale preload cleanup race
  }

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
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    parsed =
      trimmed.startsWith('/') || trimmed.startsWith('?')
        ? new URL(trimmed, 'https://oauth.placeholder.local')
        : new URL(trimmed);
  } catch {
    return null;
  }

  const redirectKeys = [
    'redirect_uri',
    'redirect_url',
    'callback_url',
    'callback',
    'redirecturi',
    'callback_uri',
    'callbackuri'
  ];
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

  const nestedKeys = [
    'continue',
    'next',
    'return_to',
    'returnto',
    'return_url',
    'returnurl',
    'authurl',
    'redirect_to',
    'goto',
    'target'
  ];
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

/**
 * Matches OAuth / account authentication origins across all supported AI CLIs
 * (`agy`, `gemini` -> Google; `claude` -> Anthropic; `codex` -> OpenAI) so CDP debugger
 * attachment is strictly prevented/detached across every provider's sign-in & consent flow.
 */
export function isProtectedOAuthHostUrl(rawUrl: string): boolean {
  if (!rawUrl) {
    return false;
  }
  if (isGoogleAuthHostUrl(rawUrl)) {
    return true;
  }
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'claude.ai' ||
      host.endsWith('.claude.ai') ||
      host === 'anthropic.com' ||
      host.endsWith('.anthropic.com') ||
      host === 'auth.openai.com' ||
      host === 'openai.com' ||
      host.endsWith('.openai.com') ||
      host === 'chatgpt.com' ||
      host.endsWith('.chatgpt.com')
    );
  } catch {
    return false;
  }
}
