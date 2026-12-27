import { describe, expect, it } from 'vitest';
import {
  buildChapters,
  startWave,
  remainingIntakeBudget,
  nextIntakeCandidates,
  recordIntroduced,
  recordConfirmed,
  isWaveComplete,
  completeWaveIfReady,
  isChapterComplete,
  buildDailyLessonPlan,
  buildReviewLessonPlan,
  buildWaveComprehensiveReviewPlan,
  buildChapterCumulativeReviewPlan,
  buildTimeAttackPlan,
  startDailyProgress,
  syncToLocalDate,
  recordLessonCompleted,
  hasReachedDailyGoal,
  type WaveConfig,
  type ChapterSlice,
} from '../curriculum.js';
import { FixedClock } from '../types.js';
import { DEFAULT_QUEUE_CONFIG } from '../../../stage11/src/reviewQueue.js';
import type { WordSummary } from '../types.js';

function makeWord(id: string): WordSummary {
  return {
    headwordId: id, spelling: id, posList: [], senseCount: 1, hasMultipleSenses: false, exampleCount: 5,
    collocationCount: 0, chunkCount: 0, phrasalVerbCount: 0, hasPronunciation: true, chunkPhrases: [],
    phrasalVerbPhrases: [], collocationPairs: [], spellingConfusableCount: 0, spellingConfusablesSample: [],
    pronunciationConfusableCount: 0, pronunciationConfusablesSample: [], hasValidatedSemanticDistractors: true,
    hasValidatedSpellingDistractors: true, hasValidatedPronunciationDistractors: true, hasValidatedGrammarDistractors: true,
  };
}

const WAVE_CONFIG: WaveConfig = {
  candidateMultiplierDefault: 2.5,
  completion: { mode: 'either', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: 40 },
  waveNewIntakeTaperStartRatio: 0.6,
};
const BUDGET = { questionsPerLesson: 10, secondsPerQuestionEstimate: 18 };

describe('curriculum: pool -> chapter', () => {
  it('slices a pool into fixed-size chapters', () => {
    const pool = Array.from({ length: 25 }, (_, i) => makeWord(`w${i}`));
    const chapters = buildChapters(pool, 10);
    expect(chapters).toHaveLength(3);
    expect(chapters[0]!.headwordIds).toHaveLength(10);
    expect(chapters[2]!.headwordIds).toHaveLength(5);
  });
});

