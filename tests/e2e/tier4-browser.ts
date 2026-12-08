import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  ROOT,
  loadShared,
  startLocalHttpServer,
  pendingApp,
} from './harness.ts';
import type { TestCase } from './harness.ts';
import { launchCdpBrowser, findBrowserBinary } from './lib/cdp.ts';
import { W01_SCIENTIFIC_FORMULA, W02_MULTI_SECTION_TUTORIAL } from './fixtures.ts';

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

export const tier4BrowserTests: TestCase[] = [
  {
    id: 'T4-B01',
    tier: 4,
    feature: 'F17',
    features: ['F17', 'F22'],
    title: 'Real Browser E2E: Built web/dist Studio boots cleanly with starters and zero console/page errors',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Headless Chrome/Edge binary not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 700);
        const state = await cdp.evaluate<{ text: string; starterHits: number }>(`(() => {
          const text = document.body.innerText || '';
          const titles = ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any) => s.title))};
          return { text, starterHits: titles.filter((t) => text.includes(t)).length };
        })()`);
        assert.ok(state.text.length > 50, 'Studio rendered empty text');
        assert.equal(state.starterHits, 6, 'Expected all 6 starter cartridges visible in Web Studio');
        assert.deepEqual(cdp.errors, [], `Browser errors detected: ${JSON.stringify(cdp.errors)}`);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T4-B02',
    tier: 4,
    feature: 'F22',
    features: ['F17', 'F10', 'F22'],
    title: 'Real Browser E2E: Web Studio paste W01/W02 -> compile -> playable canvas/SVG + keyboard input',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Headless Chrome/Edge binary not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 600);
        const submitted = await cdp.evaluate<boolean>(`(() => {
          const ta = document.querySelector('textarea') || document.querySelector('input[type="text"]');
          if (!ta) return false;
          const proto = ta.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(ta, ${JSON.stringify(W01_SCIENTIFIC_FORMULA)});
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = [...document.querySelectorAll('button')].find((b) => /play|compile|make|launch/i.test(b.textContent || ''));
          if (!btn) return false;
          btn.click();
          return true;
        })()`);
        assert.equal(submitted, true);
        const rect = await cdp.waitFor<{ width: number; height: number } | false>(`(() => {
          const el = document.querySelector('canvas, svg');
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return (r.width >= 200 && r.height >= 150) ? { width: r.width, height: r.height } : false;
        })()`, 6000);
        assert.ok(rect && rect.width >= 200 && rect.height >= 150, `Playable stage bounding rect too small: ${JSON.stringify(rect)}`);
        await cdp.dispatchKey(' ', 'Space');
        await cdp.dispatchKey('ArrowRight', 'ArrowRight');
        await cdp.dispatchKey('r', 'KeyR');
        await new Promise((r) => setTimeout(r, 200));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T4-B03',
    tier: 4,
    feature: 'F17',
    features: ['F16', 'F17', 'F22'],
    title: 'Real Browser E2E: Static web/dist /api/fetch HTML response displays CORS fallback guidance cleanly',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Headless Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 600);
        await cdp.evaluate(`(() => {
          const inp = document.querySelector('input[type="url"], input[placeholder*="http"], input[placeholder*="URL"]');
          if (!inp) throw new Error('URL input missing');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, 'https://example.com/article');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = [...document.querySelectorAll('button')].find((b) => /fetch|load|import|url/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const guidance = await cdp.waitFor<boolean>(`(/cors|desktop|extension|paste/i).test(document.body.innerText || '')`, 5000);
        assert.equal(guidance, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T4-B04',
    tier: 4,
    feature: 'F22',
    features: ['F05', 'F17', 'F22'],
    title: 'Real Browser E2E: Direct /play#data=... skips Studio and mounts playable Arcade Stage',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Headless Chrome/Edge not found');
      const shared = await loadShared('.');
      const starter = shared.STARTER_CARTRIDGES[0];
      const payload = shared.encodeSpec(starter) as string;
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(`${srv.url}/play#data=${payload}`, 600);
        const stage = await cdp.waitFor<{ width: number; height: number; hasTitle: boolean } | false>(`(() => {
          const el = document.querySelector('canvas, svg');
          if (!el) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 200 || r.height < 150) return false;
          return { width: r.width, height: r.height, hasTitle: (document.body.innerText || '').includes(${JSON.stringify(starter.title)}) };
        })()`, 6000);
        assert.ok(stage && stage.hasTitle, 'Direct /play#data=... must display cartridge title and mounted game');
        await cdp.dispatchKey('r', 'KeyR');
        await new Promise((r) => setTimeout(r, 200));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T4-B05',
    tier: 4,
    feature: 'F22',
    features: ['F15', 'F16', 'F18', 'F19', 'F20', 'F22'],
    title: 'Real Browser E2E: Vite /api/fetch + desktop/dist mock IPC + extension/dist Shadow DOM all pass with zero errors',
    requires: ['PROBE_ALL_BUILT'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Headless Chrome/Edge not found');
      const shared = await loadShared('.');

      // 1) Vite dev /api/fetch against local HTML fixture server
      const fixtureSrv = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html');
        res.end(W02_MULTI_SECTION_TUTORIAL);
      });
      const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
      const viteProc = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '0'], { cwd: path.join(ROOT, 'web'), stdio: ['ignore', 'pipe', 'pipe'] });
      let viteOut = '';
      try {
        const viteUrl = await new Promise<string>((resolve, reject) => {
          const t = setTimeout(() => reject(new Error(viteOut)), 20000);
          viteProc.stdout?.on('data', (d: Buffer) => {
            viteOut += d.toString('utf8').replace(/\x1b\[[0-9;]*m/g, '');
            const m = viteOut.match(/https?:\/\/127\.0\.0\.1:\d+/);
            if (m?.[0]) { clearTimeout(t); resolve(m[0]); }
          });
        });
        const fetchRes = await fetch(`${viteUrl}/api/fetch?url=${encodeURIComponent(fixtureSrv.url)}`);
        const fetchJson = (await fetchRes.json()) as { ok: boolean; html: string };
        assert.equal(fetchJson.ok, true);
        assert.ok(fetchJson.html.includes('Distributed Consensus Systems'));
      } finally {
        if (viteProc.pid && process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(viteProc.pid)], { stdio: 'ignore' });
        else viteProc.kill('SIGKILL');
      }

      // 2) desktop/dist in CDP with contract-mock window.arcadeApi
      const desktopSrv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.arcadeApi = {
            fetchUrl: async () => ({ ok: true, html: '', status: 200 }),
            getLibrary: async () => ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any, i: number) => ({ id: 'd' + i, spec: s, pinned: i === 0, createdAt: 1000, lastPlayedAt: 1000, playCount: 1 })))},
            saveToLibrary: async (s) => [{ id: 'new', spec: s, pinned: false, createdAt: 1000, lastPlayedAt: 1000, playCount: 1 }],
            togglePin: async () => [],
            deleteFromLibrary: async () => [],
            markPlayed: async () => [],
            getSettings: async () => ({ llm: { provider: 'none', apiKey: '' }, muted: false }),
            saveSettings: async () => {},
            getPendingDeepLink: async () => null,
            notifyRendererReady: async () => {},
            onDeepLink: () => () => {},
          };
        `);
        await cdp.navigate(desktopSrv.url, 600);
        const desktopOk = await cdp.evaluate<boolean>(`(document.body.innerText || '').includes(${JSON.stringify(shared.STARTER_CARTRIDGES[0].title)})`);
        assert.equal(desktopOk, true);

        // 3) extension/dist/content.js injected on W02 HTML fixture page
        const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
        await cdp.navigate(fixtureSrv.url, 400);
        await cdp.evaluate(contentJs);
        await cdp.evaluate(`(() => {
          const p = document.querySelector('main p');
          const r = document.createRange(); r.selectNodeContents(p);
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200, clientY: 200 }));
          for (const el of document.querySelectorAll('*')) {
            if ((el.textContent || '').includes('Make Playable')) { el.click(); break; }
            const sb = el.shadowRoot?.querySelector('button');
            if (sb && (sb.textContent || '').includes('Make Playable')) { sb.click(); break; }
          }
        })()`);
        const shadowMounted = await cdp.waitFor<boolean>(`(() => {
          for (const el of document.querySelectorAll('*')) {
            if (el.shadowRoot?.querySelector('canvas, svg')) return true;
          }
          return false;
        })()`, 4000);
        assert.equal(shadowMounted, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await desktopSrv.close();
        await fixtureSrv.close();
      }
    },
  },
];
