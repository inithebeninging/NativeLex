import { describe, expect, it } from 'vitest';
import type { WaveState } from '../../../../stage12/src/types.js';
import { assignLessonSlots, earlierLessonQuota, type SlotAssignmentInputs } from '../slotAssignment.js';
import { guaranteeCollocationSlot } from '../collocationGuarantee.js';
import { lessonOfIntroduction } from '../waveLessonWords.js';

/** 22 words of a full wave: lesson 1 = w0-w3, lesson L>=2 = w(2L)..w(2L+1). */
const WORDS = Array.from({ length: 22 }, (_, i) => `w${i}`);
const lessonWords = (l: number) => (l === 1 ? WORDS.slice(0, 4) : WORDS.slice(2 * l, 2 * l + 2));

function fakeWave(overrides: Partial<WaveState> = {}): WaveState {
  return {
    waveId: 'pilot50:ch0:w0', poolId: 'pilot50', chapterIndex: 0, waveIndex: 0,
    targetNewWordCount: 22, candidatePoolSize: 22, candidateHeadwordIds: WORDS,
    introducedHeadwordIds: [], confirmedHeadwordIds: [], lessonsCompleted: 0,
    completionCriteria: { mode: 'lesson_budget_exhausted', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: 12 },
    status: 'in_progress', startedAtUtc: '2026-01-01T00:00:00.000Z', completedAtUtc: null, timeAttackUnlocked: false,
    ...overrides,
  };
}

/** Inputs for wave lesson `lessonIndex`, lessons before it played with the standard intake. */
function lessonInputs(lessonIndex: number, overrides: Partial<SlotAssignmentInputs> = {}): SlotAssignmentInputs {
  const before = Math.min(lessonIndex - 1, 10);
  const introduced = WORDS.slice(0, before === 0 ? 0 : 4 + 2 * (before - 1));
  return {
    wave: fakeWave({ introducedHeadwordIds: introduced, lessonsCompleted: lessonIndex - 1 }),
    lessonIndex,
    newCandidatePool: lessonIndex <= 10 ? lessonWords(lessonIndex) : [],
    introducedPool: introduced,
    reviewPoolRecentLesson: [], reviewPoolWeakEarlier: [], reviewPoolLongTermOrWrong: [],
    enrichedHeadwordIds: new Set(WORDS),
    alreadyProducedThisWave: new Set(),
    ...overrides,
  };
}

/** Questions (not introductions) per source lesson; 0 = this lesson's new words. */
function questionsByLesson(lessonIndex: number, inputs = lessonInputs(lessonIndex)): Record<number, number> {
  const plan = assignLessonSlots(inputs);
  const newWords = new Set(inputs.newCandidatePool);
  const out: Record<number, number> = {};
  for (const s of plan.slots) {
    if (s.role === 'context_intro') continue;
    const l = newWords.has(s.headwordId) ? 0 : lessonOfIntroduction(inputs.wave, s.headwordId)!;
    out[l] = (out[l] ?? 0) + 1;
  }
  return out;
}

