import { describe, expect, it } from 'vitest';
import { averageResponseTimeMs, graduationKey, graduationProgress, isGraduated, recordGraduationEvent, startGraduation } from '../graduation.js';
import type { MasterySignalConfig } from '../types.js';

const config: MasterySignalConfig = {
  deepeningTypes: new Set(['context_blank', 'context_meaning_choice', 'synonym_meaning_discrimination']),
  directRetrievalTypes: new Set(['definition_to_word', 'conditional_production']),
  simpleTypes: new Set(['word_to_definition', 'word_to_korean_gloss', 'listening_word_choice']),
  delayedRecallCheckpointDays: [3, 7],
  requiredDeepeningTypeCount: 2,
};

describe('graduationKey / senseId bucketing (mirrors Stage11 fsrsAdapter.cardKeyFor)', () => {
  it('buckets a null/undefined/candidate senseId into the shared _word_level key', () => {
    expect(graduationKey('w1', null)).toBe('w1::_word_level');
    expect(graduationKey('w1', undefined)).toBe('w1::_word_level');
    expect(graduationKey('w1', 'candidate')).toBe('w1::_word_level');
  });

  it('uses the real senseId when one is disambiguated', () => {
    expect(graduationKey('w1', 'wn::w1::oewn-x__1.00.00..')).toBe('w1::wn::w1::oewn-x__1.00.00..');
  });
});

