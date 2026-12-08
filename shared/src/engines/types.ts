import type { EngineInstance, EngineOptions } from '../types';

export type { EngineInstance, EngineOptions };

export const LOGICAL_WIDTH = 800;
export const LOGICAL_HEIGHT = 450;

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function aabbOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

export function pickAt<T>(arr: readonly T[], index: number, fallback: T): T {
  if (arr.length === 0) return fallback;
  const idx = ((index % arr.length) + arr.length) % arr.length;
  const item = arr[idx];
  return item !== undefined ? item : fallback;
}

export function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 3,
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

export interface HiDpiCanvasHandle {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  dispose: () => void;
}

export function createHiDpiCanvas(container: HTMLElement): HiDpiCanvasHandle {
  container.innerHTML = '';
  const canvas = document.createElement('canvas');
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.outline = 'none';
  canvas.style.userSelect = 'none';
  container.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context');
  }

  const updateSize = () => {
    const rect = container.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || LOGICAL_WIDTH));
    const cssH = Math.max(180, Math.round(rect.height || LOGICAL_HEIGHT));
    const dpr = Math.min(2, typeof globalThis.devicePixelRatio === 'number' ? globalThis.devicePixelRatio || 1 : 1);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform((cssW * dpr) / LOGICAL_WIDTH, 0, 0, (cssH * dpr) / LOGICAL_HEIGHT, 0, 0);
  };

  updateSize();

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => updateSize());
    observer.observe(container);
  }

  const onResize = () => updateSize();
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onResize);
  }

  return {
    canvas,
    ctx,
    dispose: () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onResize);
      }
      if (canvas.parentElement === container) {
        container.removeChild(canvas);
      }
    },
  };
}

export function attachKeyboardInput(
  container: HTMLElement,
  handlers: {
    onKeyDown: (code: string, e: KeyboardEvent) => boolean;
    onKeyUp: (code: string, e: KeyboardEvent) => void;
  },
): () => void {
  const inShadow =
    typeof ShadowRoot !== 'undefined' && container.getRootNode() instanceof ShadowRoot;

  if (inShadow) {
    if (container.tabIndex < 0) container.tabIndex = 0;
    container.style.outline = 'none';
    const focusContainer = () => {
      try {
        container.focus({ preventScroll: true });
      } catch {
        // Ignore focus failure
      }
    };
    focusContainer();

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      const handled = handlers.onKeyDown(e.code, e);
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      handlers.onKeyUp(e.code, e);
    };

    container.addEventListener('pointerdown', focusContainer);
    container.addEventListener('keydown', onKeyDown);
    container.addEventListener('keyup', onKeyUp);

    return () => {
      container.removeEventListener('pointerdown', focusContainer);
      container.removeEventListener('keydown', onKeyDown);
      container.removeEventListener('keyup', onKeyUp);
    };
  }

  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
    ) {
      return;
    }
    const handled = handlers.onKeyDown(e.code, e);
    if (handled) {
      e.preventDefault();
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    handlers.onKeyUp(e.code, e);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
  }

  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    }
  };
}

export interface RafLoopHandle {
  start: () => void;
  stop: () => void;
  isRunning: () => boolean;
}

export function createRafLoop(onFrame: (dt: number) => void): RafLoopHandle {
  let rafId = 0;
  let running = false;
  let lastTime = 0;

  const step = (now: number) => {
    if (!running) return;
    const rawDt = lastTime === 0 ? 1 / 60 : (now - lastTime) / 1000;
    lastTime = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    onFrame(dt);
    if (running) {
      rafId = requestAnimationFrame(step);
    }
  };

  return {
    start: () => {
      if (running) return;
      running = true;
      lastTime = 0;
      rafId = requestAnimationFrame(step);
    },
    stop: () => {
      running = false;
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    },
    isRunning: () => running,
  };
}

export type TouchControlAction = 'left' | 'right' | 'up' | 'down' | 'jump' | 'action';

export interface TouchControlsOptions {
  mode: 'dpad-action' | 'lr-jump' | 'swipe-lanes' | 'tap-only';
  actionLabel?: string;
  jumpLabel?: string;
  onPress: (action: TouchControlAction) => void;
  onRelease?: (action: TouchControlAction) => void;
  alwaysShow?: boolean;
}

