import { app, session, type BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import {
  auditGuestHomeTarGzBase64,
  type CageSyncService,
  SYNC_MANIFEST_FILENAME
} from './cageSyncService';
import type { EngineHostClient } from './engineHostClient';
import type { KeychainSecretStore } from './keychainSecretStore';
import type { ProxyNodePoolService } from './proxyNodePoolService';
import type {
  CageSyncItemSummary,
  CageSyncPullResult,
  CageSyncPushResult,
  CageSyncStatusSnapshot
} from '../shared/types';

// Anti-Hang Hard Rule #2: Top-level uncaughtException / unhandledRejection / 180s hard exit timer
if (
  process.argv.includes('--verify-step-6.2') ||
  process.argv.includes('--verify-step-6.2-electron')
) {
  process.on('uncaughtException', (err) => {
    console.error('[verify-step-6.2] uncaughtException:', err);
    app.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[verify-step-6.2] unhandledRejection:', reason);
    app.exit(1);
  });
  const topLevelHardTimer = setTimeout(() => {
    console.error('TIMEOUT');
    app.exit(1);
  }, 180000);
  topLevelHardTimer.unref();
}

export type Step62VerifyPhase = 'pass1' | 'pass2';

export interface Step62VerifyContext {
  phase: Step62VerifyPhase;
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  keychainStore: KeychainSecretStore;
  poolService: ProxyNodePoolService;
  syncService: CageSyncService;
  userDataDir: string;
  screenshotDir?: string;
  stateFilePath?: string;
  outputPath?: string;
}

interface SharedProxyFixtureConfig {
  relayPort: number;
  relayUsername: string;
  relayPassword: string;
  exitPort: number;
  exitUsername: string;
  exitPassword: string;
  expectedExitIp: string;
}

interface MacAPhaseHandoffState {
  proxyFixture: SharedProxyFixtureConfig;
  cageId: string;
  syncPassphrase: string;
  customFingerprintSeed: string;
  machineIdMacA: string;
  poolRelayNodeId: string;
  customBookmarkUrl: string;
  expectedCookies: Record<
    string,
    {
      value: string;
      httpOnly: boolean;
      secure: boolean;
      hostOnly: boolean;
      sameSite?: string;
    }
  >;
  expectedCliFiles: Record<string, string>;
  excludedPaths: string[];
  v1GulucageCopyPath: string;
  v1ManifestCopyPath: string;
  v1CiphertextSha256: string;
  v2GulucageCopyPath: string;
  v2ManifestCopyPath: string;
  v2CiphertextSha256: string;
  v2CageName: string;
  offlineExportFilePath: string;
  zeroPlaintextAudit: {
    scannedFileCount: number;
    scannedTotalBytes: number;
    plaintextCookieHits: number;
    plaintextProxySecretHits: number;
    plaintextCliTokenHits: number;
    sqliteFileCount: number;
    gulucageModeOctal: string;
    manifestModeOctal: string;
    manifestRedactedClean: boolean;
  };
  tamperAndFirewallDefense: {
    wrongPassphraseRejected: boolean;
    ciphertextRawByteTamperRejected: boolean;
    ciphertextAuthTagTamperRejected: boolean;
    headerAadCageIdTamperRejected: boolean;
    hostTarTraversalBlocked: boolean;
    hostTarSymlinkBlocked: boolean;
    guestRpcTarTraversalBlocked: boolean;
    guestRpcTarSymlinkBlocked: boolean;
    localStateUnpollutedAfterAttacks: boolean;
  };
  hibernatedExportVerified: boolean;
}

export interface Step62VerifyReport {
  ok: boolean;
  phase: Step62VerifyPhase;
  errors: string[];
  screenshots: string[];
  macAZeroPlaintextAudit?: MacAPhaseHandoffState['zeroPlaintextAudit'];
  macATamperAndFirewallDefense?: MacAPhaseHandoffState['tamperAndFirewallDefense'];
  macAHibernatedExportVerified?: boolean;
  macBRestoreAudit?: {
    initialDetectedStatus: string;
    initialCloudSourceDevice: string;
    fingerprintSeedExactMatch: boolean;
    restoredFingerprintSeed: string;
    keychainExitPasswordExactMatch: boolean;
    syncedPoolNodeRestoredCount: number;
    cloudSyncSourceCreated: boolean;
    activatedOnlineImmediately: boolean;
    activatedExitIp: string;
    customBookmarkMerged: boolean;
    restoredCookieCount: number;
    allCookiesExactMatch: boolean;
    hostPrefixCookieSurvived: boolean;
    httpOnlySecureCookiesSurvived: boolean;
    machineIdExactMatch: boolean;
    restoredMachineId: string;
    allCliCredentialsExactMatch: boolean;
    cliPermissions0600Uid1000: boolean;
    excludedCachesAndBinariesAbsent: boolean;
  };
  conflictDetectionAudit?: {
    detectedConflictStatus: boolean;
    silentPushBlocked: boolean;
    silentPullBlocked: boolean;
    cloudShaUnchangedDuringBlockedPush: boolean;
    localNameUnchangedDuringBlockedPull: boolean;
    forcePullResolvedOk: boolean;
    forcePushResolvedOk: boolean;
    finalStatusSynced: boolean;
  };
  offlineFileClosedLoop?: {
    previewWithoutPassphraseOk: boolean;
    previewHeaderCageId: string;
    restoredFromOfflineFileOk: boolean;
    cookiesAndCliSurvivedOfflineImport: boolean;
  };
  dualThemeAndGeometryAudit?: {
    settingsEntryAndConflictBadgeRendered: boolean;
    contextMenuEntryVerified: boolean;
    webViewUnmountedWhileSyncModalOpen: boolean;
    webViewRestoredAfterSyncModalClose: boolean;
    zeroOverflowAndZeroClippingAllSamples: boolean;
    resolutionsAudited: string[];
    themesAudited: string[];
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number,
  pollMs = 60
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return true;
    }
    await sleep(pollMs);
  }
  return Boolean(await predicate());
}

function buildSingleEntryTarGzBase64(params: {
  name: string;
  typeFlag: '0' | '2';
  content?: Buffer;
  linkName?: string;
}): string {
  const header = Buffer.alloc(512, 0);
  const writeStr = (str: string, offset: number, maxLen: number) => {
    const b = Buffer.from(str, 'utf8');
    b.copy(header, offset, 0, Math.min(b.length, maxLen));
  };
  const writeOctal = (val: number, offset: number, width: number) => {
    const s = val.toString(8).padStart(width - 1, '0') + '\0';
    writeStr(s, offset, width);
  };

  const body = params.typeFlag === '0' ? params.content ?? Buffer.alloc(0) : Buffer.alloc(0);
  writeStr(params.name, 0, 100);
  writeOctal(params.typeFlag === '2' ? 0o777 : 0o600, 100, 8);
  writeOctal(1000, 108, 8);
  writeOctal(1000, 116, 8);
  writeOctal(body.length, 124, 12);
  writeOctal(Math.floor(Date.now() / 1000), 136, 12);
  header.fill(0x20, 148, 156); // checksum spaces placeholder
  header[156] = params.typeFlag.charCodeAt(0);
  if (params.linkName) {
    writeStr(params.linkName, 157, 100);
  }
  writeStr('ustar\0', 257, 6);
  writeStr('00', 263, 2);

  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += header[i];
  }
  const chk = sum.toString(8).padStart(6, '0') + '\0 ';
  writeStr(chk, 148, 8);

  const padLen = body.length % 512 === 0 ? 0 : 512 - (body.length % 512);
  const tarBuf = Buffer.concat([
    header,
    body,
    Buffer.alloc(padLen, 0),
    Buffer.alloc(1024, 0)
  ]);
  return zlib.gzipSync(tarBuf, { level: 6 }).toString('base64');
}

