import { describe, expect, it } from 'vitest';
import type { WaveState } from '../../../../stage12/src/types.js';
import { currentLessonIndex, hasUnintroducedWords, isWaveLessonsComplete, lessonPhase, lessonPhaseFor, newWordCapacity } from '../lessonPacing.js';

function fakeWave(overrides: Partial<WaveState> = {}): WaveState {
  return {
    waveId: 'pilot50:ch0:w0',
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

describe('currentLessonIndex / isWaveLessonsComplete', () => {
  it('lesson 1 before any lesson is completed', () => {
    expect(currentLessonIndex(fakeWave({ lessonsCompleted: 0 }))).toBe(1);
    expect(isWaveLessonsComplete(fakeWave({ lessonsCompleted: 0 }))).toBe(false);
  });

  it('lesson index advances by exactly one lesson at a time, never more', () => {
    expect(currentLessonIndex(fakeWave({ lessonsCompleted: 5 }))).toBe(6);
  });

  it('wave completes at exactly 12 lessons, not before', () => {
    expect(isWaveLessonsComplete(fakeWave({ lessonsCompleted: 11 }))).toBe(false);
    expect(currentLessonIndex(fakeWave({ lessonsCompleted: 11 }))).toBe(12);
    expect(isWaveLessonsComplete(fakeWave({ lessonsCompleted: 12 }))).toBe(true);
  });

  it('lesson index never exceeds 12 even if lessonsCompleted somehow overshoots', () => {
    expect(currentLessonIndex(fakeWave({ lessonsCompleted: 15 }))).toBe(12);
  });
});

describe('"도입 단어는 일차가 아니라 레슨에 따라, 단어 풀이 소진될 때까지 도입" -- hasUnintroducedWords / lessonPhase are pool-driven, not lesson-number-driven', () => {
  it('new_and_cumulative while any candidate remains unintroduced, no matter how many lessons have run', () => {
    // A SMALLER custom wave target (e.g. 4 words) can exhaust its pool well before lesson 10 --
    // the old design would have kept forcing new_and_cumulative through lesson 10 regardless.
    const wave = fakeWave({ candidateHeadwordIds: ['a', 'b', 'c', 'd'], introducedHeadwordIds: ['a', 'b', 'c'], lessonsCompleted: 1 });
    expect(hasUnintroducedWords(wave)).toBe(true);
    expect(lessonPhase(wave)).toBe('new_and_cumulative');
  });

  it('review_only the moment every candidate is introduced, even far earlier than lesson 11', () => {
    const wave = fakeWave({ candidateHeadwordIds: ['a', 'b', 'c', 'd'], introducedHeadwordIds: ['a', 'b', 'c', 'd'], lessonsCompleted: 2 });
    expect(hasUnintroducedWords(wave)).toBe(false);
    expect(lessonPhase(wave)).toBe('review_only');
  });

  it('still new_and_cumulative at lesson 11+ when a LARGER custom wave target still has real supply left -- no hardcoded lesson-11 cutoff', () => {
    const candidateHeadwordIds = Array.from({ length: 30 }, (_, i) => `w${i}`);
    const introducedHeadwordIds = candidateHeadwordIds.slice(0, 22); // 4 + 2*9 = 22 introduced by lesson 10
    const wave = fakeWave({ candidateHeadwordIds, introducedHeadwordIds, lessonsCompleted: 10 });
    expect(hasUnintroducedWords(wave)).toBe(true);
    expect(lessonPhase(wave)).toBe('new_and_cumulative');
  });

  it('review_only once a 22-word default wave is fully introduced (the common case, by lesson 10)', () => {
    const candidateHeadwordIds = Array.from({ length: 22 }, (_, i) => `w${i}`);
    const wave = fakeWave({ candidateHeadwordIds, introducedHeadwordIds: candidateHeadwordIds, lessonsCompleted: 10 });
    expect(lessonPhase(wave)).toBe('review_only');
  });
});

describe('lessons 11-12 of a wave are review-only', () => {
  it('never introduce new words, even with words left in the pool; lessons 1-10 follow the pool', () => {
    const wave = fakeWave({ candidateHeadwordIds: ['a', 'b'], introducedHeadwordIds: [] });
    expect(lessonPhaseFor(wave, 10)).toBe('new_and_cumulative');
    expect(lessonPhaseFor(wave, 11)).toBe('review_only');
    expect(lessonPhaseFor(wave, 12)).toBe('review_only');
  });
});

describe('newWordCapacity', () => {
  it('lessons 1-10 can introduce 4 + 2x9 = 22 words', () => {
    expect(newWordCapacity()).toBe(22);
    expect(newWordCapacity(1)).toBe(4);
    expect(newWordCapacity(0)).toBe(0);
  });
});
