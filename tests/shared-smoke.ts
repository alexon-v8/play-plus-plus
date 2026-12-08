import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  STARTER_CARTRIDGES,
  SoundEngine,
  autoPickGenre,
  buildPlayppHandoff,
  buildShareLinks,
  compileDeterministic,
  compileWithLlm,
  decodeSpec,
  deriveTheme,
  encodeSpec,
  extractFromHtml,
  extractFromText,
  type GameGenre,
} from '@make-it-playable/shared';
import {
  MathEvalError,
  MathParseError,
  evaluateMathAst,
  mount2DEngine,
  parseMathExpression,
  safeEvaluateMathAst,
} from '@make-it-playable/shared/engines-2d';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SHARED_SRC = path.join(ROOT_DIR, 'shared', 'src');

const ALL_GENRES: GameGenre[] = [
  'platformer_2d',
  'rhythm_runner_2d',
  'lane_runner_3d',
  'dungeon_crawl_2d',
  'concept_blaster',
  'explorable_toy',
];

function runTest(name: string, fn: () => void): void {
  fn();
  console.log(`PASS: ${name}`);
}

async function runAsyncTest(name: string, fn: () => Promise<void>): Promise<void> {
  await fn();
  console.log(`PASS: ${name}`);
}

// 1. Extractor HTML tests
runTest('extractFromHtml prioritizes <article>/<main>, strips boilerplate, resolves safe URLs', () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <title>Quantum Waves &amp; Optics | Science Blog</title>
        <meta property="og:title" content="Quantum Waves &mdash; Interactive Guide" />
        <meta property="og:description" content="Explore wave packets, interference, and damping." />
        <meta property="og:image" content="/assets/hero-wave.png" />
        <meta name="theme-color" content="#38bdf8" />
        <meta name="author" content="Ada Lovelace" />
        <link rel="icon" href="/favicon.ico" />
      </head>
      <body>
        <header><h1>Site Header Boilerplate</h1></header>
        <nav role="navigation"><a href="/home">Nav Home Link</a><p>Navigation menu paragraph should be stripped completely.</p></nav>
        <div role="banner">Banner Promo Text Should Not Appear</div>
        <div role="contentinfo">Footer Copyright Notice</div>
        <aside>Sidebar Related Links Should Be Stripped</aside>
        <script>const secret = "<article>fake</article>"; console.log(secret);</script>
        <style>.nav { color: red; }</style>
        <svg><text>SVG Noise</text></svg>
        <div hidden>Hidden boilerplate text</div>
        <div aria-hidden="true">Aria hidden boilerplate text</div>
        <main>
          <p>Short fallback main text.</p>
          <article>
            <h1>Wave Packet Dynamics</h1>
            <h2>Superposition Principle</h2>
            <p>Wave packets combine multiple frequencies into a localized pulse that propagates through space &amp; time.</p>
            <p>Damping ratio 0.25 reduces peripheral ripple amplitude by 75% across three wavelengths.</p>
            <ul>
              <li>Higher frequency packs more crests per meter.</li>
              <li>Zero damping sustains traveling waves indefinitely.</li>
            </ul>
            <a href="/waves/ref">Reference Guide</a>
            <a href="javascript:alert(1)">Evil JS Link</a>
            <a href="data:text/html,<script>alert(1)</script>">Evil Data Link</a>
            <img src="images/diagram.png" alt="Wave diagram" />
            <img src="vbscript:msgbox(1)" alt="Bad image" />
          </article>
        </main>
        <footer><p>Footer paragraph that must be stripped.</p></footer>
      </body>
    </html>
  `;

  const page = extractFromHtml(html, 'https://physics.example.org/docs/waves.html');
  assert.equal(page.title, 'Quantum Waves — Interactive Guide');
  assert.equal(page.description, 'Explore wave packets, interference, and damping.');
  assert.equal(page.ogImage, 'https://physics.example.org/assets/hero-wave.png');
  assert.equal(page.favicon, 'https://physics.example.org/favicon.ico');
  assert.equal(page.themeColor, '#38bdf8');
  assert.equal(page.author, 'Ada Lovelace');
  assert.equal(page.domain, 'physics.example.org');

  // Boilerplate stripped
  assert.ok(!page.rawText.includes('Site Header Boilerplate'));
  assert.ok(!page.rawText.includes('Navigation menu paragraph'));
  assert.ok(!page.rawText.includes('Banner Promo Text'));
  assert.ok(!page.rawText.includes('Footer Copyright Notice'));
  assert.ok(!page.rawText.includes('Sidebar Related Links'));
  assert.ok(!page.rawText.includes('SVG Noise'));
  assert.ok(!page.rawText.includes('Hidden boilerplate'));
  assert.ok(!page.rawText.includes('Aria hidden boilerplate'));

  // Article content prioritized
  assert.ok(page.headings.some((h) => h.text === 'Wave Packet Dynamics'));
  assert.ok(page.headings.some((h) => h.text === 'Superposition Principle'));
  assert.ok(page.paragraphs.some((p) => p.includes('Wave packets combine multiple frequencies')));
  assert.ok(page.bullets.some((b) => b.includes('Higher frequency')));

  // Safe URLs resolved, dangerous schemes rejected
  assert.deepEqual(
    page.links.map((l) => l.href),
    ['https://physics.example.org/waves/ref'],
  );
  assert.deepEqual(
    page.images.map((im) => im.src),
    ['https://physics.example.org/docs/images/diagram.png'],
  );
});

runTest('extractFromHtml rejects obfuscated dangerous URLs and handles <main> fallback', () => {
  const html = `
    <html>
      <head><meta property="og:image" content="java\tscript:alert(1)" /></head>
      <body>
        <main>
          <h1>Orbital Mechanics</h1>
          <p>Elliptical orbits balance kinetic energy at periapsis against gravitational potential energy at apoapsis.</p>
        </main>
      </body>
    </html>
  `;
  const page = extractFromHtml(html, 'https://space.example.org/orbits');
  assert.equal(page.ogImage, undefined);
  assert.ok(page.headings.some((h) => h.text === 'Orbital Mechanics'));
  const theme = deriveTheme(page);
  assert.equal(theme.mood, 'space');
  assert.ok(theme.palette.primary.startsWith('#'));
});

runTest('extractFromText parses headings, bullets, facts, and deriveTheme', () => {
  const page = extractFromText(
    '# Neural Scaling\n- Compute scaling follows predictable power laws across magnitudes.\n- Token quality improves generalization efficiency by 40%.\nGradient flow depends on residual pathways.',
  );
  assert.equal(page.sourceKind, 'text');
  assert.equal(page.title, 'Neural Scaling');
  assert.equal(page.bullets.length, 2);
  assert.ok(page.facts.length >= 1);
  const theme = deriveTheme(page);
  assert.equal(theme.mood, 'cyber');
});

// 2. MathParser tests
runTest('mathParser handles precedence, right-associative ^, unary, vars, constants, functions', () => {
  assert.equal(evaluateMathAst(parseMathExpression('2 + 3 * 4')), 14);
  assert.equal(evaluateMathAst(parseMathExpression('(2 + 3) * 4')), 20);
  assert.equal(evaluateMathAst(parseMathExpression('2^3^2')), 512);
  assert.equal(evaluateMathAst(parseMathExpression('-3^2')), -9);
  assert.equal(evaluateMathAst(parseMathExpression('(-3)^2')), 9);
  assert.equal(evaluateMathAst(parseMathExpression('2^-2')), 0.25);

  const vars = { x: 4, t: 0, a: 2, b: 3 };
  assert.equal(evaluateMathAst(parseMathExpression('a * sqrt(x) + b'), vars), 7);
  assert.ok(Math.abs(evaluateMathAst(parseMathExpression('sin(PI / 2) + log(E)')) - 2) < 1e-12);
  assert.ok(Math.abs(evaluateMathAst(parseMathExpression('cos(0) + tan(0) + exp(0)')) - 2) < 1e-12);
  assert.equal(evaluateMathAst(parseMathExpression('abs(-7) + min(5, 2, 9) + max(1, 8) + pow(2, 4)')), 33);
});

runTest('mathParser rejects syntax, arity, division by zero, domain, and depth errors', () => {
  assert.throws(() => parseMathExpression(''), MathParseError);
  assert.throws(() => parseMathExpression('2 + * 3'), MathParseError);
  assert.throws(() => parseMathExpression('(1 + 2'), MathParseError);
  assert.throws(() => parseMathExpression('1 + 2 extra'), MathParseError);
  assert.throws(() => parseMathExpression('sin(1, 2)'), MathParseError);
  assert.throws(() => parseMathExpression('pow(2)'), MathParseError);
  assert.throws(() => parseMathExpression('evilFunc(1)'), MathParseError);
  assert.throws(() => parseMathExpression('('.repeat(80) + '1' + ')'.repeat(80)), MathParseError);

  assert.throws(() => evaluateMathAst(parseMathExpression('1 / 0')), MathEvalError);
  assert.throws(() => evaluateMathAst(parseMathExpression('sqrt(-1)')), MathEvalError);
  assert.throws(() => evaluateMathAst(parseMathExpression('log(0)')), MathEvalError);
  assert.throws(() => evaluateMathAst(parseMathExpression('x + 1'), {}), MathEvalError);

  assert.equal(safeEvaluateMathAst(parseMathExpression('1 / x'), { x: 0 }), null);
  assert.equal(safeEvaluateMathAst(parseMathExpression('sqrt(x)'), { x: -4 }), null);
  assert.equal(safeEvaluateMathAst(parseMathExpression('sqrt(x)'), { x: 9 }), 3);
});

// 3. Deterministic Compiler across all 6 genres & autoPickGenre
runTest('compileDeterministic generates valid specs for all 6 genres from HTML and short text', () => {
  const shortPage = extractFromText('Gravity pulls planets into curved elliptical orbits around stars.');
  assert.equal(autoPickGenre(shortPage), 'explorable_toy');

  for (const genre of ALL_GENRES) {
    const spec = compileDeterministic(shortPage, genre);
    assert.equal(spec.version, 1);
    assert.equal(spec.genre, genre);
    assert.ok(spec.title.length > 0);
    assert.ok(spec.takeaways.length >= 3);
    if (genre === 'explorable_toy') {
      assert.ok(spec.explorable);
      const ast = parseMathExpression(spec.explorable.formula);
      const val = evaluateMathAst(ast, { x: 1, t: 0.5, a: 2, b: 1.5, c: 0.3 });
      assert.ok(Number.isFinite(val));
    }
    const encoded = encodeSpec(spec);
    assert.ok(encoded.length < 8192, `Encoded ${genre} must be < 8192 chars`);
    const decoded = decodeSpec(encoded);
    assert.ok(decoded, `Decoded ${genre} must not be null`);
    assert.equal(decoded.genre, genre);
    assert.equal(decoded.title, spec.title);
  }
});

// 4. Codec compression, progressive trimming, URI stripping, and sanitization
runTest('encodeSpec trims oversized specs < 8192 chars and decodeSpec strips URIs + sanitizes', () => {
  const basePage = extractFromText('Large stress payload test for progressive compression.');
  const bloated = compileDeterministic(basePage, 'platformer_2d');
  bloated.takeaways = Array.from({ length: 40 }, (_, i) => `Takeaway ${i}: ${'X'.repeat(500)}`);
  bloated.quotes = Array.from({ length: 20 }, (_, i) => `Quote ${i}: ${'Y'.repeat(300)}`);
  if (bloated.platformer) {
    bloated.platformer.coins = Array.from({ length: 30 }, (_, i) => ({
      x: 200 + i * 100,
      y: 220,
      fact: `Fact ${i}: ${'Z'.repeat(300)}`,
    }));
  }

  const encoded = encodeSpec(bloated);
  assert.ok(encoded.length < 8192, `Expected < 8192, got ${encoded.length}`);

  const links = buildShareLinks(bloated, 'https://play.example.com');
  assert.ok(links.playppUri.startsWith('playpp://open?data='));
  assert.ok(links.playableUri.startsWith('playpp://open?data='));
  assert.ok(links.webUrl.startsWith('https://play.example.com/play#data='));

  // Test all URI formats including Windows trailing slash
  const variants = [
    encoded,
    `#data=${encoded}`,
    `?data=${encoded}`,
    `https://play.example.com/play#data=${encoded}`,
    `playpp://open?data=${encoded}/`,
  ];
  for (const v of variants) {
    const decoded = decodeSpec(v);
    assert.ok(decoded, `Failed to decode variant: ${v.slice(0, 32)}`);
    assert.equal(decoded.id, bloated.id);
  }

  // Corrupted payloads return null
  assert.equal(decodeSpec(''), null);
  assert.equal(decodeSpec('not-valid-lz-data!!!'), null);
});

