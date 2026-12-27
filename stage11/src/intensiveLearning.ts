/** Stage 11 section 4: short-term intensive exposure for brand-new words, kept explicitly
 * separate from FSRS's long-term review state. Exposures here (a word shown 4 times in one
 * session) are NOT recorded as 4 independent long-term review successes -- only the FIRST
 * genuine recall success of a session is forwarded to FSRS as a review; later same-session
 * repeats within the intensive block are tracked here only, preventing stability from being
 * inflated by same-session repetition.
 */
import type { ReadinessState } from './types.js';

export interface IntensiveSessionConfig {
  firstDayExposures: number; // default 4, learner-adjustable
  minExposures: number;
  maxExposuresHint: number; // soft cap, NOT a hard limit -- hard words may exceed it
  earlyExitConsecutiveSuccesses: number;
  minSpacingBetweenSameWord: number;
}

export const DEFAULT_INTENSIVE_CONFIG: IntensiveSessionConfig = {
  firstDayExposures: 4,
  minExposures: 1,
  maxExposuresHint: 17,
  earlyExitConsecutiveSuccesses: 3,
  minSpacingBetweenSameWord: 2,
};

export interface IntensiveProgress {
  headwordId: string;
  exposures: number;
  consecutiveSuccesses: number;
  consecutiveFailures: number;
  completed: boolean;
  exitReason: 'early_exit' | 'target_reached' | 'in_progress' | 'extended_for_difficulty';
  readiness: ReadinessState;
  /** Only the first independent success per intensive block is forwarded to FSRS; this flag
   * tracks whether that forwarding has already happened for the CURRENT block. */
  forwardedToFsrsThisBlock: boolean;
}

export function startIntensiveProgress(headwordId: string): IntensiveProgress {
  return {
    headwordId,
    exposures: 0,
    consecutiveSuccesses: 0,
    consecutiveFailures: 0,
    completed: false,
    exitReason: 'in_progress',
    readiness: 'unseen',
    forwardedToFsrsThisBlock: false,
  };
}

export interface IntensiveStepResult {
  progress: IntensiveProgress;
  /** true exactly once per block -- the moment this exposure's success should be forwarded to
   * FSRS as the block's single long-term review signal. */
  shouldForwardToFsrs: boolean;
}

export function recordExposure(
  progress: IntensiveProgress,
  correct: boolean,
  config: IntensiveSessionConfig = DEFAULT_INTENSIVE_CONFIG
): IntensiveStepResult {
  const next: IntensiveProgress = { ...progress, exposures: progress.exposures + 1 };

  if (correct) {
    next.consecutiveSuccesses += 1;
    next.consecutiveFailures = 0;
  } else {
    next.consecutiveFailures += 1;
    next.consecutiveSuccesses = 0;
    // a failure mid-block means the word is harder than assumed -- allow extension past the
    // soft cap rather than forcing completion.
  }

  let shouldForward = false;
  if (!next.forwardedToFsrsThisBlock && correct) {
    shouldForward = true;
    next.forwardedToFsrsThisBlock = true;
  }

  if (next.consecutiveSuccesses >= config.earlyExitConsecutiveSuccesses && next.exposures >= config.minExposures) {
    next.completed = true;
    next.exitReason = 'early_exit';
  } else if (next.exposures >= config.firstDayExposures && next.consecutiveFailures === 0) {
    next.completed = true;
    next.exitReason = 'target_reached';
  } else if (next.exposures >= config.maxExposuresHint) {
    // still struggling after the soft cap -- extend rather than force a false "completed".
    next.exitReason = next.consecutiveFailures > 0 ? 'extended_for_difficulty' : 'target_reached';
    next.completed = next.consecutiveFailures === 0;
  } else {
    next.exitReason = 'in_progress';
  }

  // readiness advances alongside the intensive block -- mirrors Stage10's readinessPolicy
  // monotonic progression, driven here by exposure/success counts within THIS block.
  if (next.readiness === 'unseen') {
    next.readiness = 'introduced';
  } else if (next.readiness === 'introduced' && next.consecutiveSuccesses >= 1) {
    next.readiness = 'recognition_ready';
  } else if (next.readiness === 'recognition_ready' && next.consecutiveSuccesses >= 2) {
    next.readiness = 'recall_ready';
  } else if (next.readiness === 'recall_ready' && next.completed) {
    next.readiness = 'usage_ready';
  }

  return { progress: next, shouldForwardToFsrs: shouldForward };
}

/** "Already known" diagnostic skip: a learner can mark a word as already-known, bypassing the
 * intensive block entirely and jumping straight to a higher readiness for review scheduling. */
export function diagnosticSkip(progress: IntensiveProgress): IntensiveProgress {
  return { ...progress, completed: true, exitReason: 'early_exit', readiness: 'recall_ready' };
}
