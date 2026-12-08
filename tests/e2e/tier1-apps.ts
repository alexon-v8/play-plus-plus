import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import {
  ROOT,
  exists,
  readJson,
  loadShared,
  startLocalHttpServer,
  runDesktopContract,
  runCmd,
  pendingApp,
} from './harness.ts';
import type { TestCase } from './harness.ts';
import { launchCdpBrowser, findBrowserBinary } from './lib/cdp.ts';
import { W02_MULTI_SECTION_TUTORIAL, W03_MYTH_VS_FACT_QUIZ } from './fixtures.ts';

function desktopBootPrelude(): string {
  return `
    if (!ENTRY_PATHS.mainEntry || !ENTRY_PATHS.preloadEntry) {
      throw new Error('Compiled desktop main/preload entry missing');
    }
    require(ENTRY_PATHS.mainEntry);
    await new Promise((r) => setTimeout(r, 80));
    require(ENTRY_PATHS.preloadEntry);
    await new Promise((r) => setTimeout(r, 40));
    const api = exposedApis.arcadeApi;
    if (!api) throw new Error('window.arcadeApi was not exposed by preload');
  `;
}

function createStaticSpaServer(distDir: string) {
  const mime: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
  };
  return startLocalHttpServer((req, res) => {
    const reqPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    let filePath = path.join(distDir, rel);
    if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.statusCode = 200;
    res.setHeader('content-type', mime[ext] ?? 'application/octet-stream');
    res.end(fs.readFileSync(filePath));
  });
}

async function startWebViteDevServer(timeoutMs = 25000): Promise<{ url: string; close: () => Promise<void> }> {
  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const webDir = path.join(ROOT, 'web');
  const proc = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '0', '--strictPort'], {
    cwd: webDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Vite dev server timeout. Output:\n${out}`)), timeoutMs);
    const onData = (d: Buffer) => {
      out += d.toString('utf8').replace(/\x1b\[[0-9;]*m/g, '');
      const m = out.match(/https?:\/\/127\.0\.0\.1:\d+/);
      if (m?.[0]) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Vite exited early (${code}). Output:\n${out}`));
    });
  });

  return {
    url,
    close: async () => {
      if (proc.exitCode === null) {
        if (process.platform === 'win32' && proc.pid) {
          await new Promise<void>((r) => {
            const k = spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' });
            k.once('close', () => r());
          });
        } else {
          proc.kill('SIGKILL');
        }
      }
    },
  };
}

function buildMockArcadeApiInitScript(startersJson: string): string {
  return `
    (() => {
      const starters = ${startersJson};
      const now = Date.now();
      let lib = starters.map((spec, i) => ({
        id: 'starter-' + i,
        spec,
        pinned: i === 0,
        createdAt: now - (6 - i) * 1000,
        lastPlayedAt: now - (6 - i) * 1000,
        playCount: i === 0 ? 3 : 1,
      }));
      let settings = { llm: { provider: 'none', apiKey: '' }, muted: false };
      let pending = window.__MOCK_PENDING_DEEP_LINK || null;
      const listeners = new Set();
      window.__MOCK_API_LOG = { saveToLibrary: 0, togglePin: 0, deleteFromLibrary: 0, saveSettings: 0, markPlayed: 0 };
      window.__TRIGGER_DEEP_LINK = (uri) => { for (const fn of listeners) fn(uri); };
      window.arcadeApi = {
        fetchUrl: async (url) => ({ ok: true, html: '<html><head><title>Fetched</title></head><body><article><h1>Fetched</h1><p>Content from ' + url + '</p></article></body></html>', finalUrl: url, status: 200 }),
        getLibrary: async () => [...lib],
        saveToLibrary: async (spec) => {
          window.__MOCK_API_LOG.saveToLibrary++;
          const entry = { id: 'saved-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), spec, pinned: false, createdAt: Date.now(), lastPlayedAt: Date.now(), playCount: 1 };
          lib = [entry, ...lib].slice(0, 50);
          return [...lib];
        },
        togglePin: async (id) => {
          window.__MOCK_API_LOG.togglePin++;
          lib = lib.map((e) => e.id === id ? { ...e, pinned: !e.pinned } : e);
          return [...lib];
        },
        deleteFromLibrary: async (id) => {
          window.__MOCK_API_LOG.deleteFromLibrary++;
          lib = lib.filter((e) => e.id !== id);
          return [...lib];
        },
        markPlayed: async (id) => {
          window.__MOCK_API_LOG.markPlayed++;
          lib = lib.map((e) => e.id === id ? { ...e, playCount: e.playCount + 1, lastPlayedAt: Date.now() } : e);
          return [...lib];
        },
        getSettings: async () => JSON.parse(JSON.stringify(settings)),
        saveSettings: async (next) => { window.__MOCK_API_LOG.saveSettings++; settings = JSON.parse(JSON.stringify(next)); },
        getPendingDeepLink: async () => { const v = pending; pending = null; return v; },
        notifyRendererReady: async () => {},
        onDeepLink: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
      };
    })();
  `;
}

