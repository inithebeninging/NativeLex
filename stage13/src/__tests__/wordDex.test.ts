import { describe, expect, it } from 'vitest';
import { startGraduation } from '../../../stage14/src/mastery/graduation.js';
import type { GraduationState } from '../../../stage14/src/mastery/types.js';
import { everShownHeadwordIds } from '../ui/views/wordDex.js';

function withExposures(state: GraduationState, totalExposures: number): GraduationState {
  return { ...state, totalExposures };
}

describe('everShownHeadwordIds (Word Dex card enumeration -- not manually saved)', () => {
  it('includes every headword with at least one real exposure on ANY of its senses', () => {
    const graduation = new Map([
      ['a::_word_level', withExposures(startGraduation('a'), 3)],
      ['b::senseX', withExposures(startGraduation('b', 'senseX'), 1)],
    ]);
    expect(everShownHeadwordIds(graduation).sort()).toEqual(['a', 'b']);
  });

  it('excludes a headword whose only recorded state has zero exposures (started but never actually shown)', () => {
    const graduation = new Map([['a::_word_level', startGraduation('a')]]); // totalExposures: 0 by default
    expect(everShownHeadwordIds(graduation)).toEqual([]);
  });

  it('counts a word as shown if even ONE of its multiple senses has exposure, even if another sense has none', () => {
    const graduation = new Map([
      ['multi::sense1', withExposures(startGraduation('multi', 'sense1'), 2)],
      ['multi::sense2', startGraduation('multi', 'sense2')], // 0 exposures on this sense
    ]);
    expect(everShownHeadwordIds(graduation)).toEqual(['multi']);
  });

  it('never duplicates a headword that has exposure on multiple senses', () => {
    const graduation = new Map([
      ['dup::sense1', withExposures(startGraduation('dup', 'sense1'), 1)],
      ['dup::sense2', withExposures(startGraduation('dup', 'sense2'), 1)],
    ]);
    expect(everShownHeadwordIds(graduation)).toEqual(['dup']);
  });

  it('returns an empty dex for a learner who has studied nothing yet', () => {
    expect(everShownHeadwordIds(new Map())).toEqual([]);
  });
});

describe('dexHeadwordIds: lesson target words join the Word Dex', () => {
  it('adds words introduced in lessons (taught) and finished practice lessons, once each', async () => {
    const { dexHeadwordIds } = await import('../ui/views/wordDex.js');
    const graduation = new Map([['a::s', withExposures(startGraduation('a', 's'), 1)]]);
    expect(dexHeadwordIds(graduation, new Set(['a', 'b']), ['c', 'b']).sort()).toEqual(['a', 'b', 'c']);
    expect(dexHeadwordIds(new Map(), [], [])).toEqual([]);
  });
});
