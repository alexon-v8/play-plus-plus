import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { Socket } from 'node:net';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const E2E_DIR = path.join(ROOT, 'tests', 'e2e');

export type TestStatus = 'PASS' | 'FAIL' | 'PENDING_APP';
export type TierId = 1 | 2 | 3 | 4;
export type FeatureId =
  | 'F01' | 'F02' | 'F03' | 'F04' | 'F05' | 'F06' | 'F07' | 'F08' | 'F09' | 'F10' | 'F11'
  | 'F12' | 'F13' | 'F14' | 'F15' | 'F16' | 'F17' | 'F18' | 'F19' | 'F20' | 'F21' | 'F22';

export type ProbeId =
  | 'PROBE_ROOT'
  | 'PROBE_SHARED_SRC'
  | 'PROBE_DESKTOP_SRC'
  | 'PROBE_DESKTOP_DIST'
  | 'PROBE_WEB_SRC'
  | 'PROBE_WEB_DIST'
  | 'PROBE_EXT_DIST'
  | 'PROBE_ALL_BUILT';

export interface TestContext {
  timeoutMs: number;
  strict: boolean;
  probes: Record<ProbeId, boolean>;
}

export interface TestCase {
  id: string;
  tier: TierId;
  feature: FeatureId;
  features?: FeatureId[];
  title: string;
  requires?: ProbeId[];
  run: (ctx: TestContext) => Promise<void> | void;
}

export interface TestResult {
  id: string;
  tier: TierId;
  feature: FeatureId;
  title: string;
  status: TestStatus;
  durationMs: number;
  message?: string;
}

export class PendingAppError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PendingAppError';
  }
}

export function pendingApp(reason: string): never {
  throw new PendingAppError(reason);
}

export function exists(...rel: string[]): boolean {
  return fs.existsSync(path.join(ROOT, ...rel));
}

export function readJson<T = unknown>(...rel: string[]): T {
  const full = path.join(ROOT, ...rel);
  return JSON.parse(fs.readFileSync(full, 'utf8')) as T;
}

export function findDesktopCompiledEntry(name: 'main' | 'preload' | 'fetcher' | 'library'): string | null {
  const candidates = [
    path.join(ROOT, 'desktop', 'dist-electron', `${name}.js`),
    path.join(ROOT, 'desktop', 'dist-electron', `${name}.cjs`),
    path.join(ROOT, 'desktop', 'dist-electron', `${name}.mjs`),
    path.join(ROOT, 'desktop', 'dist-electron', 'electron', `${name}.js`),
    path.join(ROOT, 'desktop', 'dist-electron', 'electron', `${name}.cjs`),
    path.join(ROOT, 'desktop', 'dist-electron', 'electron', `${name}.mjs`),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function getProbes(): Record<ProbeId, boolean> {
  const hasRoot =
    exists('package.json') &&
    exists('tsconfig.base.json') &&
    exists('shared', 'package.json');

  const hasSharedDeps =
    exists('node_modules', 'lz-string') ||
    exists('shared', 'node_modules', 'lz-string');

  const hasSharedSrc =
    hasRoot &&
    exists('shared', 'src', 'index.ts') &&
    exists('shared', 'src', 'engines', 'engines2d.ts') &&
    exists('shared', 'src', 'engines', 'index.ts') &&
    hasSharedDeps;

  const hasDesktopSrc =
    exists('desktop', 'package.json') &&
    exists('desktop', 'electron', 'main.ts') &&
    exists('desktop', 'electron', 'preload.ts') &&
    exists('desktop', 'electron', 'fetcher.ts') &&
    exists('desktop', 'electron', 'library.ts');

  const hasDesktopDist =
    exists('desktop', 'dist', 'index.html') &&
    findDesktopCompiledEntry('main') !== null &&
    findDesktopCompiledEntry('preload') !== null;

  const hasWebSrc =
    exists('web', 'package.json') &&
    exists('web', 'vite.config.ts');

  const hasWebDist = exists('web', 'dist', 'index.html');

  const hasExtDist =
    exists('extension', 'dist', 'manifest.json') &&
    exists('extension', 'dist', 'content.js') &&
    exists('extension', 'dist', 'popup.html');

  const hasAllBuilt =
    hasRoot &&
    hasSharedSrc &&
    hasDesktopDist &&
    hasWebDist &&
    hasExtDist;

  return {
    PROBE_ROOT: hasRoot,
    PROBE_SHARED_SRC: hasSharedSrc,
    PROBE_DESKTOP_SRC: hasDesktopSrc,
    PROBE_DESKTOP_DIST: hasDesktopDist,
    PROBE_WEB_SRC: hasWebSrc,
    PROBE_WEB_DIST: hasWebDist,
    PROBE_EXT_DIST: hasExtDist,
    PROBE_ALL_BUILT: hasAllBuilt,
  };
}

export function probeMissingReason(probe: ProbeId): string {
  switch (probe) {
    case 'PROBE_ROOT':
      return 'Root monorepo files (package.json, tsconfig.base.json, shared/package.json) not present yet';
    case 'PROBE_SHARED_SRC':
      return '@make-it-playable/shared source or dependencies (lz-string) not present yet';
    case 'PROBE_DESKTOP_SRC':
      return 'desktop/ source files not present yet';
    case 'PROBE_DESKTOP_DIST':
      return 'desktop/dist or desktop/dist-electron not built yet';
    case 'PROBE_WEB_SRC':
      return 'web/ source files not present yet';
    case 'PROBE_WEB_DIST':
      return 'web/dist not built yet';
    case 'PROBE_EXT_DIST':
      return 'extension/dist not built yet';
    case 'PROBE_ALL_BUILT':
      return 'Full monorepo builds (shared, desktop, web, extension) not all present yet';
  }
}

const tempCleanupPaths = new Set<string>();

export function registerTempCleanup(target: string): void {
  tempCleanupPaths.add(target);
}

export function cleanupRegisteredTempPaths(): void {
  for (const target of tempCleanupPaths) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      // Ignore best-effort cleanup errors
    }
  }
  tempCleanupPaths.clear();
}

