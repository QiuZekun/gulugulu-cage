import { BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_INSPECT_URL, type ViewportBounds } from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { EngineHostClient } from './engineHostClient';

export interface Step32RealtimeSyncMetrics {
  batchFiles: string[];
  batchCreateSyncMs: number;
  batchCreateTotalWithExecMs: number;
  batchCreateUnder300Ms: boolean;
  batchDeleteSyncMs: number;
  batchDeleteTotalWithExecMs: number;
  batchDeleteUnder300Ms: boolean;
  expandedSrcPreservedAfterBatch: boolean;
  expandedDocsPreservedAfterBatch: boolean;
}

export interface Step32CrudAndUiReport {
  noiseFilteredCleanly: boolean;
  foldersFirstNaturalSortVerified: boolean;
  inlineCreateDirVerified: boolean;
  inlineCreateFileVerified: boolean;
  fileSelectionLinkedToEditorSlot: boolean;
  inlineRenameUpdatedHostDomAndEditor: boolean;
  revealInFinderRecordedExactPath: boolean;
  revealedHostPath: string;
  inlineDeleteFileAndFolderVerified: boolean;
  splitWebViewGeometryAligned: boolean;
  maxWebViewCoordDeltaPx: number;
}

export interface Step32SecurityAndWatcherReport {
  crossCageListBlocked: boolean;
  crossCageCreateBlocked: boolean;
  crossCageRenameBlocked: boolean;
  crossCageDeleteBlocked: boolean;
  crossCageRevealBlocked: boolean;
  pathTraversalBlocked: boolean;
  absolutePathBlocked: boolean;
  nullByteBlocked: boolean;
  duplicateOverwriteBlocked: boolean;
  symlinkEscapeListBlocked: boolean;
  symlinkEscapeRevealBlocked: boolean;
  symlinkEscapeWriteBlocked: boolean;
  symlinkEscapeRenameBlocked: boolean;
  symlinkEscapeDeleteBlocked: boolean;
  externalVictimIntact: boolean;
  deleteMountRootBlocked: boolean;
  watcherActiveForCageA: boolean;
  watcherSwitchedCleanlyToCageB: boolean;
  watcherZeroAfterUnmountCageB: boolean;
  watcherZeroAfterUnmountCageA: boolean;
  watcherZeroAfterDispose: boolean;
}

export interface Step32VerificationReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  electronVersion: string;
  chromeVersion: string;
  realtimeSync: Step32RealtimeSyncMetrics;
  crudAndUi: Step32CrudAndUiReport;
  securityAndWatchers: Step32SecurityAndWatcherReport;
  errors: string[];
}

