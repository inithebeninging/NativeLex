import { describe, expect, it } from 'vitest';
import { DEFAULT_INTENSIVE_CONFIG, recordExposure, startIntensiveProgress } from '../intensiveLearning.js';

describe('intensiveLearning', () => {
  it('does NOT hard-code exactly 17 repetitions -- early exit is possible well before that', () => {
    let progress = startIntensiveProgress('w1');
    let forwardedCount = 0;
    for (let i = 0; i < 17; i++) {
      const { progress: next, shouldForwardToFsrs } = recordExposure(progress, true);
      progress = next;
      if (shouldForwardToFsrs) forwardedCount++;
      if (progress.completed) break;
    }
    expect(progress.exposures).toBeLessThan(17);
    expect(progress.completed).toBe(true);
  });

  it('only forwards ONE review to FSRS per intensive block, even across many same-session exposures', () => {
    let progress = startIntensiveProgress('w1');
    let forwardedCount = 0;
    for (let i = 0; i < 4; i++) {
      const { progress: next, shouldForwardToFsrs } = recordExposure(progress, true);
      progress = next;
      if (shouldForwardToFsrs) forwardedCount++;
    }
    expect(forwardedCount).toBe(1);
  });

  it('extends past the soft cap for a genuinely difficult word instead of forcing completion', () => {
    let progress = startIntensiveProgress('hard-word');
    for (let i = 0; i < DEFAULT_INTENSIVE_CONFIG.maxExposuresHint + 3; i++) {
      // alternate fail/success so it never hits the early-exit streak
      const correct = i % 2 === 0 ? false : true;
      const { progress: next } = recordExposure(progress, correct);
      progress = next;
    }
    expect(progress.exposures).toBeGreaterThan(DEFAULT_INTENSIVE_CONFIG.maxExposuresHint);
  });

  it('readiness advances monotonically and never regresses within a block', () => {
    let progress = startIntensiveProgress('w1');
    const seen: string[] = [progress.readiness];
    for (let i = 0; i < 6; i++) {
      const { progress: next } = recordExposure(progress, true);
      progress = next;
      seen.push(progress.readiness);
    }
    const order = ['unseen', 'introduced', 'recognition_ready', 'recall_ready', 'usage_ready', 'review_ready'];
    let lastRank = -1;
    for (const s of seen) {
      const rank = order.indexOf(s);
      expect(rank).toBeGreaterThanOrEqual(lastRank);
      lastRank = rank;
    }
  });
});
