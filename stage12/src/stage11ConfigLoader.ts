/** Stage 12: builds Stage11 engine configs directly from Stage11's OWN
 * config/learningPolicy.json (read-only) instead of re-typing the numbers by hand, so Stage12
 * can never silently drift from Stage11's policy. Node-only (readFileSync) -- not part of the
 * browser-safe core; callers load this once and pass the resulting plain objects into the
 * (browser-safe) engine functions.
 *
 * One documented interpretation call: learningPolicy.json's initial_ability_weights table uses
 * a COMBINED key "collocation_chunk_semantic_distinction" (the original spec's weight table had
 * 6 columns for 7 abilities -- collocation_chunk and semantic_distinction share one number).
 * That shared number is applied to BOTH abilities here, not split or zeroed for either one.
 */
import { readFileSync } from 'node:fs';
import type { OrchestratorConfig } from '../../stage11/src/learningOrchestrator.js';
import type { AdaptiveWeightConfig } from '../../stage11/src/adaptivePractice.js';
import type { ReviewQueueConfig } from '../../stage11/src/reviewQueue.js';
import { DEFAULT_INTENSIVE_CONFIG } from '../../stage11/src/intensiveLearning.js';
import { DEFAULT_MASTERY_POLICY } from '../../stage11/src/masteryTracker.js';
import { DEFAULT_TRIGGER } from '../../stage11/src/confusionGraph.js';
import { DEFAULT_QUEUE_CONFIG } from '../../stage11/src/reviewQueue.js';
import type { LearningStage, MasteryAbility, QuestionType } from './types.js';

const POLICY_PATH = new URL('../../stage11/config/learningPolicy.json', import.meta.url).pathname;

interface RawLearningPolicy {
  fsrs: { request_retention_default: number };
  ability_question_type_mapping: Record<string, string[]>;
  initial_ability_weights: { new: Record<string, number>; learning: Record<string, number>; advanced: Record<string, number> };
}

let cached: RawLearningPolicy | null = null;
function loadRaw(): RawLearningPolicy {
  if (!cached) cached = JSON.parse(readFileSync(POLICY_PATH, 'utf-8'));
  return cached!;
}

function expandCombinedAbilityKey(row: Record<string, number>): Partial<Record<MasteryAbility, number>> {
  const out: Partial<Record<MasteryAbility, number>> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === 'collocation_chunk_semantic_distinction') {
      out.collocation_chunk = v;
      out.semantic_distinction = v;
    } else {
      out[k as MasteryAbility] = v;
    }
  }
  return out;
}

export function loadAbilityQuestionTypeMapping(): Record<MasteryAbility, QuestionType[]> {
  return loadRaw().ability_question_type_mapping as Record<MasteryAbility, QuestionType[]>;
}

export function loadInitialAbilityWeights(): Record<LearningStage, Partial<Record<MasteryAbility, number>>> {
  const raw = loadRaw().initial_ability_weights;
  return {
    new: expandCombinedAbilityKey(raw.new),
    learning: expandCombinedAbilityKey(raw.learning),
    advanced: expandCombinedAbilityKey(raw.advanced),
  };
}

export function loadRequestRetention(): number {
  return loadRaw().fsrs.request_retention_default;
}

export function buildOrchestratorConfig(minSamplesForTimeSignal = 5): OrchestratorConfig {
  return {
    abilityQuestionTypeMapping: loadAbilityQuestionTypeMapping(),
    intensive: DEFAULT_INTENSIVE_CONFIG,
    mastery: DEFAULT_MASTERY_POLICY,
    confusionTrigger: DEFAULT_TRIGGER,
    requestRetention: loadRequestRetention(),
    minSamplesForTimeSignal,
  };
}

/** lowMasteryBoostFactor/confusionBoostFactor/recentOveruseDecay/explorationFloor aren't in
 * learningPolicy.json (adaptivePractice.ts never shipped a DEFAULT_ADAPTIVE_CONFIG) -- these
 * values match the literal defaults Stage11's own tests/simulation already used. */
export function buildAdaptiveWeightConfig(overrides: Partial<AdaptiveWeightConfig> = {}): AdaptiveWeightConfig {
  return {
    abilityQuestionTypeMapping: loadAbilityQuestionTypeMapping(),
    initialAbilityWeights: loadInitialAbilityWeights(),
    lowMasteryBoostFactor: 1.5,
    confusionBoostFactor: 1.8,
    recentOveruseDecay: 0.7,
    explorationFloor: 2,
    ...overrides,
  };
}

export function buildReviewQueueConfig(): ReviewQueueConfig {
  return DEFAULT_QUEUE_CONFIG;
}
