/** Stage 11 section 6: maps a Stage10 LearningEvent to an FSRS Again/Hard/Good/Easy rating.
 * Deliberately conservative: a single correct MCQ answer can never reach Easy (recognizing one
 * of 2-4 options is not the same evidence of mastery as free recall), and a correct answer
 * given only after seeing the answer / a retry never counts as an independent success at Good+.
 */
import { Rating, type FsrsRating } from './fsrsAdapter.js';
import type { LearningEvent } from './types.js';

export interface ResponseTimeBaseline {
  questionType: string;
  sampleCount: number;
  p50Ms: number;
  p85Ms: number;
}

export interface RatingContext {
  baseline?: ResponseTimeBaseline;
  minSamplesForTimeSignal: number;
}

export function mapEventToRating(event: LearningEvent, ctx: RatingContext): FsrsRating {
  if (event.result === 'incorrect' || event.result === 'skipped') {
    return Rating.Again;
  }

  // A reveal-then-retry answer is never an independent success -- cap at Hard even if "correct".
  const wasIndependentFirstTry = event.attemptCount <= 1 && !event.hintUsed;
  if (!wasIndependentFirstTry) {
    return Rating.Hard;
  }

  // Self-assessment: if the learner rates themselves lower than the auto-evaluator would, the
  // more conservative (lower) rating wins.
  const autoRating = autoRatingFromEvent(event, ctx);
  if (event.result === 'self_rated' && event.selfRating !== null) {
    const selfAsFsrs = clampToFsrsRating(event.selfRating);
    return Math.min(autoRating, selfAsFsrs) as FsrsRating;
  }
  return autoRating;
}

function autoRatingFromEvent(event: LearningEvent, ctx: RatingContext): FsrsRating {
  const isMcq = event.answerMode === 'multiple_choice';
  // Single-answer MCQ recognition success is capped at Good -- never auto-promoted to Easy.
  if (isMcq) return Rating.Good;

  const baseline = ctx.baseline;
  const hasEnoughData = !!baseline && baseline.sampleCount >= ctx.minSamplesForTimeSignal;
  if (!hasEnoughData || event.responseTimeMs === null) {
    // Insufficient history to use response time as a signal -- default to Good, not Easy,
    // since Easy should require positive fast-and-confident evidence, not absence of evidence.
    return Rating.Good;
  }
  if (event.responseTimeMs > baseline!.p85Ms) {
    // slow but correct, independent, non-MCQ -- genuinely effortful recall
    return Rating.Hard;
  }
  if (event.responseTimeMs <= baseline!.p50Ms) {
    return Rating.Easy;
  }
  return Rating.Good;
}

function clampToFsrsRating(n: number): FsrsRating {
  const r = Math.max(1, Math.min(4, Math.round(n)));
  return r as FsrsRating;
}