export function createScopedTempDir(prefix: string): string {
  const base = path.join(E2E_DIR, `.tmp-${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(base, { recursive: true });
  registerTempCleanup(base);
  return base;
}

export function removeScopedTempDir(dir: string): void {
  tempCleanupPaths.delete(dir);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  } catch {
    // Ignore cleanup errors
  }
}

const sharedModuleCache = new Map<string, Record<string, unknown>>();

export async function loadShared(subpath: '.' | './engines-2d' | './engines'): Promise<Record<string, any>> {
  const cached = sharedModuleCache.get(subpath);
  if (cached) return cached;

  const pkgPath = path.join(ROOT, 'shared', 'package.json');
  if (!fs.existsSync(pkgPath)) {
    pendingApp('shared/package.json not present');
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { exports?: Record<string, string | { default?: string; import?: string }> };
  const exp = pkg.exports?.[subpath];
  const relEntry =
    typeof exp === 'string'
      ? exp
      : exp?.import ?? exp?.default ?? (subpath === '.' ? './src/index.ts' : subpath === './engines-2d' ? './src/engines/engines2d.ts' : './src/engines/index.ts');
  const fullEntry = path.resolve(ROOT, 'shared', relEntry);
  if (!fs.existsSync(fullEntry)) {
    pendingApp(`Shared entry missing: ${relEntry}`);
  }

  try {
    const mod = (await import(pathToFileURL(fullEntry).href)) as Record<string, unknown>;
    sharedModuleCache.set(subpath, mod);
    return mod;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Fallback when running under bare Node strip-types if shared imports TS interfaces without `import type`
    if (msg.includes('does not provide an export named') || msg.includes('ERR_UNKNOWN_FILE_EXTENSION')) {
      const esbuildCandidate = path.join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js');
      if (fs.existsSync(esbuildCandidate)) {
        const esbuild = (await import(pathToFileURL(esbuildCandidate).href)) as {
          build: (opts: Record<string, unknown>) => Promise<unknown>;
        };
        const tmpDir = createScopedTempDir('shared-bundle');
        const outFile = path.join(tmpDir, `${subpath.replace(/[^a-z0-9]/gi, '_')}.mjs`);
        await esbuild.build({
          entryPoints: [fullEntry],
          outfile: outFile,
          bundle: true,
          format: 'esm',
          platform: 'node',
          packages: 'external',
        });
        const mod = (await import(pathToFileURL(outFile).href)) as Record<string, unknown>;
        sharedModuleCache.set(subpath, mod);
        return mod;
      }
    }
    throw err;
  }
}

export function evalMathExpr(mod: Record<string, any>, expr: string, vars: Record<string, number> = {}): number {
  const parse = mod.parseMathExpression as (s: string) => unknown;
  const evaluate = mod.evaluateMathAst as (ast: unknown, vars?: Record<string, number>) => number;
  if (typeof parse !== 'function' || typeof evaluate !== 'function') {
    throw new Error('parseMathExpression / evaluateMathAst not exported');
  }
  const ast = parse(expr);
  if (ast && typeof ast === 'object' && 'ok' in ast && (ast as { ok: boolean }).ok === false) {
    throw new Error(String((ast as { error?: string }).error ?? 'Parse failed'));
  }
  const node = ast && typeof ast === 'object' && 'ast' in ast ? (ast as { ast: unknown }).ast : ast;
  return evaluate(node, vars);
}

export function getPaletteFromSpec(spec: Record<string, any>): Record<string, string> | undefined {
  return (spec?.palette ?? spec?.theme?.palette) as Record<string, string> | undefined;
}

export function getMoodFromSpecOrTheme(obj: Record<string, any>): string | undefined {
  return (obj?.mood ?? obj?.theme?.mood) as string | undefined;
}

export interface Canvas2DCall {
  op: string;
  args: unknown[];
}

export interface AudioSpy {
  createOscillatorCount: number;
  createGainCount: number;
  oscStartCount: number;
  oscStopCount: number;
  resumeCount: number;
  closeCount: number;
  gainValues: number[];
}

export interface DomHarness {
  container: any;
  canvasCalls: Canvas2DCall[];
  webglCalls: string[];
  svgElements: any[];
  audioCalls: AudioSpy;
  activeRafCount: () => number;
  listenerCount: () => number;
  stepFrames: (count: number, dtMs?: number) => void;
  dispatchKey: (key: string, type?: 'keydown' | 'keyup', extra?: Record<string, unknown>) => void;
  setContainerSize: (width: number, height: number) => void;
  cleanup: () => void;
}

export function installDomHarness(options: {
  webgl?: boolean;
  width?: number;
  height?: number;
  audioRejectResume?: boolean;
  disableAudio?: boolean;
} = {}): DomHarness {
  const webglEnabled = options.webgl ?? false;
  let width = options.width ?? 800;
  let height = options.height ?? 600;

  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (key: string, val: unknown): void => {
    if (!savedDescriptors.has(key)) {
      savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: val,
    });
  };

  const canvasCalls: Canvas2DCall[] = [];
  const webglCalls: string[] = [];
  const svgElements: any[] = [];
  const audioCalls: AudioSpy = {
    createOscillatorCount: 0,
    createGainCount: 0,
    oscStartCount: 0,
    oscStopCount: 0,
    resumeCount: 0,
    closeCount: 0,
    gainValues: [],
  };

  let nowMs = 1000;
  let nextRafId = 1;
  const rafQueue = new Map<number, (ts: number) => void>();
  const globalListeners = new Map<string, Set<Function>>();
  const docListeners = new Map<string, Set<Function>>();

  const addListener = (map: Map<string, Set<Function>>, type: string, fn: unknown): void => {
    if (typeof fn !== 'function') return;
    let set = map.get(type);
    if (!set) {
      set = new Set();
      map.set(type, set);
    }
    set.add(fn);
  };

  const removeListener = (map: Map<string, Set<Function>>, type: string, fn: unknown): void => {
    if (typeof fn !== 'function') return;
    map.get(type)?.delete(fn);
  };

  const dispatchToMap = (map: Map<string, Set<Function>>, event: any): void => {
    const set = map.get(event.type);
    if (!set) return;
    for (const fn of [...set]) {
      fn(event);
    }
  };

  class MockEvent {
    type: string;
    defaultPrevented = false;
    cancelBubble = false;
    target: unknown = null;
    currentTarget: unknown = null;
    constructor(type: string, init: Record<string, unknown> = {}) {
      this.type = type;
      Object.assign(this, init);
    }
    preventDefault(): void {
      this.defaultPrevented = true;
    }
    stopPropagation(): void {
      this.cancelBubble = true;
    }
  }

  class MockKeyboardEvent extends MockEvent {
    key: string;
    code: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    repeat: boolean;
    constructor(type: string, init: Record<string, unknown> = {}) {
      super(type, init);
      this.key = String(init.key ?? '');
      this.code = String(init.code ?? this.key);
      this.shiftKey = Boolean(init.shiftKey ?? false);
      this.ctrlKey = Boolean(init.ctrlKey ?? false);
      this.metaKey = Boolean(init.metaKey ?? false);
      this.altKey = Boolean(init.altKey ?? false);
      this.repeat = Boolean(init.repeat ?? false);
    }
  }

  class MockElement {
    tagName: string;
    namespaceURI: string;
    children: MockElement[] = [];
    parentNode: MockElement | null = null;
    attributes = new Map<string, string>();
    style: Record<string, string> = {};
    className = '';
    id = '';
    type = '';
    value = '';
    min = '';
    max = '';
    step = '';
    disabled = false;
    listeners = new Map<string, Set<Function>>();
    private _textContent = '';
    private _innerHTML = '';

    classList = {
      add: (...cls: string[]) => {
        const cur = new Set(this.className.split(/\s+/).filter(Boolean));
        cls.forEach((c) => cur.add(c));
        this.className = [...cur].join(' ');
      },
      remove: (...cls: string[]) => {
        const rm = new Set(cls);
        this.className = this.className.split(/\s+/).filter((c) => c && !rm.has(c)).join(' ');
      },
      contains: (c: string) => this.className.split(/\s+/).includes(c),
    };

    constructor(tagName: string, ns = 'http://www.w3.org/1999/xhtml') {
      this.tagName = tagName.toUpperCase();
      this.namespaceURI = ns;
    }

    get textContent(): string {
      if (this._textContent) return this._textContent;
      return this.children.map((c) => c.textContent).join(' ');
    }
    set textContent(v: string) {
      this._textContent = String(v ?? '');
      this.children = [];
    }

    get innerHTML(): string {
      return this._innerHTML;
    }
    set innerHTML(v: string) {
      this._innerHTML = String(v ?? '');
      if (this._innerHTML === '') {
        this.children = [];
      }
    }

    get clientWidth(): number {
      return width;
    }
    get clientHeight(): number {
      return height;
    }
    get offsetWidth(): number {
      return width;
    }
    get offsetHeight(): number {
      return height;
    }
    get firstChild(): MockElement | null {
      return this.children[0] ?? null;
    }
    get parentElement(): MockElement | null {
      return this.parentNode;
    }
    get ownerDocument(): unknown {
      return mockDocument;
    }
    tabIndex = -1;
    getRootNode(): MockElement {
      return documentElement;
    }

    getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
      return { left: 0, top: 0, right: width, bottom: height, width, height };
    }

    setAttribute(k: string, v: string): void {
      const val = String(v);
      this.attributes.set(k, val);
      if (k === 'id') this.id = val;
      if (k === 'class') this.className = val;
      if (k === 'type') this.type = val;
      if (k === 'value') this.value = val;
    }
    getAttribute(k: string): string | null {
      return this.attributes.get(k) ?? null;
    }
    removeAttribute(k: string): void {
      this.attributes.delete(k);
    }

    appendChild<T extends MockElement>(child: T): T {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes: Array<MockElement | string>): void {
      for (const n of nodes) {
        if (typeof n === 'string') {
          const span = new MockElement('SPAN');
          span.textContent = n;
          this.appendChild(span);
        } else {
          this.appendChild(n);
        }
      }
    }
    removeChild<T extends MockElement>(child: T): T {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove(): void {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    addEventListener(type: string, fn: unknown): void {
      addListener(this.listeners, type, fn);
    }
    removeEventListener(type: string, fn: unknown): void {
      removeListener(this.listeners, type, fn);
    }
    dispatchEvent(event: MockEvent): boolean {
      event.target = event.target ?? this;
      event.currentTarget = this;
      dispatchToMap(this.listeners, event);
      return !event.defaultPrevented;
    }
    click(): void {
      this.dispatchEvent(new MockEvent('click'));
    }
    focus(): void {
      // no-op
    }

    querySelectorAll(selector: string): MockElement[] {
      const out: MockElement[] = [];
      const tagWanted = selector.replace(/^\.|^#/, '').toUpperCase();
      const visit = (el: MockElement): void => {
        for (const c of el.children) {
          if (
            selector === '*' ||
            c.tagName === tagWanted ||
            (selector.startsWith('.') && c.classList.contains(selector.slice(1))) ||
            (selector.startsWith('#') && c.id === selector.slice(1)) ||
            (selector.includes('[type="range"]') && c.tagName === 'INPUT' && c.type === 'range')
          ) {
            out.push(c);
          }
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector: string): MockElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  class MockCanvasElement extends MockElement {
    width = 800;
    height = 500;
    private ctx2d: any = null;
    private ctxGl: any = null;

    constructor() {
      super('CANVAS');
    }

    getContext(kind: string): any {
      if (kind === '2d') {
        if (!this.ctx2d) {
          this.ctx2d = create2DContext();
        }
        return this.ctx2d;
      }
      if (kind === 'webgl' || kind === 'webgl2' || kind === 'experimental-webgl') {
        if (!webglEnabled) return null;
        if (!this.ctxGl) {
          this.ctxGl = createWebGLContext();
        }
        return this.ctxGl;
      }
      return null;
    }
    toDataURL(): string {
      return 'data:image/png;base64,';
    }
  }

  function create2DContext(): Record<string, any> {
    const stateStack: Array<{ globalAlpha: number; fillStyle: unknown; strokeStyle: unknown }> = [];
    const ctx: Record<string, any> = {
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '14px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      shadowBlur: 0,
      shadowColor: 'transparent',
      canvas: null,
      save: () => {
        stateStack.push({ globalAlpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle });
        canvasCalls.push({ op: 'save', args: [] });
      },
      restore: () => {
        const prev = stateStack.pop();
        if (prev) {
          ctx.globalAlpha = prev.globalAlpha;
          ctx.fillStyle = prev.fillStyle;
          ctx.strokeStyle = prev.strokeStyle;
        }
        canvasCalls.push({ op: 'restore', args: [] });
      },
      measureText: (txt: string) => ({ width: String(txt ?? '').length * 8 }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      createPattern: () => ({}),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
      putImageData: () => {},
    };
    const ops = [
      'fillRect', 'strokeRect', 'clearRect', 'beginPath', 'closePath', 'moveTo', 'lineTo',
      'arc', 'ellipse', 'rect', 'roundRect', 'quadraticCurveTo', 'bezierCurveTo',
      'fill', 'stroke', 'clip', 'fillText', 'strokeText', 'translate', 'rotate', 'scale',
      'setTransform', 'resetTransform', 'drawImage', 'setLineDash',
    ];
    for (const op of ops) {
      ctx[op] = (...args: unknown[]) => {
        canvasCalls.push({ op, args });
      };
    }
    return ctx;
  }

  function createWebGLContext(): Record<string, any> {
    const gl: Record<string, any> = {
      canvas: new MockCanvasElement(),
      drawingBufferWidth: width,
      drawingBufferHeight: height,
      POINTS: 0,
      LINES: 1,
      LINE_LOOP: 2,
      LINE_STRIP: 3,
      TRIANGLES: 4,
      TRIANGLE_STRIP: 5,
      TRIANGLE_FAN: 6,
      ARRAY_BUFFER: 34962,
      ELEMENT_ARRAY_BUFFER: 34963,
      STATIC_DRAW: 35044,
      FLOAT: 5126,
      UNSIGNED_SHORT: 5123,
      UNSIGNED_BYTE: 5121,
      RGBA: 6408,
      TEXTURE_2D: 3553,
      VERTEX_SHADER: 35633,
      FRAGMENT_SHADER: 35632,
      COMPILE_STATUS: 35713,
      LINK_STATUS: 35714,
      FRAMEBUFFER_COMPLETE: 36053,
      DEPTH_TEST: 2929,
      BLEND: 3042,
      CULL_FACE: 2884,
      COLOR_BUFFER_BIT: 16384,
      DEPTH_BUFFER_BIT: 256,
      VERSION: 7938,
      SHADING_LANGUAGE_VERSION: 35724,
      VENDOR: 7936,
      RENDERER: 7937,
      MAX_TEXTURE_IMAGE_UNITS: 34930,
      MAX_VERTEX_TEXTURE_IMAGE_UNITS: 35660,
      MAX_TEXTURE_SIZE: 3379,
      MAX_CUBE_MAP_TEXTURE_SIZE: 34076,
      MAX_VERTEX_ATTRIBS: 34921,
      MAX_VERTEX_UNIFORM_VECTORS: 36347,
      MAX_VARYING_VECTORS: 36348,
      MAX_COMBINED_TEXTURE_IMAGE_UNITS: 35661,
      MAX_FRAGMENT_UNIFORM_VECTORS: 36349,
      HIGH_FLOAT: 36338,
      MEDIUM_FLOAT: 36337,
      LOW_FLOAT: 36336,
      HIGH_INT: 36341,
      MEDIUM_INT: 36340,
      LOW_INT: 36339,
      getContextAttributes: () => ({ alpha: true, antialias: true, depth: true, stencil: true, premultipliedAlpha: true }),
      isContextLost: () => false,
      getExtension: () => null,
      getSupportedExtensions: () => [],
      getParameter: (pname: number) => {
        if (pname === 7938) return 'WebGL 2.0 (Mock)';
        if (pname === 35724) return 'WebGL GLSL ES 3.00';
        if (pname === 7936 || pname === 7937) return 'MockGL';
        return 16;
      },
      getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
      getShaderParameter: () => true,
      getProgramParameter: () => true,
      getShaderInfoLog: () => '',
      getProgramInfoLog: () => '',
      checkFramebufferStatus: () => 36053,
      createShader: () => ({}),
      createProgram: () => ({}),
      createBuffer: () => ({}),
      createTexture: () => ({}),
      createFramebuffer: () => ({}),
      createRenderbuffer: () => ({}),
      createVertexArray: () => ({}),
      getUniformLocation: () => ({}),
      getAttribLocation: () => 0,
      getActiveUniform: () => ({ name: 'u', size: 1, type: 5126 }),
      getActiveAttrib: () => ({ name: 'a', size: 1, type: 5126 }),
      getError: () => 0,
    };
    return new Proxy(gl, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return (..._args: unknown[]) => {
          webglCalls.push(String(prop));
        };
      },
    });
  }

  class MockAudioContext {
    state: 'running' | 'suspended' | 'closed' = options.audioRejectResume ? 'suspended' : 'running';
    currentTime = 0;
    destination = {};
    sampleRate = 44100;
    resume(): Promise<void> {
      audioCalls.resumeCount++;
      if (options.audioRejectResume) {
        return Promise.reject(new Error('NotAllowedError: audio gesture required'));
      }
      this.state = 'running';
      return Promise.resolve();
    }
    close(): Promise<void> {
      audioCalls.closeCount++;
      this.state = 'closed';
      return Promise.resolve();
    }
    createOscillator(): any {
      audioCalls.createOscillatorCount++;
      return {
        type: 'sine',
        frequency: { value: 440, setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {}, linearRampToValueAtTime: () => {} },
        detune: { value: 0 },
        connect: () => {},
        disconnect: () => {},
        start: () => {
          audioCalls.oscStartCount++;
        },
        stop: () => {
          audioCalls.oscStopCount++;
        },
      };
    }
    createGain(): any {
      audioCalls.createGainCount++;
      const gainParam = {
        _value: 1,
        get value() {
          return this._value;
        },
        set value(v: number) {
          this._value = v;
          audioCalls.gainValues.push(v);
        },
        setValueAtTime: (v: number) => {
          audioCalls.gainValues.push(v);
        },
        exponentialRampToValueAtTime: (v: number) => {
          audioCalls.gainValues.push(v);
        },
        linearRampToValueAtTime: (v: number) => {
          audioCalls.gainValues.push(v);
        },
      };
      return {
        gain: gainParam,
        connect: () => {},
        disconnect: () => {},
      };
    }
    createBiquadFilter(): any {
      return {
        type: 'lowpass',
        frequency: { value: 1000, setValueAtTime: () => {} },
        connect: () => {},
        disconnect: () => {},
      };
    }
  }

  class MockImage {
    crossOrigin: string | null = null;
    onload: (() => void) | null = null;
    onerror: ((err?: unknown) => void) | null = null;
    width = 64;
    height = 64;
    private _src = '';
    get src(): string {
      return this._src;
    }
    set src(val: string) {
      this._src = val;
      queueMicrotask(() => {
        if (val.includes('unreachable') || val.includes('invalid') || val.includes('blocked') || val.startsWith('http://127.0.0.1:1/')) {
          this.onerror?.(new Error('Image load failed'));
        } else {
          this.onload?.();
        }
      });
    }
  }

  class MockResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  const body = new MockElement('BODY');
  const head = new MockElement('HEAD');
  const documentElement = new MockElement('HTML');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const mockDocument = {
    body,
    head,
    documentElement,
    activeElement: body,
    createElement: (tag: string) => {
      if (tag.toLowerCase() === 'canvas') return new MockCanvasElement();
      return new MockElement(tag);
    },
    createElementNS: (ns: string, tag: string) => {
      if (tag.toLowerCase() === 'canvas') return new MockCanvasElement();
      const el = new MockElement(tag, ns);
      if (ns.includes('svg')) svgElements.push(el);
      return el;
    },
    createTextNode: (t: string) => {
      const el = new MockElement('#text');
      el.textContent = t;
      return el;
    },
    addEventListener: (type: string, fn: unknown) => addListener(docListeners, type, fn),
    removeEventListener: (type: string, fn: unknown) => removeListener(docListeners, type, fn),
    dispatchEvent: (ev: MockEvent) => {
      dispatchToMap(docListeners, ev);
      return !ev.defaultPrevented;
    },
    querySelector: (sel: string) => documentElement.querySelector(sel),
    querySelectorAll: (sel: string) => documentElement.querySelectorAll(sel),
  };

  const mockWindow: Record<string, any> = {
    document: mockDocument,
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: 1,
    location: { href: 'http://127.0.0.1/', origin: 'http://127.0.0.1', pathname: '/', hash: '' },
    addEventListener: (type: string, fn: unknown) => addListener(globalListeners, type, fn),
    removeEventListener: (type: string, fn: unknown) => removeListener(globalListeners, type, fn),
    dispatchEvent: (ev: MockEvent) => {
      dispatchToMap(globalListeners, ev);
      return !ev.defaultPrevented;
    },
    requestAnimationFrame: (cb: (ts: number) => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
    performance: {
      now: () => nowMs,
    },
    KeyboardEvent: MockKeyboardEvent,
    Event: MockEvent,
    CustomEvent: MockEvent,
    HTMLElement: MockElement,
    HTMLCanvasElement: MockCanvasElement,
    SVGElement: MockElement,
    Image: MockImage,
    ResizeObserver: MockResizeObserver,
  };

  if (!options.disableAudio) {
    mockWindow.AudioContext = MockAudioContext;
    mockWindow.webkitAudioContext = MockAudioContext;
  } else {
    mockWindow.AudioContext = undefined;
    mockWindow.webkitAudioContext = undefined;
  }
  mockWindow.window = mockWindow;
  mockWindow.self = mockWindow;

  for (const [k, v] of Object.entries(mockWindow)) {
    setGlobal(k, v);
  }
  setGlobal('document', mockDocument);
  setGlobal('window', mockWindow);
  setGlobal('self', mockWindow);
  setGlobal('requestAnimationFrame', mockWindow.requestAnimationFrame);
  setGlobal('cancelAnimationFrame', mockWindow.cancelAnimationFrame);
  setGlobal('KeyboardEvent', MockKeyboardEvent);
  setGlobal('Event', MockEvent);
  setGlobal('CustomEvent', MockEvent);
  setGlobal('HTMLElement', MockElement);
  setGlobal('HTMLCanvasElement', MockCanvasElement);
  setGlobal('SVGElement', MockElement);
  setGlobal('Image', MockImage);
  setGlobal('ResizeObserver', MockResizeObserver);
  if (!options.disableAudio) {
    setGlobal('AudioContext', MockAudioContext);
    setGlobal('webkitAudioContext', MockAudioContext);
  } else {
    setGlobal('AudioContext', undefined);
    setGlobal('webkitAudioContext', undefined);
  }

  const container = new MockElement('DIV');
  body.appendChild(container);

  return {
    container,
    canvasCalls,
    webglCalls,
    svgElements,
    audioCalls,
    activeRafCount: () => rafQueue.size,
    listenerCount: () => {
      let total = 0;
      for (const s of globalListeners.values()) total += s.size;
      for (const s of docListeners.values()) total += s.size;
      return total;
    },
    stepFrames: (count: number, dtMs = 16.6667) => {
      for (let i = 0; i < count; i++) {
        nowMs += dtMs;
        const batch = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, cb] of batch) {
          cb(nowMs);
        }
      }
    },
    dispatchKey: (key: string, type: 'keydown' | 'keyup' = 'keydown', extra: Record<string, unknown> = {}) => {
      const code = key === ' ' ? 'Space' : key;
      const ev = new MockKeyboardEvent(type, { key, code, ...extra });
      dispatchToMap(globalListeners, ev);
      dispatchToMap(docListeners, ev);
      container.dispatchEvent(ev);
    },
    setContainerSize: (w: number, h: number) => {
      width = w;
      height = h;
      mockWindow.innerWidth = w;
      mockWindow.innerHeight = h;
    },
    cleanup: () => {
      rafQueue.clear();
      globalListeners.clear();
      docListeners.clear();
      for (const [k, desc] of savedDescriptors.entries()) {
        if (desc) {
          Object.defineProperty(globalThis, k, desc);
        } else {
          delete (globalThis as Record<string, unknown>)[k];
        }
      }
    },
  };
}

export interface LocalHttpServer {
  url: string;
  port: number;
  requests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }>;
  close: () => Promise<void>;
}

export async function startLocalHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void | Promise<void>
): Promise<LocalHttpServer> {
  const requests: LocalHttpServer['requests'] = [];
  const sockets = new Set<Socket>();

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body,
      });
      Promise.resolve(handler(req, res, body)).catch((err) => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end(String(err));
        }
      });
    });
  });

  server.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    requests,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function runCmd(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: Record<string, string | undefined> } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  const cwd = options.cwd ?? ROOT;
  const timeoutMs = options.timeoutMs ?? 120000;
  const useCmdExe = process.platform === 'win32' && (command === 'npm' || command === 'npx');
  const finalCmd = useCmdExe ? 'cmd.exe' : command;
  const finalArgs = useCmdExe ? ['/d', '/s', '/c', command, ...args] : args;
  return new Promise((resolve, reject) => {
    const child = spawn(finalCmd, finalArgs, {
      cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(' ')}`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

export interface DesktopContractResult<T = any> {
  code: number;
  result: T;
  stdout: string;
  stderr: string;
}

/**
 * Executes compiled desktop Electron modules inside a fresh isolated Node subprocess
 * with a temp `userData` directory and a contract-level `electron` mock.
 * Guarantees cleanup of temp `userData` in `finally`.
 */
export async function runDesktopContract<T = any>(
  scriptBody: string,
  options: { existingUserDataFiles?: Record<string, string>; argv?: string[]; timeoutMs?: number } = {}
): Promise<DesktopContractResult<T>> {
  const userDataDir = createScopedTempDir('desktop-userdata');
  const scriptFile = path.join(userDataDir, '__contract_driver.cjs');
  try {
    if (options.existingUserDataFiles) {
      for (const [rel, content] of Object.entries(options.existingUserDataFiles)) {
        const dest = path.join(userDataDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content, 'utf8');
      }
    }

    const mainEntry = findDesktopCompiledEntry('main');
    const preloadEntry = findDesktopCompiledEntry('preload');
    const fetcherEntry = findDesktopCompiledEntry('fetcher');
    const libraryEntry = findDesktopCompiledEntry('library');

    const driverCode = `
'use strict';
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');

const USER_DATA_DIR = ${JSON.stringify(userDataDir)};
const ENTRY_PATHS = ${JSON.stringify({ mainEntry, preloadEntry, fetcherEntry, libraryEntry })};

const ipcHandlers = new Map();
const ipcListeners = new Map();
const exposedApis = {};
const protocolCalls = [];
const windows = [];
let singleInstanceLockReturn = true;
let quitCalled = false;
let exitCalled = false;

class MockWebContents extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
  }
  send(channel, ...args) {
    this.sent.push({ channel, args });
  }
  setWindowOpenHandler() {}
  openDevTools() {}
}

class MockBrowserWindow extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.webContents = new MockWebContents();
    this.loaded = [];
    this.focused = false;
    this.minimized = false;
    windows.push(this);
  }
  loadURL(u) { this.loaded.push({ type: 'url', value: u }); return Promise.resolve(); }
  loadFile(f) { this.loaded.push({ type: 'file', value: f }); return Promise.resolve(); }
  isMinimized() { return this.minimized; }
  restore() { this.minimized = false; }
  focus() { this.focused = true; }
  show() {}
  on(ev, fn) { return super.on(ev, fn); }
  static getAllWindows() { return windows; }
}

const appEmitter = new EventEmitter();
const mockApp = Object.assign(appEmitter, {
  isPackaged: false,
  getPath(name) {
    if (name === 'userData') return USER_DATA_DIR;
    return USER_DATA_DIR;
  },
  setAsDefaultProtocolClient(...args) {
    protocolCalls.push(args);
    return true;
  },
  requestSingleInstanceLock() {
    return singleInstanceLockReturn;
  },
  whenReady() {
    return Promise.resolve();
  },
  quit() {
    quitCalled = true;
  },
  exit() {
    exitCalled = true;
  },
  setName() {},
});

const mockElectron = {
  app: mockApp,
  BrowserWindow: MockBrowserWindow,
  ipcMain: {
    handle(ch, fn) { ipcHandlers.set(ch, fn); },
    on(ch, fn) {
      if (!ipcListeners.has(ch)) ipcListeners.set(ch, []);
      ipcListeners.get(ch).push(fn);
    },
    removeHandler(ch) { ipcHandlers.delete(ch); },
  },
  ipcRenderer: {
    invoke(ch, ...args) {
      const fn = ipcHandlers.get(ch);
      if (!fn) throw new Error('Missing ipcMain handler: ' + ch);
      return Promise.resolve(fn({ sender: windows[0]?.webContents }, ...args));
    },
    send(ch, ...args) {
      const list = ipcListeners.get(ch) || [];
      for (const fn of list) fn({ sender: windows[0]?.webContents }, ...args);
    },
    on(ch, fn) {
      const wc = windows[0]?.webContents;
      if (wc) {
        const origSend = wc.send.bind(wc);
        wc.on('__ipc_' + ch, fn);
        if (!wc.__wrappedSend) {
          wc.__wrappedSend = true;
          wc.send = (c, ...a) => {
            origSend(c, ...a);
            wc.emit('__ipc_' + c, {}, ...a);
          };
        }
      }
    },
    removeListener(ch, fn) {
      windows[0]?.webContents?.removeListener('__ipc_' + ch, fn);
    },
    removeAllListeners(ch) {
      windows[0]?.webContents?.removeAllListeners('__ipc_' + ch);
    },
  },
  contextBridge: {
    exposeInMainWorld(key, api) {
      exposedApis[key] = api;
    },
  },
  shell: {
    openExternal: () => Promise.resolve(),
  },
  protocol: {
    registerSchemesAsPrivileged: () => {},
    handle: () => {},
  },
};

const origLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'electron') return mockElectron;
  return origLoad.apply(this, arguments);
};

(async () => {
  try {
    const out = await (async () => {
      ${scriptBody}
    })();
    process.stdout.write('\\n__E2E_JSON__=' + JSON.stringify(out ?? null) + '\\n');
  } catch (err) {
    process.stderr.write((err && err.stack) ? err.stack : String(err));
    process.exitCode = 1;
  }
})();
`;
    fs.writeFileSync(scriptFile, driverCode, 'utf8');
    const customArgv = options.argv ?? [];
    const res = await runCmd(process.execPath, [scriptFile, ...customArgv], {
      cwd: ROOT,
      timeoutMs: options.timeoutMs ?? 20000,
    });

    const marker = '__E2E_JSON__=';
    const idx = res.stdout.lastIndexOf(marker);
    let parsed: T = null as unknown as T;
    if (idx >= 0) {
      const line = res.stdout.slice(idx + marker.length).trim().split(/\r?\n/)[0] ?? 'null';
      parsed = JSON.parse(line) as T;
    }
    return { code: res.code, result: parsed, stdout: res.stdout, stderr: res.stderr };
  } finally {
    removeScopedTempDir(userDataDir);
  }
}

export function createAndMountEngine(
  mountFn: (...args: any[]) => any,
  container: any,
  spec: Record<string, unknown>,
  opts: Record<string, unknown> = {}
): {
  mount: (c: unknown) => void;
  restart: () => void;
  pause: () => void;
  resume: () => void;
  destroy: () => void;
} {
  // Primary contract: mountGameEngine(container, spec, opts) / mount2DEngine(container, spec, opts)
  // Fallback: mountFn(spec, opts) returning an unmounted EngineInstance with .mount(container)
  if (mountFn.length >= 2 || (container && typeof container === 'object' && 'appendChild' in container)) {
    const inst = mountFn(container, spec, opts);
    if (inst && typeof inst.destroy === 'function') {
      return inst;
    }
  }
  const unmounted = mountFn(spec, opts);
  if (unmounted && typeof unmounted.mount === 'function') {
    unmounted.mount(container);
    return unmounted;
  }
  throw new Error('mountFn did not return an EngineInstance');
}
