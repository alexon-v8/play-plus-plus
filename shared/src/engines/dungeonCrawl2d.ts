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
  type EngineInstance,
  type EngineOptions,
  type HiDpiCanvasHandle,
  type RafLoopHandle,
  type TouchControlsHandle,
} from './types';

interface RoomState {
  id: string;
  title: string;
  summary: string;
  keyLabel: string;
  guardianName: string;
  lockedByLinkLabel?: string;
  isBoss: boolean;
  cleared: boolean;
  keyCollected: boolean;
  doorUnlocked: boolean;
  guardianX: number;
  guardianY: number;
  guardianVx: number;
  guardianVy: number;
  guardianHp: number;
  guardianMaxHp: number;
}

interface Bolt {
  x: number;
  y: number;
  vx: number;
  vy: number;
  fromPlayer: boolean;
  life: number;
}

const ARENA_LEFT = 46;
const ARENA_TOP = 64;
const ARENA_RIGHT = LOGICAL_WIDTH - 46;
const ARENA_BOTTOM = LOGICAL_HEIGHT - 36;

export function createDungeonCrawl2DEngine(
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

  const keys = { up: false, down: false, left: false, right: false };

  let rooms: RoomState[] = [];
  let roomIdx = 0;
  let px = 120;
  let py = 240;
  let dirX = 1;
  let dirY = 0;
  let hp = 4;
  let score = 0;
  let keysHeld = 0;
  let invulnTimer = 0;
  let fireCooldown = 0;
  let bossShootTimer = 0;
  let bolts: Bolt[] = [];
  let paused = false;
  let finished = false;
  let won = false;

  const buildDungeon = () => {
    const cfg = spec.dungeon;
    const rawRooms =
      cfg && cfg.rooms.length > 0
        ? cfg.rooms
        : [
            ...spec.takeaways.slice(0, 3).map((t, i) => ({
              id: `r-${i}`,
              title: `Chamber ${i + 1}`,
              summary: t,
              keyLabel: `Key ${i + 1}`,
              guardianName: `Sentinel ${i + 1}`,
              lockedByLinkLabel: i === 2 ? 'Insight Lock' : undefined,
              isBoss: false,
            })),
            {
              id: 'r-boss',
              title: 'Thesis Sanctum',
              summary: spec.objective,
              keyLabel: 'Master Insight',
              guardianName: cfg?.thesisBoss.name ?? `${spec.title.slice(0, 20)} Boss`,
              isBoss: true,
            },
          ];

    const bossHp = cfg?.thesisBoss.hp ?? 6;
    rooms = rawRooms.map((r, idx) => ({
      id: r.id,
      title: r.title,
      summary: r.summary,
      keyLabel: r.keyLabel,
      guardianName: r.guardianName,
      lockedByLinkLabel: r.lockedByLinkLabel,
      isBoss: Boolean(r.isBoss) || idx === rawRooms.length - 1,
      cleared: false,
      keyCollected: false,
      doorUnlocked: !r.lockedByLinkLabel,
      guardianX: 540,
      guardianY: 230,
      guardianVx: idx % 2 === 0 ? 75 : -75,
      guardianVy: 65,
      guardianHp: r.isBoss || idx === rawRooms.length - 1 ? bossHp : 2,
      guardianMaxHp: r.isBoss || idx === rawRooms.length - 1 ? bossHp : 2,
    }));
  };

  const resetState = () => {
    buildDungeon();
    roomIdx = 0;
    px = 110;
    py = 245;
    dirX = 1;
    dirY = 0;
    hp = 4;
    score = 0;
    keysHeld = 0;
    invulnTimer = 0;
    fireCooldown = 0;
    bossShootTimer = 1.2;
    bolts = [];
    paused = false;
    finished = false;
    won = false;
    juice.clear();
    const first = rooms[0];
    options.onScoreChange?.(0, `Room 1/${rooms.length}: ${first?.title ?? 'Entry'}`);
    sound.startMusic(Math.max(128, spec.bpm || 136), 'boss');
  };

  const shootBolt = (targetX?: number, targetY?: number) => {
    sound.unlock();
    if (paused || finished || fireCooldown > 0) return;
    fireCooldown = 0.24;
    let vx = dirX * 480;
    let vy = dirY * 480;
    if (targetX !== undefined && targetY !== undefined) {
      const dx = targetX - px;
      const dy = targetY - py;
      const dist = Math.hypot(dx, dy) || 1;
      vx = (dx / dist) * 480;
      vy = (dy / dist) * 480;
    }
    bolts.push({ x: px, y: py, vx, vy, fromPlayer: true, life: 1.4 });
    sound.playSfx('shoot');
  };

  const hurtPlayer = () => {
    if (invulnTimer > 0 || finished) return;
    hp -= 1;
    invulnTimer = 0.9;
    sound.playSfx('hit');
    juice.triggerShake(7, 0.25);
    juice.burst(px, py, spec.palette.hazard, 12);
    const room = rooms[roomIdx];
    options.onScoreChange?.(score, `HP ${Math.max(0, hp)}/4 • ${room?.title ?? ''}`);
    if (hp <= 0) {
      finished = true;
      won = false;
      sound.stopMusic();
      options.onComplete?.({
        score,
        won: false,
        summary: `Fallen in ${room?.title ?? 'dungeon'} with score ${score}.`,
      });
    }
  };

  const update = (dt: number) => {
    juice.update(dt);
    if (paused || finished) return;

    const room = rooms[roomIdx];
    if (!room) return;

    if (invulnTimer > 0) invulnTimer = Math.max(0, invulnTimer - dt);
    if (fireCooldown > 0) fireCooldown = Math.max(0, fireCooldown - dt);

    let mx = 0;
    let my = 0;
    if (keys.left) mx -= 1;
    if (keys.right) mx += 1;
    if (keys.up) my -= 1;
    if (keys.down) my += 1;

    if (mx !== 0 || my !== 0) {
      const len = Math.hypot(mx, my);
      dirX = mx / len;
      dirY = my / len;
      px = clamp(px + dirX * 225 * dt, ARENA_LEFT + 16, ARENA_RIGHT - 16);
      py = clamp(py + dirY * 225 * dt, ARENA_TOP + 16, ARENA_BOTTOM - 16);
    }

    // Guardian AI
    if (!room.cleared) {
      const gSpeed = room.isBoss ? 1.35 : 1.0;
      room.guardianX += room.guardianVx * gSpeed * dt;
      room.guardianY += room.guardianVy * gSpeed * dt;

      if (room.guardianX < ARENA_LEFT + 140 || room.guardianX > ARENA_RIGHT - 40) {
        room.guardianVx *= -1;
        room.guardianX = clamp(room.guardianX, ARENA_LEFT + 140, ARENA_RIGHT - 40);
      }
      if (room.guardianY < ARENA_TOP + 36 || room.guardianY > ARENA_BOTTOM - 36) {
        room.guardianVy *= -1;
        room.guardianY = clamp(room.guardianY, ARENA_TOP + 36, ARENA_BOTTOM - 36);
      }

      const gRadius = room.isBoss ? 28 : 18;
      if (Math.hypot(px - room.guardianX, py - room.guardianY) < gRadius + 14) {
        hurtPlayer();
      }

      if (room.isBoss) {
        bossShootTimer -= dt;
        if (bossShootTimer <= 0) {
          bossShootTimer = 1.45;
          const dx = px - room.guardianX;
          const dy = py - room.guardianY;
          const baseAng = Math.atan2(dy, dx);
          for (const offset of [-0.28, 0, 0.28]) {
            const ang = baseAng + offset;
            bolts.push({
              x: room.guardianX,
              y: room.guardianY,
              vx: Math.cos(ang) * 230,
              vy: Math.sin(ang) * 230,
              fromPlayer: false,
              life: 2.8,
            });
          }
        }
      }
    } else if (!room.keyCollected && !room.isBoss) {
      // Insight Key pickup
      if (Math.hypot(px - room.guardianX, py - room.guardianY) < 28) {
        room.keyCollected = true;
        keysHeld += 1;
        score += 120;
        sound.playSfx('collect');
        juice.burst(room.guardianX, room.guardianY, spec.palette.accent, 14);
        juice.floatText(room.guardianX, room.guardianY - 16, room.summary, spec.palette.accent);
        options.onTakeaway?.(room.summary);
        options.onScoreChange?.(score, `Keys: ${keysHeld} • Proceed right`);
      }
    }

    // Update bolts
    for (let i = bolts.length - 1; i >= 0; i--) {
      const b = bolts[i];
      if (!b) continue;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.life -= dt;
      if (
        b.life <= 0 ||
        b.x < ARENA_LEFT ||
        b.x > ARENA_RIGHT ||
        b.y < ARENA_TOP ||
        b.y > ARENA_BOTTOM
      ) {
        bolts.splice(i, 1);
        continue;
      }

      if (b.fromPlayer && !room.cleared) {
        const gRadius = room.isBoss ? 30 : 20;
        if (Math.hypot(b.x - room.guardianX, b.y - room.guardianY) < gRadius) {
          bolts.splice(i, 1);
          room.guardianHp -= 1;
          score += 50;
          juice.burst(room.guardianX, room.guardianY, spec.palette.primary, 10);
          if (room.guardianHp <= 0) {
            room.cleared = true;
            score += room.isBoss ? 400 : 150;
            sound.playSfx(room.isBoss ? 'win' : 'collect');
            juice.triggerShake(6, 0.25);
            juice.floatText(
              room.guardianX,
              room.guardianY - 22,
              room.isBoss ? 'THESIS PROVEN!' : `${room.keyLabel} Dropped!`,
              spec.palette.accent,
            );
            if (room.isBoss) {
              finished = true;
              won = true;
              sound.stopMusic();
              options.onTakeaway?.(room.summary);
              options.onScoreChange?.(score, 'Dungeon Cleared!');
              options.onComplete?.({
                score,
                won: true,
                summary: `Conquered ${spec.title} labyrinth with score ${score}!`,
              });
            } else {
              options.onScoreChange?.(score, `Collect ${room.keyLabel} -> enter next room`);
            }
          }
        }
      } else if (!b.fromPlayer) {
        if (Math.hypot(b.x - px, py - b.y) < 16) {
          bolts.splice(i, 1);
          hurtPlayer();
        }
      }
    }

    // East door transition to next chamber
    const doorY = (ARENA_TOP + ARENA_BOTTOM) * 0.5;
    if (
      room.cleared &&
      roomIdx < rooms.length - 1 &&
      aabbOverlap(px - 14, py - 14, 28, 28, ARENA_RIGHT - 24, doorY - 40, 28, 80)
    ) {
      const nextRoom = rooms[roomIdx + 1];
      if (nextRoom) {
        if (!nextRoom.doorUnlocked && keysHeld > 0) {
          keysHeld -= 1;
          nextRoom.doorUnlocked = true;
          sound.playSfx('flip');
          juice.floatText(ARENA_RIGHT - 80, doorY, 'Unlocked!', spec.palette.accent);
        }
        if (nextRoom.doorUnlocked) {
          roomIdx += 1;
          px = ARENA_LEFT + 44;
          py = doorY;
          bolts = [];
          options.onScoreChange?.(
            score,
            `Room ${roomIdx + 1}/${rooms.length}: ${nextRoom.title}`,
          );
        }
      }
    }
  };

  const draw = () => {
    if (!canvasHandle) return;
    const { ctx } = canvasHandle;
    const { palette } = spec;
    const room = rooms[roomIdx];
    const shake = juice.getOffset();

    ctx.save();
    // Layered crypt / cyber-vault backdrop with parallax depth
    const bgGrad = ctx.createRadialGradient(
      LOGICAL_WIDTH * 0.5,
      LOGICAL_HEIGHT * 0.5,
      40,
      LOGICAL_WIDTH * 0.5,
      LOGICAL_HEIGHT * 0.5,
      LOGICAL_WIDTH * 0.65,
    );
    bgGrad.addColorStop(0, palette.surface);
    bgGrad.addColorStop(1, palette.bg);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    // Subtle parallax rune pillars outside arena
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    for (let i = 0; i < 8; i++) {
      const rx = ((i * 120 - px * 0.06) % LOGICAL_WIDTH + LOGICAL_WIDTH) % LOGICAL_WIDTH;
      ctx.fillRect(rx, 0, 14, LOGICAL_HEIGHT);
    }

    ctx.translate(shake.x, shake.y);

    // Room floor & layered stone walls
    drawRoundedRect(
      ctx,
      ARENA_LEFT,
      ARENA_TOP,
      ARENA_RIGHT - ARENA_LEFT,
      ARENA_BOTTOM - ARENA_TOP,
      10,
    );
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 4;
    ctx.stroke();

    // Tiled floor grid (vertical & horizontal)
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let x = ARENA_LEFT + 48; x < ARENA_RIGHT; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, ARENA_TOP);
      ctx.lineTo(x, ARENA_BOTTOM);
      ctx.stroke();
    }
    for (let y = ARENA_TOP + 48; y < ARENA_BOTTOM; y += 48) {
      ctx.beginPath();
      ctx.moveTo(ARENA_LEFT, y);
      ctx.lineTo(ARENA_RIGHT, y);
      ctx.stroke();
    }

    // Flickering wall sconces
    const flicker = 0.55 + Math.sin(animTime * 11) * 0.2;
    for (const sx of [ARENA_LEFT + 90, LOGICAL_WIDTH * 0.5, ARENA_RIGHT - 90]) {
      ctx.fillStyle = `rgba(251, 191, 36, ${flicker * 0.22})`;
      ctx.beginPath();
      ctx.arc(sx, ARENA_TOP + 8, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.accent;
      ctx.beginPath();
      ctx.arc(sx, ARENA_TOP + 6, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    if (room) {
      // East exit door
      if (roomIdx < rooms.length - 1) {
        const doorY = (ARENA_TOP + ARENA_BOTTOM) * 0.5;
        ctx.fillStyle = room.cleared ? palette.accent : palette.hazard;
        ctx.fillRect(ARENA_RIGHT - 8, doorY - 36, 12, 72);
        if (room.cleared) {
          ctx.font = 'bold 11px system-ui, sans-serif';
          ctx.fillStyle = palette.accent;
          ctx.textAlign = 'right';
          ctx.fillText('NEXT →', ARENA_RIGHT - 14, doorY - 42);
        }
      }

      // Layered Guardian / Boss or Glowing Insight Key
      if (!room.cleared) {
        const r = room.isBoss ? 26 : 18;
        // Rotating aura ring
        ctx.save();
        ctx.translate(room.guardianX, room.guardianY);
        ctx.rotate(animTime * (room.isBoss ? 2.2 : 1.4));
        ctx.strokeStyle = room.isBoss ? palette.accent : palette.primary;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, r + 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Body & armored core
        ctx.beginPath();
        ctx.arc(room.guardianX, room.guardianY, r, 0, Math.PI * 2);
        ctx.fillStyle = room.isBoss ? palette.hazard : palette.secondary;
        ctx.fill();
        ctx.strokeStyle = palette.text;
        ctx.lineWidth = 2;
        ctx.stroke();

        // Glowing eyes
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(room.guardianX - r * 0.45, room.guardianY - 4, 5, 5);
        ctx.fillRect(room.guardianX + r * 0.18, room.guardianY - 4, 5, 5);

        ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = palette.text;
        ctx.fillText(
          `${room.guardianName} (${room.guardianHp}/${room.guardianMaxHp})`,
          room.guardianX,
          room.guardianY - r - 12,
        );
      } else if (!room.keyCollected && !room.isBoss) {
        const pulse = 12 + Math.sin(animTime * 6) * 2;
        ctx.beginPath();
        ctx.arc(room.guardianX, room.guardianY, pulse + 4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(room.guardianX, room.guardianY, 12, 0, Math.PI * 2);
        ctx.fillStyle = palette.accent;
        ctx.fill();
        ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = palette.accent;
        ctx.fillText(room.keyLabel, room.guardianX, room.guardianY - 18);
      }

      // Room summary subtitle at bottom
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      ctx.fillText(
        pickAt([room.summary], 0, spec.title).slice(0, 78),
        LOGICAL_WIDTH * 0.5,
        LOGICAL_HEIGHT - 14,
      );
    }

    // Bolts with glow trail
    for (const b of bolts) {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.fromPlayer ? 8 : 9, 0, Math.PI * 2);
      ctx.fillStyle = b.fromPlayer ? 'rgba(56,189,248,0.22)' : 'rgba(244,63,94,0.22)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.fromPlayer ? 5 : 6, 0, Math.PI * 2);
      ctx.fillStyle = b.fromPlayer ? palette.accent : palette.hazard;
      ctx.fill();
    }

    // Layered Player sprite (hood/cloak, armor, visor, energy emitter)
    const blink = invulnTimer > 0 && Math.floor(invulnTimer * 16) % 2 === 0;
    if (!blink) {
      // Cloak shadow
      ctx.beginPath();
      ctx.arc(px - dirX * 4, py - dirY * 4, 15, 0, Math.PI * 2);
      ctx.fillStyle = palette.secondary;
      ctx.fill();
      // Main body
      ctx.beginPath();
      ctx.arc(px, py, 14, 0, Math.PI * 2);
      ctx.fillStyle = palette.primary;
      ctx.fill();
      ctx.strokeStyle = palette.text;
      ctx.lineWidth = 2;
      ctx.stroke();
      // Visor dot
      ctx.beginPath();
      ctx.arc(px + dirX * 6, py + dirY * 6, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = palette.accent;
      ctx.fill();
      // Energy staff / emitter
      ctx.beginPath();
      ctx.moveTo(px + dirX * 8, py + dirY * 8);
      ctx.lineTo(px + dirX * 22, py + dirY * 22);
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }

    juice.draw(ctx);

    // Top HUD
    ctx.fillStyle = palette.text;
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      `Chamber ${roomIdx + 1}/${rooms.length}: ${room?.title ?? ''}  •  Score: ${score}  •  Keys: ${keysHeld}  •  HP: ${'♥'.repeat(Math.max(0, hp))}`,
      20,
      36,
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
      ctx.fillText(won ? 'Thesis Sanctum Conquered!' : 'Expedition Fallen', 400, 175);
      ctx.fillStyle = palette.text;
      ctx.font = '15px system-ui, sans-serif';
      ctx.fillText(`Final Score: ${score}`, 400, 214);
      ctx.fillStyle = palette.primary;
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.fillText('Press R or Restart to enter again', 400, 260);
    }

    ctx.restore();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!canvasHandle) return;
    const rect = canvasHandle.canvas.getBoundingClientRect();
    const lx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * LOGICAL_WIDTH;
    const ly = ((e.clientY - rect.top) / Math.max(1, rect.height)) * LOGICAL_HEIGHT;
    shootBolt(lx, ly);
  };

  return {
    mount(container: HTMLElement) {
      containerEl = container;
      canvasHandle = createHiDpiCanvas(container);
      resetState();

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
          if (code === 'ArrowUp' || code === 'KeyW') {
            keys.up = true;
            return true;
          }
          if (code === 'ArrowDown' || code === 'KeyS') {
            keys.down = true;
            return true;
          }
          if (code === 'Space') {
            shootBolt();
            return true;
          }
          return false;
        },
        onKeyUp: (code) => {
          if (code === 'ArrowLeft' || code === 'KeyA') keys.left = false;
          if (code === 'ArrowRight' || code === 'KeyD') keys.right = false;
          if (code === 'ArrowUp' || code === 'KeyW') keys.up = false;
          if (code === 'ArrowDown' || code === 'KeyS') keys.down = false;
        },
      });

      touchControls = createTouchControls(container, {
        mode: 'dpad-action',
        actionLabel: 'FIRE',
        onPress: (action) => {
          sound.unlock();
          if (action === 'left') keys.left = true;
          else if (action === 'right') keys.right = true;
          else if (action === 'up') keys.up = true;
          else if (action === 'down') keys.down = true;
          else if (action === 'action') shootBolt();
        },
        onRelease: (action) => {
          if (action === 'left') keys.left = false;
          else if (action === 'right') keys.right = false;
          else if (action === 'up') keys.up = false;
          else if (action === 'down') keys.down = false;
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
        sound.startMusic(Math.max(128, spec.bpm || 136), 'boss');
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
