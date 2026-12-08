import { SoundEngine } from '../audio';
import type { ExplorablePayload, PlayableSpec } from '../types';
import {
  MathParseError,
  parseMathExpression,
  safeEvaluateMathAst,
  type MathAstNode,
} from './mathParser';
import {
  createRafLoop,
  createTouchControls,
  type EngineInstance,
  type EngineOptions,
  type RafLoopHandle,
  type TouchControlsHandle,
} from './types';

function buildFallbackExplorable(spec: PlayableSpec): ExplorablePayload {
  return {
    simKind: 'wave',
    formula: 'a * sin(b * x - t * 2.5) * exp(-c * abs(x))',
    xMin: -6,
    xMax: 6,
    yMin: -4,
    yMax: 4,
    sliders: [
      { id: 'a', label: 'Amplitude', min: 0.4, max: 3.2, step: 0.1, defaultValue: 2.0 },
      { id: 'b', label: 'Frequency', min: 0.5, max: 4.5, step: 0.1, defaultValue: 2.0, unit: 'Hz' },
      { id: 'c', label: 'Damping', min: 0, max: 1.2, step: 0.05, defaultValue: 0.2 },
    ],
    presets: [
      {
        name: 'Resonance',
        values: { a: 2.4, b: 2.2, c: 0.05 },
        takeaway: spec.takeaways[0] ?? 'Low damping sustains oscillations across the domain.',
      },
      {
        name: 'Sharp Pulse',
        values: { a: 2.8, b: 3.8, c: 0.45 },
        takeaway: spec.takeaways[1] ?? 'Higher frequency and damping localize wave energy.',
      },
    ],
    ahaThresholds: [
      {
        paramId: 'b',
        min: 3.5,
        message: spec.takeaways[0] ?? 'Aha! High-frequency wave packet threshold reached!',
      },
      {
        paramId: 'c',
        max: 0.05,
        message: spec.takeaways[1] ?? 'Aha! Undamped propagation mode active!',
      },
    ],
  };
}

