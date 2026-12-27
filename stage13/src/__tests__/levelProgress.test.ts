import { describe, expect, it } from 'vitest';
import { startGraduation } from '../../../stage14/src/mastery/graduation.js';
import type { GraduationState, MasterySignalConfig } from '../../../stage14/src/mastery/types.js';
import type { WordEnrichment } from '../../../stage14/src/types.js';
import { levelProgress } from '../progress/levelProgress.js';

const config = { requiredDeepeningTypeCount: 2 } as unknown as MasterySignalConfig;

function word(headwordId: string, tiers: string[]): WordEnrichment {
  return { headwordId, spelling: headwordId, coreSenses: tiers.map((tier, i) => ({ senseId: `${headwordId}-s${i}`, tier })) } as unknown as WordEnrichment;
}
function exposed(h: string, s: string): GraduationState {
  return { ...startGraduation(h, s), totalExposures: 2 };
}
function graduated(h: string, s: string): GraduationState {
  return { ...exposed(h, s), directRetrievalSuccess: true, delayedRecallSuccess: true, deepeningTypesSucceeded: ['a', 'b'] };
}

describe('levelProgress (home "Progress by level")', () => {
  const enrichment = new Map([
    ['w1', word('w1', ['B2_1', 'B2_3'])],
    ['w2', word('w2', ['C1_2'])],
    ['w3', word('w3', ['C2_1', 'C2_3'])],
  ]);

  it('sums the three tiers of each level and counts learned / graduated senses', () => {
    const graduation = new Map([
      ['w1::w1-s0', graduated('w1', 'w1-s0')],
      ['w1::w1-s1', exposed('w1', 'w1-s1')],
      ['w2::w2-s0', startGraduation('w2', 'w2-s0')], // started, never shown: not learned
    ]);
    const [b2, c1, c2] = levelProgress(enrichment, graduation, new Set(), config);
    expect(b2).toMatchObject({ level: 'B2', total: 2, learned: 2, graduated: 1, skipped: 0, learnedPercent: 100, graduatedPercent: 50 });
    expect(c1).toMatchObject({ level: 'C1', total: 1, learned: 0, graduated: 0, learnedPercent: 0 });
    expect(c2).toMatchObject({ level: 'C2', total: 2, learned: 0 });
  });

  it('reports level-test skipped senses separately, still inside the total', () => {
    const [b2, c1] = levelProgress(enrichment, new Map(), new Set(['w1-s0', 'w1-s1', 'w2-s0']), config);
    expect(b2).toMatchObject({ total: 2, skipped: 2, learned: 0 });
    expect(c1).toMatchObject({ total: 1, skipped: 1 });
  });

  it('returns all three levels at 0% when there is no content', () => {
    expect(levelProgress(new Map(), new Map(), new Set(), config).map((l) => [l.level, l.total, l.graduatedPercent])).toEqual([['B2', 0, 0], ['C1', 0, 0], ['C2', 0, 0]]);
  });
});
