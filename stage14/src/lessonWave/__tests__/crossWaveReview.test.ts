import { describe, expect, it } from 'vitest';
import type { WaveState } from '../../../../stage12/src/types.js';
import { graduationKey, startGraduation, recordGraduationEvent } from '../../mastery/graduation.js';
import type { GraduationState, MasterySignalConfig } from '../../mastery/types.js';
import { crossWaveUnresolvedHeadwordIds } from '../crossWaveReview.js';

function fakeWave(overrides: Partial<WaveState>): WaveState {
  return {
    waveId: 'w',
    poolId: 'pilot50',
    chapterIndex: 0,
    waveIndex: 0,
    targetNewWordCount: 10,
    candidatePoolSize: 10,
    candidateHeadwordIds: [],
    introducedHeadwordIds: [],
    confirmedHeadwordIds: [],
    lessonsCompleted: 0,
    completionCriteria: { mode: 'lesson_budget_exhausted', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: 12 },
    status: 'in_progress',
    startedAtUtc: '2026-01-01T00:00:00.000Z',
    completedAtUtc: null,
    timeAttackUnlocked: false,
    ...overrides,
  };
}

const config: MasterySignalConfig = {
  deepeningTypes: new Set(['context_blank', 'context_meaning_choice']),
  directRetrievalTypes: new Set(['definition_to_word']),
  simpleTypes: new Set(['word_to_definition']),
  delayedRecallCheckpointDays: [3, 7],
  requiredDeepeningTypeCount: 2,
};

/** Drives one (headwordId, senseId) through every signal this config requires, across several
 * distinct calendar days (daily dedup means a 3-streak cannot happen within one day). */