export interface TouchControlsHandle {
  dispose: () => void;
  setVisible: (visible: boolean) => void;
}

function isTouchCapable(container: HTMLElement): boolean {
  if (typeof window === 'undefined') return false;
  if ('ontouchstart' in window) return true;
  if (typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0) return true;
  if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) {
    return true;
  }
  return container.clientWidth > 0 && container.clientWidth <= 640;
}

export function createTouchControls(
  container: HTMLElement,
  options: TouchControlsOptions,
): TouchControlsHandle {
  if (typeof document === 'undefined') {
    return { dispose: () => {}, setVisible: () => {} };
  }

  const computedPos =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(container).position
      : container.style.position;
  if (!computedPos || computedPos === 'static') {
    container.style.position = 'relative';
  }

  const overlay = document.createElement('div');
  overlay.setAttribute('data-playpp-touch', 'true');
  overlay.style.position = 'absolute';
  overlay.style.inset = '0';
  overlay.style.zIndex = '20';
  overlay.style.pointerEvents = 'none';
  overlay.style.display = options.alwaysShow || isTouchCapable(container) ? 'flex' : 'none';
  overlay.style.justifyContent = 'space-between';
  overlay.style.alignItems = 'flex-end';
  overlay.style.padding = '12px';
  overlay.style.boxSizing = 'border-box';
  overlay.style.touchAction = 'none';
  overlay.style.userSelect = 'none';

  const cleanups: Array<() => void> = [];
  const activeCounts = new Map<TouchControlAction, number>();

  const triggerPress = (action: TouchControlAction) => {
    const count = activeCounts.get(action) ?? 0;
    activeCounts.set(action, count + 1);
    if (count === 0) {
      options.onPress(action);
    }
  };

  const triggerRelease = (action: TouchControlAction) => {
    const count = activeCounts.get(action) ?? 0;
    if (count <= 1) {
      activeCounts.set(action, 0);
      options.onRelease?.(action);
    } else {
      activeCounts.set(action, count - 1);
    }
  };

  const makeButton = (
    label: string,
    action: TouchControlAction,
    size = 48,
    accent = false,
  ): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.setAttribute('aria-label', action);
    btn.style.pointerEvents = 'auto';
    btn.style.width = `${size}px`;
    btn.style.height = `${size}px`;
    btn.style.borderRadius = '999px';
    btn.style.border = accent ? '1.5px solid rgba(56, 189, 248, 0.85)' : '1.5px solid rgba(255, 255, 255, 0.35)';
    btn.style.background = accent ? 'rgba(56, 189, 248, 0.28)' : 'rgba(15, 23, 42, 0.55)';
    btn.style.color = '#f8fafc';
    btn.style.fontWeight = '700';
    btn.style.fontSize = size >= 54 ? '13px' : '15px';
    btn.style.fontFamily = 'system-ui, -apple-system, sans-serif';
    btn.style.display = 'inline-flex';
    btn.style.alignItems = 'center';
    btn.style.justifyContent = 'center';
    btn.style.touchAction = 'none';
    btn.style.userSelect = 'none';
    btn.style.backdropFilter = 'blur(4px)';
    btn.style.cursor = 'pointer';
    btn.style.padding = '0';

    const pressedPointers = new Set<number>();

    const onDown = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (pressedPointers.has(e.pointerId)) return;
      pressedPointers.add(e.pointerId);
      btn.style.transform = 'scale(0.93)';
      btn.style.opacity = '0.95';
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported
      }
      triggerPress(action);
    };

    const onUp = (e: PointerEvent) => {
      if (!pressedPointers.has(e.pointerId)) return;
      pressedPointers.delete(e.pointerId);
      btn.style.transform = '';
      btn.style.opacity = '';
      triggerRelease(action);
    };

    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('pointerup', onUp);
    btn.addEventListener('pointercancel', onUp);
    btn.addEventListener('pointerleave', onUp);

    cleanups.push(() => {
      btn.removeEventListener('pointerdown', onDown);
      btn.removeEventListener('pointerup', onUp);
      btn.removeEventListener('pointercancel', onUp);
      btn.removeEventListener('pointerleave', onUp);
    });

    return btn;
  };

  const leftGroup = document.createElement('div');
  leftGroup.style.display = 'flex';
  leftGroup.style.gap = '8px';
  leftGroup.style.alignItems = 'center';
  leftGroup.style.pointerEvents = 'none';

  const rightGroup = document.createElement('div');
  rightGroup.style.display = 'flex';
  rightGroup.style.gap = '8px';
  rightGroup.style.alignItems = 'center';
  rightGroup.style.pointerEvents = 'none';

  if (options.mode === 'lr-jump') {
    leftGroup.appendChild(makeButton('◀', 'left', 48));
    leftGroup.appendChild(makeButton('▶', 'right', 48));
    rightGroup.appendChild(makeButton(options.actionLabel ?? '⚡', 'action', 46));
    rightGroup.appendChild(makeButton(options.jumpLabel ?? 'JUMP', 'jump', 56, true));
  } else if (options.mode === 'dpad-action') {
    const grid = document.createElement('div');
    grid.style.display = 'grid';
    grid.style.gridTemplateColumns = 'repeat(3, 42px)';
    grid.style.gridTemplateRows = 'repeat(2, 42px)';
    grid.style.gap = '4px';
    grid.style.pointerEvents = 'none';

    const spacer1 = document.createElement('div');
    const spacer2 = document.createElement('div');
    const upBtn = makeButton('▲', 'up', 42);
    const leftBtn = makeButton('◀', 'left', 42);
    const downBtn = makeButton('▼', 'down', 42);
    const rightBtn = makeButton('▶', 'right', 42);

    grid.append(spacer1, upBtn, spacer2, leftBtn, downBtn, rightBtn);
    leftGroup.appendChild(grid);
    rightGroup.appendChild(makeButton(options.actionLabel ?? 'FIRE', 'action', 58, true));
  } else if (options.mode === 'swipe-lanes') {
    leftGroup.appendChild(makeButton('◀', 'left', 48));
    leftGroup.appendChild(makeButton('▶', 'right', 48));
    rightGroup.appendChild(makeButton('▼', 'down', 46));
    rightGroup.appendChild(makeButton(options.jumpLabel ?? '▲', 'up', 54, true));

    let swipeStartX = 0;
    let swipeStartY = 0;
    let swipePointerId: number | null = null;
    const onSwipeDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest('button')) return;
      swipePointerId = e.pointerId;
      swipeStartX = e.clientX;
      swipeStartY = e.clientY;
    };
    const onSwipeUp = (e: PointerEvent) => {
      if (swipePointerId !== e.pointerId) return;
      swipePointerId = null;
      const dx = e.clientX - swipeStartX;
      const dy = e.clientY - swipeStartY;
      if (Math.abs(dx) < 28 && Math.abs(dy) < 28) return;
      const action: TouchControlAction =
        Math.abs(dx) >= Math.abs(dy)
          ? dx > 0
            ? 'right'
            : 'left'
          : dy > 0
            ? 'down'
            : 'up';
      options.onPress(action);
      options.onRelease?.(action);
    };
    container.addEventListener('pointerdown', onSwipeDown);
    container.addEventListener('pointerup', onSwipeUp);
    container.addEventListener('pointercancel', onSwipeUp);
    cleanups.push(() => {
      container.removeEventListener('pointerdown', onSwipeDown);
      container.removeEventListener('pointerup', onSwipeUp);
      container.removeEventListener('pointercancel', onSwipeUp);
    });
  } else {
    rightGroup.appendChild(makeButton(options.jumpLabel ?? 'JUMP', 'jump', 60, true));
  }

  overlay.appendChild(leftGroup);
  overlay.appendChild(rightGroup);
  container.appendChild(overlay);

  return {
    setVisible: (visible: boolean) => {
      overlay.style.display = visible ? 'flex' : 'none';
    },
    dispose: () => {
      for (const fn of cleanups) fn();
      if (overlay.parentElement === container) {
        container.removeChild(overlay);
      }
    },
  };
}
