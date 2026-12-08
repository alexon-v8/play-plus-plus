import { SoundEngine } from '../audio';
import { GD_ASSETS } from '../assets/gd/gdAssets';
import type { PlayableSpec } from '../types';
import { JuiceManager } from './juice';
import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  aabbOverlap,
  attachKeyboardInput,
  clamp,
  createHiDpiCanvas,
  createRafLoop,
  createTouchControls,
  drawRoundedRect,
  pickAt,
  type EngineInstance,
  type EngineOptions,
  type HiDpiCanvasHandle,
  type RafLoopHandle,
  type TouchControlsHandle,
} from './types';

function loadGdImage(src: string): HTMLImageElement | null {
  if (typeof Image === 'undefined') return null;
  const img = new Image();
  img.src = src;
  return img;
}

function isImgReady(img: HTMLImageElement | null): img is HTMLImageElement {
  return Boolean(img && img.complete && img.naturalWidth > 0);
}

interface TrackObstacle {
  x: number;
  kind: 'spike' | 'block' | 'bounce' | 'portal';
  label?: string;
  triggered: boolean;
  passed: boolean;
  variant: number;
  isFlightPortal?: boolean;
}

interface QuoteBanner {
  x: number;
  quote: string;
  shown: boolean;
}

const FLOOR_Y = 360;
const CEILING_Y = 92;
const PLAYER_X = 150;
const PLAYER_SIZE = 30;

