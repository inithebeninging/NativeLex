import { describe, expect, it } from 'vitest';
import { hasTakenLevelTest, loadLevelTestHistory, loadStartTier, saveLevelTestAttempt, LEVEL_TEST_KEYS } from '../storage/levelTestStore.js';

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe('levelTestStore', () => {
  it('first visit: not taken, start tier defaults to B2_1', () => {
    const s = memoryStorage();
    expect(hasTakenLevelTest(s)).toBe(false);
    expect(loadStartTier(s)).toBe('B2_1');
  });

  it('saves taken flag, start tier and history; a retake replaces only the start tier and appends history', () => {
    const s = memoryStorage();
    s.setItem('unrelated-fsrs-record', 'keep');
    saveLevelTestAttempt({ takenAtUtc: '2026-12-26T00:00:00Z', result: null, startTier: 'B2_1' }, s);
    saveLevelTestAttempt({ takenAtUtc: '2026-12-27T00:00:00Z', result: null, startTier: 'C1_2' }, s);
    expect(hasTakenLevelTest(s)).toBe(true);
    expect(loadStartTier(s)).toBe('C1_2');
    expect(loadLevelTestHistory(s).map((a) => a.startTier)).toEqual(['B2_1', 'C1_2']);
    expect(s.getItem('unrelated-fsrs-record')).toBe('keep');
    expect([...s.m.keys()].sort()).toEqual([...Object.values(LEVEL_TEST_KEYS), 'unrelated-fsrs-record'].sort());
  });

  it('ignores a corrupted start tier or history', () => {
    const s = memoryStorage();
    s.setItem(LEVEL_TEST_KEYS.startTier, 'Z9_9');
    s.setItem(LEVEL_TEST_KEYS.history, '{not json');
    expect(loadStartTier(s)).toBe('B2_1');
    expect(loadLevelTestHistory(s)).toEqual([]);
  });
});