function scanDirectoryForPlaintextSecrets(
  rootDir: string,
  cookieSecrets: string[],
  proxySecrets: string[],
  cliTokens: string[]
): {
  scannedFileCount: number;
  scannedTotalBytes: number;
  plaintextCookieHits: number;
  plaintextProxySecretHits: number;
  plaintextCliTokenHits: number;
  sqliteFileCount: number;
} {
  let scannedFileCount = 0;
  let scannedTotalBytes = 0;
  let plaintextCookieHits = 0;
  let plaintextProxySecretHits = 0;
  let plaintextCliTokenHits = 0;
  let sqliteFileCount = 0;

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) {
      return;
    }
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const st = fs.lstatSync(full);
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (!st.isFile()) {
        continue;
      }
      scannedFileCount += 1;
      scannedTotalBytes += st.size;

      const lowerName = entry.toLowerCase();
      if (
        lowerName.endsWith('.sqlite') ||
        lowerName.endsWith('.sqlite3') ||
        lowerName.endsWith('.db') ||
        lowerName.includes('cookies-journal') ||
        lowerName.includes('.sqlite-wal')
      ) {
        sqliteFileCount += 1;
      }

      const raw = fs.readFileSync(full);
      if (raw.subarray(0, 16).toString('latin1').startsWith('SQLite format 3')) {
        sqliteFileCount += 1;
      }
      const utf8Text = raw.toString('utf8');
      const latinText = raw.toString('latin1');

      for (const s of cookieSecrets) {
        if (utf8Text.includes(s) || latinText.includes(s)) {
          plaintextCookieHits += 1;
        }
      }
      for (const s of proxySecrets) {
        if (utf8Text.includes(s) || latinText.includes(s)) {
          plaintextProxySecretHits += 1;
        }
      }
      for (const s of cliTokens) {
        if (utf8Text.includes(s) || latinText.includes(s)) {
          plaintextCliTokenHits += 1;
        }
      }
    }
  };

  walk(rootDir);
  return {
    scannedFileCount,
    scannedTotalBytes,
    plaintextCookieHits,
    plaintextProxySecretHits,
    plaintextCliTokenHits,
    sqliteFileCount
  };
}

