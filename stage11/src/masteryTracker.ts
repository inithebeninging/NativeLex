/** Stage 11 section 5: seven independent ability estimates per word. 'unavailable' (no
 * content exists to test this ability for this word) is always distinguished from
 * 'insufficient_data' (content exists, just not enough attempts yet) -- neither is ever
 * reported as a confident 0%.
 */
import type { LearningEvent, MasteryAbility } from './types.js';

export type MasteryConfidence = 'unavailable' | 'insufficient_data' | 'low_confidence' | 'confident';

export interface AbilityRecord {
  ability: MasteryAbility;
  evaluations: number;
  correct: number;
  incorrect: number;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  unaidedSuccesses: number; // correct, no hint, first attempt
  estimate: number; // 0..1, exponential moving average -- only meaningful when confidence != unavailable/insufficient
  confidence: MasteryConfidence;
  lastEvaluatedAt: number | null;
}

export interface MasteryPolicy {
  minEvaluationsForConfidentEstimate: number;
  emaAlpha: number;
}

export const DEFAULT_MASTERY_POLICY: MasteryPolicy = { minEvaluationsForConfidentEstimate: 5, emaAlpha: 0.3 };

export function emptyAbilityRecord(ability: MasteryAbility, contentAvailable: boolean): AbilityRecord {
  return {
    ability,
    evaluations: 0,
    correct: 0,
    incorrect: 0,
    lastSuccessAt: null,
    lastFailureAt: null,
    unaidedSuccesses: 0,
    estimate: 0,
    confidence: contentAvailable ? 'insufficient_data' : 'unavailable',
    lastEvaluatedAt: null,
  };
}

export function applyEvaluation(
  record: AbilityRecord,
  event: LearningEvent,
  policy: MasteryPolicy = DEFAULT_MASTERY_POLICY
): AbilityRecord {
  if (record.confidence === 'unavailable') {
    // content just became available via this very event -- promote out of 'unavailable'.
    record = { ...record, confidence: 'insufficient_data' };
  }
  const correct = event.result === 'correct';
  const next: AbilityRecord = {
    ...record,
    evaluations: record.evaluations + 1,
    correct: record.correct + (correct ? 1 : 0),
    incorrect: record.incorrect + (correct ? 0 : 1),
    lastSuccessAt: correct ? event.answeredAt : record.lastSuccessAt,
    lastFailureAt: !correct ? event.answeredAt : record.lastFailureAt,
    unaidedSuccesses: record.unaidedSuccesses + (correct && !event.hintUsed && event.attemptCount <= 1 ? 1 : 0),
    lastEvaluatedAt: event.answeredAt,
  };
  const sample = correct ? 1 : 0;
  next.estimate = next.evaluations === 1 ? sample : policy.emaAlpha * sample + (1 - policy.emaAlpha) * record.estimate;
  next.confidence =
    next.evaluations < policy.minEvaluationsForConfidentEstimate
      ? 'insufficient_data'
      : recentVolatility(next) > 0.4
        ? 'low_confidence'
        : 'confident';
  return next;
}

function recentVolatility(record: AbilityRecord): number {
  // Simple proxy: distance of the running estimate from a hard 0/1 boundary -- true variance
  // tracking would need the raw sample window, deliberately kept simple for Stage11.
  return Math.abs(record.estimate - Math.round(record.estimate));
}

export interface FreeProductionDisclaimer {
  text: string;
}

export const FREE_PRODUCTION_DISCLAIMER: FreeProductionDisclaimer = {
  text: '정답 여부는 인식/재인/기본 인출 능력의 대리 지표일 뿐, 자유 영작이나 회화 능력을 직접 측정하지 않습니다.',
};
