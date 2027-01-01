/** Stage 14: optional lesson pre-check. Before a lesson, the learner may answer one quick
 * multiple-choice question per new word (same question pool as the level test) with a
 * confidence rating. A sense is skipped ("already known", graduated out of lessons) only when:
 *  - the answer was right AND rated "sure", and
 *  - the sense is one the learner very likely knows at their level test start point: its tier is
 *    at most `maxTiersAboveStart` above the start tier.
 * Anything else changes nothing: no FSRS card, graduation event or question history is written.
 * The level-test start tier stays the starting point; pre-check skips are a separate, additive
 * list that the app unions with the tier-based skips (appState.skippedSenses).
 *
 * Pure: no storage, no clock, no randomness.
 */
import { tierIndex, type Confidence, type Tier } from './levelTest.js';

export const PRECHECK_CONFIG = {
  /** How far above the start tier a sense can be and still be skipped on a sure right answer. */
  maxTiersAboveStart: 2,
  /** Most words offered in one pre-check. */
  maxWords: 4,
} as const;

export interface PrecheckAnswer {
  senseId: string;
  tier: Tier | undefined;
  correct: boolean;
  confidence: Confidence;
}

/** True when a sense at `tier` is likely already known by a learner who starts at `startTier`. */
export function isLikelyKnown(tier: Tier | undefined, startTier: Tier, maxTiersAboveStart: number = PRECHECK_CONFIG.maxTiersAboveStart): boolean {
  if (!tier) return false;
  const t = tierIndex(tier);
  return t >= 0 && t <= tierIndex(startTier) + maxTiersAboveStart;
}

/** True when this answer counts as a pass: right and rated "sure". Used for the deep check too. */
export function isSurePass(a: { correct: boolean; confidence: Confidence }): boolean {
  return a.correct && a.confidence === 'sure';
}

/** True when every offered word was answered and every answer skips its sense. Only then does the
 * lesson go on to the deep check (another sense or a collocation of each word) instead of
 * skipping the words straight away. */
export function allPrecheckPassed(answers: readonly PrecheckAnswer[], offeredCount: number, startTier: Tier): boolean {
  return offeredCount > 0 && answers.length === offeredCount && precheckSkippedSenses(answers, startTier).length === offeredCount;
}

/** The sense ids a finished pre-check skips. */
export function precheckSkippedSenses(answers: readonly PrecheckAnswer[], startTier: Tier): string[] {
  return answers.filter((a) => isSurePass(a) && isLikelyKnown(a.tier, startTier)).map((a) => a.senseId);
}
