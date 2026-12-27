import { describe, expect, it } from 'vitest';
import { FsrsStore, Rating } from '../fsrsAdapter.js';
import { FixedClock } from '../types.js';

describe('FsrsStore card granularity', () => {
  it('creates separate cards for two different disambiguated senses of the same word', () => {
    const store = new FsrsStore(new FixedClock(new Date('2026-01-01T00:00:00Z')), 0.9);
    store.applyRating('bear', 'wn::sense1', Rating.Good);
    store.applyRating('bear', 'wn::sense2', Rating.Again);
    expect(store.get('bear', 'wn::sense1')).toBeDefined();
    expect(store.get('bear', 'wn::sense2')).toBeDefined();
    expect(store.get('bear', 'wn::sense1')!.fsrsCard.reps).toBe(1);
    expect(store.get('bear', 'wn::sense2')!.fsrsCard.lapses).toBeGreaterThanOrEqual(0);
  });

  it('routes an undisambiguated ("candidate") sense to a single word-level fallback card, not per-question-type cards', () => {
    const store = new FsrsStore(new FixedClock(new Date('2026-01-01T00:00:00Z')), 0.9);
    store.applyRating('run', 'candidate', Rating.Good);
    store.applyRating('run', 'candidate', Rating.Good);
    const all = store.all().filter((c) => c.headwordId === 'run');
    expect(all).toHaveLength(1);
    expect(all[0]!.senseId).toBeNull();
    expect(all[0]!.fsrsCard.reps).toBe(2);
  });

  it('ensureCard registers a word for review without fabricating a graded review event (e.g. tapping it while reading an article)', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const store = new FsrsStore(new FixedClock(now), 0.9);
    const state = store.ensureCard('serendipity', 'candidate');
    expect(state.fsrsCard.reps).toBe(0); // no fabricated recall judgment
    expect(state.reviewLog).toHaveLength(0);
    expect(state.fsrsCard.due.getTime()).toBeLessThanOrEqual(now.getTime()); // immediately due, same as any new card
    expect(store.dueCards(now).some((c) => c.headwordId === 'serendipity')).toBe(true);
  });

  it('ensureCard is idempotent -- calling it again (or after a real rating already exists) never resets real review history', () => {
    const store = new FsrsStore(new FixedClock(new Date('2026-01-01T00:00:00Z')), 0.9);
    store.applyRating('arrest', 'candidate', Rating.Good);
    const before = store.get('arrest', 'candidate')!;
    store.ensureCard('arrest', 'candidate');
    const after = store.get('arrest', 'candidate')!;
    expect(after.fsrsCard.reps).toBe(before.fsrsCard.reps);
    expect(after.reviewLog).toHaveLength(1);
  });

  it('never creates more than one card per (headword, sense) regardless of how many question types touch it', () => {
    const store = new FsrsStore(new FixedClock(new Date('2026-01-01T00:00:00Z')), 0.9);
    store.applyRating('table', 'wn::senseA', Rating.Good);
    store.applyRating('table', 'wn::senseA', Rating.Easy);
    store.applyRating('table', 'wn::senseA', Rating.Hard);
    expect(store.all().filter((c) => c.headwordId === 'table')).toHaveLength(1);
  });

  it('round-trips through toJSON/fromJSON without losing card state', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const store = new FsrsStore(clock, 0.9);
    store.applyRating('bear', 'wn::sense1', Rating.Good);
    const json = store.toJSON();
    const restored = FsrsStore.fromJSON(clock, 0.9, json);
    const original = store.get('bear', 'wn::sense1')!;
    const roundtripped = restored.get('bear', 'wn::sense1')!;
    expect(roundtripped.fsrsCard.reps).toBe(original.fsrsCard.reps);
    expect(roundtripped.fsrsCard.stability).toBeCloseTo(original.fsrsCard.stability, 5);
  });
});
