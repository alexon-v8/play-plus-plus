import * as THREE from 'three';
import { SoundEngine } from '../audio';
import type { PlayableSpec } from '../types';
import { createLaneRunner2DPreviewEngine } from './laneRunner2dPreview';
import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  attachKeyboardInput,
  clamp,
  createRafLoop,
  createTouchControls,
  lerp,
  pickAt,
  type EngineInstance,
  type EngineOptions,
  type RafLoopHandle,
  type TouchControlsHandle,
} from './types';

interface EventNode {
  time: number;
  lane: 0 | 1 | 2;
  kind: 'orb' | 'low_barrier' | 'high_barrier';
  label: string;
  resolved: boolean;
  mesh: THREE.Object3D;
}

const LANE_X: readonly [number, number, number] = [-2.6, 0, 2.6];

function createProceduralBillboardTexture(
  spec: PlayableSpec,
  title: string,
  subtitle: string,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = spec.palette.surface;
    ctx.fillRect(0, 0, 512, 256);

    ctx.strokeStyle = spec.palette.primary;
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, 492, 236);

    ctx.fillStyle = spec.palette.accent;
    ctx.beginPath();
    ctx.arc(62, 64, 24, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = spec.palette.bg;
    ctx.font = 'bold 22px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((spec.domain || spec.title).charAt(0).toUpperCase(), 62, 65);

    ctx.fillStyle = spec.palette.primary;
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText((spec.domain ?? 'PLAYABLE').toUpperCase().slice(0, 28), 102, 66);

    ctx.fillStyle = spec.palette.text;
    ctx.font = 'bold 28px system-ui, sans-serif';
    ctx.fillText(title.slice(0, 28), 32, 134);

    ctx.fillStyle = spec.palette.secondary;
    ctx.font = '18px system-ui, sans-serif';
    ctx.fillText(subtitle.slice(0, 44), 32, 182);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function isWebGLAvailable(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const testCanvas = document.createElement('canvas');
    const gl =
      testCanvas.getContext('webgl2') ??
      testCanvas.getContext('webgl') ??
      testCanvas.getContext('experimental-webgl');
    return Boolean(gl);
  } catch {
    return false;
  }
}

