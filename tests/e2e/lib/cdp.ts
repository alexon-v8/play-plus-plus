import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createScopedTempDir, removeScopedTempDir } from '../harness.ts';

export interface BrowserErrorRecord {
  source: 'exception' | 'console.error' | 'log.error';
  message: string;
}

export interface CdpSession {
  browserPath: string;
  userDataDir: string;
  errors: BrowserErrorRecord[];
  clearErrors: () => void;
  send: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<any>;
  addInitScript: (script: string) => Promise<void>;
  navigate: (url: string, waitMs?: number) => Promise<void>;
  evaluate: <T = unknown>(expression: string) => Promise<T>;
  waitFor: <T = unknown>(predicateExpr: string, timeoutMs?: number, intervalMs?: number) => Promise<T>;
  dispatchKey: (key: string, code?: string, modifiers?: number) => Promise<void>;
  close: () => Promise<void>;
}

export function findBrowserBinary(): string | null {
  const candidates: string[] = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const localApp = process.env.LOCALAPPDATA ?? '';

  if (process.platform === 'win32') {
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localApp ? [path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ...(localApp ? [path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []),
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    );
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

export async function launchCdpBrowser(timeoutMs = 20000): Promise<CdpSession> {
  const browserPath = findBrowserBinary();
  if (!browserPath) {
    throw new Error('No headless Chrome or Edge binary found on host');
  }

  const userDataDir = createScopedTempDir('cdp-profile');
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-crash-reporter',
    '--disable-breakpad',
    '--disable-gpu-sandbox',
    '--disable-background-timer-throttling',
    '--window-size=1280,800',
    'about:blank',
  ];

  const proc = spawn(browserPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let ws: WebSocket | null = null;

  const cleanupProcAndDir = async (): Promise<void> => {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      if (proc.exitCode !== null && process.platform !== 'win32') {
        finish();
        return;
      }
      proc.once('exit', () => setTimeout(finish, 100));
      try {
        if (process.platform === 'win32' && proc.pid) {
          const killer = spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' });
          killer.once('close', () => setTimeout(finish, 200));
        } else {
          proc.kill('SIGKILL');
        }
      } catch {
        finish();
      }
      setTimeout(finish, 2500);
    });
    for (let attempt = 0; attempt < 10; attempt++) {
      removeScopedTempDir(userDataDir);
      if (!fs.existsSync(userDataDir)) break;
      await new Promise((r) => setTimeout(r, 150));
    }
  };

  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for DevTools WebSocket URL. Stderr: ${stderrBuf}`));
      }, timeoutMs);

      const onData = (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m?.[1]) {
          clearTimeout(timer);
          proc.stderr?.off('data', onData);
          resolve(m[1]);
        }
      };
      proc.stderr?.on('data', onData);
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited early (${code}). Stderr: ${stderrBuf}`));
      });
    });

    const socket = new WebSocket(wsUrl);
    ws = socket;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), timeoutMs);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket connection failed: ${String((ev as { message?: string }).message ?? ev)}`));
      });
    });

    let msgId = 1;
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    const errors: BrowserErrorRecord[] = [];
    const eventWaiters = new Map<string, Array<(params: any) => void>>();

    socket.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string; code?: number };
        method?: string;
        params?: any;
      };

      if (typeof msg.id === 'number') {
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP error (${msg.error.code ?? ''}): ${msg.error.message ?? 'unknown'}`));
          } else {
            entry.resolve(msg.result);
          }
        }
        return;
      }

      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        const text = d?.exception?.description ?? d?.text ?? 'Uncaught exception';
        errors.push({ source: 'exception', message: String(text) });
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const argsList = (msg.params?.args ?? []) as Array<{ value?: unknown; description?: string }>;
        const text = argsList.map((a) => a.description ?? (a.value !== undefined ? String(a.value) : '')).join(' ');
        errors.push({ source: 'console.error', message: text || 'console.error' });
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        errors.push({ source: 'log.error', message: String(msg.params.entry.text ?? 'Log error') });
      }

      if (msg.method) {
        const waiters = eventWaiters.get(msg.method);
        if (waiters && waiters.length > 0) {
          const copy = [...waiters];
          eventWaiters.delete(msg.method);
          for (const w of copy) w(msg.params);
        }
      }
    });

    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> => {
      const id = msgId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP command timed out: ${method}`));
        }, timeoutMs);
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        const payload: Record<string, unknown> = { id, method, params };
        if (sessionId) payload.sessionId = sessionId;
        socket.send(JSON.stringify(payload));
      });
    };

    const waitForEvent = (method: string, maxWait = 10000): Promise<any> => {
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), maxWait);
        const list = eventWaiters.get(method) ?? [];
        list.push((p) => {
          clearTimeout(timer);
          resolve(p);
        });
        eventWaiters.set(method, list);
      });
    };

    const { targetId } = (await send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };

    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Log.enable', {}, sessionId);
    await send('DOM.enable', {}, sessionId);

    const evaluate = async <T = unknown>(expression: string): Promise<T> => {
      const res = (await send(
        'Runtime.evaluate',
        {
          expression,
          returnByValue: true,
          awaitPromise: true,
        },
        sessionId
      )) as { result?: { value?: T; description?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } };

      if (res.exceptionDetails) {
        const msg = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Evaluation error';
        throw new Error(`Browser evaluate failed: ${msg}`);
      }
      return res.result?.value as T;
    };

    return {
      browserPath,
      userDataDir,
      errors,
      clearErrors: () => {
        errors.length = 0;
      },
      send: (method, params = {}, sid = sessionId) => send(method, params, sid),
      addInitScript: async (source: string) => {
        await send('Page.addScriptToEvaluateOnNewDocument', { source }, sessionId);
      },
      navigate: async (url: string, waitMs = 400) => {
        const loadPromise = waitForEvent('Page.loadEventFired', 10000);
        await send('Page.navigate', { url }, sessionId);
        await loadPromise;
        if (waitMs > 0) {
          await new Promise((r) => setTimeout(r, waitMs));
        }
      },
      evaluate,
      waitFor: async <T = unknown>(predicateExpr: string, maxWait = 8000, intervalMs = 100): Promise<T> => {
        const start = Date.now();
        while (Date.now() - start < maxWait) {
          const val = await evaluate<T>(predicateExpr);
          if (val) return val;
          await new Promise((r) => setTimeout(r, intervalMs));
        }
        throw new Error(`Timed out waiting for browser condition: ${predicateExpr}`);
      },
      dispatchKey: async (key: string, code = key, modifiers = 0) => {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers }, sessionId);
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers }, sessionId);
      },
      close: async () => {
        try {
          await send('Browser.close', {}).catch(() => {});
        } finally {
          await cleanupProcAndDir();
        }
      },
    };
  } catch (err) {
    await cleanupProcAndDir();
    throw err;
  }
}
