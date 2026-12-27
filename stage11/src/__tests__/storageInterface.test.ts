import { describe, expect, it } from 'vitest';
import { EventDeduper, MemoryStorageAdapter, serializeState, STORAGE_SCHEMA_VERSION } from '../storageInterface.js';

describe('EventDeduper', () => {
  it('rejects replay of an already-applied event id', () => {
    const d = new EventDeduper();
    expect(d.hasApplied('e1')).toBe(false);
    d.markApplied('e1');
    expect(d.hasApplied('e1')).toBe(true);
  });

  it('restores prior applied-ids from persisted state', () => {
    const d = new EventDeduper(['e1', 'e2']);
    expect(d.hasApplied('e1')).toBe(true);
    expect(d.hasApplied('e3')).toBe(false);
  });
});

describe('MemoryStorageAdapter', () => {
  it('round-trips get/set and supports prefix-scoped key listing', async () => {
    const store = new MemoryStorageAdapter();
    await store.set('user:1:settings', { a: 1 });
    await store.set('user:1:cards', [1, 2, 3]);
    await store.set('user:2:settings', { a: 2 });
    const keys = await store.keys('user:1:');
    expect(keys.sort()).toEqual(['user:1:cards', 'user:1:settings']);
    expect(await store.get('user:1:settings')).toEqual({ a: 1 });
  });

  it('delete removes a key', async () => {
    const store = new MemoryStorageAdapter();
    await store.set('k', 1);
    await store.delete('k');
    expect(await store.get('k')).toBeUndefined();
  });
});

describe('serializeState', () => {
  it('stamps the current schema version and a UTC timestamp', () => {
    const state = serializeState({
      userId: 'u1', fsrsCards: [], mastery: [], intensiveProgress: [], confusionGraph: [],
      recentQuestionHistory: [], settings: {}, appliedEventIds: [],
    });
    expect(state.schemaVersion).toBe(STORAGE_SCHEMA_VERSION);
    expect(() => new Date(state.lastSavedAtUtc).toISOString()).not.toThrow();
  });
});
