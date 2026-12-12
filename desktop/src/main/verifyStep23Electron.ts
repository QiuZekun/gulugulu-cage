import type { BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_INSPECT_URL, type CageProfileDTO } from '../shared/types';
import type { CageBrowserManager } from './cageBrowserManager';
import type { CageProfileStore } from './cageProfileStore';
import type { EngineHostClient } from './engineHostClient';

export interface Step23ElectronWorkspaceReport {
  ok: boolean;
  mode: 'live' | 'mock';
  timestamp: string;
  persistedMounts: {
    cageInMountsInDiskJson: number;
    cageUsMountsInDiskJson: number;
    canonicalHostPathAlpha: string;
    canonicalHostPathBeta: string;
  };
  guestIsolationAndSync: {
    inVisibleWorkspaces: string[];
    usVisibleWorkspaces: string[];
    guestReadHostFile: boolean;
    hostSawGuestCreatedFile: boolean;
    crossCageInvisible: boolean;
  };
  guardrailsAndHotUnmount: {
    blockedHomeMount: boolean;
    blockedSshMount: boolean;
    inVisibleAfterUnmount: string[];
    usStillIntactAfterInUnmount: boolean;
  };
  uiModalRendered: {
    workspaceSectionFound: boolean;
    renderedRowForBeta: boolean;
  };
  errors: string[];
}

