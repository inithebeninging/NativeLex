import { describe, expect, it } from 'vitest';
import { findBlankCollocation, findCollocation, hasDeepCard, sensesInDisplayOrder } from './senseDisplay.js';

describe('word card display helpers', () => {
  it('orders senses easier first without changing the data, ties keep their order', () => {
    const senses = [{ id: 'a', tier: 'C1_2' }, { id: 'b', tier: 'B2_1' }, { id: 'c' }, { id: 'd', tier: 'B2_1' }] as Array<{ id: string; tier?: 'C1_2' | 'B2_1' }>;
    expect(sensesInDisplayOrder(senses).map((s) => s.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(senses.map((s) => s.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('finds a collocation in a sentence, with headword inflections', () => {
    const m = findCollocation('They made a decision today.', ['take a walk', 'make a decision'], ['make', 'made', 'makes']);
    expect(m).toEqual({ start: 5, end: 20, phrase: 'make a decision' });
    expect(findCollocation('Nothing here.', ['make a decision'], ['make'])).toBeNull();
    expect(findCollocation('A tall building.', ['building'], ['building'])).toBeNull(); // single words are not collocations
  });

  it('second card only when there is something for it', () => {
    const bare = { nuance: '', tone: '', naturalCollocations: [], register: [] };
    expect(hasDeepCard(bare, 0)).toBe(false);
    expect(hasDeepCard(bare, 1)).toBe(true);
    expect(hasDeepCard({ ...bare, intensity: 3 }, 0)).toBe(true);
    expect(hasDeepCard({ ...bare, nuance: 'x' }, 0)).toBe(true);
  });
});

describe('findBlankCollocation', () => {
  it('finds the collocation around the blank, with regular endings on the partner', () => {
    const p = 'She writes a ____ every week.';
    const m = findBlankCollocation(p, ['write a letter'], ['letter', 'letters']);
    expect(m && p.slice(m.start, m.end)).toBe('writes a ____');
    const q = '빈칸: "We need to ____ a decision soon."';
    const n = findBlankCollocation(q, ['make a decision'], ['make', 'made', 'makes']);
    expect(n && q.slice(n.start, n.end)).toBe('____ a decision');
  });
  it('null without a blank or without a matching collocation', () => {
    expect(findBlankCollocation('He writes letters.', ['write a letter'], ['letter'])).toBeNull();
    expect(findBlankCollocation('He writes ____.', ['make a decision'], ['decision'])).toBeNull();
  });
});
