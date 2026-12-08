import { SoundEngine } from '../audio';
import type { PlayableSpec } from '../types';
import { JuiceManager } from './juice';
import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  attachKeyboardInput,
  clamp,
  createHiDpiCanvas,
  createRafLoop,
  createTouchControls,
  drawRoundedRect,
  lerp,
  pickAt,
  type EngineInstance,
  type EngineOptions,
  type HiDpiCanvasHandle,
  type RafLoopHandle,
  type TouchControlsHandle,
} from './types';

interface LaneEvent {
  time: number;
  lane: 0 | 1 | 2;
  kind: 'orb' | 'low_barrier' | 'high_barrier';
  label: string;
  resolved: boolean;
}

export function createLaneRunner2DPreviewEngine(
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

  const duration = spec.laneRunner?.durationSeconds ?? 24;
  let events: LaneEvent[] = [];
  let targetLane: 0 | 1 | 2 = 1;
  let visualLane = 1;
  let elapsed = 0;
  let jumpTimer = 0;
  let slideTimer = 0;
  let hp = 3;
  let score = 0;
  let invulnTimer = 0;
  let paused = false;
  let finished = false;
  let won = false;

  const buildEvents = () => {
    const cfg = spec.laneRunner;
    if (cfg && cfg.events.length > 0) {
      events = cfg.events.map((e) => ({ ...e, resolved: false }));
    } else {
      events = Array.from({ length: 16 }, (_, i) => ({
        time: 1.5 + i * 1.25,
        lane: (i % 3) as 0 | 1 | 2,
        kind: i % 3 === 0 ? 'orb' : i % 2 === 0 ? 'low_barrier' : 'high_barrier',
        label: pickAt(spec.takeaways, i, spec.title).slice(0, 32),
        resolved: false,
      }));
    }
  };

  const resetState = () => {
    buildEvents();
    targetLane = 1;
    visualLane = 1;
    elapsed = 0;
    jumpTimer = 0;
    slideTimer = 0;
    hp = 3;
    score = 0;
    invulnTimer = 0;
    paused = false;
    finished = false;
    won = false;
    juice.clear();
    options.onScoreChange?.(0, '2D Lane Preview • HP 3/3');
    sound.startMusic(Math.max(138, spec.bpm || 140), 'intense');
  };

  const laneToScreenX = (lane: number, depth: number): number => {
    const spread = lerp(65, 195, depth);
    return LOGICAL_WIDTH * 0.5 + (lane - 1) * spread;
  };

  const update = (dt: number) => {
    juice.update(dt);
    if (paused || finished) return;

    elapsed += dt;
    visualLane = lerp(visualLane, targetLane, Math.min(1, dt * 14));
    if (jumpTimer > 0) jumpTimer = Math.max(0, jumpTimer - dt);
    if (slideTimer > 0) slideTimer = Math.max(0, slideTimer - dt);
    if (invulnTimer > 0) invulnTimer = Math.max(0, invulnTimer - dt);

    for (const ev of events) {
      if (ev.resolved) continue;
      if (elapsed >= ev.time - 0.14 && elapsed <= ev.time + 0.14) {
        if (Math.round(visualLane) === ev.lane) {
          ev.resolved = true;
          const sx = laneToScreenX(ev.lane, 0.92);
          if (ev.kind === 'orb') {
            score += 120;
            sound.playSfx('collect');
            juice.burst(sx, 365, spec.palette.accent, 14);
            juice.floatText(sx, 335, ev.label, spec.palette.accent);
            options.onTakeaway?.(ev.label);
            options.onScoreChange?.(score, `2D Lane Preview • HP ${hp}/3`);
          } else {
            const dodged =
              (ev.kind === 'low_barrier' && jumpTimer > 0) ||
              (ev.kind === 'high_barrier' && slideTimer > 0);
            if (dodged) {
              score += 50;
              sound.playSfx('flip');
              juice.floatText(sx, 330, 'CLEAN DODGE!', spec.palette.primary);
              options.onScoreChange?.(score, `2D Lane Preview • HP ${hp}/3`);
            } else if (invulnTimer <= 0) {
              hp -= 1;
              invulnTimer = 0.85;
              sound.playSfx('hit');
              juice.triggerShake(7, 0.25);
              juice.burst(sx, 370, spec.palette.hazard, 14);
              options.onScoreChange?.(score, `2D Lane Preview • HP ${Math.max(0, hp)}/3`);
              if (hp <= 0) {
                finished = true;
                won = false;
                options.onComplete?.({
                  score,
                  won: false,
                  summary: `Highway run ended with score ${score}.`,
                });
              }
            }
          }
        }
      } else if (elapsed > ev.time + 0.2) {
        ev.resolved = true;
      }
    }

    if (elapsed >= duration && !finished) {
      finished = true;
      won = true;
      score += 250;
      sound.playSfx('win');
      options.onScoreChange?.(score, 'Highway Complete!');
      options.onComplete?.({
        score,
        won: true,
        summary: `Cleared ${spec.title} corridor with score ${score}!`,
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

    // Horizon road trapezoid
    const horizonY = 120;
    ctx.fillStyle = palette.surface;
    ctx.beginPath();
    ctx.moveTo(LOGICAL_WIDTH * 0.5 - 110, horizonY);
    ctx.lineTo(LOGICAL_WIDTH * 0.5 + 110, horizonY);
    ctx.lineTo(LOGICAL_WIDTH * 0.5 + 320, LOGICAL_HEIGHT);
    ctx.lineTo(LOGICAL_WIDTH * 0.5 - 320, LOGICAL_HEIGHT);
    ctx.closePath();
    ctx.fill();

    // Lane dividers
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 2;
    for (const laneEdge of [-0.5, 0.5]) {
      ctx.beginPath();
      ctx.moveTo(LOGICAL_WIDTH * 0.5 + laneEdge * 72, horizonY);
      ctx.lineTo(LOGICAL_WIDTH * 0.5 + laneEdge * 215, LOGICAL_HEIGHT);
      ctx.stroke();
    }

    // Trackside title billboards
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    const bTitle = spec.laneRunner?.billboards[0]?.title ?? spec.title;
    drawRoundedRect(ctx, 26, 86, 155, 56, 8);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fill();
    ctx.strokeStyle = palette.primary;
    ctx.stroke();
    ctx.fillStyle = palette.text;
    ctx.fillText(bTitle.slice(0, 22), 103, 118);

    // Events projected by depth
    const horizonTime = 3.2;
    const ordered = [...events].sort((a, b) => b.time - a.time);
    for (const ev of ordered) {
      if (ev.resolved) continue;
      const dtToHit = ev.time - elapsed;
      if (dtToHit < -0.15 || dtToHit > horizonTime) continue;
      const depth = clamp(1 - dtToHit / horizonTime, 0, 1);
      const scale = lerp(0.28, 1.15, depth);
      const sx = laneToScreenX(ev.lane, depth);
      const sy = lerp(horizonY + 12, 382, Math.pow(depth, 1.35));

      if (ev.kind === 'orb') {
        ctx.beginPath();
        ctx.arc(sx, sy - 16 * scale, 15 * scale, 0, Math.PI * 2);
        ctx.fillStyle = palette.accent;
        ctx.fill();
      } else if (ev.kind === 'low_barrier') {
        ctx.fillStyle = palette.hazard;
        drawRoundedRect(ctx, sx - 28 * scale, sy - 22 * scale, 56 * scale, 22 * scale, 4);
        ctx.fill();
      } else {
        ctx.fillStyle = palette.secondary;
        drawRoundedRect(ctx, sx - 30 * scale, sy - 58 * scale, 60 * scale, 24 * scale, 4);
        ctx.fill();
      }
    }

    // Runner avatar
    const px = laneToScreenX(visualLane, 0.94);
    const jumpOffset = jumpTimer > 0 ? Math.sin((jumpTimer / 0.5) * Math.PI) * 52 : 0;
    const h = slideTimer > 0 ? 18 : 34;
    const py = 392 - h - jumpOffset;
    drawRoundedRect(ctx, px - 18, py, 36, h, 7);
    ctx.fillStyle = palette.primary;
    ctx.fill();

    juice.draw(ctx);

    ctx.fillStyle = palette.text;
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      `Score: ${score}  •  HP: ${'♥'.repeat(Math.max(0, hp))}  •  ${Math.round((elapsed / duration) * 100)}%`,
      20,
      30,
    );

    if (finished) {
      ctx.fillStyle = 'rgba(5,8,22,0.82)';
      drawRoundedRect(ctx, 180, 125, 440, 180, 12);
      ctx.fill();
      ctx.strokeStyle = won ? palette.accent : palette.hazard;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = won ? palette.accent : palette.hazard;
      ctx.font = 'bold 24px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(won ? 'Corridor Cleared!' : 'Shields Down', 400, 175);
      ctx.fillStyle = palette.text;
      ctx.font = '15px system-ui, sans-serif';
      ctx.fillText(`Score: ${score}`, 400, 215);
      ctx.fillStyle = palette.primary;
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.fillText('Press R or Restart to play again', 400, 260);
    }

    ctx.restore();
  };

  return {
    mount(container: HTMLElement) {
      containerEl = container;
      canvasHandle = createHiDpiCanvas(container);
      resetState();

      detachKeys = attachKeyboardInput(container, {
        onKeyDown: (code) => {
          sound.unlock();
          if (code === 'ArrowLeft' || code === 'KeyA') {
            targetLane = Math.max(0, targetLane - 1) as 0 | 1 | 2;
            return true;
          }
          if (code === 'ArrowRight' || code === 'KeyD') {
            targetLane = Math.min(2, targetLane + 1) as 0 | 1 | 2;
            return true;
          }
          if (code === 'ArrowUp' || code === 'KeyW' || code === 'Space') {
            if (jumpTimer <= 0) {
              jumpTimer = 0.5;
              sound.playSfx('jump');
            }
            return true;
          }
          if (code === 'ArrowDown' || code === 'KeyS') {
            slideTimer = 0.5;
            sound.playSfx('flip');
            return true;
          }
          return false;
        },
        onKeyUp: () => {},
      });

      touchControls = createTouchControls(container, {
        mode: 'swipe-lanes',
        jumpLabel: 'JUMP',
        actionLabel: 'SLIDE',
        onPress: (action) => {
          sound.unlock();
          if (action === 'left') targetLane = Math.max(0, targetLane - 1) as 0 | 1 | 2;
          else if (action === 'right') targetLane = Math.min(2, targetLane + 1) as 0 | 1 | 2;
          else if ((action === 'up' || action === 'jump') && jumpTimer <= 0) {
            jumpTimer = 0.5;
            sound.playSfx('jump');
          } else if (action === 'down' || action === 'action') {
            slideTimer = 0.5;
            sound.playSfx('flip');
          }
        },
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
      sound.stopMusic();
    },

    resume() {
      if (!paused) return;
      paused = false;
      if (!finished) {
        sound.startMusic(Math.max(138, spec.bpm || 140), 'intense');
      }
    },

    destroy() {
      rafLoop?.stop();
      rafLoop = null;
      detachKeys?.();
      detachKeys = null;
      touchControls?.dispose();
      touchControls = null;
      canvasHandle?.dispose();
      canvasHandle = null;
      sound.dispose();
      juice.clear();
      if (containerEl) {
        containerEl.innerHTML = '';
        containerEl = null;
      }
    },
  };
}