async function waitForCondition<T>(
  probe: () => Promise<T | null | false>,
  timeoutMs: number,
  intervalMs = 25
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await probe();
    if (res !== null && res !== false) {
      return res;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

async function settleFrames(mainWindow: BrowserWindow, waitMs = 60): Promise<void> {
  await new Promise((r) => setTimeout(r, waitMs));
  await mainWindow.webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
    true
  );
}

async function expectThrowsAsync(
  label: string,
  fn: () => Promise<unknown> | unknown,
  errors: string[]
): Promise<boolean> {
  try {
    await fn();
    errors.push(`Security assertion failed: expected '${label}' to be rejected, but it succeeded`);
    return false;
  } catch {
    return true;
  }
}

export async function runStep32Verification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  outputPath?: string;
}): Promise<Step32VerificationReport> {
  const { mainWindow, engineClient, manager, outputPath } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gulugulu-step32-'));
  const projADir = path.join(tempRoot, 'proj-a-step32');
  const projBDir = path.join(tempRoot, 'proj-b-step32');
  const externalEscapeDir = path.join(tempRoot, 'outside-sandbox-dir');

  fs.mkdirSync(path.join(projADir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(projADir, 'docs'), { recursive: true });
  // Seed noise directories & files that MUST be ignored by listDir & FSEvents
  fs.mkdirSync(path.join(projADir, '.git'), { recursive: true });
  fs.mkdirSync(path.join(projADir, 'node_modules', 'demo-pkg'), { recursive: true });
  fs.mkdirSync(path.join(projADir, '__pycache__'), { recursive: true });
  fs.mkdirSync(path.join(projADir, '.build'), { recursive: true });
  fs.writeFileSync(path.join(projADir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
  fs.writeFileSync(
    path.join(projADir, 'node_modules', 'demo-pkg', 'index.js'),
    'module.exports = {};\n',
    'utf8'
  );
  fs.writeFileSync(path.join(projADir, '.DS_Store'), 'noise', 'utf8');
  fs.writeFileSync(path.join(projADir, '__pycache__', 'mod.cpython-312.pyc'), 'pyc', 'utf8');
  fs.writeFileSync(path.join(projADir, '.build', 'out.bin'), 'bin', 'utf8');

  // Seed legitimate files for natural sort & tree tests
  fs.writeFileSync(path.join(projADir, 'README.md'), '# Step 3.2 Workspace A\n', 'utf8');
  fs.writeFileSync(path.join(projADir, 'item10.ts'), 'export const ten = 10;\n', 'utf8');
  fs.writeFileSync(path.join(projADir, 'item2.ts'), 'export const two = 2;\n', 'utf8');
  fs.writeFileSync(
    path.join(projADir, 'src', 'index.ts'),
    'export function boot() { return "gulugulu-step-3.2"; }\n',
    'utf8'
  );
  fs.writeFileSync(path.join(projADir, 'docs', 'guide.md'), '# Guide\n', 'utf8');

  // Seed Cage B isolated directory & external victim directory
  fs.mkdirSync(projBDir, { recursive: true });
  fs.writeFileSync(
    path.join(projBDir, 'secret-us.ts'),
    'export const US_SECRET = "cage-b-only";\n',
    'utf8'
  );
  fs.mkdirSync(externalEscapeDir, { recursive: true });
  const externalVictimFile = path.join(externalEscapeDir, 'external_victim.txt');
  fs.writeFileSync(externalVictimFile, 'DO_NOT_TOUCH_HOST_FILE\n', 'utf8');

  const batchFiles = ['a.ts', 'b.py', 'c.swift', 'src/d.json', 'src/e.md'];
  let batchCreateSyncMs = 9999;
  let batchCreateTotalWithExecMs = 9999;
  let batchCreateUnder300Ms = false;
  let batchDeleteSyncMs = 9999;
  let batchDeleteTotalWithExecMs = 9999;
  let batchDeleteUnder300Ms = false;
  let expandedSrcPreservedAfterBatch = false;
  let expandedDocsPreservedAfterBatch = false;

  let noiseFilteredCleanly = false;
  let foldersFirstNaturalSortVerified = false;
  let inlineCreateDirVerified = false;
  let inlineCreateFileVerified = false;
  let fileSelectionLinkedToEditorSlot = false;
  let inlineRenameUpdatedHostDomAndEditor = false;
  let revealInFinderRecordedExactPath = false;
  let revealedHostPath = '';
  let inlineDeleteFileAndFolderVerified = false;
  let splitWebViewGeometryAligned = false;
  let maxWebViewCoordDeltaPx = 9999;

  let crossCageListBlocked = false;
  let crossCageCreateBlocked = false;
  let crossCageRenameBlocked = false;
  let crossCageDeleteBlocked = false;
  let crossCageRevealBlocked = false;
  let pathTraversalBlocked = false;
  let absolutePathBlocked = false;
  let nullByteBlocked = false;
  let duplicateOverwriteBlocked = false;
  let symlinkEscapeListBlocked = false;
  let symlinkEscapeRevealBlocked = false;
  let symlinkEscapeWriteBlocked = false;
  let symlinkEscapeRenameBlocked = false;
  let symlinkEscapeDeleteBlocked = false;
  let externalVictimIntact = false;
  let deleteMountRootBlocked = false;
  let watcherActiveForCageA = false;
  let watcherSwitchedCleanlyToCageB = false;
  let watcherZeroAfterUnmountCageB = false;
  let watcherZeroAfterUnmountCageA = false;
  let watcherZeroAfterDispose = false;

  try {
    // 0. Clean slate profiles -> create Cage A (IN) & Cage B (US) with isolated workspace mounts
    for (const existing of [...manager.getCageOrder()]) {
      await manager.deleteCageProfile(existing, { autoActivateNext: false });
    }

    const startUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;
    const liveInProxy = (process.env.CAGE_IN_PROXY || process.env.CAGE_A_PROXY || '').trim();
    const liveUsProxy = (process.env.CAGE_US_PROXY || process.env.CAGE_B_PROXY || '').trim();

    const profileA = await manager.createCageProfile({
      id: 'cage-in-32',
      name: '🇮🇳 印度开发笼 A',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      startUrl,
      proxy: { proxyUrl: liveMode ? liveInProxy : 'mock://in' },
      workspaceMounts: [
        {
          name: 'proj-a-step32',
          hostPath: projADir,
          readOnly: false
        }
      ]
    });

    const profileB = await manager.createCageProfile({
      id: 'cage-us-32',
      name: '🇺🇸 美区开发笼 B',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      startUrl,
      proxy: { proxyUrl: liveMode ? liveUsProxy : 'mock://us' },
      workspaceMounts: [
        {
          name: 'proj-b-step32',
          hostPath: projBDir,
          readOnly: false
        }
      ]
    });

    const mountA = profileA.workspaceMounts[0];
    const mountB = profileB.workspaceMounts[0];
    if (!mountA || !mountB) {
      throw new Error('Expected workspace mounts on both Cage A and Cage B');
    }

    const [pfA, pfB] = await Promise.all([
      manager.activateCage('cage-in-32', startUrl),
      manager.activateCage('cage-us-32', startUrl)
    ]);
    if (!pfA.ok || pfA.blocked) {
      errors.push(`Cage A preflight failed: ${JSON.stringify(pfA)}`);
    }
    if (!pfB.ok || pfB.blocked) {
      errors.push(`Cage B preflight failed: ${JSON.stringify(pfB)}`);
    }

    manager.switchCage('cage-in-32');

    // Ensure Cage A's real 5-Namespace Linux container & VirtioFS `/workspace/proj-a-step32` bind mount are running
    await manager.ensureCageReadyForPty('cage-in-32');

    // Switch workbench layout to `split` mode (`[⚡️ 网页 + agy 分屏]`)
    manager.updateLayoutState(
      {
        layoutMode: 'split',
        fileTreeVisible: true,
        editorVisible: true
      },
      { notifyRendererMode: true, reason: 'ipc' }
    );
    await settleFrames(mainWindow, 120);

    // Check watcher count for active Cage A
    watcherActiveForCageA =
      manager.workspaceFileService.getActiveWatcherCount() === 1 &&
      manager.workspaceFileService.getActiveWatcherCountForCage('cage-in-32') === 1 &&
      manager.workspaceFileService.getActiveWatcherCountForCage('cage-us-32') === 0;
    if (!watcherActiveForCageA) {
      errors.push(
        `Unexpected initial watcher state for Cage A: ${JSON.stringify(
          manager.workspaceFileService.getWatcherDiagnostics()
        )}`
      );
    }

    // =========================================================================
    // 1. Noise Filtering, Folder-First Natural Sort & Subdirectory Expansion
    // =========================================================================
    const rootListing = manager.workspaceFileService.listDir({
      cageId: 'cage-in-32',
      mountId: mountA.id,
      relativePath: ''
    });
    const rootNames = rootListing.map((e) => e.name);
    const forbiddenNoise = ['.git', 'node_modules', '.DS_Store', '__pycache__', '.build'];
    noiseFilteredCleanly = forbiddenNoise.every((n) => !rootNames.includes(n));
    // Expected folder-first + natural sort: ['docs', 'src', 'item2.ts', 'item10.ts', 'README.md']
    const expectedOrder = ['docs', 'src', 'item2.ts', 'item10.ts', 'README.md'];
    foldersFirstNaturalSortVerified =
      JSON.stringify(rootNames) === JSON.stringify(expectedOrder);

    if (!noiseFilteredCleanly) {
      errors.push(`Noise entries leaked into listDir: ${JSON.stringify(rootNames)}`);
    }
    if (!foldersFirstNaturalSortVerified) {
      errors.push(
        `Folder-first natural sort mismatch: expected ${JSON.stringify(
          expectedOrder
        )}, got ${JSON.stringify(rootNames)}`
      );
    }

    // Wait for root nodes `src` and `docs` to appear in the File Tree DOM, then click both to expand!
    const rootDomReady = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(
          document.querySelector('[data-testid="filetree-node"][data-mount-name="proj-a-step32"][data-rel-path="src"]') &&
          document.querySelector('[data-testid="filetree-node"][data-mount-name="proj-a-step32"][data-rel-path="docs"]')
        )`,
        true
      )) as boolean;
    }, 5000);
    if (!rootDomReady) {
      throw new Error('Root file tree nodes (src, docs) did not render in split mode');
    }

    await mainWindow.webContents.executeJavaScript(
      `(() => {
        document.querySelector('[data-testid="filetree-node"][data-mount-name="proj-a-step32"][data-rel-path="src"]')?.click();
        document.querySelector('[data-testid="filetree-node"][data-mount-name="proj-a-step32"][data-rel-path="docs"]')?.click();
        return true;
      })()`,
      true
    );

    const subdirsExpandedReady = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(
          document.querySelector('[data-testid="filetree-node"][data-rel-path="src"][data-expanded="true"]') &&
          document.querySelector('[data-testid="filetree-node"][data-rel-path="src/index.ts"]') &&
          document.querySelector('[data-testid="filetree-node"][data-rel-path="docs"][data-expanded="true"]') &&
          document.querySelector('[data-testid="filetree-node"][data-rel-path="docs/guide.md"]')
        )`,
        true
      )) as boolean;
    }, 5000);
    if (!subdirsExpandedReady) {
      throw new Error('Subdirectories src and docs failed to expand and lazy-load children');
    }

    // Send a `.git` noise write inside Guest container and ensure it causes zero crash / zero noise node
    await engineClient.execInCage({
      cage_id: 'cage-in-32',
      cwd: '/workspace/proj-a-step32',
      argv: ['/bin/sh', '-c', 'echo "noise" > .git/COMMIT_EDITMSG']
    });
    await settleFrames(mainWindow, 90);

    // =========================================================================
    // 2. Real Guest Container -> VirtioFS -> macOS FSEvents -> DOM < 300ms Sync
    // =========================================================================
    // 2A. Batch CREATE 5 files inside Cage A's real Linux container (`/workspace/proj-a-step32`)
    const domCreateObserverPromise = mainWindow.webContents.executeJavaScript(
      `new Promise((resolve, reject) => {
        const targets = ${JSON.stringify(batchFiles)};
        const root = document.querySelector('[data-testid="filetree-mounts-list"]') || document.body;
        const hasAll = () =>
          targets.every((rel) =>
            Boolean(
              document.querySelector(
                '[data-testid="filetree-node"][data-mount-name="proj-a-step32"][data-rel-path="' + rel + '"]'
              )
            )
          );
        if (hasAll()) {
          resolve(Date.now());
          return;
        }
        const timer = setTimeout(() => {
          obs.disconnect();
          reject(new Error('Timed out waiting for 5 batch-created files in FileTree DOM'));
        }, 5000);
        const obs = new MutationObserver(() => {
          if (hasAll()) {
            clearTimeout(timer);
            obs.disconnect();
            resolve(Date.now());
          }
        });
        obs.observe(root, { childList: true, subtree: true, attributes: true });
      })`,
      true
    ) as Promise<number>;

    const beforeCreateExecEpochMs = Date.now();
    const createExecRes = await engineClient.execInCage({
      cage_id: 'cage-in-32',
      cwd: '/workspace/proj-a-step32',
      argv: [
        'python3',
        '-c',
        [
          'import pathlib',
          'files = {',
          '  "a.ts": "export const a = 1;\\n",',
          '  "b.py": "B = 2\\n",',
          '  "c.swift": "let c = 3\\n",',
          '  "src/d.json": "{\\"d\\": 4}\\n",',
          '  "src/e.md": "# E\\n"',
          '}',
          'for rel, body in files.items():',
          '    pathlib.Path(rel).write_text(body, encoding="utf-8")'
        ].join('\n')
      ]
    });
    const afterCreateDiskEpochMs = Date.now();

    if (!createExecRes.ok || createExecRes.exit_code !== 0) {
      throw new Error(
        `Guest batch file creation failed: ${JSON.stringify(createExecRes)}`
      );
    }

    const domAll5RenderedAtEpochMs = await domCreateObserverPromise;
    batchCreateSyncMs = Math.max(0, domAll5RenderedAtEpochMs - afterCreateDiskEpochMs);
    batchCreateTotalWithExecMs = Math.max(
      0,
      domAll5RenderedAtEpochMs - beforeCreateExecEpochMs
    );
    batchCreateUnder300Ms = batchCreateSyncMs < 300;
    if (!batchCreateUnder300Ms) {
      errors.push(
        `Batch create 5 files FSEvents->DOM latency ${batchCreateSyncMs}ms exceeded 300ms redline`
      );
    }

    // 2B. Batch DELETE the 5 files inside Cage A's real Linux container (`/workspace/proj-a-step32`)
    const domDeleteObserverPromise = mainWindow.webContents.executeJavaScript(
      `new Promise((resolve, reject) => {
        const targets = ${JSON.stringify(batchFiles)};
        const root = document.querySelector('[data-testid="filetree-mounts-list"]') || document.body;
        const allGone = () =>
          targets.every((rel) =>
            !document.querySelector(
              '[data-testid="filetree-node"][data-mount-name="proj-a-step32"][data-rel-path="' + rel + '"]'
            )
          );
        if (allGone()) {
          resolve(Date.now());
          return;
        }
        const timer = setTimeout(() => {
          obs.disconnect();
          reject(new Error('Timed out waiting for 5 batch-deleted files to disappear from FileTree DOM'));
        }, 5000);
        const obs = new MutationObserver(() => {
          if (allGone()) {
            clearTimeout(timer);
            obs.disconnect();
            resolve(Date.now());
          }
        });
        obs.observe(root, { childList: true, subtree: true, attributes: true });
      })`,
      true
    ) as Promise<number>;

    const beforeDeleteExecEpochMs = Date.now();
    const deleteExecRes = await engineClient.execInCage({
      cage_id: 'cage-in-32',
      cwd: '/workspace/proj-a-step32',
      argv: ['rm', '-f', 'a.ts', 'b.py', 'c.swift', 'src/d.json', 'src/e.md']
    });
    const afterDeleteDiskEpochMs = Date.now();

    if (!deleteExecRes.ok || deleteExecRes.exit_code !== 0) {
      throw new Error(
        `Guest batch file deletion failed: ${JSON.stringify(deleteExecRes)}`
      );
    }

    const domAll5RemovedAtEpochMs = await domDeleteObserverPromise;
    batchDeleteSyncMs = Math.max(0, domAll5RemovedAtEpochMs - afterDeleteDiskEpochMs);
    batchDeleteTotalWithExecMs = Math.max(
      0,
      domAll5RemovedAtEpochMs - beforeDeleteExecEpochMs
    );
    batchDeleteUnder300Ms = batchDeleteSyncMs < 300;
    if (!batchDeleteUnder300Ms) {
      errors.push(
        `Batch delete 5 files FSEvents->DOM latency ${batchDeleteSyncMs}ms exceeded 300ms redline`
      );
    }

    // 2C. Assert previously expanded subdirectories (`src` and `docs`) stayed expanded & never collapsed!
    await settleFrames(mainWindow, 50);
    const expansionAfterBatch = (await mainWindow.webContents.executeJavaScript(
      `(() => ({
        srcExpanded:
          document.querySelector('[data-testid="filetree-node"][data-rel-path="src"]')?.getAttribute('data-expanded') === 'true' &&
          Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="src/index.ts"]')),
        docsExpanded:
          document.querySelector('[data-testid="filetree-node"][data-rel-path="docs"]')?.getAttribute('data-expanded') === 'true' &&
          Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="docs/guide.md"]')),
        noGitLeaked: !document.querySelector('[data-testid="filetree-node"][data-rel-path=".git"]')
      }))()`,
      true
    )) as { srcExpanded: boolean; docsExpanded: boolean; noGitLeaked: boolean };

    expandedSrcPreservedAfterBatch = expansionAfterBatch.srcExpanded;
    expandedDocsPreservedAfterBatch = expansionAfterBatch.docsExpanded;
    if (!expandedSrcPreservedAfterBatch || !expandedDocsPreservedAfterBatch) {
      errors.push(
        `Expanded folders collapsed after FSEvents batch refresh: ${JSON.stringify(
          expansionAfterBatch
        )}`
      );
    }
    if (!expansionAfterBatch.noGitLeaked) {
      noiseFilteredCleanly = false;
      errors.push('.git noise node leaked into DOM after Guest writes');
    }

    // =========================================================================
    // 3. Complete UI CRUD + Finder Reveal + Editor Placeholder Linkage
    // =========================================================================
    const fillInlineInputAndSubmit = async (
      inputTestId: string,
      submitBtnTestId: string,
      textValue: string
    ) => {
      const ok = await waitForCondition(async () => {
        return (await mainWindow.webContents.executeJavaScript(
          `Boolean(document.querySelector('[data-testid="${inputTestId}"]'))`,
          true
        )) as boolean;
      }, 3000);
      if (!ok) {
        throw new Error(`Inline input '${inputTestId}' did not appear`);
      }

      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const input = document.querySelector('[data-testid="${inputTestId}"]');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (!input || !setter) throw new Error('Missing inline input or value setter');
          setter.call(input, ${JSON.stringify(textValue)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`,
        true
      );
      await settleFrames(mainWindow, 35);
      await mainWindow.webContents.executeJavaScript(
        `(() => {
          const btn = document.querySelector('[data-testid="${submitBtnTestId}"]');
          if (!btn) throw new Error('Missing submit button ${submitBtnTestId}');
          btn.click();
          return true;
        })()`,
        true
      );
    };

    // 3A. Inline Create Folder (`components`) from mount root quick button
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-root-new-dir-proj-a-step32"]')?.click(); true;`,
      true
    );
    await fillInlineInputAndSubmit(
      'filetree-inline-create-input',
      'filetree-inline-create-submit',
      'components'
    );

    const createdDirDom = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="filetree-node"][data-rel-path="components"]')?.getAttribute('data-expanded') === 'true'`,
        true
      )) as boolean;
    }, 4000);
    const hostComponentsPath = path.join(projADir, 'components');
    inlineCreateDirVerified =
      Boolean(createdDirDom) &&
      fs.existsSync(hostComponentsPath) &&
      fs.statSync(hostComponentsPath).isDirectory();
    if (!inlineCreateDirVerified) {
      errors.push('UI inline folder creation (components) failed');
    }

    // 3B. Inline Create File (`components/Widget.tsx`) via directory action button
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const dirRow = document.querySelector('[data-testid="filetree-node"][data-rel-path="components"]');
        const newFileBtn = dirRow?.querySelector('[data-testid="filetree-action-new-file"]');
        if (!newFileBtn) throw new Error('Missing new-file button on components row');
        newFileBtn.click();
        return true;
      })()`,
      true
    );
    await fillInlineInputAndSubmit(
      'filetree-inline-create-input',
      'filetree-inline-create-submit',
      'Widget.tsx'
    );

    const createdFileDom = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="components/Widget.tsx"]'))`,
        true
      )) as boolean;
    }, 4000);
    const hostWidgetPath = path.join(projADir, 'components', 'Widget.tsx');
    inlineCreateFileVerified =
      Boolean(createdFileDom) &&
      fs.existsSync(hostWidgetPath) &&
      fs.statSync(hostWidgetPath).isFile();
    if (!inlineCreateFileVerified) {
      errors.push('UI inline file creation (components/Widget.tsx) failed');
    }

    // 3C. Click `src/index.ts` and then `components/Widget.tsx`, verifying Editor Slot selection bridge
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="src/index.ts"]')?.click(); true;`,
      true
    );
    const editorBridgeCheck1 = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const nodeSel = document.querySelector('[data-testid="filetree-node"][data-rel-path="src/index.ts"]')?.getAttribute('data-selected') === 'true';
          const relTxt = document.querySelector('[data-testid="editor-selected-relative-path"]')?.textContent?.trim();
          const guestTxt = document.querySelector('[data-testid="editor-selected-guest-path"]')?.textContent?.trim();
          const metaTxt = document.querySelector('[data-testid="editor-selected-file-meta"]')?.textContent || '';
          return nodeSel && relTxt === 'src/index.ts' && guestTxt === '/workspace/proj-a-step32/src/index.ts' && metaTxt.includes('B')
            ? true
            : null;
        })()`,
        true
      )) as boolean | null;
    }, 3000);

    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-node"][data-rel-path="components/Widget.tsx"]')?.click(); true;`,
      true
    );
    const editorBridgeCheck2 = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `document.querySelector('[data-testid="editor-selected-relative-path"]')?.textContent?.trim() === 'components/Widget.tsx'`,
        true
      )) as boolean;
    }, 3000);

    fileSelectionLinkedToEditorSlot = Boolean(editorBridgeCheck1 && editorBridgeCheck2);
    if (!fileSelectionLinkedToEditorSlot) {
      errors.push('File selection -> Editor placeholder slot linkage check failed');
    }

    // 3D. Inline Rename (`components/Widget.tsx` -> `components/HeroWidget.tsx`)
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const fileRow = document.querySelector('[data-testid="filetree-node"][data-rel-path="components/Widget.tsx"]');
        const renameBtn = fileRow?.querySelector('[data-testid="filetree-action-rename"]');
        if (!renameBtn) throw new Error('Missing rename button on components/Widget.tsx');
        renameBtn.click();
        return true;
      })()`,
      true
    );
    await fillInlineInputAndSubmit(
      'filetree-inline-rename-input',
      'filetree-inline-rename-submit',
      'HeroWidget.tsx'
    );

    const renamedDomOk = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `(() => {
          const oldGone = !document.querySelector('[data-testid="filetree-node"][data-rel-path="components/Widget.tsx"]');
          const newPresent = Boolean(document.querySelector('[data-testid="filetree-node"][data-rel-path="components/HeroWidget.tsx"]'));
          const editorUpdated = document.querySelector('[data-testid="editor-selected-relative-path"]')?.textContent?.trim() === 'components/HeroWidget.tsx';
          return oldGone && newPresent && editorUpdated ? true : null;
        })()`,
        true
      )) as boolean | null;
    }, 4000);

    const hostHeroWidgetPath = path.join(projADir, 'components', 'HeroWidget.tsx');
    inlineRenameUpdatedHostDomAndEditor =
      Boolean(renamedDomOk) &&
      !fs.existsSync(hostWidgetPath) &&
      fs.existsSync(hostHeroWidgetPath);
    if (!inlineRenameUpdatedHostDomAndEditor) {
      errors.push('UI inline rename (Widget.tsx -> HeroWidget.tsx) failed');
    }

    // 3E. Reveal in Finder verification (intercepted safely in verifyMode, recording exact canonical host path)
    manager.workspaceFileService.clearInterceptedFinderReveals();
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="editor-selected-reveal-btn"]')?.click(); true;`,
      true
    );
    const expectedRealRevealPath = fs.realpathSync(hostHeroWidgetPath);
    const revealRecord = await waitForCondition(async () => {
      const records = manager.workspaceFileService.getInterceptedFinderReveals();
      return records.length > 0 ? records[records.length - 1] : null;
    }, 3000);

    if (revealRecord) {
      revealedHostPath = revealRecord.hostPath;
      revealInFinderRecordedExactPath =
        revealRecord.cageId === 'cage-in-32' &&
        revealRecord.mountId === mountA.id &&
        revealRecord.relativePath === 'components/HeroWidget.tsx' &&
        revealRecord.hostPath === expectedRealRevealPath;
    }
    if (!revealInFinderRecordedExactPath) {
      errors.push(
        `Reveal in Finder path mismatch: expected '${expectedRealRevealPath}', got '${JSON.stringify(
          revealRecord
        )}'`
      );
    }

    // 3F. Delete File (`components/HeroWidget.tsx`) & Delete Folder (`components`) via UI confirmation bar
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const row = document.querySelector('[data-testid="filetree-node"][data-rel-path="components/HeroWidget.tsx"]');
        const delBtn = row?.querySelector('[data-testid="filetree-action-delete"]');
        if (!delBtn) throw new Error('Missing delete button on HeroWidget.tsx');
        delBtn.click();
        return true;
      })()`,
      true
    );
    const confirmBarFileReady = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-delete-confirm-btn"]'))`,
        true
      )) as boolean;
    }, 3000);
    if (!confirmBarFileReady) {
      throw new Error('Delete confirmation bar did not appear for HeroWidget.tsx');
    }
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-delete-confirm-btn"]')?.click(); true;`,
      true
    );

    const fileDeletedOk = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `!document.querySelector('[data-testid="filetree-node"][data-rel-path="components/HeroWidget.tsx"]') &&
         !document.querySelector('[data-testid="editor-selected-file-card"]')`,
        true
      )) as boolean;
    }, 4000);

    // Delete `components` folder too
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const row = document.querySelector('[data-testid="filetree-node"][data-rel-path="components"]');
        const delBtn = row?.querySelector('[data-testid="filetree-action-delete"]');
        if (!delBtn) throw new Error('Missing delete button on components dir');
        delBtn.click();
        return true;
      })()`,
      true
    );
    await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="filetree-delete-confirm-btn"]'))`,
        true
      )) as boolean;
    }, 3000);
    await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="filetree-delete-confirm-btn"]')?.click(); true;`,
      true
    );
    const dirDeletedOk = await waitForCondition(async () => {
      return (await mainWindow.webContents.executeJavaScript(
        `!document.querySelector('[data-testid="filetree-node"][data-rel-path="components"]')`,
        true
      )) as boolean;
    }, 4000);

    inlineDeleteFileAndFolderVerified =
      Boolean(fileDeletedOk) &&
      Boolean(dirDeletedOk) &&
      !fs.existsSync(hostHeroWidgetPath) &&
      !fs.existsSync(hostComponentsPath);
    if (!inlineDeleteFileAndFolderVerified) {
      errors.push('UI inline delete file/folder verification failed');
    }

    // 3G. Verify right-hand WebContentsView stayed mounted and pixel-aligned (<= 2px) throughout!
    await settleFrames(mainWindow, 80);
    const vpRect = (await mainWindow.webContents.executeJavaScript(
      `(() => {
        const vp = document.querySelector('[data-testid="browser-viewport"]');
        const r = vp ? vp.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
        return {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height)
        };
      })()`,
      true
    )) as ViewportBounds;
    const mountedView = manager.getMountedView();
    if (mountedView && mainWindow.contentView.children.length === 1) {
      const nb = mountedView.getBounds();
      maxWebViewCoordDeltaPx = Math.max(
        Math.abs(Math.round(nb.x) - vpRect.x),
        Math.abs(Math.round(nb.y) - vpRect.y),
        Math.abs(Math.round(nb.width) - vpRect.width),
        Math.abs(Math.round(nb.height) - vpRect.height)
      );
      splitWebViewGeometryAligned = maxWebViewCoordDeltaPx <= 2 && nb.width >= 240;
    }
    if (!splitWebViewGeometryAligned) {
      errors.push(
        `Split-mode WebContentsView bounds misaligned (maxDelta=${maxWebViewCoordDeltaPx}px)`
      );
    }

    // =========================================================================
    // 4. Security & Resource Isolation Redlines
    // =========================================================================
    const svc = manager.workspaceFileService;

    // 4A. Cross-Cage Isolation: Cage A (`cage-in-32`) attempting to access Cage B (`cage-us-32`)'s mountB.id
    crossCageListBlocked = await expectThrowsAsync(
      'cross-cage listDir (Cage A -> Mount B)',
      () => svc.listDir({ cageId: 'cage-in-32', mountId: mountB.id, relativePath: '' }),
      errors
    );
    crossCageCreateBlocked = await expectThrowsAsync(
      'cross-cage createFile (Cage A -> Mount B)',
      () =>
        svc.createFile({
          cageId: 'cage-in-32',
          mountId: mountB.id,
          relativePath: 'intruder.ts'
        }),
      errors
    );
    crossCageRenameBlocked = await expectThrowsAsync(
      'cross-cage renameEntry (Cage A -> Mount B)',
      () =>
        svc.renameEntry({
          cageId: 'cage-in-32',
          mountId: mountB.id,
          relativePath: 'secret-us.ts',
          newName: 'hijacked.ts'
        }),
      errors
    );
    crossCageDeleteBlocked = await expectThrowsAsync(
      'cross-cage deleteEntry (Cage A -> Mount B)',
      () =>
        svc.deleteEntry({
          cageId: 'cage-in-32',
          mountId: mountB.id,
          relativePath: 'secret-us.ts'
        }),
      errors
    );
    crossCageRevealBlocked = await expectThrowsAsync(
      'cross-cage revealInFinder (Cage A -> Mount B)',
      () =>
        svc.revealInFinder({
          cageId: 'cage-in-32',
          mountId: mountB.id,
          relativePath: 'secret-us.ts'
        }),
      errors
    );

    if (
      fs.existsSync(path.join(projBDir, 'intruder.ts')) ||
      !fs.existsSync(path.join(projBDir, 'secret-us.ts'))
    ) {
      errors.push('Cross-cage filesystem integrity violated on Cage B host directory');
    }

    // 4B. Path Traversal, Absolute Path, Null Byte & Silent Overwrite Prevention
    const t1 = await expectThrowsAsync(
      'path traversal ../../.ssh/id_rsa on listDir',
      () =>
        svc.listDir({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: '../../.ssh/id_rsa'
        }),
      errors
    );
    const t2 = await expectThrowsAsync(
      'path traversal ../outside_pwn.txt on createFile',
      () =>
        svc.createFile({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: '../outside_pwn.txt'
        }),
      errors
    );
    const t3 = await expectThrowsAsync(
      'path traversal in rename newName (../evil.ts)',
      () =>
        svc.renameEntry({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'README.md',
          newName: '../evil.md'
        }),
      errors
    );
    pathTraversalBlocked = t1 && t2 && t3;

    absolutePathBlocked = await expectThrowsAsync(
      'absolute path /etc/hosts injection',
      () =>
        svc.createFile({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: '/etc/hosts'
        }),
      errors
    );

    nullByteBlocked = await expectThrowsAsync(
      'null byte injection',
      () =>
        svc.createFile({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'bad\0file.ts'
        }),
      errors
    );

    duplicateOverwriteBlocked = await expectThrowsAsync(
      'duplicate createFile silent overwrite prevention (README.md)',
      () =>
        svc.createFile({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'README.md'
        }),
      errors
    );

    // 4C. Symlink Escape Prevention (`/etc/hosts`, external temp dir, and dangling external symlink)
    const symHostsPath = path.join(projADir, 'escape_hosts_link');
    const symExtDirPath = path.join(projADir, 'escape_ext_dir_link');
    const symDanglingExtPath = path.join(projADir, 'escape_dangling_link');
    fs.symlinkSync('/etc/hosts', symHostsPath);
    fs.symlinkSync(externalEscapeDir, symExtDirPath);
    fs.symlinkSync(path.join(externalEscapeDir, 'dangling_escape.txt'), symDanglingExtPath);

    symlinkEscapeListBlocked = await expectThrowsAsync(
      'symlink escape listDir (escape_ext_dir_link)',
      () =>
        svc.listDir({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_ext_dir_link'
        }),
      errors
    );

    const sr1 = await expectThrowsAsync(
      'symlink escape revealInFinder (/etc/hosts)',
      () =>
        svc.revealInFinder({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_hosts_link'
        }),
      errors
    );
    const sr2 = await expectThrowsAsync(
      'symlink escape revealInFinder (external dir)',
      () =>
        svc.revealInFinder({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_ext_dir_link'
        }),
      errors
    );
    symlinkEscapeRevealBlocked = sr1 && sr2;

    const sw1 = await expectThrowsAsync(
      'symlink escape createFile inside external dir symlink',
      () =>
        svc.createFile({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_ext_dir_link/escaped_write.txt'
        }),
      errors
    );
    const sw2 = await expectThrowsAsync(
      'symlink escape createFile over dangling external symlink',
      () =>
        svc.createFile({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_dangling_link'
        }),
      errors
    );
    const sw3 = await expectThrowsAsync(
      'symlink escape createDir inside external dir symlink',
      () =>
        svc.createDir({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_ext_dir_link/escaped_subdir'
        }),
      errors
    );
    symlinkEscapeWriteBlocked =
      sw1 &&
      sw2 &&
      sw3 &&
      !fs.existsSync(path.join(externalEscapeDir, 'escaped_write.txt')) &&
      !fs.existsSync(path.join(externalEscapeDir, 'dangling_escape.txt')) &&
      !fs.existsSync(path.join(externalEscapeDir, 'escaped_subdir'));

    const srn1 = await expectThrowsAsync(
      'symlink escape renameEntry on /etc/hosts symlink',
      () =>
        svc.renameEntry({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_hosts_link',
          newName: 'renamed_hosts_link'
        }),
      errors
    );
    const srn2 = await expectThrowsAsync(
      'symlink escape renameEntry inside external dir symlink',
      () =>
        svc.renameEntry({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_ext_dir_link/external_victim.txt',
          newName: 'pwned_victim.txt'
        }),
      errors
    );
    symlinkEscapeRenameBlocked = srn1 && srn2;

    const sd1 = await expectThrowsAsync(
      'symlink escape deleteEntry (/etc/hosts symlink)',
      () =>
        svc.deleteEntry({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_hosts_link'
        }),
      errors
    );
    const sd2 = await expectThrowsAsync(
      'symlink escape deleteEntry (external dir symlink)',
      () =>
        svc.deleteEntry({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_ext_dir_link'
        }),
      errors
    );
    const sd3 = await expectThrowsAsync(
      'symlink escape deleteEntry (file through external dir symlink)',
      () =>
        svc.deleteEntry({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: 'escape_ext_dir_link/external_victim.txt'
        }),
      errors
    );
    symlinkEscapeDeleteBlocked = sd1 && sd2 && sd3;
    externalVictimIntact =
      fs.existsSync(externalVictimFile) &&
      fs.readFileSync(externalVictimFile, 'utf8') === 'DO_NOT_TOUCH_HOST_FILE\n';
    if (!externalVictimIntact) {
      errors.push('External victim file outside workspace root was modified or deleted!');
    }

    // 4D. Mount Root Deletion Protection
    const mr1 = await expectThrowsAsync(
      'delete mount root ("")',
      () =>
        svc.deleteEntry({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: ''
        }),
      errors
    );
    const mr2 = await expectThrowsAsync(
      'delete mount root (".")',
      () =>
        svc.deleteEntry({
          cageId: 'cage-in-32',
          mountId: mountA.id,
          relativePath: '.'
        }),
      errors
    );
    deleteMountRootBlocked = mr1 && mr2 && fs.existsSync(projADir);

    // 4E. FSEvents Watcher Lifecycle & Zero Leak Assertions (Cage Switch, Unmount & Dispose)
    manager.switchCage('cage-us-32');
    await settleFrames(mainWindow, 40);
    watcherSwitchedCleanlyToCageB =
      svc.getActiveWatcherCount() === 1 &&
      svc.getActiveWatcherCountForCage('cage-in-32') === 0 &&
      svc.getActiveWatcherCountForCage('cage-us-32') === 1;
    if (!watcherSwitchedCleanlyToCageB) {
      errors.push(
        `Watcher did not transfer cleanly on switchCage('cage-us-32'): ${JSON.stringify(
          svc.getWatcherDiagnostics()
        )}`
      );
    }

    await manager.removeCageWorkspaceMount('cage-us-32', mountB.id);
    await settleFrames(mainWindow, 35);
    watcherZeroAfterUnmountCageB =
      svc.getActiveWatcherCount() === 0 &&
      svc.getActiveWatcherCountForCage('cage-us-32') === 0;
    if (!watcherZeroAfterUnmountCageB) {
      errors.push(
        `Watcher count did not drop to 0 after unmounting Cage B workspace: count=${svc.getActiveWatcherCount()}`
      );
    }

    manager.switchCage('cage-in-32');
    await settleFrames(mainWindow, 35);
    const reacquiredCageA = svc.getActiveWatcherCount() === 1;
    await manager.removeCageWorkspaceMount('cage-in-32', mountA.id);
    await settleFrames(mainWindow, 35);
    watcherZeroAfterUnmountCageA =
      reacquiredCageA &&
      svc.getActiveWatcherCount() === 0 &&
      svc.getActiveWatcherCountForCage('cage-in-32') === 0;
    if (!watcherZeroAfterUnmountCageA) {
      errors.push(
        `Watcher count did not drop to 0 after unmounting Cage A workspace: count=${svc.getActiveWatcherCount()}`
      );
    }

    // Re-add one mount and test service dispose() drops activeWatcherCount -> 0
    await manager.addCageWorkspaceMount('cage-in-32', {
      name: 'proj-a-recheck',
      hostPath: projADir,
      readOnly: false
    });
    await settleFrames(mainWindow, 45);
    const activeBeforeDispose = svc.getActiveWatcherCount() === 1;
    svc.dispose();
    watcherZeroAfterDispose = activeBeforeDispose && svc.getActiveWatcherCount() === 0;
    if (!watcherZeroAfterDispose) {
      errors.push(
        `Watcher count did not drop to 0 on dispose(): before=${activeBeforeDispose}, after=${svc.getActiveWatcherCount()}`
      );
    }
  } finally {
    await manager.ptyManager.closeAllSessionsAsync().catch(() => {});
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failure
    }
  }

  const report: Step32VerificationReport = {
    ok: errors.length === 0,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    realtimeSync: {
      batchFiles,
      batchCreateSyncMs,
      batchCreateTotalWithExecMs,
      batchCreateUnder300Ms,
      batchDeleteSyncMs,
      batchDeleteTotalWithExecMs,
      batchDeleteUnder300Ms,
      expandedSrcPreservedAfterBatch,
      expandedDocsPreservedAfterBatch
    },
    crudAndUi: {
      noiseFilteredCleanly,
      foldersFirstNaturalSortVerified,
      inlineCreateDirVerified,
      inlineCreateFileVerified,
      fileSelectionLinkedToEditorSlot,
      inlineRenameUpdatedHostDomAndEditor,
      revealInFinderRecordedExactPath,
      revealedHostPath,
      inlineDeleteFileAndFolderVerified,
      splitWebViewGeometryAligned,
      maxWebViewCoordDeltaPx
    },
    securityAndWatchers: {
      crossCageListBlocked,
      crossCageCreateBlocked,
      crossCageRenameBlocked,
      crossCageDeleteBlocked,
      crossCageRevealBlocked,
      pathTraversalBlocked,
      absolutePathBlocked,
      nullByteBlocked,
      duplicateOverwriteBlocked,
      symlinkEscapeListBlocked,
      symlinkEscapeRevealBlocked,
      symlinkEscapeWriteBlocked,
      symlinkEscapeRenameBlocked,
      symlinkEscapeDeleteBlocked,
      externalVictimIntact,
      deleteMountRootBlocked,
      watcherActiveForCageA,
      watcherSwitchedCleanlyToCageB,
      watcherZeroAfterUnmountCageB,
      watcherZeroAfterUnmountCageA,
      watcherZeroAfterDispose
    },
    errors
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
