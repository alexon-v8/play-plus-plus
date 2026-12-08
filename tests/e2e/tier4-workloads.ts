import assert from 'node:assert/strict';
import {
  loadShared,
  evalMathExpr,
  installDomHarness,
  createAndMountEngine,
  getPaletteFromSpec,
} from './harness.ts';
import type { TestCase } from './harness.ts';
import {
  W01_SCIENTIFIC_FORMULA,
  W02_MULTI_SECTION_TUTORIAL,
  W03_MYTH_VS_FACT_QUIZ,
  W04_MEDIA_ARTICLE_OG_IMAGE,
  W05_RHYTHM_TIMELINE_LIST,
  W06_MESSY_BOILERPLATE_PAGE,
} from './fixtures.ts';

export const tier4WorkloadTests: TestCase[] = [
  {
    id: 'W01',
    tier: 4,
    feature: 'F09',
    features: ['F04', 'F06', 'F09', 'F10', 'F05'],
    title: 'W01_SCIENTIFIC_FORMULA: Physics pendulum article -> explorable_toy + mathParser + SVG/sliders',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const e2d = await loadShared('./engines-2d');
      const engines = await loadShared('./engines');
      const page = shared.extractFromHtml(W01_SCIENTIFIC_FORMULA, 'https://phys.example.com/pendulum');
      assert.ok(!JSON.stringify(page.paragraphs).includes('Copyright 2026 Physics Portal'));
      assert.equal(shared.autoPickGenre(page), 'explorable_toy');
      const spec = shared.compileDeterministic(page, 'auto');
      assert.equal(spec.genre, 'explorable_toy');
      assert.ok(Math.abs(evalMathExpr(e2d, 'sin(x) * exp(-0.1 * x)', { x: 1 }) - Math.sin(1) * Math.exp(-0.1)) < 1e-9);
      assert.ok(shared.encodeSpec(spec).length < 8192);

      const h = installDomHarness();
      try {
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, {});
        const sliders = h.container.querySelectorAll('input[type="range"]');
        assert.ok(sliders.length >= 1, 'explorable_toy should render interactive sliders');
        sliders[0].value = sliders[0].max || '3';
        sliders[0].dispatchEvent(new globalThis.Event('input'));
        h.stepFrames(10);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'W02',
    tier: 4,
    feature: 'F10',
    features: ['F04', 'F06', 'F10', 'F08'],
    title: 'W02_MULTI_SECTION_TUTORIAL: Multi-chapter consensus guide -> platformer_2d & dungeon_crawl_2d',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const page = shared.extractFromHtml(W02_MULTI_SECTION_TUTORIAL, 'https://docs.example.com/raft');
      const joined = JSON.stringify(page);
      assert.ok(joined.includes('Leader Election'));
      assert.ok(!joined.includes('Buy Cloud Servers Now'));
      assert.ok(!joined.includes('Privacy Policy'));

      for (const genre of ['platformer_2d', 'dungeon_crawl_2d'] as const) {
        const spec = shared.compileDeterministic(page, genre);
        assert.ok(shared.encodeSpec(spec).length < 8192);
        const h = installDomHarness();
        try {
          const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { muted: true });
          h.dispatchKey('ArrowRight', 'keydown');
          h.dispatchKey('Space', 'keydown');
          h.stepFrames(30);
          assert.ok(h.canvasCalls.length > 10);
          inst.destroy();
        } finally {
          h.cleanup();
        }
      }
    },
  },
  {
    id: 'W03',
    tier: 4,
    feature: 'F06',
    features: ['F04', 'F06', 'F10', 'F08', 'F05'],
    title: 'W03_MYTH_VS_FACT_QUIZ: Space debunking article -> concept_blaster + firing + codec',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const page = shared.extractFromHtml(W03_MYTH_VS_FACT_QUIZ, 'https://space.example.com/myths');
      assert.equal(shared.autoPickGenre(page), 'concept_blaster');
      const spec = shared.compileDeterministic(page, 'auto');
      const dec = shared.decodeSpec(shared.encodeSpec(spec));
      assert.ok(dec && dec.genre === 'concept_blaster');

      const h = installDomHarness();
      try {
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, dec, { muted: true });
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
    id: 'W04',
    tier: 4,
    feature: 'F04',
    features: ['F04', 'F03', 'F06', 'F10'],
    title: 'W04_MEDIA_ARTICLE_OG_IMAGE: Media article resolves og:image/theme-color & runs lane_runner_3d fallback',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const page = shared.extractFromHtml(W04_MEDIA_ARTICLE_OG_IMAGE, 'https://ocean.example.com/deep/expedition');
      const serialized = JSON.stringify(page);
      assert.ok(serialized.includes('https://ocean.example.com/media/abyss-banner.png'));
      assert.ok(serialized.includes('https://ocean.example.com/icons/submarine.ico'));
      assert.ok(!serialized.includes('SVG Noise Text'));
      const spec = shared.compileDeterministic(page, 'lane_runner_3d');
      assert.ok(getPaletteFromSpec(spec));

      const h = installDomHarness({ webgl: false });
      try {
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { muted: true });
        h.stepFrames(25);
        assert.ok(h.canvasCalls.length > 0);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'W05',
    tier: 4,
    feature: 'F07',
    features: ['F04', 'F06', 'F07', 'F10', 'F08'],
    title: 'W05_RHYTHM_TIMELINE_LIST: 128 BPM electronic music timeline -> rhythm_runner_2d + 60 frames',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const engines = await loadShared('./engines');
      const page = shared.extractFromHtml(W05_RHYTHM_TIMELINE_LIST, 'https://music.example.com/128bpm');
      const spec = shared.compileDeterministic(page, 'rhythm_runner_2d');
      assert.ok(shared.encodeSpec(spec).length < 8192);

      const h = installDomHarness();
      try {
        const inst = createAndMountEngine(engines.mountGameEngine, h.container, spec, { muted: false });
        h.stepFrames(30);
        h.dispatchKey('Space', 'keydown');
        h.stepFrames(30);
        assert.ok(h.canvasCalls.length > 20);
        inst.destroy();
      } finally {
        h.cleanup();
      }
    },
  },
  {
    id: 'W06',
    tier: 4,
    feature: 'F21',
    features: ['F04', 'F05', 'F06', 'F21'],
    title: 'W06_MESSY_BOILERPLATE_PAGE: >65% noise + XSS traps stripped cleanly & payload < 8 KB',
    requires: ['PROBE_SHARED_SRC'],
    run: async () => {
      const shared = await loadShared('.');
      const page = shared.extractFromHtml(W06_MESSY_BOILERPLATE_PAGE, 'https://botany.example.com/photosynthesis');
      const spec = shared.compileDeterministic(page, 'auto');
      const encoded = shared.encodeSpec(spec) as string;
      assert.ok(encoded.length < 8192);
      const specJson = JSON.stringify(spec).toLowerCase();
      assert.ok(!specJson.includes('javascript:'), 'javascript: XSS URL leaked into PlayableSpec');
      assert.ok(!specJson.includes('vbscript:'), 'vbscript: XSS URL leaked into PlayableSpec');
      assert.ok(!specJson.includes('script_leak_token'), 'Script contents leaked into PlayableSpec');
      assert.ok(!specJson.includes('cookie settings'), 'Boilerplate leaked into PlayableSpec');
    },
  },
];
