import { app, BrowserWindow, ipcMain, Menu } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CageId,
  CreateCageProfileInput,
  DraftProxyProbeInput,
  UpdateCageProfileInput,
  ViewportBounds
} from '../shared/types';
import { CageBrowserManager } from './cageBrowserManager';
import { CageProfileStore } from './cageProfileStore';
import { EngineHostClient } from './engineHostClient';
import { KeychainSecretStore } from './keychainSecretStore';
import { runStep13Verification } from './verifyStep13';
import { runStep14Verification } from './verifyStep14';

interface CliOptions {
  liveMode: boolean;
  verifyStep13: boolean;
  verifyStep14: boolean;
  verifyOutput?: string;
  repoRoot: string;
  customUserDataDir?: string;
  ephemeralUserDataDir?: string;
  isolatedKeychainPath?: string;
  ephemeralKeychainOwned: boolean;
  keychainServiceName: string;
}

function parseCliOptions(argv: string[]): CliOptions {
  let liveMode = false;
  let verifyStep13 = false;
  let verifyStep14 = false;
  let verifyOutput: string | undefined;
  let customUserDataDir: string | undefined;
  let explicitKeychainPath: string | undefined;
  let repoRoot = path.resolve(__dirname, '../../..');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--live') {
      liveMode = true;
    } else if (arg === '--verify-step-1.3') {
      verifyStep13 = true;
    } else if (arg === '--verify-step-1.4') {
      verifyStep14 = true;
    } else if (arg === '--verify-output' && i + 1 < argv.length) {
      verifyOutput = argv[++i];
    } else if (arg.startsWith('--verify-output=')) {
      verifyOutput = arg.slice('--verify-output='.length);
    } else if (arg === '--repo-root' && i + 1 < argv.length) {
      repoRoot = path.resolve(argv[++i]);
    } else if (arg.startsWith('--repo-root=')) {
      repoRoot = path.resolve(arg.slice('--repo-root='.length));
    } else if (arg === '--user-data-dir' && i + 1 < argv.length) {
      customUserDataDir = path.resolve(argv[++i]);
    } else if (arg.startsWith('--user-data-dir=')) {
      customUserDataDir = path.resolve(arg.slice('--user-data-dir='.length));
    } else if (arg === '--keychain-path' && i + 1 < argv.length) {
      explicitKeychainPath = path.resolve(argv[++i]);
    } else if (arg.startsWith('--keychain-path=')) {
      explicitKeychainPath = path.resolve(arg.slice('--keychain-path='.length));
    }
  }

  if (!explicitKeychainPath && process.env.GULUGULU_KEYCHAIN_PATH?.trim()) {
    explicitKeychainPath = path.resolve(process.env.GULUGULU_KEYCHAIN_PATH.trim());
  }

  const isVerifyMode = verifyStep13 || verifyStep14;
  const tag = crypto.randomBytes(4).toString('hex');

  let ephemeralUserDataDir: string | undefined;
  if (customUserDataDir) {
    fs.mkdirSync(customUserDataDir, { recursive: true, mode: 0o700 });
  } else if (isVerifyMode) {
    ephemeralUserDataDir = path.join(
      '/tmp',
      `gulugulu-verify-userdata-${process.pid}-${tag}`
    );
    fs.mkdirSync(ephemeralUserDataDir, { recursive: true, mode: 0o700 });
  }

  let isolatedKeychainPath = explicitKeychainPath;
  let ephemeralKeychainOwned = false;
  if (!isolatedKeychainPath && isVerifyMode) {
    isolatedKeychainPath = path.join(
      '/tmp',
      `gulugulu-kc-${process.pid}-${tag}`,
      'gulugulu-verify.keychain-db'
    );
    ephemeralKeychainOwned = true;
  }

  const keychainServiceName = isVerifyMode
    ? `com.gulugulu.cage.proxy.verify-${process.pid}-${tag}`
    : process.env.GULUGULU_KEYCHAIN_SERVICE?.trim() || 'com.gulugulu.cage.proxy';

  return {
    liveMode,
    verifyStep13,
    verifyStep14,
    verifyOutput,
    repoRoot,
    customUserDataDir,
    ephemeralUserDataDir,
    isolatedKeychainPath,
    ephemeralKeychainOwned,
    keychainServiceName
  };
}

const cliOptions = parseCliOptions(process.argv.slice(1));

// Isolate userData when --user-data-dir or --verify-step-1.3 / --verify-step-1.4 is specified.
const targetUserDataPath = cliOptions.customUserDataDir ?? cliOptions.ephemeralUserDataDir;
if (targetUserDataPath) {
  app.setPath('userData', targetUserDataPath);
}

