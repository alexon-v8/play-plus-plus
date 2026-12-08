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
  lerp,
  pickAt,
  type EngineInstance,
  type EngineOptions,
  type HiDpiCanvasHandle,
  type RafLoopHandle,
  type TouchControlsHandle,
} from './types';

interface Platform {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  tier: number;
}

interface Coin {
  x: number;
  y: number;
  r: number;
  fact: string;
  collected: boolean;
}

interface Hazard {
  baseX: number;
  x: number;
  y: number;
  w: number;
  h: number;
  patrolRange: number;
  dir: number;
  speed: number;
  label: string;
}

const GROUND_Y = 390;

export function createPlatformer2DEngine(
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

  const keys = {
    left: false,
    right: false,
    jumpHeld: false,
  };

  let platforms: Platform[] = [];
  let groundSegments: Array<{ x: number; w: number }> = [];
  let coins: Coin[] = [];
  let hazards: Hazard[] = [];
  let goalX = 2400;
  let goalLabel = 'Synthesis Flag';
  let gravity = 1350;
  let jumpVelocity = -550;
  let moveSpeed = 290;

  // Player state
  let px = 64;
  let py = GROUND_Y - 34;
  let vx = 0;
  let vy = 0;
  const pw = 26;
  const ph = 34;
  let facing = 1;
  let onGround = false;
  let coyoteTimer = 0;
  let jumpBufferTimer = 0;
  let dashTimer = 0;
  let dashCooldown = 0;
  let invulnTimer = 0;
  let hp = 3;
  let score = 0;
  let coinsCollected = 0;
  let camX = 0;
  let elapsed = 0;
  let paused = false;
  let finished = false;
  let won = false;
  let pointerJumpQueued = false;

  const buildWorld = () => {
    const cfg = spec.platformer;
    gravity = cfg?.gravity ?? 1350;
    jumpVelocity = cfg?.jumpVelocity ?? -550;
    moveSpeed = cfg?.moveSpeed ?? 290;
    goalLabel = cfg?.goalLabel ?? 'Synthesis Flag';

    const fallbackTakeaways =
      spec.takeaways.length > 0 ? spec.takeaways : [`Core concept from ${spec.title}`];

    if (cfg && cfg.platforms.length > 0) {
      platforms = cfg.platforms.map((p) => ({
        x: p.x,
        y: clamp(p.y, 130, 340),
        w: Math.max(90, p.w),
        h: 18,
        label: p.label,
        tier: p.tier,
      }));
      goalX = Math.max(cfg.goalX, (platforms[platforms.length - 1]?.x ?? 1600) + 220);
    } else {
      platforms = [];
      let cx = 240;
      const count = Math.max(6, fallbackTakeaways.length + 1);
      for (let i = 0; i < count; i++) {
        const label = pickAt(fallbackTakeaways, i, `Section ${i + 1}`).slice(0, 22);
        const y = i % 3 === 0 ? 310 : i % 3 === 1 ? 245 : 195;
        const w = 165;
        platforms.push({ x: cx, y, w, h: 18, label, tier: (i % 2) + 1 });
        cx += w + 85;
      }
      goalX = cx + 80;
    }

    if (cfg && cfg.coins.length > 0) {
      coins = cfg.coins.map((c) => ({
        x: c.x,
        y: clamp(c.y, 90, 345),
        r: 11,
        fact: c.fact,
        collected: false,
      }));
    } else {
      coins = platforms.map((p, idx) => ({
        x: p.x + p.w * 0.5,
        y: p.y - 34,
        r: 11,
        fact: pickAt(fallbackTakeaways, idx, spec.title),
        collected: false,
      }));
    }

    if (cfg && cfg.hazards.length > 0) {
      hazards = cfg.hazards.map((h, idx) => ({
        baseX: h.x,
        x: h.x,
        y: GROUND_Y - 22,
        w: 26,
        h: 22,
        patrolRange: Math.max(60, h.patrolRange),
        dir: idx % 2 === 0 ? 1 : -1,
        speed: 72 + (idx % 3) * 18,
        label: h.label,
      }));
    } else {
      hazards = platforms
        .filter((_, idx) => idx % 2 === 1)
        .map((p, idx) => ({
          baseX: p.x,
          x: p.x,
          y: GROUND_Y - 22,
          w: 26,
          h: 22,
          patrolRange: 110,
          dir: 1,
          speed: 78 + idx * 10,
          label: 'Noise',
        }));
    }

    // Build ground segments with safe jumpable gaps
    groundSegments = [];
    let gx = -120;
    const endX = goalX + 420;
    while (gx < endX) {
      const segW = 460;
      groundSegments.push({ x: gx, w: segW });
      gx += segW + 95;
    }
    // Ensure start and goal have solid ground
    groundSegments.unshift({ x: -120, w: 420 });
    groundSegments.push({ x: goalX - 180, w: 500 });
  };

  const resetState = () => {
    buildWorld();
    px = 72;
    py = GROUND_Y - ph;
    vx = 0;
    vy = 0;
    facing = 1;
    onGround = true;
    coyoteTimer = 0.11;
    jumpBufferTimer = 0;
    dashTimer = 0;
    dashCooldown = 0;
    invulnTimer = 0;
    hp = 3;
    score = 0;
    coinsCollected = 0;
    camX = 0;
    elapsed = 0;
    paused = false;
    finished = false;
    won = false;
    pointerJumpQueued = false;
    juice.clear();
    options.onScoreChange?.(0, 'HP 3/3 • Collect facts & reach the flag');
    sound.startMusic(Math.max(124, spec.bpm || 132), 'arcade');
  };

  const triggerDash = () => {
    if (paused || finished || dashCooldown > 0) return;
    sound.unlock();
    dashTimer = 0.14;
    dashCooldown = 0.75;
    invulnTimer = Math.max(invulnTimer, 0.16);
    vy = 0;
    vx = facing * 640;
    sound.playSfx('flip');
    juice.burst(px + pw * 0.5, py + ph * 0.5, spec.palette.accent, 10);
  };

  const hurtPlayer = (reason: string) => {
    if (invulnTimer > 0 || finished) return;
    hp -= 1;
    invulnTimer = 1.0;
    sound.playSfx('hit');
    juice.triggerShake(7, 0.28);
    juice.burst(px + pw * 0.5, py + ph * 0.5, spec.palette.hazard, 14);
    juice.floatText(px + pw * 0.5, py - 10, reason, spec.palette.hazard);
    vy = -320;
    options.onScoreChange?.(score, `HP ${Math.max(0, hp)}/3 • ${coinsCollected}/${coins.length} facts`);

    if (hp <= 0) {
      finished = true;
      won = false;
      sound.stopMusic();
      options.onComplete?.({
        score,
        won: false,
        summary: `Out of shields after collecting ${coinsCollected}/${coins.length} insights.`,
      });
    }
  };

  const update = (dt: number) => {
    elapsed += dt;
    juice.update(dt);
    if (paused || finished) return;

    if (coyoteTimer > 0) coyoteTimer = Math.max(0, coyoteTimer - dt);
    if (jumpBufferTimer > 0) jumpBufferTimer = Math.max(0, jumpBufferTimer - dt);
    if (dashTimer > 0) dashTimer = Math.max(0, dashTimer - dt);
    if (dashCooldown > 0) dashCooldown = Math.max(0, dashCooldown - dt);
    if (invulnTimer > 0) invulnTimer = Math.max(0, invulnTimer - dt);

    if (pointerJumpQueued) {
      jumpBufferTimer = 0.11;
      pointerJumpQueued = false;
    }

    // Horizontal movement
    if (dashTimer > 0) {
      vx = facing * 640;
      if (Math.random() < 0.6) {
        juice.burst(px + pw * 0.5, py + ph * 0.5, spec.palette.primary, 2);
      }
    } else {
      let targetVx = 0;
      if (keys.left) {
        targetVx -= moveSpeed;
        facing = -1;
      }
      if (keys.right) {
        targetVx += moveSpeed;
        facing = 1;
      }
      vx = lerp(vx, targetVx, Math.min(1, dt * 16));
    }

    // Jump execution with coyote time & jump buffer
    if (jumpBufferTimer > 0 && coyoteTimer > 0) {
      vy = jumpVelocity;
      onGround = false;
      coyoteTimer = 0;
      jumpBufferTimer = 0;
      sound.playSfx('jump');
      juice.burst(px + pw * 0.5, py + ph, spec.palette.primary, 6);
    }

    // Variable jump height when key released early
    if (!keys.jumpHeld && vy < -160) {
      vy += gravity * 1.4 * dt;
    }

    if (dashTimer <= 0) {
      vy = Math.min(820, vy + gravity * dt);
    }

    const prevY = py;
    px = Math.max(0, px + vx * dt);
    py += vy * dt;

    onGround = false;

    // Ground collisions
    if (vy >= 0 && prevY + ph <= GROUND_Y + 14 && py + ph >= GROUND_Y) {
      const centerX = px + pw * 0.5;
      const onSolidGround = groundSegments.some(
        (seg) => centerX >= seg.x - 4 && centerX <= seg.x + seg.w + 4,
      );
      if (onSolidGround) {
        py = GROUND_Y - ph;
        vy = 0;
        onGround = true;
        coyoteTimer = 0.11;
      }
    }

    // One-way platform landings
    if (vy >= 0) {
      for (const plat of platforms) {
        const horizontallyOver = px + pw - 4 > plat.x && px + 4 < plat.x + plat.w;
        if (horizontallyOver && prevY + ph <= plat.y + 8 && py + ph >= plat.y) {
          py = plat.y - ph;
          vy = 0;
          onGround = true;
          coyoteTimer = 0.11;
          break;
        }
      }
    }

    // Pit fall recovery
    if (py > LOGICAL_HEIGHT + 70) {
      hurtPlayer('Fell into gap!');
      if (!finished) {
        px = Math.max(40, px - 140);
        py = 140;
        vy = 0;
      }
    }

    // Collect coins
    for (const coin of coins) {
      if (coin.collected) continue;
      if (aabbOverlap(px, py, pw, ph, coin.x - coin.r, coin.y - coin.r, coin.r * 2, coin.r * 2)) {
        coin.collected = true;
        coinsCollected += 1;
        score += 100;
        sound.playSfx('collect');
        juice.burst(coin.x, coin.y, spec.palette.accent, 14);
        juice.floatText(coin.x, coin.y - 12, coin.fact, spec.palette.accent);
        options.onTakeaway?.(coin.fact);
        options.onScoreChange?.(score, `HP ${hp}/3 • ${coinsCollected}/${coins.length} facts`);
      }
    }

    // Update hazards
    for (const haz of hazards) {
      haz.x += haz.dir * haz.speed * dt;
      if (haz.x > haz.baseX + haz.patrolRange) {
        haz.x = haz.baseX + haz.patrolRange;
        haz.dir = -1;
      } else if (haz.x < haz.baseX) {
        haz.x = haz.baseX;
        haz.dir = 1;
      }
      if (aabbOverlap(px + 2, py + 2, pw - 4, ph - 4, haz.x, haz.y, haz.w, haz.h)) {
        hurtPlayer(`Hit ${haz.label}!`);
      }
    }

    // Goal flag check
    if (px + pw >= goalX && !finished) {
      finished = true;
      won = true;
      score += 250 + hp * 50;
      sound.stopMusic();
      sound.playSfx('win');
      juice.burst(goalX, GROUND_Y - 50, spec.palette.accent, 28);
      juice.floatText(goalX, GROUND_Y - 90, `${goalLabel} Reached!`, spec.palette.accent);
      options.onScoreChange?.(score, 'Completed!');
      options.onComplete?.({
        score,
        won: true,
        summary: `Cleared ${spec.title} with ${coinsCollected}/${coins.length} insights collected!`,
      });
    }

    // Camera follow
    const targetCam = Math.max(0, Math.min(goalX - 520, px - LOGICAL_WIDTH * 0.34));
    camX = lerp(camX, targetCam, Math.min(1, dt * 8));
  };

  const draw = () => {
    if (!canvasHandle) return;
    const { ctx } = canvasHandle;
    const { palette } = spec;
    const shake = juice.getOffset();

    ctx.save();
    // Sky gradient
    const skyGrad = ctx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT);
    skyGrad.addColorStop(0, palette.bg);
    skyGrad.addColorStop(1, palette.surface);
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    // Layer 1 parallax: distant stars
    ctx.fillStyle = 'rgba(255,255,255,0.32)';
    for (let i = 0; i < 28; i++) {
      const sx = ((i * 97 - camX * 0.08) % LOGICAL_WIDTH + LOGICAL_WIDTH) % LOGICAL_WIDTH;
      const sy = 24 + ((i * 53) % 200);
      ctx.fillRect(sx, sy, (i % 3) + 1, (i % 3) + 1);
    }

    // Layer 2 parallax: distant skyline / mountain silhouettes
    ctx.fillStyle = 'rgba(15,23,42,0.45)';
    const ridgeW = 140;
    const ridgeShift = -(camX * 0.18) % ridgeW;
    for (let x = ridgeShift - ridgeW; x < LOGICAL_WIDTH + ridgeW; x += ridgeW) {
      ctx.beginPath();
      ctx.moveTo(x, GROUND_Y);
      ctx.lineTo(x + ridgeW * 0.35, 220);
      ctx.lineTo(x + ridgeW * 0.65, 265);
      ctx.lineTo(x + ridgeW, GROUND_Y);
      ctx.closePath();
      ctx.fill();
    }

    // Layer 3 parallax: mid-ground cyber pillars + grid
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    const pillarShift = -(camX * 0.38) % 180;
    for (let pxGrid = pillarShift - 180; pxGrid < LOGICAL_WIDTH + 180; pxGrid += 180) {
      ctx.fillRect(pxGrid, 90, 26, GROUND_Y - 90);
      ctx.fillRect(pxGrid - 8, 90, 42, 8);
    }

    ctx.translate(shake.x - camX, shake.y);

    // Draw ground segments with layered top rim & underground strata
    for (const seg of groundSegments) {
      ctx.fillStyle = palette.surface;
      ctx.fillRect(seg.x, GROUND_Y, seg.w, LOGICAL_HEIGHT - GROUND_Y + 40);
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(seg.x, GROUND_Y + 14, seg.w, LOGICAL_HEIGHT - GROUND_Y + 26);
      ctx.fillStyle = palette.primary;
      ctx.fillRect(seg.x, GROUND_Y, seg.w, 5);
      ctx.fillStyle = palette.accent;
      ctx.fillRect(seg.x, GROUND_Y + 5, seg.w, 2);
    }

    // Draw platforms with beveled top edge & rivets
    ctx.font = 'bold 11px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    for (const plat of platforms) {
      drawRoundedRect(ctx, plat.x, plat.y, plat.w, plat.h, 6);
      ctx.fillStyle = plat.tier === 1 ? palette.primary : palette.secondary;
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.fillRect(plat.x + 4, plat.y + 2, plat.w - 8, 3);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillRect(plat.x + 6, plat.y + plat.h - 4, plat.w - 12, 3);
      ctx.fillStyle = palette.text;
      ctx.fillText(plat.label, plat.x + plat.w * 0.5, plat.y - 7);
    }

    // Draw layered crystal coins with halo & inner diamond
    for (const coin of coins) {
      if (coin.collected) continue;
      const bob = Math.sin(elapsed * 4.5 + coin.x * 0.02) * 4;
      const cy = coin.y + bob;
      ctx.beginPath();
      ctx.arc(coin.x, cy, coin.r + 4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(coin.x, cy, coin.r, 0, Math.PI * 2);
      ctx.fillStyle = palette.accent;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = palette.text;
      ctx.stroke();

      // Inner diamond glint
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(coin.x, cy - coin.r * 0.5);
      ctx.lineTo(coin.x + coin.r * 0.4, cy);
      ctx.lineTo(coin.x, cy + coin.r * 0.5);
      ctx.lineTo(coin.x - coin.r * 0.4, cy);
      ctx.closePath();
      ctx.fill();
    }

    // Draw layered patrol drone / spike hazards
    for (const haz of hazards) {
      const pulse = 0.7 + Math.sin(elapsed * 8 + haz.baseX) * 0.3;
      ctx.fillStyle = palette.hazard;
      ctx.beginPath();
      ctx.moveTo(haz.x, haz.y + haz.h);
      ctx.lineTo(haz.x + haz.w * 0.5, haz.y);
      ctx.lineTo(haz.x + haz.w, haz.y + haz.h);
      ctx.closePath();
      ctx.fill();
      // Core eye
      ctx.fillStyle = `rgba(255,255,255,${pulse})`;
      ctx.beginPath();
      ctx.arc(haz.x + haz.w * 0.5, haz.y + haz.h * 0.62, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw Goal Flag
    ctx.fillStyle = palette.text;
    ctx.fillRect(goalX, GROUND_Y - 96, 5, 96);
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(goalX + 5, GROUND_Y - 94);
    ctx.lineTo(goalX + 68, GROUND_Y - 76);
    ctx.lineTo(goalX + 5, GROUND_Y - 58);
    ctx.closePath();
    ctx.fill();
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = palette.text;
    ctx.fillText(goalLabel, goalX + 12, GROUND_Y - 106);

    // Draw layered Player sprite (thruster pack, body, visor, animated legs)
    const blink = invulnTimer > 0 && Math.floor(invulnTimer * 18) % 2 === 0;
    if (!blink) {
      const stride = Math.abs(vx) > 20 && onGround ? Math.sin(elapsed * 18) * 4 : 0;
      // Jetpack / thruster
      ctx.fillStyle = palette.secondary;
      drawRoundedRect(ctx, facing > 0 ? px - 5 : px + pw - 2, py + 7, 7, 15, 3);
      ctx.fill();
      if (dashTimer > 0 || !onGround) {
        ctx.fillStyle = palette.accent;
        ctx.beginPath();
        ctx.arc(facing > 0 ? px - 2 : px + pw + 2, py + 24, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      // Legs
      ctx.fillStyle = palette.text;
      ctx.fillRect(px + 4, py + ph - 6 + stride * 0.4, 6, 6);
      ctx.fillRect(px + pw - 10, py + ph - 6 - stride * 0.4, 6, 6);
      // Main torso & helmet
      drawRoundedRect(ctx, px, py, pw, ph - 4, 7);
      ctx.fillStyle = dashTimer > 0 ? palette.accent : palette.primary;
      ctx.fill();
      ctx.strokeStyle = palette.text;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // Glowing visor
      ctx.fillStyle = palette.bg;
      const visorX = facing > 0 ? px + pw - 12 : px + 3;
      drawRoundedRect(ctx, visorX, py + 6, 9, 7, 2);
      ctx.fill();
      ctx.fillStyle = palette.accent;
      ctx.fillRect(visorX + 2, py + 8, 5, 3);
    }

    juice.draw(ctx);
    ctx.restore();

    // Screen-space HUD
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    drawRoundedRect(ctx, 14, 12, 310, 32, 8);
    ctx.fill();
    ctx.fillStyle = palette.text;
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      `Score: ${score}   •   Facts: ${coinsCollected}/${coins.length}   •   HP: ${'♥'.repeat(Math.max(0, hp))}`,
      26,
      33,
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
      ctx.fillStyle = 'rgba(5, 8, 22, 0.78)';
      drawRoundedRect(ctx, 160, 115, 480, 210, 14);
      ctx.fill();
      ctx.strokeStyle = won ? palette.accent : palette.hazard;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = won ? palette.accent : palette.hazard;
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(won ? 'Synthesis Complete!' : 'Shields Depleted', 400, 165);

      ctx.fillStyle = palette.text;
      ctx.font = '15px system-ui, sans-serif';
      ctx.fillText(`Final Score: ${score}  •  Insights: ${coinsCollected}/${coins.length}`, 400, 206);
      ctx.fillStyle = palette.primary;
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.fillText('Press R or Restart to play again', 400, 270);
    }
    ctx.restore();
  };

  const onPointerDown = () => {
    sound.unlock();
    if (!paused && !finished) {
      pointerJumpQueued = true;
      keys.jumpHeld = true;
    }
  };

  const onPointerUp = () => {
    keys.jumpHeld = false;
  };

  return {
    mount(container: HTMLElement) {
      containerEl = container;
      canvasHandle = createHiDpiCanvas(container);
      resetState();

      canvasHandle.canvas.addEventListener('pointerdown', onPointerDown);
      canvasHandle.canvas.addEventListener('pointerup', onPointerUp);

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
          if (code === 'ArrowUp' || code === 'KeyW' || code === 'Space') {
            keys.jumpHeld = true;
            jumpBufferTimer = 0.11;
            return true;
          }
          if (code === 'ShiftLeft' || code === 'ShiftRight') {
            triggerDash();
            return true;
          }
          return false;
        },
        onKeyUp: (code) => {
          if (code === 'ArrowLeft' || code === 'KeyA') keys.left = false;
          if (code === 'ArrowRight' || code === 'KeyD') keys.right = false;
          if (code === 'ArrowUp' || code === 'KeyW' || code === 'Space') keys.jumpHeld = false;
        },
      });

      touchControls = createTouchControls(container, {
        mode: 'lr-jump',
        jumpLabel: 'JUMP',
        actionLabel: 'DASH',
        onPress: (action) => {
          sound.unlock();
          if (action === 'left') keys.left = true;
          else if (action === 'right') keys.right = true;
          else if (action === 'jump' || action === 'up') {
            keys.jumpHeld = true;
            jumpBufferTimer = 0.11;
          } else if (action === 'action') {
            triggerDash();
          }
        },
        onRelease: (action) => {
          if (action === 'left') keys.left = false;
          else if (action === 'right') keys.right = false;
          else if (action === 'jump' || action === 'up') keys.jumpHeld = false;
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
        sound.startMusic(Math.max(124, spec.bpm || 132), 'arcade');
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
        canvasHandle.canvas.removeEventListener('pointerdown', onPointerDown);
        canvasHandle.canvas.removeEventListener('pointerup', onPointerUp);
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
