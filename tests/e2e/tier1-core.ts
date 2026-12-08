import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT,
  exists,
  readJson,
  loadShared,
  evalMathExpr,
  getPaletteFromSpec,
  getMoodFromSpecOrTheme,
  installDomHarness,
  startLocalHttpServer,
  runCmd,
  pendingApp,
  createAndMountEngine,
} from './harness.ts';
import type { TestCase } from './harness.ts';
import {
  W01_SCIENTIFIC_FORMULA,
  W02_MULTI_SECTION_TUTORIAL,
  W03_MYTH_VS_FACT_QUIZ,
  W04_MEDIA_ARTICLE_OG_IMAGE,
  W06_MESSY_BOILERPLATE_PAGE,
} from './fixtures.ts';

const ALL_GENRES = [
  'platformer_2d',
  'rhythm_runner_2d',
  'lane_runner_3d',
  'dungeon_crawl_2d',
  'concept_blaster',
  'explorable_toy',
] as const;

const ALL_MOODS = ['cyber', 'nature', 'retro', 'editorial', 'space'] as const;
const PALETTE_KEYS = ['primary', 'secondary', 'accent', 'bg', 'surface', 'text', 'hazard'] as const;

function assertValidPalette(palette: Record<string, string> | undefined, label: string): void {
  assert.ok(palette && typeof palette === 'object', `${label}: palette must be an object`);
  for (const key of PALETTE_KEYS) {
    const val = palette[key];
    assert.equal(typeof val, 'string', `${label}: palette.${key} must be a string`);
    assert.ok(val.trim().length > 0, `${label}: palette.${key} must be non-empty`);
  }
}

