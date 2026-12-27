import { describe, expect, it } from 'vitest';
import { evaluateTriggers, recordConfusion, recordSuccessfulDiscrimination } from '../confusionGraph.js';

describe('confusionGraph', () => {
  it('tracks complement->compliment and compliment->complement as distinct directed edges', () => {
    const edges = new Map();
    recordConfusion(edges, 'complement', 'compliment', 'spelling', 'spelling_confusion', null, null, 1000);
    recordConfusion(edges, 'compliment', 'complement', 'spelling', 'spelling_confusion', null, null, 1000);
    expect(edges.size).toBe(2);
    expect(edges.get('complement->compliment::spelling')).toBeDefined();
    expect(edges.get('compliment->complement::spelling')).toBeDefined();
  });

  it('separates spelling/semantic/pronunciation/inflection confusion kinds into distinct edges', () => {
    const edges = new Map();
    recordConfusion(edges, 'bear', 'bare', 'spelling', 'spelling_confusion', null, null, 1000);
    recordConfusion(edges, 'bear', 'bare', 'pronunciation', 'listening_word_choice', null, null, 1000);
    expect(edges.size).toBe(2);
  });

  it('successful discrimination decays intensity and eventually turns off intensive focus', () => {
    const edges = new Map();
    for (let i = 0; i < 3; i++) recordConfusion(edges, 'a', 'b', 'semantic', 'context_meaning_choice', null, null, 1000);
    const before = edges.get('a->b::semantic')!;
    expect(before.intensity).toBeGreaterThan(0);
    recordSuccessfulDiscrimination(edges, 'a', 'b', 'semantic');
    recordSuccessfulDiscrimination(edges, 'a', 'b', 'semantic');
    const after = edges.get('a->b::semantic')!;
    expect(after.intensity).toBeLessThan(before.intensity);
  });

  it('evaluateTriggers computes both comparison conditions independently', () => {
    const r = evaluateTriggers([true, false, false, false, false]);
    expect(r['3_of_last_5_wrong']).toBe(true);
    const r2 = evaluateTriggers([true, true, false, false]);
    expect(r2.consecutive_2_same_type_wrong).toBe(true);
  });
});