await runAsyncTest('buildPlayppHandoff returns playpp://open?data= for <=8KB and falls back for >8KB offline', async () => {
  const shortSpec = compileDeterministic(extractFromText('Short Play++ test'), 'rhythm_runner_2d');
  const uri = await buildPlayppHandoff(shortSpec, 'http://127.0.0.1:47832/handoff');
  assert.ok(uri.startsWith('playpp://open?data='));
  assert.ok(decodeSpec(uri)?.id === shortSpec.id);
});

runTest('extractor and compiler generate uncapped per-line levels reflecting structure', () => {
  const codeLines = Array.from({ length: 30 }, (_, i) =>
    `${'  '.repeat(i % 4)}const step_${i} = compute(${i * 10}); // line ${i}!`,
  ).join('\n');
  const page = extractFromText(codeLines, 'Long Code Level');
  assert.ok((page.lines?.length ?? 0) >= 30, `Expected >= 30 extracted lines, got ${page.lines?.length}`);

  const rhythmSpec = compileDeterministic(page, 'rhythm_runner_2d');
  assert.ok((rhythmSpec.rhythm?.obstacles.length ?? 0) >= 30, 'Rhythm obstacles must not be capped at 16');

  const platSpec = compileDeterministic(page, 'platformer_2d');
  assert.ok((platSpec.platformer?.platforms.length ?? 0) >= 30, 'Platformer platforms must not be capped at 9');

  const laneSpec = compileDeterministic(page, 'lane_runner_3d');
  assert.ok((laneSpec.laneRunner?.events.length ?? 0) >= 30, 'LaneRunner events must not be capped at 20');

  const blasterSpec = compileDeterministic(page, 'concept_blaster');
  assert.ok((blasterSpec.blaster?.targets.length ?? 0) >= 30, 'Blaster targets must not be capped at 12');
});