// =============================================================================
// Global Anti-Leakage & Anti-Bot Chromium Switches (MUST run before whenReady)
// =============================================================================
// 1. Disable QUIC / UDP:443 bypass so all HTTP/3 attempts stay over TCP SOCKS5 tunnel.
app.commandLine.appendSwitch('disable-quic');
// 2. Lock WebRTC non-proxied UDP so STUN/ICE never probes host NIC / Wi-Fi local IPs.
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
// 3. Disable Chromium built-in AsyncDns & DnsOverHttps so 100% of DNS goes via remote SOCKS5 proxy.
app.commandLine.appendSwitch('disable-features', 'AsyncDns,DnsOverHttps');
// 4. Hide Blink AutomationControlled flag so accounts.google.com & gemini.google.com allow normal sign-in.
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');

let mainWindow: BrowserWindow | null = null;
let engineClient: EngineHostClient | null = null;
let keychainStore: KeychainSecretStore | null = null;
let profileStore: CageProfileStore | null = null;
let browserManager: CageBrowserManager | null = null;
let shuttingDown = false;

async function shutdownAllAndExit(exitCode = 0): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  try {
    browserManager?.dispose();
    browserManager = null;
  } catch {
    // Ignore view disposal errors on exit
  }

  if (engineClient) {
    try {
      await engineClient.stop();
    } catch {
      // Ignore engine host stop errors
    }
    engineClient = null;
  }

  if (keychainStore && cliOptions.ephemeralKeychainOwned) {
    try {
      await keychainStore.destroyIsolatedKeychain();
    } catch {
      // Ignore isolated keychain cleanup errors
    }
  }
  keychainStore = null;
  profileStore = null;

  // Note: Only auto-delete internally generated ephemeralUserDataDir; never delete an explicit --user-data-dir!
  if (cliOptions.ephemeralUserDataDir) {
    try {
      fs.rmSync(cliOptions.ephemeralUserDataDir, { recursive: true, force: true });
    } catch {
      // Ignore temp userData cleanup errors
    }
  }

  app.exit(exitCode);
}

