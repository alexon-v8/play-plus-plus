import LZString from 'lz-string';
import { resolveSafeUrl } from './extractor';
import type { GameGenre, Palette, PlayableSpec, ThemeMood } from './types';

const lzs = (LZString as unknown as { default?: typeof LZString }).default ?? LZString;

const MAX_ENCODED_LEN = 8192;

const VALID_GENRES: ReadonlySet<string> = new Set<GameGenre>([
  'platformer_2d',
  'rhythm_runner_2d',
  'lane_runner_3d',
  'dungeon_crawl_2d',
  'concept_blaster',
  'explorable_toy',
]);

const VALID_MOODS: ReadonlySet<string> = new Set<ThemeMood>([
  'cyber',
  'nature',
  'retro',
  'editorial',
  'space',
]);

const PALETTE_KEYS: ReadonlyArray<keyof Palette> = [
  'primary',
  'secondary',
  'accent',
  'bg',
  'surface',
  'text',
  'hazard',
];

function clip(str: string | undefined, maxLen: number): string {
  if (!str) return '';
  return str.length <= maxLen ? str : `${str.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function compressJson(spec: PlayableSpec): string {
  return lzs.compressToEncodedURIComponent(JSON.stringify(spec));
}

function trimPass1(spec: PlayableSpec): void {
  spec.title = clip(spec.title, 90);
  spec.subtitle = clip(spec.subtitle, 120);
  spec.objective = clip(spec.objective, 140);
  spec.controlsHint = clip(spec.controlsHint, 100);
  spec.takeaways = spec.takeaways.slice(0, 6).map((t) => clip(t, 110));
  spec.quotes = spec.quotes.slice(0, 4).map((q) => clip(q, 110));
  delete spec.favicon;

  if (spec.platformer) {
    spec.platformer.goalLabel = clip(spec.platformer.goalLabel, 48);
    spec.platformer.platforms = spec.platformer.platforms.map((p) => ({
      ...p,
      label: clip(p.label, 40),
    }));
    spec.platformer.coins = spec.platformer.coins.map((c) => ({
      ...c,
      fact: clip(c.fact, 90),
    }));
    spec.platformer.hazards = spec.platformer.hazards.map((h) => ({
      ...h,
      label: clip(h.label, 32),
    }));
  }
  if (spec.rhythm) {
    spec.rhythm.obstacles = spec.rhythm.obstacles.map((o) => ({
      ...o,
      label: o.label ? clip(o.label, 32) : undefined,
    }));
    spec.rhythm.banners = spec.rhythm.banners.map((b) => ({
      ...b,
      quote: clip(b.quote, 90),
    }));
  }
  if (spec.laneRunner) {
    spec.laneRunner.billboards = spec.laneRunner.billboards.map((b) => ({
      ...b,
      title: clip(b.title, 48),
      subtitle: b.subtitle ? clip(b.subtitle, 64) : undefined,
    }));
    spec.laneRunner.events = spec.laneRunner.events.map((e) => ({
      ...e,
      label: clip(e.label, 40),
    }));
  }
  if (spec.dungeon) {
    spec.dungeon.rooms = spec.dungeon.rooms.map((r) => ({
      ...r,
      title: clip(r.title, 40),
      summary: clip(r.summary, 96),
      keyLabel: clip(r.keyLabel, 32),
      guardianName: clip(r.guardianName, 32),
      lockedByLinkLabel: r.lockedByLinkLabel ? clip(r.lockedByLinkLabel, 32) : undefined,
    }));
    spec.dungeon.thesisBoss.name = clip(spec.dungeon.thesisBoss.name, 48);
    spec.dungeon.thesisBoss.prompt = clip(spec.dungeon.thesisBoss.prompt, 110);
  }
  if (spec.blaster) {
    spec.blaster.targets = spec.blaster.targets.map((t) => ({
      ...t,
      text: clip(t.text, 72),
      explanation: clip(t.explanation, 90),
    }));
  }
  if (spec.explorable) {
    spec.explorable.presets = spec.explorable.presets.map((p) => ({
      ...p,
      name: clip(p.name, 32),
      takeaway: clip(p.takeaway, 96),
    }));
    spec.explorable.ahaThresholds = spec.explorable.ahaThresholds.map((a) => ({
      ...a,
      message: clip(a.message, 96),
    }));
  }
}

function trimPass2(spec: PlayableSpec): void {
  if (spec.platformer) {
    spec.platformer.platforms = spec.platformer.platforms.slice(0, 10);
    spec.platformer.coins = spec.platformer.coins.slice(0, 10);
    spec.platformer.hazards = spec.platformer.hazards.slice(0, 5);
  }
  if (spec.rhythm) {
    spec.rhythm.obstacles = spec.rhythm.obstacles.slice(0, 24);
    spec.rhythm.banners = spec.rhythm.banners.slice(0, 5);
  }
  if (spec.laneRunner) {
    spec.laneRunner.billboards = spec.laneRunner.billboards.slice(0, 5);
    spec.laneRunner.events = spec.laneRunner.events.slice(0, 28);
  }
  if (spec.dungeon) {
    spec.dungeon.rooms = spec.dungeon.rooms.slice(0, 5);
  }
  if (spec.blaster) {
    spec.blaster.targets = spec.blaster.targets.slice(0, 12);
  }
  if (spec.explorable) {
    spec.explorable.sliders = spec.explorable.sliders.slice(0, 4);
    spec.explorable.presets = spec.explorable.presets.slice(0, 3);
    spec.explorable.ahaThresholds = spec.explorable.ahaThresholds.slice(0, 4);
  }
}

function trimPass3(spec: PlayableSpec): void {
  delete spec.ogImage;
  spec.title = clip(spec.title, 64);
  spec.subtitle = clip(spec.subtitle, 64);
  spec.objective = clip(spec.objective, 72);
  spec.takeaways = spec.takeaways.slice(0, 3).map((t) => clip(t, 60));
  spec.quotes = spec.quotes.slice(0, 2).map((q) => clip(q, 60));

  if (spec.platformer) {
    spec.platformer.platforms = spec.platformer.platforms.slice(0, 6).map((p) => ({
      ...p,
      label: clip(p.label, 24),
    }));
    spec.platformer.coins = spec.platformer.coins.slice(0, 6).map((c) => ({
      ...c,
      fact: clip(c.fact, 50),
    }));
    spec.platformer.hazards = spec.platformer.hazards.slice(0, 3);
  }
  if (spec.rhythm) {
    spec.rhythm.obstacles = spec.rhythm.obstacles.slice(0, 12);
    spec.rhythm.banners = spec.rhythm.banners.slice(0, 3).map((b) => ({
      ...b,
      quote: clip(b.quote, 50),
    }));
  }
  if (spec.laneRunner) {
    spec.laneRunner.billboards = spec.laneRunner.billboards.slice(0, 3).map((b) => ({
      zOffset: b.zOffset,
      side: b.side,
      title: clip(b.title, 28),
    }));
    spec.laneRunner.events = spec.laneRunner.events.slice(0, 14).map((e) => ({
      ...e,
      label: clip(e.label, 24),
    }));
  }
  if (spec.dungeon) {
    spec.dungeon.rooms = spec.dungeon.rooms.slice(0, 4).map((r) => ({
      ...r,
      title: clip(r.title, 24),
      summary: clip(r.summary, 50),
      keyLabel: clip(r.keyLabel, 20),
      guardianName: clip(r.guardianName, 20),
    }));
    spec.dungeon.thesisBoss.prompt = clip(spec.dungeon.thesisBoss.prompt, 60);
  }
  if (spec.blaster) {
    spec.blaster.targets = spec.blaster.targets.slice(0, 6).map((t) => ({
      ...t,
      text: clip(t.text, 44),
      explanation: clip(t.explanation, 50),
    }));
  }
  if (spec.explorable) {
    spec.explorable.presets = spec.explorable.presets.slice(0, 2).map((p) => ({
      ...p,
      takeaway: clip(p.takeaway, 50),
    }));
    spec.explorable.ahaThresholds = spec.explorable.ahaThresholds.slice(0, 2).map((a) => ({
      ...a,
      message: clip(a.message, 50),
    }));
  }
}

function trimPass4HardFloor(spec: PlayableSpec): void {
  delete spec.sourceUrl;
  delete spec.domain;
  delete spec.ogImage;
  delete spec.favicon;
  spec.title = clip(spec.title, 48);
  spec.subtitle = clip(spec.subtitle, 48);
  spec.objective = clip(spec.objective, 48);
  spec.controlsHint = clip(spec.controlsHint, 48);
  spec.takeaways = spec.takeaways.slice(0, 2).map((t) => clip(t, 48));
  spec.quotes = spec.quotes.slice(0, 1).map((q) => clip(q, 48));

  if (spec.platformer && spec.genre !== 'platformer_2d') delete spec.platformer;
  if (spec.rhythm && spec.genre !== 'rhythm_runner_2d') delete spec.rhythm;
  if (spec.laneRunner && spec.genre !== 'lane_runner_3d') delete spec.laneRunner;
  if (spec.dungeon && spec.genre !== 'dungeon_crawl_2d') delete spec.dungeon;
  if (spec.blaster && spec.genre !== 'concept_blaster') delete spec.blaster;
  if (spec.explorable && spec.genre !== 'explorable_toy') delete spec.explorable;

  if (spec.platformer) {
    spec.platformer.platforms = spec.platformer.platforms.slice(0, 3);
    spec.platformer.coins = spec.platformer.coins.slice(0, 3);
    spec.platformer.hazards = spec.platformer.hazards.slice(0, 2);
  }
  if (spec.rhythm) {
    spec.rhythm.obstacles = spec.rhythm.obstacles.slice(0, 6);
    spec.rhythm.banners = spec.rhythm.banners.slice(0, 1);
  }
  if (spec.laneRunner) {
    spec.laneRunner.billboards = spec.laneRunner.billboards.slice(0, 2);
    spec.laneRunner.events = spec.laneRunner.events.slice(0, 6);
  }
  if (spec.dungeon) {
    spec.dungeon.rooms = spec.dungeon.rooms.slice(0, 2);
  }
  if (spec.blaster) {
    spec.blaster.targets = spec.blaster.targets.slice(0, 4);
  }
  if (spec.explorable) {
    spec.explorable.sliders = spec.explorable.sliders.slice(0, 3);
    spec.explorable.presets = spec.explorable.presets.slice(0, 1);
    spec.explorable.ahaThresholds = spec.explorable.ahaThresholds.slice(0, 1);
  }
}

export function encodeSpec(spec: PlayableSpec): string {
  const cloned = JSON.parse(JSON.stringify(spec)) as PlayableSpec;
  if (cloned.sourceUrl) cloned.sourceUrl = resolveSafeUrl(cloned.sourceUrl);
  if (cloned.ogImage) cloned.ogImage = resolveSafeUrl(cloned.ogImage);
  if (cloned.favicon) cloned.favicon = resolveSafeUrl(cloned.favicon);

  let encoded = compressJson(cloned);
  if (encoded.length < MAX_ENCODED_LEN) return encoded;

  trimPass1(cloned);
  encoded = compressJson(cloned);
  if (encoded.length < MAX_ENCODED_LEN) return encoded;

  trimPass2(cloned);
  encoded = compressJson(cloned);
  if (encoded.length < MAX_ENCODED_LEN) return encoded;

  trimPass3(cloned);
  encoded = compressJson(cloned);
  if (encoded.length < MAX_ENCODED_LEN) return encoded;

  trimPass4HardFloor(cloned);
  encoded = compressJson(cloned);
  if (encoded.length < MAX_ENCODED_LEN) return encoded;

  throw new Error(`Unable to compress PlayableSpec below ${MAX_ENCODED_LEN} chars`);
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every((item) => typeof item === 'string');
}

function isValidPalette(val: unknown): val is Palette {
  if (!isPlainObject(val)) return false;
  for (const key of PALETTE_KEYS) {
    if (typeof val[key] !== 'string' || val[key].length === 0) return false;
  }
  return true;
}

function validateAndSanitizeSpec(raw: unknown): PlayableSpec | null {
  if (!isPlainObject(raw)) return null;
  if (raw['version'] !== 1) return null;
  if (typeof raw['id'] !== 'string' || raw['id'].trim().length === 0) return null;
  if (typeof raw['genre'] !== 'string' || !VALID_GENRES.has(raw['genre'])) return null;
  if (typeof raw['title'] !== 'string' || raw['title'].trim().length === 0) return null;
  if (typeof raw['subtitle'] !== 'string') return null;
  if (typeof raw['mood'] !== 'string' || !VALID_MOODS.has(raw['mood'])) return null;
  if (!isValidPalette(raw['palette'])) return null;
  if (typeof raw['objective'] !== 'string') return null;
  if (typeof raw['controlsHint'] !== 'string') return null;
  if (!isStringArray(raw['takeaways'])) return null;

  const spec = raw as unknown as PlayableSpec;

  if (typeof spec.bpm !== 'number' || !Number.isFinite(spec.bpm)) {
    spec.bpm = 120;
  }
  if (!isStringArray(spec.quotes)) {
    spec.quotes = [];
  }
  if (spec.compiledBy !== 'deterministic' && spec.compiledBy !== 'llm') {
    spec.compiledBy = 'deterministic';
  }

  // Validate present optional payloads
  if (spec.platformer !== undefined) {
    if (
      !isPlainObject(spec.platformer) ||
      !Array.isArray(spec.platformer.platforms) ||
      !Array.isArray(spec.platformer.coins) ||
      !Array.isArray(spec.platformer.hazards)
    ) {
      return null;
    }
  }
  if (spec.rhythm !== undefined) {
    if (
      !isPlainObject(spec.rhythm) ||
      !Array.isArray(spec.rhythm.obstacles) ||
      !Array.isArray(spec.rhythm.banners)
    ) {
      return null;
    }
  }
  if (spec.laneRunner !== undefined) {
    if (
      !isPlainObject(spec.laneRunner) ||
      !Array.isArray(spec.laneRunner.billboards) ||
      !Array.isArray(spec.laneRunner.events)
    ) {
      return null;
    }
    for (const bb of spec.laneRunner.billboards) {
      if (bb.imageUrl) {
        const safeImg = resolveSafeUrl(bb.imageUrl);
        if (safeImg) bb.imageUrl = safeImg;
        else delete bb.imageUrl;
      }
    }
  }
  if (spec.dungeon !== undefined) {
    if (
      !isPlainObject(spec.dungeon) ||
      !Array.isArray(spec.dungeon.rooms) ||
      !isPlainObject(spec.dungeon.thesisBoss)
    ) {
      return null;
    }
  }
  if (spec.blaster !== undefined) {
    if (!isPlainObject(spec.blaster) || !Array.isArray(spec.blaster.targets)) {
      return null;
    }
  }
  if (spec.explorable !== undefined) {
    if (
      !isPlainObject(spec.explorable) ||
      typeof spec.explorable.formula !== 'string' ||
      !Array.isArray(spec.explorable.sliders)
    ) {
      return null;
    }
  }

  // Sanitize URLs
  if (spec.sourceUrl !== undefined) {
    const safe = resolveSafeUrl(spec.sourceUrl);
    if (safe) spec.sourceUrl = safe;
    else delete spec.sourceUrl;
  }
  if (spec.ogImage !== undefined) {
    const safe = resolveSafeUrl(spec.ogImage);
    if (safe) spec.ogImage = safe;
    else delete spec.ogImage;
  }
  if (spec.favicon !== undefined) {
    const safe = resolveSafeUrl(spec.favicon);
    if (safe) spec.favicon = safe;
    else delete spec.favicon;
  }

  return spec;
}

function extractDataToken(input: string): string {
  let token = input.trim().replace(/\/+$/, '');
  const dataMarkerIdx = token.indexOf('data=');
  if (dataMarkerIdx !== -1) {
    token = token.slice(dataMarkerIdx + 5);
    const ampIdx = token.indexOf('&');
    if (ampIdx !== -1) token = token.slice(0, ampIdx);
    const hashIdx = token.indexOf('#');
    if (hashIdx !== -1) token = token.slice(0, hashIdx);
  } else if (token.startsWith('#')) {
    token = token.slice(1);
  } else if (token.startsWith('?')) {
    token = token.slice(1);
  }

  token = token.trim().replace(/\/+$/, '');
  if (token.includes('%')) {
    try {
      token = decodeURIComponent(token);
    } catch {
      // Keep original token if malformed percent encoding
    }
    token = token.trim().replace(/\/+$/, '');
  }
  return token;
}

export function decodeSpec(encoded: string): PlayableSpec | null {
  if (typeof encoded !== 'string' || encoded.trim().length === 0) return null;
  const token = extractDataToken(encoded);
  if (!token) return null;

  try {
    const json = lzs.decompressFromEncodedURIComponent(token);
    if (!json || typeof json !== 'string') return null;
    const parsed: unknown = JSON.parse(json);
    return validateAndSanitizeSpec(parsed);
  } catch {
    return null;
  }
}

export function buildShareLinks(
  spec: PlayableSpec,
  webOrigin = 'http://localhost:5173',
): { playppUri: string; playableUri: string; webUrl: string; encoded: string } {
  const encoded = encodeSpec(spec);
  const cleanOrigin = webOrigin.replace(/\/+$/, '');
  const playppUri = `playpp://open?data=${encoded}`;
  return {
    playppUri,
    playableUri: playppUri,
    webUrl: `${cleanOrigin}/play#data=${encoded}`,
    encoded,
  };
}

