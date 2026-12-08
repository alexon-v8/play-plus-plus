import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  ROOT,
  loadShared,
  installDomHarness,
  startLocalHttpServer,
  runDesktopContract,
  pendingApp,
  createAndMountEngine,
  getPaletteFromSpec,
} from './harness.ts';
import type { TestCase } from './harness.ts';
import { launchCdpBrowser, findBrowserBinary } from './lib/cdp.ts';
import {
  W01_SCIENTIFIC_FORMULA,
  W02_MULTI_SECTION_TUTORIAL,
  W03_MYTH_VS_FACT_QUIZ,
  W04_MEDIA_ARTICLE_OG_IMAGE,
  W05_RHYTHM_TIMELINE_LIST,
  buildOversizedSpecInput,
} from './fixtures.ts';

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
    if (!api) throw new Error('window.arcadeApi was not exposed');
  `;
}

function createStaticSpaServer(distDir: string) {
  const mime: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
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

export const tier3PairwiseTests: TestCase[] = [
  {
    id: 'T3-01',
    tier: 3,
    feature: 'F04',
    features: ['F04', 'F06', 'F05'],
    title: 'extractFromHtml -> autoPickGenre -> compileDeterministic -> encodeSpec -> decodeSpec',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/raft');
      const genre = shared.autoPickGenre(page);
      const spec = shared.compileDeterministic(page, genre);
      const enc = shared.encodeSpec(spec) as string;
      assert.ok(enc.length < 8192);
      const dec = shared.decodeSpec(enc);
      assert.ok(dec && dec.genre === spec.genre && dec.title === spec.title);
      assert.deepEqual(getPaletteFromSpec(dec), getPaletteFromSpec(spec));
      assert.ok(Array.isArray(dec.takeaways) && dec.takeaways.length > 0);
    },
  },
  {
    id: 'T3-02',
    tier: 3,
    feature: 'F05',
    features: ['F04', 'F06', 'F05'],
    title: 'extractFromText -> deriveTheme -> compileDeterministic -> buildShareLinks -> decodeSpec',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText('Superconductors exhibit zero electrical resistance below critical temperatures.', 'Superconductors');
      const theme = shared.deriveTheme(page);
      assert.ok(theme);
      const spec = shared.compileDeterministic(page, 'auto');
      const links = shared.buildShareLinks(spec, 'https://arcade.example.com');
      const d1 = shared.decodeSpec(links.playableUri);
      const d2 = shared.decodeSpec(links.webUrl);
      assert.ok(d1 && d2);
      assert.equal(d1.genre, d2.genre);
      assert.equal(d1.title, d2.title);
    },
  },
  {
    id: 'T3-03',
    tier: 3,
    feature: 'F10',
    features: ['F04', 'F06', 'F10'],
    title: 'HTML -> compileDeterministic(platformer_2d) -> mountGameEngine + 60 frames + Arrow/Space/Shift',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const spec = shared.compileDeterministic(shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL), 'platformer_2d');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { onScoreChange: () => {} });
        h.dispatchKey('ArrowRight', 'keydown');
        h.dispatchKey('Space', 'keydown');
        h.dispatchKey('Shift', 'keydown', { shiftKey: true });
        h.stepFrames(60);
        h.dispatchKey('ArrowRight', 'keyup');
        assert.ok(h.canvasCalls.length > 20);
        inst.destroy();
        assert.equal(h.activeRafCount(), 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T3-04',
    tier: 3,
    feature: 'F07',
    features: ['F04', 'F06', 'F07', 'F10'],
    title: 'HTML -> compileDeterministic(rhythm_runner_2d) -> mountGameEngine + pause/resume/restart',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const spec = shared.compileDeterministic(shared.extractFromHtml(W05_RHYTHM_TIMELINE_LIST), 'rhythm_runner_2d');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { muted: false });
        h.stepFrames(20);
        h.dispatchKey('Space', 'keydown');
        h.stepFrames(20);
        inst.pause();
        inst.resume();
        inst.restart();
        h.stepFrames(15);
        inst.destroy();
        assert.equal(h.activeRafCount(), 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T3-05',
    tier: 3,
    feature: 'F10',
    features: ['F04', 'F06', 'F10'],
    title: 'HTML with og:image -> lane_runner_3d mounts cleanly with WebGL present and WebGL absent',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const spec = shared.compileDeterministic(
        shared.extractFromHtml(W04_MEDIA_ARTICLE_OG_IMAGE, 'https://ocean.example.com/article'),
        'lane_runner_3d'
      );
      for (const webgl of [true, false]) {
        const h = installDomHarness({ webgl });
        try {
          const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { muted: true });
          h.stepFrames(20);
          h.dispatchKey('ArrowLeft', 'keydown');
          h.dispatchKey('ArrowRight', 'keydown');
          h.stepFrames(10);
          inst.destroy();
          assert.equal(h.activeRafCount(), 0);
        } finally {
          h.cleanup();
        }
      }
    },
  },
  {
    id: 'T3-06',
    tier: 3,
    feature: 'F10',
    features: ['F04', 'F06', 'F10'],
    title: 'Multi-section HTML -> dungeon_crawl_2d -> mountGameEngine + WASD movement + destroy',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const spec = shared.compileDeterministic(shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL), 'dungeon_crawl_2d');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, {});
        for (const k of ['w', 'd', 's', 'a']) {
          h.dispatchKey(k, 'keydown');
          h.stepFrames(10);
          h.dispatchKey(k, 'keyup');
        }
        assert.ok(h.canvasCalls.length > 10);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T3-07',
    tier: 3,
    feature: 'F08',
    features: ['F04', 'F06', 'F08', 'F10'],
    title: 'Myth/Fact HTML -> concept_blaster -> mountGameEngine + blaster firing',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const spec = shared.compileDeterministic(shared.extractFromHtml(W03_MYTH_VS_FACT_QUIZ), 'concept_blaster');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { onScoreChange: () => {} });
        h.stepFrames(10);
        h.dispatchKey('Space', 'keydown');
        h.stepFrames(30);
        assert.ok(h.canvasCalls.length > 10);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T3-08',
    tier: 3,
    feature: 'F09',
    features: ['F04', 'F09', 'F10'],
    title: 'Formula HTML -> explorable_toy -> mathParser curves + slider input updates',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const spec = shared.compileDeterministic(shared.extractFromHtml(W01_SCIENTIFIC_FORMULA), 'explorable_toy');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { onTakeaway: () => {} });
        const sliders = h.container.querySelectorAll('input[type="range"]');
        assert.ok(sliders.length >= 1);
        sliders[0].value = '4';
        sliders[0].dispatchEvent(new globalThis.Event('input'));
        h.stepFrames(5);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T3-09',
    tier: 3,
    feature: 'F02',
    features: ['F02', 'F06', 'F10'],
    title: 'All 6 compiled genres mount via three-free mount2DEngine + 30 frames + restart + destroy',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness({ webgl: false });
      try {
        const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL);
        for (const g of ['platformer_2d', 'rhythm_runner_2d', 'lane_runner_3d', 'dungeon_crawl_2d', 'concept_blaster', 'explorable_toy'] as const) {
          const spec = shared.compileDeterministic(page, g);
          const inst = createAndMountEngine(e2d.mount2DEngine, h.container, spec, { muted: true });
          h.stepFrames(30);
          inst.restart();
          h.stepFrames(5);
          inst.destroy();
        }
        assert.equal(h.activeRafCount(), 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T3-10',
    tier: 3,
    feature: 'F10',
    features: ['F07', 'F08', 'F10'],
    title: 'EngineInstance lifecycle stops RAF/audio/particles cleanly across pause/resume/restart/destroy',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, shared.STARTER_CARTRIDGES[0], {});
        h.stepFrames(30);
        inst.pause();
        const frozenCalls = h.canvasCalls.length;
        h.stepFrames(10);
        const drewPaused = h.canvasCalls.slice(frozenCalls).some((c) => c.op === 'fillText' && String(c.args[0]).includes('PAUSED'));
        assert.ok(h.canvasCalls.length === frozenCalls || drewPaused);
        inst.resume();
        h.stepFrames(10);
        assert.ok(h.canvasCalls.length > frozenCalls);
        inst.restart();
        inst.destroy();
        assert.equal(h.activeRafCount(), 0);
        assert.equal(h.listenerCount(), 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T3-11',
    tier: 3,
    feature: 'F06',
    features: ['F06', 'F05', 'F10'],
    title: 'compileWithLlm (OpenAI mock + 500 fallback) -> encodeSpec -> mountGameEngine',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const page = shared.extractFromText('Laser cooling slows atoms using photon momentum.', 'Laser Cooling');
      const mockSpec = shared.compileDeterministic(page, 'concept_blaster');
      mockSpec.title = 'LLM Laser Blaster';

      let mode: 'ok' | 'err' = 'ok';
      const srv = await startLocalHttpServer((_req, res) => {
        if (mode === 'err') {
          res.statusCode = 500;
          res.end('fail');
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockSpec) } }] }));
      });
      const h = installDomHarness();
      try {
        const s1 = await shared.compileWithLlm(page, 'auto', { provider: 'openai', apiKey: 'k', baseUrl: `${srv.url}/v1` });
        assert.ok(shared.encodeSpec(s1).length < 8192);
        const i1 = createAndMountEngine(engines.mountGameEngine, h.container, s1, {});
        h.stepFrames(10);
        i1.destroy();

        mode = 'err';
        const s2 = await shared.compileWithLlm(page, 'platformer_2d', { provider: 'openai', apiKey: 'k', baseUrl: `${srv.url}/v1` });
        const i2 = createAndMountEngine(engines.mountGameEngine, h.container, s2, {});
        h.stepFrames(10);
        i2.destroy();
      } finally {
        h.cleanup();
        await srv.close();
      }
    },
  },
  {
    id: 'T3-12',
    tier: 3,
    feature: 'F06',
    features: ['F06', 'F05'],
    title: 'compileWithLlm (Gemini REST mock) -> buildShareLinks -> decodeSpec',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText('RNA polymerase transcribes DNA templates.', 'Transcription');
      const expected = shared.compileDeterministic(page, 'rhythm_runner_2d');
      expected.title = 'Gemini RNA Rhythm';
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(expected) }] } }] }));
      });
      try {
        const spec = await shared.compileWithLlm(page, 'auto', { provider: 'gemini', apiKey: 'gkey', baseUrl: srv.url });
        const links = shared.buildShareLinks(spec, 'https://play.local');
        const dec = shared.decodeSpec(links.playableUri);
        assert.ok(dec !== null && dec.genre === spec.genre);
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T3-13',
    tier: 3,
    feature: 'F12',
    features: ['F12', 'F04', 'F06', 'F13'],
    title: 'Desktop fetchUrl redirect -> extractFromHtml -> compileDeterministic -> saveToLibrary',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const srv = await startLocalHttpServer((req, res) => {
        if (req.url === '/old') {
          res.statusCode = 302;
          res.setHeader('location', '/new-article');
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html');
        res.end(W02_MULTI_SECTION_TUTORIAL);
      });
      try {
        const res = await runDesktopContract(`
          ${desktopBootPrelude()}
          const fetched = await api.fetchUrl(${JSON.stringify(srv.url + '/old')});
          return fetched;
        `);
        assert.equal(res.code, 0, res.stderr);
        assert.equal(res.result.ok, true);
        const page = shared.extractFromHtml(res.result.html, res.result.finalUrl);
        const spec = shared.compileDeterministic(page, 'auto');
        const saveRes = await runDesktopContract(`
          ${desktopBootPrelude()}
          const lib = await api.saveToLibrary(${JSON.stringify(spec)});
          return { count: lib.length, savedUrl: lib[0]?.spec?.sourceUrl ?? '' };
        `);
        assert.equal(saveRes.code, 0, saveRes.stderr);
        assert.equal(saveRes.result.count, 7);
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T3-14',
    tier: 3,
    feature: 'F13',
    features: ['F13', 'F11'],
    title: 'Fresh userData -> seed 6 starters -> pin starter -> save 50 items preserves pinned starter',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const base = shared.STARTER_CARTRIDGES[0];
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        let lib = await api.getLibrary();
        const pinnedId = lib[0].id;
        await api.togglePin(pinnedId);
        await api.saveSettings({ llm: { provider: 'none', apiKey: '' }, muted: true });
        for (let i = 0; i < 50; i++) {
          lib = await api.saveToLibrary(Object.assign({}, ${JSON.stringify(base)}, { title: 'Pairwise-' + i }));
        }
        const settings = await api.getSettings();
        return { len: lib.length, hasPinned: lib.some((e) => e.id === pinnedId && e.pinned), muted: settings.muted };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.ok(res.result.len <= 50);
      assert.equal(res.result.hasPinned, true);
      assert.equal(res.result.muted, true);
    },
  },
  {
    id: 'T3-15',
    tier: 3,
    feature: 'F14',
    features: ['F14', 'F05', 'F13'],
    title: 'Cold-start playable:// URI with Windows trailing slash buffers, decodes, and saves to library',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const deepUri = `${shared.buildShareLinks(shared.STARTER_CARTRIDGES[4], 'https://play.local').playableUri}/`;
      const res = await runDesktopContract(
        `
        ${desktopBootPrelude()}
        await api.notifyRendererReady();
        const p = await api.getPendingDeepLink();
        const sent = windows[0]?.webContents?.sent ?? [];
        const uri = p ?? sent.find((s) => String(s.args?.[0] ?? '').startsWith('playable://'))?.args?.[0];
        return { uri };
        `,
        { argv: [deepUri] }
      );
      assert.equal(res.code, 0, res.stderr);
      const dec = shared.decodeSpec(res.result.uri);
      assert.equal(dec?.genre, shared.STARTER_CARTRIDGES[4].genre);
    },
  },
  {
    id: 'T3-16',
    tier: 3,
    feature: 'F15',
    features: ['F14', 'F15'],
    title: 'desktop/dist receiving onDeepLink opens Arcade Stage and Esc returns to Dashboard',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const deepUri = shared.buildShareLinks(shared.STARTER_CARTRIDGES[0], 'https://play.local').playableUri;
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          const cbs = [];
          window.__TRIGGER = (u) => cbs.forEach((f) => f(u));
          window.arcadeApi = {
            fetchUrl: async () => ({ ok: false }),
            getLibrary: async () => ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any, i: number) => ({ id: 's' + i, spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 0 })))},
            saveToLibrary: async (s) => [{ id: 'new', spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 1 }],
            togglePin: async () => [],
            deleteFromLibrary: async () => [],
            markPlayed: async () => [],
            getSettings: async () => ({ llm: { provider: 'none', apiKey: '' }, muted: false }),
            saveSettings: async () => {},
            getPendingDeepLink: async () => null,
            notifyRendererReady: async () => {},
            onDeepLink: (fn) => { cbs.push(fn); return () => {}; },
          };
        `);
        await cdp.navigate(srv.url, 500);
        await cdp.evaluate(`window.__TRIGGER(${JSON.stringify(deepUri)})`);
        const mounted = await cdp.waitFor<boolean>(`Boolean(document.querySelector('canvas, svg'))`, 4000);
        assert.equal(mounted, true);
        await cdp.dispatchKey('Escape', 'Escape');
        await new Promise((r) => setTimeout(r, 200));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T3-17',
    tier: 3,
    feature: 'F15',
    features: ['F15', 'F13', 'F05'],
    title: 'desktop/dist Quick-Create saves cartridge and exposes valid share link',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.__LAST_SAVED = null;
          window.arcadeApi = {
            fetchUrl: async () => ({ ok: false }),
            getLibrary: async () => ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any, i: number) => ({ id: 's' + i, spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 0 })))},
            saveToLibrary: async (s) => { window.__LAST_SAVED = s; return [{ id: 'new', spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 1 }]; },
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
        await cdp.navigate(srv.url, 500);
        await cdp.evaluate(`(() => {
          const inp = document.querySelector('textarea, input');
          const proto = inp.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(inp, 'Thermodynamics conservation of energy.');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = [...document.querySelectorAll('button')].find((b) => /play|create|compile|make|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await cdp.waitFor(`Boolean(window.__LAST_SAVED)`, 4000);
        const saved = await cdp.evaluate<any>(`window.__LAST_SAVED`);
        const links = shared.buildShareLinks(saved, 'https://play.local');
        assert.ok(shared.decodeSpec(links.webUrl) !== null);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T3-18',
    tier: 3,
    feature: 'F16',
    features: ['F16', 'F04', 'F06'],
    title: 'Vite dev /api/fetch -> extractFromHtml -> compileDeterministic pipeline',
    requires: ['PROBE_WEB_SRC', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const target = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html');
        res.end(W03_MYTH_VS_FACT_QUIZ);
      });
      const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
      const proc = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '0'], { cwd: path.join(ROOT, 'web'), stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      try {
        const url = await new Promise<string>((resolve, reject) => {
          const t = setTimeout(() => reject(new Error(out)), 20000);
          proc.stdout?.on('data', (d: Buffer) => {
            out += d.toString('utf8').replace(/\x1b\[[0-9;]*m/g, '');
            const m = out.match(/https?:\/\/127\.0\.0\.1:\d+/);
            if (m?.[0]) { clearTimeout(t); resolve(m[0]); }
          });
        });
        const resp = await fetch(`${url}/api/fetch?url=${encodeURIComponent(target.url)}`);
        const json = (await resp.json()) as { ok: boolean; html: string; finalUrl: string };
        assert.equal(json.ok, true);
        const page = shared.extractFromHtml(json.html, json.finalUrl);
        const spec = shared.compileDeterministic(page, 'auto');
        assert.equal(spec.genre, 'concept_blaster');
      } finally {
        if (proc.pid && process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' });
        else proc.kill('SIGKILL');
        await target.close();
      }
    },
  },
  {
    id: 'T3-19',
    tier: 3,
    feature: 'F17',
    features: ['F17', 'F05', 'F10'],
    title: 'Web Studio compile -> share link /play#data=... -> opens directly in browser Arcade Stage',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const spec = shared.compileDeterministic(shared.extractFromHtml(W01_SCIENTIFIC_FORMULA), 'explorable_toy');
      const payload = shared.encodeSpec(spec) as string;
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(`${srv.url}/play#data=${payload}`, 500);
        const ok = await cdp.waitFor<boolean>(`Boolean(document.querySelector('canvas, svg')) && (document.body.innerText || '').includes(${JSON.stringify(spec.title)})`, 5000);
        assert.equal(ok, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T3-20',
    tier: 3,
    feature: 'F17',
    features: ['F17', 'F16'],
    title: 'Static web/dist /api/fetch HTML response triggers CORS guidance while Studio stays usable',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 500);
        await cdp.evaluate(`(() => {
          const inp = document.querySelector('input[type="url"], input[placeholder*="http"], input[placeholder*="URL"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, 'https://example.org/post');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = [...document.querySelectorAll('button')].find((b) => /fetch|load|import|url/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await cdp.waitFor(`(/cors|desktop|extension/i).test(document.body.innerText || '')`, 4000);
        // Studio textarea paste still works afterward
        await cdp.evaluate(`(() => {
          const ta = document.querySelector('textarea');
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, 'Fallback paste content after CORS notice.');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = [...document.querySelectorAll('button')].find((b) => /play|compile|make|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        assert.equal(await cdp.waitFor<boolean>(`Boolean(document.querySelector('canvas, svg'))`, 4000), true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T3-21',
    tier: 3,
    feature: 'F19',
    features: ['F19', 'F02', 'F05'],
    title: 'Extension content.js selection -> Shadow DOM mini-player -> lane_runner_3d 2D preview + playable:// CTA',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(W04_MEDIA_ARTICLE_OG_IMAGE);
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 400);
        await cdp.evaluate(contentJs);
        const ok = await cdp.evaluate<boolean>(`(() => {
          const p = document.querySelector('article p');
          const r = document.createRange(); r.selectNodeContents(p);
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 160, clientY: 160 }));
          for (const el of document.querySelectorAll('*')) {
            if ((el.textContent || '').includes('Make Playable')) { el.click(); break; }
            const sb = el.shadowRoot?.querySelector('button');
            if (sb && (sb.textContent || '').includes('Make Playable')) { sb.click(); break; }
          }
          for (const el of document.querySelectorAll('*')) {
            const sr = el.shadowRoot;
            if (!sr) continue;
            const sel = sr.querySelector('select');
            if (sel) { sel.value = 'lane_runner_3d'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
            return Boolean(sr.querySelector('canvas')) && /playable:\/\/|pc dashboard|3d/i.test(sr.innerHTML + sr.textContent);
          }
          return false;
        })()`);
        assert.equal(ok, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T3-22',
    tier: 3,
    feature: 'F20',
    features: ['F20', 'F04', 'F05', 'F14'],
    title: 'Extension popup extraction -> playable://open?data=... -> shared decodeSpec',
    requires: ['PROBE_EXT_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.__LAUNCHED = [];
          window.open = (u) => { window.__LAUNCHED.push(String(u)); return null; };
          window.chrome = {
            tabs: {
              query: async () => [{ id: 1, url: 'https://example.org/raft', title: 'Raft Guide' }],
              update: async (_id, info) => { if (info?.url) window.__LAUNCHED.push(info.url); },
            },
            scripting: { executeScript: async () => [{ result: { title: 'Raft Guide', url: 'https://example.org/raft', html: ${JSON.stringify(W02_MULTI_SECTION_TUTORIAL)}, text: 'Raft consensus.' } }] }
          };
        `);
        await cdp.navigate(`${srv.url}/popup.html`, 400);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const uri = await cdp.waitFor<string>(`window.__LAUNCHED.find((u) => u.startsWith('playable://')) || ''`, 4000);
        const decoded = shared.decodeSpec(`${uri}/`);
        assert.ok(decoded !== null && decoded.title.length > 0);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T3-23',
    tier: 3,
    feature: 'F11',
    features: ['F11', 'F05', 'F17'],
    title: 'All 6 STARTER_CARTRIDGES render non-zero canvas/SVG via /play#data=... in real browser',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        for (const s of shared.STARTER_CARTRIDGES) {
          const payload = shared.encodeSpec(s) as string;
          await cdp.navigate(`${srv.url}/play#data=${payload}`, 400);
          const rendered = await cdp.waitFor<boolean>(`(() => {
            const el = document.querySelector('canvas, svg');
            if (!el) return false;
            const r = el.getBoundingClientRect();
            return r.width >= 100 && r.height >= 100;
          })()`, 5000);
          assert.equal(rendered, true, `Starter ${s.genre} did not render in /play#data=...`);
        }
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T3-24',
    tier: 3,
    feature: 'F05',
    features: ['F04', 'F05', 'F06', 'F10'],
    title: 'Oversized 100 KB synthetic HTML -> extract -> compile -> encode (< 8 KB) -> decode -> mountGameEngine',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const huge = buildOversizedSpecInput();
      const page = shared.extractFromHtml(huge.html, 'https://example.com/massive');
      const spec = shared.compileDeterministic(page, 'platformer_2d');
      const enc = shared.encodeSpec(spec) as string;
      assert.ok(enc.length < 8192);
      const dec = shared.decodeSpec(enc);
      assert.ok(dec !== null);
      const h = installDomHarness();
      try {
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, dec, { muted: true });
        h.stepFrames(15);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
];