export function createLaneRunner3DEngine(
  spec: PlayableSpec,
  options: EngineOptions = {},
): EngineInstance {
  let fallbackEngine: EngineInstance | null = null;
  let containerEl: HTMLElement | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  let scene: THREE.Scene | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let rafLoop: RafLoopHandle | null = null;
  let detachKeys: (() => void) | null = null;
  let touchControls: TouchControlsHandle | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let hudEl: HTMLDivElement | null = null;
  let overlayEl: HTMLDivElement | null = null;
  const disposableTextures: THREE.Texture[] = [];
  const sound = new SoundEngine(Boolean(options.muted));

  const speed = Math.max(28, spec.laneRunner?.speed ?? 28);
  const duration = Math.max(18, spec.laneRunner?.durationSeconds ?? 26);

  let playerGroup: THREE.Group | null = null;
  let thrusterFlames: THREE.Mesh[] = [];
  let starField: THREE.Points | null = null;
  let speedLines: THREE.Mesh[] = [];
  let escapePortalGroup: THREE.Group | null = null;
  let escapeRings: THREE.Mesh[] = [];
  let eventNodes: EventNode[] = [];
  let targetLane: 0 | 1 | 2 = 1;
  let visualLaneX = 0;
  let elapsed = 0;
  let jumpTimer = 0;
  let slideTimer = 0;
  let hp = 3;
  let score = 0;
  let invulnTimer = 0;
  let paused = false;
  let finished = false;
  let won = false;
  let disposed = false;

  const updateHud = () => {
    if (!hudEl) return;
    const pct = Math.min(100, Math.round((elapsed / duration) * 100));
    hudEl.textContent = `Score: ${score}  •  HP: ${'♥'.repeat(Math.max(0, hp))}  •  Escape: ${pct}%`;
  };

  const showOverlay = (title: string, detail: string, isWin: boolean) => {
    if (!overlayEl) return;
    overlayEl.style.display = 'flex';
    overlayEl.style.borderColor = isWin ? spec.palette.accent : spec.palette.hazard;
    overlayEl.innerHTML = `
      <div style="font-size:22px;font-weight:800;color:${isWin ? spec.palette.accent : spec.palette.hazard};margin-bottom:8px;">${title}</div>
      <div style="font-size:14px;color:${spec.palette.text};margin-bottom:12px;">${detail}</div>
      <div style="font-size:12px;color:${spec.palette.primary};font-weight:700;">Press R or Restart to run again</div>
    `;
  };

  const hideOverlay = () => {
    if (overlayEl) overlayEl.style.display = 'none';
  };

  const buildScene = () => {
    if (!scene) return;
    for (const node of eventNodes) {
      scene.remove(node.mesh);
    }
    eventNodes = [];

    const cfg = spec.laneRunner;
    const rawEvents =
      cfg && cfg.events.length > 0
        ? cfg.events
        : Array.from({ length: Math.max(22, Math.floor(duration * 0.95)) }, (_, i) => ({
            time: 1.4 + i * ((duration - 2.6) / Math.max(22, Math.floor(duration * 0.95))),
            lane: ((i * 2 + (i % 3)) % 3) as 0 | 1 | 2,
            kind: (i % 3 === 0 ? 'orb' : i % 2 === 0 ? 'low_barrier' : 'high_barrier') as
              | 'orb'
              | 'low_barrier'
              | 'high_barrier',
            label: pickAt(spec.takeaways, i, spec.title).slice(0, 36),
          }));

    const orbCoreGeo = new THREE.OctahedronGeometry(0.48, 0);
    const orbHaloGeo = new THREE.TorusGeometry(0.68, 0.05, 8, 24);
    const orbMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.palette.accent),
      emissive: new THREE.Color(spec.palette.accent),
      emissiveIntensity: 0.7,
      roughness: 0.15,
      metalness: 0.3,
    });
    const orbHaloMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(spec.palette.primary),
    });

    const lowBarGeo = new THREE.BoxGeometry(2.0, 0.45, 0.45);
    const lowPostGeo = new THREE.BoxGeometry(0.2, 0.95, 0.48);
    const lowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.palette.hazard),
      emissive: new THREE.Color(spec.palette.hazard),
      emissiveIntensity: 0.45,
      roughness: 0.3,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.5,
      metalness: 0.6,
    });

    const highBeamGeo = new THREE.BoxGeometry(2.2, 0.42, 0.45);
    const highPillarGeo = new THREE.BoxGeometry(0.18, 2.35, 0.42);
    const highMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.palette.secondary),
      emissive: new THREE.Color(spec.palette.secondary),
      emissiveIntensity: 0.55,
      roughness: 0.25,
    });

    for (const ev of rawEvents) {
      if (ev.time >= duration - 0.8) continue;
      const z = -ev.time * speed;
      const x = LANE_X[ev.lane];
      const group = new THREE.Group();

      if (ev.kind === 'orb') {
        const core = new THREE.Mesh(orbCoreGeo, orbMat);
        const halo = new THREE.Mesh(orbHaloGeo, orbHaloMat);
        halo.rotation.x = Math.PI * 0.35;
        group.add(core, halo);
        group.position.set(x, 1.05, z);
      } else if (ev.kind === 'low_barrier') {
        const bar = new THREE.Mesh(lowBarGeo, lowMat);
        bar.position.y = 0.68;
        const leftPost = new THREE.Mesh(lowPostGeo, darkMetalMat);
        leftPost.position.set(-0.92, 0.47, 0);
        const rightPost = new THREE.Mesh(lowPostGeo, darkMetalMat);
        rightPost.position.set(0.92, 0.47, 0);
        group.add(bar, leftPost, rightPost);
        group.position.set(x, 0, z);
      } else {
        const beam = new THREE.Mesh(highBeamGeo, highMat);
        beam.position.y = 1.85;
        const leftPillar = new THREE.Mesh(highPillarGeo, darkMetalMat);
        leftPillar.position.set(-1.05, 1.18, 0);
        const rightPillar = new THREE.Mesh(highPillarGeo, darkMetalMat);
        rightPillar.position.set(1.05, 1.18, 0);
        group.add(beam, leftPillar, rightPillar);
        group.position.set(x, 0, z);
      }

      scene.add(group);
      eventNodes.push({
        time: ev.time,
        lane: ev.lane,
        kind: ev.kind,
        label: ev.label,
        resolved: false,
        mesh: group,
      });
    }
  };

  const resetState = () => {
    targetLane = 1;
    visualLaneX = 0;
    elapsed = 0;
    jumpTimer = 0;
    slideTimer = 0;
    hp = 3;
    score = 0;
    invulnTimer = 0;
    paused = false;
    finished = false;
    won = false;
    hideOverlay();
    buildScene();
    if (playerGroup) {
      playerGroup.position.set(0, 0.65, 0);
      playerGroup.scale.set(1, 1, 1);
      playerGroup.rotation.set(0, 0, 0);
    }
    if (camera) {
      camera.position.set(0, 4.2, 7.2);
      camera.lookAt(0, 1.2, -10);
    }
    updateHud();
    options.onScoreChange?.(0, 'HP 3/3 • 0%');
    sound.startMusic(Math.max(140, spec.bpm || 144), 'intense');
  };

  const disposeThreeResources = () => {
    for (const tex of disposableTextures) {
      tex.dispose();
    }
    disposableTextures.length = 0;

    if (scene) {
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
          obj.geometry.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat && typeof mat === 'object') {
              const maybeMap = (mat as { map?: THREE.Texture | null }).map;
              if (maybeMap) maybeMap.dispose();
              if ('dispose' in mat && typeof mat.dispose === 'function') {
                mat.dispose();
              }
            }
          }
        }
      });
      scene.clear();
      scene = null;
    }

    if (renderer) {
      renderer.dispose();
      if (renderer.domElement.parentElement) {
        renderer.domElement.parentElement.removeChild(renderer.domElement);
      }
      renderer = null;
    }
    camera = null;
    playerGroup = null;
    thrusterFlames = [];
    starField = null;
    speedLines = [];
    escapePortalGroup = null;
    escapeRings = [];
    eventNodes = [];
  };

  return {
    mount(container: HTMLElement) {
      containerEl = container;
      disposed = false;

      if (!isWebGLAvailable()) {
        fallbackEngine = createLaneRunner2DPreviewEngine(spec, options);
        fallbackEngine.mount(container);
        return;
      }

      try {
        container.innerHTML = '';
        container.style.position = 'relative';
        container.style.overflow = 'hidden';

        const rect = container.getBoundingClientRect();
        const width = Math.max(320, Math.round(rect.width || LOGICAL_WIDTH));
        const height = Math.max(180, Math.round(rect.height || LOGICAL_HEIGHT));

        renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
        renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
        renderer.setSize(width, height, false);
        renderer.domElement.style.display = 'block';
        renderer.domElement.style.width = '100%';
        renderer.domElement.style.height = '100%';
        container.appendChild(renderer.domElement);

        scene = new THREE.Scene();
        const bgColor = new THREE.Color(spec.palette.bg);
        scene.background = bgColor;
        scene.fog = new THREE.FogExp2(bgColor.getHex(), 0.015);

        camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 260);
        camera.position.set(0, 4.2, 7.2);
        camera.lookAt(0, 1.2, -10);

        const ambient = new THREE.AmbientLight(0xffffff, 0.85);
        scene.add(ambient);
        const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
        dirLight.position.set(6, 14, 10);
        scene.add(dirLight);

        // Long highway floor ending at the Black-Hole Escape Portal
        const finishZ = -duration * speed;
        const roadLength = duration * speed + 40;
        const roadGeo = new THREE.PlaneGeometry(9.6, roadLength);
        const roadMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(spec.palette.surface),
          roughness: 0.75,
          metalness: 0.2,
        });
        const road = new THREE.Mesh(roadGeo, roadMat);
        road.rotation.x = -Math.PI / 2;
        road.position.set(0, 0, -roadLength * 0.5 + 20);
        scene.add(road);

        // Glowing neon lane rails + outer guard rails
        const railGeo = new THREE.BoxGeometry(0.14, 0.1, roadLength);
        const railMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(spec.palette.primary) });
        const outerRailMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(spec.palette.accent) });
        for (const rx of [-4.6, -1.3, 1.3, 4.6]) {
          const isOuter = Math.abs(rx) > 4;
          const rail = new THREE.Mesh(railGeo, isOuter ? outerRailMat : railMat);
          rail.position.set(rx, isOuter ? 0.14 : 0.06, -roadLength * 0.5 + 20);
          scene.add(rail);
        }

        // Animated starfield
        const starCount = 700;
        const starPositions = new Float32Array(starCount * 3);
        for (let i = 0; i < starCount; i++) {
          starPositions[i * 3] = (Math.random() - 0.5) * 120;
          starPositions[i * 3 + 1] = 2 + Math.random() * 48;
          starPositions[i * 3 + 2] = -Math.random() * 220;
        }
        const starGeo = new THREE.BufferGeometry();
        starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
        const starMat = new THREE.PointsMaterial({
          color: 0xe2e8f0,
          size: 0.35,
          transparent: true,
          opacity: 0.85,
        });
        starField = new THREE.Points(starGeo, starMat);
        scene.add(starField);

        // Corridor speed lines
        speedLines = [];
        const lineGeo = new THREE.BoxGeometry(0.05, 0.05, 5.5);
        const lineMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(spec.palette.accent),
          transparent: true,
          opacity: 0.55,
        });
        for (let i = 0; i < 28; i++) {
          const line = new THREE.Mesh(lineGeo, lineMat);
          const side = i % 2 === 0 ? -1 : 1;
          line.position.set(side * (5.6 + (i % 4) * 1.4), 0.8 + (i % 5) * 1.1, -i * 6.5);
          scene.add(line);
          speedLines.push(line);
        }

        // Detailed spacecraft / runner mesh with wings, canopy & twin thrusters
        playerGroup = new THREE.Group();
        const hullMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(spec.palette.primary),
          emissive: new THREE.Color(spec.palette.primary),
          emissiveIntensity: 0.3,
          metalness: 0.55,
          roughness: 0.25,
        });
        const wingMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(spec.palette.secondary),
          metalness: 0.45,
          roughness: 0.35,
        });
        const canopyMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(spec.palette.accent),
          emissive: new THREE.Color(spec.palette.accent),
          emissiveIntensity: 0.6,
          roughness: 0.1,
        });
        const fuselage = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.9, 6), hullMat);
        fuselage.rotation.x = -Math.PI / 2;
        const wings = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.12, 0.85), wingMat);
        wings.position.set(0, -0.05, 0.22);
        const canopy = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.3, 0.72), canopyMat);
        canopy.position.set(0, 0.25, -0.1);

        const nozzleGeo = new THREE.CylinderGeometry(0.14, 0.18, 0.35, 8);
        const flameGeo = new THREE.ConeGeometry(0.16, 0.65, 8);
        const flameMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(spec.palette.accent) });
        thrusterFlames = [];
        for (const tx of [-0.42, 0.42]) {
          const nozzle = new THREE.Mesh(nozzleGeo, wingMat);
          nozzle.rotation.x = Math.PI / 2;
          nozzle.position.set(tx, -0.04, 0.78);
          const flame = new THREE.Mesh(flameGeo, flameMat);
          flame.rotation.x = Math.PI / 2;
          flame.position.set(tx, -0.04, 1.18);
          playerGroup.add(nozzle, flame);
          thrusterFlames.push(flame);
        }
        playerGroup.add(fuselage, wings, canopy);
        playerGroup.position.set(0, 0.65, 0);
        scene.add(playerGroup);

        // End-based 100% Black-Hole Escape Portal / Finish Gate
        escapePortalGroup = new THREE.Group();
        escapePortalGroup.position.set(0, 2.8, finishZ);
        const horizon = new THREE.Mesh(
          new THREE.CircleGeometry(3.6, 36),
          new THREE.MeshBasicMaterial({ color: 0x020617, side: THREE.DoubleSide }),
        );
        const ring1 = new THREE.Mesh(
          new THREE.TorusGeometry(3.8, 0.22, 12, 48),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(spec.palette.accent) }),
        );
        const ring2 = new THREE.Mesh(
          new THREE.TorusGeometry(4.5, 0.15, 10, 48),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(spec.palette.primary) }),
        );
        const pylonGeo = new THREE.BoxGeometry(0.55, 6.2, 0.6);
        const pylonMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(spec.palette.secondary),
          emissive: new THREE.Color(spec.palette.secondary),
          emissiveIntensity: 0.4,
        });
        const leftPylon = new THREE.Mesh(pylonGeo, pylonMat);
        leftPylon.position.set(-4.9, 0.2, 0);
        const rightPylon = new THREE.Mesh(pylonGeo, pylonMat);
        rightPylon.position.set(4.9, 0.2, 0);
        escapePortalGroup.add(horizon, ring1, ring2, leftPylon, rightPylon);
        escapeRings = [ring1, ring2];
        scene.add(escapePortalGroup);

        // Trackside billboards with procedural fallback + safe crossOrigin og:image upgrade
        const billboards = spec.laneRunner?.billboards ?? [
          {
            zOffset: 28,
            side: 'left' as const,
            title: spec.title,
            subtitle: spec.subtitle,
            imageUrl: spec.ogImage,
          },
          {
            zOffset: 62,
            side: 'right' as const,
            title: spec.takeaways[0] ?? spec.title,
            subtitle: spec.domain ?? 'Insights',
            imageUrl: spec.ogImage,
          },
        ];

        const boardGeo = new THREE.PlaneGeometry(6.8, 3.4);
        for (const bb of billboards) {
          const procTex = createProceduralBillboardTexture(
            spec,
            bb.title,
            bb.subtitle ?? spec.subtitle,
          );
          disposableTextures.push(procTex);
          const mat = new THREE.MeshBasicMaterial({ map: procTex, side: THREE.DoubleSide });
          const board = new THREE.Mesh(boardGeo, mat);
          const x = bb.side === 'left' ? -8.4 : 8.4;
          board.position.set(x, 2.7, -bb.zOffset);
          board.rotation.y = bb.side === 'left' ? 0.32 : -0.32;
          scene.add(board);

          const imgUrl = bb.imageUrl ?? spec.ogImage;
          if (imgUrl && typeof Image !== 'undefined') {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
              if (disposed || !renderer) return;
              const imgTex = new THREE.Texture(img);
              imgTex.colorSpace = THREE.SRGBColorSpace;
              imgTex.needsUpdate = true;
              disposableTextures.push(imgTex);
              mat.map = imgTex;
              mat.needsUpdate = true;
            };
            img.onerror = () => {
              // Keep procedural canvas texture silently
            };
            img.src = imgUrl;
          }
        }

        // HUD & Overlay elements
        hudEl = document.createElement('div');
        hudEl.style.cssText = `position:absolute;top:12px;left:16px;padding:6px 12px;border-radius:8px;background:rgba(0,0,0,0.55);color:${spec.palette.text};font:bold 13px system-ui,sans-serif;pointer-events:none;`;
        container.appendChild(hudEl);

        overlayEl = document.createElement('div');
        overlayEl.style.cssText = `position:absolute;inset:0;margin:auto;width:380px;height:170px;display:none;flex-direction:column;align-items:center;justify-content:center;text-align:center;border-radius:14px;background:rgba(5,8,22,0.88);border:2px solid ${spec.palette.accent};padding:20px;font-family:system-ui,sans-serif;`;
        container.appendChild(overlayEl);

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            if (!renderer || !camera || !containerEl) return;
            const r = containerEl.getBoundingClientRect();
            const w = Math.max(320, Math.round(r.width || LOGICAL_WIDTH));
            const h = Math.max(180, Math.round(r.height || LOGICAL_HEIGHT));
            renderer.setSize(w, h, false);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
          });
          resizeObserver.observe(container);
        }

        resetState();

        const moveLane = (delta: -1 | 1) => {
          sound.unlock();
          targetLane = Math.max(0, Math.min(2, targetLane + delta)) as 0 | 1 | 2;
        };
        const triggerJump = () => {
          sound.unlock();
          if (jumpTimer <= 0) {
            jumpTimer = 0.52;
            sound.playSfx('jump');
          }
        };
        const triggerSlide = () => {
          sound.unlock();
          slideTimer = 0.52;
          sound.playSfx('flip');
        };

        detachKeys = attachKeyboardInput(container, {
          onKeyDown: (code) => {
            if (code === 'ArrowLeft' || code === 'KeyA') {
              moveLane(-1);
              return true;
            }
            if (code === 'ArrowRight' || code === 'KeyD') {
              moveLane(1);
              return true;
            }
            if (code === 'ArrowUp' || code === 'KeyW' || code === 'Space') {
              triggerJump();
              return true;
            }
            if (code === 'ArrowDown' || code === 'KeyS') {
              triggerSlide();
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
            if (action === 'left') moveLane(-1);
            else if (action === 'right') moveLane(1);
            else if (action === 'up' || action === 'jump') triggerJump();
            else if (action === 'down' || action === 'action') triggerSlide();
          },
        });

        rafLoop = createRafLoop((dt) => {
          if (!renderer || !scene || !camera || !playerGroup) return;
          if (!paused && !finished) {
            elapsed += dt;
            if (jumpTimer > 0) jumpTimer = Math.max(0, jumpTimer - dt);
            if (slideTimer > 0) slideTimer = Math.max(0, slideTimer - dt);
            if (invulnTimer > 0) invulnTimer = Math.max(0, invulnTimer - dt);

            const targetX = LANE_X[targetLane];
            const prevX = visualLaneX;
            visualLaneX = lerp(visualLaneX, targetX, Math.min(1, dt * 15));
            const bankAngle = (prevX - visualLaneX) * 2.2;
            const zPos = -elapsed * speed;
            const jumpY = jumpTimer > 0 ? Math.sin((jumpTimer / 0.52) * Math.PI) * 1.95 : 0;
            const isSliding = slideTimer > 0;

            playerGroup.position.set(visualLaneX, (isSliding ? 0.35 : 0.65) + jumpY, zPos);
            playerGroup.scale.set(1, isSliding ? 0.52 : 1, 1);
            playerGroup.rotation.z = clamp(bankAngle, -0.38, 0.38);

            // Pulse thruster flames
            const flameScale = 0.85 + Math.sin(elapsed * 38) * 0.28;
            for (const flame of thrusterFlames) {
              flame.scale.set(1, flameScale, 1);
            }

            // Keep starfield & speed lines streaming past player
            if (starField) {
              starField.position.z = zPos;
              starField.rotation.z += dt * 0.04;
            }
            for (const line of speedLines) {
              line.position.z += dt * speed * 1.45;
              if (line.position.z > zPos + 8) {
                line.position.z = zPos - 140 - Math.random() * 40;
              }
            }
            if (escapeRings[0] && escapeRings[1]) {
              escapeRings[0].rotation.z += dt * 2.4;
              escapeRings[1].rotation.z -= dt * 1.8;
              escapeRings[1].rotation.x = Math.sin(elapsed * 1.5) * 0.25;
            }

            camera.position.set(visualLaneX * 0.45, 4.2, zPos + 7.2);
            camera.lookAt(visualLaneX * 0.5, 1.2, zPos - 12);

            for (const ev of eventNodes) {
              if (ev.kind === 'orb') {
                ev.mesh.rotation.y += dt * 3.2;
                ev.mesh.rotation.x += dt * 1.4;
              }
              if (ev.resolved) continue;
              if (elapsed >= ev.time - 0.14 && elapsed <= ev.time + 0.14) {
                const laneDist = Math.abs(visualLaneX - LANE_X[ev.lane]);
                if (laneDist < 1.1) {
                  ev.resolved = true;
                  if (ev.kind === 'orb') {
                    ev.mesh.visible = false;
                    score += 120;
                    sound.playSfx('collect');
                    options.onTakeaway?.(ev.label);
                  } else {
                    const dodged =
                      (ev.kind === 'low_barrier' && jumpTimer > 0.05) ||
                      (ev.kind === 'high_barrier' && slideTimer > 0.05);
                    if (dodged) {
                      score += 50;
                      sound.playSfx('flip');
                    } else if (invulnTimer <= 0) {
                      hp -= 1;
                      invulnTimer = 0.85;
                      sound.playSfx('hit');
                      if (hp <= 0) {
                        finished = true;
                        won = false;
                        sound.stopMusic();
                        showOverlay('Shields Down', `Final Score: ${score}`, false);
                        options.onComplete?.({
                          score,
                          won: false,
                          summary: `3D corridor ended with score ${score}.`,
                        });
                      }
                    }
                  }
                  options.onScoreChange?.(score, `HP ${Math.max(0, hp)}/3 • ${Math.round((elapsed / duration) * 100)}%`);
                }
              } else if (elapsed > ev.time + 0.25) {
                ev.resolved = true;
              }
            }

            if (elapsed >= duration && !finished) {
              finished = true;
              won = true;
              score += 300;
              sound.stopMusic();
              sound.playSfx('win');
              showOverlay('Escape Portal Reached!', `100% Cleared • Final Score: ${score}`, true);
              options.onScoreChange?.(score, 'Completed!');
              options.onComplete?.({
                score,
                won: true,
                summary: `Escaped through the 3D portal in ${spec.title} with score ${score}!`,
              });
            }
            updateHud();
          }
          renderer.render(scene, camera);
        });
        rafLoop.start();
      } catch {
        // Fallback cleanly to 2D Canvas preview if WebGL initialization fails
        disposeThreeResources();
        fallbackEngine = createLaneRunner2DPreviewEngine(spec, options);
        fallbackEngine.mount(container);
      }
    },

    restart() {
      if (fallbackEngine) {
        fallbackEngine.restart();
        return;
      }
      resetState();
    },

    pause() {
      if (fallbackEngine) {
        fallbackEngine.pause();
        return;
      }
      paused = true;
      sound.stopMusic();
    },

    resume() {
      if (fallbackEngine) {
        fallbackEngine.resume();
        return;
      }
      if (!paused) return;
      paused = false;
      if (!finished) {
        sound.startMusic(Math.max(140, spec.bpm || 144), 'intense');
      }
    },

    destroy() {
      disposed = true;
      if (fallbackEngine) {
        fallbackEngine.destroy();
        fallbackEngine = null;
        return;
      }
      rafLoop?.stop();
      rafLoop = null;
      detachKeys?.();
      detachKeys = null;
      touchControls?.dispose();
      touchControls = null;
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      disposeThreeResources();
      sound.dispose();
      if (containerEl) {
        containerEl.innerHTML = '';
        containerEl = null;
      }
      hudEl = null;
      overlayEl = null;
    },
  };
}