export async function buildPlayppHandoff(
  spec: PlayableSpec,
  handoffEndpoint = 'http://127.0.0.1:47832/handoff',
): Promise<string> {
  const cloned = JSON.parse(JSON.stringify(spec)) as PlayableSpec;
  if (cloned.sourceUrl) cloned.sourceUrl = resolveSafeUrl(cloned.sourceUrl);
  if (cloned.ogImage) cloned.ogImage = resolveSafeUrl(cloned.ogImage);
  if (cloned.favicon) cloned.favicon = resolveSafeUrl(cloned.favicon);

  const rawEncoded = compressJson(cloned);
  if (rawEncoded.length < MAX_ENCODED_LEN) {
    return `playpp://open?data=${rawEncoded}`;
  }

  try {
    const res = await fetch(handoffEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cloned),
    });
    if (res.ok) {
      const body = (await res.json()) as { localId?: unknown; id?: unknown };
      const localId =
        typeof body.localId === 'string' && body.localId.trim().length > 0
          ? body.localId.trim()
          : typeof body.id === 'string' && body.id.trim().length > 0
            ? body.id.trim()
            : '';
      if (localId) {
        return `playpp://open?localId=${encodeURIComponent(localId)}`;
      }
    }
  } catch {
    // Fallback to trimmed inline compression if local desktop handoff server is unavailable
  }

  const trimmedEncoded = encodeSpec(cloned);
  return `playpp://open?data=${trimmedEncoded}`;
}
