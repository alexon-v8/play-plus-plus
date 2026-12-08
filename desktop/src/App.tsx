import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  STARTER_CARTRIDGES,
  buildShareLinks,
  compileWithLlm,
  decodeSpec,
  encodeSpec,
  extractFromHtml,
  extractFromText,
  type EngineInstance,
  type GameGenre,
  type LlmConfig,
  type PlayableSpec,
} from '@make-it-playable/shared';
import { mountGameEngine } from '@make-it-playable/shared/engines';
import type { ArcadeApi } from '../electron/preload';
import type { StoredLibraryEntry } from '../electron/library';

declare global {
  interface Window {
    arcadeApi?: ArcadeApi;
  }
}

const GENRE_LABELS: Record<GameGenre, string> = {
  platformer_2d: '2D Platformer',
  rhythm_runner_2d: 'Geometry Dash',
  lane_runner_3d: '3D Subway Runner',
  dungeon_crawl_2d: 'Dungeon Crawl',
  concept_blaster: 'Concept Blaster',
  explorable_toy: 'Physics Toy',
};

function formatTimeAgo(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function extractEncodedDataFromUri(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('playpp://')) {
    try {
      const u = new URL(trimmed);
      return u.searchParams.get('data');
    } catch {
      return null;
    }
  }
  const hashIdx = trimmed.indexOf('#data=');
  if (hashIdx >= 0) {
    return trimmed.slice(hashIdx + 6);
  }
  return null;
}

function extractLocalIdFromUri(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('playpp://')) return null;
  try {
    const u = new URL(trimmed);
    const localId = u.searchParams.get('localId');
    return localId && localId.trim().length > 0 ? localId.trim() : null;
  } catch {
    return null;
  }
}

function extractUrlParamFromPlayppUri(raw: string): string | null {
  if (!raw.startsWith('playpp://')) return null;
  try {
    const u = new URL(raw);
    return u.searchParams.get('url');
  } catch {
    return null;
  }
}

async function fetchHandoffSpec(localId: string): Promise<PlayableSpec | null> {
  try {
    const res = await fetch(`http://127.0.0.1:47832/handoff/${encodeURIComponent(localId)}`);
    if (!res.ok) return null;
    const spec = (await res.json()) as PlayableSpec;
    if (spec && typeof spec === 'object' && spec.version === 1 && typeof spec.title === 'string') {
      return spec;
    }
    return null;
  } catch {
    return null;
  }
}

