import { describe, expect, it } from 'vitest';
import { findCollocation, hasDeepCard, sensesInDisplayOrder } from './senseDisplay.js';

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
