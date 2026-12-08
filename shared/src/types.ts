export type GameGenre =
  | 'platformer_2d'
  | 'rhythm_runner_2d'
  | 'lane_runner_3d'
  | 'dungeon_crawl_2d'
  | 'concept_blaster'
  | 'explorable_toy';

export type ThemeMood = 'cyber' | 'nature' | 'retro' | 'editorial' | 'space';

export interface Palette {
  primary: string;
  secondary: string;
  accent: string;
  bg: string;
  surface: string;
  text: string;
  hazard: string;
}

export interface ExtractedHeading {
  level: number;
  text: string;
}

export interface ExtractedLink {
  text: string;
  href: string;
}

export interface ExtractedImage {
  src: string;
  alt: string;
}

export interface ExtractedStat {
  label: string;
  value: string;
  rawNumber?: number;
}

export interface ExtractedLineFeature {
  text: string;
  indent: number;
  length: number;
  punctuationCount: number;
  numberCount: number;
  hasBracesOrCode: boolean;
  isHeading: boolean;
  isBullet: boolean;
  isQuestion: boolean;
  isExclamation: boolean;
  numbers: number[];
}

export interface ExtractedPage {
  url: string;
  domain: string;
  title: string;
  description: string;
  author?: string;
  ogImage?: string;
  favicon?: string;
  themeColor?: string;
  headings: ExtractedHeading[];
  paragraphs: string[];
  bullets: string[];
  facts: string[];
  stats: ExtractedStat[];
  links: ExtractedLink[];
  images: ExtractedImage[];
  keywords: string[];
  lines?: ExtractedLineFeature[];
  rawText: string;
  sourceKind: 'html' | 'text';
}

export interface PlatformerPayload {
  gravity: number;
  jumpVelocity: number;
  moveSpeed: number;
  platforms: Array<{ x: number; y: number; w: number; label: string; tier: number }>;
  coins: Array<{ x: number; y: number; fact: string }>;
  hazards: Array<{ x: number; y: number; patrolRange: number; label: string }>;
  goalX: number;
  goalLabel: string;
}

export interface RhythmPayload {
  scrollSpeed: number;
  trackLength: number;
  obstacles: Array<{
    beat: number;
    kind: 'spike' | 'block' | 'bounce' | 'portal';
    label?: string;
  }>;
  banners: Array<{ beat: number; quote: string }>;
}

export interface LaneRunnerPayload {
  speed: number;
  durationSeconds: number;
  billboards: Array<{
    zOffset: number;
    side: 'left' | 'right';
    title: string;
    subtitle?: string;
    imageUrl?: string;
  }>;
  events: Array<{
    time: number;
    lane: 0 | 1 | 2;
    kind: 'orb' | 'low_barrier' | 'high_barrier';
    label: string;
  }>;
}

export interface DungeonPayload {
  rooms: Array<{
    id: string;
    title: string;
    summary: string;
    keyLabel: string;
    guardianName: string;
    lockedByLinkLabel?: string;
    isBoss?: boolean;
  }>;
  thesisBoss: {
    name: string;
    hp: number;
    prompt: string;
  };
}

export interface BlasterPayload {
  waveCount: number;
  targets: Array<{
    text: string;
    isTrueFact: boolean;
    explanation: string;
  }>;
}

export interface ExplorablePayload {
  simKind: 'wave' | 'orbit' | 'spring' | 'curve';
  formula: string;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  sliders: Array<{
    id: string;
    label: string;
    min: number;
    max: number;
    step: number;
    defaultValue: number;
    unit?: string;
  }>;
  presets: Array<{
    name: string;
    values: Record<string, number>;
    takeaway: string;
  }>;
  ahaThresholds: Array<{
    paramId: string;
    min?: number;
    max?: number;
    message: string;
  }>;
}

export interface PlayableSpec {
  version: 1;
  id: string;
  genre: GameGenre;
  title: string;
  subtitle: string;
  sourceUrl?: string;
  domain?: string;
  ogImage?: string;
  favicon?: string;
  mood: ThemeMood;
  palette: Palette;
  bpm: number;
  controlsHint: string;
  objective: string;
  takeaways: string[];
  quotes: string[];
  compiledBy: 'deterministic' | 'llm';
  platformer?: PlatformerPayload;
  rhythm?: RhythmPayload;
  laneRunner?: LaneRunnerPayload;
  dungeon?: DungeonPayload;
  blaster?: BlasterPayload;
  explorable?: ExplorablePayload;
}

export interface LlmConfig {
  provider: 'none' | 'gemini' | 'openai';
  apiKey: string;
  model?: string;
  baseUrl?: string;
}

export interface LibraryEntry {
  id: string;
  spec: PlayableSpec;
  pinned: boolean;
  createdAt: number;
  lastPlayedAt: number;
  playCount: number;
}

export interface EngineInstance {
  mount(container: HTMLElement): void;
  restart(): void;
  pause(): void;
  resume(): void;
  destroy(): void;
}

export interface EngineOptions {
  muted?: boolean;
  onScoreChange?: (score: number, status?: string) => void;
  onTakeaway?: (text: string) => void;
  onComplete?: (result: { score: number; won: boolean; summary: string }) => void;
}