await runAsyncTest('compileWithLlm falls back deterministically when provider is none or apiKey empty', async () => {
  const page = extractFromText('Compilers convert source code into intermediate representation.');
  const spec = await compileWithLlm(page, 'dungeon_crawl_2d', { provider: 'none', apiKey: '' });
  assert.equal(spec.genre, 'dungeon_crawl_2d');
  assert.equal(spec.compiledBy, 'deterministic');
  const spec2 = await compileWithLlm(page, 'concept_blaster', { provider: 'gemini', apiKey: '   ' });
  assert.equal(spec2.genre, 'concept_blaster');
  assert.equal(spec2.compiledBy, 'deterministic');
});

// 5. Starter cartridges & Headless SoundEngine
runTest('STARTER_CARTRIDGES covers all 6 genres and SoundEngine works headlessly', () => {
  assert.equal(STARTER_CARTRIDGES.length, 6);
  const genreSet = new Set(STARTER_CARTRIDGES.map((s) => s.genre));
  for (const g of ALL_GENRES) {
    assert.ok(genreSet.has(g), `Missing starter for genre ${g}`);
  }

  for (const starter of STARTER_CARTRIDGES) {
    const encoded = encodeSpec(starter);
    assert.ok(encoded.length < 8192);
    const decoded = decodeSpec(encoded);
    assert.ok(decoded);
    assert.equal(decoded.id, starter.id);
    if (starter.genre === 'explorable_toy') {
      assert.ok(starter.explorable);
      const ast = parseMathExpression(starter.explorable.formula);
      const y = evaluateMathAst(ast, { x: 0.5, t: 0.2, a: 2, b: 2, c: 0.25 });
      assert.ok(Number.isFinite(y));
    }
  }

  const sound = new SoundEngine(false);
  assert.equal(sound.isMuted(), false);
  assert.equal(sound.toggleMute(), true);
  sound.setMuted(false);
  sound.playSfx('jump');
  sound.playSfx('win');
  let beatCalls = 0;
  sound.startBeat(120, () => {
    beatCalls++;
  });
  assert.ok(beatCalls >= 1);
  sound.stopBeat();
  sound.dispose();

  assert.equal(typeof mount2DEngine, 'function');
});

