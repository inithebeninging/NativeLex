/** Stage 13: fetch-based twin of Stage12's stage11ConfigLoader.ts (which uses readFileSync and
 * is Node-only). Same combined-ability-key expansion, same defaults -- only the byte source
 * changes (fetch instead of fs).
 */
import type { OrchestratorConfig } from '../../../stage11/src/learningOrchestrator.js';
import type { AdaptiveWeightConfig } from '../../../stage11/src/adaptivePractice.js';
import type { ReviewQueueConfig } from '../../../stage11/src/reviewQueue.js';
import { DEFAULT_INTENSIVE_CONFIG } from '../../../stage11/src/intensiveLearning.js';
import { DEFAULT_MASTERY_POLICY } from '../../../stage11/src/masteryTracker.js';
import { DEFAULT_TRIGGER } from '../../../stage11/src/confusionGraph.js';
import { DEFAULT_QUEUE_CONFIG } from '../../../stage11/src/reviewQueue.js';
import type { LearningStage, MasteryAbility, QuestionType } from '../../../stage12/src/types.js';

interface RawLearningPolicy {
  fsrs: { request_retention_default: number };
  ability_question_type_mapping: Record<string, string[]>;
  initial_ability_weights: { new: Record<string, number>; learning: Record<string, number>; advanced: Record<string, number> };
}

let cached: RawLearningPolicy | null = null;

export async function loadLearningPolicy(path = './config/learningPolicy.json'): Promise<RawLearningPolicy> {
  if (cached) return cached;
  const res = await fetch(path);
  if (!res.ok) throw new Error(`learningPolicy.json fetch failed: ${res.status}`);
  cached = await res.json();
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

export async function buildOrchestratorConfig(minSamplesForTimeSignal = 5): Promise<OrchestratorConfig> {
  const raw = await loadLearningPolicy();
  return {
    abilityQuestionTypeMapping: raw.ability_question_type_mapping as Record<MasteryAbility, QuestionType[]>,
    intensive: DEFAULT_INTENSIVE_CONFIG,
    mastery: DEFAULT_MASTERY_POLICY,
    confusionTrigger: DEFAULT_TRIGGER,
    requestRetention: raw.fsrs.request_retention_default,
    minSamplesForTimeSignal,
  };
}

export async function buildAdaptiveWeightConfig(overrides: Partial<AdaptiveWeightConfig> = {}): Promise<AdaptiveWeightConfig> {
  const raw = await loadLearningPolicy();
  const initialAbilityWeights: Record<LearningStage, Partial<Record<MasteryAbility, number>>> = {
    new: expandCombinedAbilityKey(raw.initial_ability_weights.new),
    learning: expandCombinedAbilityKey(raw.initial_ability_weights.learning),
    advanced: expandCombinedAbilityKey(raw.initial_ability_weights.advanced),
  };
  return {
    abilityQuestionTypeMapping: raw.ability_question_type_mapping as Record<MasteryAbility, QuestionType[]>,
    initialAbilityWeights,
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
