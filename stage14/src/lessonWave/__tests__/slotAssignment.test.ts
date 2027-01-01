import { describe, expect, it } from 'vitest';
import type { WaveState } from '../../../../stage12/src/types.js';
import { assignLessonSlots, type SlotAssignmentInputs } from '../slotAssignment.js';

const ALL_CANDIDATES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

function fakeWave(overrides: Partial<WaveState> = {}): WaveState {
  return {
    waveId: 'pilot50:ch0:w0',
    poolId: 'pilot50',
    chapterIndex: 0,
    waveIndex: 0,
    targetNewWordCount: 10,
    candidatePoolSize: 10,
    candidateHeadwordIds: ALL_CANDIDATES,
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

/** A wave whose entire candidate pool is already introduced -- lessonPhase (pool-driven, not
 * lesson-number-driven) resolves this to 'review_only' regardless of lessonIndex. */
function reviewOnlyWave(overrides: Partial<WaveState> = {}): WaveState {
  return fakeWave({ introducedHeadwordIds: ALL_CANDIDATES, ...overrides });
}

function baseInputs(overrides: Partial<SlotAssignmentInputs> = {}): SlotAssignmentInputs {
  return {
    wave: fakeWave(),
    lessonIndex: 2, // a "standard" new_and_cumulative lesson (2 context_intro slots) -- lesson 1 specifically gets 4 (see its own describe block below)
    newCandidatePool: ['new1', 'new2', 'new3'],
    introducedPool: ['intro1', 'intro2', 'intro3'],
    reviewPoolRecentLesson: ['rev1'],
    reviewPoolWeakEarlier: ['rev2'],
    reviewPoolLongTermOrWrong: ['rev3', 'rev4'],
    enrichedHeadwordIds: new Set(['intro1']),
    alreadyProducedThisWave: new Set(),
    ...overrides,
  };
}

describe('assignLessonSlots on a new_and_cumulative lesson', () => {
  it('produces 10 slots plus one check per new word, in the documented role order', () => {
    const plan = assignLessonSlots(baseInputs());
    expect(plan.slots).toHaveLength(12);
    expect(plan.slots.map((s) => s.role)).toEqual([
      'context_intro', 'context_intro',
      'deepening_discrimination', 'deepening_discrimination', 'deepening_discrimination', 'deepening_discrimination',
      'cumulative_review', 'cumulative_review', // today's words
      'cumulative_review', 'cumulative_review', 'cumulative_review',
      'conditional_production',
    ]);
    expect(plan.phase).toBe('new_and_cumulative');
  });

  it('context_intro slots draw from the new-candidate pool, not review or introduced pools', () => {
    const plan = assignLessonSlots(baseInputs());
    const contextSlots = plan.slots.filter((s) => s.role === 'context_intro');
    expect(contextSlots.every((s) => ['new1', 'new2', 'new3'].includes(s.headwordId))).toBe(true);
    expect(contextSlots.every((s) => !s.isFallback)).toBe(true);
  });

  it('deepening slots prefer enrichment-available words first, marking non-enriched ones as fallback', () => {
    const plan = assignLessonSlots(baseInputs());
    const deepSlots = plan.slots.filter((s) => s.role === 'deepening_discrimination');
    expect(deepSlots[0]!.headwordId).toBe('intro1'); // the only enriched word, placed first
    expect(deepSlots[0]!.isFallback).toBe(false);
    expect(deepSlots.slice(1).every((s) => s.isFallback)).toBe(true);
  });

  it('conditional_production picks a real word not yet asked to produce this wave -- "인식 객관식 2회 성공 의존성을 제거", no mastery gate at all', () => {
    const plan = assignLessonSlots(baseInputs());
    const prod = plan.slots.find((s) => s.role === 'conditional_production')!;
    // 'intro1' already reached the per-lesson repeat cap across the 4 deepening slots (see the
    // dedicated max-2-per-lesson test below), so production correctly moves on to 'intro2'.
    expect(prod.headwordId).toBe('intro2');
    expect(prod.isFallback).toBe(false);
  });

  it('conditional_production picks a DIFFERENT word once the first one has already produced this wave (variety, not an eligibility gate)', () => {
    const plan = assignLessonSlots(baseInputs({ alreadyProducedThisWave: new Set(['intro1']) }));
    const prod = plan.slots.find((s) => s.role === 'conditional_production')!;
    expect(prod.headwordId).not.toBe('intro1');
    expect(prod.isFallback).toBe(false);
  });

  it('conditional_production cycles back to an already-produced word rather than going empty once EVERY candidate has produced this wave', () => {
    const plan = assignLessonSlots(baseInputs({ alreadyProducedThisWave: new Set([...ALL_CANDIDATES, 'intro1', 'intro2', 'intro3', 'new1', 'new2', 'new3', 'rev1', 'rev2', 'rev3', 'rev4']) }));
    const prod = plan.slots.find((s) => s.role === 'conditional_production')!;
    expect(prod.headwordId).not.toBe('unavailable');
    expect(prod.isFallback).toBe(false);
  });

  it('reroutes context_intro to deepening_discrimination (never masquerades an old word as "new") when new-candidate intake is exhausted', () => {
    // "매 레슨에 새로운 단어 주는거 맞는지": a context_intro slot must never get filled with an
    // already-introduced word while still carrying the context_intro role -- study.ts's UI would
    // label that "New word -- warmup" for a word the learner has already seen. Once the wave's
    // new-candidate pool is exhausted, both of the lesson's context_intro slots become real
    // deepening_discrimination slots instead (honest review/nuance content), not a fake "new
    // word" wearing an old word's content.
    const plan = assignLessonSlots(baseInputs({ newCandidatePool: [] }));
    expect(plan.slots.filter((s) => s.role === 'context_intro')).toHaveLength(0);
    const deepeningSlots = plan.slots.filter((s) => s.role === 'deepening_discrimination');
    expect(deepeningSlots).toHaveLength(6); // original 4 + both rerouted context_intro slots
    expect(deepeningSlots.every((s) => s.headwordId !== 'unavailable')).toBe(true);
  });

  it('still hands out a genuinely new word, and only reroutes the SLOTS it cannot fill, when the pool has fewer new words than context_intro slots need', () => {
    const plan = assignLessonSlots(baseInputs({ newCandidatePool: ['new1'] }));
    const contextSlots = plan.slots.filter((s) => s.role === 'context_intro');
    expect(contextSlots).toHaveLength(1);
    expect(contextSlots[0]!.headwordId).toBe('new1');
    expect(contextSlots[0]!.isFallback).toBe(false);
    expect(plan.slots.filter((s) => s.role === 'deepening_discrimination')).toHaveLength(5); // 4 + 1 rerouted
  });
});

describe('lesson 1 is longer: word introduction is independent, not carved out of a fixed 10', () => {
  it('lesson 1 gets 4 context_intro slots (not 2), on top of the same fixed 8-slot core -- 12 slots total', () => {
    const plan = assignLessonSlots(baseInputs({ lessonIndex: 1, newCandidatePool: ['new1', 'new2', 'new3', 'new4'] }));
    expect(plan.slots).toHaveLength(12);
    expect(plan.slots.map((s) => s.role)).toEqual([
      'context_intro', 'context_intro', 'context_intro', 'context_intro',
      'deepening_discrimination', 'deepening_discrimination', 'deepening_discrimination', 'deepening_discrimination',
      'cumulative_review', 'cumulative_review', 'cumulative_review',
      'conditional_production',
    ]);
    const contextSlots = plan.slots.filter((s) => s.role === 'context_intro');
    expect(contextSlots.every((s) => !s.isFallback)).toBe(true);
  });

  it('lesson 2 onward: the standard 10 slots with 2 context_intro, plus a check of each of those 2 words', () => {
    const plan = assignLessonSlots(baseInputs({ lessonIndex: 2 }));
    expect(plan.slots).toHaveLength(12);
    const intro = plan.slots.filter((s) => s.role === 'context_intro').map((s) => s.headwordId);
    expect(intro).toHaveLength(2);
    expect(plan.slots.filter((s) => s.reviewSource === 'today').map((s) => s.headwordId)).toEqual(intro);
  });

  it('"그날 배운 단어 + 이전 날 단어": today checks come after the intros and deepening, the rest stay on earlier words', () => {
    const plan = assignLessonSlots(baseInputs({ lessonIndex: 3 }));
    const roles = plan.slots.map((s) => s.reviewSource === 'today' ? 'today' : s.role);
    expect(roles.indexOf('today')).toBeGreaterThan(roles.lastIndexOf('deepening_discrimination'));
    const intro = new Set(plan.slots.filter((s) => s.role === 'context_intro').map((s) => s.headwordId));
    const quiz = plan.slots.filter((s) => s.role !== 'context_intro');
    const todayQuiz = quiz.filter((s) => intro.has(s.headwordId)).length;
    expect(todayQuiz).toBeGreaterThanOrEqual(2);
    expect(quiz.length - todayQuiz).toBeGreaterThanOrEqual(6); // earlier days' words
  });

  it('a wave\'s 1st lesson and review-only lessons get no extra today checks', () => {
    expect(assignLessonSlots(baseInputs({ lessonIndex: 1 })).slots.some((s) => s.reviewSource === 'today')).toBe(false);
    expect(assignLessonSlots(baseInputs({ wave: reviewOnlyWave() })).slots.some((s) => s.reviewSource === 'today')).toBe(false);
  });
});

describe('"도입 단어는 일차가 아니라 레슨에 따라, 단어 풀이 소진될 때까지 도입" -- review phase is pool-driven, not lesson-number-driven', () => {
  it('a wave with real supply left introduces new words up to lesson 10; lessons 11-12 are review-only', () => {
    const wave = fakeWave({ candidateHeadwordIds: ALL_CANDIDATES, introducedHeadwordIds: ['a', 'b', 'c'], lessonsCompleted: 9 });
    const lesson10 = assignLessonSlots(baseInputs({ wave, lessonIndex: 10 }));
    expect(lesson10.phase).toBe('new_and_cumulative');
    expect(lesson10.slots.filter((s) => s.role === 'context_intro')).toHaveLength(2);
    const lesson11 = assignLessonSlots(baseInputs({ wave: { ...wave, lessonsCompleted: 10 }, lessonIndex: 11 }));
    expect(lesson11.phase).toBe('review_only');
    expect(lesson11.slots.filter((s) => s.role === 'context_intro')).toHaveLength(0);
  });

  it('a smaller wave whose pool is already fully introduced goes review_only immediately, even at lesson 2', () => {
    const wave = reviewOnlyWave({ lessonsCompleted: 1 });
    const plan = assignLessonSlots(baseInputs({ wave, lessonIndex: 2 }));
    expect(plan.phase).toBe('review_only');
    expect(plan.slots.filter((s) => s.role === 'context_intro')).toHaveLength(0);
  });
});

describe('"레슨당 동일 단어 최대 2회" -- max-2-same-word-per-lesson cap, enforced across ALL slots of one lesson', () => {
  it('a word that would naturally repeat across deepening slots never exceeds 2 uses in the whole lesson when alternatives exist', () => {
    // introducedPool has only 'intro1' enriched-for-deepening-priority but 3 real alternatives
    // exist too -- without the cap, cycling would legitimately put 'intro1' in slot 1 and 4 of
    // the 4 deepening slots (2x); the cap test here is that it never goes to a 3rd/4th use even
    // when it is also eligible for cumulative_review and conditional_production in the same lesson.
    const plan = assignLessonSlots(
      baseInputs({
        wave: fakeWave({ introducedHeadwordIds: ['a', 'b', 'c'] }), // the real, already-taught alternatives
        introducedPool: ['intro1'],
        reviewPoolRecentLesson: ['intro1'],
        reviewPoolWeakEarlier: ['intro1'],
        reviewPoolLongTermOrWrong: ['intro1'],
        enrichedHeadwordIds: new Set(['intro1']),
      })
    );
    const counts = new Map<string, number>();
    for (const slot of plan.slots) counts.set(slot.headwordId, (counts.get(slot.headwordId) ?? 0) + 1);
    expect(counts.get('intro1')).toBeLessThanOrEqual(2);
  });

  it('exceeds the cap only as an honest last resort when literally no other real word exists anywhere (never fabricates one)', () => {
    const plan = assignLessonSlots(
      baseInputs({
        wave: reviewOnlyWave({ candidateHeadwordIds: [], introducedHeadwordIds: [] }), // review_only: 9 cumulative_review slots, all from the review pools
        reviewPoolRecentLesson: ['onlyOne'],
        reviewPoolWeakEarlier: ['onlyOne'],
        reviewPoolLongTermOrWrong: ['onlyOne'],
        introducedPool: [],
        newCandidatePool: [],
      })
    );
    const reviewSlots = plan.slots.filter((s) => s.role === 'cumulative_review');
    expect(reviewSlots).toHaveLength(9);
    expect(reviewSlots.every((s) => s.headwordId === 'onlyOne')).toBe(true); // no alternative exists anywhere
  });
});

describe('assignLessonSlots on a genuinely empty lesson 1 (nothing introduced or due yet -- real first lesson of a wave)', () => {
  it('never quizzes a word before it is introduced -- every non-intro slot uses a word this lesson introduced, spread evenly', () => {
    const plan = assignLessonSlots(
      baseInputs({
        wave: fakeWave({ candidateHeadwordIds: ALL_CANDIDATES }), lessonIndex: 1, newCandidatePool: ALL_CANDIDATES,
        introducedPool: [], reviewPoolRecentLesson: [], reviewPoolWeakEarlier: [], reviewPoolLongTermOrWrong: [],
        enrichedHeadwordIds: new Set(ALL_CANDIDATES),
      })
    );
    const introduced = plan.slots.filter((s) => s.role === 'context_intro').map((s) => s.headwordId);
    expect(introduced).toEqual(['a', 'b', 'c', 'd']);
    const quizzed = plan.slots.filter((s) => s.role !== 'context_intro').map((s) => s.headwordId);
    expect(quizzed).toHaveLength(8);
    for (const h of introduced) expect(quizzed.filter((q) => q === h)).toHaveLength(2);
  });

  it('fills deepening and review slots with VARIED words from this lesson\'s own introductions, never one constant word repeated across every slot of a role', () => {
    // Reproduces a real E2E-caught bug: when reviewPool/introducedPool/deepPool are all empty
    // (exactly true for the very first lesson of a brand-new wave), the fallback used to be a
    // single constant headword (candidateHeadwordIds[0]), so all 3 cumulative_review slots asked
    // about the literal same word 3x in a row -- precisely the back-to-back-repeat problem
    // capRepeats was built to prevent for the old queue-based plan.
    const plan = assignLessonSlots(
      baseInputs({ lessonIndex: 1, introducedPool: [], reviewPoolRecentLesson: [], reviewPoolWeakEarlier: [], reviewPoolLongTermOrWrong: [], newCandidatePool: ['new1', 'new2'] })
    );
    const reviewSlots = plan.slots.filter((s) => s.role === 'cumulative_review');
    expect(reviewSlots).toHaveLength(3);
    expect(new Set(reviewSlots.map((s) => s.headwordId)).size).toBeGreaterThan(1); // real variety, not one constant word
    reviewSlots.forEach((s) => expect(s.headwordId).not.toBe('unavailable'));

    const deepSlots = plan.slots.filter((s) => s.role === 'deepening_discrimination');
    deepSlots.forEach((s) => expect(s.headwordId).not.toBe('unavailable'));
  });
});

describe('deepening_discrimination slots are split across 4 real, distinct sub-types', () => {
  it('on a new_and_cumulative lesson (4 deepening slots), each gets its own sub-type in a fixed order', () => {
    const plan = assignLessonSlots(baseInputs());
    const deepSlots = plan.slots.filter((s) => s.role === 'deepening_discrimination');
    expect(deepSlots.map((s) => s.deepeningSubType)).toEqual(['nuance', 'novel_sentence', 'synonym_discrimination', 'collocation_discrimination']);
  });

  it('review_only lessons have no deepening_discrimination slots at all, so no sub-type is ever assigned', () => {
    const plan = assignLessonSlots(baseInputs({ wave: reviewOnlyWave() }));
    expect(plan.slots.filter((s) => s.role === 'deepening_discrimination')).toHaveLength(0);
  });
});

describe('cumulative_review slots are split across 3 real, distinct sources', () => {
  it('on a new_and_cumulative lesson (3 review slots), one slot each comes from recent_lesson, weak_earlier, long_term_or_wrong, drawing from their OWN distinct pool', () => {
    const plan = assignLessonSlots(baseInputs());
    const reviewSlots = plan.slots.filter((s) => s.role === 'cumulative_review' && s.reviewSource !== 'today');
    expect(reviewSlots.map((s) => s.reviewSource)).toEqual(['recent_lesson', 'weak_earlier', 'long_term_or_wrong']);
    expect(reviewSlots[0]!.headwordId).toBe('rev1'); // reviewPoolRecentLesson
    expect(reviewSlots[1]!.headwordId).toBe('rev2'); // reviewPoolWeakEarlier
    expect(['rev3', 'rev4']).toContain(reviewSlots[2]!.headwordId); // reviewPoolLongTermOrWrong
  });

  it('on a review_only lesson (9 review slots), the split is even (3/3/3) across the 3 sources', () => {
    const plan = assignLessonSlots(baseInputs({ wave: reviewOnlyWave() }));
    const reviewSlots = plan.slots.filter((s) => s.role === 'cumulative_review');
    expect(reviewSlots).toHaveLength(9);
    const bySource: Record<string, number> = { recent_lesson: 0, weak_earlier: 0, long_term_or_wrong: 0 };
    for (const s of reviewSlots) bySource[s.reviewSource!] = (bySource[s.reviewSource!] ?? 0) + 1;
    expect(bySource).toEqual({ recent_lesson: 3, weak_earlier: 3, long_term_or_wrong: 3 });
  });
});

describe('assignLessonSlots once a wave\'s candidate pool is fully introduced (review_only)', () => {
  it('never introduces a new word -- no context_intro role at all, slots 1-9 all cumulative_review', () => {
    const plan = assignLessonSlots(baseInputs({ wave: reviewOnlyWave() }));
    expect(plan.phase).toBe('review_only');
    expect(plan.slots.slice(0, 9).every((s) => s.role === 'cumulative_review')).toBe(true);
    expect(plan.slots[9]!.role).toBe('conditional_production');
  });

  it('blends in the shared fallback pool (never just repeats one word 9x) when the review pool is too small to fill every slot without breaking the per-lesson cap', () => {
    // "과다 노출 감쇠": with real alternatives available elsewhere (candidateHeadwordIds etc, via
    // baseInputs' defaults), a 1-word reviewPool asked to fill 9 slots must no longer dump that
    // one word 9 times in a single lesson -- see the dedicated max-2-per-lesson describe block
    // for the genuinely-no-alternative case, where repeating is still the honest last resort.
    const plan = assignLessonSlots(
      baseInputs({ wave: reviewOnlyWave(), reviewPoolRecentLesson: ['onlyOne'], reviewPoolWeakEarlier: ['onlyOne'], reviewPoolLongTermOrWrong: ['onlyOne'] })
    );
    const reviewSlots = plan.slots.filter((s) => s.role === 'cumulative_review');
    expect(reviewSlots).toHaveLength(9);
    const counts = new Map<string, number>();
    for (const s of reviewSlots) counts.set(s.headwordId, (counts.get(s.headwordId) ?? 0) + 1);
    expect(counts.get('onlyOne')).toBeLessThanOrEqual(2);
    expect(new Set(reviewSlots.map((s) => s.headwordId)).size).toBeGreaterThan(1);
  });
});
