<p align="center">
  <img src="desktop/build/icon.png" alt="Play++ Logo" width="110" />
</p>

<h1 align="center">Play++</h1>

<p align="center">
  <strong>Turn any URL, HTML page, code snippet, or highlighted text into an instant, playable 2D/3D mini-game or interactive simulation.</strong>
</p>

<p align="center">
  Desktop Launcher (Windows/Electron) · Web Studio & Player · Chrome Extension (MV3 + Mobile Chrome) · Android App (Capacitor + Gradle)
</p>

---

## Overview

**Play++** is a TypeScript monorepo that extracts structure, headings, code/text lines, numbers, links, and metadata from any webpage or snippet and compiles it into a strictly typed `PlayableSpec` across **6 deterministic 60fps engines**, complete with procedural WebAudio SFX and a fast-paced electric-guitar, bass, and drum band-instrumental soundtrack.

### 6 Playable Modes

1. **2D Platformer (`platformer_2d`)** — Tiered section platforms, fact coins with floating pop-ups, patrolling hazards, coyote time, variable jump, and `Shift` dash.
2. **Geometry Dash (`rhythm_runner_2d`)** — Beat-synced auto-runner with tiles, spikes, portals, bounce pads, yellow rings, coins, flight ship mode, and parallax quote banners.
3. **3D Lane Runner (`lane_runner_3d`)** — End-based Three.js 3-lane spacecraft runner with a 100% Black-Hole Escape Portal finish gate, glowing rails, starfield, speed lines, and `og:image`/procedural billboards.
4. **Dungeon Crawl (`dungeon_crawl_2d`)** — Interconnected section rooms, Insight Keys, link-locked doors, guardians, and a final Thesis Boss chamber.
5. **Concept Blaster (`concept_blaster`)** — Arcade shooter separating verified facts from myths/false claims with combo multipliers.
6. **Physics Toy (`explorable_toy`)** — Interactive SVG/2D physics sandbox powered by a zero-`eval` safe math parser (`mathParser.ts`), live sliders, presets, and reactive *Aha!* takeaways.

### 6 Pre-Loaded Starter Cartridges

- **Escape the Event Horizon** (`lane_runner_3d`)
- **Beat the Tax Bracket** (`platformer_2d`)
- **Syntax Spike Symphony** (`rhythm_runner_2d`)
- **The Wikipedia Labyrinth** (`dungeon_crawl_2d`)
- **Clickbait Defender** (`concept_blaster`)
- **Orbital Slingshot Lab** (`explorable_toy`)

---

## Monorepo Structure

```text
make-it-playable/
├── shared/       # PlayableSpec DSL, extractor, every-line compiler, playpp:// codec,
│                 # WebAudio band synth, juice, mathParser, 6 engines & starter cartridges
├── desktop/      # Electron + React + Vite PC Launcher (playpp:// protocol, zero-CORS fetch,
│                 # local userData/library.json persistence, 127.0.0.1:47832 handoff, Windows build)
├── web/          # Browser Studio & standalone /play#data=... player
├── extension/    # Chrome Extension (MV3) with floating pill, Shadow DOM mini-player & mobile support
├── mobile/       # Capacitor + Gradle Android project (com.playpp.arcade, playpp:// deep links)
└── tests/        # Shared core smoke tests & E2E verification suite
```

---

## Getting Started

### Prerequisites

- **Node.js** 20+ and **npm** 10+
- *(Optional, for Android APK)* **Java 21** + **Android SDK** (`ANDROID_HOME`)

### Install Dependencies

```bash
npm install
```

### Run Typecheck & Smoke Tests

```bash
npm run typecheck
npm run test:shared
```

### Run in Development

- **Web Studio & `/play#data=...` Player** (includes `/api/fetch` dev proxy):
  ```bash
  npm run dev:web
  ```
- **PC Desktop Launcher (Electron)**:
  ```bash
  npm run dev:desktop
  ```

---

## Production Builds

### Web Studio
```bash
npm run build:web
# Outputs to web/dist/
```

### Chrome Extension (MV3)
```bash
npm run build:extension
# Outputs to extension/dist/ (load unpacked in chrome://extensions)
```
- `content.js` uses `@make-it-playable/shared/engines-2d` (zero `three.js` bundled) and renders an isolated Shadow DOM mini-player with touch support for desktop & mobile Chrome.
- Includes one-click **`playpp://`** handoff to the PC or Android app (with automatic `http://127.0.0.1:47832/handoff` fallback when compressed payloads exceed 8 KB).

### Windows Desktop App
```bash
npm run build:desktop
npm run pack:win -w desktop
# Outputs Play++.exe and Play++ Setup 0.1.0.exe to desktop/release/
```

### Android App (`.apk`)
```bash
npm run build:web
cd mobile
npx cap sync android
cd android
./gradlew assembleDebug
# Outputs mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

---

## Deep Linking (`playpp://`)

- **Inline Compressed Cartridge (`<= 8 KB`)**: `playpp://open?data=<lz-string>`
- **Localhost Handoff (`> 8 KB`)**: `POST http://127.0.0.1:47832/handoff` -> `playpp://open?localId=<id>`
- **Web Share Link**: `/play#data=<lz-string>`

---

## Optional LLM Enrichment

Play++ works **100% offline** out of the box using deterministic every-line compilation. To enrich dialogue, obstacle labels, myth-vs-fact cards, or formulas, open **Settings** in the Desktop or Web app to configure:
- **Google Gemini REST API** (or set `VITE_GEMINI_API_KEY`)
- **OpenAI-compatible endpoint**
