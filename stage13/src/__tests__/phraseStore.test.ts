import { describe, expect, it } from 'vitest';
import { clearSeenPhrases, loadSeenPhrases, markPhraseSeen, SEEN_PHRASES_KEY } from '../storage/phraseStore.js';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('seen phrases store (Word Dex > Phrases)', () => {
  it('keeps the first date, ignores repeats and clears', () => {
    const s = memStore();
    expect(loadSeenPhrases(s)).toEqual({});
    expect(markPhraseSeen('p1', '2027-01-01', s)).toBe(true);
    expect(markPhraseSeen('p1', '2027-01-02', s)).toBe(false);
    markPhraseSeen('p2', '2027-01-02', s);
    expect(loadSeenPhrases(s)).toEqual({ p1: '2027-01-01', p2: '2027-01-02' });
    clearSeenPhrases(s);
    expect(loadSeenPhrases(s)).toEqual({});
  });

  it('reads broken data as empty', () => {
    const s = memStore();
    s.setItem(SEEN_PHRASES_KEY, '[1,2]');
    expect(loadSeenPhrases(s)).toEqual({});
    s.setItem(SEEN_PHRASES_KEY, '{oops');
    expect(loadSeenPhrases(s)).toEqual({});
  });
});
