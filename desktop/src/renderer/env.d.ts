/// <reference types="vite/client" />
import type { GuluguluWorkbenchAPI } from '../shared/types';

declare global {
  interface Window {
    gulugulu: GuluguluWorkbenchAPI;
  }
}

export {};