export function createRhythmRunner2DEngine(
  spec: PlayableSpec,
  options: EngineOptions = {},
): EngineInstance {
  let containerEl: HTMLElement | null = null;
  let canvasHandle: HiDpiCanvasHandle | null = null;
  let rafLoop: RafLoopHandle | null = null;
  let detachKeys: (() => void) | null = null;
  let touchControls: TouchControlsHandle | null = null;
  const sound = new SoundEngine(Boolean(options.muted));
  const juice = new JuiceManager();

  // Preload Geometry Dash assets with instant vector fallback while Image decodes
  const gdSprites = {
    player: loadGdImage(GD_ASSETS.player),
    shipFrames: GD_ASSETS.shipFrames.map(loadGdImage),
    block: loadGdImage(GD_ASSETS.block),
    topSlab: loadGdImage(GD_ASSETS.topSlab),
    gridTiles: Object.values(GD_ASSETS.gridTiles).slice(0, 8).map(loadGdImage),
    spikes: GD_ASSETS.spikes.map(loadGdImage),
    fancySpikes: GD_ASSETS.fancySpikes.slice(0, 5).map(loadGdImage),
    portal: loadGdImage(GD_ASSETS.portal),
    flightPortal: loadGdImage(GD_ASSETS.flightPortal),
    bouncy: loadGdImage(GD_ASSETS.bouncy),
    yellowRings: GD_ASSETS.yellowRingFrames.map(loadGdImage),
    coins: GD_ASSETS.coinFrames.map(loadGdImage),
    vectorBack: loadGdImage(GD_ASSETS.vectorBack),
    ground: loadGdImage(GD_ASSETS.ground),
    light: loadGdImage(GD_ASSETS.light),
  };

  const bpm = clamp(spec.bpm || 124, 70, 180);
  const beatSeconds = 60 / bpm;
  const scrollSpeed = spec.rhythm?.scrollSpeed ?? 310;

  let obstacles: TrackObstacle[] = [];
  let banners: QuoteBanner[] = [];
  let finishX = 4800;

  let distance = 0;
  let py = FLOOR_Y - PLAYER_SIZE;
  let vy = 0;
  let gravityDir: 1 | -1 = 1;
  let isShipMode = false;
  let holdJump = false;
  let playerAngle = 0;
  let animTime = 0;
  let coyoteTimer = 0;
  let jumpQueued = false;
  let beatPulse = 0;
  let score = 0;
  let hp = 3;
  let invulnTimer = 0;
  let paused = false;
  let finished = false;
  let won = false;
  let eqBars: number[] = Array.from({ length: 16 }, () => 0.25);

  const buildTrack = () => {
    const cfg = spec.rhythm;
    const pixelsPerBeat = scrollSpeed * beatSeconds;

    if (cfg && cfg.obstacles.length > 0) {
      let portalIdx = 0;
      obstacles = cfg.obstacles.map((o, idx) => {
        const isFlight = o.kind === 'portal' && portalIdx++ % 2 === 1;
        return {
          x: o.beat * pixelsPerBeat + 240,
          kind: o.kind,
          label: o.label,
          triggered: false,
          passed: false,
          variant: idx,
          isFlightPortal: isFlight,
        };
      });
      finishX = Math.max(
        cfg.trackLength * pixelsPerBeat + 300,
        (obstacles[obstacles.length - 1]?.x ?? 2400) + 420,
      );
    } else {
      const kinds: Array<'spike' | 'block' | 'bounce' | 'portal'> = [
        'spike',
        'block',
        'bounce',
        'spike',
        'portal',
        'block',
      ];
      obstacles = [];
      let beat = 4;
      let portalIdx = 0;
      for (let i = 0; i < 18; i++) {
        const kind = kinds[i % kinds.length] ?? 'spike';
        const isFlight = kind === 'portal' && portalIdx++ % 2 === 1;
        obstacles.push({
          x: beat * pixelsPerBeat + 240,
          kind,
          label: spec.takeaways[i % Math.max(1, spec.takeaways.length)]?.slice(0, 18),
          triggered: false,
          passed: false,
          variant: i,
          isFlightPortal: isFlight,
        });
        beat += i % 2 === 0 ? 3 : 2;
      }
      finishX = beat * pixelsPerBeat + 520;
    }

    const quotePool =
      cfg && cfg.banners.length > 0
        ? cfg.banners
        : (spec.quotes.length > 0 ? spec.quotes : spec.takeaways).slice(0, 6).map((q, idx) => ({
            beat: 3 + idx * 8,
            quote: q,
          }));

    banners = quotePool.map((b, idx) => ({
      x: b.beat * pixelsPerBeat + 200,
      quote: b.quote || pickAt(spec.takeaways, idx, spec.title),
      shown: false,
    }));
  };

  const resetState = () => {
    buildTrack();
    distance = 0;
    gravityDir = 1;
    isShipMode = false;
    holdJump = false;
    playerAngle = 0;
    animTime = 0;
    py = FLOOR_Y - PLAYER_SIZE;
    vy = 0;
    coyoteTimer = 0.08;
    jumpQueued = false;
    beatPulse = 1;
    score = 0;
    hp = 3;
    invulnTimer = 0;
    paused = false;
    finished = false;
    won = false;
    juice.clear();
    options.onScoreChange?.(0, `${bpm} BPM • HP 3/3`);
    sound.startBeat(bpm, (_step, isDownbeat) => {
      beatPulse = isDownbeat ? 1 : 0.6;
      eqBars = eqBars.map((_, i) => 0.25 + ((i * 3 + (isDownbeat ? 5 : 2)) % 7) * 0.11);
    });
    sound.startMusic(bpm, 'arcade');
  };

  const triggerJump = () => {
    sound.unlock();
    if (paused || finished) return;
    jumpQueued = true;
    holdJump = true;
  };

  const releaseJump = () => {
    holdJump = false;
  };

  const hurt = () => {
    if (invulnTimer > 0 || finished) return;
    hp -= 1;
    invulnTimer = 0.9;
    sound.playSfx('hit');
    juice.triggerShake(8, 0.25);
    juice.burst(PLAYER_X + PLAYER_SIZE * 0.5, py + PLAYER_SIZE * 0.5, spec.palette.hazard, 14);
    options.onScoreChange?.(score, `${bpm} BPM • HP ${Math.max(0, hp)}/3`);
    if (hp <= 0) {
      finished = true;
      won = false;
      sound.stopBeat();
      sound.stopMusic();
      options.onComplete?.({
        score,
        won: false,
        summary: `Beat stream interrupted at ${Math.round((distance / finishX) * 100)}% progress.`,
      });
    }
  };

  const update = (dt: number) => {
    animTime += dt;
    juice.update(dt);
    beatPulse = Math.max(0, beatPulse - dt * 3.2);
    eqBars = eqBars.map((v) => Math.max(0.15, v - dt * 1.1));
    if (paused || finished) return;

    if (invulnTimer > 0) invulnTimer = Math.max(0, invulnTimer - dt);
    if (coyoteTimer > 0) coyoteTimer = Math.max(0, coyoteTimer - dt);

    distance += scrollSpeed * dt;

    if (isShipMode) {
      // Ship flight physics: hold to thrust upward, release to descend
      const thrust = holdJump ? -1150 : 780;
      vy = clamp(vy + gravityDir * thrust * dt, -340, 340);
      py += vy * dt;
      playerAngle = clamp(vy * 0.0014, -0.45, 0.45);
      if (py + PLAYER_SIZE >= FLOOR_Y) {
        py = FLOOR_Y - PLAYER_SIZE;
        vy = 0;
      } else if (py <= CEILING_Y) {
        py = CEILING_Y;
        vy = 0;
      }
      jumpQueued = false;
    } else {
      if (jumpQueued && coyoteTimer > 0) {
        vy = gravityDir === 1 ? -535 : 535;
        coyoteTimer = 0;
        jumpQueued = false;
        sound.playSfx('jump');
        juice.burst(PLAYER_X + 10, gravityDir === 1 ? py + PLAYER_SIZE : py, spec.palette.primary, 6);
      } else if (jumpQueued) {
        jumpQueued = false;
      }

      vy += gravityDir * 1450 * dt;
      py += vy * dt;

      if (gravityDir === 1 && py + PLAYER_SIZE >= FLOOR_Y) {
        py = FLOOR_Y - PLAYER_SIZE;
        vy = 0;
        coyoteTimer = 0.08;
        playerAngle = Math.round(playerAngle / (Math.PI / 2)) * (Math.PI / 2);
      } else if (gravityDir === -1 && py <= CEILING_Y) {
        py = CEILING_Y;
        vy = 0;
        coyoteTimer = 0.08;
        playerAngle = Math.round(playerAngle / (Math.PI / 2)) * (Math.PI / 2);
      } else {
        playerAngle += gravityDir * dt * 6.5;
      }
    }

    // Banner takeaways
    for (const ban of banners) {
      const screenX = ban.x - distance + PLAYER_X;
      if (!ban.shown && screenX <= PLAYER_X + 120) {
        ban.shown = true;
        options.onTakeaway?.(ban.quote);
      }
    }

    // Obstacle interactions
    for (const obs of obstacles) {
      const ox = obs.x - distance + PLAYER_X;
      if (!obs.passed && ox + 32 < PLAYER_X) {
        obs.passed = true;
        score += 50;
        options.onScoreChange?.(score, `${bpm} BPM • HP ${hp}/3`);
      }

      if (ox > LOGICAL_WIDTH + 60 || ox < -60) continue;

      if (obs.kind === 'spike') {
        const sy = gravityDir === 1 ? FLOOR_Y - 28 : CEILING_Y;
        if (aabbOverlap(PLAYER_X + 4, py + 4, PLAYER_SIZE - 8, PLAYER_SIZE - 8, ox + 4, sy + 4, 20, 24)) {
          hurt();
        }
      } else if (obs.kind === 'block') {
        const bw = 34;
        const bh = 34;
        const by = gravityDir === 1 ? FLOOR_Y - bh : CEILING_Y;
        if (aabbOverlap(PLAYER_X, py, PLAYER_SIZE, PLAYER_SIZE, ox, by, bw, bh)) {
          // Safe landing on top/bottom surface; hazardous front hit
          const prevFoot = py + PLAYER_SIZE - vy * dt;
          if (gravityDir === 1 && prevFoot <= by + 10 && vy >= 0) {
            py = by - PLAYER_SIZE;
            vy = 0;
            coyoteTimer = 0.08;
          } else if (gravityDir === -1 && py - vy * dt >= by + bh - 10 && vy <= 0) {
            py = by + bh;
            vy = 0;
            coyoteTimer = 0.08;
          } else {
            hurt();
          }
        }
      } else if (obs.kind === 'bounce') {
        const by = gravityDir === 1 ? FLOOR_Y - 14 : CEILING_Y;
        if (!obs.triggered && aabbOverlap(PLAYER_X, py, PLAYER_SIZE, PLAYER_SIZE, ox, by, 34, 14)) {
          obs.triggered = true;
          vy = gravityDir === 1 ? -690 : 690;
          score += 75;
          sound.playSfx('collect');
          juice.burst(ox + 17, by, spec.palette.accent, 12);
          juice.floatText(ox + 17, by - 16, obs.label ?? 'BOOST!', spec.palette.accent);
        }
      } else if (obs.kind === 'portal') {
        if (!obs.triggered && aabbOverlap(PLAYER_X, py, PLAYER_SIZE, PLAYER_SIZE, ox, CEILING_Y + 40, 26, FLOOR_Y - CEILING_Y - 80)) {
          obs.triggered = true;
          if (obs.isFlightPortal) {
            isShipMode = !isShipMode;
            sound.playSfx('portal');
            juice.floatText(PLAYER_X + 20, py - 10, isShipMode ? 'SHIP FLIGHT!' : 'CUBE MODE!', spec.palette.accent);
          } else {
            gravityDir = gravityDir === 1 ? -1 : 1;
            vy = 0;
            sound.playSfx('flip');
            juice.floatText(PLAYER_X + 20, py - 10, 'GRAVITY FLIP!', spec.palette.secondary);
          }
          score += 100;
          juice.burst(ox + 13, py + 14, spec.palette.secondary, 16);
        }
      }
    }

    if (distance >= finishX && !finished) {
      finished = true;
      won = true;
      score += 300 + hp * 50;
      sound.stopBeat();
      sound.stopMusic();
      sound.playSfx('win');
      juice.burst(PLAYER_X + 60, LOGICAL_HEIGHT * 0.5, spec.palette.accent, 26);
      options.onScoreChange?.(score, 'Track Cleared!');
      options.onComplete?.({
        score,
        won: true,
        summary: `Completed ${spec.title} at ${bpm} BPM with score ${score}!`,
      });
    }
  };

  const draw = () => {
    if (!canvasHandle) return;
    const { ctx } = canvasHandle;
    const { palette } = spec;
    const shake = juice.getOffset();

    ctx.save();
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    ctx.translate(shake.x, shake.y);

    // Geometry Dash parallax vector background & atmospheric light
    if (isImgReady(gdSprites.vectorBack)) {
      const bgW = 400;
      const offset = (distance * 0.18) % bgW;
      ctx.save();
      ctx.globalAlpha = 0.28;
      for (let x = -offset; x < LOGICAL_WIDTH + bgW; x += bgW) {
        ctx.drawImage(gdSprites.vectorBack, x, CEILING_Y, bgW, FLOOR_Y - CEILING_Y);
      }
      ctx.restore();
    }
    if (isImgReady(gdSprites.light)) {
      ctx.save();
      ctx.globalAlpha = 0.16 + beatPulse * 0.14;
      ctx.drawImage(gdSprites.light, 0, CEILING_Y, LOGICAL_WIDTH, FLOOR_Y - CEILING_Y);
      ctx.restore();
    }

    // Beat equalizer backdrop
    const barW = LOGICAL_WIDTH / eqBars.length;
    for (let i = 0; i < eqBars.length; i++) {
      const h = (eqBars[i] ?? 0.2) * 140;
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(i * barW + 4, FLOOR_Y - h, barW - 8, h);
    }

    // Parallax quote banners
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const ban of banners) {
      const bx = ban.x - distance * 0.65 + PLAYER_X + 220;
      if (bx < -220 || bx > LOGICAL_WIDTH + 220) continue;
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      drawRoundedRect(ctx, bx - 150, 125, 300, 30, 8);
      ctx.fill();
      ctx.fillStyle = palette.text;
      ctx.fillText(ban.quote.slice(0, 44), bx, 144);
    }

    // Ceiling & Floor with GD ground / topSlab sprites + vector fallback
    ctx.fillStyle = palette.surface;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, CEILING_Y);
    ctx.fillRect(0, FLOOR_Y, LOGICAL_WIDTH, LOGICAL_HEIGHT - FLOOR_Y);

    if (isImgReady(gdSprites.ground)) {
      const tileW = 90;
      const gOffset = distance % tileW;
      for (let x = -gOffset; x < LOGICAL_WIDTH + tileW; x += tileW) {
        ctx.drawImage(gdSprites.ground, x, FLOOR_Y, tileW, LOGICAL_HEIGHT - FLOOR_Y);
      }
    }
    if (isImgReady(gdSprites.topSlab)) {
      const slabW = 64;
      const sOffset = distance % slabW;
      for (let x = -sOffset; x < LOGICAL_WIDTH + slabW; x += slabW) {
        ctx.drawImage(gdSprites.topSlab, x, CEILING_Y - 18, slabW, 18);
      }
    }

    ctx.fillStyle = beatPulse > 0.5 ? palette.accent : palette.primary;
    ctx.fillRect(0, CEILING_Y - 3, LOGICAL_WIDTH, 3);
    ctx.fillRect(0, FLOOR_Y, LOGICAL_WIDTH, 4);

    // Obstacles (GD sprites with instant vector fallback)
    const coinFrame = gdSprites.coins[Math.floor(animTime * 10) % gdSprites.coins.length] ?? null;
    const ringFrame = gdSprites.yellowRings[Math.floor(animTime * 12) % gdSprites.yellowRings.length] ?? null;

    for (const obs of obstacles) {
      const ox = obs.x - distance + PLAYER_X;
      if (ox < -60 || ox > LOGICAL_WIDTH + 60) continue;

      if (obs.kind === 'spike') {
        const sy = gravityDir === 1 ? FLOOR_Y - 30 : CEILING_Y;
        const spikePool = obs.variant % 3 === 0 ? gdSprites.fancySpikes : gdSprites.spikes;
        const spikeImg = spikePool[obs.variant % spikePool.length] ?? null;
        if (isImgReady(spikeImg)) {
          ctx.save();
          if (gravityDir === -1) {
            ctx.translate(ox + 15, sy + 15);
            ctx.scale(1, -1);
            ctx.drawImage(spikeImg, -15, -15, 30, 30);
          } else {
            ctx.drawImage(spikeImg, ox, sy, 30, 30);
          }
          ctx.restore();
        } else {
          ctx.fillStyle = palette.hazard;
          ctx.beginPath();
          if (gravityDir === 1) {
            ctx.moveTo(ox, FLOOR_Y);
            ctx.lineTo(ox + 14, FLOOR_Y - 28);
            ctx.lineTo(ox + 28, FLOOR_Y);
          } else {
            ctx.moveTo(ox, CEILING_Y);
            ctx.lineTo(ox + 14, CEILING_Y + 28);
            ctx.lineTo(ox + 28, CEILING_Y);
          }
          ctx.closePath();
          ctx.fill();
        }
      } else if (obs.kind === 'block') {
        const by = gravityDir === 1 ? FLOOR_Y - 34 : CEILING_Y;
        const tileImg =
          obs.variant % 2 === 0
            ? gdSprites.gridTiles[obs.variant % gdSprites.gridTiles.length] ?? gdSprites.block
            : gdSprites.block;
        if (isImgReady(tileImg)) {
          ctx.drawImage(tileImg, ox, by, 34, 34);
          if (isImgReady(gdSprites.topSlab)) {
            ctx.drawImage(gdSprites.topSlab, ox, gravityDir === 1 ? by : by + 26, 34, 8);
          }
        } else {
          drawRoundedRect(ctx, ox, by, 34, 34, 4);
          ctx.fillStyle = palette.secondary;
          ctx.fill();
          ctx.strokeStyle = palette.text;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else if (obs.kind === 'bounce') {
        const by = gravityDir === 1 ? FLOOR_Y - 14 : CEILING_Y;
        if (isImgReady(gdSprites.bouncy)) {
          ctx.drawImage(gdSprites.bouncy, ox, by - 4, 34, 18);
        } else {
          ctx.fillStyle = palette.accent;
          ctx.fillRect(ox, by, 34, 12);
        }
        // Floating yellow ring / coin indicator above bounce pad
        const ringY = gravityDir === 1 ? by - 46 : by + 28;
        if (!obs.triggered && isImgReady(ringFrame)) {
          ctx.drawImage(ringFrame, ox + 3, ringY, 28, 28);
        } else if (!obs.triggered && isImgReady(coinFrame)) {
          ctx.drawImage(coinFrame, ox + 5, ringY, 24, 24);
        }
      } else if (obs.kind === 'portal') {
        const portalImg = obs.isFlightPortal ? gdSprites.flightPortal : gdSprites.portal;
        const portalH = 120;
        const portalY = (FLOOR_Y + CEILING_Y - portalH) * 0.5;
        if (isImgReady(portalImg)) {
          ctx.drawImage(portalImg, ox - 8, portalY, 44, portalH);
        } else {
          ctx.strokeStyle = obs.isFlightPortal ? palette.accent : palette.secondary;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.ellipse(ox + 13, (FLOOR_Y + CEILING_Y) * 0.5, 13, 95, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // Finish gate
    const fx = finishX - distance + PLAYER_X;
    if (fx < LOGICAL_WIDTH + 40) {
      ctx.fillStyle = palette.accent;
      ctx.fillRect(fx, CEILING_Y, 8, FLOOR_Y - CEILING_Y);
      if (isImgReady(coinFrame)) {
        ctx.drawImage(coinFrame, fx - 12, (FLOOR_Y + CEILING_Y) * 0.5 - 16, 32, 32);
      }
    }

    // Player cube or ship sprite (with instant vector fallback)
    const blink = invulnTimer > 0 && Math.floor(invulnTimer * 18) % 2 === 0;
    if (!blink) {
      const shipImg = gdSprites.shipFrames[Math.floor(animTime * 12) % gdSprites.shipFrames.length] ?? null;
      const activeImg = isShipMode ? shipImg : gdSprites.player;
      ctx.save();
      ctx.translate(PLAYER_X + PLAYER_SIZE * 0.5, py + PLAYER_SIZE * 0.5);
      ctx.rotate(playerAngle);
      if (gravityDir === -1) ctx.scale(1, -1);
      if (isImgReady(activeImg)) {
        const w = isShipMode ? PLAYER_SIZE + 10 : PLAYER_SIZE;
        ctx.drawImage(activeImg, -w * 0.5, -PLAYER_SIZE * 0.5, w, PLAYER_SIZE);
      } else {
        drawRoundedRect(ctx, -PLAYER_SIZE * 0.5, -PLAYER_SIZE * 0.5, PLAYER_SIZE, PLAYER_SIZE, 5);
        ctx.fillStyle = palette.primary;
        ctx.fill();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }

    juice.draw(ctx);

    // Progress bar & HUD
    const progress = clamp(distance / finishX, 0, 1);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(20, 18, LOGICAL_WIDTH - 40, 8);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(20, 18, (LOGICAL_WIDTH - 40) * progress, 8);

    ctx.fillStyle = palette.text;
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`Score: ${score}  •  ${bpm} BPM  •  HP: ${'♥'.repeat(Math.max(0, hp))}`, 20, 48);

    if (paused && !finished) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      ctx.fillStyle = palette.text;
      ctx.font = 'bold 28px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('PAUSED', LOGICAL_WIDTH * 0.5, LOGICAL_HEIGHT * 0.5);
    }

    if (finished) {
      ctx.fillStyle = 'rgba(5,8,22,0.8)';
      drawRoundedRect(ctx, 180, 125, 440, 190, 12);
      ctx.fill();
      ctx.strokeStyle = won ? palette.accent : palette.hazard;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = won ? palette.accent : palette.hazard;
      ctx.font = 'bold 25px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(won ? 'Beat Stream Mastered!' : 'Signal Lost', 400, 175);
      ctx.fillStyle = palette.text;
      ctx.font = '15px system-ui, sans-serif';
      ctx.fillText(`Score: ${score}  •  Progress: ${Math.round(progress * 100)}%`, 400, 215);
      ctx.fillStyle = palette.primary;
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.fillText('Press R or Restart to run again', 400, 265);
    }
    ctx.restore();
  };

  return {
    mount(container: HTMLElement) {
      containerEl = container;
      canvasHandle = createHiDpiCanvas(container);
      resetState();

      canvasHandle.canvas.addEventListener('pointerdown', triggerJump);
      canvasHandle.canvas.addEventListener('pointerup', releaseJump);
      canvasHandle.canvas.addEventListener('pointercancel', releaseJump);
      detachKeys = attachKeyboardInput(container, {
        onKeyDown: (code) => {
          if (code === 'Space' || code === 'KeyW' || code === 'ArrowUp') {
            triggerJump();
            return true;
          }
          return false;
        },
        onKeyUp: (code) => {
          if (code === 'Space' || code === 'KeyW' || code === 'ArrowUp') {
            releaseJump();
          }
        },
      });
      touchControls = createTouchControls(container, {
        mode: 'tap-only',
        jumpLabel: 'JUMP',
        onPress: () => triggerJump(),
        onRelease: () => releaseJump(),
      });

      rafLoop = createRafLoop((dt) => {
        update(dt);
        draw();
      });
      rafLoop.start();
    },

    restart() {
      resetState();
    },

    pause() {
      paused = true;
      sound.stopBeat();
      sound.stopMusic();
    },

    resume() {
      if (!paused) return;
      paused = false;
      if (!finished) {
        sound.startBeat(bpm, (_step, isDownbeat) => {
          beatPulse = isDownbeat ? 1 : 0.6;
        });
        sound.startMusic(bpm, 'arcade');
      }
    },

    destroy() {
      rafLoop?.stop();
      rafLoop = null;
      detachKeys?.();
      detachKeys = null;
      touchControls?.dispose();
      touchControls = null;
      if (canvasHandle) {
        canvasHandle.canvas.removeEventListener('pointerdown', triggerJump);
        canvasHandle.canvas.removeEventListener('pointerup', releaseJump);
        canvasHandle.canvas.removeEventListener('pointercancel', releaseJump);
        canvasHandle.dispose();
        canvasHandle = null;
      }
      sound.dispose();
      juice.clear();
      if (containerEl) {
        containerEl.innerHTML = '';
        containerEl = null;
      }
    },
  };
}