describe('curriculum: wave lifecycle', () => {
  const chapter: ChapterSlice = { chapterIndex: 0, headwordIds: Array.from({ length: 30 }, (_, i) => `w${i}`) };

  it('oversupplies candidates at 2-3x the chosen target, spread for later intake', () => {
    const wave = startWave('beta600', chapter, 0, 10, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
    expect(wave.candidatePoolSize).toBe(25); // 10 * 2.5
    expect(wave.candidateHeadwordIds).toHaveLength(25);
    expect(wave.introducedHeadwordIds).toHaveLength(0);
  });

  it('never assigns the same word to two waves of the same chapter', () => {
    const wave1 = startWave('beta600', chapter, 0, 10, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
    const assigned = new Set(wave1.candidateHeadwordIds);
    const wave2 = startWave('beta600', chapter, 1, 10, assigned, WAVE_CONFIG, new FixedClock(new Date()));
    const overlap = wave2.candidateHeadwordIds.filter((h) => assigned.has(h));
    expect(overlap).toHaveLength(0);
  });

  it('is not hardcoded to a fixed repetition count -- completion depends on confirmed count or budget, whichever the config asks for', () => {
    let wave = startWave('beta600', chapter, 0, 5, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
    expect(isWaveComplete(wave)).toBe(false);
    for (const h of wave.candidateHeadwordIds.slice(0, 5)) wave = recordConfirmed(wave, h);
    expect(isWaveComplete(wave)).toBe(true); // reached via "all_target_words_confirmed" half of 'either', NOT via a repetition counter
  });

  it('completes via lesson-budget exhaustion when confirmation never arrives (soft cap, not an infinite wave)', () => {
    let wave = startWave('beta600', chapter, 0, 10, new Set(), { ...WAVE_CONFIG, completion: { ...WAVE_CONFIG.completion, maxLessonsPerWaveSoftCap: 3 } }, new FixedClock(new Date()));
    wave = { ...wave, lessonsCompleted: 3 };
    expect(isWaveComplete(wave)).toBe(true);
  });

  it('tapers new-word intake once enough of the target is confirmed, even if oversupply candidates remain', () => {
    let wave = startWave('beta600', chapter, 0, 4, new Set(), WAVE_CONFIG, new FixedClock(new Date())); // candidatePoolSize=10
    wave = recordIntroduced(wave, wave.candidateHeadwordIds.slice(0, 4)); // reached target intake
    wave = recordConfirmed(wave, wave.candidateHeadwordIds[0]!);
    wave = recordConfirmed(wave, wave.candidateHeadwordIds[1]!);
    wave = recordConfirmed(wave, wave.candidateHeadwordIds[2]!); // 3/4 confirmed = 0.75 >= taper ratio 0.6
    expect(remainingIntakeBudget(wave, WAVE_CONFIG)).toBe(0);
  });

  it('still supplies more candidates while progress is low and oversupply remains', () => {
    let wave = startWave('beta600', chapter, 0, 4, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
    expect(remainingIntakeBudget(wave, WAVE_CONFIG)).toBe(10);
    const next = nextIntakeCandidates(wave, 4, WAVE_CONFIG);
    expect(next).toHaveLength(4);
  });

  it('unlocks Time Attack on wave completion, but produces no score field that feeds completion logic', () => {
    let wave = startWave('beta600', chapter, 0, 2, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
    for (const h of wave.candidateHeadwordIds.slice(0, 2)) wave = recordConfirmed(wave, h);
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    wave = completeWaveIfReady(wave, clock);
    expect(wave.status).toBe('completed');
    expect(wave.timeAttackUnlocked).toBe(true);
    const plan = buildTimeAttackPlan('ta1', wave, { questionCount: 5, timeLimitSeconds: 60 }, () => 0.5);
    expect(plan.kind).toBe('time_attack');
    // structural guarantee: LessonPlan has no score field at all, so nothing downstream can read
    // a Time Attack score out of a plan and feed it into isWaveComplete/isChapterComplete.
    expect('score' in plan).toBe(false);
  });

  it('chapter is complete only once every word is assigned AND every wave in it is completed', () => {
    const smallChapter: ChapterSlice = { chapterIndex: 0, headwordIds: ['a', 'b'] };
    let wave = startWave('beta600', smallChapter, 0, 2, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
    expect(isChapterComplete(smallChapter, [wave], true)).toBe(false);
    for (const h of wave.candidateHeadwordIds) wave = recordConfirmed(wave, h);
    wave = completeWaveIfReady(wave, new FixedClock(new Date()));
    expect(isChapterComplete(smallChapter, [wave], true)).toBe(true);
  });
});

describe('curriculum: lesson plans / Daily vs Review separation', () => {
  it('Daily excludes any word that is not part of the current wave', () => {
    const chapter: ChapterSlice = { chapterIndex: 0, headwordIds: ['a', 'b', 'c', 'd'] };
    const wave = recordIntroduced(startWave('beta600', chapter, 0, 2, new Set(), WAVE_CONFIG, new FixedClock(new Date())), ['a', 'b']);
    const plan = buildDailyLessonPlan('l1', { wave, overdueInWave: [], recentWrongInWave: [], newCandidates: [], queueConfig: DEFAULT_QUEUE_CONFIG }, BUDGET);
    const words = new Set(plan.items.map((i) => i.headwordId));
    for (const w of words) expect(wave.candidateHeadwordIds).toContain(w);
  });

  it('Review path can include words far outside the current wave (prior-wave FSRS review)', () => {
    const plan = buildReviewLessonPlan('r1', { overdueAcrossAllWaves: ['old1', 'old2'], dueTodayAcrossAllWaves: [], longTermConfusion: [], queueConfig: DEFAULT_QUEUE_CONFIG }, BUDGET);
    const words = new Set(plan.items.map((i) => i.headwordId));
    expect(words.has('old1')).toBe(true);
  });

  it('wave-end comprehensive review covers the whole wave word set', () => {
    const chapter: ChapterSlice = { chapterIndex: 0, headwordIds: Array.from({ length: 10 }, (_, i) => `w${i}`) };
    let wave = startWave('beta600', chapter, 0, 4, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
    wave = recordIntroduced(wave, wave.candidateHeadwordIds.slice(0, 4));
    const plan = buildWaveComprehensiveReviewPlan('cr1', wave, BUDGET);
    expect(plan.kind).toBe('wave_comprehensive_review');
    expect(new Set(plan.items.map((i) => i.headwordId))).toEqual(new Set(wave.introducedHeadwordIds));
  });

  it('chapter-end review is cumulative across everything confirmed so far', () => {
    const plan = buildChapterCumulativeReviewPlan('ch1', ['a', 'b', 'c'], BUDGET);
    expect(plan.kind).toBe('chapter_cumulative_review');
    expect(plan.items.length).toBeGreaterThan(0);
  });
});

describe('curriculum: daily goal, no force-carry', () => {
  it('reaching the daily goal flags it, but more lessons can still be logged', () => {
    let progress = startDailyProgress('2026-01-01', 2);
    progress = recordLessonCompleted(progress, '2026-01-01T10:00:00Z');
    expect(hasReachedDailyGoal(progress)).toBe(false);
    progress = recordLessonCompleted(progress, '2026-01-01T11:00:00Z');
    expect(hasReachedDailyGoal(progress)).toBe(true);
    progress = recordLessonCompleted(progress, '2026-01-01T12:00:00Z'); // extra lesson beyond goal
    expect(progress.lessonsCompletedToday).toBe(3);
  });

  it('an unmet goal does not carry over -- the next local day simply resets, no debt field', () => {
    let progress = startDailyProgress('2026-01-01', 2);
    progress = recordLessonCompleted(progress, '2026-01-01T10:00:00Z'); // only 1 of 2 done
    progress = syncToLocalDate(progress, '2026-01-02', 2);
    expect(progress.lessonsCompletedToday).toBe(0);
    expect(progress.dailyLessonGoal).toBe(2); // not 3, not bumped up to compensate
    expect(Object.keys(progress)).not.toContain('debt');
  });
});