export function createExplorableToyEngine(
  spec: PlayableSpec,
  options: EngineOptions = {},
): EngineInstance {
  let containerEl: HTMLElement | null = null;
  let rafLoop: RafLoopHandle | null = null;
  let touchControls: TouchControlsHandle | null = null;
  const sound = new SoundEngine(Boolean(options.muted));

  const cfg: ExplorablePayload = spec.explorable ?? buildFallbackExplorable(spec);
  let ast: MathAstNode = parseMathExpression('a * sin(b * x - t * 2.5)');
  let formulaStr = cfg.formula;
  let paramValues: Record<string, number> = {};
  let t = 0;
  let paused = false;
  let interactionScore = 0;
  let lastAhaMessage = '';

  let pathEl: SVGPathElement | null = null;
  let fillPathEl: SVGPathElement | null = null;
  let markerEl: SVGCircleElement | null = null;
  let markerHaloEl: SVGCircleElement | null = null;
  let orbitEl: SVGCircleElement | null = null;
  let ahaBannerEl: HTMLDivElement | null = null;
  let formulaInputEl: HTMLInputElement | null = null;
  let formulaErrEl: HTMLDivElement | null = null;
  const sliderInputs = new Map<string, { input: HTMLInputElement; valSpan: HTMLSpanElement }>();

  const initParams = () => {
    paramValues = {};
    for (const s of cfg.sliders) {
      paramValues[s.id] = s.defaultValue;
    }
    formulaStr = cfg.formula;
    try {
      ast = parseMathExpression(formulaStr);
    } catch {
      formulaStr = 'a * sin(b * x - t * 2.5)';
      ast = parseMathExpression(formulaStr);
    }
    t = 0;
    paused = false;
    interactionScore = 0;
    lastAhaMessage = '';
  };

  const triggerAha = (message: string) => {
    if (!message || message === lastAhaMessage) return;
    lastAhaMessage = message;
    if (ahaBannerEl) {
      ahaBannerEl.textContent = message;
      ahaBannerEl.style.borderColor = spec.palette.accent;
    }
    interactionScore += 50;
    sound.playSfx('collect');
    options.onTakeaway?.(message);
    options.onScoreChange?.(interactionScore, 'Insight discovered!');
  };

  const evaluateThresholds = () => {
    for (const rule of cfg.ahaThresholds) {
      const val = paramValues[rule.paramId];
      if (val === undefined) continue;
      const minOk = rule.min === undefined || val >= rule.min;
      const maxOk = rule.max === undefined || val <= rule.max;
      if (minOk && maxOk) {
        triggerAha(rule.message);
        return;
      }
    }
  };

  const renderSvgFrame = () => {
    if (!pathEl) return;
    const svgW = 640;
    const svgH = 250;
    const xMin = Number.isFinite(cfg.xMin) ? cfg.xMin : -6;
    const xMax = Number.isFinite(cfg.xMax) && cfg.xMax > xMin ? cfg.xMax : 6;
    const yMin = Number.isFinite(cfg.yMin) ? cfg.yMin : -4;
    const yMax = Number.isFinite(cfg.yMax) && cfg.yMax > yMin ? cfg.yMax : 4;

    const toSvgX = (x: number) => ((x - xMin) / (xMax - xMin)) * svgW;
    const toSvgY = (y: number) => svgH - ((y - yMin) / (yMax - yMin)) * svgH;

    const samples = 180;
    let d = '';
    let drawingSegment = false;

    for (let i = 0; i <= samples; i++) {
      const x = xMin + (i / samples) * (xMax - xMin);
      const y = safeEvaluateMathAst(ast, { ...paramValues, x, t });
      if (y === null || y < yMin - 20 || y > yMax + 20) {
        drawingSegment = false;
        continue;
      }
      const sx = toSvgX(x).toFixed(2);
      const sy = toSvgY(y).toFixed(2);
      if (!drawingSegment) {
        d += `M ${sx} ${sy} `;
        drawingSegment = true;
      } else {
        d += `L ${sx} ${sy} `;
      }
    }
    const dStr = d.trim() || 'M 0 125 L 640 125';
    pathEl.setAttribute('d', dStr);
    if (fillPathEl) {
      fillPathEl.setAttribute('d', `${dStr} L ${svgW} ${svgH} L 0 ${svgH} Z`);
    }

    // Moving probe marker at x = 0 (or center)
    const centerX = (xMin + xMax) * 0.5;
    const probeY = safeEvaluateMathAst(ast, { ...paramValues, x: centerX, t });
    if (markerEl) {
      if (probeY !== null) {
        const cxStr = toSvgX(centerX).toFixed(2);
        const cyStr = toSvgY(probeY).toFixed(2);
        markerEl.style.display = '';
        markerEl.setAttribute('cx', cxStr);
        markerEl.setAttribute('cy', cyStr);
        if (markerHaloEl) {
          markerHaloEl.style.display = '';
          markerHaloEl.setAttribute('cx', cxStr);
          markerHaloEl.setAttribute('cy', cyStr);
        }
      } else {
        markerEl.style.display = 'none';
        if (markerHaloEl) markerHaloEl.style.display = 'none';
      }
    }

    if (orbitEl && cfg.simKind === 'orbit') {
      const a = paramValues['a'] ?? 1.6;
      const b = paramValues['b'] ?? 1.2;
      const ox = svgW * 0.5 + Math.cos(t * b) * (a * 36);
      const oy = svgH * 0.5 + Math.sin(t * b) * (a * 24);
      orbitEl.style.display = '';
      orbitEl.setAttribute('cx', ox.toFixed(2));
      orbitEl.setAttribute('cy', oy.toFixed(2));
    } else if (orbitEl) {
      orbitEl.style.display = 'none';
    }
  };

  const syncControlsToParams = () => {
    for (const s of cfg.sliders) {
      const entry = sliderInputs.get(s.id);
      const val = paramValues[s.id] ?? s.defaultValue;
      if (entry) {
        entry.input.value = String(val);
        entry.valSpan.textContent = `${val}${s.unit ? ` ${s.unit}` : ''}`;
      }
    }
    if (formulaInputEl) {
      formulaInputEl.value = formulaStr;
    }
    if (formulaErrEl) {
      formulaErrEl.textContent = '';
    }
  };

  return {
    mount(container: HTMLElement) {
      containerEl = container;
      initParams();
      container.innerHTML = '';
      sliderInputs.clear();

      const { palette } = spec;
      const root = document.createElement('div');
      root.style.cssText = [
        'width:100%',
        'height:100%',
        'box-sizing:border-box',
        'display:flex',
        'flex-direction:column',
        'gap:10px',
        'padding:14px 16px',
        `background:${palette.bg}`,
        `color:${palette.text}`,
        'font-family:system-ui,-apple-system,sans-serif',
        'overflow:auto',
      ].join(';');

      // Aha banner
      ahaBannerEl = document.createElement('div');
      ahaBannerEl.style.cssText = [
        `background:${palette.surface}`,
        `border:1px solid ${palette.primary}`,
        'border-radius:8px',
        'padding:8px 12px',
        'font-size:13px',
        'font-weight:600',
      ].join(';');
      ahaBannerEl.textContent =
        spec.takeaways[0] ?? `Adjust sliders or choose a preset to explore ${spec.title}.`;
      root.appendChild(ahaBannerEl);

      // SVG graph canvas with gradient fill, grid, and glowing probe
      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('viewBox', '0 0 640 250');
      svg.style.cssText = [
        'width:100%',
        'height:210px',
        'min-height:160px',
        `background:${palette.surface}`,
        `border:1px solid rgba(255,255,255,0.12)`,
        'border-radius:10px',
      ].join(';');

      const defs = document.createElementNS(svgNS, 'defs');
      const grad = document.createElementNS(svgNS, 'linearGradient');
      grad.setAttribute('id', 'playpp-wave-fill');
      grad.setAttribute('x1', '0');
      grad.setAttribute('y1', '0');
      grad.setAttribute('x2', '0');
      grad.setAttribute('y2', '1');
      const stop1 = document.createElementNS(svgNS, 'stop');
      stop1.setAttribute('offset', '0%');
      stop1.setAttribute('stop-color', palette.primary);
      stop1.setAttribute('stop-opacity', '0.32');
      const stop2 = document.createElementNS(svgNS, 'stop');
      stop2.setAttribute('offset', '100%');
      stop2.setAttribute('stop-color', palette.primary);
      stop2.setAttribute('stop-opacity', '0.02');
      grad.appendChild(stop1);
      grad.appendChild(stop2);
      defs.appendChild(grad);
      svg.appendChild(defs);

      // Background grid lines
      for (let gx = 64; gx < 640; gx += 64) {
        const line = document.createElementNS(svgNS, 'line');
        line.setAttribute('x1', String(gx));
        line.setAttribute('y1', '0');
        line.setAttribute('x2', String(gx));
        line.setAttribute('y2', '250');
        line.setAttribute('stroke', 'rgba(255,255,255,0.05)');
        svg.appendChild(line);
      }
      for (let gy = 50; gy < 250; gy += 50) {
        const line = document.createElementNS(svgNS, 'line');
        line.setAttribute('x1', '0');
        line.setAttribute('y1', String(gy));
        line.setAttribute('x2', '640');
        line.setAttribute('y2', String(gy));
        line.setAttribute('stroke', 'rgba(255,255,255,0.05)');
        svg.appendChild(line);
      }

      // Axes
      const xAxis = document.createElementNS(svgNS, 'line');
      xAxis.setAttribute('x1', '0');
      xAxis.setAttribute('y1', '125');
      xAxis.setAttribute('x2', '640');
      xAxis.setAttribute('y2', '125');
      xAxis.setAttribute('stroke', 'rgba(255,255,255,0.2)');
      xAxis.setAttribute('stroke-dasharray', '4 4');
      svg.appendChild(xAxis);

      const yAxis = document.createElementNS(svgNS, 'line');
      yAxis.setAttribute('x1', '320');
      yAxis.setAttribute('y1', '0');
      yAxis.setAttribute('x2', '320');
      yAxis.setAttribute('y2', '250');
      yAxis.setAttribute('stroke', 'rgba(255,255,255,0.2)');
      yAxis.setAttribute('stroke-dasharray', '4 4');
      svg.appendChild(yAxis);

      fillPathEl = document.createElementNS(svgNS, 'path');
      fillPathEl.setAttribute('fill', 'url(#playpp-wave-fill)');
      fillPathEl.setAttribute('stroke', 'none');
      svg.appendChild(fillPathEl);

      pathEl = document.createElementNS(svgNS, 'path');
      pathEl.setAttribute('fill', 'none');
      pathEl.setAttribute('stroke', palette.primary);
      pathEl.setAttribute('stroke-width', '3');
      pathEl.setAttribute('stroke-linecap', 'round');
      svg.appendChild(pathEl);

      markerHaloEl = document.createElementNS(svgNS, 'circle');
      markerHaloEl.setAttribute('r', '12');
      markerHaloEl.setAttribute('fill', palette.accent);
      markerHaloEl.setAttribute('opacity', '0.25');
      svg.appendChild(markerHaloEl);

      markerEl = document.createElementNS(svgNS, 'circle');
      markerEl.setAttribute('r', '6');
      markerEl.setAttribute('fill', palette.accent);
      svg.appendChild(markerEl);

      orbitEl = document.createElementNS(svgNS, 'circle');
      orbitEl.setAttribute('r', '8');
      orbitEl.setAttribute('fill', palette.secondary);
      orbitEl.style.display = 'none';
      svg.appendChild(orbitEl);

      root.appendChild(svg);

      // Formula input bar (zero eval; validated via mathParser)
      const formulaRow = document.createElement('div');
      formulaRow.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
      const fLabel = document.createElement('span');
      fLabel.textContent = 'y(x,t) =';
      fLabel.style.cssText = `font-size:12px;font-weight:700;color:${palette.accent};`;
      formulaInputEl = document.createElement('input');
      formulaInputEl.type = 'text';
      formulaInputEl.value = formulaStr;
      formulaInputEl.setAttribute('aria-label', 'Math formula');
      formulaInputEl.style.cssText = [
        'flex:1',
        'min-width:180px',
        'padding:6px 10px',
        'border-radius:6px',
        `border:1px solid ${palette.primary}`,
        `background:${palette.bg}`,
        `color:${palette.text}`,
        'font-family:ui-monospace,SFMono-Regular,Consolas,monospace',
        'font-size:12px',
      ].join(';');

      formulaErrEl = document.createElement('div');
      formulaErrEl.style.cssText = `font-size:11px;color:${palette.hazard};min-height:14px;`;

      formulaInputEl.addEventListener('input', () => {
        if (!formulaInputEl || !formulaErrEl) return;
        const candidate = formulaInputEl.value;
        try {
          ast = parseMathExpression(candidate);
          formulaStr = candidate;
          formulaErrEl.textContent = '';
          interactionScore += 15;
          options.onScoreChange?.(interactionScore, 'Custom equation active');
        } catch (err) {
          formulaErrEl.textContent =
            err instanceof MathParseError ? err.message : 'Invalid formula';
        }
      });

      formulaRow.appendChild(fLabel);
      formulaRow.appendChild(formulaInputEl);
      root.appendChild(formulaRow);
      root.appendChild(formulaErrEl);

      // Sliders grid
      const slidersGrid = document.createElement('div');
      slidersGrid.style.cssText =
        'display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;';

      for (const s of cfg.sliders) {
        const card = document.createElement('label');
        card.style.cssText = [
          'display:flex',
          'flex-direction:column',
          'gap:4px',
          'padding:8px 10px',
          'border-radius:8px',
          `background:${palette.surface}`,
          'font-size:12px',
        ].join(';');

        const topRow = document.createElement('div');
        topRow.style.cssText = 'display:flex;justify-content:space-between;font-weight:600;';
        const nameSpan = document.createElement('span');
        nameSpan.textContent = `${s.label} (${s.id})`;
        const valSpan = document.createElement('span');
        valSpan.style.color = palette.accent;
        const initVal = paramValues[s.id] ?? s.defaultValue;
        valSpan.textContent = `${initVal}${s.unit ? ` ${s.unit}` : ''}`;
        topRow.appendChild(nameSpan);
        topRow.appendChild(valSpan);

        const input = document.createElement('input');
        input.type = 'range';
        input.min = String(s.min);
        input.max = String(s.max);
        input.step = String(s.step);
        input.value = String(initVal);
        input.style.accentColor = palette.primary;
        input.addEventListener('input', () => {
          sound.unlock();
          const num = Number.parseFloat(input.value);
          if (Number.isFinite(num)) {
            paramValues[s.id] = num;
            valSpan.textContent = `${num}${s.unit ? ` ${s.unit}` : ''}`;
            interactionScore += 5;
            options.onScoreChange?.(interactionScore, `${s.label}: ${num}`);
            evaluateThresholds();
          }
        });

        sliderInputs.set(s.id, { input, valSpan });
        card.appendChild(topRow);
        card.appendChild(input);
        slidersGrid.appendChild(card);
      }
      root.appendChild(slidersGrid);

      // Preset buttons
      if (cfg.presets.length > 0) {
        const presetRow = document.createElement('div');
        presetRow.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;';
        for (const preset of cfg.presets) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = preset.name;
          btn.style.cssText = [
            'padding:6px 12px',
            'border-radius:999px',
            `border:1px solid ${palette.secondary}`,
            `background:rgba(255,255,255,0.06)`,
            `color:${palette.text}`,
            'font-size:12px',
            'font-weight:600',
            'cursor:pointer',
          ].join(';');
          btn.addEventListener('click', () => {
            sound.unlock();
            for (const [k, v] of Object.entries(preset.values)) {
              paramValues[k] = v;
            }
            syncControlsToParams();
            triggerAha(preset.takeaway);
          });
          presetRow.appendChild(btn);
        }
        root.appendChild(presetRow);
      }

      container.appendChild(root);
      options.onScoreChange?.(0, 'Interactive sandbox ready');
      sound.startMusic(112, 'chill');
      renderSvgFrame();

      touchControls = createTouchControls(container, {
        mode: 'tap-only',
        jumpLabel: 'PULSE',
        onPress: () => {
          sound.unlock();
          t += 0.65;
          interactionScore += 10;
          sound.playSfx('collect');
          options.onScoreChange?.(interactionScore, 'Wave pulse triggered!');
          renderSvgFrame();
        },
      });

      rafLoop = createRafLoop((dt) => {
        if (!paused) {
          t += dt;
          renderSvgFrame();
        }
      });
      rafLoop.start();
    },

    restart() {
      initParams();
      syncControlsToParams();
      if (ahaBannerEl) {
        ahaBannerEl.textContent =
          spec.takeaways[0] ?? `Adjust sliders or choose a preset to explore ${spec.title}.`;
      }
      options.onScoreChange?.(0, 'Interactive sandbox reset');
      sound.startMusic(112, 'chill');
      renderSvgFrame();
    },

    pause() {
      paused = true;
      sound.stopMusic();
    },

    resume() {
      if (!paused) return;
      paused = false;
      sound.startMusic(112, 'chill');
    },

    destroy() {
      rafLoop?.stop();
      rafLoop = null;
      touchControls?.dispose();
      touchControls = null;
      sound.dispose();
      sliderInputs.clear();
      pathEl = null;
      fillPathEl = null;
      markerEl = null;
      markerHaloEl = null;
      orbitEl = null;
      ahaBannerEl = null;
      formulaInputEl = null;
      formulaErrEl = null;
      if (containerEl) {
        containerEl.innerHTML = '';
        containerEl = null;
      }
    },
  };
}