export async function runStep23ElectronVerification(params: {
  mainWindow: BrowserWindow;
  engineClient: EngineHostClient;
  manager: CageBrowserManager;
  profileStore: CageProfileStore;
  outputPath?: string;
}): Promise<Step23ElectronWorkspaceReport> {
  const { mainWindow, engineClient, manager, profileStore, outputPath } = params;
  const errors: string[] = [];
  const liveMode = manager.liveMode;

  const tempWorkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gulugulu-23-electron-'));
  const projAlphaDir = path.join(tempWorkRoot, 'proj-alpha-ui');
  const projBetaDir = path.join(tempWorkRoot, 'proj-beta-ui');
  fs.mkdirSync(projAlphaDir, { recursive: true });
  fs.mkdirSync(projBetaDir, { recursive: true });
  fs.writeFileSync(
    path.join(projAlphaDir, 'README.md'),
    '# Proj Alpha (Electron CageProfile Store)\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projBetaDir, 'README.md'),
    '# Proj Beta (Electron CageProfile Store)\n',
    'utf8'
  );

  let canonicalAlpha = fs.realpathSync(projAlphaDir);
  let canonicalBeta = fs.realpathSync(projBetaDir);
  let cageInMountsInDiskJson = 0;
  let cageUsMountsInDiskJson = 0;
  let inVisibleWorkspaces: string[] = [];
  let usVisibleWorkspaces: string[] = [];
  let guestReadHostFile = false;
  let hostSawGuestCreatedFile = false;
  let crossCageInvisible = false;
  let blockedHomeMount = false;
  let blockedSshMount = false;
  let inVisibleAfterUnmount: string[] = [];
  let usStillIntactAfterInUnmount = false;
  let workspaceSectionFound = false;
  let renderedRowForBeta = false;

  try {
    for (const existing of [...manager.getCageOrder()]) {
      await manager.deleteCageProfile(existing, { autoActivateNext: false });
    }

    const targetUrl = liveMode ? 'https://policies.google.com/terms' : MOCK_INSPECT_URL;

    await manager.createCageProfile({
      id: 'cage-in-1',
      name: '印度开发笼',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      locale: 'en-IN',
      startUrl: targetUrl,
      proxy: {
        proxyUrl: liveMode
          ? (process.env.CAGE_IN_PROXY || process.env.CAGE_A_PROXY || '').trim()
          : 'mock://in'
      }
    });

    // Test pre-registered workspaceMounts at profile creation on cage-us-1
    await manager.createCageProfile({
      id: 'cage-us-1',
      name: '美区开发笼',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      locale: 'en-US',
      startUrl: targetUrl,
      proxy: {
        proxyUrl: liveMode
          ? (process.env.CAGE_US_PROXY || process.env.CAGE_B_PROXY || '').trim()
          : 'mock://us'
      },
      workspaceMounts: [
        {
          name: 'proj-beta-ui',
          hostPath: projBetaDir,
          readOnly: false
        }
      ]
    });

    await Promise.all([
      manager.activateCage('cage-in-1', targetUrl),
      manager.activateCage('cage-us-1', targetUrl)
    ]);

    // Start both 5-NS containers
    await manager.startCageContainer('cage-in-1');
    await manager.startCageContainer('cage-us-1');

    // Dynamically hot-add proj-alpha-ui to running cage-in-1 via Renderer preload IPC!
    const updatedInProfile = (await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.addWorkspaceMount('cage-in-1', ${JSON.stringify({
        name: 'proj-alpha-ui',
        hostPath: projAlphaDir,
        readOnly: false
      })})`,
      true
    )) as CageProfileDTO;

    if (
      updatedInProfile.workspaceMounts.length !== 1 ||
      updatedInProfile.workspaceMounts[0].hostPath !== canonicalAlpha
    ) {
      errors.push(
        `Unexpected updatedInProfile.workspaceMounts: ${JSON.stringify(updatedInProfile.workspaceMounts)}`
      );
    }

    // Verify profiles.json on disk persisted workspaceMounts for both cages
    const diskJson = JSON.parse(fs.readFileSync(profileStore.profilesFilePath, 'utf8')) as {
      profiles: Array<{ id: string; workspaceMounts?: Array<{ name: string; hostPath: string }> }>;
    };
    const diskIn = diskJson.profiles.find((p) => p.id === 'cage-in-1');
    const diskUs = diskJson.profiles.find((p) => p.id === 'cage-us-1');
    cageInMountsInDiskJson = diskIn?.workspaceMounts?.length ?? 0;
    cageUsMountsInDiskJson = diskUs?.workspaceMounts?.length ?? 0;
    if (cageInMountsInDiskJson !== 1 || cageUsMountsInDiskJson !== 1) {
      errors.push(
        `profiles.json did not persist workspaceMounts: IN=${cageInMountsInDiskJson}, US=${cageUsMountsInDiskJson}`
      );
    }

    // Verify inside running 5-NS containers as uid=1000 (`cage`)
    const inAudit = await engineClient.execInCage({
      cage_id: 'cage-in-1',
      argv: [
        'python3',
        '-c',
        [
          'import json, os',
          'entries = sorted(os.listdir("/workspace"))',
          'readme = open("/workspace/proj-alpha-ui/README.md", "r", encoding="utf-8").read().strip()',
          'with open("/workspace/proj-alpha-ui/from_electron_ipc.ts", "w", encoding="utf-8") as f:',
          '    f.write("export const ipcOk = true;\\n")',
          'print(json.dumps({"entries": entries, "readme": readme, "beta_exists": os.path.exists("/workspace/proj-beta-ui")}))'
        ].join('\n')
      ]
    });
    const usAudit = await engineClient.execInCage({
      cage_id: 'cage-us-1',
      argv: [
        'python3',
        '-c',
        'import json, os; print(json.dumps({"entries": sorted(os.listdir("/workspace")), "alpha_exists": os.path.exists("/workspace/proj-alpha-ui")}))'
      ]
    });

    if (inAudit.exit_code !== 0 || usAudit.exit_code !== 0) {
      errors.push(
        `Container workspace audit failed: IN=${JSON.stringify(inAudit)}, US=${JSON.stringify(usAudit)}`
      );
    } else {
      const inParsed = JSON.parse(inAudit.stdout.trim()) as {
        entries: string[];
        readme: string;
        beta_exists: boolean;
      };
      const usParsed = JSON.parse(usAudit.stdout.trim()) as {
        entries: string[];
        alpha_exists: boolean;
      };
      inVisibleWorkspaces = inParsed.entries;
      usVisibleWorkspaces = usParsed.entries;
      guestReadHostFile = inParsed.readme.includes('Proj Alpha');
      hostSawGuestCreatedFile =
        fs.existsSync(path.join(projAlphaDir, 'from_electron_ipc.ts')) &&
        fs
          .readFileSync(path.join(projAlphaDir, 'from_electron_ipc.ts'), 'utf8')
          .includes('ipcOk = true');
      crossCageInvisible =
        JSON.stringify(inVisibleWorkspaces) === JSON.stringify(['proj-alpha-ui']) &&
        JSON.stringify(usVisibleWorkspaces) === JSON.stringify(['proj-beta-ui']) &&
        !inParsed.beta_exists &&
        !usParsed.alpha_exists;

      if (!guestReadHostFile || !hostSawGuestCreatedFile || !crossCageInvisible) {
        errors.push(
          `Electron->Guest VirtioFS sync/isolation check failed: guestRead=${guestReadHostFile}, hostSaw=${hostSawGuestCreatedFile}, crossIso=${crossCageInvisible}`
        );
      }
    }

    // Verify guardrails reject $HOME and $HOME/.ssh over preload IPC
    const homeDir = os.homedir();
    try {
      await mainWindow.webContents.executeJavaScript(
        `window.gulugulu.addWorkspaceMount('cage-in-1', ${JSON.stringify({
          name: 'bad-home',
          hostPath: homeDir
        })})`,
        true
      );
      errors.push('Expected addWorkspaceMount($HOME) to be rejected, but it succeeded');
    } catch {
      blockedHomeMount = true;
    }

    const sshCandidate = path.join(homeDir, '.ssh');
    if (fs.existsSync(sshCandidate)) {
      try {
        await mainWindow.webContents.executeJavaScript(
          `window.gulugulu.addWorkspaceMount('cage-in-1', ${JSON.stringify({
            name: 'bad-ssh',
            hostPath: sshCandidate
          })})`,
          true
        );
        errors.push('Expected addWorkspaceMount($HOME/.ssh) to be rejected, but it succeeded');
      } catch {
        blockedSshMount = true;
      }
    } else {
      blockedSshMount = true;
    }

    // Verify Edit Modal renders workspaceMounts section & row for cage-us-1
    await mainWindow.webContents.executeJavaScript(
      `(() => {
        const btn = document.querySelector('[data-testid="cage-edit-cage-us-1"]');
        if (btn) btn.click();
      })()`,
      true
    );
    await new Promise((r) => setTimeout(r, 120));
    const uiCheck = (await mainWindow.webContents.executeJavaScript(
      `(() => ({
        section: Boolean(document.querySelector('[data-testid="modal-workspace-mounts-section"]')),
        betaRow: Boolean(document.querySelector('[data-testid="workspace-mount-row-proj-beta-ui"]'))
      }))()`,
      true
    )) as { section: boolean; betaRow: boolean };
    workspaceSectionFound = uiCheck.section;
    renderedRowForBeta = uiCheck.betaRow;
    if (!workspaceSectionFound || !renderedRowForBeta) {
      errors.push(`Edit modal did not render workspace mount UI: ${JSON.stringify(uiCheck)}`);
    }

    // Hot-remove proj-alpha-ui via preload IPC and verify instant unmount in cage-in-1 without touching cage-us-1
    await mainWindow.webContents.executeJavaScript(
      `window.gulugulu.removeWorkspaceMount('cage-in-1', 'proj-alpha-ui')`,
      true
    );
    const inAfterUnmount = await engineClient.execInCage({
      cage_id: 'cage-in-1',
      argv: ['python3', '-c', 'import json, os; print(json.dumps(sorted(os.listdir("/workspace"))))']
    });
    const usAfterUnmount = await engineClient.execInCage({
      cage_id: 'cage-us-1',
      argv: [
        'python3',
        '-c',
        'import json, os; print(json.dumps({"entries": sorted(os.listdir("/workspace")), "ok": os.path.isfile("/workspace/proj-beta-ui/README.md")}))'
      ]
    });
    inVisibleAfterUnmount = JSON.parse(inAfterUnmount.stdout.trim()) as string[];
    const usAfterParsed = JSON.parse(usAfterUnmount.stdout.trim()) as {
      entries: string[];
      ok: boolean;
    };
    usStillIntactAfterInUnmount =
      JSON.stringify(usAfterParsed.entries) === JSON.stringify(['proj-beta-ui']) &&
      usAfterParsed.ok;
    if (inVisibleAfterUnmount.length !== 0 || !usStillIntactAfterInUnmount) {
      errors.push(
        `Hot-remove workspace check failed: inAfter=${JSON.stringify(inVisibleAfterUnmount)}, usIntact=${usStillIntactAfterInUnmount}`
      );
    }
  } finally {
    fs.rmSync(tempWorkRoot, { recursive: true, force: true });
  }

  const report: Step23ElectronWorkspaceReport = {
    ok: errors.length === 0,
    mode: liveMode ? 'live' : 'mock',
    timestamp: new Date().toISOString(),
    persistedMounts: {
      cageInMountsInDiskJson,
      cageUsMountsInDiskJson,
      canonicalHostPathAlpha: canonicalAlpha,
      canonicalHostPathBeta: canonicalBeta
    },
    guestIsolationAndSync: {
      inVisibleWorkspaces,
      usVisibleWorkspaces,
      guestReadHostFile,
      hostSawGuestCreatedFile,
      crossCageInvisible
    },
    guardrailsAndHotUnmount: {
      blockedHomeMount,
      blockedSshMount,
      inVisibleAfterUnmount,
      usStillIntactAfterInUnmount
    },
    uiModalRendered: {
      workspaceSectionFound,
      renderedRowForBeta
    },
    errors
  };

  if (outputPath) {
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}
