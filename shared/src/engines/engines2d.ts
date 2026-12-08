import type { PlayableSpec } from '../types';
import { createConceptBlasterEngine } from './conceptBlaster';
import { createDungeonCrawl2DEngine } from './dungeonCrawl2d';
import { createExplorableToyEngine } from './explorableToy';
import { createLaneRunner2DPreviewEngine } from './laneRunner2dPreview';
import { createPlatformer2DEngine } from './platformer2d';
import { createRhythmRunner2DEngine } from './rhythmRunner2d';
import type { EngineInstance, EngineOptions } from './types';

export { JuiceManager } from './juice';
export {
  MathEvalError,
  MathParseError,
  evaluateMathAst,
  parseMathExpression,
  safeEvaluateMathAst,
  type MathAstNode,
} from './mathParser';
export type { EngineInstance, EngineOptions } from './types';

export function mount2DEngine(
  container: HTMLElement,
  spec: PlayableSpec,
  options: EngineOptions = {},
): EngineInstance {
  let instance: EngineInstance;
  switch (spec.genre) {
    case 'platformer_2d':
      instance = createPlatformer2DEngine(spec, options);
      break;
    case 'rhythm_runner_2d':
      instance = createRhythmRunner2DEngine(spec, options);
      break;
    case 'lane_runner_3d':
      instance = createLaneRunner2DPreviewEngine(spec, options);
      break;
    case 'dungeon_crawl_2d':
      instance = createDungeonCrawl2DEngine(spec, options);
      break;
    case 'concept_blaster':
      instance = createConceptBlasterEngine(spec, options);
      break;
    case 'explorable_toy':
      instance = createExplorableToyEngine(spec, options);
      break;
  }
  instance.mount(container);
  return instance;
}