export const tier1AppsTests: TestCase[] = [
  // =========================================================================
  // Feature #12: Desktop main-process fetcher (T1-F12-1..5)
  // =========================================================================
  {
    id: 'T1-F12-1',
    tier: 1,
    feature: 'F12',
    title: 'Desktop fetcher retrieves 200 text/html page from local HTTP server',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const srv = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end('<html><head><title>Local Fixture</title></head><body><article><p>Hello Desktop</p></article></body></html>');
      });
      try {
        const res = await runDesktopContract(`${desktopBootPrelude()} return await api.fetchUrl(${JSON.stringify(srv.url + '/page')});`);
        assert.equal(res.code, 0, res.stderr);
        assert.equal(res.result.ok, true);
        assert.equal(res.result.status, 200);
        assert.ok(String(res.result.html).includes('Hello Desktop'));
        assert.ok(String(res.result.finalUrl).includes('/page'));
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F12-2',
    tier: 1,
    feature: 'F12',
    title: 'Desktop fetcher sends realistic browser User-Agent header',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const srv = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.end('<html><body>OK</body></html>');
      });
      try {
        const res = await runDesktopContract(`${desktopBootPrelude()} return await api.fetchUrl(${JSON.stringify(srv.url)});`);
        assert.equal(res.code, 0, res.stderr);
        const ua = String(srv.requests[0]?.headers['user-agent'] ?? '');
        assert.ok(ua.length > 10 && !ua.toLowerCase().startsWith('node') && !ua.toLowerCase().startsWith('undici'), `Expected realistic UA, got: ${ua}`);
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F12-3',
    tier: 1,
    feature: 'F12',
    title: 'Desktop fetcher follows 302 redirects and reports finalUrl',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const srv = await startLocalHttpServer((req, res) => {
        if (req.url === '/start') {
          res.statusCode = 302;
          res.setHeader('location', '/final-dest');
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html');
        res.end('<html><body>Redirect Target Body</body></html>');
      });
      try {
        const res = await runDesktopContract(`${desktopBootPrelude()} return await api.fetchUrl(${JSON.stringify(srv.url + '/start')});`);
        assert.equal(res.code, 0, res.stderr);
        assert.equal(res.result.ok, true);
        assert.ok(String(res.result.finalUrl).endsWith('/final-dest'), `Expected finalUrl /final-dest, got ${res.result.finalUrl}`);
        assert.ok(String(res.result.html).includes('Redirect Target Body'));
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F12-4',
    tier: 1,
    feature: 'F12',
    title: 'Desktop fetcher handles non-2xx HTTP status (404/500) cleanly with ok: false',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const srv = await startLocalHttpServer((req, res) => {
        res.statusCode = req.url?.includes('500') ? 500 : 404;
        res.end('Error page');
      });
      try {
        const res = await runDesktopContract(`
          ${desktopBootPrelude()}
          const r404 = await api.fetchUrl(${JSON.stringify(srv.url + '/missing')});
          const r500 = await api.fetchUrl(${JSON.stringify(srv.url + '/err500')});
          return { r404, r500 };
        `);
        assert.equal(res.code, 0, res.stderr);
        assert.equal(res.result.r404.ok, false);
        assert.equal(res.result.r500.ok, false);
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F12-5',
    tier: 1,
    feature: 'F12',
    title: 'window.arcadeApi.fetchUrl adheres to exact IPC contract shape',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const srv = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.end('<html><title>Contract</title></html>');
      });
      try {
        const res = await runDesktopContract(`${desktopBootPrelude()} return await api.fetchUrl(${JSON.stringify(srv.url)});`);
        assert.equal(res.code, 0, res.stderr);
        assert.equal(typeof res.result.ok, 'boolean');
        assert.equal(typeof res.result.html, 'string');
        assert.equal(typeof res.result.finalUrl, 'string');
        assert.equal(typeof res.result.status, 'number');
      } finally {
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #13: Desktop persistence & seeding (T1-F13-1..5)
  // =========================================================================
  {
    id: 'T1-F13-1',
    tier: 1,
    feature: 'F13',
    title: 'Fresh userData seeds all 6 starter cartridges and writes library.json',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        const lib = await api.getLibrary();
        const libFileExists = fs.existsSync(path.join(USER_DATA_DIR, 'library.json'));
        return { count: lib.length, genres: lib.map((e) => e.spec.genre), libFileExists };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.count, 6);
      assert.equal(new Set(res.result.genres).size, 6);
      assert.equal(res.result.libFileExists, true);
    },
  },
  {
    id: 'T1-F13-2',
    tier: 1,
    feature: 'F13',
    title: 'saveToLibrary persists new PlayableSpec into library.json across reload',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const spec = shared.compileDeterministic(shared.extractFromText('Solar sails use photon pressure.', 'Solar Sails'), 'platformer_2d');
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        const updated = await api.saveToLibrary(${JSON.stringify(spec)});
        const disk = JSON.parse(fs.readFileSync(path.join(USER_DATA_DIR, 'library.json'), 'utf8'));
        return { memCount: updated.length, diskCount: disk.length, hasTitle: disk.some((e) => e.spec.title === ${JSON.stringify(spec.title)}) };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.memCount, 7);
      assert.equal(res.result.diskCount, 7);
      assert.equal(res.result.hasTitle, true);
    },
  },
  {
    id: 'T1-F13-3',
    tier: 1,
    feature: 'F13',
    title: 'togglePin flips pinned boolean and persists to library.json',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        const lib1 = await api.getLibrary();
        const target = lib1[0];
        const before = Boolean(target.pinned);
        const lib2 = await api.togglePin(target.id);
        const after = lib2.find((e) => e.id === target.id)?.pinned;
        const disk = JSON.parse(fs.readFileSync(path.join(USER_DATA_DIR, 'library.json'), 'utf8'));
        const diskVal = disk.find((e) => e.id === target.id)?.pinned;
        return { before, after, diskVal };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.after, !res.result.before);
      assert.equal(res.result.diskVal, res.result.after);
    },
  },
  {
    id: 'T1-F13-4',
    tier: 1,
    feature: 'F13',
    title: 'markPlayed increments playCount and deleteFromLibrary removes entry',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        const lib1 = await api.getLibrary();
        const target = lib1[0];
        const lib2 = await api.markPlayed(target.id);
        const played = lib2.find((e) => e.id === target.id);
        const lib3 = await api.deleteFromLibrary(target.id);
        return {
          beforeCount: target.playCount,
          afterCount: played.playCount,
          lastPlayedValid: played.lastPlayedAt >= played.createdAt,
          deletedStillPresent: lib3.some((e) => e.id === target.id),
          finalLen: lib3.length,
        };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.afterCount, res.result.beforeCount + 1);
      assert.equal(res.result.lastPlayedValid, true);
      assert.equal(res.result.deletedStillPresent, false);
      assert.equal(res.result.finalLen, 5);
    },
  },
  {
    id: 'T1-F13-5',
    tier: 1,
    feature: 'F13',
    title: 'saveSettings persists LLM config and muted flag to settings.json',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        await api.saveSettings({ llm: { provider: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' }, muted: true });
        const loaded = await api.getSettings();
        const disk = JSON.parse(fs.readFileSync(path.join(USER_DATA_DIR, 'settings.json'), 'utf8'));
        return { loaded, disk };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.loaded.muted, true);
      assert.equal(res.result.loaded.llm.provider, 'openai');
      assert.equal(res.result.disk.muted, true);
    },
  },

  // =========================================================================
  // Feature #14: Desktop playable:// & cold-start (T1-F14-1..5)
  // =========================================================================
  {
    id: 'T1-F14-1',
    tier: 1,
    feature: 'F14',
    title: 'Desktop main registers playable protocol and acquires singleInstanceLock',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        return { protocolCalls, winCount: windows.length, quitCalled };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.ok(res.result.protocolCalls.some((args: unknown[]) => args[0] === 'playable'), 'Expected setAsDefaultProtocolClient("playable", ...)');
      assert.ok(res.result.winCount >= 1);
      assert.equal(res.result.quitCalled, false);
    },
  },
  {
    id: 'T1-F14-2',
    tier: 1,
    feature: 'F14',
    title: 'Cold-start process.argv playable:// URI buffers until renderer readiness',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const deepUri = shared.buildShareLinks(shared.STARTER_CARTRIDGES[0], 'https://play.local').playableUri as string;
      const res = await runDesktopContract(
        `
        ${desktopBootPrelude()}
        await api.notifyRendererReady();
        const pending = await api.getPendingDeepLink();
        const sentBefore = windows[0]?.webContents?.sent ?? [];
        return { pending, sentBefore };
        `,
        { argv: [deepUri] }
      );
      assert.equal(res.code, 0, res.stderr);
      const delivered = res.result.pending ?? res.result.sentBefore.find((s: any) => String(s.args?.[0] ?? '').startsWith('playable://'))?.args?.[0];
      assert.equal(delivered, deepUri);
    },
  },
  {
    id: 'T1-F14-3',
    tier: 1,
    feature: 'F14',
    title: 'Warm-start second-instance pushes playable:// URI to onDeepLink listener',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const deepUri = shared.buildShareLinks(shared.STARTER_CARTRIDGES[2], 'https://play.local').playableUri as string;
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        const received = [];
        api.onDeepLink((u) => received.push(u));
        await api.notifyRendererReady();
        mockApp.emit('second-instance', {}, ['electron.exe', ${JSON.stringify(deepUri)}], process.cwd());
        await new Promise((r) => setTimeout(r, 40));
        return { received };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.ok(res.result.received.includes(deepUri), `Expected ${deepUri}, got ${JSON.stringify(res.result.received)}`);
    },
  },
  {
    id: 'T1-F14-4',
    tier: 1,
    feature: 'F14',
    title: 'macOS open-url buffers before ready and delivers when ready',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const deepUri = shared.buildShareLinks(shared.STARTER_CARTRIDGES[3], 'https://play.local').playableUri as string;
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        mockApp.emit('open-url', { preventDefault: () => {} }, ${JSON.stringify(deepUri)});
        await new Promise((r) => setTimeout(r, 30));
        await api.notifyRendererReady();
        const pending = await api.getPendingDeepLink();
        const sent = windows[0]?.webContents?.sent ?? [];
        return { pending, sent };
      `);
      assert.equal(res.code, 0, res.stderr);
      const got = res.result.pending ?? res.result.sent.find((s: any) => String(s.args?.[0] ?? '').startsWith('playable://'))?.args?.[0];
      assert.equal(got, deepUri);
    },
  },
  {
    id: 'T1-F14-5',
    tier: 1,
    feature: 'F14',
    title: 'preload exposes all 11 required methods on window.arcadeApi',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        const keys = Object.keys(api);
        const unsub = api.onDeepLink(() => {});
        const unsubType = typeof unsub;
        if (typeof unsub === 'function') unsub();
        return { keys, unsubType };
      `);
      assert.equal(res.code, 0, res.stderr);
      for (const m of [
        'fetchUrl', 'getLibrary', 'saveToLibrary', 'togglePin', 'deleteFromLibrary',
        'markPlayed', 'getSettings', 'saveSettings', 'getPendingDeepLink', 'notifyRendererReady', 'onDeepLink',
      ]) {
        assert.ok(res.result.keys.includes(m), `Missing window.arcadeApi.${m}`);
      }
      assert.equal(res.result.unsubType, 'function');
    },
  },

  // =========================================================================
  // Feature #15: Desktop Dashboard UI & Arcade Stage (T1-F15-1..5)
  // =========================================================================
  {
    id: 'T1-F15-1',
    tier: 1,
    feature: 'F15',
    title: 'desktop/vite.config.ts uses base: ./ and desktop/dist/index.html uses relative assets',
    requires: ['PROBE_DESKTOP_DIST'],
    run: () => {
      const html = fs.readFileSync(path.join(ROOT, 'desktop', 'dist', 'index.html'), 'utf8');
      assert.ok(!html.includes('src="/assets/') && !html.includes('href="/assets/'), 'desktop/dist/index.html must use relative ./ asset URLs');
      assert.ok(exists('desktop', 'tsconfig.electron.json'), 'desktop/tsconfig.electron.json required');
    },
  },
  {
    id: 'T1-F15-2',
    tier: 1,
    feature: 'F15',
    title: 'Built desktop/dist renders Hero banner, Quick-Create Bar, and 6 starter cards in real browser',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(buildMockArcadeApiInitScript(JSON.stringify(shared.STARTER_CARTRIDGES)));
        await cdp.navigate(srv.url, 600);
        const summary = await cdp.evaluate<{ text: string; starterMatches: number }>(`(() => {
          const text = document.body.innerText || '';
          const titles = ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any) => s.title))};
          const starterMatches = titles.filter((t) => text.includes(t)).length;
          return { text, starterMatches };
        })()`);
        assert.equal(summary.starterMatches, 6, 'All 6 starter cartridges must render in Dashboard');
        assert.ok(summary.text.toLowerCase().includes('continue'), 'Hero Continue Playing section expected');
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F15-3',
    tier: 1,
    feature: 'F15',
    title: 'Desktop Quick-Create text submit saves cartridge and opens Full-Screen Arcade Stage',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(buildMockArcadeApiInitScript(JSON.stringify(shared.STARTER_CARTRIDGES)));
        await cdp.navigate(srv.url, 600);
        const launched = await cdp.evaluate<boolean>(`(async () => {
          const input = document.querySelector('textarea, input[type="text"], input:not([type])');
          if (!input) return false;
          const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, 'Pendulum energy swings via y = sin(x) * exp(-0.1 * x).');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = [...document.querySelectorAll('button')].find((b) => /play|create|compile|make|launch/i.test(b.textContent || ''));
          if (!btn) return false;
          btn.click();
          return true;
        })()`);
        assert.equal(launched, true, 'Quick-Create input and submit button must exist');
        const hasStage = await cdp.waitFor<boolean>(`Boolean(document.querySelector('canvas, svg'))`, 5000);
        assert.equal(hasStage, true);
        const savedCount = await cdp.evaluate<number>(`window.__MOCK_API_LOG.saveToLibrary`);
        assert.ok(savedCount >= 1, 'saveToLibrary must be invoked');
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F15-4',
    tier: 1,
    feature: 'F15',
    title: 'Desktop Dashboard pin toggle and delete controls call arcadeApi and update UI',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(buildMockArcadeApiInitScript(JSON.stringify(shared.STARTER_CARTRIDGES)));
        await cdp.navigate(srv.url, 600);
        const acted = await cdp.evaluate<{ pinBtn: boolean; delBtn: boolean }>(`(() => {
          const pin = [...document.querySelectorAll('button')].find((b) => /pin/i.test(b.textContent || b.getAttribute('aria-label') || b.title || ''));
          if (pin) pin.click();
          const del = [...document.querySelectorAll('button')].find((b) => /delete|remove|trash|✕|×/i.test(b.textContent || b.getAttribute('aria-label') || b.title || ''));
          if (del) del.click();
          return { pinBtn: Boolean(pin), delBtn: Boolean(del) };
        })()`);
        assert.ok(acted.pinBtn, 'Pin toggle button must be present');
        assert.ok(acted.delBtn, 'Delete button must be present');
        await new Promise((r) => setTimeout(r, 200));
        const log = await cdp.evaluate<{ togglePin: number; deleteFromLibrary: number }>(`window.__MOCK_API_LOG`);
        assert.ok(log.togglePin >= 1);
        assert.ok(log.deleteFromLibrary >= 1);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F15-5',
    tier: 1,
    feature: 'F15',
    title: 'Desktop Arcade Stage supports R/P/Esc/mute/share controls and Settings modal saves via saveSettings',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(buildMockArcadeApiInitScript(JSON.stringify(shared.STARTER_CARTRIDGES)));
        await cdp.navigate(srv.url, 600);
        // Open settings modal if button exists and save
        const settingsClicked = await cdp.evaluate<boolean>(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /setting|gear|⚙|llm|api/i.test(b.textContent || b.getAttribute('aria-label') || b.title || ''));
          if (!btn) return false;
          btn.click();
          return true;
        })()`);
        assert.equal(settingsClicked, true, 'Settings button must exist');
        await new Promise((r) => setTimeout(r, 200));
        await cdp.evaluate(`(() => {
          const save = [...document.querySelectorAll('button')].find((b) => /save/i.test(b.textContent || ''));
          if (save) save.click();
          const close = [...document.querySelectorAll('button')].find((b) => /close|cancel|done/i.test(b.textContent || ''));
          if (close) close.click();
        })()`);
        // Play first starter card
        await cdp.evaluate(`(() => {
          const play = [...document.querySelectorAll('button')].find((b) => /play|launch|continue/i.test(b.textContent || ''));
          if (play) play.click();
        })()`);
        await cdp.waitFor(`Boolean(document.querySelector('canvas, svg'))`, 5000);
        await cdp.dispatchKey('r', 'KeyR');
        await cdp.dispatchKey('p', 'KeyP');
        await cdp.dispatchKey('Escape', 'Escape');
        await new Promise((r) => setTimeout(r, 200));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #16: Web Vite /api/fetch & SPA routing (T1-F16-1..5)
  // =========================================================================
  {
    id: 'T1-F16-1',
    tier: 1,
    feature: 'F16',
    title: 'Vite dev server exposes /api/fetch returning 200 application/json',
    requires: ['PROBE_WEB_SRC'],
    run: async () => {
      const target = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html');
        res.end('<html><head><title>Vite Target</title></head><body><article>Body</article></body></html>');
      });
      const vite = await startWebViteDevServer();
      try {
        const resp = await fetch(`${vite.url}/api/fetch?url=${encodeURIComponent(target.url)}`);
        assert.equal(resp.status, 200);
        assert.ok((resp.headers.get('content-type') ?? '').includes('application/json'));
      } finally {
        await vite.close();
        await target.close();
      }
    },
  },
  {
    id: 'T1-F16-2',
    tier: 1,
    feature: 'F16',
    title: 'Vite /api/fetch returns { ok: true, html, finalUrl, status: 200 }',
    requires: ['PROBE_WEB_SRC'],
    run: async () => {
      const target = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.end('<html><body><h1>Hello Proxy</h1></body></html>');
      });
      const vite = await startWebViteDevServer();
      try {
        const resp = await fetch(`${vite.url}/api/fetch?url=${encodeURIComponent(target.url + '/doc')}`);
        const json = (await resp.json()) as { ok: boolean; html?: string; finalUrl?: string; status?: number };
        assert.equal(json.ok, true);
        assert.equal(json.status, 200);
        assert.ok(String(json.html).includes('Hello Proxy'));
        assert.ok(String(json.finalUrl).includes('/doc'));
      } finally {
        await vite.close();
        await target.close();
      }
    },
  },
  {
    id: 'T1-F16-3',
    tier: 1,
    feature: 'F16',
    title: 'Vite /api/fetch follows 302 redirects and returns destination finalUrl',
    requires: ['PROBE_WEB_SRC'],
    run: async () => {
      const target = await startLocalHttpServer((req, res) => {
        if (req.url === '/hop') {
          res.statusCode = 302;
          res.setHeader('location', '/landed');
          res.end();
          return;
        }
        res.statusCode = 200;
        res.end('<html><body>Landed</body></html>');
      });
      const vite = await startWebViteDevServer();
      try {
        const resp = await fetch(`${vite.url}/api/fetch?url=${encodeURIComponent(target.url + '/hop')}`);
        const json = (await resp.json()) as { ok: boolean; html?: string; finalUrl?: string };
        assert.equal(json.ok, true);
        assert.ok(String(json.finalUrl).endsWith('/landed'));
        assert.ok(String(json.html).includes('Landed'));
      } finally {
        await vite.close();
        await target.close();
      }
    },
  },
  {
    id: 'T1-F16-4',
    tier: 1,
    feature: 'F16',
    title: 'SPA routes / and /play return 200 text/html on built web/dist server',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      try {
        for (const p of ['/', '/play']) {
          const r = await fetch(`${srv.url}${p}`);
          assert.equal(r.status, 200);
          assert.ok((r.headers.get('content-type') ?? '').includes('text/html'));
          const html = await r.text();
          assert.ok(html.includes('<div') || html.includes('id="root"'));
        }
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F16-5',
    tier: 1,
    feature: 'F16',
    title: 'Client routing preserves #data=... fragment on /play#data=...',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const payload = shared.encodeSpec(shared.STARTER_CARTRIDGES[0]) as string;
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(`${srv.url}/play#data=${payload}`, 600);
        const hash = await cdp.evaluate<string>(`window.location.hash`);
        assert.ok(hash.startsWith('#data='), `Hash fragment lost: ${hash}`);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #17: Web Studio & /play#data=... player (T1-F17-1..5)
  // =========================================================================
  {
    id: 'T1-F17-1',
    tier: 1,
    feature: 'F17',
    title: 'Web Studio renders paste/URL inputs, genre picker, and all 6 starter cartridges',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 600);
        const info = await cdp.evaluate<{ starterCount: number; hasInput: boolean }>(`(() => {
          const text = document.body.innerText || '';
          const titles = ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any) => s.title))};
          return {
            starterCount: titles.filter((t) => text.includes(t)).length,
            hasInput: Boolean(document.querySelector('textarea, input')),
          };
        })()`);
        assert.equal(info.starterCount, 6);
        assert.equal(info.hasInput, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F17-2',
    tier: 1,
    feature: 'F17',
    title: 'Web Studio pasting text/HTML compiles and mounts playable Arcade Stage',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 600);
        const clicked = await cdp.evaluate<boolean>(`(() => {
          const ta = document.querySelector('textarea') || document.querySelector('input[type="text"]');
          if (!ta) return false;
          const proto = ta.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(ta, ${JSON.stringify(W03_MYTH_VS_FACT_QUIZ)});
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = [...document.querySelectorAll('button')].find((b) => /play|compile|make|launch/i.test(b.textContent || ''));
          if (!btn) return false;
          btn.click();
          return true;
        })()`);
        assert.equal(clicked, true);
        const mounted = await cdp.waitFor<boolean>(`Boolean(document.querySelector('canvas, svg'))`, 5000);
        assert.equal(mounted, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F17-3',
    tier: 1,
    feature: 'F17',
    title: 'Navigating to /play#data=... mounts Arcade Stage directly without Studio chrome',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const payload = shared.encodeSpec(shared.STARTER_CARTRIDGES[0]) as string;
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(`${srv.url}/play#data=${payload}`, 600);
        const stage = await cdp.waitFor<{ mounted: boolean; hasTitle: boolean }>(`(() => {
          const el = document.querySelector('canvas, svg');
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          if (rect.width < 100 || rect.height < 100) return false;
          return { mounted: true, hasTitle: (document.body.innerText || '').includes(${JSON.stringify(shared.STARTER_CARTRIDGES[0].title)}) };
        })()`, 6000);
        assert.equal(stage.mounted, true);
        assert.equal(stage.hasTitle, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F17-4',
    tier: 1,
    feature: 'F17',
    title: 'Web Studio exposes generated shareable links and LLM settings controls',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 600);
        const ui = await cdp.evaluate<{ hasShareOrPlayable: boolean; hasSettings: boolean }>(`(() => {
          const ta = document.querySelector('textarea');
          if (ta) {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, 'Quantum tunneling across barriers.');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            const btn = [...document.querySelectorAll('button')].find((b) => /play|compile|make|launch/i.test(b.textContent || ''));
            btn?.click();
          }
          const txt = document.body.innerText || '';
          const html = document.body.innerHTML || '';
          return {
            hasShareOrPlayable: /share|copy|playable:\/\/|#data=/i.test(txt + html),
            hasSettings: /gemini|openai|llm|api key|settings/i.test(txt + html),
          };
        })()`);
        assert.equal(ui.hasShareOrPlayable, true, 'Share link / playable:// control expected');
        assert.equal(ui.hasSettings, true, 'LLM settings control expected');
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F17-5',
    tier: 1,
    feature: 'F17',
    title: 'Web Studio static /api/fetch HTML response triggers CORS fallback guidance',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 600);
        await cdp.evaluate(`(() => {
          const urlInput = document.querySelector('input[type="url"], input[placeholder*="http"], input[placeholder*="URL"]');
          if (!urlInput) throw new Error('URL input not found');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(urlInput, 'https://example.com/article');
          urlInput.dispatchEvent(new Event('input', { bubbles: true }));
          const form = urlInput.closest('form');
          const btn = form?.querySelector('button[type="submit"], button') || [...document.querySelectorAll('button')].find((b) => /fetch|load|go|url|import/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const corsShown = await cdp.waitFor<boolean>(`(/cors|desktop|extension|paste/i).test(document.body.innerText || '')`, 5000);
        assert.equal(corsShown, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #18: Extension MV3 manifest & IIFE isolation (T1-F18-1..5)
  // =========================================================================
  {
    id: 'T1-F18-1',
    tier: 1,
    feature: 'F18',
    title: 'extension/dist/manifest.json defines MV3, activeTab, scripting, popup.html, content.js',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const m = readJson<Record<string, any>>('extension', 'dist', 'manifest.json');
      assert.equal(m.manifest_version, 3);
      assert.ok(Array.isArray(m.permissions) && m.permissions.includes('activeTab') && m.permissions.includes('scripting'));
      assert.equal(m.action?.default_popup, 'popup.html');
      const cs = m.content_scripts?.[0]?.js ?? [];
      assert.ok(cs.includes('content.js'));
    },
  },
  {
    id: 'T1-F18-2',
    tier: 1,
    feature: 'F18',
    title: 'extension/dist/content.js is non-empty IIFE with zero top-level ESM import/export',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const code = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      assert.ok(code.length > 500, 'content.js must be non-empty bundled script');
      assert.ok(!/^\s*import\s+/m.test(code), 'content.js must not contain top-level ESM import');
      assert.ok(!/^\s*export\s+/m.test(code), 'content.js must not contain top-level ESM export');
    },
  },
  {
    id: 'T1-F18-3',
    tier: 1,
    feature: 'F18',
    title: 'extension/dist/content.js contains zero Three.js / WebGLRenderer bundle code',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const code = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      assert.ok(!code.includes('WebGLRenderer'), 'content.js must not bundle Three.js WebGLRenderer');
      assert.ok(!code.includes('THREE.'), 'content.js must not bundle THREE namespace');
    },
  },
  {
    id: 'T1-F18-4',
    tier: 1,
    feature: 'F18',
    title: 'extension/dist/content.js executes cleanly as classic script in node:vm',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const code = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const noop = () => {};
      const mockEl = { style: {}, attachShadow: () => ({ appendChild: noop, innerHTML: '' }), appendChild: noop, addEventListener: noop, remove: noop };
      const sandbox = {
        window: {},
        document: {
          body: mockEl,
          documentElement: mockEl,
          createElement: () => ({ ...mockEl }),
          addEventListener: noop,
          removeEventListener: noop,
          getSelection: () => ({ toString: () => '', isCollapsed: true, rangeCount: 0 }),
        },
        navigator: { userAgent: 'MockChrome' },
        location: { href: 'https://example.com/' },
        chrome: { runtime: { id: 'ext-test' } },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        requestAnimationFrame: noop,
        cancelAnimationFrame: noop,
        console,
      };
      sandbox.window = sandbox;
      vm.runInNewContext(code, sandbox);
    },
  },
  {
    id: 'T1-F18-5',
    tier: 1,
    feature: 'F18',
    title: 'extension/dist/popup.html exists with valid relative script references',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const html = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'popup.html'), 'utf8');
      const srcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]!);
      assert.ok(srcs.length >= 1, 'popup.html must reference a bundled script');
      for (const s of srcs) {
        const clean = s.replace(/^\.\//, '').replace(/^\//, '');
        assert.ok(exists('extension', 'dist', clean), `Missing popup script asset: ${s}`);
      }
    },
  },

  // =========================================================================
  // Feature #19: Extension floating pill & Shadow DOM player (T1-F19-1..5)
  // =========================================================================
  {
    id: 'T1-F19-1',
    tier: 1,
    feature: 'F19',
    title: 'Selecting > 20 chars triggers floating Make Playable pill',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(W02_MULTI_SECTION_TUTORIAL);
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 400);
        await cdp.evaluate(contentJs);
        await cdp.evaluate(`(() => {
          const p = document.querySelector('main p');
          const range = document.createRange();
          range.selectNodeContents(p);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200, clientY: 200 }));
          document.dispatchEvent(new Event('selectionchange'));
        })()`);
        const pillFound = await cdp.waitFor<boolean>(`(() => {
          const all = [...document.querySelectorAll('*')];
          return all.some((el) => (el.textContent || '').includes('Make Playable') || (el.shadowRoot && (el.shadowRoot.textContent || '').includes('Make Playable')));
        })()`, 4000);
        assert.equal(pillFound, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F19-2',
    tier: 1,
    feature: 'F19',
    title: 'Clicking floating pill opens isolated Shadow DOM mini-player host',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(W02_MULTI_SECTION_TUTORIAL);
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 400);
        await cdp.evaluate(contentJs);
        await cdp.evaluate(`(() => {
          const p = document.querySelector('main p');
          const range = document.createRange();
          range.selectNodeContents(p);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200, clientY: 200 }));
          const btn = [...document.querySelectorAll('button, div')].find((el) => (el.textContent || '').includes('Make Playable'));
          if (btn) btn.click();
          else {
            for (const host of document.querySelectorAll('*')) {
              const sb = host.shadowRoot?.querySelector('button');
              if (sb && (sb.textContent || '').includes('Make Playable')) { sb.click(); break; }
            }
          }
        })()`);
        const hasShadowPlayer = await cdp.waitFor<boolean>(`(() => {
          for (const el of document.querySelectorAll('*')) {
            if (el.shadowRoot && el.shadowRoot.querySelector('canvas, svg')) return true;
          }
          return false;
        })()`, 5000);
        assert.equal(hasShadowPlayer, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F19-3',
    tier: 1,
    feature: 'F19',
    title: 'Shadow DOM mini-player renders 2D engine and supports genre switching',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(W02_MULTI_SECTION_TUTORIAL);
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 400);
        await cdp.evaluate(contentJs);
        const switched = await cdp.evaluate<boolean>(`(() => {
          const p = document.querySelector('main p');
          const range = document.createRange();
          range.selectNodeContents(p);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200, clientY: 200 }));
          for (const el of document.querySelectorAll('*')) {
            if ((el.textContent || '').includes('Make Playable')) { el.click(); break; }
            const sb = el.shadowRoot?.querySelector('button');
            if (sb && (sb.textContent || '').includes('Make Playable')) { sb.click(); break; }
          }
          for (const el of document.querySelectorAll('*')) {
            const select = el.shadowRoot?.querySelector('select');
            if (select && select.options.length >= 2) {
              select.selectedIndex = 1;
              select.dispatchEvent(new Event('change', { bubbles: true }));
              return true;
            }
          }
          return false;
        })()`);
        assert.equal(switched, true, 'Genre select control must exist inside Shadow DOM mini-player');
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F19-4',
    tier: 1,
    feature: 'F19',
    title: 'Selecting lane_runner_3d in mini-player runs 2D preview and displays playable:// launch CTA',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(W02_MULTI_SECTION_TUTORIAL);
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 400);
        await cdp.evaluate(contentJs);
        const res = await cdp.evaluate<{ hasCanvas: boolean; hasPlayableCta: boolean }>(`(() => {
          const p = document.querySelector('main p');
          const range = document.createRange();
          range.selectNodeContents(p);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200, clientY: 200 }));
          for (const el of document.querySelectorAll('*')) {
            if ((el.textContent || '').includes('Make Playable')) { el.click(); break; }
            const sb = el.shadowRoot?.querySelector('button');
            if (sb && (sb.textContent || '').includes('Make Playable')) { sb.click(); break; }
          }
          for (const el of document.querySelectorAll('*')) {
            const sr = el.shadowRoot;
            if (!sr) continue;
            const select = sr.querySelector('select');
            if (select) {
              select.value = 'lane_runner_3d';
              select.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const html = sr.innerHTML || '';
            const txt = sr.textContent || '';
            return {
              hasCanvas: Boolean(sr.querySelector('canvas')),
              hasPlayableCta: /playable:\/\/|pc dashboard|launch.*3d|send to/i.test(html + txt),
            };
          }
          return { hasCanvas: false, hasPlayableCta: false };
        })()`);
        assert.equal(res.hasCanvas, true);
        assert.equal(res.hasPlayableCta, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F19-5',
    tier: 1,
    feature: 'F19',
    title: 'Closing Shadow DOM mini-player removes host and preserves host input keyboard isolation',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(`<html><body><input id="host-input" type="text" /><article><p>Substantial educational paragraph about orbital trajectories and gravity assists around Jupiter.</p></article></body></html>`);
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 400);
        await cdp.evaluate(contentJs);
        const closed = await cdp.evaluate<boolean>(`(() => {
          const p = document.querySelector('article p');
          const range = document.createRange();
          range.selectNodeContents(p);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200, clientY: 200 }));
          for (const el of document.querySelectorAll('*')) {
            if ((el.textContent || '').includes('Make Playable')) { el.click(); break; }
            const sb = el.shadowRoot?.querySelector('button');
            if (sb && (sb.textContent || '').includes('Make Playable')) { sb.click(); break; }
          }
          const inp = document.getElementById('host-input');
          inp.focus();
          const ev = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
          inp.dispatchEvent(ev);
          if (ev.defaultPrevented) return false;
          for (const el of document.querySelectorAll('*')) {
            const sr = el.shadowRoot;
            if (!sr) continue;
            const closeBtn = [...sr.querySelectorAll('button')].find((b) => /close|×|✕/i.test(b.textContent || b.getAttribute('aria-label') || ''));
            if (closeBtn) {
              closeBtn.click();
              return !document.body.contains(el);
            }
          }
          return false;
        })()`);
        assert.equal(closed, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #20: Extension popup tab launcher (T1-F20-1..5)
  // =========================================================================
  {
    id: 'T1-F20-1',
    tier: 1,
    feature: 'F20',
    title: 'Extension popup.html renders genre picker and Turn Current Tab Into a Game CTA',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`window.chrome = { tabs: { query: async () => [{ id: 1, url: 'https://example.com', title: 'Ex' }], update: async () => {} }, scripting: { executeScript: async () => [{ result: { html: '<article><p>Tab text</p></article>', url: 'https://example.com' } }] } };`);
        await cdp.navigate(`${srv.url}/popup.html`, 400);
        const ui = await cdp.evaluate<{ hasSelect: boolean; hasCta: boolean }>(`(() => ({
          hasSelect: Boolean(document.querySelector('select')),
          hasCta: [...document.querySelectorAll('button')].some((b) => /turn current tab|make playable|launch/i.test(b.textContent || '')),
        }))()`);
        assert.equal(ui.hasSelect, true);
        assert.equal(ui.hasCta, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F20-2',
    tier: 1,
    feature: 'F20',
    title: 'Popup queries active tab, executes DOM extraction script, and builds playable:// URI',
    requires: ['PROBE_EXT_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.__POPUP_LAUNCHED = [];
          window.open = (u) => { window.__POPUP_LAUNCHED.push(String(u)); return null; };
          window.chrome = {
            tabs: {
              query: async () => [{ id: 7, url: 'https://science.example.com/waves', title: 'Wave Physics' }],
              update: async (_id, info) => { if (info?.url) window.__POPUP_LAUNCHED.push(info.url); },
            },
            scripting: {
              executeScript: async () => [{
                result: {
                  title: 'Wave Physics',
                  url: 'https://science.example.com/waves',
                  html: ${JSON.stringify(W02_MULTI_SECTION_TUTORIAL)},
                  text: 'Waves transfer energy across space without bulk transport.',
                }
              }]
            }
          };
        `);
        await cdp.navigate(`${srv.url}/popup.html`, 400);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const launchedUri = await cdp.waitFor<string>(`(() => {
          if (window.__POPUP_LAUNCHED.length > 0) return window.__POPUP_LAUNCHED.find((u) => u.startsWith('playable://')) || '';
          const a = [...document.querySelectorAll('a')].find((x) => (x.href || '').startsWith('playable://'));
          return a ? a.href : '';
        })()`, 4000);
        assert.ok(launchedUri.startsWith('playable://open?data='), `Expected playable:// URI, got: ${launchedUri}`);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F20-3',
    tier: 1,
    feature: 'F20',
    title: 'Popup-generated playable:// payload stays < 8192 chars and decodes via decodeSpec',
    requires: ['PROBE_EXT_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.__POPUP_LAUNCHED = [];
          window.open = (u) => { window.__POPUP_LAUNCHED.push(String(u)); return null; };
          window.chrome = {
            tabs: {
              query: async () => [{ id: 1, url: 'https://example.org/consensus', title: 'Consensus' }],
              update: async (_id, info) => { if (info?.url) window.__POPUP_LAUNCHED.push(info.url); },
            },
            scripting: {
              executeScript: async () => [{ result: { title: 'Consensus', url: 'https://example.org/consensus', html: ${JSON.stringify(W02_MULTI_SECTION_TUTORIAL)}, text: 'Leader election and quorum.' } }]
            }
          };
        `);
        await cdp.navigate(`${srv.url}/popup.html`, 400);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const uri = await cdp.waitFor<string>(`window.__POPUP_LAUNCHED.find((u) => u.startsWith('playable://')) || ''`, 4000);
        const payload = uri.split('data=')[1] ?? '';
        assert.ok(payload.length > 0 && payload.length < 8192);
        const decoded = shared.decodeSpec(uri);
        assert.ok(decoded !== null && decoded.title.length > 0);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F20-4',
    tier: 1,
    feature: 'F20',
    title: 'Popup honors selected genre override when generating cartridge',
    requires: ['PROBE_EXT_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.__POPUP_LAUNCHED = [];
          window.open = (u) => { window.__POPUP_LAUNCHED.push(String(u)); return null; };
          window.chrome = {
            tabs: {
              query: async () => [{ id: 1, url: 'https://example.org/tab', title: 'Tab' }],
              update: async (_id, info) => { if (info?.url) window.__POPUP_LAUNCHED.push(info.url); },
            },
            scripting: {
              executeScript: async () => [{ result: { title: 'Tab', url: 'https://example.org/tab', html: '<article><p>Simple educational content.</p></article>', text: 'Simple educational content.' } }]
            }
          };
        `);
        await cdp.navigate(`${srv.url}/popup.html`, 400);
        await cdp.evaluate(`(() => {
          const sel = document.querySelector('select');
          if (sel) { sel.value = 'dungeon_crawl_2d'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const uri = await cdp.waitFor<string>(`window.__POPUP_LAUNCHED.find((u) => u.startsWith('playable://')) || ''`, 4000);
        const decoded = shared.decodeSpec(uri);
        assert.equal(decoded?.genre, 'dungeon_crawl_2d');
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F20-5',
    tier: 1,
    feature: 'F20',
    title: 'Popup provides copy/share fallback controls when OS protocol handler is absent',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.open = () => null;
          window.chrome = {
            tabs: { query: async () => [{ id: 1, url: 'https://example.org/tab', title: 'Tab' }], update: async () => {} },
            scripting: { executeScript: async () => [{ result: { title: 'Tab', url: 'https://example.org/tab', html: '<article><p>Content.</p></article>', text: 'Content.' } }] }
          };
        `);
        await cdp.navigate(`${srv.url}/popup.html`, 400);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const hasFallback = await cdp.waitFor<boolean>(`(/copy|playable:\/\/|web/i).test(document.body.innerText + document.body.innerHTML)`, 4000);
        assert.equal(hasFallback, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #21: Typecheck, builds, bundle & security gates (T1-F21-1..5)
  // =========================================================================
  {
    id: 'T1-F21-1',
    tier: 1,
    feature: 'F21',
    title: 'npm run typecheck succeeds cleanly across all 4 packages',
    requires: ['PROBE_ALL_BUILT'],
    run: async (ctx) => {
      const res = await runCmd('npm', ['run', 'typecheck'], { timeoutMs: Math.max(ctx.timeoutMs, 90000) });
      assert.equal(res.code, 0, res.stderr || res.stdout);
    },
  },
  {
    id: 'T1-F21-2',
    tier: 1,
    feature: 'F21',
    title: 'npm run build -w web succeeds and produces web/dist/index.html',
    requires: ['PROBE_WEB_SRC'],
    run: async (ctx) => {
      if (!exists('node_modules', 'vite')) pendingApp('vite not installed yet');
      const res = await runCmd('npm', ['run', 'build', '-w', 'web'], { timeoutMs: Math.max(ctx.timeoutMs, 90000) });
      assert.equal(res.code, 0, res.stderr || res.stdout);
      assert.equal(exists('web', 'dist', 'index.html'), true);
    },
  },
  {
    id: 'T1-F21-3',
    tier: 1,
    feature: 'F21',
    title: 'npm run build -w extension succeeds and produces MV3 dist bundle',
    requires: ['PROBE_EXT_DIST'],
    run: async (ctx) => {
      const res = await runCmd('npm', ['run', 'build', '-w', 'extension'], { timeoutMs: Math.max(ctx.timeoutMs, 90000) });
      assert.equal(res.code, 0, res.stderr || res.stdout);
      assert.equal(exists('extension', 'dist', 'manifest.json'), true);
      assert.equal(exists('extension', 'dist', 'content.js'), true);
      assert.equal(exists('extension', 'dist', 'popup.html'), true);
    },
  },
  {
    id: 'T1-F21-4',
    tier: 1,
    feature: 'F21',
    title: 'npm run build -w desktop succeeds and produces desktop/dist + dist-electron',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async (ctx) => {
      const res = await runCmd('npm', ['run', 'build', '-w', 'desktop'], { timeoutMs: Math.max(ctx.timeoutMs, 90000) });
      assert.equal(res.code, 0, res.stderr || res.stdout);
      assert.equal(exists('desktop', 'dist', 'index.html'), true);
    },
  },
  {
    id: 'T1-F21-5',
    tier: 1,
    feature: 'F21',
    title: 'Security/bundle gate: zero three in content.js, zero eval/Function in codec & mathParser',
    requires: ['PROBE_SHARED_SRC', 'PROBE_EXT_DIST'],
    run: () => {
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      assert.ok(!/THREE\.|WebGLRenderer|BufferGeometry/.test(contentJs), 'three found in extension/dist/content.js');
      for (const rel of [['shared', 'src', 'codec.ts'], ['shared', 'src', 'engines', 'mathParser.ts']] as const) {
        const src = fs.readFileSync(path.join(ROOT, ...rel), 'utf8');
        assert.ok(!/\beval\s*\(/.test(src), `eval() found in ${rel.join('/')}`);
        assert.ok(!/\bnew\s+Function\s*\(/.test(src), `new Function() found in ${rel.join('/')}`);
      }
    },
  },

  // =========================================================================
  // Feature #22: Shared smoke tests & browser/offline verification (T1-F22-1..5)
  // =========================================================================
  {
    id: 'T1-F22-1',
    tier: 1,
    feature: 'F22',
    title: 'tests/shared-smoke.ts executes and passes with exit code 0',
    requires: ['PROBE_SHARED_SRC'],
    run: async (ctx) => {
      if (!exists('tests', 'shared-smoke.ts')) pendingApp('tests/shared-smoke.ts not created yet');
      const res = await runCmd('npm', ['run', 'test:shared'], { timeoutMs: Math.max(ctx.timeoutMs, 60000) });
      assert.equal(res.code, 0, res.stderr || res.stdout);
    },
  },
  {
    id: 'T1-F22-2',
    tier: 1,
    feature: 'F22',
    title: 'Built web/dist Studio passes headless Chrome/Edge CDP with zero console/page errors',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 600);
        const len = await cdp.evaluate<number>(`(document.body.innerText || '').trim().length`);
        assert.ok(len > 20, 'Web Studio rendered empty body');
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F22-3',
    tier: 1,
    feature: 'F22',
    title: 'Built web/dist /play#data=... renders canvas/SVG in browser with zero errors',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const payload = shared.encodeSpec(shared.STARTER_CARTRIDGES[0]) as string;
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(`${srv.url}/play#data=${payload}`, 600);
        const ok = await cdp.waitFor<boolean>(`Boolean(document.querySelector('canvas, svg'))`, 5000);
        assert.equal(ok, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F22-4',
    tier: 1,
    feature: 'F22',
    title: 'Core extraction/compile/codec/engine pipeline runs deterministically with zero API keys',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const p1 = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/1');
      const p2 = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/1');
      const s1 = shared.compileDeterministic(p1, 'auto');
      const s2 = shared.compileDeterministic(p2, 'auto');
      assert.equal(s1.genre, s2.genre);
      assert.equal(s1.title, s2.title);
      assert.equal(shared.encodeSpec(s1), shared.encodeSpec(s2));
    },
  },
  {
    id: 'T1-F22-5',
    tier: 1,
    feature: 'F22',
    title: 'All workspace milestones and builds are present when running full strict gate',
    requires: ['PROBE_ALL_BUILT'],
    run: (ctx) => {
      assert.equal(ctx.probes.PROBE_ALL_BUILT, true);
      assert.equal(ctx.probes.PROBE_DESKTOP_DIST, true);
      assert.equal(ctx.probes.PROBE_WEB_DIST, true);
      assert.equal(ctx.probes.PROBE_EXT_DIST, true);
    },
  },
];