describe('12-question layout ("12문제 구성")', () => {
  it('every wave lesson has 12 slots', () => {
    for (let l = 1; l <= 12; l++) expect(assignLessonSlots(lessonInputs(l)).slots).toHaveLength(12);
  });

  it('lesson 1: 4 new words introduced, 2 questions on each', () => {
    const plan = assignLessonSlots(lessonInputs(1));
    expect(plan.slots.filter((s) => s.role === 'context_intro').map((s) => s.headwordId)).toEqual(lessonWords(1));
    expect(questionsByLesson(1)).toEqual({ 0: 8 });
  });

  it('lesson 2: 2 new words x2, 6 questions on lesson 1 words', () => {
    expect(questionsByLesson(2)).toEqual({ 0: 4, 1: 6 });
  });

  it('lesson 3: 4 on new words, 2 on lesson 2, 4 on lesson 1', () => {
    expect(questionsByLesson(3)).toEqual({ 0: 4, 2: 2, 1: 4 });
  });

  it('lesson 4 on: 4 on new words, 2 on lesson N-1, 2 on lesson N-2, 2 on lessons 1..N-3', () => {
    expect(questionsByLesson(4)).toEqual({ 0: 4, 3: 2, 2: 2, 1: 2 });
    const l7 = questionsByLesson(7);
    expect(l7[0]).toBe(4);
    expect(l7[6]).toBe(2);
    expect(l7[5]).toBe(2);
    expect([1, 2, 3, 4].reduce((a, l) => a + (l7[l] ?? 0), 0)).toBe(2);
    expect(earlierLessonQuota(10)).toEqual([{ lessons: [9], count: 2 }, { lessons: [8], count: 2 }, { lessons: [1, 2, 3, 4, 5, 6, 7], count: 2 }]);
  });

  it('review lessons 11-12: 2 each on lessons 8, 9, 10 first, then 6 random wave words', () => {
    for (const l of [11, 12]) {
      const inputs = lessonInputs(l);
      const plan = assignLessonSlots(inputs);
      expect(plan.phase).toBe('review_only');
      expect(plan.slots.some((s) => s.role === 'context_intro')).toBe(false);
      const origins = plan.slots.map((s) => lessonOfIntroduction(inputs.wave, s.headwordId));
      // First 6 in the plan's pick order are interleaved with nothing (no new words), so the
      // first six slots are exactly the lessons 8-10 words.
      expect(origins.slice(0, 6).sort()).toEqual([10, 10, 8, 8, 9, 9].sort());
      expect(origins.slice(6).every((o) => o !== null)).toBe(true);
    }
  });

  it('review lessons: the random part is reproducible and differs between lesson 11 and 12', () => {
    const a = assignLessonSlots(lessonInputs(11)).slots.map((s) => s.headwordId);
    expect(assignLessonSlots(lessonInputs(11)).slots.map((s) => s.headwordId)).toEqual(a);
    expect(assignLessonSlots(lessonInputs(12)).slots.map((s) => s.headwordId).slice(6)).not.toEqual(a.slice(6));
  });

  it('no word gets more than 2 questions in a lesson', () => {
    for (let l = 1; l <= 12; l++) {
      const counts = new Map<string, number>();
      for (const s of assignLessonSlots(lessonInputs(l)).slots) if (s.role !== 'context_intro') counts.set(s.headwordId, (counts.get(s.headwordId) ?? 0) + 1);
      expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
    }
  });

  it('roles: intros first, one "learned today" check per new word, the 4 deepening types, one production', () => {
    const plan = assignLessonSlots(lessonInputs(5));
    expect(plan.slots.slice(0, 2).every((s) => s.role === 'context_intro')).toBe(true);
    expect([...new Set(plan.slots.filter((s) => s.reviewSource === 'today').map((s) => s.headwordId))].sort()).toEqual(lessonWords(5));
    expect(plan.slots.filter((s) => s.role === 'deepening_discrimination').map((s) => s.deepeningSubType))
      .toEqual(['nuance', 'novel_sentence', 'synonym_discrimination', 'collocation_discrimination']);
    expect(plan.slots.filter((s) => s.role === 'conditional_production')).toHaveLength(1);
    // A new word is never asked right after its own introduction.
    expect(lessonWords(5)).not.toContain(plan.slots[2]!.headwordId);
  });

  it('earlier-lesson slots carry the lesson that introduced their word', () => {
    const plan = assignLessonSlots(lessonInputs(4));
    const s = plan.slots.find((x) => x.role === 'cumulative_review' && x.reviewSource !== 'today')!;
    expect(s.fromLesson).toBe(lessonOfIntroduction(lessonInputs(4).wave, s.headwordId));
  });

  it('production prefers a word not yet asked to produce this wave', () => {
    const produced = new Set(WORDS.slice(0, 8).filter((w) => w !== 'w0'));
    const plan = assignLessonSlots(lessonInputs(4, { alreadyProducedThisWave: produced }));
    const p = plan.slots.find((s) => s.role === 'conditional_production')!;
    expect(produced.has(p.headwordId)).toBe(false);
  });

  it('a thin earlier group hands its share to other wave words, keeping 12 slots', () => {
    const inputs = lessonInputs(3);
    const plan = assignLessonSlots({ ...inputs, wave: { ...inputs.wave, introducedHeadwordIds: ['w0', 'w4', 'w5'] } });
    expect(plan.slots.length).toBeGreaterThanOrEqual(10);
  });

  it('fewer new words than wanted: still a full lesson from earlier words', () => {
    const plan = assignLessonSlots(lessonInputs(6, { newCandidatePool: ['w12'] }));
    expect(plan.slots.filter((s) => s.role === 'context_intro')).toHaveLength(1);
    expect(plan.slots).toHaveLength(12);
  });
});

