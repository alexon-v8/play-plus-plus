import { contextBridge, ipcRenderer } from 'electron';
import type { LlmConfig } from '@make-it-playable/shared';
import type { FetchPageResult } from './fetcher';
import type { StoredLibraryEntry } from './library';

export interface ArcadeApi {
  fetchUrl: (url: string) => Promise<FetchPageResult>;
  getLibrary: () => Promise<StoredLibraryEntry[]>;
  saveEntry: (entry: StoredLibraryEntry) => Promise<StoredLibraryEntry[]>;
  updateScore: (id: string, score: number, completionPct: number) => Promise<StoredLibraryEntry[]>;
  togglePin: (id: string) => Promise<StoredLibraryEntry[]>;
  deleteEntry: (id: string) => Promise<StoredLibraryEntry[]>;
  getSettings: () => Promise<LlmConfig>;
  saveSettings: (settings: LlmConfig) => Promise<LlmConfig>;
  copyText: (text: string) => Promise<boolean>;
  openExternal: (url: string) => Promise<boolean>;
  notifyRendererReady: () => void;
  getPendingDeepLink: () => Promise<string | null>;
  onDeepLink: (callback: (uri: string) => void) => () => void;
}

const arcadeApi: ArcadeApi = {
  fetchUrl: (url) => ipcRenderer.invoke('arcade:fetch-url', url),
  getLibrary: () => ipcRenderer.invoke('arcade:get-library'),
  saveEntry: (entry) => ipcRenderer.invoke('arcade:save-entry', entry),
  updateScore: (id, score, completionPct) =>
    ipcRenderer.invoke('arcade:update-score', id, score, completionPct),
  togglePin: (id) => ipcRenderer.invoke('arcade:toggle-pin', id),
  deleteEntry: (id) => ipcRenderer.invoke('arcade:delete-entry', id),
  getSettings: () => ipcRenderer.invoke('arcade:get-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('arcade:save-settings', settings),
  copyText: (text) => ipcRenderer.invoke('arcade:copy-text', text),
  openExternal: (url) => ipcRenderer.invoke('arcade:open-external', url),
  notifyRendererReady: () => ipcRenderer.send('arcade:renderer-ready'),
  getPendingDeepLink: () => ipcRenderer.invoke('arcade:get-pending-deep-link'),
  onDeepLink: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, uri: string) => {
      callback(uri);
    };
    ipcRenderer.on('arcade:deep-link', handler);
    return () => {
      ipcRenderer.removeListener('arcade:deep-link', handler);
    };
  },
};

contextBridge.exposeInMainWorld('arcadeApi', arcadeApi);