export default function App(): React.ReactElement {
  const [library, setLibrary] = useState<StoredLibraryEntry[]>([]);
  const [settings, setSettings] = useState<LlmConfig>({
    provider: 'none',
    apiKey: '',
    model: 'gemini-2.5-flash',
    baseUrl: '',
  });
  const [inputValue, setInputValue] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<GameGenre | 'auto'>('auto');
  const [filterGenre, setFilterGenre] = useState<'all' | 'pinned' | GameGenre>('all');
  const [isCompiling, setIsCompiling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const [activeSpec, setActiveSpec] = useState<PlayableSpec | null>(null);
  const [score, setScore] = useState(0);
  const [hudStatus, setHudStatus] = useState('');
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [takeawayToast, setTakeawayToast] = useState<string | null>(null);
  const [completionResult, setCompletionResult] = useState<{
    score: number;
    won: boolean;
    summary: string;
  } | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<EngineInstance | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setTakeawayToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setTakeawayToast(null), 3200);
  }, []);

  const launchSpec = useCallback(async (spec: PlayableSpec, saveToDisk = true) => {
    setErrorMsg(null);
    setCompletionResult(null);
    setScore(0);
    setHudStatus('');
    setPaused(false);
    setActiveSpec(spec);

    if (saveToDisk && window.arcadeApi) {
      const entry: StoredLibraryEntry = {
        id: spec.id,
        title: spec.title,
        sourceUrl: spec.sourceUrl,
        domain: spec.domain,
        ogImage: spec.ogImage,
        genre: spec.genre,
        compressedData: encodeSpec(spec),
        highScore: 0,
        completionPct: 0,
        lastPlayedAt: Date.now(),
        isPinned: false,
      };
      const updated = await window.arcadeApi.saveEntry(entry);
      setLibrary(updated);
    }
  }, []);

  const compileAndLaunch = useCallback(
    async (rawInput: string, genreOverride?: GameGenre | 'auto') => {
      const text = rawInput.trim();
      if (!text) return;
      setErrorMsg(null);
      setStatusMsg(null);

      // Check for localId handoff or encoded playpp:// or /play#data=... link first
      const localId = extractLocalIdFromUri(text);
      if (localId) {
        const handoffSpec = await fetchHandoffSpec(localId);
        if (handoffSpec) {
          await launchSpec(handoffSpec, true);
          return;
        }
      }

      const encoded = extractEncodedDataFromUri(text);
      if (encoded) {
        const decoded = decodeSpec(encoded);
        if (decoded) {
          await launchSpec(decoded, true);
          return;
        }
      }

      const playppTargetUrl = extractUrlParamFromPlayppUri(text);
      const target = playppTargetUrl ?? text;
      const genre = genreOverride ?? selectedGenre;

      setIsCompiling(true);
      try {
        let page;
        if (/^https?:\/\//i.test(target)) {
          if (window.arcadeApi) {
            const res = await window.arcadeApi.fetchUrl(target);
            if (!res.ok || !res.html) {
              throw new Error(res.error ?? 'Failed to fetch URL');
            }
            page = extractFromHtml(res.html, res.finalUrl ?? target);
          } else {
            throw new Error('URL fetching requires the Electron desktop main process.');
          }
        } else if (target.includes('<') && target.includes('</')) {
          page = extractFromHtml(target, 'https://pasted.local/article');
        } else {
          page = extractFromText(target, undefined, 'https://pasted.local/snippet');
        }

        const effectiveLlm: LlmConfig =
          settings.provider !== 'none'
            ? settings
            : import.meta.env.VITE_GEMINI_API_KEY
              ? {
                  provider: 'gemini',
                  apiKey: String(import.meta.env.VITE_GEMINI_API_KEY),
                  model: settings.model || 'gemini-2.5-flash',
                }
              : settings;

        const spec = await compileWithLlm(page, genre, effectiveLlm);
        await launchSpec(spec, true);
        setInputValue('');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setIsCompiling(false);
      }
    },
    [launchSpec, selectedGenre, settings],
  );

  const handleDeepLink = useCallback(
    async (uri: string) => {
      const localId = extractLocalIdFromUri(uri);
      if (localId) {
        const handoffSpec = await fetchHandoffSpec(localId);
        if (handoffSpec) {
          await launchSpec(handoffSpec, true);
          return;
        }
        setErrorMsg('Handoff spec expired or not found on local server.');
        return;
      }
      const encoded = extractEncodedDataFromUri(uri);
      if (encoded) {
        const spec = decodeSpec(encoded);
        if (spec) {
          await launchSpec(spec, true);
          return;
        }
      }
      const targetUrl = extractUrlParamFromPlayppUri(uri);
      if (targetUrl) {
        await compileAndLaunch(targetUrl);
      }
    },
    [compileAndLaunch, launchSpec],
  );

  useEffect(() => {
    let cleanupDeepLink: (() => void) | undefined;

    const init = async () => {
      if (window.arcadeApi) {
        const [lib, cfg] = await Promise.all([
          window.arcadeApi.getLibrary(),
          window.arcadeApi.getSettings(),
        ]);
        setLibrary(lib);
        setSettings(cfg);
        cleanupDeepLink = window.arcadeApi.onDeepLink((uri) => {
          void handleDeepLink(uri);
        });
        window.arcadeApi.notifyRendererReady();
        const pending = await window.arcadeApi.getPendingDeepLink();
        if (pending) {
          void handleDeepLink(pending);
        }
      } else {
        // Fallback when previewing renderer outside Electron
        setLibrary(
          STARTER_CARTRIDGES.map((spec, idx) => ({
            id: spec.id,
            title: spec.title,
            sourceUrl: spec.sourceUrl,
            domain: spec.domain,
            ogImage: spec.ogImage,
            genre: spec.genre,
            compressedData: encodeSpec(spec),
            highScore: 0,
            completionPct: 0,
            lastPlayedAt: Date.now() - idx * 60_000,
            isPinned: idx === 0,
          })),
        );
      }
    };

    void init();
    return () => {
      cleanupDeepLink?.();
    };
  }, [handleDeepLink]);

  // Global Ctrl+V paste on dashboard
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (activeSpec || showSettings) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const pasted = e.clipboardData?.getData('text/plain')?.trim();
      if (pasted) {
        e.preventDefault();
        setInputValue(pasted);
        void compileAndLaunch(pasted);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [activeSpec, showSettings, compileAndLaunch]);

  // Mount active game engine
  useEffect(() => {
    if (!activeSpec || !viewportRef.current) return;
    engineRef.current?.destroy();
    const instance = mountGameEngine(viewportRef.current, activeSpec, {
      muted,
      onScoreChange: (newScore, status) => {
        setScore(newScore);
        if (status !== undefined) setHudStatus(status);
      },
      onTakeaway: (text) => {
        showToast(text);
      },
      onComplete: (result) => {
        setCompletionResult(result);
        if (window.arcadeApi) {
          void window.arcadeApi
            .updateScore(activeSpec.id, result.score, result.won ? 100 : 60)
            .then(setLibrary);
        }
      },
    });
    engineRef.current = instance;

    return () => {
      instance.destroy();
      engineRef.current = null;
    };
  }, [activeSpec, showToast]); // intentionally not re-mounting on mute toggle alone

  // Stage keyboard shortcuts: R to restart, P/Escape to pause/exit
  useEffect(() => {
    if (!activeSpec) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'KeyR') {
        setCompletionResult(null);
        setPaused(false);
        engineRef.current?.restart();
      } else if (e.code === 'KeyP' || e.code === 'Escape') {
        e.preventDefault();
        setPaused((prev) => {
          const next = !prev;
          if (next) engineRef.current?.pause();
          else engineRef.current?.resume();
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSpec]);

  const heroEntry = library[0] ?? null;

  const filteredEntries = useMemo(() => {
    if (filterGenre === 'all') return library;
    if (filterGenre === 'pinned') return library.filter((e) => e.isPinned);
    return library.filter((e) => e.genre === filterGenre);
  }, [library, filterGenre]);

  const playStoredEntry = (entry: StoredLibraryEntry) => {
    const spec = decodeSpec(entry.compressedData);
    if (spec) {
      void launchSpec(spec, true);
    } else {
      setErrorMsg('Failed to decode stored cartridge.');
    }
  };

  const copyShareLink = async (kind: 'playpp' | 'web') => {
    if (!activeSpec) return;
    const links = buildShareLinks(activeSpec);
    const value = kind === 'playpp' ? links.playppUri : links.webUrl;
    if (window.arcadeApi) {
      await window.arcadeApi.copyText(value);
    } else {
      await navigator.clipboard.writeText(value);
    }
    showToast(`Copied ${kind === 'playpp' ? 'playpp://' : 'Web'} share link!`);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>Play++</span>
          <span className="brand-badge">PC Arcade</span>
        </div>
        <div className="topbar-actions">
          <button className="btn" onClick={() => setShowSettings(true)}>
            ⚙ Settings ({settings.provider === 'none' ? 'Offline' : settings.provider.toUpperCase()})
          </button>
        </div>
      </header>

      <main className="dashboard-main">
        <section className="quick-create">
          <div className="quick-create-row">
            <input
              className="quick-input"
              placeholder="Paste any https:// URL, playpp:// link, or article text..."
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void compileAndLaunch(inputValue);
              }}
            />
            <select
              className="quick-select"
              value={selectedGenre}
              onChange={(e) => setSelectedGenre(e.target.value as GameGenre | 'auto')}
            >
              <option value="auto">Auto-Pick Genre</option>
              {Object.entries(GENRE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <button
              className="btn btn-primary"
              disabled={isCompiling}
              onClick={() => void compileAndLaunch(inputValue)}
            >
              {isCompiling ? 'Compiling...' : 'Compile & Play'}
            </button>
          </div>
          <div className="quick-hint">
            <span>Tip: Press Ctrl+V anywhere on the dashboard to instant-compile a copied URL or playpp:// link.</span>
            <span>{library.length} / 50 cartridges saved locally</span>
          </div>
          {errorMsg && <div className="error-banner">{errorMsg}</div>}
          {statusMsg && <div className="status-banner">{statusMsg}</div>}
        </section>

        {heroEntry && (
          <section className="hero-banner">
            <div className="hero-meta">
              <span className="hero-kicker">Continue Playing</span>
              <h1 className="hero-title">{heroEntry.title}</h1>
              <p className="hero-sub">
                {heroEntry.domain ?? 'local cartridge'} · Played {formatTimeAgo(heroEntry.lastPlayedAt)}
              </p>
              <div className="hero-stats">
                <span className="badge">{GENRE_LABELS[heroEntry.genre]}</span>
                <span className="badge">Best Score: {heroEntry.highScore}</span>
                <span className="badge">Progress: {heroEntry.completionPct}%</span>
              </div>
              <div style={{ marginTop: 6 }}>
                <button className="btn btn-primary" onClick={() => playStoredEntry(heroEntry)}>
                  ▶ PLAY NOW
                </button>
              </div>
            </div>
            <div className="hero-cover">
              {heroEntry.ogImage ? (
                <img src={heroEntry.ogImage} alt={heroEntry.title} />
              ) : (
                <span style={{ color: 'var(--muted)', fontWeight: 700, fontSize: 14 }}>
                  {GENRE_LABELS[heroEntry.genre]}
                </span>
              )}
            </div>
          </section>
        )}

        <section className="filter-bar">
          <div className="filter-pills">
            <button
              className={`pill ${filterGenre === 'all' ? 'active' : ''}`}
              onClick={() => setFilterGenre('all')}
            >
              All ({library.length})
            </button>
            <button
              className={`pill ${filterGenre === 'pinned' ? 'active' : ''}`}
              onClick={() => setFilterGenre('pinned')}
            >
              ★ Pinned
            </button>
            {(Object.keys(GENRE_LABELS) as GameGenre[]).map((g) => (
              <button
                key={g}
                className={`pill ${filterGenre === g ? 'active' : ''}`}
                onClick={() => setFilterGenre(g)}
              >
                {GENRE_LABELS[g]}
              </button>
            ))}
          </div>
        </section>

        <section className="cards-grid">
          {filteredEntries.map((entry) => (
            <article key={entry.id} className="card">
              <div className="card-art">
                {entry.ogImage && <img src={entry.ogImage} alt={entry.title} />}
                <div className="card-art-overlay">
                  <span className="badge">{GENRE_LABELS[entry.genre]}</span>
                  {entry.isPinned && <span className="badge">★ Pinned</span>}
                </div>
              </div>
              <div className="card-body">
                <h3 className="card-title">{entry.title}</h3>
                <div className="card-meta">
                  <span>{entry.domain ?? 'local'}</span>
                  <span>{formatTimeAgo(entry.lastPlayedAt)}</span>
                </div>
                <div className="card-meta">
                  <span>High Score: {entry.highScore}</span>
                  <span>{entry.completionPct}%</span>
                </div>
                <div className="card-actions">
                  <button
                    className="btn btn-primary"
                    style={{ flex: 1, justifyContent: 'center' }}
                    onClick={() => playStoredEntry(entry)}
                  >
                    Play
                  </button>
                  <button
                    className="btn"
                    title="Pin cartridge"
                    onClick={() => {
                      if (window.arcadeApi) {
                        void window.arcadeApi.togglePin(entry.id).then(setLibrary);
                      }
                    }}
                  >
                    {entry.isPinned ? '★' : '☆'}
                  </button>
                  <button
                    className="btn btn-danger"
                    title="Delete cartridge"
                    onClick={() => {
                      if (window.arcadeApi) {
                        void window.arcadeApi.deleteEntry(entry.id).then(setLibrary);
                      } else {
                        setLibrary((prev) => prev.filter((item) => item.id !== entry.id));
                      }
                    }}
                  >
                    ✕
                  </button>
                </div>
              </div>
            </article>
          ))}
        </section>
      </main>

      {activeSpec && (
        <div className="stage-overlay">
          <div className="stage-hud">
            <div className="stage-hud-left">
              <button
                className="btn"
                onClick={() => {
                  engineRef.current?.destroy();
                  engineRef.current = null;
                  setActiveSpec(null);
                }}
              >
                ← Dashboard
              </button>
              <div>
                <div style={{ fontWeight: 800, fontSize: 15 }}>{activeSpec.title}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {GENRE_LABELS[activeSpec.genre]} · {activeSpec.controlsHint}
                </div>
              </div>
            </div>
            <div className="stage-hud-right">
              <span className="badge">Score: {score}</span>
              {hudStatus && <span className="badge">{hudStatus}</span>}
              <button
                className="btn"
                onClick={() => {
                  setCompletionResult(null);
                  setPaused(false);
                  engineRef.current?.restart();
                }}
              >
                ↻ Restart (R)
              </button>
              <button className="btn" onClick={() => setMuted((m) => !m)}>
                {muted ? '🔇 Muted' : '🔊 Sound'}
              </button>
              <button className="btn" onClick={() => void copyShareLink('playpp')}>
                Copy playpp://
              </button>
              <button className="btn" onClick={() => void copyShareLink('web')}>
                Copy Web Link
              </button>
            </div>
          </div>

          <div className="stage-viewport-wrap">
            <div ref={viewportRef} className="stage-viewport" />
            {takeawayToast && <div className="takeaway-toast">💡 {takeawayToast}</div>}

            {(paused || completionResult) && (
              <div className="stage-modal">
                <div className="modal-card">
                  <h2 style={{ margin: 0 }}>
                    {completionResult
                      ? completionResult.won
                        ? 'Level Cleared — Key Takeaways'
                        : 'Run Complete'
                      : 'Paused'}
                  </h2>
                  {completionResult && (
                    <p style={{ margin: 0, color: 'var(--muted)' }}>
                      {completionResult.summary} (Score: {completionResult.score})
                    </p>
                  )}
                  <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text)', fontSize: 13 }}>
                    {activeSpec.takeaways.slice(0, 4).map((t, i) => (
                      <li key={i} style={{ marginBottom: 4 }}>
                        {t}
                      </li>
                    ))}
                  </ul>
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                    {paused && !completionResult && (
                      <button
                        className="btn btn-primary"
                        onClick={() => {
                          setPaused(false);
                          engineRef.current?.resume();
                        }}
                      >
                        Resume
                      </button>
                    )}
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        setCompletionResult(null);
                        setPaused(false);
                        engineRef.current?.restart();
                      }}
                    >
                      Play Again
                    </button>
                    <button
                      className="btn"
                      onClick={() => {
                        engineRef.current?.destroy();
                        engineRef.current = null;
                        setActiveSpec(null);
                      }}
                    >
                      Back to Dashboard
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showSettings && (
        <div className="modal-backdrop" onClick={() => setShowSettings(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ margin: 0 }}>Compiler & LLM Settings</h2>
            <label className="field-label">
              Provider
              <select
                className="quick-select"
                value={settings.provider}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    provider: e.target.value as LlmConfig['provider'],
                  }))
                }
              >
                <option value="none">Offline Deterministic (No API Key)</option>
                <option value="gemini">Google Gemini REST API</option>
                <option value="openai">OpenAI-Compatible Endpoint</option>
              </select>
            </label>
            {settings.provider !== 'none' && (
              <>
                <label className="field-label">
                  API Key
                  <input
                    type="password"
                    className="quick-input"
                    value={settings.apiKey}
                    onChange={(e) => setSettings((s) => ({ ...s, apiKey: e.target.value }))}
                    placeholder="Enter API key (stored locally in userData)"
                  />
                </label>
                <label className="field-label">
                  Model
                  <input
                    className="quick-input"
                    value={settings.model ?? ''}
                    onChange={(e) => setSettings((s) => ({ ...s, model: e.target.value }))}
                    placeholder="gemini-2.5-flash or gpt-4o-mini"
                  />
                </label>
                {settings.provider === 'openai' && (
                  <label className="field-label">
                    Base URL
                    <input
                      className="quick-input"
                      value={settings.baseUrl ?? ''}
                      onChange={(e) => setSettings((s) => ({ ...s, baseUrl: e.target.value }))}
                      placeholder="https://api.openai.com/v1"
                    />
                  </label>
                )}
              </>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button className="btn" onClick={() => setShowSettings(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  if (window.arcadeApi) {
                    const saved = await window.arcadeApi.saveSettings(settings);
                    setSettings(saved);
                  }
                  setStatusMsg('Settings saved.');
                  setShowSettings(false);
                }}
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