describe('graduation: requires direct retrieval, delayed recall and 2 distinct deepening types -- all WITHIN the same sense', () => {
  it('a fresh word-sense is not graduated', () => {
    expect(isGraduated(startGraduation('w1'), config)).toBe(false);
    expect(graduationProgress(startGraduation('w1'), config)).toBe(0);
  });

  it('단순 문제는 제외: any number of correct answers on simple types never graduates a word, and never advances the valid streak', () => {
    let state = startGraduation('w1');
    for (const localDate of ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05']) {
      state = recordGraduationEvent(state, { questionType: 'word_to_definition', correct: true, localDate }, config);
    }
    expect(state.validStreak).toBe(0);
    expect(isGraduated(state, config)).toBe(false);
  });

  it('당일 최대 1회 인정 (streak only): 3 correct answers of a valid type on the SAME day count as only 1 toward the streak', () => {
    let state = startGraduation('w1');
    for (let i = 0; i < 3; i++) {
      state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    }
    expect(state.validStreak).toBe(1); // not 3 -- same-day cramming does not count 3x
  });

  it('a second same-day non-simple event leaves the streak untouched even if it is WRONG (no double-penalty in one sitting)', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    expect(state.validStreak).toBe(1);
    state = recordGraduationEvent(state, { questionType: 'context_meaning_choice', correct: false, localDate: '2026-01-01' }, config); // same day, wrong
    expect(state.validStreak).toBe(1); // untouched, not reset to 0 -- that day's one slot was already used
  });

  it('직접 인출과 심화 2종은 당일에도 각각 인정: both can be satisfied by events on the SAME day, unlike the streak -- but all WITHIN one sense\'s own state', () => {
    let state = startGraduation('w1');
    // all three on day 1, all recorded against the SAME GraduationState (one sense).
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'synonym_meaning_discrimination', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-01' }, config);
    expect(state.directRetrievalSuccess).toBe(true);
    expect(state.deepeningTypesSucceeded).toEqual(['context_blank', 'synonym_meaning_discrimination']);
    // but the streak only advanced once (today's one slot), despite 3 non-simple correct answers.
    expect(state.validStreak).toBe(1);
  });

  it('의미 간 교차 인정 금지: two DIFFERENT senses of the same word never share evidence -- each GraduationState is independent', () => {
    let senseA = startGraduation('w1', 'senseA');
    let senseB = startGraduation('w1', 'senseB');
    senseA = recordGraduationEvent(senseA, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    senseA = recordGraduationEvent(senseA, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-02' }, config);
    // senseB never received any event -- must show ZERO progress, never inherit senseA's evidence.
    expect(senseB.deepeningTypesSucceeded).toEqual([]);
    expect(senseB.directRetrievalSuccess).toBe(false);
    expect(isGraduated(senseB, config)).toBe(false);
  });

  it('유효 문제 3회 연속 정답 requires 3 DIFFERENT days precisely because of the daily cap', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'context_meaning_choice', correct: true, localDate: '2026-01-02' }, config);
    expect(state.validStreak).toBe(2);
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-03' }, config);
    expect(state.validStreak).toBe(3);
  });

  it('an incorrect counted answer resets the streak to 0', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: false, localDate: '2026-01-02' }, config);
    expect(state.validStreak).toBe(0);
    expect(state.bestValidStreak).toBe(1); // high-water mark survives the reset
  });

  it('심화 2종: deepening diversity requires 2 DISTINCT types, not the same type twice', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-02' }, config);
    expect(state.deepeningTypesSucceeded).toEqual(['context_blank']); // still only 1 distinct type
    state = recordGraduationEvent(state, { questionType: 'synonym_meaning_discrimination', correct: true, localDate: '2026-01-03' }, config);
    expect(state.deepeningTypesSucceeded).toEqual(['context_blank', 'synonym_meaning_discrimination']);
  });

  it('D+3 또는 D+7 이후 회상: a correct valid-type answer before the gap reaches 3 days does not satisfy delayed recall', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: false, localDate: '2026-01-01' }, config); // sets firstExposure, not a success
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-02' }, config); // gap 1, too soon
    expect(state.delayedRecallSuccess).toBe(false);
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-04' }, config); // gap 3
    expect(state.delayedRecallSuccess).toBe(true);
  });

  it('the consecutive-correct streak is not a condition: wrong answers in between do not block graduation', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: false, localDate: '2026-01-02' }, config);
    state = recordGraduationEvent(state, { questionType: 'synonym_meaning_discrimination', correct: true, localDate: '2026-01-03' }, config);
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: false, localDate: '2026-01-04' }, config);
    expect(isGraduated(state, config)).toBe(false); // no direct retrieval yet
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-05' }, config);
    expect(state.bestValidStreak).toBeLessThan(3);
    expect(isGraduated(state, config)).toBe(true);
    expect(graduationProgress(state, config)).toBe(1);
  });

  it('delayed recall is still required: all other signals on days 1-2 do not graduate the sense', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'synonym_meaning_discrimination', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-02' }, config);
    expect(isGraduated(state, config)).toBe(false);
  });

  it('graduates only once direct_retrieval, delayed_recall, 2 deepening types have all occurred', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'synonym_meaning_discrimination', correct: true, localDate: '2026-01-02' }, config);
    expect(isGraduated(state, config)).toBe(false); // no direct retrieval, no delayed recall yet
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-04' }, config); // streak 3, direct retrieval, gap 3 from day 1
    expect(isGraduated(state, config)).toBe(true);
  });

  it('진행도는 보존된다: once graduated, a LATER wrong answer that resets the live validStreak to 0 must never un-graduate the sense (real bug: this previously let "조기 졸업" counts exceed the final graduated-word total, reading over 100%)', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-01' }, config);
    state = recordGraduationEvent(state, { questionType: 'synonym_meaning_discrimination', correct: true, localDate: '2026-01-02' }, config);
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: true, localDate: '2026-01-04' }, config);
    expect(isGraduated(state, config)).toBe(true);
    expect(state.validStreak).toBe(3);

    // A wrong answer the next day resets the LIVE streak to 0 -- but the sense already proved it
    // could hold a 3-streak once, which is the actual evidence the bar asks for.
    state = recordGraduationEvent(state, { questionType: 'definition_to_word', correct: false, localDate: '2026-01-05' }, config);
    expect(state.validStreak).toBe(0);
    expect(state.bestValidStreak).toBe(3); // the high-water mark is never erased
    expect(isGraduated(state, config)).toBe(true); // still graduated -- permanent, not flickering
  });

  it('반응 속도를 기록: response times are recorded for every event, simple types included, as an average', () => {
    let state = startGraduation('w1');
    expect(averageResponseTimeMs(state)).toBeNull();
    state = recordGraduationEvent(state, { questionType: 'word_to_definition', correct: true, localDate: '2026-01-01', responseTimeMs: 2000 }, config);
    state = recordGraduationEvent(state, { questionType: 'context_blank', correct: true, localDate: '2026-01-02', responseTimeMs: 4000 }, config);
    expect(averageResponseTimeMs(state)).toBe(3000);
  });

  it('firstExposureLocalDate is set on the FIRST exposure regardless of correctness or type, not the first counted success', () => {
    let state = startGraduation('w1');
    state = recordGraduationEvent(state, { questionType: 'word_to_definition', correct: false, localDate: '2026-01-01' }, config); // simple type
    expect(state.firstExposureLocalDate).toBe('2026-01-01');
  });
});

describe('mastered by pre-check + deep check', () => {
  it('counts as graduated with full progress, and later events keep it graduated', () => {
    const state = { ...startGraduation('w1', 's1'), masteredByCheckLocalDate: '2027-01-01' };
    expect(isGraduated(state, config)).toBe(true);
    expect(graduationProgress(state, config)).toBe(1);
    const after = recordGraduationEvent(state, { questionType: 'word_to_definition', correct: false, localDate: '2027-01-02' }, config);
    expect(isGraduated(after, config)).toBe(true);
  });
});