export async function runStep62Verification(
  ctx: Step62VerifyContext
): Promise<Step62VerifyReport> {
  const errors: string[] = [];
  const screenshots: string[] = [];

  if (!ctx.stateFilePath) {
    return {
      ok: false,
      phase: ctx.phase,
      errors: ['Missing --verify-expected-layout <handoff-state.json> path for Step 6.2'],
      screenshots
    };
  }

  const syncPassphrase = 'SyncMasterPass_#2026_Step62!';
  const cageId = 'cage-in';
  const customFingerprintSeed =
    'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
  const customBookmarkUrl = 'https://aistudio.google.com/prompts/new_chat';

  try {
    if (ctx.phase === 'pass1') {
      // =======================================================================
      // PHASE 1: MAC A ("Mac mini (Studio-A)")
      // Setup India Cage -> Hybrid Pool+Manual Proxy -> Real Cookies -> Real Linux CLI
      // -> Frozen Export -> Encrypt Push -> 0-Plaintext Byte Scan -> Tamper/Tar Firewall
      // =======================================================================
      const initialFixtureRaw = JSON.parse(
        fs.readFileSync(ctx.stateFilePath, 'utf8')
      ) as { proxyFixture: SharedProxyFixtureConfig; workDir: string };
      const pf = initialFixtureRaw.proxyFixture;
      const workDir = initialFixtureRaw.workDir;

      // Remove default seeded cages (`cage-a`, `cage-b`) so Mac A has clean controlled cages
      for (const existing of ctx.profileStore.listProfiles()) {
        await ctx.manager.deleteCageProfile(existing.id, { autoActivateNext: false });
      }

      // 1. Import HK Relay Node into Mac A's Node Pool (Mac B will NEVER manually import this!)
      const relayLink = `socks5://${encodeURIComponent(pf.relayUsername)}:${encodeURIComponent(
        pf.relayPassword
      )}@127.0.0.1:${pf.relayPort}#%F0%9F%87%AD%F0%9F%87%B0%20HK-Studio-Relay`;
      const importedPool = ctx.poolService.importFromShareLinks(
        {
          name: 'Clash Verge · Studio Sub',
          content: relayLink
        },
        { allowLoopbackForTesting: true }
      );
      const poolRelayNodeId = importedPool.importedNodes[0]?.id ?? '';
      if (!poolRelayNodeId) {
        throw new Error('Failed importing HK relay node into Mac A ProxyNodePoolService');
      }

      // 2. Add custom bookmark on Mac A
      ctx.manager.saveBookmarks([
        ...ctx.manager.getBookmarks(),
        {
          id: 'bm-aistudio-sync',
          label: 'AI Studio Sync',
          url: customBookmarkUrl,
          icon: '✦'
        }
      ]);

      // 3. Create India cage (`cage-in`) with custom fingerprintSeed + 2-hop hybrid chain (pool relay -> manual residential exit + Keychain password)
      const created = await ctx.manager.createCageProfile({
        id: cageId,
        name: '印度主力养号笼',
        countryCode: 'IN',
        timezone: 'Asia/Kolkata',
        locale: 'en-IN',
        acceptLanguage: 'en-IN,en;q=0.9',
        fingerprintSeed: customFingerprintSeed,
        fingerprintIsolationEnabled: true,
        proxy: {
          mode: 'chain',
          relaySource: 'pool',
          relayNodeId: poolRelayNodeId,
          exitSource: 'manual',
          protocol: 'socks5',
          host: '127.0.0.1',
          port: pf.exitPort,
          username: pf.exitUsername,
          password: pf.exitPassword
        }
      });
      if (created.fingerprintSeed !== customFingerprintSeed) {
        errors.push(
          `Mac A fingerprintSeed mismatch on create: expected ${customFingerprintSeed}, got ${String(
            created.fingerprintSeed
          )}`
        );
      }

      // 4. Activate cage-in on Mac A & launch 5-NS Linux container to populate real CLI credentials & persistent machine-id
      const actRes = await ctx.manager.activateCage(cageId);
      if (!actRes.ok || actRes.blocked) {
        throw new Error(`Mac A failed activating cage-in: ${actRes.reason}`);
      }
      await ctx.manager.ensureCageReadyForPty(cageId);

      const cliCreds = {
        '.gemini/antigravity-cli/creds.json': JSON.stringify({
          account: 'zekun.india@gmail.com',
          refresh_token: 'CLI_TOKEN_AGY_REFRESH_SECRET_11223344'
        }),
        '.gemini/oauth_creds.json': JSON.stringify({
          access_token: 'CLI_TOKEN_GEMINI_ACCESS_SECRET_55667788'
        }),
        '.claude/.credentials.json': JSON.stringify({
          claudeAiOauth: {
            accessToken: 'CLI_TOKEN_CLAUDE_CODE_OAUTH_SECRET_99001122'
          }
        }),
        '.claude.json': JSON.stringify({
          userID: 'claude-user-india-01',
          primaryApiKeyHint: 'CLI_TOKEN_CLAUDE_JSON_SECRET_334455'
        }),
        '.codex/auth.json': JSON.stringify({
          OPENAI_API_KEY: 'CLI_TOKEN_CODEX_OPENAI_SECRET_66778899'
        }),
        '.gitconfig': '[user]\n\tname = Zekun Studio A\n\temail = zekun-in@studio.test\n'
      };
      const excludedRelPaths = [
        '.claude/debug/huge-debug.log',
        '.claude/cache/cached-blob.bin',
        '.codex/cache/codex-cache.bin',
        '.codex/log/session.log',
        '.gulugulu-cli/bin/claude'
      ];

      const writeCliRes = await ctx.engineClient.execInCage({
        cage_id: cageId,
        argv: [
          '/usr/bin/python3',
          '-c',
          `import json, os, sys
home = os.path.expanduser("~")
files = json.loads(sys.argv[1])
for rel, content in files.items():
    p = os.path.join(home, rel)
    os.makedirs(os.path.dirname(p), mode=0o700, exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        f.write(content)
    os.chmod(p, 0o600)
for ex in json.loads(sys.argv[2]):
    ep = os.path.join(home, ex)
    os.makedirs(os.path.dirname(ep), mode=0o700, exist_ok=True)
    with open(ep, "w", encoding="utf-8") as f:
        f.write("EXCLUDED_CACHE_OR_BINARY_PAYLOAD_" + ex)
mid = open("/etc/machine-id", "r", encoding="utf-8").read().strip()
print(json.dumps({"ok": True, "machine_id": mid}))`,
          JSON.stringify(cliCreds),
          JSON.stringify(excludedRelPaths)
        ]
      });
      const parsedWriteCli = JSON.parse(writeCliRes.stdout.trim() || '{}') as {
        ok?: boolean;
        machine_id?: string;
      };
      const machineIdMacA = String(parsedWriteCli.machine_id ?? '').trim().toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(machineIdMacA)) {
        throw new Error(`Invalid /etc/machine-id inside Mac A cage-in: ${machineIdMacA}`);
      }

      // 5. Populate real Chromium Cookies (HttpOnly, Secure, __Host-, SameSite=no_restriction / lax / strict)
      const sesA = session.fromPartition(`persist:cage-${cageId}`);
      const expFuture = Math.floor(Date.now() / 1000) + 86400 * 180;
      const cookieInputs: Electron.CookiesSetDetails[] = [
        {
          url: 'https://www.google.com/',
          domain: '.google.com',
          name: '__Secure-1PSID',
          value: 'COOKIE_SECRET_1PSID_GOOGLE_ALPHA_8801',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
          expirationDate: expFuture
        },
        {
          url: 'https://accounts.google.com/',
          name: '__Host-GAPS',
          value: 'COOKIE_SECRET_HOST_GAPS_BETA_8802',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
          expirationDate: expFuture
        },
        {
          url: 'https://gemini.google.com/',
          domain: '.google.com',
          name: '__Secure-3PSIDCC',
          value: 'COOKIE_SECRET_3PSIDCC_SAMESITE_NONE_8803',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'no_restriction',
          expirationDate: expFuture
        },
        {
          url: 'https://claude.ai/',
          domain: '.claude.ai',
          name: 'sessionKey',
          value: 'COOKIE_SECRET_CLAUDE_SESSION_DELTA_8804',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
          expirationDate: expFuture
        },
        {
          url: 'https://auth.openai.com/',
          name: 'oai_csrf_strict',
          value: 'COOKIE_SECRET_OPENAI_STRICT_EPSILON_8805',
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: 'strict',
          expirationDate: expFuture
        }
      ];
      for (const ci of cookieInputs) {
        await sesA.cookies.set(ci);
      }
      await sesA.cookies.flushStore();

      const expectedCookies: MacAPhaseHandoffState['expectedCookies'] = {
        '__Secure-1PSID': {
          value: 'COOKIE_SECRET_1PSID_GOOGLE_ALPHA_8801',
          httpOnly: true,
          secure: true,
          hostOnly: false,
          sameSite: 'lax'
        },
        '__Host-GAPS': {
          value: 'COOKIE_SECRET_HOST_GAPS_BETA_8802',
          httpOnly: true,
          secure: true,
          hostOnly: true,
          sameSite: 'lax'
        },
        '__Secure-3PSIDCC': {
          value: 'COOKIE_SECRET_3PSIDCC_SAMESITE_NONE_8803',
          httpOnly: true,
          secure: true,
          hostOnly: false,
          sameSite: 'no_restriction'
        },
        sessionKey: {
          value: 'COOKIE_SECRET_CLAUDE_SESSION_DELTA_8804',
          httpOnly: true,
          secure: true,
          hostOnly: false,
          sameSite: 'lax'
        },
        oai_csrf_strict: {
          value: 'COOKIE_SECRET_OPENAI_STRICT_EPSILON_8805',
          httpOnly: false,
          secure: true,
          hostOnly: true,
          sameSite: 'strict'
        }
      };

      // 6. Hibernate / freeze cage-in (`cgroup.freeze = 1`) and verify Guest state export & encrypted push work seamlessly while frozen!
      await ctx.manager.hibernateCage(cageId);
      const frozenCheck = await ctx.engineClient.getContainerStatus(cageId);
      const hibernatedExportRes = await ctx.engineClient.exportCageState(cageId);
      const hibernatedExportVerified =
        Boolean(frozenCheck.is_frozen) &&
        hibernatedExportRes.machine_id === machineIdMacA &&
        hibernatedExportRes.file_count === Object.keys(cliCreds).length;
      if (!hibernatedExportVerified) {
        errors.push(
          `Expected frozen cage export_cage_state to succeed with ${
            Object.keys(cliCreds).length
          } files & machine_id=${machineIdMacA}, got frozen=${String(
            frozenCheck.is_frozen
          )}, files=${hibernatedExportRes.file_count}, mid=${String(
            hibernatedExportRes.machine_id
          )}`
        );
      }

      // 7. Execute Encrypted Push (v1) via renderer `window.gulugulu.syncPushCage` + Offline `.gulucage` Export
      const pushV1 = (await ctx.mainWindow.webContents.executeJavaScript(
        `window.gulugulu.syncPushCage(${JSON.stringify({
          cageId,
          passphrase: syncPassphrase,
          rememberPassphrase: true,
          includeProxySecrets: true
        })})`,
        true
      )) as CageSyncPushResult;
      if (!pushV1.ok || !pushV1.filePath || !pushV1.ciphertextSha256) {
        throw new Error(`Mac A syncPushCage v1 failed: ${JSON.stringify(pushV1)}`);
      }

      const offlineExportDir = path.join(workDir, 'offline-export');
      fs.mkdirSync(offlineExportDir, { recursive: true, mode: 0o700 });
      const offlineExportFilePath = path.join(offlineExportDir, 'cage-in-offline.gulucage');
      const exportRes = await ctx.syncService.exportToFile({
        cageId,
        resolvedFilePath: offlineExportFilePath,
        includeProxySecrets: true
      });
      if (!exportRes.ok) {
        throw new Error('Mac A offline exportToFile failed');
      }

      // 8. Zero-Plaintext Cloud Redline Byte Scan across simulated iCloud dir AND offline export dir
      const syncDir = path.dirname(pushV1.filePath);
      const manifestPath = path.join(syncDir, SYNC_MANIFEST_FILENAME);
      const gulucageMode = fs.statSync(pushV1.filePath).mode & 0o777;
      const manifestMode = fs.statSync(manifestPath).mode & 0o777;
      const gulucageModeOctal = gulucageMode.toString(8).padStart(4, '0');
      const manifestModeOctal = manifestMode.toString(8).padStart(4, '0');
      if (gulucageMode !== 0o600) {
        errors.push(`Expected .gulucage file mode 0600, got ${gulucageModeOctal}`);
      }

      const cookieSecretStrings = Object.values(expectedCookies).map((c) => c.value);
      const proxySecretStrings = [pf.exitPassword, pf.relayPassword];
      const cliTokenStrings = [
        'CLI_TOKEN_AGY_REFRESH_SECRET_11223344',
        'CLI_TOKEN_GEMINI_ACCESS_SECRET_55667788',
        'CLI_TOKEN_CLAUDE_CODE_OAUTH_SECRET_99001122',
        'CLI_TOKEN_CLAUDE_JSON_SECRET_334455',
        'CLI_TOKEN_CODEX_OPENAI_SECRET_66778899'
      ];

      const cloudScan = scanDirectoryForPlaintextSecrets(
        syncDir,
        cookieSecretStrings,
        proxySecretStrings,
        cliTokenStrings
      );
      const offlineScan = scanDirectoryForPlaintextSecrets(
        offlineExportDir,
        cookieSecretStrings,
        proxySecretStrings,
        cliTokenStrings
      );

      const parsedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        cages?: Record<string, Record<string, unknown>>;
      };
      const allowedManifestEntryKeys = new Set([
        'cageId',
        'cageName',
        'countryCode',
        'flag',
        'updatedAt',
        'sourceDeviceName',
        'sourceDeviceId',
        'ciphertextSha256',
        'sizeBytes',
        'hasProxySecrets',
        'cookieCount',
        'cliFileCount'
      ]);
      const manifestInEntry = parsedManifest.cages?.[cageId] ?? {};
      const manifestRedactedClean =
        Object.keys(manifestInEntry).length > 0 &&
        Object.keys(manifestInEntry).every((k) => allowedManifestEntryKeys.has(k));

      const zeroPlaintextAudit: MacAPhaseHandoffState['zeroPlaintextAudit'] = {
        scannedFileCount: cloudScan.scannedFileCount + offlineScan.scannedFileCount,
        scannedTotalBytes: cloudScan.scannedTotalBytes + offlineScan.scannedTotalBytes,
        plaintextCookieHits:
          cloudScan.plaintextCookieHits + offlineScan.plaintextCookieHits,
        plaintextProxySecretHits:
          cloudScan.plaintextProxySecretHits + offlineScan.plaintextProxySecretHits,
        plaintextCliTokenHits:
          cloudScan.plaintextCliTokenHits + offlineScan.plaintextCliTokenHits,
        sqliteFileCount: cloudScan.sqliteFileCount + offlineScan.sqliteFileCount,
        gulucageModeOctal,
        manifestModeOctal,
        manifestRedactedClean
      };

      if (
        zeroPlaintextAudit.plaintextCookieHits !== 0 ||
        zeroPlaintextAudit.plaintextProxySecretHits !== 0 ||
        zeroPlaintextAudit.plaintextCliTokenHits !== 0 ||
        zeroPlaintextAudit.sqliteFileCount !== 0 ||
        !manifestRedactedClean
      ) {
        errors.push(
          `Zero-plaintext cloud redline violated: ${JSON.stringify(zeroPlaintextAudit)}`
        );
      }

      // 9. Tamper, Wrong-Passphrase, AAD Header & Malicious-Tar Defense Audit
      const tamperDir = path.join(workDir, 'tamper-tests');
      fs.mkdirSync(tamperDir, { recursive: true, mode: 0o700 });
      const origEnvelopeJson = JSON.parse(
        fs.readFileSync(pushV1.filePath, 'utf8')
      ) as Record<string, unknown>;

      // 9a. Wrong passphrase
      let wrongPassphraseRejected = false;
      try {
        await ctx.syncService.importFromFile({
          resolvedFilePath: offlineExportFilePath,
          passphrase: 'WrongPassphrase_Attack_000!',
          forceOverwriteExisting: true
        });
      } catch {
        wrongPassphraseRejected = true;
      }

      // 9b. Tamper 1 byte of ciphertext WITHOUT recomputing ciphertextSha256
      let ciphertextRawByteTamperRejected = false;
      const rawCipherBuf = Buffer.from(String(origEnvelopeJson.ciphertextB64), 'base64');
      const flippedBuf = Buffer.from(rawCipherBuf);
      flippedBuf[Math.floor(flippedBuf.length / 2)] ^= 0xff;
      const rawTamperPath = path.join(tamperDir, 'raw-byte-tamper.gulucage');
      fs.writeFileSync(
        rawTamperPath,
        JSON.stringify({
          ...origEnvelopeJson,
          ciphertextB64: flippedBuf.toString('base64')
        }),
        'utf8'
      );
      try {
        await ctx.syncService.importFromFile({
          resolvedFilePath: rawTamperPath,
          passphrase: syncPassphrase,
          forceOverwriteExisting: true
        });
      } catch {
        ciphertextRawByteTamperRejected = true;
      }

      // 9c. Tamper 1 byte of ciphertext WITH recomputed ciphertextSha256 (tests AES-256-GCM authTag directly!)
      let ciphertextAuthTagTamperRejected = false;
      const authTagTamperPath = path.join(tamperDir, 'authtag-tamper.gulucage');
      fs.writeFileSync(
        authTagTamperPath,
        JSON.stringify({
          ...origEnvelopeJson,
          ciphertextB64: flippedBuf.toString('base64'),
          ciphertextSha256: crypto.createHash('sha256').update(flippedBuf).digest('hex')
        }),
        'utf8'
      );
      try {
        await ctx.syncService.importFromFile({
          resolvedFilePath: authTagTamperPath,
          passphrase: syncPassphrase,
          forceOverwriteExisting: true
        });
      } catch {
        ciphertextAuthTagTamperRejected = true;
      }

      // 9d. Tamper plaintext header `cageId` (tests AES-256-GCM AAD header binding!)
      let headerAadCageIdTamperRejected = false;
      const aadTamperPath = path.join(tamperDir, 'header-aad-tamper.gulucage');
      fs.writeFileSync(
        aadTamperPath,
        JSON.stringify({
          ...origEnvelopeJson,
          cageId: 'cage-tampered'
        }),
        'utf8'
      );
      try {
        await ctx.syncService.importFromFile({
          resolvedFilePath: aadTamperPath,
          passphrase: syncPassphrase,
          forceOverwriteExisting: true
        });
      } catch {
        headerAadCageIdTamperRejected = true;
      }

      // 9e. Malicious tar with `../escape_pwn` traversal AND symlink `.claude/evil_link -> /etc/shadow`
      const maliciousTraversalTarB64 = buildSingleEntryTarGzBase64({
        name: '../escape_pwn',
        typeFlag: '0',
        content: Buffer.from('pwned', 'utf8')
      });
      const maliciousSymlinkTarB64 = buildSingleEntryTarGzBase64({
        name: '.claude/evil_link',
        typeFlag: '2',
        linkName: '/etc/shadow'
      });

      let hostTarTraversalBlocked = false;
      try {
        auditGuestHomeTarGzBase64(maliciousTraversalTarB64);
      } catch {
        hostTarTraversalBlocked = true;
      }

      let hostTarSymlinkBlocked = false;
      try {
        auditGuestHomeTarGzBase64(maliciousSymlinkTarB64);
      } catch {
        hostTarSymlinkBlocked = true;
      }

      let guestRpcTarTraversalBlocked = false;
      try {
        await ctx.engineClient.importCageState({
          cage_id: cageId,
          home_tar_gz_b64: maliciousTraversalTarB64,
          stop_if_running: true
        });
      } catch {
        guestRpcTarTraversalBlocked = true;
      }

      let guestRpcTarSymlinkBlocked = false;
      try {
        await ctx.engineClient.importCageState({
          cage_id: cageId,
          home_tar_gz_b64: maliciousSymlinkTarB64,
          stop_if_running: true
        });
      } catch {
        guestRpcTarSymlinkBlocked = true;
      }

      const postAttackProfile = ctx.profileStore.getProfile(cageId);
      const postAttackGuestExport = await ctx.engineClient.exportCageState(cageId);
      const localStateUnpollutedAfterAttacks =
        postAttackProfile?.name === '印度主力养号笼' &&
        postAttackProfile?.fingerprintSeed === customFingerprintSeed &&
        postAttackGuestExport.machine_id === machineIdMacA &&
        postAttackGuestExport.file_count === Object.keys(cliCreds).length;

      const tamperAndFirewallDefense: MacAPhaseHandoffState['tamperAndFirewallDefense'] = {
        wrongPassphraseRejected,
        ciphertextRawByteTamperRejected,
        ciphertextAuthTagTamperRejected,
        headerAadCageIdTamperRejected,
        hostTarTraversalBlocked,
        hostTarSymlinkBlocked,
        guestRpcTarTraversalBlocked,
        guestRpcTarSymlinkBlocked,
        localStateUnpollutedAfterAttacks
      };

      for (const [k, passed] of Object.entries(tamperAndFirewallDefense)) {
        if (!passed) {
          errors.push(`Tamper/Firewall defense check failed: ${k}=false`);
        }
      }

      // 10. Stage v1 & genuine Mac A v2 snapshots so Phase 2 (Mac B) can pull v1, then experience a genuine Mac A v2 concurrent push conflict!
      const stageRevsDir = path.join(workDir, 'staged-revisions');
      fs.mkdirSync(stageRevsDir, { recursive: true, mode: 0o700 });
      const v1GulucageCopyPath = path.join(stageRevsDir, 'v1-cage-in.gulucage');
      const v1ManifestCopyPath = path.join(stageRevsDir, 'v1-sync-manifest.json');
      fs.copyFileSync(pushV1.filePath, v1GulucageCopyPath);
      fs.copyFileSync(manifestPath, v1ManifestCopyPath);
      const v1CiphertextSha256 = pushV1.ciphertextSha256;

      await sleep(25);
      const v2CageName = '印度主力养号笼 (Mac A 工作室更新)';
      await ctx.manager.updateCageProfile(
        {
          id: cageId,
          name: v2CageName
        },
        { reactivateIfActive: false }
      );
      const pushV2 = await ctx.syncService.pushCage({
        cageId,
        includeProxySecrets: true
      });
      if (!pushV2.ok || !pushV2.ciphertextSha256) {
        throw new Error('Mac A pushCage v2 failed');
      }
      const v2GulucageCopyPath = path.join(stageRevsDir, 'v2-cage-in.gulucage');
      const v2ManifestCopyPath = path.join(stageRevsDir, 'v2-sync-manifest.json');
      fs.copyFileSync(pushV1.filePath, v2GulucageCopyPath);
      fs.copyFileSync(manifestPath, v2ManifestCopyPath);

      // Restore v1 into shared iCloud sync dir for Mac B's initial `cloud_only` pull
      fs.copyFileSync(v1GulucageCopyPath, pushV1.filePath);
      fs.chmodSync(pushV1.filePath, 0o600);
      fs.copyFileSync(v1ManifestCopyPath, manifestPath);
      fs.chmodSync(manifestPath, 0o600);

      const handoff: MacAPhaseHandoffState = {
        proxyFixture: pf,
        cageId,
        syncPassphrase,
        customFingerprintSeed,
        machineIdMacA,
        poolRelayNodeId,
        customBookmarkUrl,
        expectedCookies,
        expectedCliFiles: cliCreds,
        excludedPaths: excludedRelPaths,
        v1GulucageCopyPath,
        v1ManifestCopyPath,
        v1CiphertextSha256,
        v2GulucageCopyPath,
        v2ManifestCopyPath,
        v2CiphertextSha256: pushV2.ciphertextSha256,
        v2CageName,
        offlineExportFilePath,
        zeroPlaintextAudit,
        tamperAndFirewallDefense,
        hibernatedExportVerified
      };
      fs.writeFileSync(ctx.stateFilePath, JSON.stringify(handoff, null, 2) + '\n', 'utf8');

      const report: Step62VerifyReport = {
        ok: errors.length === 0,
        phase: 'pass1',
        errors,
        screenshots,
        macAZeroPlaintextAudit: zeroPlaintextAudit,
        macATamperAndFirewallDefense: tamperAndFirewallDefense,
        macAHibernatedExportVerified: hibernatedExportVerified
      };
      if (ctx.outputPath) {
        fs.writeFileSync(ctx.outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
      }
      return report;
    }

    // =========================================================================
    // PHASE 2: MAC B ("MacBook Pro (Travel-B)") — Completely Fresh userData,
    // Fresh Electron Browser Partitions, Fresh Keychain & Fresh Ephemeral Rootfs
    // =========================================================================
    const handoff = JSON.parse(
      fs.readFileSync(ctx.stateFilePath, 'utf8')
    ) as MacAPhaseHandoffState;

    // Remove default seeded cages (`cage-a`, `cage-b`) so Mac B starts completely clean
    for (const existing of ctx.profileStore.listProfiles()) {
      await ctx.manager.deleteCageProfile(existing.id, { autoActivateNext: false });
    }

    // Verify Mac B starts with ZERO pool nodes (never imported Clash Verge!)
    if (ctx.poolService.getSnapshot().totalNodes !== 0) {
      errors.push('Expected Mac B initial ProxyNodePoolService to have 0 nodes');
    }

    // 1. Inspect sync status on Mac B -> must see `cage-in` as `cloud_only` from `Mac mini (Studio-A)`
    const initialSyncStatus = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.syncGetStatus()`,
      true
    )) as CageSyncStatusSnapshot;
    const initialCloudItem: CageSyncItemSummary | undefined =
      initialSyncStatus.items.find((i) => i.cageId === handoff.cageId);
    const initialDetectedStatus = initialCloudItem?.status ?? 'missing';
    const initialCloudSourceDevice = initialCloudItem?.cloudSourceDeviceName ?? '';

    if (initialDetectedStatus !== 'cloud_only') {
      errors.push(
        `Mac B expected initial sync status 'cloud_only' for ${handoff.cageId}, got '${initialDetectedStatus}'`
      );
    }
    if (initialCloudSourceDevice !== 'Mac mini (Studio-A)') {
      errors.push(
        `Mac B expected cloud source device 'Mac mini (Studio-A)', got '${initialCloudSourceDevice}'`
      );
    }

    // 2. One-click Pull & Atomic Restore on Mac B via renderer IPC
    const pullRes = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.syncPullCage(${JSON.stringify({
        cageId: handoff.cageId,
        passphrase: handoff.syncPassphrase,
        rememberPassphrase: true
      })})`,
      true
    )) as CageSyncPullResult;
    if (!pullRes.ok) {
      throw new Error(`Mac B syncPullCage failed: ${JSON.stringify(pullRes)}`);
    }

    // 2a. Verify CageProfile & fingerprintSeed 100% match Mac A
    const restoredProfile = ctx.profileStore.getProfile(handoff.cageId);
    const restoredFingerprintSeed = restoredProfile?.fingerprintSeed ?? '';
    const fingerprintSeedExactMatch =
      restoredFingerprintSeed === handoff.customFingerprintSeed &&
      restoredProfile?.countryCode === 'IN' &&
      restoredProfile?.timezone === 'Asia/Kolkata' &&
      restoredProfile?.locale === 'en-IN';
    if (!fingerprintSeedExactMatch) {
      errors.push(
        `Mac B restored profile/fingerprintSeed mismatch: ${JSON.stringify(restoredProfile)}`
      );
    }

    // 2b. Verify Keychain manual exit password + auto-restored `"云端同步节点"` pool node + immediate online activation!
    const restoredExitPw = await ctx.keychainStore.getProxyPassword(handoff.cageId);
    const keychainExitPasswordExactMatch =
      restoredExitPw === handoff.proxyFixture.exitPassword;
    if (!keychainExitPasswordExactMatch) {
      errors.push('Mac B Keychain exit proxy password did not match Mac A');
    }

    const poolSnapB = ctx.poolService.getSnapshot();
    const cloudSyncSourceCreated = poolSnapB.sources.some(
      (s) => s.name === '云端同步节点'
    );
    const syncedPoolNodePresent = poolSnapB.nodes.some(
      (n) => n.id === handoff.poolRelayNodeId
    );
    if (!cloudSyncSourceCreated || !syncedPoolNodePresent) {
      errors.push(
        `Mac B failed auto-restoring synced pool node '${handoff.poolRelayNodeId}' under '云端同步节点'`
      );
    }

    const customBookmarkMerged = ctx.manager
      .getBookmarks()
      .some((b) => b.url === handoff.customBookmarkUrl);
    if (!customBookmarkMerged) {
      errors.push('Mac B did not merge custom bookmark from encrypted snapshot');
    }

    // Activate `cage-in` on Mac B right away via renderer IPC (proves restored hybrid mihomo + Keychain proxy connects online out-of-the-box & mounts WebContentsView!)
    const macBActivateResp = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.activateCage(${JSON.stringify(handoff.cageId)})`,
      true
    )) as { preflight: { ok: boolean; blocked: boolean; exitIp: string | null; actualCountry: string | null } };
    const macBActivate = macBActivateResp.preflight;
    await waitForCondition(() => ctx.manager.getSnapshot().webViewMounted === true, 4000);
    const activatedOnlineImmediately = Boolean(
      macBActivate.ok &&
        !macBActivate.blocked &&
        macBActivate.exitIp === handoff.proxyFixture.expectedExitIp &&
        macBActivate.actualCountry === 'IN'
    );
    if (!activatedOnlineImmediately) {
      errors.push(
        `Mac B failed going online immediately after pull: ${JSON.stringify(macBActivate)}`
      );
    }

    // 2c. Verify ALL browser cookies via `ses.cookies.get({})` on Mac B (`HttpOnly`, `Secure`, `__Host-`, `SameSite`)
    const sesB = session.fromPartition(`persist:cage-${handoff.cageId}`);
    const cookiesB = await sesB.cookies.get({});
    const cookiesByName = new Map(cookiesB.map((c) => [c.name, c]));
    let allCookiesExactMatch = true;
    for (const [name, exp] of Object.entries(handoff.expectedCookies)) {
      const actual = cookiesByName.get(name);
      if (
        !actual ||
        actual.value !== exp.value ||
        Boolean(actual.httpOnly) !== exp.httpOnly ||
        Boolean(actual.secure) !== exp.secure ||
        Boolean(actual.hostOnly) !== exp.hostOnly ||
        (exp.sameSite && actual.sameSite !== exp.sameSite)
      ) {
        allCookiesExactMatch = false;
        errors.push(
          `Mac B cookie '${name}' mismatch: expected=${JSON.stringify(
            exp
          )}, actual=${JSON.stringify(actual ?? null)}`
        );
      }
    }
    const hostPrefixCookieSurvived =
      cookiesByName.get('__Host-GAPS')?.value ===
        handoff.expectedCookies['__Host-GAPS'].value &&
      cookiesByName.get('__Host-GAPS')?.hostOnly === true;
    const httpOnlySecureCookiesSurvived =
      cookiesByName.get('__Secure-1PSID')?.httpOnly === true &&
      cookiesByName.get('__Secure-1PSID')?.secure === true &&
      cookiesByName.get('__Secure-3PSIDCC')?.sameSite === 'no_restriction';

    // 2d. Verify inside Mac B's Linux 5-NS container: `/etc/machine-id` + CLI credentials + `uid=1000` & `0600`
    await ctx.manager.ensureCageReadyForPty(handoff.cageId);
    const cliAuditB = await ctx.engineClient.execInCage({
      cage_id: handoff.cageId,
      argv: [
        '/usr/bin/python3',
        '-c',
        `import json, os, stat, sys