function buildNativeMacMenu(manager: CageBrowserManager, win: BrowserWindow): void {
  const sendFocusAddressBar = () => {
    if (!win.isDestroyed()) {
      win.webContents.focus();
      win.webContents.send('workbench:focus-address-bar');
    }
  };

  const sendOpenFindBar = () => {
    if (!win.isDestroyed()) {
      win.webContents.focus();
      win.webContents.send('workbench:toggle-find-bar', true);
    }
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name || 'Gulugulu Cage',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          label: 'Quit Gulugulu Cage',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            void shutdownAllAndExit(0);
          }
        }
      ]
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'New Tab in Active Cage',
          accelerator: 'CmdOrCtrl+T',
          click: () => {
            const activeId = manager.getActiveCageId();
            if (activeId) {
              void manager.createTab(activeId, undefined, true).catch(() => {});
            }
          }
        },
        {
          label: 'Close Current Tab',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            void manager.closeTab();
          }
        },
        { type: 'separator' },
        {
          label: 'Switch to 1st Account Cage',
          accelerator: 'CmdOrCtrl+1',
          click: () => {
            manager.switchCageByIndex(0);
          }
        },
        {
          label: 'Switch to 2nd Account Cage',
          accelerator: 'CmdOrCtrl+2',
          click: () => {
            manager.switchCageByIndex(1);
          }
        },
        {
          label: 'Switch to 3rd Account Cage',
          accelerator: 'CmdOrCtrl+3',
          click: () => {
            manager.switchCageByIndex(2);
          }
        },
        {
          label: 'Switch to 4th Account Cage',
          accelerator: 'CmdOrCtrl+4',
          click: () => {
            manager.switchCageByIndex(3);
          }
        }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find in Page…',
          accelerator: 'CmdOrCtrl+F',
          click: () => {
            sendOpenFindBar();
          }
        }
      ]
    },
    {
      label: 'Navigate',
      submenu: [
        {
          label: 'Focus Address Bar',
          accelerator: 'CmdOrCtrl+L',
          click: () => {
            sendFocusAddressBar();
          }
        },
        {
          label: 'Reload Page',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            manager.reload(false);
          }
        },
        {
          label: 'Hard Reload Page',
          accelerator: 'Shift+CmdOrCtrl+R',
          click: () => {
            manager.reload(true);
          }
        },
        { type: 'separator' },
        {
          label: 'Back',
          accelerator: 'CmdOrCtrl+[',
          click: () => {
            manager.goBack();
          }
        },
        {
          label: 'Forward',
          accelerator: 'CmdOrCtrl+]',
          click: () => {
            manager.goForward();
          }
        }
      ]
    },
    {
      label: 'Developer',
      submenu: [
        {
          label: 'Inspect Active Cage Tab',
          accelerator: 'Alt+CmdOrCtrl+I',
          click: () => {
            const activeTab = manager.getActiveTab();
            if (activeTab && !activeTab.view.webContents.isDestroyed()) {
              activeTab.view.webContents.toggleDevTools();
            }
          }
        },
        {
          label: 'Inspect Workbench Shell',
          accelerator: 'Shift+Alt+CmdOrCtrl+I',
          click: () => {
            if (!win.isDestroyed()) {
              win.webContents.toggleDevTools();
            }
          }
        }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpcHandlers(manager: CageBrowserManager): void {
  ipcMain.handle('workbench:get-state', () => manager.getSnapshot());

  ipcMain.handle('workbench:switch-cage', async (_event, cageId: CageId) => {
    const elapsedMs = await manager.switchCageAndActivateIfIdle(cageId);
    return {
      state: manager.getSnapshot(),
      elapsedMs
    };
  });

  ipcMain.handle(
    'workbench:activate-cage',
    async (_event, payload: { cageId: CageId; targetUrl?: string }) => {
      const preflight = await manager.activateCage(payload.cageId, payload.targetUrl);
      return {
        preflight,
        state: manager.getSnapshot()
      };
    }
  );

  ipcMain.handle('workbench:retry-preflight', async (_event, payload: { cageId: CageId }) => {
    const preflight = await manager.activateCage(payload.cageId);
    return {
      preflight,
      state: manager.getSnapshot()
    };
  });

  ipcMain.handle(
    'workbench:create-tab',
    async (_event, payload: { url?: string; cageId?: CageId }) => {
      await manager.createTab(payload?.cageId ?? manager.getActiveCageId(), payload?.url, true);
      return manager.getSnapshot();
    }
  );

  ipcMain.handle(
    'workbench:switch-tab',
    (_event, payload: { tabId: string; cageId?: CageId }) => {
      manager.switchTab(payload.tabId, payload.cageId ?? manager.getActiveCageId());
      return manager.getSnapshot();
    }
  );

  ipcMain.handle(
    'workbench:close-tab',
    async (_event, payload: { tabId?: string; cageId?: CageId }) => {
      await manager.closeTab(payload?.tabId, payload?.cageId ?? manager.getActiveCageId());
      return manager.getSnapshot();
    }
  );

  ipcMain.handle('workbench:navigate', async (_event, url: string) => {
    await manager.navigateActiveTab(url);
    return manager.getSnapshot();
  });

  ipcMain.handle('workbench:go-back', () => {
    manager.goBack();
    return manager.getSnapshot();
  });

  ipcMain.handle('workbench:go-forward', () => {
    manager.goForward();
    return manager.getSnapshot();
  });

  ipcMain.handle('workbench:reload', () => {
    manager.reload(false);
    return manager.getSnapshot();
  });

  ipcMain.handle(
    'workbench:set-kill-switch',
    async (_event, payload: { cageId: CageId; engaged: boolean }) => {
      await manager.setKillSwitch(payload.cageId, payload.engaged);
      return manager.getSnapshot();
    }
  );

  ipcMain.handle('workbench:set-viewport-bounds', (_event, bounds: ViewportBounds) => {
    manager.setViewportBounds(bounds);
  });

  ipcMain.handle('workbench:set-modal-open', (_event, open: boolean) => {
    manager.setModalOverlayOpen(Boolean(open));
  });

  ipcMain.handle(
    'workbench:find-in-page',
    (_event, payload: { query: string; forward?: boolean; findNext?: boolean }) => {
      manager.findInPage(payload.query, payload.forward ?? true, payload.findNext ?? false);
    }
  );

  ipcMain.handle('workbench:close-find-in-page', () => {
    manager.closeFindInPage();
  });

  // ===========================================================================
  // Step 1.4: CageProfile CRUD, Presets & Draft Proxy Preflight IPCs
  // ===========================================================================
  ipcMain.handle('profiles:presets', () => manager.profileStore.getRegionPresets());

  ipcMain.handle('profiles:list', () => manager.profileStore.listProfiles());

  ipcMain.handle('profiles:create', async (_event, input: CreateCageProfileInput) => {
    return manager.createCageProfile(input);
  });

  ipcMain.handle('profiles:update', async (_event, input: UpdateCageProfileInput) => {
    return manager.updateCageProfile(input, { reactivateIfActive: true });
  });

  ipcMain.handle('profiles:delete', async (_event, cageId: CageId) => {
    const ok = await manager.deleteCageProfile(cageId);
    return { deletedId: cageId, ok };
  });

  ipcMain.handle('profiles:test-proxy', async (_event, input: DraftProxyProbeInput) => {
    return manager.testDraftProxyPreflight(input);
  });
}

async function bootstrap(): Promise<void> {
  if (cliOptions.liveMode) {
    if (!process.env.CAGE_A_PROXY?.trim() || !process.env.CAGE_B_PROXY?.trim()) {
      throw new Error(
        '--live mode requires both CAGE_A_PROXY and CAGE_B_PROXY environment variables to be set.'
      );
    }
  }

  const resolvedUserDataDir = app.getPath('userData');
  keychainStore = new KeychainSecretStore({
    serviceName: cliOptions.keychainServiceName,
    isolatedKeychainPath: cliOptions.isolatedKeychainPath
  });
  profileStore = new CageProfileStore({
    userDataDir: resolvedUserDataDir,
    keychainStore
  });
  await profileStore.initialize({ liveMode: cliOptions.liveMode });

  const engineHostBinary = path.join(
    cliOptions.repoRoot,
    '.build',
    'release',
    'gulugulu-engine-host'
  );
  const engineDir = path.join(cliOptions.repoRoot, '.build', 'engine');

  engineClient = new EngineHostClient({
    binaryPath: engineHostBinary,
    engineDir,
    liveMode: cliOptions.liveMode
  });
  await engineClient.start();

  const isVerifyMode = cliOptions.verifyStep13 || cliOptions.verifyStep14;
  const preloadPath = path.join(__dirname, '..', 'preload', 'index.cjs');
  const rendererHtmlPath = path.join(__dirname, '..', 'renderer', 'index.html');

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: !isVerifyMode,
    backgroundColor: '#090d14',
    title: 'Gulugulu Cage — 120fps Region-Locked Browser Workbench',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  browserManager = new CageBrowserManager({
    mainWindow,
    engineClient,
    profileStore,
    liveMode: cliOptions.liveMode,
    onStateChanged: (snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('workbench:state-changed', snapshot);
      }
    }
  });

  registerIpcHandlers(browserManager);
  buildNativeMacMenu(browserManager, mainWindow);

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (!isVerifyMode) {
      void shutdownAllAndExit(0);
    }
  });

  await mainWindow.loadFile(rendererHtmlPath);

  if (cliOptions.verifyStep14) {
    await mainWindow.webContents.executeJavaScript(
      `window.__guluVerifyHeartbeat = setInterval(() => { window.gulugulu.getInitialState().catch(() => {}); }, 25); true;`,
      true
    );
    const report = await runStep14Verification({
      mainWindow,
      engineClient,
      manager: browserManager,
      profileStore,
      keychainStore,
      userDataDir: resolvedUserDataDir,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-1.4] PASS (mode=${report.mode}, scannedFiles=${report.crudAndKeychain.scannedFileCount}, plaintextLeaks=${report.crudAndKeychain.plaintextOccurrencesInUserData}, mismatchTargetReqs=${report.countryMismatchBreaker.targetBusinessRequestsDelta})`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-1.4] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
    return;
  }

  const initialUrl = cliOptions.verifyStep13
    ? cliOptions.liveMode
      ? 'https://policies.google.com/terms'
      : 'http://whoami.cage.test/inspect'
    : undefined;
  await browserManager.initializeAllCages(initialUrl);

  if (cliOptions.verifyStep13) {
    const report = await runStep13Verification({
      mainWindow,
      engineClient,
      manager: browserManager,
      outputPath: cliOptions.verifyOutput
    });

    if (report.ok) {
      console.log(
        `[verify-step-1.3] PASS (mode=${report.mode}, arch=${report.arch}, Chrome/${report.chromeVersion}, switch P99=${report.switchLatencyMs.p99.toFixed(3)}ms)`
      );
      await shutdownAllAndExit(0);
    } else {
      console.error('[verify-step-1.3] FAIL:');
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
      await shutdownAllAndExit(1);
    }
  }
}

app.on('before-quit', (event) => {
  if (!shuttingDown) {
    event.preventDefault();
    void shutdownAllAndExit(0);
  }
});

app.on('window-all-closed', () => {
  void shutdownAllAndExit(0);
});

process.on('SIGINT', () => {
  void shutdownAllAndExit(0);
});

process.on('SIGTERM', () => {
  void shutdownAllAndExit(0);
});

void app
  .whenReady()
  .then(bootstrap)
  .catch(async (err: unknown) => {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    console.error(`[gulugulu-desktop] Fatal startup error:\n${msg}`);
    await shutdownAllAndExit(1);
  });