describe('collocation question stays pinned', () => {
  it('swaps a collocation-ready word into the collocation slot without changing who gets how many questions', () => {
    for (const l of [2, 6, 11]) {
      const inputs = lessonInputs(l);
      const plan = assignLessonSlots(inputs);
      const ready = plan.slots.filter((s) => s.role !== 'context_intro').at(-1)!.headwordId;
      const pinned = guaranteeCollocationSlot(plan, (h) => (h === ready ? 2 : 0), inputs.introducedPool);
      const target = pinned.slots.find((s) => s.requiresCollocation)!;
      expect(target.headwordId).toBe(ready);
      const count = (p: typeof plan) => p.slots.map((s) => s.headwordId).sort();
      expect(count(pinned)).toEqual(count(plan));
    }
  });
});

describe('phase is pool-driven', () => {
  it('lesson 10 still introduces; lessons 11-12 never do', () => {
    expect(assignLessonSlots(lessonInputs(10)).phase).toBe('new_and_cumulative');
    expect(assignLessonSlots(lessonInputs(11)).slots.some((s) => s.role === 'context_intro')).toBe(false);
  });
});

describe('lessonOfIntroduction', () => {
  it('uses the recorded lesson, else the standard intake by position', () => {
    const wave = fakeWave({ introducedHeadwordIds: WORDS.slice(0, 8), introducedAtLesson: { w7: 5 } });
    expect(lessonOfIntroduction(wave, 'w3')).toBe(1);
    expect(lessonOfIntroduction(wave, 'w4')).toBe(2);
    expect(lessonOfIntroduction(wave, 'w6')).toBe(3);
    expect(lessonOfIntroduction(wave, 'w7')).toBe(5);
    expect(lessonOfIntroduction(wave, 'x')).toBeNull();
  });
});

describe('per-play shuffle ("문제 순서·복습 슬롯은 섞어 출제")', () => {
  const words = (p: ReturnType<typeof assignLessonSlots>) => p.slots.map((s) => s.headwordId);
  const intros = (p: ReturnType<typeof assignLessonSlots>) => p.slots.filter((s) => s.role === 'context_intro').map((s) => s.headwordId);
  const counts = (p: ReturnType<typeof assignLessonSlots>) => [...words(p)].sort().join(',');

  it('keeps the new words and every word count, changes the order', () => {
    for (const l of [4, 7]) {
      const base = assignLessonSlots(lessonInputs(l));
      const plays = ['a', 'b', 'c', 'd'].map((seed) => assignLessonSlots(lessonInputs(l, { shuffleSeed: seed })));
      for (const p of plays) {
        expect(intros(p)).toEqual(intros(base));
        expect(counts(p)).toBe(counts(base));
        expect(questionsByLesson(l, lessonInputs(l, { shuffleSeed: 'a' }))).toEqual(questionsByLesson(l));
      }
      expect(plays.some((p) => words(p).join() !== words(base).join())).toBe(true);
    }
  });

  it('is reproducible without a seed and with the same seed', () => {
    expect(words(assignLessonSlots(lessonInputs(5)))).toEqual(words(assignLessonSlots(lessonInputs(5))));
    expect(words(assignLessonSlots(lessonInputs(5, { shuffleSeed: 'x' })))).toEqual(words(assignLessonSlots(lessonInputs(5, { shuffleSeed: 'x' }))));
  });

  it('review lessons: lessons 8-10 still give the first 6, the random 6 vary by play', () => {
    const plays = ['a', 'b', 'c', 'd', 'e'].map((seed) => assignLessonSlots(lessonInputs(11, { shuffleSeed: seed })));
    for (const p of plays) expect(p.slots).toHaveLength(12);
    expect(new Set(plays.map(counts)).size).toBeGreaterThan(1);
  });
});