function graduatedState(headwordId: string, senseId: string | null = null): GraduationState {
  let s = startGraduation(headwordId, senseId);
  s = recordGraduationEvent(s, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
  s = recordGraduationEvent(s, { questionType: 'context_meaning_choice', correct: true, localDate: '2026-01-02' }, config);
  s = recordGraduationEvent(s, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-03' }, config);
  s = recordGraduationEvent(s, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-04' }, config); // D+3 delayed recall
  s = recordGraduationEvent(s, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-05' }, config);
  return s;
}

function graduationMap(entries: Array<[string, string | null, GraduationState]>): Map<string, GraduationState> {
  return new Map(entries.map(([headwordId, senseId, state]) => [graduationKey(headwordId, senseId), state]));
}

describe('crossWaveUnresolvedHeadwordIds', () => {
  it('a word introduced but never graduated keeps appearing even after its wave completes', () => {
    const wave = fakeWave({ waveId: 'w1', status: 'completed', introducedHeadwordIds: ['a', 'b'], confirmedHeadwordIds: ['a'] });
    const unresolved = crossWaveUnresolvedHeadwordIds([wave], new Map(), config); // nobody graduated
    expect(unresolved).toEqual(['a', 'b']);
  });

  it('a graduated word is excluded, even if it was wave-confirmed under the readiness bar', () => {
    const wave = fakeWave({ waveId: 'w1', status: 'completed', introducedHeadwordIds: ['a', 'b'], confirmedHeadwordIds: ['a', 'b'] });
    const graduation = graduationMap([['a', null, graduatedState('a')]]); // only 'a' actually graduated
    const unresolved = crossWaveUnresolvedHeadwordIds([wave], graduation, config);
    expect(unresolved).toEqual(['b']);
  });

  it('a word with multiple tested senses is unresolved until EVERY tested sense has graduated independently', () => {
    const wave = fakeWave({ waveId: 'w1', introducedHeadwordIds: ['a'] });
    const graduation = graduationMap([
      ['a', 'sense1', graduatedState('a', 'sense1')],
      ['a', 'sense2', startGraduation('a', 'sense2')], // sense2 never graduated -- no credit borrowed from sense1
    ]);
    expect(crossWaveUnresolvedHeadwordIds([wave], graduation, config)).toEqual(['a']);

    const bothGraduated = graduationMap([
      ['a', 'sense1', graduatedState('a', 'sense1')],
      ['a', 'sense2', graduatedState('a', 'sense2')],
    ]);
    expect(crossWaveUnresolvedHeadwordIds([wave], bothGraduated, config)).toEqual([]);
  });

  it('real bug fix: a word with MULTIPLE real senses is never reported resolved just because the ONE sense touched so far happens to have graduated -- its other, not-yet-exposed senses must still count as unmet, not "don\'t exist"', () => {
    const wave = fakeWave({ waveId: 'w1', introducedHeadwordIds: ['a'] });
    // Only sense1 has EVER been recorded for 'a' -- sense2 has no key in the graduation map at
    // all yet, simply because it hasn't been exposed. Without passing the word's real, complete
    // sense list, the old inference-from-map-keys-only logic would wrongly treat 'a' as resolved
    // here (it only sees the one key that exists, and that one is graduated).
    const graduation = graduationMap([['a', 'sense1', graduatedState('a', 'sense1')]]);
    const realSenseIds = new Map<string, readonly string[]>([['a', ['sense1', 'sense2']]]);
    expect(crossWaveUnresolvedHeadwordIds([wave], graduation, config)).toEqual([]); // old behavior: wrongly "resolved"
    expect(crossWaveUnresolvedHeadwordIds([wave], graduation, config, realSenseIds)).toEqual(['a']); // fixed: sense2 is untested, not nonexistent

    // Once sense2 is also graduated, 'a' is genuinely resolved.
    const bothGraduated = graduationMap([
      ['a', 'sense1', graduatedState('a', 'sense1')],
      ['a', 'sense2', graduatedState('a', 'sense2')],
    ]);
    expect(crossWaveUnresolvedHeadwordIds([wave], bothGraduated, config, realSenseIds)).toEqual([]);
  });

  it('"_word_level" bucket never blocks graduation once a real sense exists -- it can only ever gather ONE deepening type by construction, so requiring it too would make graduation permanently impossible', () => {
    const wave = fakeWave({ waveId: 'w1', introducedHeadwordIds: ['a'] });
    const graduation = graduationMap([
      ['a', 'sense1', graduatedState('a', 'sense1')], // the one real sense fully graduated
      ['a', null, startGraduation('a', null)], // '_word_level' bucket, touched but never graduated (e.g. a cumulative_review event that Stage10 never disambiguated)
    ]);
    expect(crossWaveUnresolvedHeadwordIds([wave], graduation, config)).toEqual([]); // resolved despite the ungraduated word-level bucket
  });

  it('the "_word_level" bucket IS the deciding bucket when it is the ONLY evidence ever recorded for this word (no enrichment, no real sense ever disambiguated)', () => {
    const wave = fakeWave({ waveId: 'w1', introducedHeadwordIds: ['a'] });
    const notGraduated = graduationMap([['a', null, startGraduation('a', null)]]);
    expect(crossWaveUnresolvedHeadwordIds([wave], notGraduated, config)).toEqual(['a']);

    const graduated = graduationMap([['a', null, graduatedState('a', null)]]);
    expect(crossWaveUnresolvedHeadwordIds([wave], graduated, config)).toEqual([]);
  });

  it('aggregates across MULTIPLE waves/chapters, oldest first, without duplicates', () => {
    const wave1 = fakeWave({ waveId: 'w1', chapterIndex: 0, status: 'completed', introducedHeadwordIds: ['a', 'b'] });
    const wave2 = fakeWave({ waveId: 'w2', chapterIndex: 1, status: 'in_progress', introducedHeadwordIds: ['b', 'c'] });
    const unresolved = crossWaveUnresolvedHeadwordIds([wave1, wave2], new Map(), config);
    expect(unresolved).toEqual(['a', 'b', 'c']); // 'b' only once, in its first-seen position
  });
});