export const tier1CoreTests: TestCase[] = [
  // =========================================================================
  // Feature #1: Monorepo & strict TS config (T1-F01-1..5)
  // =========================================================================
  {
    id: 'T1-F01-1',
    tier: 1,
    feature: 'F01',
    title: 'Root package.json declares workspaces shared, desktop, web, extension',
    requires: ['PROBE_ROOT'],
    run: () => {
      const pkg = readJson<{ workspaces?: string[] }>('package.json');
      assert.ok(Array.isArray(pkg.workspaces), 'workspaces must be an array');
      for (const ws of ['shared', 'desktop', 'web', 'extension']) {
        assert.ok(pkg.workspaces.includes(ws), `workspaces must include "${ws}"`);
      }
    },
  },
  {
    id: 'T1-F01-2',
    tier: 1,
    feature: 'F01',
    title: 'tsconfig.base.json enforces strict, noUncheckedIndexedAccess, bundler, ES2022',
    requires: ['PROBE_ROOT'],
    run: () => {
      const tsBase = readJson<{ compilerOptions?: Record<string, unknown> }>('tsconfig.base.json');
      const opts = tsBase.compilerOptions ?? {};
      assert.equal(opts.strict, true, 'strict must be true');
      assert.equal(opts.noUncheckedIndexedAccess, true, 'noUncheckedIndexedAccess must be true');
      assert.equal(String(opts.moduleResolution ?? '').toLowerCase(), 'bundler', 'moduleResolution must be bundler');
      assert.equal(String(opts.target ?? '').toUpperCase(), 'ES2022', 'target must be ES2022');
    },
  },
  {
    id: 'T1-F01-3',
    tier: 1,
    feature: 'F01',
    title: 'Root package.json exposes typecheck and web/extension/desktop build scripts',
    requires: ['PROBE_ROOT'],
    run: () => {
      const pkg = readJson<{ scripts?: Record<string, string> }>('package.json');
      const scripts = pkg.scripts ?? {};
      assert.ok(typeof scripts.typecheck === 'string' && scripts.typecheck.length > 0, 'typecheck script required');
      assert.ok(typeof scripts['build:web'] === 'string', 'build:web script required');
      assert.ok(typeof scripts['build:extension'] === 'string', 'build:extension script required');
      assert.ok(typeof scripts['build:desktop'] === 'string', 'build:desktop script required');
    },
  },
  {
    id: 'T1-F01-4',
    tier: 1,
    feature: 'F01',
    title: 'All 4 workspaces have valid tsconfig.json extending tsconfig.base.json',
    requires: ['PROBE_ROOT'],
    run: () => {
      for (const ws of ['shared', 'desktop', 'web', 'extension']) {
        if (!exists(ws, 'tsconfig.json')) {
          pendingApp(`${ws}/tsconfig.json not created yet`);
        }
        const cfg = readJson<{ extends?: string; compilerOptions?: Record<string, unknown> }>(ws, 'tsconfig.json');
        const extendsBase = typeof cfg.extends === 'string' && cfg.extends.includes('tsconfig.base.json');
        const explicitStrict = cfg.compilerOptions?.strict === true && cfg.compilerOptions?.noUncheckedIndexedAccess === true;
        assert.ok(extendsBase || explicitStrict, `${ws}/tsconfig.json must extend tsconfig.base.json or preserve strict flags`);
      }
    },
  },
  {
    id: 'T1-F01-5',
    tier: 1,
    feature: 'F01',
    title: 'npm run typecheck passes with exit code 0 across all workspaces',
    requires: ['PROBE_ROOT'],
    run: async (ctx) => {
      for (const ws of ['shared', 'desktop', 'web', 'extension']) {
        if (!exists(ws, 'package.json') || !exists(ws, 'tsconfig.json')) {
          pendingApp(`Workspace ${ws} not scaffolded yet for full typecheck`);
        }
      }
      if (!exists('node_modules', 'typescript')) {
        pendingApp('typescript not installed in node_modules yet');
      }
      const res = await runCmd('npm', ['run', 'typecheck'], { timeoutMs: Math.max(ctx.timeoutMs, 90000) });
      assert.equal(res.code, 0, `npm run typecheck failed:\n${res.stdout}\n${res.stderr}`);
    },
  },

  // =========================================================================
  // Feature #2: /shared subpath exports & zero-Node boundary (T1-F02-1..5)
  // =========================================================================
  {
    id: 'T1-F02-1',
    tier: 1,
    feature: 'F02',
    title: 'shared/package.json defines subpath exports ".", "./engines-2d", "./engines"',
    requires: ['PROBE_ROOT'],
    run: () => {
      const pkg = readJson<{ exports?: Record<string, unknown> }>('shared', 'package.json');
      assert.ok(pkg.exports && '.' in pkg.exports, 'exports["."] missing');
      assert.ok(pkg.exports && './engines-2d' in pkg.exports, 'exports["./engines-2d"] missing');
      assert.ok(pkg.exports && './engines' in pkg.exports, 'exports["./engines"] missing');
    },
  },
  {
    id: 'T1-F02-2',
    tier: 1,
    feature: 'F02',
    title: '@make-it-playable/shared root export exposes all core APIs',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      for (const name of [
        'extractFromHtml',
        'extractFromText',
        'deriveTheme',
        'encodeSpec',
        'decodeSpec',
        'buildShareLinks',
        'autoPickGenre',
        'compileDeterministic',
        'compileWithLlm',
        'SoundEngine',
        'STARTER_CARTRIDGES',
      ]) {
        assert.ok(name in shared && shared[name] !== undefined, `Missing root export: ${name}`);
      }
    },
  },
  {
    id: 'T1-F02-3',
    tier: 1,
    feature: 'F02',
    title: '@make-it-playable/shared/engines-2d exposes 2D mount, JuiceManager, and mathParser',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      assert.equal(typeof e2d.mount2DEngine, 'function', 'mount2DEngine must be a function');
      assert.equal(typeof e2d.JuiceManager, 'function', 'JuiceManager must be a constructor/class');
      assert.equal(typeof e2d.parseMathExpression, 'function', 'parseMathExpression must be a function');
      assert.equal(typeof e2d.evaluateMathAst, 'function', 'evaluateMathAst must be a function');
    },
  },
  {
    id: 'T1-F02-4',
    tier: 1,
    feature: 'F02',
    title: '@make-it-playable/shared/engines exposes mountGameEngine',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const engines = await loadShared('./engines');
      assert.equal(typeof engines.mountGameEngine, 'function', 'mountGameEngine must be a function');
    },
  },
  {
    id: 'T1-F02-5',
    tier: 1,
    feature: 'F02',
    title: 'shared/src contains zero Node-only built-in imports',
    requires: ['PROBE_SHARED_SRC'],
    run: () => {
      const sharedSrc = path.join(ROOT, 'shared', 'src');
      const forbidden = /\bfrom\s+['"](?:node:[^'"]+|fs|path|http|https|child_process|os|crypto|net|vm|electron)['"]|require\(\s*['"](?:node:[^'"]+|fs|path|http|https|child_process|os|crypto|electron)['"]\s*\)/;
      const walk = (dir: string): void => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(full);
          else if (ent.name.endsWith('.ts') || ent.name.endsWith('.tsx')) {
            const content = fs.readFileSync(full, 'utf8');
            const m = content.match(forbidden);
            assert.equal(m, null, `Node-only import found in ${path.relative(ROOT, full)}: ${m?.[0]}`);
          }
        }
      };
      walk(sharedSrc);
    },
  },

  // =========================================================================
  // Feature #3: PlayableSpec DSL & types (T1-F03-1..5)
  // =========================================================================
  {
    id: 'T1-F03-1',
    tier: 1,
    feature: 'F03',
    title: 'Every starter cartridge conforms to PlayableSpec shape',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const starters = shared.STARTER_CARTRIDGES as Array<Record<string, any>>;
      assert.ok(Array.isArray(starters) && starters.length === 6, 'Expected 6 STARTER_CARTRIDGES');
      for (const s of starters) {
        assert.ok(ALL_GENRES.includes(s.genre), `Invalid starter genre: ${s.genre}`);
        assert.equal(typeof s.title, 'string');
        assert.ok(s.title.trim().length > 0, 'Starter title must be non-empty');
        assertValidPalette(getPaletteFromSpec(s), `starter(${s.genre})`);
        assert.ok(Array.isArray(s.takeaways) && s.takeaways.length > 0, `Starter ${s.genre} needs takeaways`);
      }
    },
  },
  {
    id: 'T1-F03-2',
    tier: 1,
    feature: 'F03',
    title: 'compileDeterministic produces PlayableSpec with valid ThemeMood',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/guide');
      const spec = shared.compileDeterministic(page, 'auto') as Record<string, any>;
      const mood = getMoodFromSpecOrTheme(spec);
      assert.ok(mood && (ALL_MOODS as readonly string[]).includes(mood), `Invalid mood: ${String(mood)}`);
    },
  },
  {
    id: 'T1-F03-3',
    tier: 1,
    feature: 'F03',
    title: 'Compiled specs across all 6 genres carry full 7-color Palette',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W01_SCIENTIFIC_FORMULA, 'https://example.com/physics');
      for (const genre of ALL_GENRES) {
        const spec = shared.compileDeterministic(page, genre) as Record<string, any>;
        assert.equal(spec.genre, genre);
        assertValidPalette(getPaletteFromSpec(spec), genre);
      }
    },
  },
  {
    id: 'T1-F03-4',
    tier: 1,
    feature: 'F03',
    title: 'extractFromHtml returns structured ExtractedPage fields',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/guide') as Record<string, any>;
      assert.equal(typeof page.title, 'string');
      assert.ok(Array.isArray(page.headings) && page.headings.length >= 3, 'Expected extracted headings');
      assert.ok(Array.isArray(page.paragraphs) && page.paragraphs.length >= 2, 'Expected extracted paragraphs');
      assert.ok(Array.isArray(page.links), 'Expected links array');
    },
  },
  {
    id: 'T1-F03-5',
    tier: 1,
    feature: 'F03',
    title: 'LlmConfig and LibraryEntry contract structures compose cleanly with shared codec',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText('Solar panels convert photons into DC electricity.', 'Solar 101');
      const spec = shared.compileDeterministic(page, 'platformer_2d');
      const entry = {
        id: 'entry-1',
        spec,
        pinned: false,
        createdAt: Date.now(),
        lastPlayedAt: Date.now(),
        playCount: 1,
      };
      const llmCfg = { provider: 'none' as const, apiKey: '' };
      const compiled = await shared.compileWithLlm(page, 'auto', llmCfg);
      assert.ok(ALL_GENRES.includes(compiled.genre));
      assert.equal(entry.playCount, 1);
      assert.ok(shared.decodeSpec(shared.encodeSpec(entry.spec)) !== null);
    },
  },

  // =========================================================================
  // Feature #4: Pure-TS extractor.ts (T1-F04-1..5)
  // =========================================================================
  {
    id: 'T1-F04-1',
    tier: 1,
    feature: 'F04',
    title: 'extractFromHtml reads head metadata (og:title, og:description, og:image, theme-color, favicon, author)',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W04_MEDIA_ARTICLE_OG_IMAGE, 'https://ocean.example.com/articles/deep') as Record<string, any>;
      const serialized = JSON.stringify(page);
      assert.ok(serialized.includes('Deep Sea Bioluminescence'), 'Should extract title/og:title');
      assert.ok(serialized.includes('4000 meters') || serialized.includes('bioluminescence'), 'Should extract description/body');
      assert.ok(serialized.includes('https://ocean.example.com/media/abyss-banner.png'), 'Should extract & resolve og:image');
      assert.ok(serialized.toLowerCase().includes('#00e5ff'), 'Should extract theme-color');
      assert.ok(serialized.includes('https://ocean.example.com/icons/submarine.ico'), 'Should extract & resolve favicon');
    },
  },
  {
    id: 'T1-F04-2',
    tier: 1,
    feature: 'F04',
    title: 'extractFromHtml prioritizes <article> / <main> over outer div clutter',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const html = `<!DOCTYPE html><html><body>
        <div class="sidebar-noise"><p>BUY CHEAP WIDGETS NOW PROMO AD</p></div>
        <article><h1>Quantum Tunneling</h1><p>Particles traverse potential barriers via wave amplitude decay.</p></article>
        <div class="bottom-junk"><p>Subscribe to daily spam digest.</p></div>
      </body></html>`;
      const page = shared.extractFromHtml(html, 'https://phys.example.com/qt') as Record<string, any>;
      const joined = [...(page.headings ?? []), ...(page.paragraphs ?? [])].join(' ');
      assert.ok(joined.includes('Wave amplitude decay') || joined.includes('potential barriers'), 'Should retain article content');
      assert.ok(!joined.includes('BUY CHEAP WIDGETS NOW'), 'Should deprioritize/exclude outer clutter when article exists');
    },
  },
  {
    id: 'T1-F04-3',
    tier: 1,
    feature: 'F04',
    title: 'extractFromHtml strips nav, header, footer, aside, script, style, noscript, svg, and ARIA boilerplate',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W06_MESSY_BOILERPLATE_PAGE, 'https://botany.example.com/leaf') as Record<string, any>;
      const bodyText = [
        ...(page.headings ?? []),
        ...(page.paragraphs ?? []),
        ...(page.facts ?? page.bullets ?? []),
      ].join(' ');
      assert.ok(bodyText.includes('Chloroplasts absorb red and blue photons'), 'Core article text must survive');
      for (const noise of ['SCRIPT_LEAK_TOKEN', 'SVG_NOISE_TOKEN', 'Cookie Settings', 'Sponsored Ad', 'Banner Promo', 'Sidebar Navigation Clutter', 'Contentinfo Footer Noise', 'Enable JavaScript Boilerplate']) {
        assert.ok(!bodyText.includes(noise), `Boilerplate leaked: ${noise}`);
      }
    },
  },
  {
    id: 'T1-F04-4',
    tier: 1,
    feature: 'F04',
    title: 'extractFromHtml resolves relative og:image, favicon, links, and img src against base URL',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/posts/post-1') as Record<string, any>;
      const serialized = JSON.stringify(page);
      assert.ok(serialized.includes('https://example.com/assets/favicon.png'), 'Relative root favicon resolved');
      assert.ok(serialized.includes('https://example.com/papers/raft.pdf'), 'Relative link resolved');
      assert.ok(serialized.includes('https://example.org/paxos'), 'Absolute link preserved');
    },
  },
  {
    id: 'T1-F04-5',
    tier: 1,
    feature: 'F04',
    title: 'extractFromText and deriveTheme produce valid structured output, mood, and 7-color palette',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText(
        'Neural networks optimize weights via gradient descent. Learning rate 0.01 stabilizes convergence.',
        'Gradient Descent Notes',
        'https://ml.example.com/gd'
      );
      assert.ok(page.title.includes('Gradient Descent'));
      const theme = shared.deriveTheme(page) as Record<string, any>;
      const mood = getMoodFromSpecOrTheme(theme);
      assert.ok(mood && (ALL_MOODS as readonly string[]).includes(mood), `Invalid mood: ${String(mood)}`);
      assertValidPalette(getPaletteFromSpec(theme), 'deriveTheme');
    },
  },

  // =========================================================================
  // Feature #5: codec.ts (lz-string < 8 KB) (T1-F05-1..5)
  // =========================================================================
  {
    id: 'T1-F05-1',
    tier: 1,
    feature: 'F05',
    title: 'encodeSpec returns URL-safe compressed string < 8192 characters',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/raft');
      const spec = shared.compileDeterministic(page, 'platformer_2d');
      const encoded = shared.encodeSpec(spec) as string;
      assert.equal(typeof encoded, 'string');
      assert.ok(encoded.length > 10 && encoded.length < 8192, `Encoded length ${encoded.length} out of bounds`);
      assert.ok(!/[\s#<>"'{}|\\^`]/.test(encoded), 'Encoded string must be URL-safe');
    },
  },
  {
    id: 'T1-F05-2',
    tier: 1,
    feature: 'F05',
    title: 'decodeSpec(encodeSpec(spec)) round-trips genre, title, palette, and takeaways',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W03_MYTH_VS_FACT_QUIZ, 'https://space.example.com/myths');
      const spec = shared.compileDeterministic(page, 'concept_blaster');
      const decoded = shared.decodeSpec(shared.encodeSpec(spec)) as Record<string, any> | null;
      assert.ok(decoded !== null, 'decodeSpec returned null');
      assert.equal(decoded.genre, spec.genre);
      assert.equal(decoded.title, spec.title);
      assert.deepEqual(getPaletteFromSpec(decoded), getPaletteFromSpec(spec));
      assert.ok(Array.isArray(decoded.takeaways) && decoded.takeaways.length > 0);
    },
  },
  {
    id: 'T1-F05-3',
    tier: 1,
    feature: 'F05',
    title: 'decodeSpec accepts raw, #data=, ?data=, and playable://open?data= payloads',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const starter = shared.STARTER_CARTRIDGES[0];
      const payload = shared.encodeSpec(starter) as string;
      for (const variant of [
        payload,
        `#data=${payload}`,
        `?data=${payload}`,
        `playable://open?data=${payload}`,
        `https://play.example.com/play#data=${payload}`,
      ]) {
        const dec = shared.decodeSpec(variant);
        assert.ok(dec !== null && dec.title === starter.title, `Failed to decode variant: ${variant.slice(0, 30)}`);
      }
    },
  },
  {
    id: 'T1-F05-4',
    tier: 1,
    feature: 'F05',
    title: 'buildShareLinks generates consistent playableUri and webUrl sharing the same payload',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const starter = shared.STARTER_CARTRIDGES[1];
      const links = shared.buildShareLinks(starter, 'https://play.example.com') as { playableUri: string; webUrl: string };
      assert.ok(links.playableUri.startsWith('playable://open?data='), `Unexpected playableUri: ${links.playableUri}`);
      assert.ok(links.webUrl.startsWith('https://play.example.com/play#data='), `Unexpected webUrl: ${links.webUrl}`);
      const p1 = links.playableUri.split('data=')[1];
      const p2 = links.webUrl.split('data=')[1];
      assert.equal(p1, p2, 'playableUri and webUrl payloads must match');
    },
  },
  {
    id: 'T1-F05-5',
    tier: 1,
    feature: 'F05',
    title: 'All 6 starter cartridges survive buildShareLinks -> decodeSpec round-trip',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      for (const starter of shared.STARTER_CARTRIDGES) {
        const links = shared.buildShareLinks(starter, 'https://arcade.local');
        const decA = shared.decodeSpec(links.playableUri);
        const decB = shared.decodeSpec(links.webUrl);
        assert.ok(decA && decB);
        assert.equal(decA.genre, starter.genre);
        assert.equal(decB.genre, starter.genre);
        assert.equal(decA.title, starter.title);
      }
    },
  },

  // =========================================================================
  // Feature #6: compiler.ts (Deterministic + LLM) (T1-F06-1..5)
  // =========================================================================
  {
    id: 'T1-F06-1',
    tier: 1,
    feature: 'F06',
    title: 'autoPickGenre selects context-appropriate GameGenre for formula and myth/fact pages',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const formulaPage = shared.extractFromHtml(W01_SCIENTIFIC_FORMULA, 'https://example.com/pendulum');
      const mythPage = shared.extractFromHtml(W03_MYTH_VS_FACT_QUIZ, 'https://example.com/myths');
      const gFormula = shared.autoPickGenre(formulaPage);
      const gMyth = shared.autoPickGenre(mythPage);
      assert.ok((ALL_GENRES as readonly string[]).includes(gFormula), `Invalid autoPickGenre result: ${gFormula}`);
      assert.ok((ALL_GENRES as readonly string[]).includes(gMyth), `Invalid autoPickGenre result: ${gMyth}`);
      assert.equal(gFormula, 'explorable_toy', 'Formula-heavy physics page should pick explorable_toy');
      assert.equal(gMyth, 'concept_blaster', 'Myth-vs-fact quiz page should pick concept_blaster');
    },
  },
  {
    id: 'T1-F06-2',
    tier: 1,
    feature: 'F06',
    title: 'compileDeterministic works 100% offline with zero network fetch calls',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const origFetch = globalThis.fetch;
      let fetchCalled = false;
      globalThis.fetch = (async () => {
        fetchCalled = true;
        throw new Error('Network call forbidden in compileDeterministic');
      }) as typeof fetch;
      try {
        const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/raft');
        const spec = shared.compileDeterministic(page, 'auto');
        assert.equal(fetchCalled, false, 'compileDeterministic must not call fetch');
        assert.ok(ALL_GENRES.includes(spec.genre));
        assert.ok(spec.title.length > 0);
      } finally {
        globalThis.fetch = origFetch;
      }
    },
  },
  {
    id: 'T1-F06-3',
    tier: 1,
    feature: 'F06',
    title: 'compileDeterministic honors explicit override across all 6 genres',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://example.com/raft');
      for (const genre of ALL_GENRES) {
        const spec = shared.compileDeterministic(page, genre);
        assert.equal(spec.genre, genre, `Expected explicit genre ${genre}, got ${spec.genre}`);
      }
    },
  },
  {
    id: 'T1-F06-4',
    tier: 1,
    feature: 'F06',
    title: 'compileWithLlm calls OpenAI-compatible /v1/chat/completions mock server and parses PlayableSpec',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText('Orbital mechanics govern satellite trajectories.', 'Orbital Mechanics');
      const expectedSpec = shared.compileDeterministic(page, 'lane_runner_3d');
      expectedSpec.title = 'LLM Orbital Override';

      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(expectedSpec) } }],
          })
        );
      });
      try {
        const out = await shared.compileWithLlm(page, 'auto', {
          provider: 'openai',
          apiKey: 'test-key-local',
          baseUrl: `${srv.url}/v1`,
          model: 'gpt-test',
        });
        assert.ok(srv.requests.length >= 1, 'Expected HTTP request to local OpenAI mock');
        assert.equal(out.title, 'LLM Orbital Override');
        assert.equal(out.compiledBy, 'llm');
      } finally {
        await srv.close();
      }
    },
  },
  {
    id: 'T1-F06-5',
    tier: 1,
    feature: 'F06',
    title: 'compileWithLlm handles Gemini REST mock and provider: none fallback cleanly',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromText('Photosynthesis turns sunlight into glucose.', 'Botany Basics');
      const noneSpec = await shared.compileWithLlm(page, 'platformer_2d', { provider: 'none', apiKey: '' });
      assert.equal(noneSpec.genre, 'platformer_2d');

      const geminiSpec = shared.compileDeterministic(page, 'dungeon_crawl_2d');
      geminiSpec.title = 'Gemini Botany Dungeon';
      const srv = await startLocalHttpServer((_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(geminiSpec) }] } }],
          })
        );
      });
      try {
        const out = await shared.compileWithLlm(page, 'auto', {
          provider: 'gemini',
          apiKey: 'gemini-local-test',
          baseUrl: srv.url,
          model: 'gemini-test',
        });
        // If implementation ignores custom baseUrl for Gemini, it falls back deterministically without throwing
        assert.ok(ALL_GENRES.includes(out.genre));
        if (srv.requests.length > 0) {
          assert.equal(out.title, 'Gemini Botany Dungeon');
        }
      } finally {
        await srv.close();
      }
    },
  },

  // =========================================================================
  // Feature #7: audio.ts WebAudio synth (T1-F07-1..5)
  // =========================================================================
  {
    id: 'T1-F07-1',
    tier: 1,
    feature: 'F07',
    title: 'SoundEngine initializes cleanly with and without AudioContext',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h1 = installDomHarness({ disableAudio: true });
      try {
        const s1 = new shared.SoundEngine();
        assert.ok(s1 !== null);
        s1.dispose?.() ?? s1.destroy?.();
      } finally {
        h1.cleanup();
      }
      const h2 = installDomHarness({ disableAudio: false });
      try {
        const s2 = new shared.SoundEngine();
        assert.ok(s2 !== null);
        s2.dispose?.() ?? s2.destroy?.();
      } finally {
        h2.cleanup();
      }
    },
  },
  {
    id: 'T1-F07-2',
    tier: 1,
    feature: 'F07',
    title: 'SoundEngine SFX methods drive WebAudio oscillator and gain nodes',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness();
      try {
        const s = new shared.SoundEngine();
        const triggered = [
          () => s.playJump?.(),
          () => s.playCollect?.(),
          () => s.playHit?.(),
          () => s.playWin?.(),
          () => s.playSfx?.('jump'),
        ];
        for (const fn of triggered) fn();
        assert.ok(h.audioCalls.createOscillatorCount > 0, 'Expected WebAudio oscillator creation');
        assert.ok(h.audioCalls.oscStartCount > 0, 'Expected oscillator start()');
        s.dispose?.() ?? s.destroy?.();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F07-3',
    tier: 1,
    feature: 'F07',
    title: 'SoundEngine BPM beat loop starts and stops cleanly',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness();
      try {
        const s = new shared.SoundEngine();
        s.unlock?.();
        const startBeat = s.startBeat ?? s.startMusic;
        const stopBeat = s.stopBeat ?? s.stopMusic ?? s.stop;
        assert.equal(typeof startBeat, 'function', 'SoundEngine must expose startBeat/startMusic');
        assert.equal(typeof stopBeat, 'function', 'SoundEngine must expose stopBeat/stopMusic');
        let beatCallbacks = 0;
        startBeat.call(s, 240, () => { beatCallbacks++; });
        await new Promise((r) => setTimeout(r, 320));
        const countDuring = h.audioCalls.oscStartCount;
        const cbDuring = beatCallbacks;
        stopBeat.call(s);
        await new Promise((r) => setTimeout(r, 200));
        const countAfterStop = h.audioCalls.oscStartCount;
        assert.ok(countDuring >= 1 || cbDuring >= 1, 'Beat loop should trigger at least one note/tick');
        assert.equal(countAfterStop, countDuring, 'Beat loop must stop firing after stopBeat()');
        assert.equal(beatCallbacks, cbDuring, 'Beat callback must stop firing after stopBeat()');
        s.dispose?.() ?? s.destroy?.();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F07-4',
    tier: 1,
    feature: 'F07',
    title: 'SoundEngine mute silences/gates subsequent SFX playback',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness();
      try {
        const s = new shared.SoundEngine();
        if (typeof s.setMuted === 'function') s.setMuted(true);
        else if (typeof s.mute === 'function') s.mute(true);
        else s.muted = true;
        const before = h.audioCalls.oscStartCount;
        s.playJump?.();
        s.playCollect?.();
        s.playSfx?.('collect');
        const after = h.audioCalls.oscStartCount;
        const mutedViaZeroGain = h.audioCalls.gainValues.some((v) => v === 0);
        assert.ok(after === before || mutedViaZeroGain, 'Mute must either skip oscillator start or zero gain');
        s.dispose?.() ?? s.destroy?.();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F07-5',
    tier: 1,
    feature: 'F07',
    title: 'SoundEngine dispose/destroy clears beat intervals and releases audio resources',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const h = installDomHarness();
      try {
        const s = new shared.SoundEngine();
        const startBeat = s.startBeat ?? s.startMusic;
        startBeat?.call(s, 180);
        const dispose = s.dispose ?? s.destroy;
        assert.equal(typeof dispose, 'function', 'SoundEngine must expose dispose/destroy');
        dispose.call(s);
        const countAtDispose = h.audioCalls.oscStartCount;
        await new Promise((r) => setTimeout(r, 250));
        assert.equal(h.audioCalls.oscStartCount, countAtDispose, 'No beat notes may fire after dispose');
      } finally {
        h.cleanup();
      }
    },
  },

  // =========================================================================
  // Feature #8: juice.ts Arcade Juice (T1-F08-1..5)
  // =========================================================================
  {
    id: 'T1-F08-1',
    tier: 1,
    feature: 'F08',
    title: 'JuiceManager triggerShake produces non-zero offsets and decays to {0, 0}',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const jm = new e2d.JuiceManager();
      jm.triggerShake(10, 0.25);
      const active = jm.getOffset();
      assert.ok(Number.isFinite(active.x) && Number.isFinite(active.y));
      assert.ok(Math.abs(active.x) > 0 || Math.abs(active.y) > 0, 'Active shake should yield non-zero offset');
      jm.update(0.5);
      const after = jm.getOffset();
      assert.equal(after.x, 0);
      assert.equal(after.y, 0);
    },
  },
  {
    id: 'T1-F08-2',
    tier: 1,
    feature: 'F08',
    title: 'JuiceManager burst spawns particles drawn to Canvas2D context',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness();
      try {
        const canvas = h.container.ownerDocument?.createElement('canvas') ?? globalThis.document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        const jm = new e2d.JuiceManager();
        jm.burst(120, 140, '#ff00aa', 12);
        jm.update(0.016);
        jm.draw(ctx);
        const particleDraws = h.canvasCalls.filter((c) => c.op === 'fillRect' || c.op === 'arc' || c.op === 'fill');
        assert.ok(particleDraws.length > 0, 'Expected particle draw calls on 2D context');
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F08-3',
    tier: 1,
    feature: 'F08',
    title: 'JuiceManager floatText draws popup string and expires after duration',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness();
      try {
        const ctx = globalThis.document.createElement('canvas').getContext('2d');
        const jm = new e2d.JuiceManager();
        jm.floatText(100, 100, '+50 INSIGHT', '#00ffcc');
        jm.update(0.05);
        jm.draw(ctx);
        const textDraws = h.canvasCalls.filter((c) => c.op === 'fillText' && String(c.args[0]).includes('+50 INSIGHT'));
        assert.ok(textDraws.length >= 1, 'Expected fillText call with floating text');
        h.canvasCalls.length = 0;
        for (let i = 0; i < 20; i++) jm.update(0.2);
        jm.draw(ctx);
        const textAfter = h.canvasCalls.filter((c) => c.op === 'fillText' && String(c.args[0]).includes('+50 INSIGHT'));
        assert.equal(textAfter.length, 0, 'Expired floatText must not render forever');
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F08-4',
    tier: 1,
    feature: 'F08',
    title: 'JuiceManager clears particle and text queues after full expiry',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness();
      try {
        const ctx = globalThis.document.createElement('canvas').getContext('2d');
        const jm = new e2d.JuiceManager();
        jm.burst(50, 50, '#ffffff', 20);
        jm.floatText(50, 50, 'TEMP', '#ffffff');
        for (let i = 0; i < 30; i++) jm.update(0.2);
        h.canvasCalls.length = 0;
        jm.draw(ctx);
        assert.equal(h.canvasCalls.filter((c) => c.op === 'fillRect' || c.op === 'arc' || c.op === 'fillText').length, 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F08-5',
    tier: 1,
    feature: 'F08',
    title: 'JuiceManager composes concurrent bursts, floatTexts, and shakes without NaN',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness();
      try {
        const ctx = globalThis.document.createElement('canvas').getContext('2d');
        const jm = new e2d.JuiceManager();
        for (let i = 0; i < 5; i++) {
          jm.burst(i * 40, i * 30, '#38bdf8', 8);
          jm.floatText(i * 40, i * 30, `POP ${i}`, '#facc15');
          jm.triggerShake(4 + i, 0.2);
        }
        jm.update(0.016);
        const off = jm.getOffset();
        assert.ok(Number.isFinite(off.x) && Number.isFinite(off.y));
        jm.draw(ctx);
      } finally {
        h.cleanup();
      }
    },
  },

  // =========================================================================
  // Feature #9: mathParser.ts safe parser (T1-F09-1..5)
  // =========================================================================
  {
    id: 'T1-F09-1',
    tier: 1,
    feature: 'F09',
    title: 'mathParser evaluates +, -, *, /, unary -, and parentheses accurately',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      assert.equal(evalMathExpr(e2d, '2 + 3 * (4 - 1)'), 11);
      assert.equal(evalMathExpr(e2d, '-5 + 2'), -3);
      assert.equal(evalMathExpr(e2d, '-(3 + 4) * 2'), -14);
      assert.equal(evalMathExpr(e2d, '18 / 3 / 2'), 3);
    },
  },
  {
    id: 'T1-F09-2',
    tier: 1,
    feature: 'F09',
    title: 'mathParser evaluates exponentiation ^ with higher precedence than *',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      assert.equal(evalMathExpr(e2d, '2^3'), 8);
      assert.equal(evalMathExpr(e2d, '2 * 3^2'), 18);
      assert.equal(evalMathExpr(e2d, '(1 + 2)^3'), 27);
    },
  },
  {
    id: 'T1-F09-3',
    tier: 1,
    feature: 'F09',
    title: 'mathParser binds PI, E, and arbitrary slider variables',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const circ = evalMathExpr(e2d, '2 * PI * r', { r: 3 });
      assert.ok(Math.abs(circ - 2 * Math.PI * 3) < 1e-9);
      const euler = evalMathExpr(e2d, 'E^2');
      assert.ok(Math.abs(euler - Math.E ** 2) < 1e-9);
      assert.equal(evalMathExpr(e2d, 'a * x + b', { a: 4, x: 5, b: -2 }), 18);
    },
  },
  {
    id: 'T1-F09-4',
    tier: 1,
    feature: 'F09',
    title: 'mathParser evaluates sin, cos, tan, sqrt, abs, log, exp, min, max, pow',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const checks: Array<[string, number]> = [
        ['sin(0.5)', Math.sin(0.5)],
        ['cos(0.5)', Math.cos(0.5)],
        ['tan(0.5)', Math.tan(0.5)],
        ['sqrt(49)', 7],
        ['abs(-12.5)', 12.5],
        ['log(E)', 1],
        ['exp(2)', Math.exp(2)],
        ['min(9, 4)', 4],
        ['max(9, 4)', 9],
        ['pow(3, 4)', 81],
      ];
      for (const [expr, expected] of checks) {
        const actual = evalMathExpr(e2d, expr);
        assert.ok(Math.abs(actual - expected) < 1e-9, `${expr}: expected ${expected}, got ${actual}`);
      }
    },
  },
  {
    id: 'T1-F09-5',
    tier: 1,
    feature: 'F09',
    title: 'Parsing once and evaluating across sample vector produces expected damped curve',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const e2d = await loadShared('./engines-2d');
      const parsed = e2d.parseMathExpression('sin(x) * exp(-0.1 * x)');
      const node = parsed && typeof parsed === 'object' && 'ast' in parsed ? parsed.ast : parsed;
      const ys = [0, 1, 2, 3, 4].map((x) => e2d.evaluateMathAst(node, { x }));
      assert.equal(ys[0], 0);
      assert.ok(ys[1]! > 0 && Number.isFinite(ys[4]!));
    },
  },

  // =========================================================================
  // Feature #10: 6 60fps Game/Sim Engines + engines2d (T1-F10-1..5)
  // =========================================================================
  {
    id: 'T1-F10-1',
    tier: 1,
    feature: 'F10',
    title: 'mountGameEngine mounts platformer_2d, renders 60 frames, accepts keys, cleans up on destroy',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const spec = shared.compileDeterministic(shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL), 'platformer_2d');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, {});
        assert.ok(h.container.children.length > 0, 'platformer_2d must append DOM/canvas elements');
        h.stepFrames(15);
        h.dispatchKey('ArrowRight', 'keydown');
        h.dispatchKey('Space', 'keydown');
        h.dispatchKey('Shift', 'keydown', { shiftKey: true });
        h.stepFrames(45);
        h.dispatchKey('ArrowRight', 'keyup');
        assert.ok(h.canvasCalls.length > 10, 'Expected Canvas2D draw calls during 60 frames');
        inst.destroy();
        assert.equal(h.activeRafCount(), 0, 'RAF loop must cancel on destroy');
        assert.equal(h.listenerCount(), 0, 'Event listeners must clean up on destroy');
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F10-2',
    tier: 1,
    feature: 'F10',
    title: 'mountGameEngine mounts rhythm_runner_2d and honors pause, resume, restart',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const spec = shared.STARTER_CARTRIDGES.find((c: any) => c.genre === 'rhythm_runner_2d')
          ?? shared.compileDeterministic(shared.extractFromText('128 BPM beat runner'), 'rhythm_runner_2d');
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { muted: true });
        h.stepFrames(20);
        inst.pause();
        const callsAtPause = h.canvasCalls.length;
        h.stepFrames(10);
        const pausedDrewOverlay = h.canvasCalls.slice(callsAtPause).some((c) => c.op === 'fillText' && String(c.args[0]).includes('PAUSED'));
        assert.ok(h.canvasCalls.length === callsAtPause || pausedDrewOverlay, 'Paused engine must freeze updates or draw PAUSED overlay');
        inst.resume();
        h.stepFrames(15);
        assert.ok(h.canvasCalls.length > callsAtPause, 'Resumed engine must continue rendering');
        inst.restart();
        h.stepFrames(10);
        inst.destroy();
        assert.equal(h.activeRafCount(), 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F10-3',
    tier: 1,
    feature: 'F10',
    title: 'mountGameEngine mounts dungeon_crawl_2d and concept_blaster cleanly with keyboard input',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        for (const genre of ['dungeon_crawl_2d', 'concept_blaster'] as const) {
          h.canvasCalls.length = 0;
          const page = shared.extractFromHtml(genre === 'concept_blaster' ? W03_MYTH_VS_FACT_QUIZ : W02_MULTI_SECTION_TUTORIAL);
          const spec = shared.compileDeterministic(page, genre);
          const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, {
            onScoreChange: () => {},
            onTakeaway: () => {},
          });
          h.stepFrames(15);
          h.dispatchKey('ArrowRight', 'keydown');
          h.dispatchKey('Space', 'keydown');
          h.stepFrames(30);
          h.dispatchKey('ArrowRight', 'keyup');
          h.dispatchKey('Space', 'keyup');
          assert.ok(h.canvasCalls.length > 5, `${genre} must draw to canvas`);
          inst.destroy();
        }
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F10-4',
    tier: 1,
    feature: 'F10',
    title: 'mountGameEngine mounts explorable_toy with SVG/Canvas and interactive range sliders',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness();
      try {
        const page = shared.extractFromHtml(W01_SCIENTIFIC_FORMULA);
        const spec = shared.compileDeterministic(page, 'explorable_toy');
        let takeawayCount = 0;
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, {
          onTakeaway: () => { takeawayCount++; },
        });
        h.stepFrames(5);
        const sliders = h.container.querySelectorAll('input[type="range"]');
        const hasVisual = h.svgElements.length > 0 || h.canvasCalls.length > 0 || h.container.querySelector('svg') !== null || h.container.querySelector('canvas') !== null;
        assert.ok(hasVisual, 'explorable_toy must render SVG or Canvas');
        assert.ok(sliders.length >= 1, 'explorable_toy must render at least one range slider');
        sliders[0].value = sliders[0].max || '5';
        sliders[0].dispatchEvent(new globalThis.Event('input'));
        h.stepFrames(5);
        assert.ok(takeawayCount >= 0);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F10-5',
    tier: 1,
    feature: 'F10',
    title: 'mount2DEngine runs lane_runner_3d as 2D preview and mountGameEngine runs lane_runner_3d',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const e2d = await loadShared('./engines-2d');
      const engines = await loadShared('./engines');
      const spec = shared.STARTER_CARTRIDGES.find((c: any) => c.genre === 'lane_runner_3d')
        ?? shared.compileDeterministic(shared.extractFromHtml(W04_MEDIA_ARTICLE_OG_IMAGE, 'https://ocean.example.com/a'), 'lane_runner_3d');

      const h2d = installDomHarness({ webgl: false });
      try {
        const inst2d = createAndMountEngine(e2d.mount2DEngine, h2d.container, spec, {});
        h2d.stepFrames(25);
        assert.ok(h2d.canvasCalls.length > 0, 'mount2DEngine must render 2D lane-runner preview');
        inst2d.destroy();
      } finally {
        h2d.cleanup();
      }

      const h3d = installDomHarness({ webgl: true });
      try {
        const inst3d = createAndMountEngine(engines.mountGameEngine, h3d.container, spec, {});
        h3d.stepFrames(25);
        assert.ok(h3d.container.querySelector('canvas') !== null, 'lane_runner_3d must mount a canvas');
        inst3d.destroy();
      } finally {
        h3d.cleanup();
      }
    },
  },

  // =========================================================================
  // Feature #11: 6 Starter Cartridges (T1-F11-1..5)
  // =========================================================================
  {
    id: 'T1-F11-1',
    tier: 1,
    feature: 'F11',
    title: 'STARTER_CARTRIDGES exports exactly 6 cartridges covering all 6 GameGenre values',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const starters = shared.STARTER_CARTRIDGES as Array<{ genre: string }>;
      assert.equal(starters.length, 6);
      const genres = new Set(starters.map((s) => s.genre));
      assert.equal(genres.size, 6);
      for (const g of ALL_GENRES) assert.ok(genres.has(g), `Missing starter for genre: ${g}`);
    },
  },
  {
    id: 'T1-F11-2',
    tier: 1,
    feature: 'F11',
    title: 'All 6 starter cartridges carry non-empty title, metadata, palette, and takeaways',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      for (const s of shared.STARTER_CARTRIDGES as Array<Record<string, any>>) {
        assert.ok(typeof s.title === 'string' && s.title.trim().length > 2);
        assertValidPalette(getPaletteFromSpec(s), s.genre);
        assert.ok(Array.isArray(s.takeaways) && s.takeaways.length >= 1);
      }
    },
  },
  {
    id: 'T1-F11-3',
    tier: 1,
    feature: 'F11',
    title: 'All 6 starter cartridges encode < 8192 chars and decode back faithfully',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      for (const s of shared.STARTER_CARTRIDGES as Array<Record<string, any>>) {
        const enc = shared.encodeSpec(s) as string;
        assert.ok(enc.length < 8192, `Starter ${s.genre} exceeded 8KB: ${enc.length}`);
        const dec = shared.decodeSpec(enc);
        assert.ok(dec && dec.genre === s.genre && dec.title === s.title);
      }
    },
  },
  {
    id: 'T1-F11-4',
    tier: 1,
    feature: 'F11',
    title: 'All 6 starter cartridges mount, step 30 frames, restart, and destroy via mountGameEngine',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const h = installDomHarness({ webgl: true });
      try {
        for (const s of shared.STARTER_CARTRIDGES) {
          const inst = createAndMountEngine(engines.mountGameEngine, h.container, s, { muted: true });
          h.stepFrames(30);
          inst.restart();
          h.stepFrames(10);
          inst.destroy();
        }
        assert.equal(h.activeRafCount(), 0);
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'T1-F11-5',
    tier: 1,
    feature: 'F11',
    title: 'All 6 starter cartridges mount cleanly via three-free mount2DEngine',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const e2d = await loadShared('./engines-2d');
      const h = installDomHarness({ webgl: false });
      try {
        for (const s of shared.STARTER_CARTRIDGES) {
          const inst = createAndMountEngine(e2d.mount2DEngine, h.container, s, { muted: true });
          h.stepFrames(15);
          inst.destroy();
        }
        assert.equal(h.activeRafCount(), 0);
      } finally {
        h.cleanup();
      }
    },
  },
];
