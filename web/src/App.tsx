import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  STARTER_CARTRIDGES,
  buildPlayppHandoff,
  buildShareLinks,
  compileWithLlm,
  decodeSpec,
  extractFromHtml,
  extractFromText,
  type EngineInstance,
  type GameGenre,
  type LlmConfig,
  type PlayableSpec,
} from '@make-it-playable/shared';
import { mountGameEngine } from '@make-it-playable/shared/engines';

const GENRE_LABELS: Record<GameGenre, string> = {
  platformer_2d: '2D Platformer',
  rhythm_runner_2d: 'Geometry Dash',
  lane_runner_3d: '3D Subway Runner',
  dungeon_crawl_2d: 'Dungeon Crawl',
  concept_blaster: 'Concept Blaster',
  explorable_toy: 'Physics Toy',
};

const SETTINGS_STORAGE_KEY = 'playpp:llm-settings';

function readHashData(): string | null {
  const hash = window.location.hash || '';
  if (hash.startsWith('#data=')) {
    return hash.slice(6);
  }
  const idx = hash.indexOf('data=');
  if (idx >= 0) {
    return hash.slice(idx + 5);
  }
  return null;
}

function loadSettings(): LlmConfig {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { provider: 'none', apiKey: '', model: 'gemini-2.5-flash', baseUrl: '' };
    const parsed = JSON.parse(raw) as Partial<LlmConfig>;
    return {
      provider:
        parsed.provider === 'gemini' || parsed.provider === 'openai' ? parsed.provider : 'none',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: typeof parsed.model === 'string' ? parsed.model : 'gemini-2.5-flash',
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
    };
  } catch {
    return { provider: 'none', apiKey: '', model: 'gemini-2.5-flash', baseUrl: '' };
  }
}

