import { describe, expect, it } from 'vitest';
import { advanceReadiness, eligibleTypes, initialReadiness, isEligible } from '../readinessPolicy.js';
import { ALL_QUESTION_TYPES } from '../generators/common.js';

describe('readinessPolicy', () => {
  it('unseen words still get introduction-level question types', () => {
    const r = initialReadiness('h1');
    expect(isEligible(r, 'word_to_definition')).toBe(true);
    expect(isEligible(r, 'definition_to_word')).toBe(true);
  });

  it('unseen words do NOT get context/collocation/chunk types', () => {
    const r = initialReadiness('h1');
    expect(isEligible(r, 'context_blank')).toBe(false);
    expect(isEligible(r, 'collocation_choice')).toBe(false);
    expect(isEligible(r, 'chunk_blank')).toBe(false);
  });

  it('readiness only advances monotonically forward through the defined states', () => {
    let r = initialReadiness('h1');
    const seen = [r.state];
    for (let i = 0; i < 20; i++) {
      r = advanceReadiness({ ...r, recognitionSuccesses: r.recognitionSuccesses + 1, recallSuccesses: r.recallSuccesses + 1, usageSuccesses: r.usageSuccesses + 1 });
      seen.push(r.state);
    }
    expect(seen[seen.length - 1]).toBe('review_ready');
    // monotonic: never goes backward in the fixed order
    const order = ['unseen', 'introduced', 'recognition_ready', 'recall_ready', 'usage_ready', 'review_ready'];
    let lastRank = -1;
    for (const s of seen) {
      const rank = order.indexOf(s);
      expect(rank).toBeGreaterThanOrEqual(lastRank);
      lastRank = rank;
    }
  });

  it('eligibleTypes grows monotonically with readiness state', () => {
    const unseen = initialReadiness('h1');
    const reviewReady = { ...unseen, state: 'review_ready' as const };
    const unseenTypes = eligibleTypes(unseen, ALL_QUESTION_TYPES);
    const reviewTypes = eligibleTypes(reviewReady, ALL_QUESTION_TYPES);
    expect(reviewTypes.length).toBeGreaterThanOrEqual(unseenTypes.length);
    for (const t of unseenTypes) expect(reviewTypes).toContain(t);
  });
});
