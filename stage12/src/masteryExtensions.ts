/** Stage 12 improvements (4/5 and 5/5), implemented as a wrapper AROUND Stage11's
 * masteryTracker.ts -- applyEvaluation() itself is reused completely unmodified (same EMA
 * math, same confidence thresholds), so Stage11's own FSRS/mastery policy never changes. This
 * file only tracks two extra counters Stage11 didn't track, and derives a stricter "effective"
 * confidence/stat view on top for Stage12's reporting.
 */
import { applyEvaluation, type AbilityRecord, type MasteryConfidence, type MasteryPolicy } from '../../stage11/src/masteryTracker.js';
import type { LearningEvent, MasteryAbility } from './types.js';

/** Abilities where a correct MCQ streak alone must never be read as confirmed production-level
 * mastery -- active production/usage evidence (typed, reassembly, etc.) is required at least
 * once before 'confident' is trusted for these. Recognition/listening stay MCQ-eligible since
 * their own valid question types are inherently recognition-based already. */
export const PRODUCTION_LEANING_ABILITIES: ReadonlySet<MasteryAbility> = new Set([
  'active_recall',
  'contextual_usage',
  'collocation_chunk',
  'semantic_distinction',
]);

export interface ExtendedAbilityRecord {
  base: AbilityRecord;
  /** Distinguishes "declined to answer" from "answered and got it wrong" -- Stage11's own
   * AbilityRecord.incorrect intentionally still includes skips (skip -> Again is the correct,
   * unchanged FSRS rating), but Stage12 reports these as separate stats. */
  skippedCount: number;
  /** Correct AND answerMode !== 'multiple_choice' -- genuine non-recognition evidence. */
  nonMcqSuccessCount: number;
}

export function emptyExtendedRecord(base: AbilityRecord): ExtendedAbilityRecord {
  return { base, skippedCount: 0, nonMcqSuccessCount: 0 };
}

export function applyEvaluationExtended(
  record: ExtendedAbilityRecord,
  event: LearningEvent,
  policy: MasteryPolicy
): ExtendedAbilityRecord {
  const base = applyEvaluation(record.base, event, policy);
  const skippedCount = record.skippedCount + (event.result === 'skipped' ? 1 : 0);
  const nonMcqSuccessCount =
    record.nonMcqSuccessCount + (event.result === 'correct' && event.answerMode !== 'multiple_choice' ? 1 : 0);
  return { base, skippedCount, nonMcqSuccessCount };
}

/** The confidence Stage12 actually reports/acts on: for production-leaning abilities, a
 * 'confident' verdict is downgraded to 'low_confidence' until at least one non-MCQ success has
 * been observed -- an MCQ-only correct streak is recognition evidence, not production evidence. */
export function effectiveConfidence(record: ExtendedAbilityRecord, ability: MasteryAbility): MasteryConfidence {
  if (record.base.confidence === 'confident' && PRODUCTION_LEANING_ABILITIES.has(ability) && record.nonMcqSuccessCount < 1) {
    return 'low_confidence';
  }
  return record.base.confidence;
}
