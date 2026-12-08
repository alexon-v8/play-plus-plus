import { randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { app, BrowserWindow, clipboard, ipcMain, shell } from 'electron';
import { fetchPageHtml } from './fetcher';
import {
  deleteLibraryEntry,
  readLibrary,
  readSettings,
  toggleLibraryPin,
  updateLibraryScore,
  upsertLibraryEntry,
  writeSettings,
  type StoredLibraryEntry,
} from './library';
import type { LlmConfig } from '@make-it-playable/shared';

const PROTOCOL = 'playpp';
const HANDOFF_HOST = '127.0.0.1';
const HANDOFF_PORT = 47832;
const MAX_HANDOFF_BYTES = 4 * 1024 * 1024;
const MAX_HANDOFF_ENTRIES = 50;

let mainWindow: BrowserWindow | null = null;
let rendererReady = false;
let pendingDeepLink: string | null = extractPlayppUriFromArgv(process.argv);
let handoffServer: http.Server | null = null;

const handoffStore = new Map<string, { spec: unknown; createdAt: number }>();

function pruneHandoffStore(): void {
  if (handoffStore.size <= MAX_HANDOFF_ENTRIES) return;
  const oldestKey = handoffStore.keys().next().value;
  if (oldestKey) {
    handoffStore.delete(oldestKey);
  }
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(json);
}

function startHandoffServer(): void {
  if (handoffServer) return;

  const server = http.createServer((req, res) => {
    const method = req.method ?? 'GET';
    const rawUrl = req.url ?? '/';
    const urlPath = rawUrl.split('?')[0] ?? '/';

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    if (method === 'POST' && urlPath === '/handoff') {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let aborted = false;

      req.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_HANDOFF_BYTES) {
          aborted = true;
          sendJson(res, 413, { error: 'Payload too large' });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => {
        if (aborted) return;
        try {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const parsed: unknown = JSON.parse(rawBody);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            sendJson(res, 400, { error: 'Expected JSON PlayableSpec object' });
            return;
          }
          const id = randomUUID();
          handoffStore.set(id, { spec: parsed, createdAt: Date.now() });
          pruneHandoffStore();
          sendJson(res, 200, { localId: id, id });
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON payload' });
        }
      });
      return;
    }

    if (method === 'GET' && urlPath.startsWith('/handoff/')) {
      const id = decodeURIComponent(urlPath.slice('/handoff/'.length)).trim();
      const entry = id ? handoffStore.get(id) : undefined;
      if (!entry) {
        sendJson(res, 404, { error: 'Handoff spec not found' });
        return;
      }
      sendJson(res, 200, entry.spec);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    console.warn(`[Play++] Handoff server warning on ${HANDOFF_HOST}:${HANDOFF_PORT}:`, err.message);
  });

  server.listen(HANDOFF_PORT, HANDOFF_HOST, () => {
    console.log(`[Play++] Handoff loopback server listening at http://${HANDOFF_HOST}:${HANDOFF_PORT}`);
  });

  handoffServer = server;
}

function extractPlayppUriFromArgv(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (typeof arg === 'string' && arg.startsWith(`${PROTOCOL}://`)) {
      return arg;
    }
  }
  return null;
}

function registerProtocolClient(): void {
  if (process.defaultApp && process.argv.length >= 2 && process.argv[1]) {
    app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }
}

function deliverDeepLink(uri: string): void {
  pendingDeepLink = uri;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    if (rendererReady) {
      mainWindow.webContents.send('arcade:deep-link', uri);
      pendingDeepLink = null;
    }
  }
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, 'preload.cjs');
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0b0e17',
    title: 'Play++ — Arcade Launcher',
    icon: iconPath,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  rendererReady = false;

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  win.webContents.on('did-finish-load', () => {
    if (pendingDeepLink && rendererReady && !win.isDestroyed()) {
      win.webContents.send('arcade:deep-link', pendingDeepLink);
      pendingDeepLink = null;
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
      rendererReady = false;
    }
  });

  return win;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const uri = extractPlayppUriFromArgv(argv);
    if (uri) {
      deliverDeepLink(uri);
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (url.startsWith(`${PROTOCOL}://`)) {
      deliverDeepLink(url);
    }
  });

  void app.whenReady().then(() => {
    registerProtocolClient();
    startHandoffServer();

    const userDataDir = app.getPath('userData');

    ipcMain.handle('arcade:fetch-url', async (_event, url: string) => {
      return fetchPageHtml(url);
    });

    ipcMain.handle('arcade:get-library', () => {
      return readLibrary(userDataDir);
    });

    ipcMain.handle('arcade:save-entry', (_event, entry: StoredLibraryEntry) => {
      return upsertLibraryEntry(userDataDir, entry);
    });

    ipcMain.handle(
      'arcade:update-score',
      (_event, id: string, score: number, completionPct: number) => {
        return updateLibraryScore(userDataDir, id, score, completionPct);
      },
    );

    ipcMain.handle('arcade:toggle-pin', (_event, id: string) => {
      return toggleLibraryPin(userDataDir, id);
    });

    ipcMain.handle('arcade:delete-entry', (_event, id: string) => {
      return deleteLibraryEntry(userDataDir, id);
    });

    ipcMain.handle('arcade:get-settings', () => {
      return readSettings(userDataDir);
    });

    ipcMain.handle('arcade:save-settings', (_event, settings: LlmConfig) => {
      return writeSettings(userDataDir, settings);
    });

    ipcMain.handle('arcade:copy-text', (_event, text: string) => {
      clipboard.writeText(String(text));
      return true;
    });

    ipcMain.handle('arcade:open-external', async (_event, rawUrl: string) => {
      if (
        typeof rawUrl === 'string' &&
        (rawUrl.startsWith('https://') ||
          rawUrl.startsWith('http://') ||
          rawUrl.startsWith(`${PROTOCOL}://`))
      ) {
        await shell.openExternal(rawUrl);
        return true;
      }
      return false;
    });

    ipcMain.on('arcade:renderer-ready', () => {
      rendererReady = true;
      if (pendingDeepLink && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('arcade:deep-link', pendingDeepLink);
        pendingDeepLink = null;
      }
    });

    ipcMain.handle('arcade:get-pending-deep-link', () => {
      const link = pendingDeepLink;
      pendingDeepLink = null;
      return link;
    });

    mainWindow = createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  app.on('will-quit', () => {
    if (handoffServer) {
      handoffServer.close();
      handoffServer = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
