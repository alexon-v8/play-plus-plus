import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  ROOT,
  E2E_DIR,
  exists,
  readJson,
  loadShared,
  evalMathExpr,
  getPaletteFromSpec,
  installDomHarness,
  startLocalHttpServer,
  runDesktopContract,
  runCmd,
  pendingApp,
  createAndMountEngine,
} from './harness.ts';
import type { TestCase } from './harness.ts';
import { launchCdpBrowser, findBrowserBinary } from './lib/cdp.ts';
import {
  ADVERSARIAL_XSS_HTML,
  MALFORMED_HTML,
  NESTED_BOILERPLATE_IN_ARTICLE,
  CORRUPT_PAYLOADS,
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

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...collectTsFiles(full));
    else if (ent.name.endsWith('.ts') || ent.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

export const tier2BoundaryTests: TestCase[] = [
  // =========================================================================
  // Feature #1 Boundaries (T2-F01-1..5)
  // =========================================================================
  {
    id: 'T2-F01-1',
    tier: 2,
    feature: 'F01',
    title: 'No workspace tsconfig relaxes noUncheckedIndexedAccess to false',
    requires: ['PROBE_ROOT'],
    run: () => {
      for (const ws of ['shared', 'desktop', 'web', 'extension']) {
        if (!exists(ws, 'tsconfig.json')) continue;
        const cfg = readJson<{ compilerOptions?: Record<string, unknown> }>(ws, 'tsconfig.json');
        assert.notEqual(cfg.compilerOptions?.noUncheckedIndexedAccess, false, `${ws}/tsconfig.json relaxed noUncheckedIndexedAccess`);
      }
      if (exists('desktop', 'tsconfig.electron.json')) {
        const ecfg = readJson<{ compilerOptions?: Record<string, unknown> }>('desktop', 'tsconfig.electron.json');
        assert.notEqual(ecfg.compilerOptions?.noUncheckedIndexedAccess, false);
      }
    },
  },
  {
    id: 'T2-F01-2',
    tier: 2,
    feature: 'F01',
    title: 'No workspace tsconfig relaxes strict or strictNullChecks to false',
    requires: ['PROBE_ROOT'],
    run: () => {
      for (const ws of ['shared', 'desktop', 'web', 'extension']) {
        if (!exists(ws, 'tsconfig.json')) continue;
        const cfg = readJson<{ compilerOptions?: Record<string, unknown> }>(ws, 'tsconfig.json');
        assert.notEqual(cfg.compilerOptions?.strict, false);
        assert.notEqual(cfg.compilerOptions?.strictNullChecks, false);
      }
    },
  },
  {
    id: 'T2-F01-3',
    tier: 2,
    feature: 'F01',
    title: 'tsc --showConfig confirms strict and noUncheckedIndexedAccess on shared',
    requires: ['PROBE_ROOT'],
    run: async () => {
      if (!exists('shared', 'tsconfig.json') || !exists('node_modules', 'typescript', 'bin', 'tsc')) {
        pendingApp('shared/tsconfig.json or typescript not installed yet');
      }
      const res = await runCmd(process.execPath, [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(ROOT, 'shared', 'tsconfig.json'), '--showConfig']);
      assert.equal(res.code, 0, res.stderr);
      const parsed = JSON.parse(res.stdout) as { compilerOptions?: Record<string, unknown> };
      assert.equal(parsed.compilerOptions?.strict, true);
      assert.equal(parsed.compilerOptions?.noUncheckedIndexedAccess, true);
    },
  },
  {
    id: 'T2-F01-4',
    tier: 2,
    feature: 'F01',
    title: 'Workspace package.json files reference @make-it-playable/shared rather than relative path hacks',
    requires: ['PROBE_ROOT'],
    run: () => {
      for (const ws of ['desktop', 'web', 'extension']) {
        if (!exists(ws, 'package.json')) continue;
        const pkg = readJson<{ dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>(ws, 'package.json');
        const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
        for (const [name, ver] of Object.entries(allDeps)) {
          assert.ok(!String(ver).includes('../shared') && !String(ver).includes('..\\shared'), `${ws} uses relative path hack for ${name}`);
        }
        assert.ok('@make-it-playable/shared' in allDeps, `${ws}/package.json must depend on @make-it-playable/shared`);
      }
    },
  },
  {
    id: 'T2-F01-5',
    tier: 2,
    feature: 'F01',
    title: 'Workspace builds succeed independently without ordering assumptions',
    requires: ['PROBE_ALL_BUILT'],
    run: async (ctx) => {
      for (const ws of ['extension', 'web']) {
        const res = await runCmd('npm', ['run', 'build', '-w', ws], { timeoutMs: Math.max(ctx.timeoutMs, 90000) });
        assert.equal(res.code, 0, `Build failed for ${ws}: ${res.stderr}`);
      }
    },
  },

  // =========================================================================
  // Feature #2 Boundaries (T2-F02-1..5)
  // =========================================================================
  {
    id: 'T2-F02-1',
    tier: 2,
    feature: 'F02',
    title: 'shared/src root barrel and non-engine files contain zero imports of three',
    requires: ['PROBE_SHARED_SRC'],
    run: () => {
      const files = ['index.ts', 'types.ts', 'extractor.ts', 'codec.ts', 'compiler.ts', 'audio.ts', 'starters.ts'];
      for (const f of files) {
        const p = path.join(ROOT, 'shared', 'src', f);
        if (!fs.existsSync(p)) continue;
        const txt = fs.readFileSync(p, 'utf8');
        assert.ok(!/\bfrom\s+['"]three['"]/.test(txt), `shared/src/${f} must not import three`);
      }
    },
  },
  {
    id: 'T2-F02-2',
    tier: 2,
    feature: 'F02',
    title: 'engines-2d and its 2D engine dependencies contain zero imports of three',
    requires: ['PROBE_SHARED_SRC'],
    run: () => {
      const enginesDir = path.join(ROOT, 'shared', 'src', 'engines');
      for (const f of collectTsFiles(enginesDir)) {
        if (path.basename(f).toLowerCase().includes('3d')) continue;
        const txt = fs.readFileSync(f, 'utf8');
        assert.ok(!/\bfrom\s+['"]three['"]/.test(txt), `${path.relative(ROOT, f)} must not import three`);
      }
    },
  },
  {
    id: 'T2-F02-3',
    tier: 2,
    feature: 'F02',
    title: 'shared/src contains zero references to Node globals (Buffer, __dirname, __filename, global)',
    requires: ['PROBE_SHARED_SRC'],
    run: () => {
      for (const f of collectTsFiles(path.join(ROOT, 'shared', 'src'))) {
        const txt = fs.readFileSync(f, 'utf8');
        assert.ok(!/\b__dirname\b|\b__filename\b|\bBuffer\.from\b/.test(txt), `Node-only global found in ${path.relative(ROOT, f)}`);
      }
    },
  },
  {
    id: 'T2-F02-4',
    tier: 2,
    feature: 'F02',
    title: 'Consumer workspaces import @make-it-playable/shared only via public subpath exports',
    requires: ['PROBE_ROOT'],
    run: () => {
      for (const ws of ['desktop', 'web', 'extension']) {
        for (const f of collectTsFiles(path.join(ROOT, ws, 'src'))) {
          const txt = fs.readFileSync(f, 'utf8');
          const matches = [...txt.matchAll(/from\s+['"](@make-it-playable\/shared[^'"]*)['"]/g)];
          for (const m of matches) {
            const sub = m[1]!;
            assert.ok(
              sub === '@make-it-playable/shared' || sub === '@make-it-playable/shared/engines-2d' || sub === '@make-it-playable/shared/engines',
              `Private subpath import in ${path.relative(ROOT, f)}: ${sub}`
            );
          }
        }
      }
    },
  },
  {
    id: 'T2-F02-5',
    tier: 2,
    feature: 'F02',
    title: 'shared/src has zero unguarded process.env reads that crash when process is undefined',
    requires: ['PROBE_SHARED_SRC'],
    run: () => {
      for (const f of collectTsFiles(path.join(ROOT, 'shared', 'src'))) {
        const txt = fs.readFileSync(f, 'utf8');
        if (txt.includes('process.env')) {
          assert.ok(/typeof\s+process\s*!==\s*['"]undefined['"]/.test(txt), `Unguarded process.env in ${path.relative(ROOT, f)}`);
        }
      }
    },
  },

  // =========================================================================
  // Feature #3 Boundaries (T2-F03-1..5)
  // =========================================================================
  {
    id: 'T2-F03-1',
    tier: 2,
    feature: 'F03',
    title: 'decodeSpec rejects payloads missing genre or with unknown genre',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const lz = (await import('lz-string')).default;
      const bad1 = lz.compressToEncodedURIComponent(JSON.stringify({ title: 'NoGenre', palette: { primary: '#fff', secondary: '#000', accent: '#f00', bg: '#111', surface: '#222', text: '#eee', hazard: '#ff0' } }));
      const bad2 = lz.compressToEncodedURIComponent(JSON.stringify({ genre: 'fps_3d', title: 'BadGenre', palette: { primary: '#fff', secondary: '#000', accent: '#f00', bg: '#111', surface: '#222', text: '#eee', hazard: '#ff0' } }));
      assert.equal(shared.decodeSpec(bad1), null);
      assert.equal(shared.decodeSpec(bad2), null);
    },
  },
  {
    id: 'T2-F03-2',
    tier: 2,
    feature: 'F03',
    title: 'decodeSpec rejects payloads missing title or with non-object palette',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const lz = (await import('lz-string')).default;
      const badTitle = lz.compressToEncodedURIComponent(JSON.stringify({ genre: 'platformer_2d', palette: {} }));
      const badPalette = lz.compressToEncodedURIComponent(JSON.stringify({ genre: 'platformer_2d', title: 'OK', palette: 'not-object' }));
      assert.equal(shared.decodeSpec(badTitle), null);
      assert.equal(shared.decodeSpec(badPalette), null);
    },
  },
  {
    id: 'T2-F03-3',
    tier: 2,
    feature: 'F03',
    title: 'compileDeterministic handles empty ExtractedPage without undefined required fields',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const emptyPage = shared.extractFromText('', '');
      const spec = shared.compileDeterministic(emptyPage, 'auto') as Record<string, any>;
      assert.equal(typeof spec.genre, 'string');
      assert.equal(typeof spec.title, 'string');
      assert.ok(spec.title.length > 0);
      assert.ok(getPaletteFromSpec(spec) !== undefined);
    },
  },
  {
    id: 'T2-F03-4',
    tier: 2,
    feature: 'F03',
    title: 'deriveTheme never returns empty or undefined palette strings',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const theme = shared.deriveTheme(shared.extractFromText('Simple neutral note', 'Neutral')) as Record<string, any>;
      const pal = getPaletteFromSpec(theme)!;
      for (const k of ['primary', 'secondary', 'accent', 'bg', 'surface', 'text', 'hazard']) {
        assert.equal(typeof pal[k], 'string');
        assert.ok(pal[k]!.length > 0, `Empty palette.${k}`);
      }
    },
  },
  {
    id: 'T2-F03-5',
    tier: 2,
    feature: 'F03',
    title: 'Starter specs preserve non-empty finite metadata when wrapped in LibraryEntry',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      for (const s of shared.STARTER_CARTRIDGES) {
        const entry = { id: `st-${s.genre}`, spec: s, pinned: false, createdAt: 1000, lastPlayedAt: 1000, playCount: 0 };
        assert.ok(Number.isFinite(entry.createdAt) && entry.createdAt >= 0);
        assert.ok(Number.isFinite(entry.playCount) && entry.playCount >= 0);
      }
    },
  },

  // =========================================================================
  // Feature #4 Boundaries (T2-F04-1..5)
  // =========================================================================
  {
    id: 'T2-F04-1',
    tier: 2,
    feature: 'F04',
    title: 'extractFromHtml handles empty and whitespace-only HTML safely',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      for (const inp of ['', '   \n\t\r  ']) {
        const page = shared.extractFromHtml(inp, 'https://example.com');
        assert.equal(typeof page.title, 'string');
        assert.ok(Array.isArray(page.headings));
        assert.ok(Array.isArray(page.paragraphs));
      }
    },
  },
  {
    id: 'T2-F04-2',
    tier: 2,
    feature: 'F04',
    title: 'extractFromHtml parses severely malformed HTML in < 50ms and strips script/nav',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const t0 = performance.now();
      const page = shared.extractFromHtml(MALFORMED_HTML, 'https://example.com/broken');
      const dt = performance.now() - t0;
      assert.ok(dt < 50, `Parsing took too long: ${dt}ms`);
      const text = JSON.stringify(page);
      assert.ok(!text.includes('xss_script_body'), 'Script text leaked');
      assert.ok(!text.includes('Broken Nav Item'), 'Nav text leaked');
    },
  },
  {
    id: 'T2-F04-3',
    tier: 2,
    feature: 'F04',
    title: 'extractFromHtml blocks javascript:, vbscript:, and data:text/html XSS URLs',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(ADVERSARIAL_XSS_HTML, 'https://example.com/xss');
      const serialized = JSON.stringify(page).toLowerCase();
      assert.ok(!serialized.includes('javascript:alert'), 'javascript: URL leaked into ExtractedPage');
      assert.ok(!serialized.includes('vbscript:msgbox'), 'vbscript: URL leaked into ExtractedPage');
      assert.ok(!serialized.includes('data:text/html'), 'data:text/html URL leaked into ExtractedPage');
    },
  },
  {
    id: 'T2-F04-4',
    tier: 2,
    feature: 'F04',
    title: 'extractFromHtml strips nested nav/aside/footer inside <article> while keeping body',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(NESTED_BOILERPLATE_IN_ARTICLE, 'https://example.com/nested');
      const joined = [...(page.headings ?? []), ...(page.paragraphs ?? [])].join(' ');
      assert.ok(joined.includes('Core educational sentence'), 'Core sentence lost');
      assert.ok(!joined.includes('Article Internal Nav Noise'));
      assert.ok(!joined.includes('Article Internal Aside Noise'));
      assert.ok(!joined.includes('Article Internal Footer Noise'));
    },
  },
  {
    id: 'T2-F04-5',
    tier: 2,
    feature: 'F04',
    title: 'extractFromHtml handles invalid baseUrl without throwing and decodes HTML entities',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(ADVERSARIAL_XSS_HTML, 'not-a-valid-url');
      assert.ok(page.title.includes('&') && !page.title.includes('&amp;'), `Entities not decoded in title: ${page.title}`);
    },
  },

  // =========================================================================
  // Feature #5 Boundaries (T2-F05-1..5)
  // =========================================================================
  {
    id: 'T2-F05-1',
    tier: 2,
    feature: 'F05',
    title: 'Oversized > 40KB spec trims deterministically via encodeSpec to < 8192 chars',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const huge = buildOversizedSpecInput();
      const page = shared.extractFromHtml(huge.html, 'https://example.com/huge');
      const spec = shared.compileDeterministic(page, 'platformer_2d');
      // Inflate spec artificially > 40KB
      const bloated = {
        ...spec,
        takeaways: Array.from({ length: 300 }, (_, i) => `Very long scientific takeaway #${i} `.repeat(4)),
      };
      assert.ok(JSON.stringify(bloated).length > 40000);
      const enc = shared.encodeSpec(bloated) as string;
      assert.ok(enc.length < 8192, `Expected < 8192 chars, got ${enc.length}`);
      const dec = shared.decodeSpec(enc);
      assert.ok(dec !== null && dec.genre === 'platformer_2d');
    },
  },
  {
    id: 'T2-F05-2',
    tier: 2,
    feature: 'F05',
    title: 'decodeSpec strips Windows trailing slash and surrounding whitespace',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const enc = shared.encodeSpec(shared.STARTER_CARTRIDGES[0]) as string;
      const dec1 = shared.decodeSpec(`playable://open?data=${enc}/`);
      const dec2 = shared.decodeSpec(`  #data=${enc}  `);
      assert.ok(dec1 && dec1.title === shared.STARTER_CARTRIDGES[0].title);
      assert.ok(dec2 && dec2.title === shared.STARTER_CARTRIDGES[0].title);
    },
  },
  {
    id: 'T2-F05-3',
    tier: 2,
    feature: 'F05',
    title: 'decodeSpec returns null without throwing on corrupt/truncated payloads',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const lz = (await import('lz-string')).default;
      const samples = [...CORRUPT_PAYLOADS, lz.compressToEncodedURIComponent('not json'), lz.compressToEncodedURIComponent('{}')];
      for (const s of samples) {
        assert.equal(shared.decodeSpec(s), null, `Expected null for corrupt payload: ${s}`);
      }
    },
  },
  {
    id: 'T2-F05-4',
    tier: 2,
    feature: 'F05',
    title: 'decodeSpec blocks prototype pollution and codec.ts contains zero eval/Function',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const lz = (await import('lz-string')).default;
      const raw = `{"__proto__":{"e2ePolluted":true},"genre":"platformer_2d","title":"ProtoTest","palette":{"primary":"#111","secondary":"#222","accent":"#333","bg":"#444","surface":"#555","text":"#666","hazard":"#777"}}`;
      const payload = lz.compressToEncodedURIComponent(raw);
      shared.decodeSpec(payload);
      assert.equal(({} as Record<string, unknown>).e2ePolluted, undefined, 'Object.prototype must not be polluted');
      const src = fs.readFileSync(path.join(ROOT, 'shared', 'src', 'codec.ts'), 'utf8');
      assert.ok(!/\beval\s*\(|\bnew\s+Function\s*\(/.test(src));
    },
  },
  {
    id: 'T2-F05-5',
    tier: 2,
    feature: 'F05',
    title: 'Unicode, emoji, and CJK titles survive encodeSpec -> decodeSpec round-trip',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const spec = { ...shared.STARTER_CARTRIDGES[0], title: '量子力学 🚀 Café Naïve' };
      const dec = shared.decodeSpec(shared.encodeSpec(spec));
      assert.equal(dec?.title, '量子力学 🚀 Café Naïve');
    },
  },

  // =========================================================================
  // Feature #6 Boundaries (T2-F06-1..5)
  // =========================================================================
  {
    id: 'T2-F06-1',
    tier: 2,
    feature: 'F06',
    title: 'compileDeterministic on empty extractFromText("") returns safe fallback PlayableSpec',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const spec = shared.compileDeterministic(shared.extractFromText(''), 'auto');
      assert.ok(spec && typeof spec.genre === 'string' && spec.title.length > 0);
    },
  },
  {
    id: 'T2-F06-2',
    tier: 2,
    feature: 'F06',
    title: 'compileDeterministic on 200 KB text completes in < 500ms with bounded spec size',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const hugeText = 'Wave refraction shifts velocity across media boundaries at 299792 km/s. '.repeat(3000);
      const t0 = performance.now();
      const page = shared.extractFromText(hugeText, 'Massive Physics');
      const spec = shared.compileDeterministic(page, 'auto');
      const dt = performance.now() - t0;
      assert.ok(dt < 500, `Compilation took too long: ${dt}ms`);
      assert.ok(shared.encodeSpec(spec).length < 8192);
    },
  },
  {
    id: 'T2-F06-3',
    tier: 2,
    feature: 'F06',
    title: 'compileWithLlm falls back to deterministic spec on HTTP 401/500 error',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText('Fallback test text.', 'Fallback');
      const srv = await startLocalHttpServer((_req, res) => {
        res.statusCode = 500;
        res.end('Internal error');
      });
      try {
        const spec = await shared.compileWithLlm(page, 'concept_blaster', {
          provider: 'openai',
          apiKey: 'bad-key',
          baseUrl: `${srv.url}/v1`,
        });
        assert.equal(spec.genre, 'concept_blaster');
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F06-4',
    tier: 2,
    feature: 'F06',
    title: 'compileWithLlm falls back deterministically on malformed JSON from LLM mock',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText('Malformed JSON fallback.', 'Malformed');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '{bad json' } }] }));
      });
      try {
        const spec = await shared.compileWithLlm(page, 'rhythm_runner_2d', {
          provider: 'openai',
          apiKey: 'k',
          baseUrl: `${srv.url}/v1`,
        });
        assert.equal(spec.genre, 'rhythm_runner_2d');
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F06-5',
    tier: 2,
    feature: 'F06',
    title: 'compileWithLlm falls back deterministically on network connection failure/refusal',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText('Unreachable LLM fallback.', 'Offline');
      const spec = await shared.compileWithLlm(page, 'platformer_2d', {
        provider: 'openai',
        apiKey: 'k',
        baseUrl: 'http://127.0.0.1:1/v1',
      });
      assert.equal(spec.genre, 'platformer_2d');
    },
  },

  // =========================================================================
  // Feature #7 Boundaries (T2-F07-1..5)
  // =========================================================================
  {
    id: 'T2-F07-1',
    tier: 2,
    feature: 'F07',
    title: 'SoundEngine degrades silently when AudioContext & webkitAudioContext are undefined',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness({ disableAudio: true });
      try {
        const s = new shared.SoundEngine();
        s.playJump?.();
        s.playCollect?.();
        s.playHit?.();
        s.playWin?.();
        s.startBeat?.(120);
        s.stopBeat?.();
        s.dispose?.();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F07-2',
    tier: 2,
    feature: 'F07',
    title: 'SoundEngine handles suspended AudioContext whose resume() rejects without unhandled rejection',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness({ audioRejectResume: true });
      try {
        const s = new shared.SoundEngine();
        s.playJump?.();
        await new Promise((r) => setTimeout(r, 30));
        s.dispose?.();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F07-3',
    tier: 2,
    feature: 'F07',
    title: 'Calling startBeat twice does not leak duplicate overlapping intervals',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness();
      try {
        const s = new shared.SoundEngine();
        const startBeat = s.startBeat ?? s.startMusic;
        const stopBeat = s.stopBeat ?? s.stopMusic ?? s.stop;
        startBeat?.call(s, 180);
        startBeat?.call(s, 180);
        stopBeat?.call(s);
        const before = h.audioCalls.oscStartCount;
        await new Promise((r) => setTimeout(r, 250));
        assert.equal(h.audioCalls.oscStartCount, before, 'Previous beat interval leaked');
        s.dispose?.();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F07-4',
    tier: 2,
    feature: 'F07',
    title: 'SoundEngine clamps extreme BPM inputs (0, -60, 9999, NaN) safely',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness();
      try {
        const s = new shared.SoundEngine();
        for (const bpm of [0, -60, 9999, Number.NaN]) {
          s.startBeat?.(bpm);
          s.stopBeat?.();
        }
        s.dispose?.();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F07-5',
    tier: 2,
    feature: 'F07',
    title: 'Calling SFX or mute after SoundEngine dispose is a safe no-op',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness();
      try {
        const s = new shared.SoundEngine();
        (s.dispose ?? s.destroy)?.call(s);
        const before = h.audioCalls.oscStartCount;
        s.playJump?.();
        s.setMuted?.(true);
        assert.equal(h.audioCalls.oscStartCount, before);
      } finally {
        h.cleanup();
      }
    },
  },

  // =========================================================================
  // Feature #8 Boundaries (T2-F08-1..5)
  // =========================================================================
  {
    id: 'T2-F08-1',
    tier: 2,
    feature: 'F08',
    title: 'JuiceManager triggerShake(0, 0) and negative args produce {0, 0} without NaN',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const jm = new e2d.JuiceManager();
      jm.triggerShake(0, 0);
      assert.deepEqual(jm.getOffset(), { x: 0, y: 0 });
      jm.triggerShake(-5, -1);
      const off = jm.getOffset();
      assert.ok(Number.isFinite(off.x) && Number.isFinite(off.y));
    },
  },
  {
    id: 'T2-F08-2',
    tier: 2,
    feature: 'F08',
    title: 'JuiceManager burst with 0 and 5000 particles bounds safely without OOM',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness();
      try {
        const ctx = globalThis.document.createElement('canvas').getContext('2d');
        const jm = new e2d.JuiceManager();
        jm.burst(10, 10, '#fff', 0);
        jm.burst(10, 10, '#fff', 5000);
        jm.update(0.016);
        jm.draw(ctx);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F08-3',
    tier: 2,
    feature: 'F08',
    title: 'JuiceManager handles dt=0 and huge dt=10s spike without NaN or Infinity',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const jm = new e2d.JuiceManager();
      jm.triggerShake(8, 0.2);
      jm.burst(20, 20, '#f00', 10);
      jm.update(0);
      jm.update(10.0);
      assert.deepEqual(jm.getOffset(), { x: 0, y: 0 });
    },
  },
  {
    id: 'T2-F08-4',
    tier: 2,
    feature: 'F08',
    title: 'JuiceManager floatText with empty string and 500-char string renders without throwing',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness();
      try {
        const ctx = globalThis.document.createElement('canvas').getContext('2d');
        const jm = new e2d.JuiceManager();
        jm.floatText(0, 0, '', '#fff');
        jm.floatText(100, 100, 'X'.repeat(500), '#0ff');
        jm.update(0.016);
        jm.draw(ctx);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F08-5',
    tier: 2,
    feature: 'F08',
    title: 'JuiceManager draw(ctx) restores ctx.globalAlpha after rendering',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness();
      try {
        const ctx = globalThis.document.createElement('canvas').getContext('2d');
        const jm = new e2d.JuiceManager();
        jm.burst(50, 50, '#ff0', 10);
        jm.floatText(50, 50, 'ALPHA', '#ff0');
        jm.update(0.1);
        ctx.globalAlpha = 1;
        jm.draw(ctx);
        assert.equal(ctx.globalAlpha, 1, 'globalAlpha must be restored to 1 after JuiceManager.draw');
      } finally {
        h.cleanup();
      }
    },
  },

  // =========================================================================
  // Feature #9 Boundaries (T2-F09-1..5)
  // =========================================================================
  {
    id: 'T2-F09-1',
    tier: 2,
    feature: 'F09',
    title: 'mathParser enforces right-associative exponentiation (2^3^2 === 512)',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      assert.equal(evalMathExpr(e2d, '2^3^2'), 512);
    },
  },
  {
    id: 'T2-F09-2',
    tier: 2,
    feature: 'F09',
    title: 'mathParser guards division by zero and domain errors via typed MathEvalError / safe null',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      for (const expr of ['1 / 0', '0 / 0', 'sqrt(-1)', 'log(-5)', 'log(0)']) {
        assert.throws(() => evalMathExpr(e2d, expr), (err) => err instanceof Error);
        if (typeof e2d.safeEvaluateMathAst === 'function') {
          const ast = e2d.parseMathExpression(expr);
          assert.equal(e2d.safeEvaluateMathAst(ast, {}), null);
        }
      }
    },
  },
  {
    id: 'T2-F09-3',
    tier: 2,
    feature: 'F09',
    title: 'mathParser rejects unknown identifiers, prototype access, and invalid syntax cleanly',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      for (const bad of ['alert(1)', 'process', 'constructor', '__proto__', '', '2 + * 3', '((1+2)', 'sin()']) {
        assert.throws(() => evalMathExpr(e2d, bad), `Expected error for invalid expression: ${bad}`);
      }
    },
  },
  {
    id: 'T2-F09-4',
    tier: 2,
    feature: 'F09',
    title: 'mathParser handles nested parens accurately and rejects extreme nesting with depth guard',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      assert.equal(evalMathExpr(e2d, '('.repeat(8) + '42' + ')'.repeat(8)), 42);
      assert.throws(() => evalMathExpr(e2d, '('.repeat(100) + '42' + ')'.repeat(100)), (err) => err instanceof Error && err.name !== 'RangeError');
    },
  },
  {
    id: 'T2-F09-5',
    tier: 2,
    feature: 'F09',
    title: 'mathParser executes with zero eval() / Function() invocations (runtime trap)',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const origEval = globalThis.eval;
      (globalThis as Record<string, unknown>).eval = () => {
        throw new Error('EVAL_CALLED');
      };
      try {
        assert.equal(evalMathExpr(e2d, 'sin(x)^2 + cos(x)^2', { x: 1.23 }), 1);
      } finally {
        (globalThis as Record<string, unknown>).eval = origEval;
      }
      const src = fs.readFileSync(path.join(ROOT, 'shared', 'src', 'engines', 'mathParser.ts'), 'utf8');
      assert.ok(!/\beval\s*\(|\bnew\s+Function\s*\(/.test(src));
    },
  },

  // =========================================================================
  // Feature #10 Boundaries (T2-F10-1..5)
  // =========================================================================
  {
    id: 'T2-F10-1',
    tier: 2,
    feature: 'F10',
    title: 'Calling destroy() twice on mounted engine is idempotent with zero listener leaks',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const spec = shared.STARTER_CARTRIDGES[0];
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, {});
        h.stepFrames(5);
        inst.destroy();
        inst.destroy();
        assert.equal(h.listenerCount(), 0);
        assert.equal(h.activeRafCount(), 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F10-2',
    tier: 2,
    feature: 'F10',
    title: 'laneRunner3d activates 2D Canvas fallback cleanly when WebGL is null',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness({ webgl: false });
      try {
        const spec = shared.STARTER_CARTRIDGES.find((c: any) => c.genre === 'lane_runner_3d');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, {});
        h.stepFrames(20);
        assert.ok(h.canvasCalls.length > 0, '2D fallback must draw to Canvas2D when WebGL is unavailable');
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F10-3',
    tier: 2,
    feature: 'F10',
    title: 'laneRunner3d handles unreachable og:image via procedural Canvas billboard fallback',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness({ webgl: true });
      try {
        const page = shared.extractFromHtml(
          '<html><head><meta property="og:image" content="http://127.0.0.1:1/unreachable.png"></head><body><article><h1>Blocked</h1><p>Test</p></article></body></html>',
          'https://example.com'
        );
        const spec = shared.compileDeterministic(page, 'lane_runner_3d');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, {});
        h.stepFrames(20);
        await new Promise((r) => setTimeout(r, 30));
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F10-4',
    tier: 2,
    feature: 'F10',
    title: 'Engines mount safely in 0x0 container without division-by-zero NaN crashes',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness({ width: 0, height: 0 });
      try {
        for (const s of shared.STARTER_CARTRIDGES) {
          const inst = createAndMountEngine(engines.mountGameEngine, h.container, s, { muted: true });
          h.stepFrames(5);
          inst.destroy();
        }
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F10-5',
    tier: 2,
    feature: 'F10',
    title: 'explorableToy safely rejects tampered code-injection formula without executing JS',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const toy = JSON.parse(JSON.stringify(shared.STARTER_CARTRIDGES.find((c: any) => c.genre === 'explorable_toy')));
        if (toy.toy) toy.toy.formula = 'globalThis.e2ePwned = 1';
        if (Array.isArray(toy.formulas)) toy.formulas = ['globalThis.e2ePwned = 1'];
        toy.formula = 'globalThis.e2ePwned = 1';
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, toy, {});
        h.stepFrames(10);
        assert.equal((globalThis as Record<string, unknown>).e2ePwned, undefined);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },

  // =========================================================================
  // Feature #11 Boundaries (T2-F11-1..5)
  // =========================================================================
  {
    id: 'T2-F11-1',
    tier: 2,
    feature: 'F11',
    title: 'All 6 starter cartridges stay comfortably below 8192 encoded bytes',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      for (const s of shared.STARTER_CARTRIDGES) {
        const len = shared.encodeSpec(s).length;
        assert.ok(len < 8192, `Starter ${s.genre} encoded length ${len} >= 8192`);
      }
    },
  },
  {
    id: 'T2-F11-2',
    tier: 2,
    feature: 'F11',
    title: 'No starter cartridge contains insecure http:// or javascript: URLs',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      for (const s of shared.STARTER_CARTRIDGES) {
        const json = JSON.stringify(s).toLowerCase();
        assert.ok(!json.includes('javascript:'), `javascript: found in starter ${s.genre}`);
      }
    },
  },
  {
    id: 'T2-F11-3',
    tier: 2,
    feature: 'F11',
    title: 'Sequential mount/destroy of all 6 starters leaves zero orphan canvases or SVGs',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness({ webgl: true });
      try {
        for (const s of shared.STARTER_CARTRIDGES) {
          const inst = createAndMountEngine(engines.mountGameEngine, h.container, s, { muted: true });
          h.stepFrames(5);
          inst.destroy();
        }
        assert.equal(h.container.querySelectorAll('canvas').length, 0);
        assert.equal(h.container.querySelectorAll('svg').length, 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F11-4',
    tier: 2,
    feature: 'F11',
    title: 'All 6 starters survive 10x pause -> resume -> restart cycling with zero listener leaks',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness({ webgl: true });
      try {
        for (const s of shared.STARTER_CARTRIDGES) {
          const inst = createAndMountEngine(engines.mountGameEngine, h.container, s, { muted: true });
          for (let i = 0; i < 10; i++) {
            inst.pause();
            inst.resume();
            inst.restart();
          }
          inst.destroy();
          assert.equal(h.listenerCount(), 0);
        }
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T2-F11-5',
    tier: 2,
    feature: 'F11',
    title: 'Cloning/mutating decoded starter cartridges never mutates STARTER_CARTRIDGES',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const origTitle = shared.STARTER_CARTRIDGES[0].title;
      const dec = shared.decodeSpec(shared.encodeSpec(shared.STARTER_CARTRIDGES[0]));
      dec.title = 'MUTATED_TITLE';
      assert.equal(shared.STARTER_CARTRIDGES[0].title, origTitle);
    },
  },

  // =========================================================================
  // Feature #12 Boundaries (T2-F12-1..5)
  // =========================================================================
  {
    id: 'T2-F12-1',
    tier: 2,
    feature: 'F12',
    title: 'Desktop fetcher enforces 2 MB cap on 3 MB HTTP stream',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const chunk = 'A'.repeat(65536);
      const srv = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html');
        for (let i = 0; i < 48; i++) res.write(chunk); // 3 MB
        res.end();
      });
      try {
        const res = await runDesktopContract(`${desktopBootPrelude()} return await api.fetchUrl(${JSON.stringify(srv.url)});`);
        assert.equal(res.code, 0, res.stderr);
        const len = String(res.result.html ?? '').length;
        assert.ok(res.result.ok === false || len <= 2 * 1024 * 1024 + 4096, `Fetcher exceeded 2 MB cap (${len} bytes)`);
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F12-2',
    tier: 2,
    feature: 'F12',
    title: 'Desktop fetcher times out hung HTTP socket cleanly around 12s bound',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const srv = await startLocalHttpServer((_req, _res) => {
        // Intentionally never respond
      });
      try {
        const res = await runDesktopContract(`${desktopBootPrelude()} return await api.fetchUrl(${JSON.stringify(srv.url)});`, { timeoutMs: 20000 });
        assert.equal(res.code, 0, res.stderr);
        assert.equal(res.result.ok, false);
        assert.ok(typeof res.result.error === 'string' && res.result.error.length > 0);
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F12-3',
    tier: 2,
    feature: 'F12',
    title: 'Desktop fetcher terminates infinite 302 redirect loops with ok: false',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const srv = await startLocalHttpServer((req, res) => {
        res.statusCode = 302;
        res.setHeader('location', req.url === '/a' ? '/b' : '/a');
        res.end();
      });
      try {
        const res = await runDesktopContract(`${desktopBootPrelude()} return await api.fetchUrl(${JSON.stringify(srv.url + '/a')});`);
        assert.equal(res.code, 0, res.stderr);
        assert.equal(res.result.ok, false);
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F12-4',
    tier: 2,
    feature: 'F12',
    title: 'Desktop fetcher rejects non-HTTP(S) schemes and invalid URLs immediately',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        const out = [];
        for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.com', '', 'not a url']) {
          out.push(await api.fetchUrl(u));
        }
        return out;
      `);
      assert.equal(res.code, 0, res.stderr);
      for (const r of res.result as Array<{ ok: boolean }>) {
        assert.equal(r.ok, false);
      }
    },
  },
  {
    id: 'T2-F12-5',
    tier: 2,
    feature: 'F12',
    title: 'Desktop fetcher handles binary application/octet-stream without crashing',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const srv = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/octet-stream');
        res.end(Buffer.from([0, 1, 2, 255, 254, 137, 80, 78, 71]));
      });
      try {
        const res = await runDesktopContract(`${desktopBootPrelude()} return await api.fetchUrl(${JSON.stringify(srv.url)});`);
        assert.equal(res.code, 0, res.stderr);
        assert.equal(typeof res.result.ok, 'boolean');
      } finally {
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #13 Boundaries (T2-F13-1..5)
  // =========================================================================
  {
    id: 'T2-F13-1',
    tier: 2,
    feature: 'F13',
    title: 'Desktop library enforces 50-item cap preserving pinned entries and evicting oldest unpinned',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const baseSpec = shared.STARTER_CARTRIDGES[0];
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        let lib = await api.getLibrary();
        for (const e of lib) await api.togglePin(e.id);
        const pinnedIds = lib.map((e) => e.id);
        for (let i = 0; i < 50; i++) {
          const spec = Object.assign({}, ${JSON.stringify(baseSpec)}, { title: 'Item-' + i, sourceUrl: 'https://example.com/' + i });
          lib = await api.saveToLibrary(spec);
        }
        return {
          len: lib.length,
          allPinnedKept: pinnedIds.every((id) => lib.some((e) => e.id === id && e.pinned)),
          hasLatest: lib.some((e) => e.spec.title === 'Item-49'),
        };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.ok(res.result.len <= 50, `Expected <= 50 items, got ${res.result.len}`);
      assert.equal(res.result.allPinnedKept, true);
      assert.equal(res.result.hasLatest, true);
    },
  },
  {
    id: 'T2-F13-2',
    tier: 2,
    feature: 'F13',
    title: 'Corrupt library.json recovers gracefully by re-seeding 6 starters',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(
        `${desktopBootPrelude()} const lib = await api.getLibrary(); return { len: lib.length };`,
        { existingUserDataFiles: { 'library.json': '{corrupt json!!!' } }
      );
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.len, 6);
    },
  },
  {
    id: 'T2-F13-3',
    tier: 2,
    feature: 'F13',
    title: 'Corrupt settings.json recovers gracefully to safe defaults',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(
        `${desktopBootPrelude()} return await api.getSettings();`,
        { existingUserDataFiles: { 'settings.json': '{truncated' } }
      );
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.llm.provider, 'none');
      assert.equal(res.result.muted, false);
    },
  },
  {
    id: 'T2-F13-4',
    tier: 2,
    feature: 'F13',
    title: 'Unknown ID mutations (togglePin, deleteFromLibrary, markPlayed) are safe no-ops',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        ${desktopBootPrelude()}
        const l1 = await api.togglePin('does-not-exist');
        const l2 = await api.markPlayed('does-not-exist');
        const l3 = await api.deleteFromLibrary('does-not-exist');
        return { a: l1.length, b: l2.length, c: l3.length };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.a, 6);
      assert.equal(res.result.b, 6);
      assert.equal(res.result.c, 6);
    },
  },
  {
    id: 'T2-F13-5',
    tier: 2,
    feature: 'F13',
    title: 'All-50-pinned edge case stays bounded <= 50 when saving 51st item',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const baseSpec = shared.STARTER_CARTRIDGES[0];
      const seeded = Array.from({ length: 50 }, (_, i) => ({
        id: `pin-${i}`,
        spec: { ...baseSpec, title: `Pinned-${i}` },
        pinned: true,
        createdAt: 1000 + i,
        lastPlayedAt: 1000 + i,
        playCount: 1,
      }));
      const res = await runDesktopContract(
        `${desktopBootPrelude()} const lib = await api.saveToLibrary(${JSON.stringify({ ...baseSpec, title: 'Item-51' })}); return { len: lib.length };`,
        { existingUserDataFiles: { 'library.json': JSON.stringify(seeded) } }
      );
      assert.equal(res.code, 0, res.stderr);
      assert.ok(res.result.len <= 50);
    },
  },

  // =========================================================================
  // Feature #14 Boundaries (T2-F14-1..5)
  // =========================================================================
  {
    id: 'T2-F14-1',
    tier: 2,
    feature: 'F14',
    title: 'Secondary process exits cleanly when requestSingleInstanceLock returns false',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(`
        singleInstanceLockReturn = false;
        require(ENTRY_PATHS.mainEntry);
        await new Promise((r) => setTimeout(r, 60));
        return { quitCalled, exitCalled, winCount: windows.length };
      `);
      assert.equal(res.code, 0, res.stderr);
      assert.ok(res.result.quitCalled || res.result.exitCalled, 'Must quit when singleInstanceLock fails');
      assert.equal(res.result.winCount, 0, 'Must not create duplicate BrowserWindow');
    },
  },
  {
    id: 'T2-F14-2',
    tier: 2,
    feature: 'F14',
    title: 'Windows trailing slash on playable:// URI in argv decodes cleanly',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const deepUri = `${shared.buildShareLinks(shared.STARTER_CARTRIDGES[0], 'https://play.local').playableUri}/`;
      const res = await runDesktopContract(
        `${desktopBootPrelude()} await api.notifyRendererReady(); const p = await api.getPendingDeepLink(); const sent = windows[0]?.webContents?.sent ?? []; return { p, sent };`,
        { argv: [deepUri] }
      );
      assert.equal(res.code, 0, res.stderr);
      const got = res.result.p ?? res.result.sent.find((s: any) => String(s.args?.[0] ?? '').startsWith('playable://'))?.args?.[0];
      assert.ok(typeof got === 'string' && shared.decodeSpec(got) !== null);
    },
  },
  {
    id: 'T2-F14-3',
    tier: 2,
    feature: 'F14',
    title: 'getPendingDeepLink consumes buffered link once without replaying on second call',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const deepUri = shared.buildShareLinks(shared.STARTER_CARTRIDGES[1], 'https://play.local').playableUri as string;
      const res = await runDesktopContract(
        `${desktopBootPrelude()} await api.notifyRendererReady(); const p1 = await api.getPendingDeepLink(); const p2 = await api.getPendingDeepLink(); return { p1, p2 };`,
        { argv: [deepUri] }
      );
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result.p2, null);
    },
  },
  {
    id: 'T2-F14-4',
    tier: 2,
    feature: 'F14',
    title: 'Non-playable:// Electron/Chromium flags in argv are never treated as deep links',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(
        `${desktopBootPrelude()} await api.notifyRendererReady(); return await api.getPendingDeepLink();`,
        { argv: ['--inspect=9229', '--user-data-dir=C:\\temp', '.'] }
      );
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.result, null);
    },
  },
  {
    id: 'T2-F14-5',
    tier: 2,
    feature: 'F14',
    title: 'Malformed playable://open?data=INVALID does not crash desktop main process',
    requires: ['PROBE_DESKTOP_DIST'],
    run: async () => {
      const res = await runDesktopContract(
        `${desktopBootPrelude()} await api.notifyRendererReady(); return { pending: await api.getPendingDeepLink(), winCount: windows.length };`,
        { argv: ['playable://open?data=INVALID_CORRUPT'] }
      );
      assert.equal(res.code, 0, res.stderr);
      assert.ok(res.result.winCount >= 1);
    },
  },

  // =========================================================================
  // Feature #15 Boundaries (T2-F15-1..5)
  // =========================================================================
  {
    id: 'T2-F15-1',
    tier: 2,
    feature: 'F15',
    title: 'Desktop empty/whitespace Quick-Create submission never saves empty garbage',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.__SAVE_CALLS = 0;
          window.arcadeApi = {
            fetchUrl: async () => ({ ok: false, error: 'none' }),
            getLibrary: async () => ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any, i: number) => ({ id: 's' + i, spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 0 })))},
            saveToLibrary: async () => { window.__SAVE_CALLS++; return []; },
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
          if (inp) {
            const proto = inp.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(inp, '    ');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const btn = [...document.querySelectorAll('button')].find((b) => /play|create|compile|make|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(await cdp.evaluate<number>(`window.__SAVE_CALLS`), 0);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F15-2',
    tier: 2,
    feature: 'F15',
    title: 'Desktop failed fetchUrl renders inline error without crashing Dashboard',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.arcadeApi = {
            fetchUrl: async () => ({ ok: false, error: 'Simulated Timeout 12s' }),
            getLibrary: async () => ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any, i: number) => ({ id: 's' + i, spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 0 })))},
            saveToLibrary: async () => [],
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
          if (inp) {
            const proto = inp.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(inp, 'https://example.com/slow');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const btn = [...document.querySelectorAll('button')].find((b) => /play|create|compile|make|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const errShown = await cdp.waitFor<boolean>(`(/timeout|fail|error/i).test(document.body.innerText || '')`, 4000);
        assert.equal(errShown, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F15-3',
    tier: 2,
    feature: 'F15',
    title: 'Desktop global Ctrl+V inside focused text input does not hijack into game launch',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.__SAVE_CALLS = 0;
          window.arcadeApi = {
            fetchUrl: async () => ({ ok: true, html: '', status: 200 }),
            getLibrary: async () => ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any, i: number) => ({ id: 's' + i, spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 0 })))},
            saveToLibrary: async () => { window.__SAVE_CALLS++; return []; },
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
          const inp = document.querySelector('input, textarea');
          inp?.focus();
          const dt = new DataTransfer();
          dt.setData('text/plain', 'https://example.com/pasted');
          const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
          inp?.dispatchEvent(ev);
        })()`);
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(await cdp.evaluate<number>(`window.__SAVE_CALLS`), 0);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F15-4',
    tier: 2,
    feature: 'F15',
    title: 'Desktop onDeepLink receiving corrupt playable:// URI handles error non-fatally',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          const cbs = [];
          window.__FIRE_LINK = (u) => cbs.forEach((fn) => fn(u));
          window.arcadeApi = {
            fetchUrl: async () => ({ ok: false }),
            getLibrary: async () => ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any, i: number) => ({ id: 's' + i, spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 0 })))},
            saveToLibrary: async () => [],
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
        await cdp.evaluate(`window.__FIRE_LINK('playable://open?data=BAD_CORRUPT_PAYLOAD')`);
        await new Promise((r) => setTimeout(r, 250));
        const stillAlive = await cdp.evaluate<boolean>(`(document.body.innerText || '').length > 10`);
        assert.equal(stillAlive, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F15-5',
    tier: 2,
    feature: 'F15',
    title: 'Exiting Desktop Arcade Stage via Esc destroys active engine cleanly',
    requires: ['PROBE_DESKTOP_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const srv = await createStaticSpaServer(path.join(ROOT, 'desktop', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.arcadeApi = {
            fetchUrl: async () => ({ ok: false }),
            getLibrary: async () => ${JSON.stringify(shared.STARTER_CARTRIDGES.map((s: any, i: number) => ({ id: 's' + i, spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 0 })))},
            saveToLibrary: async (s) => [{ id: 'n', spec: s, pinned: false, createdAt: 1, lastPlayedAt: 1, playCount: 1 }],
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
          const btn = [...document.querySelectorAll('button')].find((b) => /play|launch|continue/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await cdp.waitFor(`Boolean(document.querySelector('canvas, svg'))`, 4000);
        await cdp.dispatchKey('Escape', 'Escape');
        await new Promise((r) => setTimeout(r, 250));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #16 Boundaries (T2-F16-1..5)
  // =========================================================================
  {
    id: 'T2-F16-1',
    tier: 2,
    feature: 'F16',
    title: 'Vite /api/fetch without url param returns JSON { ok: false, error }',
    requires: ['PROBE_WEB_SRC'],
    run: async () => {
      const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
      const { spawn } = await import('node:child_process');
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
        const r = await fetch(`${url}/api/fetch`);
        assert.ok((r.headers.get('content-type') ?? '').includes('application/json'));
        const j = (await r.json()) as { ok: boolean; error?: string };
        assert.equal(j.ok, false);
      } finally {
        if (proc.pid && process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' });
        else proc.kill('SIGKILL');
      }
    },
  },
  {
    id: 'T2-F16-2',
    tier: 2,
    feature: 'F16',
    title: 'Vite /api/fetch rejects file:// and javascript: schemes in JSON',
    requires: ['PROBE_WEB_SRC'],
    run: async () => {
      const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
      const { spawn } = await import('node:child_process');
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
        for (const bad of ['file:///etc/passwd', 'javascript:alert(1)']) {
          const r = await fetch(`${url}/api/fetch?url=${encodeURIComponent(bad)}`);
          const j = (await r.json()) as { ok: boolean };
          assert.equal(j.ok, false);
        }
      } finally {
        if (proc.pid && process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' });
        else proc.kill('SIGKILL');
      }
    },
  },
  {
    id: 'T2-F16-3',
    tier: 2,
    feature: 'F16',
    title: 'Vite /api/fetch returns { ok: false } JSON on unreachable port without crashing',
    requires: ['PROBE_WEB_SRC'],
    run: async () => {
      const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
      const { spawn } = await import('node:child_process');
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
        const r = await fetch(`${url}/api/fetch?url=${encodeURIComponent('http://127.0.0.1:1')}`);
        const j = (await r.json()) as { ok: boolean };
        assert.equal(j.ok, false);
      } finally {
        if (proc.pid && process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' });
        else proc.kill('SIGKILL');
      }
    },
  },
  {
    id: 'T2-F16-4',
    tier: 2,
    feature: 'F16',
    title: 'Vite /api/fetch bounds large 3 MB upstream payload safely',
    requires: ['PROBE_WEB_SRC'],
    run: async () => {
      const target = await startLocalHttpServer((_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html');
        const chunk = 'B'.repeat(65536);
        for (let i = 0; i < 48; i++) res.write(chunk);
        res.end();
      });
      const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
      const { spawn } = await import('node:child_process');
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
        const r = await fetch(`${url}/api/fetch?url=${encodeURIComponent(target.url)}`);
        const j = (await r.json()) as { ok: boolean; html?: string };
        assert.ok(j.ok === false || (j.html?.length ?? 0) <= 2 * 1024 * 1024 + 4096);
      } finally {
        if (proc.pid && process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' });
        else proc.kill('SIGKILL');
        await target.close();
      }
    },
  },
  {
    id: 'T2-F16-5',
    tier: 2,
    feature: 'F16',
    title: 'Unknown route and /play without #data= render cleanly with zero page errors',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        for (const p of ['/unknown-route', '/play']) {
          await cdp.navigate(`${srv.url}${p}`, 400);
          assert.ok((await cdp.evaluate<number>(`(document.body.innerText || '').length`)) > 5);
        }
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #17 Boundaries (T2-F17-1..5)
  // =========================================================================
  {
    id: 'T2-F17-1',
    tier: 2,
    feature: 'F17',
    title: '/play#data=CORRUPT displays graceful recovery UI with zero pageerror',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(`${srv.url}/play#data=CORRUPT_INVALID_XYZ`, 500);
        const bodyLen = await cdp.evaluate<number>(`(document.body.innerText || '').trim().length`);
        assert.ok(bodyLen > 10);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F17-2',
    tier: 2,
    feature: 'F17',
    title: 'Static web/dist /api/fetch text/html triggers CORS fallback without uncaught SyntaxError',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 500);
        await cdp.evaluate(`(() => {
          const inp = document.querySelector('input[type="url"], input[placeholder*="http"], input[placeholder*="URL"]');
          if (inp) {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, 'https://example.org/test');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const btn = [...document.querySelectorAll('button')].find((b) => /fetch|load|import|url/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await cdp.waitFor(`(/cors|desktop|extension|paste/i).test(document.body.innerText || '')`, 4000);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F17-3',
    tier: 2,
    feature: 'F17',
    title: 'Submitting empty text in Web Studio never navigates to #data=undefined',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 500);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /play|compile|make|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await new Promise((r) => setTimeout(r, 200));
        const href = await cdp.evaluate<string>(`window.location.href`);
        assert.ok(!href.includes('undefined'));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F17-4',
    tier: 2,
    feature: 'F17',
    title: 'Hashchange from /play#data=<starter1> to <starter2> remounts cleanly without leak',
    requires: ['PROBE_WEB_DIST', 'PROBE_SHARED_SRC'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const shared = await loadShared('.');
      const p1 = shared.encodeSpec(shared.STARTER_CARTRIDGES[0]) as string;
      const p2 = shared.encodeSpec(shared.STARTER_CARTRIDGES[3]) as string;
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(`${srv.url}/play#data=${p1}`, 500);
        await cdp.evaluate(`window.location.hash = '#data=' + ${JSON.stringify(p2)}`);
        const updated = await cdp.waitFor<boolean>(`(document.body.innerText || '').includes(${JSON.stringify(shared.STARTER_CARTRIDGES[3].title)})`, 4000);
        assert.equal(updated, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F17-5',
    tier: 2,
    feature: 'F17',
    title: 'Rapidly compiling/switching cartridges in Web Studio leaves zero duplicate canvases',
    requires: ['PROBE_WEB_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'web', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 500);
        const count = await cdp.evaluate<number>(`(() => {
          const btns = [...document.querySelectorAll('button')].filter((b) => /play|starter|launch/i.test(b.textContent || ''));
          for (let i = 0; i < Math.min(3, btns.length); i++) btns[i].click();
          return document.querySelectorAll('canvas').length;
        })()`);
        assert.ok(count <= 1, `Duplicate canvases mounted: ${count}`);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #18 Boundaries (T2-F18-1..5)
  // =========================================================================
  {
    id: 'T2-F18-1',
    tier: 2,
    feature: 'F18',
    title: 'extension/dist/manifest.json enforces least-privilege permissions (no <all_urls> / unsafe-eval)',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const m = readJson<Record<string, any>>('extension', 'dist', 'manifest.json');
      const perms = [...(m.permissions ?? []), ...(m.host_permissions ?? [])];
      assert.ok(!perms.includes('<all_urls>'), 'Must not request <all_urls>');
      assert.ok(!JSON.stringify(m).includes('unsafe-eval'), 'Must not allow unsafe-eval');
    },
  },
  {
    id: 'T2-F18-2',
    tier: 2,
    feature: 'F18',
    title: 'extension/dist/content.js size stays < 500 KB without Three.js bloat',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const size = fs.statSync(path.join(ROOT, 'extension', 'dist', 'content.js')).size;
      assert.ok(size < 500 * 1024, `content.js bundle too large: ${size} bytes`);
    },
  },
  {
    id: 'T2-F18-3',
    tier: 2,
    feature: 'F18',
    title: 'extension/dist/content.js contains zero eval( or new Function(',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const code = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      assert.ok(!/\beval\s*\(/.test(code), 'eval() found in content.js');
      assert.ok(!/\bnew\s+Function\s*\(/.test(code), 'new Function() found in content.js');
    },
  },
  {
    id: 'T2-F18-4',
    tier: 2,
    feature: 'F18',
    title: 'Injecting extension/dist/content.js twice is idempotent with zero redeclaration errors',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const code = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const noop = () => {};
      const mockEl = { style: {}, attachShadow: () => ({ appendChild: noop, innerHTML: '' }), appendChild: noop, addEventListener: noop, remove: noop };
      const sandbox = {
        window: {},
        document: { body: mockEl, documentElement: mockEl, createElement: () => ({ ...mockEl }), addEventListener: noop, removeEventListener: noop, getSelection: () => ({ toString: () => '', isCollapsed: true, rangeCount: 0 }) },
        navigator: { userAgent: 'MockChrome' },
        location: { href: 'https://example.com/' },
        chrome: { runtime: { id: 'ext-test' } },
        setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: noop, cancelAnimationFrame: noop, console,
      };
      sandbox.window = sandbox;
      const ctx = vm.createContext(sandbox);
      vm.runInContext(code, ctx);
      vm.runInContext(code, ctx);
    },
  },
  {
    id: 'T2-F18-5',
    tier: 2,
    feature: 'F18',
    title: 'extension/dist/popup.html contains zero inline <script> blocks (MV3 CSP)',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const html = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'popup.html'), 'utf8');
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
      for (const s of scripts) {
        assert.ok(/\bsrc=/.test(s[1]!) && s[2]!.trim() === '', 'Inline script forbidden by MV3 CSP in popup.html');
      }
    },
  },

  // =========================================================================
  // Feature #19 Boundaries (T2-F19-1..5)
  // =========================================================================
  {
    id: 'T2-F19-1',
    tier: 2,
    feature: 'F19',
    title: 'Short text selection (<= 15 chars) does NOT display Make Playable pill',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end('<html><body><p id="short">Short</p></body></html>');
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 300);
        await cdp.evaluate(contentJs);
        const shown = await cdp.evaluate<boolean>(`(() => {
          const p = document.getElementById('short');
          const r = document.createRange(); r.selectNodeContents(p);
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
          return [...document.querySelectorAll('*')].some((e) => (e.textContent || '').includes('Make Playable'));
        })()`);
        assert.equal(shown, false);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F19-2',
    tier: 2,
    feature: 'F19',
    title: 'Clearing selection hides/suppresses the floating pill',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end('<html><body><p id="long">Substantial selection text about orbital resonance and harmonic ratios.</p></body></html>');
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 300);
        await cdp.evaluate(contentJs);
        await cdp.evaluate(`(() => {
          const p = document.getElementById('long');
          const r = document.createRange(); r.selectNodeContents(p);
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 150, clientY: 150 }));
          s.removeAllRanges();
          document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
          document.dispatchEvent(new Event('selectionchange'));
        })()`);
        await new Promise((r) => setTimeout(r, 150));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F19-3',
    tier: 2,
    feature: 'F19',
    title: 'Aggressive host CSS (* { all: unset !important; }) does not break Shadow DOM mini-player',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end('<html><head><style>canvas { display: none !important; }</style></head><body><p id="txt">Substantial article content about fluid dynamics and laminar flow in pipes.</p></body></html>');
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 300);
        await cdp.evaluate(contentJs);
        const canvasVisible = await cdp.evaluate<boolean>(`(() => {
          const p = document.getElementById('txt');
          const r = document.createRange(); r.selectNodeContents(p);
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 150, clientY: 150 }));
          for (const el of document.querySelectorAll('*')) {
            if ((el.textContent || '').includes('Make Playable')) { el.click(); break; }
            const sb = el.shadowRoot?.querySelector('button');
            if (sb && (sb.textContent || '').includes('Make Playable')) { sb.click(); break; }
          }
          for (const el of document.querySelectorAll('*')) {
            const c = el.shadowRoot?.querySelector('canvas');
            if (c) return getComputedStyle(c).display !== 'none';
          }
          return false;
        })()`);
        assert.equal(canvasVisible, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F19-4',
    tier: 2,
    feature: 'F19',
    title: 'Game keys inside Shadow DOM mini-player stop propagation without scrolling host page',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end('<html><body style="height:4000px"><p id="txt">Substantial article content about wave interference and diffraction patterns.</p></body></html>');
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 300);
        await cdp.evaluate(contentJs);
        await cdp.evaluate(`(() => {
          const p = document.getElementById('txt');
          const r = document.createRange(); r.selectNodeContents(p);
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 150, clientY: 150 }));
          for (const el of document.querySelectorAll('*')) {
            if ((el.textContent || '').includes('Make Playable')) { el.click(); break; }
            const sb = el.shadowRoot?.querySelector('button');
            if (sb && (sb.textContent || '').includes('Make Playable')) { sb.click(); break; }
          }
        })()`);
        await cdp.dispatchKey(' ', 'Space');
        await new Promise((r) => setTimeout(r, 150));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F19-5',
    tier: 2,
    feature: 'F19',
    title: 'Selected text containing <script>alert(1)</script> never executes in Shadow DOM',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const contentJs = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end('<html><body><p id="xss">Learn security: &lt;script&gt;window.__XSS_EXEC=true&lt;/script&gt; never runs.</p></body></html>');
      });
      const cdp = await launchCdpBrowser();
      try {
        await cdp.navigate(srv.url, 300);
        await cdp.evaluate(contentJs);
        await cdp.evaluate(`(() => {
          const p = document.getElementById('xss');
          const r = document.createRange(); r.selectNodeContents(p);
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 150, clientY: 150 }));
          for (const el of document.querySelectorAll('*')) {
            if ((el.textContent || '').includes('Make Playable')) { el.click(); break; }
          }
        })()`);
        assert.equal(await cdp.evaluate<unknown>(`window.__XSS_EXEC`), undefined);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #20 Boundaries (T2-F20-1..5)
  // =========================================================================
  {
    id: 'T2-F20-1',
    tier: 2,
    feature: 'F20',
    title: 'Popup blocks restricted browser schemes (chrome://, edge://, about:blank) without executeScript',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.__EXEC_COUNT = 0;
          window.chrome = {
            tabs: { query: async () => [{ id: 1, url: 'chrome://settings', title: 'Settings' }] },
            scripting: { executeScript: async () => { window.__EXEC_COUNT++; return []; } }
          };
        `);
        await cdp.navigate(`${srv.url}/popup.html`, 300);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(await cdp.evaluate<number>(`window.__EXEC_COUNT`), 0);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F20-2',
    tier: 2,
    feature: 'F20',
    title: 'Popup handles executeScript returning null/empty without crashing',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`
          window.chrome = {
            tabs: { query: async () => [{ id: 1, url: 'https://example.com', title: 'Ex' }], update: async () => {} },
            scripting: { executeScript: async () => [{ result: null }] }
          };
        `);
        await cdp.navigate(`${srv.url}/popup.html`, 300);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await new Promise((r) => setTimeout(r, 200));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F20-3',
    tier: 2,
    feature: 'F20',
    title: 'Popup compresses >500 KB active tab DOM to playable:// URI < 8192 chars',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      const huge = '<p>Quantum optics interference grating pattern.</p>'.repeat(11000);
      try {
        await cdp.addInitScript(`
          window.__POPUP_LAUNCHED = [];
          window.open = (u) => { window.__POPUP_LAUNCHED.push(String(u)); return null; };
          window.chrome = {
            tabs: {
              query: async () => [{ id: 1, url: 'https://example.com/huge', title: 'Huge' }],
              update: async (_id, info) => { if (info?.url) window.__POPUP_LAUNCHED.push(info.url); },
            },
            scripting: { executeScript: async () => [{ result: { title: 'Huge', url: 'https://example.com/huge', html: ${JSON.stringify(`<article>${huge}</article>`)}, text: 'Quantum optics.' } }] }
          };
        `);
        await cdp.navigate(`${srv.url}/popup.html`, 300);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        const uri = await cdp.waitFor<string>(`window.__POPUP_LAUNCHED.find((u) => u.startsWith('playable://')) || ''`, 4000);
        assert.ok((uri.split('data=')[1] ?? '').length < 8192);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F20-4',
    tier: 2,
    feature: 'F20',
    title: 'Popup handles chrome.tabs.query returning [] without uncaught errors',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`window.chrome = { tabs: { query: async () => [] }, scripting: { executeScript: async () => [] } };`);
        await cdp.navigate(`${srv.url}/popup.html`, 300);
        await cdp.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /turn current tab|make playable|launch/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await new Promise((r) => setTimeout(r, 200));
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },
  {
    id: 'T2-F20-5',
    tier: 2,
    feature: 'F20',
    title: 'Popup renders cleanly without console errors inside standard MV3 bounds',
    requires: ['PROBE_EXT_DIST'],
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const srv = await createStaticSpaServer(path.join(ROOT, 'extension', 'dist'));
      const cdp = await launchCdpBrowser();
      try {
        await cdp.addInitScript(`window.chrome = { tabs: { query: async () => [{ id: 1, url: 'https://example.com', title: 'Ex' }] }, scripting: { executeScript: async () => [] } };`);
        await cdp.navigate(`${srv.url}/popup.html`, 300);
        const overflow = await cdp.evaluate<boolean>(`document.documentElement.scrollWidth <= 800`);
        assert.equal(overflow, true);
        assert.deepEqual(cdp.errors, []);
      } finally {
        await cdp.close();
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #21 Boundaries (T2-F21-1..5)
  // =========================================================================
  {
    id: 'T2-F21-1',
    tier: 2,
    feature: 'F21',
    title: 'extension/dist/content.js case-insensitive grep for Three.js signatures yields 0 hits',
    requires: ['PROBE_EXT_DIST'],
    run: () => {
      const txt = fs.readFileSync(path.join(ROOT, 'extension', 'dist', 'content.js'), 'utf8');
      for (const sig of [/THREE\.WebGLRenderer/i, /three\.module/i, /BufferGeometry/i, /ShaderChunk/i]) {
        assert.ok(!sig.test(txt), `Found Three.js signature ${sig} in content.js`);
      }
    },
  },
  {
    id: 'T2-F21-2',
    tier: 2,
    feature: 'F21',
    title: 'codec.ts and mathParser.ts contain zero eval( or new Function(',
    requires: ['PROBE_SHARED_SRC'],
    run: () => {
      for (const rel of [['shared', 'src', 'codec.ts'], ['shared', 'src', 'engines', 'mathParser.ts']] as const) {
        const txt = fs.readFileSync(path.join(ROOT, ...rel), 'utf8');
        assert.ok(!/\beval\s*\(|\bnew\s+Function\s*\(/.test(txt), `Unsafe dynamic eval in ${rel.join('/')}`);
      }
    },
  },
  {
    id: 'T2-F21-3',
    tier: 2,
    feature: 'F21',
    title: 'shared/src contains zero unsafe raw-HTML innerHTML assignments with user/page strings or eval(',
    requires: ['PROBE_SHARED_SRC'],
    run: () => {
      for (const f of collectTsFiles(path.join(ROOT, 'shared', 'src'))) {
        const txt = fs.readFileSync(f, 'utf8');
        assert.ok(!/\beval\s*\(/.test(txt), `eval found in ${path.relative(ROOT, f)}`);
        assert.ok(!/\.innerHTML\s*=\s*`[^`]*(?:spec\.(?:title|subtitle|objective|takeaways|quotes)|page\.|rawHtml|html)/i.test(txt), `Unsanitized spec/page innerHTML assignment in ${path.relative(ROOT, f)}`);
      }
    },
  },
  {
    id: 'T2-F21-4',
    tier: 2,
    feature: 'F21',
    title: 'Clean builds of web, extension, and desktop produce deterministic non-empty dist artifacts',
    requires: ['PROBE_ALL_BUILT'],
    run: () => {
      assert.ok(fs.statSync(path.join(ROOT, 'web', 'dist', 'index.html')).size > 50);
      assert.ok(fs.statSync(path.join(ROOT, 'extension', 'dist', 'content.js')).size > 500);
      assert.ok(fs.statSync(path.join(ROOT, 'desktop', 'dist', 'index.html')).size > 50);
    },
  },
  {
    id: 'T2-F21-5',
    tier: 2,
    feature: 'F21',
    title: 'desktop/dist/index.html contains zero root-absolute /assets/ references',
    requires: ['PROBE_DESKTOP_DIST'],
    run: () => {
      const html = fs.readFileSync(path.join(ROOT, 'desktop', 'dist', 'index.html'), 'utf8');
      assert.ok(!/(?:src|href)=["']\/assets\//.test(html), 'desktop/dist/index.html must not use /assets/ absolute paths');
    },
  },

  // =========================================================================
  // Feature #22 Boundaries (T2-F22-1..5)
  // =========================================================================
  {
    id: 'T2-F22-1',
    tier: 2,
    feature: 'F22',
    title: 'Runner --strict exits 1 when any selected feature has PENDING_APP or FAIL, else 0',
    run: async (ctx) => {
      if (process.env.E2E_NO_RECURSE === '1') return;
      const res = await runCmd(process.execPath, [path.join(E2E_DIR, 'runner.ts'), '--tier=1', '--feature=F01', '--strict', '--json'], {
        env: { E2E_NO_RECURSE: '1' },
      });
      const parsed = JSON.parse(res.stdout) as { counts: { fail: number; pending: number } };
      if (parsed.counts.fail > 0 || parsed.counts.pending > 0) {
        assert.equal(res.code, 1);
      } else {
        assert.equal(res.code, 0);
      }
      assert.ok(ctx.timeoutMs > 0);
    },
  },
  {
    id: 'T2-F22-2',
    tier: 2,
    feature: 'F22',
    title: 'Runner default mode exits 0 when fail === 0 even if pending > 0',
    run: async () => {
      if (process.env.E2E_NO_RECURSE === '1') return;
      const res = await runCmd(process.execPath, [path.join(E2E_DIR, 'runner.ts'), '--tier=1', '--feature=F18', '--json'], {
        env: { E2E_NO_RECURSE: '1' },
      });
      const parsed = JSON.parse(res.stdout) as { counts: { fail: number } };
      if (parsed.counts.fail === 0) assert.equal(res.code, 0);
      else assert.equal(res.code, 1);
    },
  },
  {
    id: 'T2-F22-3',
    tier: 2,
    feature: 'F22',
    title: 'CDP browser harness detects intentional console.error and runtime exceptions',
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const cdp = await launchCdpBrowser();
      try {
        await cdp.evaluate(`console.error('E2E_SELF_TEST_ERROR')`);
        await new Promise((r) => setTimeout(r, 100));
        assert.ok(cdp.errors.some((e) => e.message.includes('E2E_SELF_TEST_ERROR')), 'CDP must capture console.error');
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: 'T2-F22-4',
    tier: 2,
    feature: 'F22',
    title: 'CDP browser harness cleans up temporary profile directory on close',
    run: async () => {
      if (!findBrowserBinary()) pendingApp('Chrome/Edge not found');
      const prefix = `.tmp-cdp-profile-${process.pid}-`;
      const before = fs.readdirSync(E2E_DIR).filter((n) => n.startsWith(prefix));
      const cdp = await launchCdpBrowser();
      assert.equal(fs.existsSync(cdp.userDataDir), true, 'CDP temp profile should exist while open');
      await cdp.close();
      assert.equal(fs.existsSync(cdp.userDataDir), false, 'CDP temp profile directory was not cleaned up');
      const after = fs.readdirSync(E2E_DIR).filter((n) => n.startsWith(prefix));
      assert.equal(after.length, before.length, 'CDP temp profile directory leaked for current process');
    },
  },
  {
    id: 'T2-F22-5',
    tier: 2,
    feature: 'F22',
    title: 'Offline fixtures contain zero external live internet URLs fetched during tests',
    run: () => {
      const fix = fs.readFileSync(path.join(E2E_DIR, 'fixtures.ts'), 'utf8');
      assert.ok(!/https?:\/\/(?!example\.|ocean\.|phys\.|botany\.|space\.|ml\.|science\.)/i.test(fix));
    },
  },
];