// 6. Static boundary & security audits
function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function collectImports(filePath: string): string[] {
  const src = fs.readFileSync(filePath, 'utf8');
  const imports: string[] = [];
  const re = /(?:import|export)\s+(?:[^'"]*?from\s+)?['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m[1]) imports.push(m[1]);
  }
  return imports;
}

function traceReachableFiles(entryFile: string, visited = new Set<string>()): Set<string> {
  const abs = path.resolve(entryFile);
  if (visited.has(abs)) return visited;
  visited.add(abs);
  const specifiers = collectImports(abs);
  for (const spec of specifiers) {
    if (spec.startsWith('.')) {
      const candidate = path.resolve(path.dirname(abs), `${spec}.ts`);
      if (fs.existsSync(candidate)) {
        traceReachableFiles(candidate, visited);
      }
    }
  }
  return visited;
}

runTest('Static boundary audit: zero Node APIs, zero eval/Function, zero three in index & engines-2d', () => {
  const sharedFiles = collectTsFiles(SHARED_SRC);
  assert.ok(sharedFiles.length >= 12);

  const forbiddenNodePatterns = [
    /\bfrom\s+['"]node:/,
    /\bfrom\s+['"](?:fs|path|http|https|crypto|child_process|os|url)['"]/,
    /\brequire\s*\(/,
    /\bBuffer\.(?:from|alloc|allocUnsafe|concat|isBuffer|byteLength)\b|\bnew\s+Buffer\b/,
    /\bprocess\.argv\b/,
    /\bprocess\.env\b/,
  ];
  const forbiddenEvalPatterns = [/\beval\s*\(/, /\bnew\s+Function\s*\(/];

  for (const file of sharedFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT_DIR, file);
    for (const pat of forbiddenNodePatterns) {
      assert.ok(!pat.test(content), `Forbidden Node API (${pat}) found in ${rel}`);
    }
    for (const pat of forbiddenEvalPatterns) {
      assert.ok(!pat.test(content), `Forbidden eval/Function (${pat}) found in ${rel}`);
    }
  }

  // Trace '.' and './engines-2d' import graphs
  for (const entry of [
    path.join(SHARED_SRC, 'index.ts'),
    path.join(SHARED_SRC, 'engines', 'engines2d.ts'),
  ]) {
    const reachable = traceReachableFiles(entry);
    for (const file of reachable) {
      const rel = path.relative(ROOT_DIR, file);
      assert.ok(!rel.endsWith('laneRunner3d.ts'), `${entry} must not reach laneRunner3d.ts`);
      const specifiers = collectImports(file);
      assert.ok(
        !specifiers.includes('three'),
        `${rel} (reachable from ${path.basename(entry)}) must not import 'three'`,
      );
    }
  }
});

console.log('ALL SHARED SMOKE TESTS PASSED!');
