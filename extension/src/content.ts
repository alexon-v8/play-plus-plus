import {
  buildPlayppHandoff,
  compileDeterministic,
  extractFromText,
  type EngineInstance,
  type GameGenre,
  type PlayableSpec,
} from '@make-it-playable/shared';
import { mount2DEngine } from '@make-it-playable/shared/engines-2d';

const HOST_ID = 'playpp-ext-host';
const PILL_ID = 'playpp-pill';

let pillEl: HTMLButtonElement | null = null;
let overlayHost: HTMLDivElement | null = null;
let activeEngine: EngineInstance | null = null;
let lastSelectedText = '';
let selectionTimer: number | null = null;

function removePill(): void {
  if (pillEl) {
    pillEl.remove();
    pillEl = null;
  }
}

function closeMiniPlayer(): void {
  if (activeEngine) {
    activeEngine.destroy();
    activeEngine = null;
  }
  if (overlayHost) {
    overlayHost.remove();
    overlayHost = null;
  }
}

function openMiniPlayer(selectedText: string): void {
  closeMiniPlayer();
  removePill();

  const page = extractFromText(selectedText, document.title || 'Selected Snippet', location.href);
  let currentSpec: PlayableSpec = compileDeterministic(page, 'auto');
  let currentGenre: GameGenre = currentSpec.genre;

  overlayHost = document.createElement('div');
  overlayHost.id = HOST_ID;
  overlayHost.style.position = 'fixed';
  overlayHost.style.inset = '0';
  overlayHost.style.zIndex = '2147483647';
  document.documentElement.appendChild(overlayHost);

  const shadow = overlayHost.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    .backdrop {
      position: fixed; inset: 0; background: rgba(7, 10, 18, 0.8);
      backdrop-filter: blur(6px); display: flex; align-items: center;
      justify-content: center; padding: 12px;
      font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      color: #f8fafc;
      -webkit-tap-highlight-color: transparent;
    }
    .panel {
      width: min(860px, 100%); height: min(600px, 92dvh);
      background: #0f1524; border: 1px solid rgba(148,163,184,0.28);
      border-radius: 16px; display: flex; flex-direction: column; overflow: hidden;
      box-shadow: 0 24px 60px rgba(0,0,0,0.6);
    }
    .header {
      display: flex; align-items: center; justify-content: space-between;
      gap: 8px; padding: 10px 12px; background: #141c30;
      border-bottom: 1px solid rgba(148,163,184,0.18); flex-wrap: wrap;
    }
    .title { font-weight: 800; font-size: 14px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    select, button {
      background: #1d2740; color: #f8fafc; border: 1px solid rgba(148,163,184,0.25);
      border-radius: 8px; padding: 8px 11px; min-height: 38px; min-width: 38px;
      font-size: 12px; font-weight: 600; cursor: pointer;
      touch-action: manipulation;
    }
    .primary {
      background: linear-gradient(135deg, #38bdf8, #6366f1); color: #070b14;
      border-color: transparent; font-weight: 800;
    }
    .viewport {
      flex: 1; position: relative; background: #060911; overflow: hidden;
      touch-action: none;
    }
    .footer {
      padding: 8px 12px; font-size: 12px; color: #94a3b8; background: #0c111e;
      display: flex; justify-content: space-between; align-items: center; gap: 8px;
    }
    @media (max-width: 640px) {
      .backdrop { padding: 4px; }
      .panel { width: 100%; height: 95dvh; border-radius: 12px; }
      .header { padding: 8px 10px; }
      .controls { width: 100%; justify-content: space-between; }
      select, button { min-height: 42px; font-size: 13px; padding: 8px 10px; }
      .footer { font-size: 11px; padding: 6px 10px; }
    }
  `;

  const backdrop = document.createElement('div');
  backdrop.className = 'backdrop';

  const panel = document.createElement('div');
  panel.className = 'panel';

  const header = document.createElement('div');
  header.className = 'header';

  const titleEl = document.createElement('div');
  titleEl.className = 'title';
  titleEl.textContent = `✨ Play++ · ${currentSpec.title}`;

  const controls = document.createElement('div');
  controls.className = 'controls';

  const genreSelect = document.createElement('select');
  genreSelect.setAttribute('aria-label', 'Game genre');
  const genres: Array<[GameGenre, string]> = [
    ['platformer_2d', '2D Platformer'],
    ['rhythm_runner_2d', 'Geometry Dash'],
    ['lane_runner_3d', 'Lane Runner (2D Preview)'],
    ['dungeon_crawl_2d', 'Dungeon Crawl'],
    ['concept_blaster', 'Concept Blaster'],
    ['explorable_toy', 'Physics Toy'],
  ];
  for (const [val, label] of genres) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    if (val === currentGenre) opt.selected = true;
    genreSelect.appendChild(opt);
  }

  const scoreBadge = document.createElement('span');
  scoreBadge.style.fontSize = '12px';
  scoreBadge.style.fontWeight = '700';
  scoreBadge.textContent = 'Score: 0';

  const restartBtn = document.createElement('button');
  restartBtn.textContent = '↻ Restart';

  const handoffBtn = document.createElement('button');
  handoffBtn.className = 'primary';
  handoffBtn.textContent = 'Open in Play++ (playpp://)';

  const closeBtn = document.createElement('button');
  closeBtn.setAttribute('aria-label', 'Close Play++ mini-player');
  closeBtn.textContent = '✕';

  controls.append(scoreBadge, genreSelect, restartBtn, handoffBtn, closeBtn);
  header.append(titleEl, controls);

  const viewport = document.createElement('div');
  viewport.className = 'viewport';

  const footer = document.createElement('div');
  footer.className = 'footer';
  const hintSpan = document.createElement('span');
  hintSpan.textContent = currentSpec.controlsHint;
  footer.appendChild(hintSpan);

  panel.append(header, viewport, footer);
  backdrop.appendChild(panel);
  shadow.append(style, backdrop);

  const mountSpec = (spec: PlayableSpec) => {
    activeEngine?.destroy();
    titleEl.textContent = `✨ Play++ · ${spec.title}`;
    hintSpan.textContent = spec.controlsHint;
    scoreBadge.textContent = 'Score: 0';
    activeEngine = mount2DEngine(viewport, spec, {
      onScoreChange: (s) => {
        scoreBadge.textContent = `Score: ${s}`;
      },
      onTakeaway: (t) => {
        hintSpan.textContent = `💡 ${t}`;
      },
    });
  };

  mountSpec(currentSpec);

  genreSelect.addEventListener('change', () => {
    currentGenre = genreSelect.value as GameGenre;
    currentSpec = compileDeterministic(page, currentGenre);
    mountSpec(currentSpec);
  });

  restartBtn.addEventListener('click', () => {
    activeEngine?.restart();
  });

  handoffBtn.addEventListener('click', () => {
    void (async () => {
      handoffBtn.disabled = true;
      try {
        const playppUri = await buildPlayppHandoff(currentSpec);
        window.open(playppUri, '_self');
      } finally {
        handoffBtn.disabled = false;
      }
    })();
  });

  closeBtn.addEventListener('click', closeMiniPlayer);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeMiniPlayer();
  });
}

function showSelectionPill(): void {
  const sel = window.getSelection();
  const text = sel?.toString().trim() ?? '';
  if (text.length < 12 || !sel || sel.rangeCount === 0) {
    removePill();
    return;
  }

  lastSelectedText = text;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (!pillEl) {
    pillEl = document.createElement('button');
    pillEl.id = PILL_ID;
    pillEl.textContent = '✨ Play++';
    pillEl.style.position = 'fixed';
    pillEl.style.zIndex = '2147483646';
    pillEl.style.padding = '8px 14px';
    pillEl.style.minHeight = '40px';
    pillEl.style.borderRadius = '999px';
    pillEl.style.border = '1px solid rgba(56, 189, 248, 0.5)';
    pillEl.style.background = 'linear-gradient(135deg, #0f172a, #1e293b)';
    pillEl.style.color = '#38bdf8';
    pillEl.style.fontFamily = 'Inter, system-ui, sans-serif';
    pillEl.style.fontSize = '13px';
    pillEl.style.fontWeight = '700';
    pillEl.style.cursor = 'pointer';
    pillEl.style.touchAction = 'manipulation';
    pillEl.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.45)';
    pillEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    pillEl.addEventListener('touchstart', (e) => {
      e.stopPropagation();
    }, { passive: true });
    pillEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMiniPlayer(lastSelectedText);
    });
    document.documentElement.appendChild(pillEl);
  }

  const top = Math.max(8, Math.min(window.innerHeight - 52, rect.top - 46));
  const left = Math.min(window.innerWidth - 130, Math.max(8, rect.left));
  pillEl.style.top = `${top}px`;
  pillEl.style.left = `${left}px`;
}

function scheduleSelectionCheck(): void {
  if (selectionTimer !== null) {
    window.clearTimeout(selectionTimer);
  }
  selectionTimer = window.setTimeout(showSelectionPill, 60);
}

document.addEventListener('mouseup', scheduleSelectionCheck);
document.addEventListener('keyup', scheduleSelectionCheck);
document.addEventListener('pointerup', scheduleSelectionCheck);
document.addEventListener('touchend', scheduleSelectionCheck, { passive: true });
document.addEventListener('selectionchange', scheduleSelectionCheck);
