import type { PlayableSpec } from '../types';
import { mount2DEngine } from './engines2d';
import { createLaneRunner3DEngine } from './laneRunner3d';
import type { EngineInstance, EngineOptions } from './types';

export * from './engines2d';

export function mountGameEngine(
  container: HTMLElement,
  spec: PlayableSpec,
  options: EngineOptions = {},
): EngineInstance {
  if (spec.genre === 'lane_runner_3d') {
    const instance = createLaneRunner3DEngine(spec, options);
    instance.mount(container);
    return instance;
  }
  return mount2DEngine(container, spec, options);
}
