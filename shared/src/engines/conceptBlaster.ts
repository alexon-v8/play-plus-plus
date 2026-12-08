import { SoundEngine } from '../audio';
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
  wrapTextLines,
  type EngineInstance,
  type EngineOptions,
  type HiDpiCanvasHandle,
  type RafLoopHandle,
  type TouchControlsHandle,
} from './types';

interface ClaimPod {
  x: number;
  y: number;
  w: number;
  h: number;
  vy: number;
  text: string;
  isTrueFact: boolean;
  explanation: string;
}

interface Laser {
  x: number;
  y: number;
  vy: number;
}

const SHIP_Y = 406;

export function createConceptBlasterEngine(
  spec: PlayableSpec,
  options: EngineOptions = {},
): EngineInstance {
  let containerEl: HTMLElement | null = null;
  let canvasHandle: HiDpiCanvasHandle | null = null;
  let rafLoop: RafLoopHandle | null = null;
  let detachKeys: (() => void) | null = null;
  let touchControls: TouchControlsHandle | null = null;
  let animTime = 0;
  const sound = new SoundEngine(Boolean(options.muted));
  const juice = new JuiceManager();

  const keys = { left: false, right: false };

  let targetQueue: Array<{ text: string; isTrueFact: boolean; explanation: string }> = [];
  let pods: ClaimPod[] = [];
  let lasers: Laser[] = [];
  let shipX = LOGICAL_WIDTH * 0.5;
  let spawnTimer = 0.6;
  let fireCooldown = 0;
  let combo = 1;
  let hp = 3;
  let score = 0;
  let resolvedCount = 0;
  let totalCount = 0;
  let paused = false;
  let finished = false;
  let won = false;

  const buildTargets = () => {
    const cfg = spec.blaster;
    if (cfg && cfg.targets.length > 0) {
      targetQueue = cfg.targets.map((t) => ({ ...t }));
    } else {
      const truths = (spec.takeaways.length > 0 ? spec.takeaways : [spec.title]).slice(0, 5);
      targetQueue = [];
      for (let i = 0; i < truths.length; i++) {
        const fact = pickAt(truths, i, spec.title);
        targetQueue.push({
          text: fact.slice(0, 56),
          isTrueFact: true,
          explanation: `Core takeaway from ${spec.title}`,
        });
        targetQueue.push({
          text: `Myth: "${fact.slice(0, 32)}..." is false in practice.`,
          isTrueFact: false,
          explanation: `Contradicts verified takeaway.`,
        });
      }
    }
    totalCount = targetQueue.length;
  };

  const spawnNextPod = () => {
    const next = targetQueue.shift();
    if (!next) return;
    const w = 210;
    const h = 48;
    const x = 40 + Math.random() * (LOGICAL_WIDTH - w - 80);
    pods.push({
      x,
      y: -h,
      w,
      h,
      vy: 48 + Math.random() * 24,
      text: next.text,
      isTrueFact: next.isTrueFact,
      explanation: next.explanation,
    });
  };

  const resetState = () => {
    buildTargets();
    pods = [];
    lasers = [];
    shipX = LOGICAL_WIDTH * 0.5;
    spawnTimer = 0.4;
    fireCooldown = 0;
    combo = 1;
    hp = 3;
    score = 0;
    resolvedCount = 0;
    paused = false;
    finished = false;
    won = false;
    juice.clear();
    options.onScoreChange?.(0, `Combo x1 • HP 3/3 • 0/${totalCount}`);
    sound.startMusic(Math.max(132, spec.bpm || 142), 'intense');
  };

  const fireLaser = () => {
    sound.unlock();
    if (paused || finished || fireCooldown > 0) return;
    fireCooldown = 0.2;
    lasers.push({ x: shipX, y: SHIP_Y - 18, vy: -580 });
    sound.playSfx('shoot');
  };

  const update = (dt: number) => {
    juice.update(dt);
    if (paused || finished) return;

    if (fireCooldown > 0) fireCooldown = Math.max(0, fireCooldown - dt);
    if (keys.left) shipX -= 360 * dt;
    if (keys.right) shipX += 360 * dt;
    shipX = clamp(shipX, 42, LOGICAL_WIDTH - 42);

    if (targetQueue.length > 0) {
      spawnTimer -= dt;
      if (spawnTimer <= 0 && pods.length < 4) {
        spawnNextPod();
        spawnTimer = 1.65;
      }
    }

    // Lasers movement & pod hits
    for (let li = lasers.length - 1; li >= 0; li--) {
      const l = lasers[li];
      if (!l) continue;
      l.y += l.vy * dt;
      if (l.y < -20) {
        lasers.splice(li, 1);
        continue;
      }

      let hit = false;
      for (let pi = pods.length - 1; pi >= 0; pi--) {
        const p = pods[pi];
        if (!p) continue;
        if (aabbOverlap(l.x - 3, l.y - 10, 6, 16, p.x, p.y, p.w, p.h)) {
          hit = true;
          pods.splice(pi, 1);
          resolvedCount += 1;

          if (!p.isTrueFact) {
            const pts = 100 * combo;
            score += pts;
            combo = Math.min(8, combo + 1);
            sound.playSfx('collect');
            juice.burst(p.x + p.w * 0.5, p.y + p.h * 0.5, spec.palette.accent, 14);
            juice.floatText(
              p.x + p.w * 0.5,
              p.y,
              `MYTH BLASTED +${pts}`,
              spec.palette.accent,
            );
            options.onTakeaway?.(p.explanation);
          } else {
            combo = 1;
            score = Math.max(0, score - 50);
            sound.playSfx('hit');
            juice.triggerShake(5, 0.2);
            juice.floatText(
              p.x + p.w * 0.5,
              p.y,
              'Oops! That was a True Fact!',
              spec.palette.hazard,
            );
          }
          options.onScoreChange?.(
            score,
            `Combo x${combo} • HP ${hp}/3 • ${resolvedCount}/${totalCount}`,
          );
          break;
        }
      }
      if (hit) {
        lasers.splice(li, 1);
      }
    }

    // Pods descending
    for (let pi = pods.length - 1; pi >= 0; pi--) {
      const p = pods[pi];
      if (!p) continue;
      p.y += p.vy * dt;

      // Catch/absorb with ship
      if (aabbOverlap(shipX - 24, SHIP_Y - 10, 48, 20, p.x, p.y, p.w, p.h)) {
        pods.splice(pi, 1);
        resolvedCount += 1;
        if (p.isTrueFact) {
          const pts = 75 * combo;
          score += pts;
          combo = Math.min(8, combo + 1);
          sound.playSfx('collect');
          juice.burst(shipX, SHIP_Y - 12, spec.palette.primary, 12);
          juice.floatText(shipX, SHIP_Y - 30, `FACT SAVED +${pts}`, spec.palette.primary);
          options.onTakeaway?.(p.text);
        } else {
          hp -= 1;
          combo = 1;
          sound.playSfx('hit');
          juice.triggerShake(7, 0.25);
          juice.floatText(shipX, SHIP_Y - 30, 'MYTH IMPACT!', spec.palette.hazard);
        }
        options.onScoreChange?.(
          score,
          `Combo x${combo} • HP ${Math.max(0, hp)}/3 • ${resolvedCount}/${totalCount}`,
        );
        continue;
      }

      // Reached bottom shield
      if (p.y + p.h >= LOGICAL_HEIGHT - 12) {
        pods.splice(pi, 1);
        resolvedCount += 1;
        if (p.isTrueFact) {
          score += 50;
          juice.floatText(p.x + p.w * 0.5, LOGICAL_HEIGHT - 44, 'Fact Preserved +50', spec.palette.primary);
        } else {
          hp -= 1;
          combo = 1;
          sound.playSfx('hit');
          juice.triggerShake(7, 0.25);
          juice.floatText(p.x + p.w * 0.5, LOGICAL_HEIGHT - 44, 'Myth Breached Shield!', spec.palette.hazard);
        }
        options.onScoreChange?.(
          score,
          `Combo x${combo} • HP ${Math.max(0, hp)}/3 • ${resolvedCount}/${totalCount}`,
        );
      }
    }

    if (hp <= 0 && !finished) {
      finished = true;
      won = false;
      sound.stopMusic();
      options.onComplete?.({
        score,
        won: false,
        summary: `Shields overwhelmed by myths. Score: ${score}.`,
      });
    } else if (targetQueue.length === 0 && pods.length === 0 && !finished) {
      finished = true;
      won = true;
      score += hp * 100;
      sound.stopMusic();
      sound.playSfx('win');
      options.onScoreChange?.(score, 'All Waves Cleared!');
      options.onComplete?.({
        score,
        won: true,
        summary: `Defended truth in ${spec.title} with score ${score}!`,
      });
    }
  };

  const draw = () => {
    if (!canvasHandle) return;
    const { ctx } = canvasHandle;
    const { palette } = spec;
    const shake = juice.getOffset();

    ctx.save();
    // Deep space gradient + parallax nebula + scrolling starfield
    const spaceGrad = ctx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT);
    spaceGrad.addColorStop(0, palette.bg);
    spaceGrad.addColorStop(1, palette.surface);
    ctx.fillStyle = spaceGrad;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    // Parallax star layers
    for (let i = 0; i < 42; i++) {
      const layerSpeed = (i % 3) + 1;
      const sx = ((i * 73 + (shipX - LOGICAL_WIDTH * 0.5) * -0.04 * layerSpeed) % LOGICAL_WIDTH + LOGICAL_WIDTH) % LOGICAL_WIDTH;
      const sy = ((i * 41 + animTime * 28 * layerSpeed) % LOGICAL_HEIGHT + LOGICAL_HEIGHT) % LOGICAL_HEIGHT;
      ctx.fillStyle = i % 4 === 0 ? palette.accent : 'rgba(255,255,255,0.45)';
      ctx.fillRect(sx, sy, layerSpeed, layerSpeed);
    }

    ctx.translate(shake.x, shake.y);

    // Energy shield barrier at bottom
    ctx.fillStyle = 'rgba(56,189,248,0.12)';
    ctx.fillRect(0, LOGICAL_HEIGHT - 14, LOGICAL_WIDTH, 14);
    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(0, LOGICAL_HEIGHT - 12);
    ctx.lineTo(LOGICAL_WIDTH, LOGICAL_HEIGHT - 12);
    ctx.stroke();

    // Layered armored claim pods
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const p of pods) {
      // Top thruster cap
      ctx.fillStyle = p.isTrueFact ? palette.primary : palette.hazard;
      drawRoundedRect(ctx, p.x + p.w * 0.3, p.y - 4, p.w * 0.4, 6, 3);
      ctx.fill();

      drawRoundedRect(ctx, p.x, p.y, p.w, p.h, 8);
      ctx.fillStyle = palette.surface;
      ctx.fill();
      ctx.strokeStyle = p.isTrueFact ? palette.primary : palette.hazard;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = p.isTrueFact ? palette.primary : palette.hazard;
      ctx.fillText(p.isTrueFact ? 'TRUE FACT (SAVE)' : 'MYTH (BLAST!)', p.x + p.w * 0.5, p.y + 13);

      ctx.fillStyle = palette.text;
      ctx.font = '11px system-ui, sans-serif';
      const lines = wrapTextLines(ctx, p.text, p.w - 16, 2);
      lines.forEach((line, idx) => {
        ctx.fillText(line, p.x + p.w * 0.5, p.y + 27 + idx * 13);
      });
      ctx.font = 'bold 11px system-ui, sans-serif';
    }

    // Lasers with glow
    for (const l of lasers) {
      ctx.fillStyle = 'rgba(56,189,248,0.35)';
      ctx.fillRect(l.x - 5, l.y - 12, 10, 20);
      ctx.fillStyle = palette.accent;
      ctx.fillRect(l.x - 2.5, l.y - 10, 5, 16);
    }

    // Layered starfighter sprite (swept wings, cannons, hull, cockpit, twin thrusters)
    const flameH = 8 + Math.sin(animTime * 42) * 3;
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(shipX - 10, SHIP_Y + 12);
    ctx.lineTo(shipX - 6, SHIP_Y + 12 + flameH);
    ctx.lineTo(shipX - 2, SHIP_Y + 12);
    ctx.moveTo(shipX + 2, SHIP_Y + 12);
    ctx.lineTo(shipX + 6, SHIP_Y + 12 + flameH);
    ctx.lineTo(shipX + 10, SHIP_Y + 12);
    ctx.fill();

    // Wing cannons
    ctx.fillStyle = palette.secondary;
    ctx.fillRect(shipX - 22, SHIP_Y - 2, 4, 12);
    ctx.fillRect(shipX + 18, SHIP_Y - 2, 4, 12);

    // Swept wings
    ctx.fillStyle = palette.secondary;
    ctx.beginPath();
    ctx.moveTo(shipX, SHIP_Y - 8);
    ctx.lineTo(shipX + 26, SHIP_Y + 14);
    ctx.lineTo(shipX - 26, SHIP_Y + 14);
    ctx.closePath();
    ctx.fill();

    // Main hull
    ctx.fillStyle = palette.primary;
    ctx.beginPath();
    ctx.moveTo(shipX, SHIP_Y - 20);
    ctx.lineTo(shipX + 13, SHIP_Y + 12);
    ctx.lineTo(shipX - 13, SHIP_Y + 12);
    ctx.closePath();
    ctx.fill();

    // Cockpit canopy
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.ellipse(shipX, SHIP_Y - 3, 4.5, 8, 0, 0, Math.PI * 2);
    ctx.fill();

    juice.draw(ctx);

    ctx.fillStyle = palette.text;
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      `Score: ${score}  •  Combo x${combo}  •  HP: ${'♥'.repeat(Math.max(0, hp))}  •  ${resolvedCount}/${totalCount}`,
      18,
      28,
    );

    if (paused && !finished) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      ctx.fillStyle = palette.text;
      ctx.font = 'bold 28px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('PAUSED', LOGICAL_WIDTH * 0.5, LOGICAL_HEIGHT * 0.5);
    }

    if (finished) {
      ctx.fillStyle = 'rgba(5,8,22,0.84)';
      drawRoundedRect(ctx, 180, 125, 440, 185, 12);
      ctx.fill();
      ctx.strokeStyle = won ? palette.accent : palette.hazard;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = won ? palette.accent : palette.hazard;
      ctx.font = 'bold 24px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(won ? 'Facts Defended!' : 'Shields Breached', 400, 175);
      ctx.fillStyle = palette.text;
      ctx.font = '15px system-ui, sans-serif';
      ctx.fillText(`Final Score: ${score}`, 400, 214);
      ctx.fillStyle = palette.primary;
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.fillText('Press R or Restart to play again', 400, 260);
    }

    ctx.restore();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!canvasHandle || paused || finished) return;
    const rect = canvasHandle.canvas.getBoundingClientRect();
    const lx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * LOGICAL_WIDTH;
    shipX = clamp(lx, 42, LOGICAL_WIDTH - 42);
  };

  const onPointerDown = () => {
    fireLaser();
  };

  return {
    mount(container: HTMLElement) {
      containerEl = container;
      canvasHandle = createHiDpiCanvas(container);
      resetState();

      canvasHandle.canvas.addEventListener('pointermove', onPointerMove);
      canvasHandle.canvas.addEventListener('pointerdown', onPointerDown);

      detachKeys = attachKeyboardInput(container, {
        onKeyDown: (code) => {
          sound.unlock();
          if (code === 'ArrowLeft' || code === 'KeyA') {
            keys.left = true;
            return true;
          }
          if (code === 'ArrowRight' || code === 'KeyD') {
            keys.right = true;
            return true;
          }
          if (code === 'Space' || code === 'ArrowUp' || code === 'KeyW') {
            fireLaser();
            return true;
          }
          return false;
        },
        onKeyUp: (code) => {
          if (code === 'ArrowLeft' || code === 'KeyA') keys.left = false;
          if (code === 'ArrowRight' || code === 'KeyD') keys.right = false;
        },
      });

      touchControls = createTouchControls(container, {
        mode: 'lr-jump',
        jumpLabel: 'FIRE',
        onPress: (action) => {
          sound.unlock();
          if (action === 'left') keys.left = true;
          else if (action === 'right') keys.right = true;
          else if (action === 'jump' || action === 'up' || action === 'action') fireLaser();
        },
        onRelease: (action) => {
          if (action === 'left') keys.left = false;
          else if (action === 'right') keys.right = false;
        },
      });

      rafLoop = createRafLoop((dt) => {
        animTime += dt;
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
        sound.startMusic(Math.max(132, spec.bpm || 142), 'intense');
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
        canvasHandle.canvas.removeEventListener('pointermove', onPointerMove);
        canvasHandle.canvas.removeEventListener('pointerdown', onPointerDown);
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
