import fs from 'node:fs';
import path from 'node:path';
import {
  STARTER_CARTRIDGES,
  encodeSpec,
  type GameGenre,
  type LlmConfig,
} from '@make-it-playable/shared';

export interface StoredLibraryEntry {
  id: string;
  title: string;
  sourceUrl?: string;
  domain?: string;
  ogImage?: string;
  genre: GameGenre;
  compressedData: string;
  highScore: number;
  completionPct: number;
  lastPlayedAt: number;
  isPinned: boolean;
}

const MAX_LIBRARY_ENTRIES = 50;

export function getLibraryFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'library.json');
}

export function getSettingsFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'settings.json');
}

function seedStarterEntries(): StoredLibraryEntry[] {
  const now = Date.now();
  return STARTER_CARTRIDGES.map((spec, idx) => ({
    id: spec.id,
    title: spec.title,
    sourceUrl: spec.sourceUrl,
    domain: spec.domain ?? 'makeitplayable.local',
    ogImage: spec.ogImage,
    genre: spec.genre,
    compressedData: encodeSpec(spec),
    highScore: 0,
    completionPct: 0,
    lastPlayedAt: now - idx * 60_000,
    isPinned: idx === 0,
  }));
}

function enforceCap(entries: StoredLibraryEntry[]): StoredLibraryEntry[] {
  if (entries.length <= MAX_LIBRARY_ENTRIES) return entries;
  const pinned = entries.filter((e) => e.isPinned);
  const unpinned = entries
    .filter((e) => !e.isPinned)
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
  const keepUnpinned = Math.max(0, MAX_LIBRARY_ENTRIES - pinned.length);
  return [...pinned, ...unpinned.slice(0, keepUnpinned)].sort(
    (a, b) => b.lastPlayedAt - a.lastPlayedAt,
  );
}

export function readLibrary(userDataDir: string): StoredLibraryEntry[] {
  const filePath = getLibraryFilePath(userDataDir);
  try {
    if (!fs.existsSync(filePath)) {
      const seeded = seedStarterEntries();
      writeLibrary(userDataDir, seeded);
      return seeded;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      const seeded = seedStarterEntries();
      writeLibrary(userDataDir, seeded);
      return seeded;
    }
    return parsed as StoredLibraryEntry[];
  } catch {
    return seedStarterEntries();
  }
}

export function writeLibrary(userDataDir: string, entries: StoredLibraryEntry[]): void {
  const filePath = getLibraryFilePath(userDataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const capped = enforceCap(entries);
  fs.writeFileSync(filePath, JSON.stringify(capped, null, 2), 'utf8');
}

export function upsertLibraryEntry(
  userDataDir: string,
  entry: StoredLibraryEntry,
): StoredLibraryEntry[] {
  const current = readLibrary(userDataDir);
  const existingIdx = current.findIndex((e) => e.id === entry.id);
  let next: StoredLibraryEntry[];
  if (existingIdx >= 0) {
    const existing = current[existingIdx]!;
    const merged: StoredLibraryEntry = {
      ...existing,
      ...entry,
      highScore: Math.max(existing.highScore, entry.highScore),
      completionPct: Math.max(existing.completionPct, entry.completionPct),
      isPinned: existing.isPinned || entry.isPinned,
    };
    next = [merged, ...current.filter((_, i) => i !== existingIdx)];
  } else {
    next = [entry, ...current];
  }
  const capped = enforceCap(next);
  writeLibrary(userDataDir, capped);
  return capped;
}

export function updateLibraryScore(
  userDataDir: string,
  id: string,
  score: number,
  completionPct: number,
): StoredLibraryEntry[] {
  const current = readLibrary(userDataDir);
  const next = current.map((e) =>
    e.id === id
      ? {
          ...e,
          highScore: Math.max(e.highScore, score),
          completionPct: Math.max(e.completionPct, completionPct),
          lastPlayedAt: Date.now(),
        }
      : e,
  );
  writeLibrary(userDataDir, next);
  return next;
}

export function toggleLibraryPin(userDataDir: string, id: string): StoredLibraryEntry[] {
  const current = readLibrary(userDataDir);
  const next = current.map((e) => (e.id === id ? { ...e, isPinned: !e.isPinned } : e));
  writeLibrary(userDataDir, next);
  return next;
}

export function deleteLibraryEntry(userDataDir: string, id: string): StoredLibraryEntry[] {
  const current = readLibrary(userDataDir);
  const next = current.filter((e) => e.id !== id);
  writeLibrary(userDataDir, next);
  return next;
}

const DEFAULT_SETTINGS: LlmConfig = {
  provider: 'none',
  apiKey: '',
  model: 'gemini-2.5-flash',
  baseUrl: '',
};

export function readSettings(userDataDir: string): LlmConfig {
  const filePath = getSettingsFilePath(userDataDir);
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LlmConfig>;
    return {
      provider:
        parsed.provider === 'gemini' || parsed.provider === 'openai' ? parsed.provider : 'none',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: typeof parsed.model === 'string' ? parsed.model : DEFAULT_SETTINGS.model,
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function writeSettings(userDataDir: string, settings: LlmConfig): LlmConfig {
  const filePath = getSettingsFilePath(userDataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const sanitized: LlmConfig = {
    provider:
      settings.provider === 'gemini' || settings.provider === 'openai'
        ? settings.provider
        : 'none',
    apiKey: typeof settings.apiKey === 'string' ? settings.apiKey.trim() : '',
    model: typeof settings.model === 'string' ? settings.model.trim() : '',
    baseUrl: typeof settings.baseUrl === 'string' ? settings.baseUrl.trim() : '',
  };
  fs.writeFileSync(filePath, JSON.stringify(sanitized, null, 2), 'utf8');
  return sanitized;
}
