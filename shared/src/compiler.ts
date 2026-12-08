import { deriveTheme, normalizeSpace, resolveSafeUrl } from './extractor';
import { parseMathExpression } from './engines/mathParser';
import type {
  BlasterPayload,
  DungeonPayload,
  ExplorablePayload,
  ExtractedLineFeature,
  ExtractedPage,
  GameGenre,
  LaneRunnerPayload,
  LlmConfig,
  PlatformerPayload,
  PlayableSpec,
  RhythmPayload,
} from './types';

function hash32(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return slug || 'playpp';
}

function getPatternLines(page: ExtractedPage): ExtractedLineFeature[] {
  if (page.lines && page.lines.length > 0) {
    return page.lines;
  }
  const fallbackTexts = [
    ...page.headings.map((h) => ({ text: h.text, isHeading: true, isBullet: false })),
    ...page.bullets.map((b) => ({ text: b, isHeading: false, isBullet: true })),
    ...page.paragraphs.map((p) => ({ text: p, isHeading: false, isBullet: false })),
    ...page.facts.map((f) => ({ text: f, isHeading: false, isBullet: false })),
  ];
  if (fallbackTexts.length === 0) {
    fallbackTexts.push({ text: page.title || 'Play++ Level', isHeading: true, isBullet: false });
  }
  return fallbackTexts.map((item) => {
    const text = normalizeSpace(item.text);
    const punctMatches = text.match(/[.,;:!?()[\]{}<>=+\-*/&|^~%@#$\\'"`]/g);
    const nums = (text.match(/-?\d+(?:\.\d+)?/g) ?? [])
      .map((n) => Number.parseFloat(n))
      .filter((n) => Number.isFinite(n));
    return {
      text,
      indent: 0,
      length: text.length,
      punctuationCount: punctMatches ? punctMatches.length : 0,
      numberCount: nums.length,
      hasBracesOrCode: /[{}();=<>]/.test(text),
      isHeading: item.isHeading,
      isBullet: item.isBullet,
      isQuestion: text.endsWith('?'),
      isExclamation: text.endsWith('!'),
      numbers: nums,
    };
  });
}

function shortLabel(text: string, max = 32): string {
  const clean = normalizeSpace(text);
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(4, max - 1)).trimEnd()}…`;
}

function buildTakeaways(page: ExtractedPage): string[] {
  const pool: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const s = normalizeSpace(raw);
    if (s.length < 12) return;
    const clipped = s.length > 120 ? `${s.slice(0, 117)}…` : s;
    const key = clipped.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      pool.push(clipped);
    }
  };

  for (const f of page.facts) add(f);
  for (const b of page.bullets) add(b);
  for (const p of page.paragraphs) add(p);
  for (const h of page.headings) add(`${h.text} anchors a key section of ${page.title}.`);

  if (pool.length === 0) {
    add(`${page.title} highlights core ideas ready to explore interactively.`);
  }
  while (pool.length < 3) {
    const kw = page.keywords[pool.length % Math.max(1, page.keywords.length)] ?? 'insight';
    add(`Explore how ${kw} shapes the concepts in ${shortLabel(page.title, 36)}.`);
  }
  return pool.slice(0, 8);
}

function buildQuotes(page: ExtractedPage, takeaways: string[]): string[] {
  const quotes: string[] = [];
  for (const p of page.paragraphs) {
    const s = normalizeSpace(p);
    if (s.length >= 24 && s.length <= 130) quotes.push(s);
    if (quotes.length >= 4) break;
  }
  if (quotes.length < 2) {
    for (const t of takeaways) {
      if (!quotes.includes(t)) quotes.push(t);
      if (quotes.length >= 4) break;
    }
  }
  return quotes.slice(0, 4);
}

export function autoPickGenre(page: ExtractedPage): GameGenre {
  const corpus = [
    page.title,
    page.description,
    ...page.keywords,
    ...page.headings.map((h) => h.text),
    ...page.facts,
  ]
    .join(' ')
    .toLowerCase();

  const scores: Record<GameGenre, number> = {
    platformer_2d: 2 + Math.min(4, page.headings.length),
    rhythm_runner_2d: 0,
    lane_runner_3d: (page.ogImage ? 2 : 0) + Math.min(3, page.images.length),
    dungeon_crawl_2d: Math.min(4, page.links.length) + (page.headings.length >= 3 ? 2 : 0),
    concept_blaster: Math.min(4, Math.floor(page.facts.length / 2)),
    explorable_toy: Math.min(5, page.stats.length * 2),
  };

  const addScore = (genre: GameGenre, terms: string[], weight = 3) => {
    for (const t of terms) {
      if (corpus.includes(t)) scores[genre] += weight;
    }
  };

  addScore('explorable_toy', [
    'equation', 'formula', 'wave', 'orbit', 'harmonic', 'damping', 'spring',
    'physics', 'calculus', 'function', 'gradient', 'graph', 'simulation', 'velocity',
  ]);
  addScore('rhythm_runner_2d', [
    'rhythm', 'beat', 'tempo', 'bpm', 'music', 'synth', 'audio', 'pulse', 'verse', 'cadence',
  ]);
  addScore('concept_blaster', [
    'myth', 'fact', 'false', 'claim', 'debate', 'versus', 'misconception', 'quiz', 'truth', 'bias',
  ]);
  addScore('dungeon_crawl_2d', [
    'architecture', 'pipeline', 'compiler', 'chapter', 'labyrinth', 'stage', 'phase', 'quest', 'protocol',
  ]);
  addScore('lane_runner_3d', [
    '3d', 'space', 'telemetry', 'highway', 'corridor', 'gallery', 'launch', 'orbit', 'mission', 'voyager',
  ]);
  addScore('platformer_2d', ['tutorial', 'guide', 'climb', 'overview', 'layer', 'step']);

  let best: GameGenre = 'platformer_2d';
  let bestScore = -1;
  const order: GameGenre[] = [
    'explorable_toy',
    'concept_blaster',
    'rhythm_runner_2d',
    'dungeon_crawl_2d',
    'lane_runner_3d',
    'platformer_2d',
  ];
  for (const g of order) {
    if (scores[g] > bestScore) {
      bestScore = scores[g];
      best = g;
    }
  }
  return best;
}

function buildPlatformerPayload(page: ExtractedPage, takeaways: string[]): PlatformerPayload {
  const lines = getPatternLines(page);
  const count = Math.max(6, lines.length);

  const platforms: PlatformerPayload['platforms'] = [];
  const coins: PlatformerPayload['coins'] = [];
  const hazards: PlatformerPayload['hazards'] = [];

  let xCursor = 240;
  let prevY = 290;

  for (let i = 0; i < count; i++) {
    const line = lines[i % lines.length]!;
    const tier = line.isHeading || line.hasBracesOrCode ? 1 : 2;
    const rawY = line.isHeading
      ? 195
      : 320 - Math.min(110, line.indent * 12) - Math.min(45, line.numberCount * 14) - (line.punctuationCount % 3) * 18;
    const clampedY = Math.max(155, Math.min(330, rawY));
    // Keep vertical delta reachable by jump
    const y = Math.max(prevY - 110, Math.min(prevY + 110, clampedY));
    prevY = y;

    const w = Math.max(125, Math.min(240, 125 + Math.round(line.length * 1.15)));
    const label = shortLabel(line.text || `Concept ${i + 1}`, 26);
    platforms.push({ x: xCursor, y, w, label, tier });

    const fact = shortLabel(line.text || takeaways[i % takeaways.length] || `${label} unlocked!`, 90);
    coins.push({ x: xCursor + Math.round(w * 0.5), y: y - 34, fact });

    if (line.punctuationCount >= 2 || line.hasBracesOrCode || line.numberCount > 0 || i % 2 === 1) {
      const numMag = line.numbers[0] !== undefined ? Math.min(80, Math.abs(Math.round(line.numbers[0]))) : 0;
      hazards.push({
        x: xCursor + 12,
        y: 368,
        patrolRange: 85 + Math.max(numMag, line.punctuationCount * 14),
        label: shortLabel(
          line.hasBracesOrCode
            ? line.text
            : page.keywords[i % Math.max(1, page.keywords.length)] ?? 'Noise',
          18,
        ),
      });
    }
    xCursor += w + 75 + Math.min(40, line.indent * 6);
  }

  return {
    gravity: 1350,
    jumpVelocity: -550,
    moveSpeed: 290,
    platforms,
    coins,
    hazards,
    goalX: xCursor + 90,
    goalLabel: shortLabel(page.headings[page.headings.length - 1]?.text ?? 'Synthesis Flag', 28),
  };
}

function buildRhythmPayload(page: ExtractedPage, takeaways: string[], quotes: string[]): RhythmPayload {
  const lines = getPatternLines(page);
  const count = Math.max(12, lines.length);
  const fallbackKinds: Array<'spike' | 'block' | 'bounce' | 'portal'> = [
    'spike',
    'block',
    'bounce',
    'spike',
  ];

  const obstacles: RhythmPayload['obstacles'] = [];
  const banners: RhythmPayload['banners'] = [];
  let beat = 4;
  let totalPunct = 0;

  for (let i = 0; i < count; i++) {
    const line = lines[i % lines.length]!;
    totalPunct += line.punctuationCount;

    let kind: 'spike' | 'block' | 'bounce' | 'portal';
    if (line.hasBracesOrCode || line.indent >= 4 || line.isHeading) {
      kind = 'portal';
    } else if (line.isExclamation || line.punctuationCount >= 3) {
      kind = 'bounce';
    } else if (line.isQuestion || line.numberCount > 0) {
      kind = 'spike';
    } else if (line.isBullet) {
      kind = 'block';
    } else {
      kind = fallbackKinds[(line.length + line.punctuationCount + line.indent + i) % fallbackKinds.length] ?? 'spike';
    }

    const label =
      kind === 'portal'
        ? shortLabel(line.isHeading ? line.text : `FLIP: ${line.text}`, 22)
        : kind === 'bounce'
          ? shortLabel(`BOOST: ${line.text}`, 22)
          : shortLabel(line.text, 22);

    obstacles.push({
      beat,
      kind,
      label,
    });

    if (line.isHeading || i % 4 === 0) {
      banners.push({
        beat: Math.max(2, beat - 1),
        quote: shortLabel(line.text, 88),
      });
    }

    const step = 2 + (line.length > 65 ? 1 : 0) + (line.indent >= 2 ? 1 : 0);
    beat += step;
  }

  if (banners.length === 0) {
    const bannerSource = quotes.length > 0 ? quotes : takeaways;
    bannerSource.forEach((q, idx) => {
      banners.push({
        beat: 3 + idx * 8,
        quote: shortLabel(q, 88),
      });
    });
  }

  const avgPunct = totalPunct / Math.max(1, count);
  return {
    scrollSpeed: 300 + Math.min(75, Math.round(avgPunct * 10)),
    trackLength: beat + 6,
    obstacles,
    banners,
  };
}

function buildLaneRunnerPayload(page: ExtractedPage, takeaways: string[]): LaneRunnerPayload {
  const lines = getPatternLines(page);
  const count = Math.max(14, lines.length);
  const billboards: LaneRunnerPayload['billboards'] = [];
  const imgCandidates = [
    ...(page.ogImage ? [page.ogImage] : []),
    ...page.images.map((im) => im.src),
  ];

  const events: LaneRunnerPayload['events'] = [];
  let timeCursor = 1.6;

  for (let i = 0; i < count; i++) {
    const line = lines[i % lines.length]!;
    const lane = ((line.indent + line.punctuationCount + line.numberCount + i) % 3) as 0 | 1 | 2;
    const kind: 'orb' | 'low_barrier' | 'high_barrier' =
      line.isHeading || line.isBullet || line.numberCount > 0
        ? 'orb'
        : line.hasBracesOrCode || line.indent >= 4
          ? 'high_barrier'
          : i % 2 === 0
            ? 'low_barrier'
            : 'orb';

    const label =
      kind === 'orb'
        ? shortLabel(line.text || takeaways[i % takeaways.length] || 'Insight', 44)
        : shortLabel(line.text || page.keywords[i % Math.max(1, page.keywords.length)] || 'Barrier', 24);

    events.push({
      time: Number(timeCursor.toFixed(2)),
      lane,
      kind,
      label,
    });

    if (line.isHeading || i % 3 === 0) {
      billboards.push({
        zOffset: 24 + billboards.length * 26,
        side: billboards.length % 2 === 0 ? 'left' : 'right',
        title: shortLabel(line.text, 34),
        subtitle: shortLabel(takeaways[i % takeaways.length] ?? page.description, 52),
        imageUrl: imgCandidates[billboards.length % Math.max(1, imgCandidates.length)],
      });
    }

    timeCursor += 0.92 + (line.length > 70 ? 0.3 : 0) + (line.punctuationCount >= 3 ? 0.15 : 0);
  }

  return {
    speed: 24,
    durationSeconds: Math.max(24, Math.ceil(timeCursor + 4)),
    billboards,
    events,
  };
}

function buildDungeonPayload(page: ExtractedPage, takeaways: string[]): DungeonPayload {
  const lines = getPatternLines(page);
  const rooms: DungeonPayload['rooms'] = [];

  // Group lines into chambers by headings or 3-line slices, with at least 4 chambers
  const chunks: ExtractedLineFeature[][] = [];
  let currentChunk: ExtractedLineFeature[] = [];
  for (const line of lines) {
    if (line.isHeading && currentChunk.length > 0) {
      chunks.push(currentChunk);
      currentChunk = [line];
    } else {
      currentChunk.push(line);
      if (currentChunk.length >= 3) {
        chunks.push(currentChunk);
        currentChunk = [];
      }
    }
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }
  while (chunks.length < 4) {
    const idx = chunks.length % Math.max(1, lines.length);
    chunks.push([lines[idx]!]);
  }

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    const lead = chunk[0]!;
    const title = shortLabel(lead.isHeading ? lead.text : `Chamber ${i + 1}: ${lead.text}`, 30);
    const summary = shortLabel(chunk.map((c) => c.text).join(' • ') || takeaways[i % takeaways.length] || page.description, 92);
    const kw = page.keywords[i % Math.max(1, page.keywords.length)] ?? 'Core';
    const linkLock = i > 0 && i % 3 === 2 ? shortLabel(page.links[i % Math.max(1, page.links.length)]?.text ?? `${kw} Reference`, 24) : undefined;
    rooms.push({
      id: `room-${i + 1}`,
      title,
      summary,
      keyLabel: `${shortLabel(kw, 14)} Key`,
      guardianName: `${shortLabel(kw, 14)} Sentinel`,
      lockedByLinkLabel: linkLock,
      isBoss: false,
    });
  }

  const bossLabel = shortLabel(page.headings[page.headings.length - 1]?.text ?? page.title, 32);
  rooms.push({
    id: 'room-boss',
    title: 'Thesis Sanctum',
    summary: shortLabel(takeaways[takeaways.length - 1] ?? page.description, 88),
    keyLabel: 'Master Insight',
    guardianName: `${bossLabel} Core`,
    lockedByLinkLabel: shortLabel(page.links[1]?.text ?? 'Final Synthesis', 24),
    isBoss: true,
  });

  return {
    rooms,
    thesisBoss: {
      name: `${shortLabel(page.title, 26)} Warden`,
      hp: Math.max(6, Math.min(24, Math.ceil(lines.length / 2))),
      prompt: shortLabel(takeaways[0] ?? page.description, 96),
    },
  };
}

function buildBlasterPayload(page: ExtractedPage, _takeaways: string[]): BlasterPayload {
  const lines = getPatternLines(page);
  const targets: BlasterPayload['targets'] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const kw = page.keywords[i % Math.max(1, page.keywords.length)] ?? 'concept';
    targets.push({
      text: shortLabel(line.text, 62),
      isTrueFact: true,
      explanation: `Line ${i + 1} from ${shortLabel(page.title, 28)}.`,
    });
    if (line.numberCount > 0 || line.hasBracesOrCode || i % 2 === 0) {
      targets.push({
        text: shortLabel(`Myth: ${kw} ignores "${shortLabel(line.text, 30)}"`, 62),
        isTrueFact: false,
        explanation: `False claim contradicting: ${shortLabel(line.text, 48)}.`,
      });
    }
  }

  return {
    waveCount: Math.max(3, Math.ceil(targets.length / 6)),
    targets,
  };
}

function buildExplorablePayload(page: ExtractedPage, takeaways: string[]): ExplorablePayload {
  const corpus = [page.title, page.description, ...page.keywords].join(' ').toLowerCase();
  let simKind: ExplorablePayload['simKind'] = 'wave';
  if (corpus.includes('orbit') || corpus.includes('planet') || corpus.includes('gravity')) {
    simKind = 'orbit';
  } else if (corpus.includes('spring') || corpus.includes('oscillat') || corpus.includes('pendulum')) {
    simKind = 'spring';
  } else if (corpus.includes('growth') || corpus.includes('compound') || corpus.includes('curve') || page.stats.length >= 2) {
    simKind = 'curve';
  }

  if (simKind === 'orbit') {
    return {
      simKind: 'orbit',
      formula: 'a * cos(b * x - t * 2) / (1 + 0.1 * c * sin(x))',
      xMin: -6,
      xMax: 6,
      yMin: -4,
      yMax: 4,
      sliders: [
        { id: 'a', label: 'Semi-Major Axis', min: 0.6, max: 3.0, step: 0.1, defaultValue: 1.8, unit: 'AU' },
        { id: 'b', label: 'Angular Rate', min: 0.4, max: 3.0, step: 0.1, defaultValue: 1.2, unit: 'rad/s' },
        { id: 'c', label: 'Eccentricity Bias', min: 0, max: 4.0, step: 0.2, defaultValue: 1.0 },
      ],
      presets: [
        {
          name: 'Circular Orbit',
          values: { a: 1.8, b: 1.0, c: 0 },
          takeaway: takeaways[0] ?? 'Zero eccentricity keeps radial distance uniform across the cycle.',
        },
        {
          name: 'High Eccentricity',
          values: { a: 2.2, b: 1.6, c: 3.4 },
          takeaway: takeaways[1] ?? 'Higher eccentricity sharpens velocity near periapsis.',
        },
        {
          name: 'Tight Resonance',
          values: { a: 1.1, b: 2.6, c: 1.6 },
          takeaway: takeaways[2] ?? 'Smaller orbital radius accelerates angular frequency.',
        },
      ],
      ahaThresholds: [
        {
          paramId: 'c',
          min: 2.8,
          message: `Aha! Strong orbital asymmetry observed — ${shortLabel(takeaways[0] ?? page.title, 70)}`,
        },
        {
          paramId: 'b',
          min: 2.4,
          message: `Aha! High angular velocity regime — ${shortLabel(takeaways[1] ?? page.title, 70)}`,
        },
      ],
    };
  }

  if (simKind === 'spring') {
    return {
      simKind: 'spring',
      formula: 'a * exp(-c * abs(x) * 0.25) * cos(b * x - t * 3)',
      xMin: -6,
      xMax: 6,
      yMin: -4,
      yMax: 4,
      sliders: [
        { id: 'a', label: 'Initial Displacement', min: 0.5, max: 3.2, step: 0.1, defaultValue: 2.0, unit: 'm' },
        { id: 'b', label: 'Spring Stiffness', min: 0.6, max: 4.0, step: 0.1, defaultValue: 2.0, unit: 'N/m' },
        { id: 'c', label: 'Damping Ratio', min: 0.1, max: 2.5, step: 0.1, defaultValue: 0.6 },
      ],
      presets: [
        {
          name: 'Underdamped Ring',
          values: { a: 2.4, b: 2.8, c: 0.2 },
          takeaway: takeaways[0] ?? 'Low damping sustains oscillations over many cycles.',
        },
        {
          name: 'Critical Damping',
          values: { a: 2.0, b: 1.6, c: 1.4 },
          takeaway: takeaways[1] ?? 'Balanced damping returns the system to equilibrium cleanly.',
        },
        {
          name: 'Overdamped',
          values: { a: 1.8, b: 1.0, c: 2.4 },
          takeaway: takeaways[2] ?? 'Excess damping suppresses overshoot at the cost of slower settling.',
        },
      ],
      ahaThresholds: [
        {
          paramId: 'c',
          max: 0.3,
          message: `Aha! Underdamped resonance peaks — ${shortLabel(takeaways[0] ?? page.title, 70)}`,
        },
        {
          paramId: 'c',
          min: 2.0,
          message: `Aha! Overdamped decay locks out ringing — ${shortLabel(takeaways[1] ?? page.title, 70)}`,
        },
      ],
    };
  }

  if (simKind === 'curve') {
    return {
      simKind: 'curve',
      formula: 'a * (1 - exp(-b * max(0, x + 5))) + c * sin(x + t)',
      xMin: -5,
      xMax: 5,
      yMin: -3,
      yMax: 5,
      sliders: [
        { id: 'a', label: 'Asymptote Ceiling', min: 0.8, max: 3.5, step: 0.1, defaultValue: 2.4 },
        { id: 'b', label: 'Growth Rate', min: 0.2, max: 2.2, step: 0.1, defaultValue: 0.7 },
        { id: 'c', label: 'Cycle Noise', min: 0, max: 1.4, step: 0.1, defaultValue: 0.3 },
      ],
      presets: [
        {
          name: 'Steady Adoption',
          values: { a: 2.5, b: 0.6, c: 0.1 },
          takeaway: takeaways[0] ?? 'Early exponential gains taper smoothly toward the carrying ceiling.',
        },
        {
          name: 'Rapid Saturation',
          values: { a: 3.0, b: 1.8, c: 0.2 },
          takeaway: takeaways[1] ?? 'Steep growth rates hit saturation early in the curve.',
        },
        {
          name: 'Volatile Signal',
          values: { a: 2.0, b: 0.9, c: 1.1 },
          takeaway: takeaways[2] ?? 'High oscillation noise masks the underlying trendline.',
        },
      ],
      ahaThresholds: [
        {
          paramId: 'b',
          min: 1.6,
          message: `Aha! Rapid saturation threshold reached — ${shortLabel(takeaways[0] ?? page.title, 70)}`,
        },
        {
          paramId: 'c',
          min: 0.9,
          message: `Aha! Signal variance dominates — ${shortLabel(takeaways[1] ?? page.title, 70)}`,
        },
      ],
    };
  }

  return {
    simKind: 'wave',
    formula: 'a * sin(b * x - t * 2.5) * exp(-c * abs(x))',
    xMin: -6,
    xMax: 6,
    yMin: -4,
    yMax: 4,
    sliders: [
      { id: 'a', label: 'Amplitude', min: 0.4, max: 3.2, step: 0.1, defaultValue: 2.0 },
      { id: 'b', label: 'Frequency', min: 0.5, max: 4.5, step: 0.1, defaultValue: 2.0, unit: 'Hz' },
      { id: 'c', label: 'Damping', min: 0, max: 1.2, step: 0.05, defaultValue: 0.2 },
    ],
    presets: [
      {
        name: 'Pure Carrier',
        values: { a: 2.2, b: 1.8, c: 0 },
        takeaway: takeaways[0] ?? 'Zero damping lets wave energy propagate indefinitely.',
      },
      {
        name: 'Localized Packet',
        values: { a: 2.8, b: 3.4, c: 0.45 },
        takeaway: takeaways[1] ?? 'Higher frequency + damping concentrates energy near the center.',
      },
      {
        name: 'Gentle Ripple',
        values: { a: 1.2, b: 1.2, c: 0.75 },
        takeaway: takeaways[2] ?? 'Strong attenuation quickly dissipates peripheral ripples.',
      },
    ],
    ahaThresholds: [
      {
        paramId: 'b',
        min: 3.5,
        message: `Aha! High-frequency wave packet — ${shortLabel(takeaways[0] ?? page.title, 70)}`,
      },
      {
        paramId: 'c',
        max: 0.05,
        message: `Aha! Undamped propagation mode — ${shortLabel(takeaways[1] ?? page.title, 70)}`,
      },
    ],
  };
}

const GENRE_META: Record<GameGenre, { controlsHint: string; objectivePrefix: string }> = {
  platformer_2d: {
    controlsHint: 'A/D or Arrows: Move • W/Space: Jump • Shift: Dash',
    objectivePrefix: 'Climb the concept platforms, collect fact coins, and reach the synthesis flag in',
  },
  rhythm_runner_2d: {
    controlsHint: 'Space / W / Up / Click: Beat Jump (watch bounce pads & gravity portals)',
    objectivePrefix: 'Ride the beat-synced track and clear every pulse obstacle in',
  },
  lane_runner_3d: {
    controlsHint: 'A/D or Left/Right: Switch Lanes • W/Space: Jump • S/Down: Slide',
    objectivePrefix: 'Weave across 3 lanes, dodge barriers, and capture insight orbs in',
  },
  dungeon_crawl_2d: {
    controlsHint: 'WASD / Arrows: Move • Space / Click: Insight Bolt',
    objectivePrefix: 'Unlock every section chamber, defeat guardians, and overcome the thesis boss in',
  },
  concept_blaster: {
    controlsHint: 'A/D or Mouse: Aim Shield • Space / Click: Blast Myths (catch True Facts!)',
    objectivePrefix: 'Blast false myths while preserving true facts in',
  },
  explorable_toy: {
    controlsHint: 'Drag sliders, test presets, or edit the math formula to trigger Aha! insights',
    objectivePrefix: 'Experiment with live parameters and uncover dynamics in',
  },
};

export function compileDeterministic(
  page: ExtractedPage,
  genre: GameGenre | 'auto' = 'auto',
): PlayableSpec {
  const chosenGenre = genre === 'auto' ? autoPickGenre(page) : genre;
  const { mood, palette, bpm } = deriveTheme(page);
  const takeaways = buildTakeaways(page);
  const quotes = buildQuotes(page, takeaways);
  const id = `${slugify(page.title)}-${hash32(`${page.url}|${page.title}|${chosenGenre}`)}`;
  const meta = GENRE_META[chosenGenre];

  const base: PlayableSpec = {
    version: 1,
    id,
    genre: chosenGenre,
    title: shortLabel(page.title, 72),
    subtitle: shortLabel(page.description || takeaways[0] || page.title, 120),
    sourceUrl: resolveSafeUrl(page.url),
    domain: page.domain,
    ogImage: resolveSafeUrl(page.ogImage),
    favicon: resolveSafeUrl(page.favicon),
    mood,
    palette,
    bpm,
    controlsHint: meta.controlsHint,
    objective: `${meta.objectivePrefix} ${shortLabel(page.title, 44)}.`,
    takeaways,
    quotes,
    compiledBy: 'deterministic',
  };

  switch (chosenGenre) {
    case 'platformer_2d':
      base.platformer = buildPlatformerPayload(page, takeaways);
      break;
    case 'rhythm_runner_2d':
      base.rhythm = buildRhythmPayload(page, takeaways, quotes);
      break;
    case 'lane_runner_3d':
      base.laneRunner = buildLaneRunnerPayload(page, takeaways);
      break;
    case 'dungeon_crawl_2d':
      base.dungeon = buildDungeonPayload(page, takeaways);
      break;
    case 'concept_blaster':
      base.blaster = buildBlasterPayload(page, takeaways);
      break;
    case 'explorable_toy':
      base.explorable = buildExplorablePayload(page, takeaways);
      break;
  }

  return base;
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? (fenced[1] ?? trimmed).trim() : trimmed;
}

function mergeLlmPayload(fallback: PlayableSpec, raw: unknown): PlayableSpec {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return fallback;
  }
  const obj = raw as Record<string, unknown>;
  const merged: PlayableSpec = {
    ...fallback,
    compiledBy: 'llm',
  };

  if (typeof obj['title'] === 'string' && obj['title'].trim().length > 0) {
    merged.title = shortLabel(obj['title'], 72);
  }
  if (typeof obj['subtitle'] === 'string' && obj['subtitle'].trim().length > 0) {
    merged.subtitle = shortLabel(obj['subtitle'], 120);
  }
  if (typeof obj['objective'] === 'string' && obj['objective'].trim().length > 0) {
    merged.objective = shortLabel(obj['objective'], 160);
  }
  if (Array.isArray(obj['takeaways'])) {
    const clean = obj['takeaways']
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 4)
      .map((t) => shortLabel(t, 120));
    if (clean.length >= 2) merged.takeaways = clean.slice(0, 8);
  }
  if (Array.isArray(obj['quotes'])) {
    const clean = obj['quotes']
      .filter((q): q is string => typeof q === 'string' && q.trim().length > 4)
      .map((q) => shortLabel(q, 120));
    if (clean.length > 0) merged.quotes = clean.slice(0, 5);
  }
  if (typeof obj['bpm'] === 'number' && Number.isFinite(obj['bpm'])) {
    merged.bpm = Math.max(60, Math.min(180, Math.round(obj['bpm'])));
  }

  // Merge genre-specific fields selectively with structural validation
  if (merged.genre === 'concept_blaster' && typeof obj['blaster'] === 'object' && obj['blaster'] !== null) {
    const b = obj['blaster'] as Record<string, unknown>;
    if (Array.isArray(b['targets'])) {
      const validTargets = b['targets']
        .filter((t): t is { text: string; isTrueFact: boolean; explanation: string } => {
          if (typeof t !== 'object' || t === null) return false;
          const r = t as Record<string, unknown>;
          return (
            typeof r['text'] === 'string' &&
            typeof r['isTrueFact'] === 'boolean' &&
            typeof r['explanation'] === 'string'
          );
        })
        .slice(0, 12);
      if (validTargets.length >= 3 && merged.blaster) {
        merged.blaster = { ...merged.blaster, targets: validTargets };
      }
    }
  }

  if (merged.genre === 'explorable_toy' && typeof obj['explorable'] === 'object' && obj['explorable'] !== null) {
    const ex = obj['explorable'] as Record<string, unknown>;
    if (typeof ex['formula'] === 'string' && merged.explorable) {
      try {
        parseMathExpression(ex['formula']);
        merged.explorable = { ...merged.explorable, formula: ex['formula'].trim() };
      } catch {
        // Keep deterministic safe formula if LLM formula fails parser validation
      }
    }
  }

  return merged;
}

export async function compileWithLlm(
  page: ExtractedPage,
  genre: GameGenre | 'auto',
  llmConfig: LlmConfig,
): Promise<PlayableSpec> {
  const fallback = compileDeterministic(page, genre);
  if (llmConfig.provider === 'none' || !llmConfig.apiKey || !llmConfig.apiKey.trim()) {
    return fallback;
  }

  const prompt = [
    `Convert this extracted web content into enriched PlayableSpec JSON for genre "${fallback.genre}".`,
    `Return ONLY valid JSON with optional keys: title, subtitle, objective, bpm (60..180), takeaways (string[]), quotes (string[]),`,
    fallback.genre === 'concept_blaster'
      ? `blaster: { targets: Array<{ text: string, isTrueFact: boolean, explanation: string }> }`
      : fallback.genre === 'explorable_toy'
        ? `explorable: { formula: string (using x, t, a, b, c, sin, cos, exp, sqrt, abs) }`
        : `keeping concise arcade-friendly wording.`,
    `Title: ${page.title}`,
    `Description: ${page.description}`,
    `Headings: ${page.headings.map((h) => h.text).slice(0, 8).join(' | ')}`,
    `Facts: ${page.facts.slice(0, 6).join(' | ')}`,
  ].join('\n');

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    let rawText = '';
    if (llmConfig.provider === 'gemini') {
      const model = llmConfig.model?.trim() || 'gemini-2.5-flash';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': llmConfig.apiKey.trim(),
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.7,
          },
        }),
        signal: controller.signal,
      });
      if (!res.ok) return fallback;
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    } else if (llmConfig.provider === 'openai') {
      const baseUrl = (llmConfig.baseUrl?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const model = llmConfig.model?.trim() || 'gpt-4o-mini';
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llmConfig.apiKey.trim()}`,
        },
        body: JSON.stringify({
          model,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'You output compact valid JSON for an interactive educational arcade game.' },
            { role: 'user', content: prompt },
          ],
          temperature: 0.7,
        }),
        signal: controller.signal,
      });
      if (!res.ok) return fallback;
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      rawText = data.choices?.[0]?.message?.content ?? '';
    }

    if (!rawText.trim()) return fallback;
    const parsed: unknown = JSON.parse(stripJsonFences(rawText));
    return mergeLlmPayload(fallback, parsed);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeoutId);
  }
}
