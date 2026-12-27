/** Stage 11 section 8: dynamic per-question-type weighting. Ineligible types (readiness not
 * met, or no content available -- both decided by the CALLER using Stage10's own eligibility
 * check) are removed FIRST, then the remaining weights are renormalized -- never the reverse,
 * so a filtered-out type can't silently keep "spending" probability mass.
 */
import type { AbilityRecord } from './masteryTracker.js';
import type { ConfusionEdge } from './confusionGraph.js';
import type { LearningStage, MasteryAbility, QuestionType } from './types.js';

export interface AdaptiveWeightConfig {
  abilityQuestionTypeMapping: Record<MasteryAbility, QuestionType[]>;
  initialAbilityWeights: Record<LearningStage, Partial<Record<MasteryAbility, number>>>;
  lowMasteryBoostFactor: number; // how much to boost a weak ability's weight
  confusionBoostFactor: number;
  recentOveruseDecay: number; // multiplicative penalty per recent occurrence of a type
  explorationFloor: number; // minimum relative weight for an unevaluated ability, so it still gets sampled
}

export function computeTypeWeights(
  stage: LearningStage,
  masteryByAbility: Partial<Record<MasteryAbility, AbilityRecord>>,
  activeConfusions: ConfusionEdge[],
  recentTypeCounts: Partial<Record<QuestionType, number>>,
  eligibleTypes: QuestionType[],
  config: AdaptiveWeightConfig
): Record<QuestionType, number> {
  const abilityWeights = config.initialAbilityWeights[stage];
  const rawTypeWeight: Partial<Record<QuestionType, number>> = {};

  for (const [abilityKey, baseWeight] of Object.entries(abilityWeights)) {
    const ability = abilityKey as MasteryAbility;
    const types = config.abilityQuestionTypeMapping[ability] ?? [];
    if (types.length === 0) continue;

    const record = masteryByAbility[ability];
    let adjusted = baseWeight ?? 0;
    if (!record || record.confidence === 'unavailable') {
      adjusted = Math.max(adjusted, config.explorationFloor);
    } else if (record.confidence === 'insufficient_data') {
      adjusted = Math.max(adjusted, config.explorationFloor * 2);
    } else if (record.estimate < 0.6) {
      adjusted *= config.lowMasteryBoostFactor;
    }

    const perType = adjusted / types.length;
    for (const t of types) {
      rawTypeWeight[t] = (rawTypeWeight[t] ?? 0) + perType;
    }
  }

  // confusion boost: question types that exercise an actively-confused pair get a bump
  for (const edge of activeConfusions) {
    if (!edge.intensiveFocusActive) continue;
    for (const t of edge.questionTypes) {
      rawTypeWeight[t] = (rawTypeWeight[t] ?? 0) * config.confusionBoostFactor;
    }
  }

  // overuse penalty: types asked often very recently get discounted to avoid monoculture
  for (const [type, count] of Object.entries(recentTypeCounts) as Array<[QuestionType, number]>) {
    if (rawTypeWeight[type] !== undefined) {
      rawTypeWeight[type]! *= Math.pow(config.recentOveruseDecay, count);
    }
  }

  // filter to eligible FIRST, then renormalize
  const filtered: Partial<Record<QuestionType, number>> = {};
  for (const t of eligibleTypes) {
    filtered[t] = Math.max(0, rawTypeWeight[t] ?? config.explorationFloor);
  }
  const total = Object.values(filtered).reduce((a, b) => a + (b ?? 0), 0);
  const normalized: Record<QuestionType, number> = {} as Record<QuestionType, number>;
  if (total <= 0) {
    const even = 1 / Math.max(1, eligibleTypes.length);
    for (const t of eligibleTypes) normalized[t] = even;
    return normalized;
  }
  for (const t of eligibleTypes) normalized[t] = (filtered[t] ?? 0) / total;
  return normalized;
}

export function weightedPick<T extends string>(weights: Record<T, number>, rand: () => number): T | null {
  const entries = Object.entries(weights) as Array<[T, number]>;
  const total = entries.reduce((a, [, w]) => a + w, 0);
  if (total <= 0 || entries.length === 0) return null;
  let roll = rand() * total;
  for (const [key, w] of entries) {
    roll -= w;
    if (roll <= 0) return key;
  }
  return entries[entries.length - 1]![0];
}
