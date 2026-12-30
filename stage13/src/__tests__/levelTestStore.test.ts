import { describe, expect, it } from 'vitest';
import {
  hasTakenLevelTest, loadLevelTestHistory, loadStartTier, saveLevelTestAttempt, LEVEL_TEST_KEYS,
  addPrecheckSkips, clearPrecheckSkips, hasPrecheckSkipList, loadPrecheckSkips, restoreLevelTestState,
} from '../storage/levelTestStore.js';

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
    // A test attempt never writes the pre-check list.
    expect([...s.m.keys()].sort()).toEqual([LEVEL_TEST_KEYS.taken, LEVEL_TEST_KEYS.startTier, LEVEL_TEST_KEYS.history, 'unrelated-fsrs-record'].sort());
  });

  it('ignores a corrupted start tier or history', () => {
    const s = memoryStorage();
    s.setItem(LEVEL_TEST_KEYS.startTier, 'Z9_9');
    s.setItem(LEVEL_TEST_KEYS.history, '{not json');
    expect(loadStartTier(s)).toBe('B2_1');
    expect(loadLevelTestHistory(s)).toEqual([]);
  });

  it('pre-check skips: deduplicated, kept apart from the start tier, clearable', () => {
    const s = memoryStorage();
    expect(hasPrecheckSkipList(s)).toBe(false);
    expect(loadPrecheckSkips(s)).toEqual([]);
    addPrecheckSkips(['a', 'b'], s);
    expect(addPrecheckSkips(['b', 'c'], s)).toEqual(['a', 'b', 'c']);
    expect(loadStartTier(s)).toBe('B2_1');
    clearPrecheckSkips(s);
    expect(loadPrecheckSkips(s)).toEqual([]);
    expect(hasPrecheckSkipList(s)).toBe(true);
    s.setItem(LEVEL_TEST_KEYS.precheckSkips, '{bad');
    expect(loadPrecheckSkips(s)).toEqual([]);
  });

  it('sync restore: an older payload without the pre-check list keeps this device\'s list; a newer one replaces it', () => {
    const s = memoryStorage();
    addPrecheckSkips(['local'], s);
    restoreLevelTestState({ hasTakenLevelTest: true, startTier: 'C1_1', history: [] }, s);
    expect(loadPrecheckSkips(s)).toEqual(['local']);
    expect(loadStartTier(s)).toBe('C1_1');
    restoreLevelTestState({ hasTakenLevelTest: true, startTier: 'C1_1', history: [], precheckSkippedSenseIds: ['remote'] }, s);
    expect(loadPrecheckSkips(s)).toEqual(['remote']);
  });
});
