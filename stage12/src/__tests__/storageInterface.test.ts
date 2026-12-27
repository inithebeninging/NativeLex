import { describe, expect, it } from 'vitest';
import { MemoryStorageAdapter, EventDeduper, serializeCurriculumState, STAGE12_SCHEMA_VERSION } from '../storageInterface.js';
import { startDailyProgress } from '../curriculum.js';
import { emptyExtendedRecord } from '../masteryExtensions.js';
import { emptyAbilityRecord } from '../../../stage11/src/masteryTracker.js';
import type { LexiconEntry } from '../types.js';

describe('storageInterface: reused Stage11 primitives', () => {
  it('MemoryStorageAdapter (reused from Stage11) round-trips get/set', async () => {
    const store = new MemoryStorageAdapter();
    await store.set('k', { a: 1 });
    expect(await store.get('k')).toEqual({ a: 1 });
  });

  it('EventDeduper (reused from Stage11) restores applied ids', () => {
    const d = new EventDeduper(['e1']);
    expect(d.hasApplied('e1')).toBe(true);
    expect(d.hasApplied('e2')).toBe(false);
  });
});

describe('storageInterface: Stage12 curriculum state round-trip', () => {
  it('serializeCurriculumState stamps schema version and carries all substates', () => {
    const lexicon: LexiconEntry[] = [{
      id: 'e1', expression: 'run', status: 'new_to_me', type: 'word', originalContexts: [], source: null,
      meaning: null, personalNote: null, createdAtUtc: '2026-01-01T00:00:00Z', linkedHeadwordId: null,
      linkedSenseId: null, matchConfidence: 'unmatched_manual',
    }];
    const extended = emptyExtendedRecord(emptyAbilityRecord('recognition', true));
    const state = serializeCurriculumState({
      stage11State: { fake: 'passthrough' },
      waves: [],
      dailyProgress: startDailyProgress('2026-01-01', 2),
      lexiconEntries: lexicon,
      extendedMastery: [{ key: 'bear::recognition', record: extended }],
    }, '2026-01-01T00:00:00Z');

    expect(state.schemaVersion).toBe(STAGE12_SCHEMA_VERSION);
    const json = JSON.stringify(state);
    const restored = JSON.parse(json);
    expect(restored.lexiconEntries).toHaveLength(1);
    expect(restored.extendedMastery[0].record.base.ability).toBe('recognition');
    expect(restored.stage11State).toEqual({ fake: 'passthrough' });
  });
});