export default function App(): React.ReactElement {
  const [inputText, setInputText] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<GameGenre | 'auto'>('auto');
  const [isCompiling, setIsCompiling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [settings, setSettings] = useState<LlmConfig>(() => loadSettings());
  const [showSettings, setShowSettings] = useState(false);

  const [activeSpec, setActiveSpec] = useState<PlayableSpec | null>(() => {
    const data = readHashData();
    return data ? decodeSpec(data) : null;
  });
  const [score, setScore] = useState(0);
  const [hudStatus, setHudStatus] = useState('');
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [completionResult, setCompletionResult] = useState<{
    score: number;
    won: boolean;
    summary: string;
  } | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<EngineInstance | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  const launchSpec = useCallback((spec: PlayableSpec) => {
    setErrorMsg(null);
    setCompletionResult(null);
    setScore(0);
    setHudStatus('');
    setPaused(false);
    setActiveSpec(spec);
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const data = readHashData();
      if (data) {
        const decoded = decodeSpec(data);
        if (decoded) {
          launchSpec(decoded);
        }
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [launchSpec]);

  useEffect(() => {
    if (!activeSpec || !viewportRef.current) return;
    engineRef.current?.destroy();
    const instance = mountGameEngine(viewportRef.current, activeSpec, {
      muted,
      onScoreChange: (newScore, status) => {
        setScore(newScore);
        if (status !== undefined) setHudStatus(status);
      },
      onTakeaway: showToast,
      onComplete: (result) => setCompletionResult(result),
    });
    engineRef.current = instance;
    return () => {
      instance.destroy();
      engineRef.current = null;
    };
  }, [activeSpec, showToast]);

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

  const handleCompile = async () => {
    const raw = inputText.trim();
    if (!raw) {
      setErrorMsg('Please paste a URL, HTML snippet, or article text first.');
      return;
    }
    setErrorMsg(null);
    setIsCompiling(true);
    try {
      let page;
      if (/^https?:\/\//i.test(raw)) {
        try {
          const res = await fetch(`/api/fetch?url=${encodeURIComponent(raw)}`);
          const contentType = res.headers.get('content-type') ?? '';
          if (!res.ok || !contentType.includes('application/json')) {
            throw new Error(
              'Direct URL fetching is blocked by browser CORS in static web builds. Paste the article text/HTML directly below, or use the PC Desktop App / Chrome Extension.',
            );
          }
          const payload = (await res.json()) as {
            ok: boolean;
            html?: string;
            finalUrl?: string;
            error?: string;
          };
          if (!payload.ok || !payload.html) {
            throw new Error(payload.error ?? 'Failed to fetch URL via local dev proxy.');
          }
          page = extractFromHtml(payload.html, payload.finalUrl ?? raw);
        } catch (err) {
          throw new Error(
            err instanceof Error
              ? err.message
              : 'Browser CORS prevents fetching external URLs directly. Paste text/HTML or use the Desktop app.',
          );
        }
      } else if (raw.includes('<') && raw.includes('</')) {
        page = extractFromHtml(raw, 'https://pasted.web/article');
      } else {
        page = extractFromText(raw, undefined, 'https://pasted.web/snippet');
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

      const spec = await compileWithLlm(page, selectedGenre, effectiveLlm);
      launchSpec(spec);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCompiling(false);
    }
  };

  const copyLink = async (kind: 'web' | 'playpp') => {
    if (!activeSpec) return;
    const val =
      kind === 'web'
        ? buildShareLinks(activeSpec, window.location.origin).webUrl
        : await buildPlayppHandoff(activeSpec);
    try {
      await navigator.clipboard.writeText(val);
      showToast(`Copied ${kind === 'web' ? '/play#data=...' : 'playpp://'} link!`);
    } catch {
      showToast(val);
    }
  };

  return (
    <div className="web-shell">
      <header className="topbar">
        <div className="brand">
          <span>Play++</span>
          <span className="brand-pill">Web Studio</span>
        </div>
        <button className="btn" onClick={() => setShowSettings(true)}>
          ⚙ Settings ({settings.provider === 'none' ? 'Offline' : settings.provider.toUpperCase()})
        </button>
      </header>

      <main className="studio-main">
        <section className="panel">
          <h1 style={{ margin: 0, fontSize: 22 }}>Turn Any Text, HTML, or URL Into a Game</h1>
          <textarea
            className="studio-textarea"
            aria-label="Source URL, HTML, or text"
            placeholder="Paste article text, HTML, or an https:// URL (local dev proxy supported; static builds use direct text/HTML paste)..."
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
          />
          <div className="controls-row">
            <select
              className="select-input"
              aria-label="Target Genre"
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
              onClick={() => void handleCompile()}
            >
              {isCompiling ? 'Compiling...' : 'Compile & Play'}
            </button>
          </div>
          {errorMsg && <div className="error-box">{errorMsg}</div>}
        </section>

        <section>
          <h2 style={{ margin: '0 0 12px', fontSize: 18 }}>6 Starter Cartridges</h2>
          <div className="starters-grid">
            {STARTER_CARTRIDGES.map((spec) => (
              <article key={spec.id} className="starter-card">
                <span className="badge">{GENRE_LABELS[spec.genre]}</span>
                <h3 style={{ margin: 0, fontSize: 16 }}>{spec.title}</h3>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)', flex: 1 }}>
                  {spec.subtitle}
                </p>
                <button className="btn btn-primary" onClick={() => launchSpec(spec)}>
                  ▶ Play Cartridge
                </button>
              </article>
            ))}
          </div>
        </section>
      </main>

      {activeSpec && (
        <div className="stage-overlay">
          <div className="stage-hud">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <button
                className="btn"
                onClick={() => {
                  engineRef.current?.destroy();
                  engineRef.current = null;
                  setActiveSpec(null);
                }}
              >
                ← Studio
              </button>
              <div>
                <div style={{ fontWeight: 800, fontSize: 15 }}>{activeSpec.title}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {GENRE_LABELS[activeSpec.genre]} · {activeSpec.controlsHint}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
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
                {muted ? '🔇' : '🔊'}
              </button>
              <button className="btn" onClick={() => void copyLink('web')}>
                Copy /play Link
              </button>
              <button className="btn" onClick={() => void copyLink('playpp')}>
                Open in PC (playpp://)
              </button>
            </div>
          </div>

          <div className="stage-viewport-wrap">
            <div ref={viewportRef} className="stage-viewport" />
            {toast && <div className="toast-pill">💡 {toast}</div>}
            {(paused || completionResult) && (
              <div className="modal-backdrop">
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
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                    {activeSpec.takeaways.slice(0, 4).map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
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
                      Back to Studio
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
            <h2 style={{ margin: 0 }}>LLM Compiler Settings</h2>
            <select
              className="select-input"
              value={settings.provider}
              onChange={(e) =>
                setSettings((s) => ({ ...s, provider: e.target.value as LlmConfig['provider'] }))
              }
            >
              <option value="none">Offline Deterministic (No API Key)</option>
              <option value="gemini">Google Gemini REST API</option>
              <option value="openai">OpenAI-Compatible Endpoint</option>
            </select>
            {settings.provider !== 'none' && (
              <>
                <input
                  type="password"
                  className="text-input"
                  placeholder="API Key"
                  value={settings.apiKey}
                  onChange={(e) => setSettings((s) => ({ ...s, apiKey: e.target.value }))}
                />
                <input
                  className="text-input"
                  placeholder="Model (e.g. gemini-2.5-flash)"
                  value={settings.model ?? ''}
                  onChange={(e) => setSettings((s) => ({ ...s, model: e.target.value }))}
                />
              </>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" onClick={() => setShowSettings(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
                  setShowSettings(false);
                }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
