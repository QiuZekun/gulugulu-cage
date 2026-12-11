import { contextBridge, ipcRenderer } from 'electron';
import type {
  CageId,
  CreateCageProfileInput,
  DraftProxyProbeInput,
  GuluguluWorkbenchAPI,
  UpdateCageProfileInput,
  ViewportBounds,
  WorkbenchStateSnapshot
} from '../shared/types';

const api: GuluguluWorkbenchAPI = {
  getInitialState: () => ipcRenderer.invoke('workbench:get-state'),
  switchCage: (cageId: CageId) => ipcRenderer.invoke('workbench:switch-cage', cageId),
  activateCage: (cageId: CageId, targetUrl?: string) =>
    ipcRenderer.invoke('workbench:activate-cage', { cageId, targetUrl }),
  retryPreflight: (cageId: CageId) =>
    ipcRenderer.invoke('workbench:retry-preflight', { cageId }),
  createTab: (url?: string, cageId?: CageId) =>
    ipcRenderer.invoke('workbench:create-tab', { url, cageId }),
  switchTab: (tabId: string, cageId?: CageId) =>
    ipcRenderer.invoke('workbench:switch-tab', { tabId, cageId }),
  closeTab: (tabId?: string, cageId?: CageId) =>
    ipcRenderer.invoke('workbench:close-tab', { tabId, cageId }),
  navigate: (url: string) => ipcRenderer.invoke('workbench:navigate', url),
  goBack: () => ipcRenderer.invoke('workbench:go-back'),
  goForward: () => ipcRenderer.invoke('workbench:go-forward'),
  reload: () => ipcRenderer.invoke('workbench:reload'),
  setKillSwitch: (cageId: CageId, engaged: boolean) =>
    ipcRenderer.invoke('workbench:set-kill-switch', { cageId, engaged }),
  setViewportBounds: (bounds: ViewportBounds) =>
    ipcRenderer.invoke('workbench:set-viewport-bounds', bounds),
  setModalOpen: (open: boolean) => ipcRenderer.invoke('workbench:set-modal-open', open),
  findInPage: (query: string, forward = true, findNext = false) =>
    ipcRenderer.invoke('workbench:find-in-page', { query, forward, findNext }),
  closeFindInPage: () => ipcRenderer.invoke('workbench:close-find-in-page'),

  // Step 1.4: CageProfile CRUD & Region Presets & Pre-flight Speed Test IPCs
  listRegionPresets: () => ipcRenderer.invoke('profiles:presets'),
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  createProfile: (input: CreateCageProfileInput) =>
    ipcRenderer.invoke('profiles:create', input),
  updateProfile: (input: UpdateCageProfileInput) =>
    ipcRenderer.invoke('profiles:update', input),
  deleteProfile: (cageId: CageId) => ipcRenderer.invoke('profiles:delete', cageId),
  testProxyPreflight: (input: DraftProxyProbeInput) =>
    ipcRenderer.invoke('profiles:test-proxy', input),

  onStateChanged: (callback: (state: WorkbenchStateSnapshot) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: WorkbenchStateSnapshot) => {
      callback(snapshot);
    };
    ipcRenderer.on('workbench:state-changed', handler);
    return () => {
      ipcRenderer.removeListener('workbench:state-changed', handler);
    };
  },

  onFocusAddressBar: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('workbench:focus-address-bar', handler);
    return () => {
      ipcRenderer.removeListener('workbench:focus-address-bar', handler);
    };
  },

  onToggleFindBar: (callback: (visible: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: boolean) => callback(visible);
    ipcRenderer.on('workbench:toggle-find-bar', handler);
    return () => {
      ipcRenderer.removeListener('workbench:toggle-find-bar', handler);
    };
  }
};

contextBridge.exposeInMainWorld('gulugulu', api);
