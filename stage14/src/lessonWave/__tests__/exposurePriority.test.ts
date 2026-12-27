import { describe, expect, it } from 'vitest';
import { startGraduation, recordGraduationEvent } from '../../mastery/graduation.js';
import type { GraduationState, MasterySignalConfig } from '../../mastery/types.js';
import { totalExposuresForHeadword, hasUnmetGraduationSignal, prioritizeByExposureAndSignals, applyExposureHold, heldReviewDue, EXPOSURE_HOLD_THRESHOLD } from '../exposurePriority.js';

const config: MasterySignalConfig = {
  deepeningTypes: new Set(['context_blank', 'synonym_meaning_discrimination']),
  directRetrievalTypes: new Set(['definition_to_word']),
  simpleTypes: new Set(['word_to_definition']),
  delayedRecallCheckpointDays: [3, 7],
  requiredDeepeningTypeCount: 2,
};

function withEvents(state: GraduationState, n: number, questionType = 'word_to_definition'): GraduationState {
  let s = state;
  for (let i = 0; i < n; i++) {
    s = recordGraduationEvent(s, { questionType, correct: true, localDate: `2026-01-${String(i + 1).padStart(2, '0')}` }, config);
  }
  return s;
}

describe('totalExposuresForHeadword', () => {
  it('sums totalExposures across every sense bucket recorded for one headword, including the word-level bucket', () => {
    const graduationByKey = new Map<string, GraduationState>([
      ['w1::senseA', withEvents(startGraduation('w1', 'senseA'), 2)],
      ['w1::senseB', withEvents(startGraduation('w1', 'senseB'), 3)],
      ['w1::_word_level', withEvents(startGraduation('w1'), 1)],
      ['w2::_word_level', withEvents(startGraduation('w2'), 10)], // a different headword, must not be counted
    ]);
    expect(totalExposuresForHeadword('w1', graduationByKey)).toBe(6);
  });

  it('returns 0 for a headword with no recorded graduation state at all', () => {
    expect(totalExposuresForHeadword('neverSeen', new Map())).toBe(0);
  });
});

describe('hasUnmetGraduationSignal', () => {
  it('is true when a headword has no recorded state yet for any of its senses', () => {
    expect(hasUnmetGraduationSignal('w1', ['senseA'], new Map(), config)).toBe(true);
  });

  it('is true when ANY one of a headword\'s real senses has not yet graduated, even if another has', () => {
    const graduatedState: GraduationState = {
      ...startGraduation('w1', 'senseA'),
      directRetrievalSuccess: true,
      delayedRecallSuccess: true,
      deepeningTypesSucceeded: ['context_blank', 'synonym_meaning_discrimination'],
      validStreak: 3,
      bestValidStreak: 3,
    };
    const graduationByKey = new Map<string, GraduationState>([
      ['w1::senseA', graduatedState],
      ['w1::senseB', startGraduation('w1', 'senseB')], // not graduated
    ]);
    expect(hasUnmetGraduationSignal('w1', ['senseA', 'senseB'], graduationByKey, config)).toBe(true);
  });

  it('is false only once EVERY real sense of the headword has graduated', () => {
    const graduatedState = (senseId: string): GraduationState => ({
      ...startGraduation('w1', senseId),
      directRetrievalSuccess: true,
      delayedRecallSuccess: true,
      deepeningTypesSucceeded: ['context_blank', 'synonym_meaning_discrimination'],
      validStreak: 3,
      bestValidStreak: 3,
    });
    const graduationByKey = new Map<string, GraduationState>([
      ['w1::senseA', graduatedState('senseA')],
      ['w1::senseB', graduatedState('senseB')],
    ]);
    expect(hasUnmetGraduationSignal('w1', ['senseA', 'senseB'], graduationByKey, config)).toBe(false);
  });

  it('falls back to the word-level bucket when no real senseIds are given (word-level-only types)', () => {
    const graduationByKey = new Map<string, GraduationState>([['w1::_word_level', startGraduation('w1')]]);
    expect(hasUnmetGraduationSignal('w1', [], graduationByKey, config)).toBe(true);
  });
});