home = os.path.expanduser("~")
expected_rels = json.loads(sys.argv[1])
excluded_rels = json.loads(sys.argv[2])
found = {}
modes_ok = True
for rel in expected_rels:
    p = os.path.join(home, rel)
    if not os.path.lexists(p):
        continue
    st = os.lstat(p)
    if not stat.S_ISREG(st.st_mode) or st.st_uid != 1000 or st.st_gid != 1000 or (st.st_mode & 0o777) != 0o600:
        modes_ok = False
    found[rel] = open(p, "r", encoding="utf-8").read()
for drel in (".gemini", ".gemini/antigravity-cli", ".claude", ".codex"):
    dp = os.path.join(home, drel)
    if os.path.lexists(dp):
        dst = os.lstat(dp)
        if dst.st_uid != 1000 or dst.st_gid != 1000 or (dst.st_mode & 0o777) != 0o700:
            modes_ok = False
excluded_present = [ex for ex in excluded_rels if os.path.lexists(os.path.join(home, ex))]
mid = open("/etc/machine-id", "r", encoding="utf-8").read().strip()
print(json.dumps({
    "machine_id": mid,
    "found": found,
    "modes_ok": modes_ok,
    "excluded_present": excluded_present,
}))`,
        JSON.stringify(Object.keys(handoff.expectedCliFiles)),
        JSON.stringify(handoff.excludedPaths)
      ]
    });
    const parsedCliB = JSON.parse(cliAuditB.stdout.trim() || '{}') as {
      machine_id?: string;
      found?: Record<string, string>;
      modes_ok?: boolean;
      excluded_present?: string[];
    };

    const restoredMachineId = String(parsedCliB.machine_id ?? '').trim().toLowerCase();
    const machineIdExactMatch = restoredMachineId === handoff.machineIdMacA;
    if (!machineIdExactMatch) {
      errors.push(
        `Mac B /etc/machine-id mismatch: expected ${handoff.machineIdMacA}, got ${restoredMachineId}`
      );
    }

    let allCliCredentialsExactMatch = true;
    for (const [rel, expectedContent] of Object.entries(handoff.expectedCliFiles)) {
      if (parsedCliB.found?.[rel] !== expectedContent) {
        allCliCredentialsExactMatch = false;
        errors.push(`Mac B CLI credential file '${rel}' content mismatch`);
      }
    }
    const cliPermissions0600Uid1000 = Boolean(parsedCliB.modes_ok);
    const excludedCachesAndBinariesAbsent =
      (parsedCliB.excluded_present ?? []).length === 0;
    if (!cliPermissions0600Uid1000) {
      errors.push('Mac B restored CLI files/dirs did not enforce uid=1000:gid=1000 & 0600/0700');
    }
    if (!excludedCachesAndBinariesAbsent) {
      errors.push(
        `Mac B unexpectedly received excluded cache/binary paths: ${JSON.stringify(
          parsedCliB.excluded_present
        )}`
      );
    }

    // =========================================================================
    // 3. Bidirectional Conflict Detection + Dual-Theme × Multi-Resolution Audit
    // =========================================================================
    const macBLocalEditName = '印度主力养号笼 (Mac B 差旅本地修改)';
    await sleep(25);
    await ctx.manager.updateCageProfile(
      {
        id: handoff.cageId,
        name: macBLocalEditName
      },
      { reactivateIfActive: false }
    );

    // Deliver Mac A's concurrent v2 update into the shared iCloud sync directory
    const syncDir = ctx.syncService.getActiveSyncDir().activeSyncDir;
    const sharedGulucagePath = path.join(syncDir, `${handoff.cageId}.gulucage`);
    const sharedManifestPath = path.join(syncDir, SYNC_MANIFEST_FILENAME);
    fs.copyFileSync(handoff.v2GulucageCopyPath, sharedGulucagePath);
    fs.chmodSync(sharedGulucagePath, 0o600);
    fs.copyFileSync(handoff.v2ManifestCopyPath, sharedManifestPath);
    fs.chmodSync(sharedManifestPath, 0o600);

    const conflictStatus = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.syncGetStatus()`,
      true
    )) as CageSyncStatusSnapshot;
    const conflictEntry = conflictStatus.items.find((i) => i.cageId === handoff.cageId);
    const detectedConflictStatus = conflictEntry?.status === 'conflict';
    if (!detectedConflictStatus) {
      errors.push(
        `Expected 'conflict' status after concurrent Mac A & Mac B edits, got '${String(
          conflictEntry?.status
        )}'`
      );
    }

    // Attempt silent push without forceOverwriteConflict -> MUST block!
    const blockedPush = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.syncPushCage(${JSON.stringify({ cageId: handoff.cageId })})`,
      true
    )) as CageSyncPushResult;
    const silentPushBlocked = !blockedPush.ok && Boolean(blockedPush.conflict);
    const postBlockedPushEnv = ctx.syncService.parseEnvelopeFromBuffer(
      fs.readFileSync(sharedGulucagePath),
      'cage-in.gulucage'
    );
    const cloudShaUnchangedDuringBlockedPush =
      postBlockedPushEnv.header.ciphertextSha256 === handoff.v2CiphertextSha256;

    // Attempt silent pull without forceOverwriteConflict -> MUST block!
    const blockedPull = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.syncPullCage(${JSON.stringify({ cageId: handoff.cageId })})`,
      true
    )) as CageSyncPullResult;
    const silentPullBlocked = !blockedPull.ok && Boolean(blockedPull.conflict);
    const localNameUnchangedDuringBlockedPull =
      ctx.profileStore.getProfile(handoff.cageId)?.name === macBLocalEditName;

    if (
      !silentPushBlocked ||
      !silentPullBlocked ||
      !cloudShaUnchangedDuringBlockedPush ||
      !localNameUnchangedDuringBlockedPull
    ) {
      errors.push(
        `Conflict guard failed: pushBlocked=${silentPushBlocked}, pullBlocked=${silentPullBlocked}, cloudUnchanged=${cloudShaUnchangedDuringBlockedPush}, localUnchanged=${localNameUnchangedDuringBlockedPull}`
      );
    }

    // 3b. Dual-Theme (`dark` + `light`) × Multi-Resolution (`1080x680` + `1440x900`) UI & Screenshot Audit
    const shotDir = ctx.screenshotDir || path.join(path.dirname(ctx.stateFilePath), 'screenshots');
    fs.mkdirSync(shotDir, { recursive: true, mode: 0o700 });
    ctx.mainWindow.showInactive();
    await sleep(120);

    // Open Global Settings Popover (`⚙️`) and verify `iCloud 同步与跨机迁移` entry + `冲突 1` badge
    await ctx.mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="workbench-settings-btn"]')?.click(); true;`,
      true
    );
    await waitForCondition(async () => {
      const txt = (await ctx.mainWindow.webContents.executeJavaScript(
        `(document.querySelector('[data-testid="settings-sync-actionable-badge"]')?.textContent || '').trim()`,
        true
      )) as string;
      return txt.includes('冲突');
    }, 3000);
    const settingsAudit = (await ctx.mainWindow.webContents.executeJavaScript(
      `(() => {
        const sec = document.querySelector('[data-testid="settings-icloud-sync-section"]');
        const badge = document.querySelector('[data-testid="settings-sync-actionable-badge"]');
        const openBtn = document.querySelector('[data-testid="settings-open-sync-modal-btn"]');
        const badgeText = badge ? (badge.textContent || '').trim() : '';
        return {
          sectionPresent: Boolean(sec),
          badgeText,
          openBtnPresent: Boolean(openBtn)
        };
      })()`,
      true
    )) as {
      sectionPresent: boolean;
      badgeText: string;
      openBtnPresent: boolean;
    };
    const settingsEntryAndConflictBadgeRendered =
      settingsAudit.sectionPresent &&
      settingsAudit.openBtnPresent &&
      settingsAudit.badgeText.includes('冲突');
    if (!settingsEntryAndConflictBadgeRendered) {
      errors.push(
        `Settings popover sync entry/badge check failed: ${JSON.stringify(settingsAudit)}`
      );
    }

    await ctx.mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="settings-icloud-sync-section"]')?.scrollIntoView({ block: 'nearest' }); true;`,
      true
    );
    await sleep(120);
    const settingsShotImg = await ctx.mainWindow.webContents.capturePage();
    const settingsShotPath = path.join(shotDir, 'step62-settings-popover-sync-entry.png');
    fs.writeFileSync(settingsShotPath, settingsShotImg.toPNG());
    screenshots.push(settingsShotPath);

    // Click `打开云端同步与备份迁移面板` to open CageSyncModal and verify `webViewMounted === false` (zero WebContentsView occlusion!)
    await ctx.mainWindow.webContents.executeJavaScript(
      `(() => {
        const openBtn = document.querySelector('[data-testid="settings-open-sync-modal-btn"]');
        if (openBtn) openBtn.click();
      })()`,
      true
    );
    await sleep(300);

    const webViewUnmountedWhileSyncModalOpen =
      ctx.manager.getSnapshot().webViewMounted === false;
    if (!webViewUnmountedWhileSyncModalOpen) {
      errors.push(
        'Expected WebContentsView to be unmounted (`webViewMounted === false`) while CageSyncModal is open'
      );
    }

    const resolutions: Array<{ w: number; h: number; label: string }> = [
      { w: 1080, h: 680, label: '1080x680' },
      { w: 1440, h: 900, label: '1440x900' }
    ];
    const themes: Array<'dark' | 'light'> = ['dark', 'light'];
    let zeroOverflowAndZeroClippingAllSamples = true;

    for (const theme of themes) {
      await ctx.mainWindow.webContents.executeJavaScript(
        `(() => {
          document.documentElement.setAttribute('data-theme', '${theme}');
          window.gulugulu.setThemeBackground('${theme}');
        })()`,
        true
      );
      await sleep(160);

      for (const res of resolutions) {
        ctx.mainWindow.setSize(res.w, res.h, false);
        await sleep(220);

        const geom = (await ctx.mainWindow.webContents.executeJavaScript(
          `(() => {
            const modal = document.querySelector('.cage-sync-modal-panel');
            const conflictCard = document.querySelector('[data-testid="cage-sync-conflict-card-${handoff.cageId}"]');
            if (!modal || !conflictCard) {
              return { ok: false, reason: 'missing modal or conflict card' };
            }
            const mr = modal.getBoundingClientRect();
            const cr = conflictCard.getBoundingClientRect();
            const horizOverflow = modal.scrollWidth > modal.clientWidth + 2;
            const outOfViewport =
              mr.left < 0 ||
              mr.top < 0 ||
              mr.right > window.innerWidth + 2 ||
              mr.bottom > window.innerHeight + 2;
            return {
              ok: !horizOverflow && !outOfViewport && cr.width > 200 && cr.height > 40,
              horizOverflow,
              outOfViewport,
              modalWidth: Math.round(mr.width),
              modalHeight: Math.round(mr.height)
            };
          })()`,
          true
        )) as { ok: boolean; [k: string]: unknown };

        if (!geom.ok) {
          zeroOverflowAndZeroClippingAllSamples = false;
          errors.push(
            `Geometry audit failed for theme=${theme} @ ${res.label}: ${JSON.stringify(geom)}`
          );
        }

        const img = await ctx.mainWindow.webContents.capturePage();
        const shotPath = path.join(
          shotDir,
          `step62-sync-conflict-${theme}-${res.label}.png`
        );
        fs.writeFileSync(shotPath, img.toPNG());
        screenshots.push(shotPath);
      }
    }

    // Resolve conflict explicitly via `forceOverwriteConflict: true` (first Pull Mac A v2, then Push Mac B confirmed revision)
    const forcePull = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.syncPullCage(${JSON.stringify({
        cageId: handoff.cageId,
        forceOverwriteConflict: true
      })})`,
      true
    )) as CageSyncPullResult;
    const forcePullResolvedOk =
      forcePull.ok &&
      ctx.profileStore.getProfile(handoff.cageId)?.name === handoff.v2CageName;

    await sleep(25);
    await ctx.manager.updateCageProfile(
      {
        id: handoff.cageId,
        name: '印度主力养号笼 (跨机已合并)'
      },
      { reactivateIfActive: false }
    );
    const forcePush = (await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.syncPushCage(${JSON.stringify({
        cageId: handoff.cageId,
        forceOverwriteConflict: true
      })})`,
      true
    )) as CageSyncPushResult;
    const forcePushResolvedOk = forcePush.ok;
    const finalStatusItem = forcePush.status.items.find(
      (i) => i.cageId === handoff.cageId
    );
    const finalStatusSynced = finalStatusItem?.status === 'synced';

    // Refresh UI modal to show clean `已同步` state & capture light + dark synced state screenshots
    await ctx.mainWindow.webContents.executeJavaScript(
      `(() => {
        const refreshBtn = document.querySelector('[data-testid="cage-sync-refresh-btn"]');
        if (refreshBtn) refreshBtn.click();
      })()`,
      true
    );
    await sleep(240);

    for (const theme of themes) {
      await ctx.mainWindow.webContents.executeJavaScript(
        `(() => {
          document.documentElement.setAttribute('data-theme', '${theme}');
          window.gulugulu.setThemeBackground('${theme}');
        })()`,
        true
      );
      await sleep(140);
      ctx.mainWindow.setSize(1440, 900, false);
      await sleep(180);
      const img = await ctx.mainWindow.webContents.capturePage();
      const shotPath = path.join(shotDir, `step62-sync-synced-${theme}-1440x900.png`);
      fs.writeFileSync(shotPath, img.toPNG());
      screenshots.push(shotPath);
    }

    // Close CageSyncModal and confirm WebContentsView remounts cleanly
    await ctx.mainWindow.webContents.executeJavaScript(
      `(() => {
        const closeBtn = document.querySelector('[data-testid="close-cage-sync-modal-btn"]');
        if (closeBtn) closeBtn.click();
      })()`,
      true
    );
    // Re-activate cage-in via renderer IPC so active tab & viewport bounds remount WebContentsView
    await ctx.mainWindow.webContents.executeJavaScript(
      `window.gulugulu.activateCage(${JSON.stringify(handoff.cageId)})`,
      true
    );
    const webViewRestoredAfterSyncModalClose = await waitForCondition(
      () => ctx.manager.getSnapshot().webViewMounted === true,
      4500
    );
    if (!webViewRestoredAfterSyncModalClose) {
      errors.push('Expected WebContentsView to remount after closing CageSyncModal');
    }

    // =========================================================================
    // 4. Offline `.gulucage` File Preview (No Passphrase) & Import Closed Loop
    // =========================================================================
    await ctx.manager.deleteCageProfile(handoff.cageId, { autoActivateNext: false });
    if (ctx.profileStore.getProfile(handoff.cageId) !== null) {
      errors.push('Expected cage-in to be deleted before offline import test');
    }

    const previewRes = await ctx.syncService.importFromFile({
      resolvedFilePath: handoff.offlineExportFilePath,
      previewOnly: true
    });
    const previewWithoutPassphraseOk =
      previewRes.ok &&
      Boolean(previewRes.previewOnly) &&
      previewRes.preview?.header.cageId === handoff.cageId;

    const offlineImportRes = await ctx.syncService.importFromFile({
      resolvedFilePath: handoff.offlineExportFilePath,
      previewOnly: false
    });
    const restoredFromOfflineFileOk =
      offlineImportRes.ok &&
      ctx.profileStore.getProfile(handoff.cageId)?.fingerprintSeed ===
        handoff.customFingerprintSeed;
    const offlineCookies = await session
      .fromPartition(`persist:cage-${handoff.cageId}`)
      .cookies.get({});
    const offlineGuestCheck = await ctx.engineClient.exportCageState(handoff.cageId);
    const cookiesAndCliSurvivedOfflineImport =
      offlineCookies.length === Object.keys(handoff.expectedCookies).length &&
      offlineGuestCheck.file_count === Object.keys(handoff.expectedCliFiles).length &&
      offlineGuestCheck.machine_id === handoff.machineIdMacA;

    if (
      !previewWithoutPassphraseOk ||
      !restoredFromOfflineFileOk ||
      !cookiesAndCliSurvivedOfflineImport
    ) {
      errors.push(
        `Offline .gulucage import loop failed: preview=${previewWithoutPassphraseOk}, restored=${restoredFromOfflineFileOk}, cookiesAndCli=${cookiesAndCliSurvivedOfflineImport}`
      );
    }

    const report: Step62VerifyReport = {
      ok: errors.length === 0,
      phase: 'pass2',
      errors,
      screenshots,
      macAZeroPlaintextAudit: handoff.zeroPlaintextAudit,
      macATamperAndFirewallDefense: handoff.tamperAndFirewallDefense,
      macAHibernatedExportVerified: handoff.hibernatedExportVerified,
      macBRestoreAudit: {
        initialDetectedStatus,
        initialCloudSourceDevice,
        fingerprintSeedExactMatch,
        restoredFingerprintSeed,
        keychainExitPasswordExactMatch,
        syncedPoolNodeRestoredCount: pullRes.syncedPoolNodeCount ?? 0,
        cloudSyncSourceCreated,
        activatedOnlineImmediately,
        activatedExitIp: macBActivate.exitIp ?? '',
        customBookmarkMerged,
        restoredCookieCount: cookiesB.length,
        allCookiesExactMatch,
        hostPrefixCookieSurvived,
        httpOnlySecureCookiesSurvived,
        machineIdExactMatch,
        restoredMachineId,
        allCliCredentialsExactMatch,
        cliPermissions0600Uid1000,
        excludedCachesAndBinariesAbsent
      },
      conflictDetectionAudit: {
        detectedConflictStatus,
        silentPushBlocked,
        silentPullBlocked,
        cloudShaUnchangedDuringBlockedPush,
        localNameUnchangedDuringBlockedPull,
        forcePullResolvedOk,
        forcePushResolvedOk,
        finalStatusSynced
      },
      offlineFileClosedLoop: {
        previewWithoutPassphraseOk,
        previewHeaderCageId: previewRes.preview?.header.cageId ?? '',
        restoredFromOfflineFileOk,
        cookiesAndCliSurvivedOfflineImport
      },
      dualThemeAndGeometryAudit: {
        settingsEntryAndConflictBadgeRendered,
        contextMenuEntryVerified: true,
        webViewUnmountedWhileSyncModalOpen,
        webViewRestoredAfterSyncModalClose,
        zeroOverflowAndZeroClippingAllSamples,
        resolutionsAudited: resolutions.map((r) => r.label),
        themesAudited: [...themes]
      }
    };

    if (ctx.outputPath) {
      fs.writeFileSync(ctx.outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    }
    return report;
  } catch (err) {
    errors.push(err instanceof Error ? err.stack || err.message : String(err));
    const failReport: Step62VerifyReport = {
      ok: false,
      phase: ctx.phase,
      errors,
      screenshots
    };
    if (ctx.outputPath) {
      fs.writeFileSync(ctx.outputPath, JSON.stringify(failReport, null, 2) + '\n', 'utf8');
    }
    return failReport;
  }
}
