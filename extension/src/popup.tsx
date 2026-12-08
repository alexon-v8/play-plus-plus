import React, { useState } from 'react';
import ReactDOM from 'react-dom/client';
import {
  buildPlayppHandoff,
  buildShareLinks,
  compileDeterministic,
  extractFromHtml,
  type GameGenre,
} from '@make-it-playable/shared';

function Popup(): React.ReactElement {
  const [genre, setGenre] = useState<GameGenre | 'auto'>('auto');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shareLinks, setShareLinks] = useState<{ playppUri: string; webUrl: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const turnTabIntoGame = async () => {
    setError(null);
    setStatus(null);
    setBusy(true);
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        throw new Error('No active browser tab found.');
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({
          html: document.documentElement.outerHTML,
          url: window.location.href,
        }),
      });

      const payload = results[0]?.result as { html: string; url: string } | undefined;
      if (!payload?.html) {
        throw new Error('Could not read DOM from this page.');
      }

      const page = extractFromHtml(payload.html, payload.url);
      const spec = compileDeterministic(page, genre);
      const [playppUri, { webUrl }] = await Promise.all([
        buildPlayppHandoff(spec),
        Promise.resolve(buildShareLinks(spec)),
      ]);
      setShareLinks({ playppUri, webUrl });
      setStatus(`Compiled "${spec.title}" (${spec.genre}) — launching Play++ Desktop...`);

      await chrome.tabs.create({ url: playppUri });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        width: '100%',
        boxSizing: 'border-box',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <strong style={{ fontSize: 16, letterSpacing: '-0.01em' }}>✨ Play++</strong>
        <span
          style={{
            fontSize: 10,
            padding: '3px 8px',
            borderRadius: 999,
            background: '#1e293b',
            color: '#38bdf8',
            fontWeight: 700,
          }}
        >
          MV3
        </span>
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: '#94a3b8' }}>
        Target Game Genre
        <select
          value={genre}
          onChange={(e) => setGenre(e.target.value as GameGenre | 'auto')}
          style={{
            background: '#121827',
            color: '#f8fafc',
            border: '1px solid rgba(148,163,184,0.25)',
            borderRadius: 10,
            padding: '10px 12px',
            minHeight: 44,
            fontSize: 14,
            touchAction: 'manipulation',
          }}
        >
          <option value="auto">Auto-Pick Genre</option>
          <option value="platformer_2d">2D Platformer</option>
          <option value="rhythm_runner_2d">Geometry Dash</option>
          <option value="lane_runner_3d">3D Subway Runner</option>
          <option value="dungeon_crawl_2d">Dungeon Crawl</option>
          <option value="concept_blaster">Concept Blaster</option>
          <option value="explorable_toy">Physics Toy</option>
        </select>
      </label>

      <button
        disabled={busy}
        onClick={() => void turnTabIntoGame()}
        style={{
          background: 'linear-gradient(135deg, #38bdf8, #6366f1)',
          color: '#070b14',
          border: 'none',
          borderRadius: 10,
          padding: '12px 16px',
          minHeight: 46,
          fontWeight: 800,
          fontSize: 14,
          cursor: 'pointer',
          touchAction: 'manipulation',
        }}
      >
        {busy ? 'Extracting & Compiling...' : 'Turn Current Tab Into a Game'}
      </button>

      {status && (
        <div style={{ fontSize: 12, color: '#34d399', lineHeight: 1.4 }}>{status}</div>
      )}
      {error && (
        <div style={{ fontSize: 12, color: '#fda4af', lineHeight: 1.4 }}>{error}</div>
      )}
      {shareLinks && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            onClick={() => void navigator.clipboard.writeText(shareLinks.playppUri)}
            style={{
              flex: 1,
              minWidth: 120,
              minHeight: 40,
              background: '#1e293b',
              color: '#f8fafc',
              border: '1px solid rgba(148,163,184,0.25)',
              borderRadius: 8,
              padding: '8px 10px',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              touchAction: 'manipulation',
            }}
          >
            Copy playpp://
          </button>
          <button
            onClick={() => void navigator.clipboard.writeText(shareLinks.webUrl)}
            style={{
              flex: 1,
              minWidth: 120,
              minHeight: 40,
              background: '#1e293b',
              color: '#f8fafc',
              border: '1px solid rgba(148,163,184,0.25)',
              borderRadius: 8,
              padding: '8px 10px',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              touchAction: 'manipulation',
            }}
          >
            Copy Web Link
          </button>
        </div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<Popup />);