describe('prioritizeByExposureAndSignals', () => {
  it('moves under-exposed words (< threshold) to the front, ahead of an over-exposed word', () => {
    const exposureCounts = new Map([['heavy', 10], ['light', 1]]);
    const result = prioritizeByExposureAndSignals(['heavy', 'light', 'other'], exposureCounts, () => false, 3);
    expect(result[result.length - 1]).toBe('heavy'); // the only over-threshold word sinks to the back
    expect(result.slice(0, 2).sort()).toEqual(['light', 'other']); // both under threshold (0 and 1 exposures)
  });

  it('moves a word with an unmet graduation signal to the front even if it is NOT under-exposed', () => {
    const exposureCounts = new Map([['overexposedButUnmet', 20], ['fine', 5]]);
    const result = prioritizeByExposureAndSignals(['fine', 'overexposedButUnmet'], exposureCounts, (h) => h === 'overexposedButUnmet', 3);
    expect(result[0]).toBe('overexposedButUnmet');
  });

  it('"과다 노출 감쇠": among the non-priority remainder, sinks the most-exposed words to the back', () => {
    const exposureCounts = new Map([['mostExposed', 50], ['midExposed', 10], ['leastExposed', 5]]);
    const result = prioritizeByExposureAndSignals(['mostExposed', 'leastExposed', 'midExposed'], exposureCounts, () => false, 0);
    expect(result).toEqual(['leastExposed', 'midExposed', 'mostExposed']);
  });

  it('never drops or invents a word -- output is always a permutation of the input pool', () => {
    const pool = ['a', 'b', 'c', 'd'];
    const exposureCounts = new Map([['a', 5], ['c', 1]]);
    const result = prioritizeByExposureAndSignals(pool, exposureCounts, (h) => h === 'd', 3);
    expect(result.slice().sort()).toEqual(pool.slice().sort());
  });
});

describe('exposure hold', () => {
  const pools = { introduced: ['held', 'fresh'], recentLesson: ['held'], weakEarlier: ['held', 'fresh'], longTermOrWrong: ['held', 'fresh'] };
  const counts = new Map([['held', EXPOSURE_HOLD_THRESHOLD], ['fresh', EXPOSURE_HOLD_THRESHOLD - 1]]);
  const unmet = () => true;

  it('takes an over-exposed, ungraduated word out of every active pool', () => {
    const out = applyExposureHold(pools, counts, unmet, () => false);
    expect(out.held).toEqual(['held']);
    expect(out.introduced).toEqual(['fresh']);
    expect(out.recentLesson).toEqual([]);
    expect(out.weakEarlier).toEqual(['fresh']);
    expect(out.longTermOrWrong).toEqual(['fresh']);
  });

  it('keeps the held word in the long-term pool on a day its slow review is due', () => {
    const out = applyExposureHold(pools, counts, unmet, (h) => h === 'held');
    expect(out.longTermOrWrong).toEqual(['held', 'fresh']);
    expect(out.introduced).toEqual(['fresh']);
  });

  it('never holds a word whose graduation is already complete', () => {
    const out = applyExposureHold(pools, counts, () => false, () => false);
    expect(out.held).toEqual([]);
    expect(out.introduced).toEqual(['held', 'fresh']);
  });

  it('a held word is due for review again only after the interval since it was last seen', () => {
    const g = new Map<string, GraduationState>([['w1::s', recordGraduationEvent(startGraduation('w1', 's'), { questionType: 'context_blank', correct: false, localDate: '2026-01-10' }, config)]]);
    expect(heldReviewDue('w1', g, '2026-01-16')).toBe(false);
    expect(heldReviewDue('w1', g, '2026-01-17')).toBe(true);
    expect(heldReviewDue('never-seen', g, '2026-01-11')).toBe(true);
  });
});
