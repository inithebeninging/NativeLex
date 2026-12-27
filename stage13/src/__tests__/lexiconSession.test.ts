import { describe, expect, it } from 'vitest';
import { weightedOrderEntries } from '../ui/views/lexicon.js';
import { mulberry32 } from '../../../stage11/src/rng.js';
import type { LexiconEntry } from '../../../stage12/src/types.js';

function makeEntry(id: string, status: LexiconEntry['status']): LexiconEntry {
  return {
    id, expression: id, status, type: 'word', originalContexts: [], source: null, meaning: null,
    personalNote: null, createdAtUtc: '2026-01-01T00:00:00Z', linkedHeadwordId: null, linkedSenseId: null,
    matchConfidence: 'unmatched_manual',
  };
}

describe('weightedOrderEntries (dedicated My Lexicon session weighting)', () => {
  it('is a pure reorder -- same set of entries in, same set out', () => {
    const entries = [makeEntry('a', 'new_to_me'), makeEntry('b', 'forgotten'), makeEntry('c', 'know_it_dont_use_it')];
    const out = weightedOrderEntries(entries);
    expect(out.map((e) => e.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('over many trials (seeded, deterministic), forgotten/new_to_me entries are picked first more often than know_it_dont_use_it', () => {
    const entries = [makeEntry('known', 'know_it_dont_use_it'), makeEntry('forgotten', 'forgotten')];
    const rand = mulberry32(42);
    let forgottenFirst = 0;
    const trials = 2000;
    for (let i = 0; i < trials; i++) {
      const out = weightedOrderEntries(entries, rand);
      if (out[0]!.id === 'forgotten') forgottenFirst++;
    }
    // forgotten has weight 1.8 vs known's 0.8 -- theoretical expectation is 1.8/(1.8+0.8)=0.69.
    // Seeded + 2000 trials keeps this comfortably reproducible, not flaky.
    expect(forgottenFirst / trials).toBeGreaterThan(0.6);
  });
});
