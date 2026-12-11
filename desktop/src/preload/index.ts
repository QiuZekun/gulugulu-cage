import { contextBridge, ipcRenderer } from 'electron';
import type {
  CageId,
  GuluguluWorkbenchAPI,
  ViewportBounds,
  WorkbenchStateSnapshot
} from '../shared/types';

const api: GuluguluWorkbenchAPI = {
  getInitialState: () => ipcRenderer.invoke('workbench:get-state'),
  switchCage: (cageId: CageId) => ipcRenderer.invoke('workbench:switch-cage', cageId),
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
  findInPage: (query: string, forward = true, findNext = false) =>
    ipcRenderer.invoke('workbench:find-in-page', { query, forward, findNext }),
  closeFindInPage: () => ipcRenderer.invoke('workbench:close-find-in-page'),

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
