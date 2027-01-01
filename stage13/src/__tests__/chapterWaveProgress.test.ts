import { describe, expect, it } from 'vitest';
import { AppState, WAVE_CONFIG } from '../appState.js';
import { FixedClock } from '../../../stage11/src/types.js';
import type { ChapterSlice } from '../../../stage12/src/curriculum.js';

/** AppState's field initializers (IndexedDbStorageAdapter, ContentStore) do no I/O in their
 * constructors -- only their async methods touch indexedDB/fetch -- so `new AppState()` plus
 * manually setting .chapters/.waves/.clock is a safe, fast way to test the chapter/wave
 * progression getters directly, without the full async boot() flow. */
function makeApp(chapters: ChapterSlice[]): AppState {
  const app = new AppState();
  app.clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  app.chapters = chapters;
  app.waves = [];
  return app;
}

describe('"웨이브 끝나면 다음 웨이브로 계속 진행 가능, 챕터도 마찬가지" -- wave/chapter continuation', () => {
  it('starts the first wave in chapter 0 when nothing has happened yet', () => {
    const app = makeApp([{ chapterIndex: 0, headwordIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] }]);
    expect(app.currentChapterIndex).toBe(0);
    const wave = app.ensureWaveStarted(10);
    expect(wave?.chapterIndex).toBe(0);
    expect(wave?.candidateHeadwordIds).toHaveLength(10);
  });

  it('offers ANOTHER wave in the SAME chapter when a smaller custom target leaves words unassigned -- never skips ahead just because the last wave completed', () => {
    // A 10-word chapter with a custom 2-word wave target: WAVE_CONFIG's 2.5x oversupply gives
    // this wave a candidatePoolSize of round(2*2.5)=5, so it can only claim 5 of the 10 words --
    // the chapter is NOT exhausted once that wave completes.
    const app = makeApp([
      { chapterIndex: 0, headwordIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] },
      { chapterIndex: 1, headwordIds: ['k', 'l'] },
    ]);
    const wave1 = app.ensureWaveStarted(2)!;
    expect(wave1.candidateHeadwordIds).toEqual(['a', 'b', 'c', 'd', 'e']);
    app.waves = app.waves.map((w) => (w.waveId === wave1.waveId ? { ...w, lessonsCompleted: 12, status: 'completed' as const, completedAtUtc: app.clock.now().toISOString() } : w));

    // The chapter still has 5 unassigned words ('f'..'j') -- currentChapterIndex must stay at 0,
    // not jump to chapter 1, so the learner is offered a second wave here first.
    expect(app.currentChapterIndex).toBe(0);
    const wave2 = app.ensureWaveStarted(2);
    expect(wave2?.chapterIndex).toBe(0);
    expect(wave2?.candidateHeadwordIds).toEqual(['f', 'g', 'h', 'i', 'j']);
  });

  it('advances to the NEXT chapter once the current one is fully assigned and every one of its waves is completed', () => {
    const app = makeApp([
      { chapterIndex: 0, headwordIds: ['a', 'b', 'c', 'd'] },
      { chapterIndex: 1, headwordIds: ['e', 'f', 'g', 'h'] },
    ]);
    const wave1 = app.ensureWaveStarted(4)!; // claims all 4 words of chapter 0 in one wave
    app.waves = app.waves.map((w) => (w.waveId === wave1.waveId ? { ...w, lessonsCompleted: 12, status: 'completed' as const, completedAtUtc: app.clock.now().toISOString() } : w));

    expect(app.currentChapterIndex).toBe(1);
    const wave2 = app.ensureWaveStarted(4);
    expect(wave2?.chapterIndex).toBe(1);
    expect(wave2?.candidateHeadwordIds).toEqual(['e', 'f', 'g', 'h']);
  });

  it('reports "all chapters complete" (index past the last chapter) only once every chapter is truly exhausted', () => {
    const app = makeApp([{ chapterIndex: 0, headwordIds: ['a', 'b'] }]);
    const wave = app.ensureWaveStarted(2)!;
    app.waves = app.waves.map((w) => (w.waveId === wave.waveId ? { ...w, lessonsCompleted: 12, status: 'completed' as const, completedAtUtc: app.clock.now().toISOString() } : w));
    expect(app.currentChapterIndex).toBe(1); // past the only chapter -> renderStudy shows "All chapters complete"
    expect(app.chapters[app.currentChapterIndex]).toBeUndefined();
  });

  it('a wave in_progress always wins over the completed-chapter walk, regardless of other chapters\' state', () => {
    const app = makeApp([
      { chapterIndex: 0, headwordIds: ['a', 'b'] },
      { chapterIndex: 1, headwordIds: ['c', 'd'] },
    ]);
    const wave1 = app.ensureWaveStarted(2)!;
    app.waves = app.waves.map((w) => (w.waveId === wave1.waveId ? { ...w, lessonsCompleted: 12, status: 'completed' as const, completedAtUtc: app.clock.now().toISOString() } : w));
    const wave2 = app.ensureWaveStarted(2)!; // now in_progress in chapter 1
    expect(wave2.status).toBe('in_progress');
    expect(app.currentChapterIndex).toBe(1);
    expect(app.currentWave?.waveId).toBe(wave2.waveId);
  });
});

describe('"현재 웨이브 초기화" -- resetCurrentWave', () => {
  it('deletes the in-progress wave entirely, freeing its words back up for a fresh wave in the SAME chapter', () => {
    const app = makeApp([{ chapterIndex: 0, headwordIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] }]);
    const wave1 = app.ensureWaveStarted(4)!;
    app.producedThisWave.set(wave1.waveId, new Set(['a']));
    app.lastLessonIntroducedByWave.set(wave1.waveId, ['a']);

    expect(app.resetCurrentWave()).toBe(true);

    expect(app.currentWave).toBeNull();
    expect(app.waves.find((w) => w.waveId === wave1.waveId)).toBeUndefined();
    expect(app.producedThisWave.has(wave1.waveId)).toBe(false);
    expect(app.lastLessonIntroducedByWave.has(wave1.waveId)).toBe(false);
    expect(app.currentChapterIndex).toBe(0); // chapter 0 is open again, not skipped

    // A fresh wave in the same chapter can reclaim the SAME words the reset wave had.
    const wave2 = app.ensureWaveStarted(4)!;
    expect(wave2.chapterIndex).toBe(0);
    expect(wave2.candidateHeadwordIds).toEqual(wave1.candidateHeadwordIds);
  });

  it('is a safe no-op when no wave is currently in progress', () => {
    const app = makeApp([{ chapterIndex: 0, headwordIds: ['a', 'b'] }]);
    expect(app.resetCurrentWave()).toBe(false);
  });
});

describe('WAVE_CONFIG stays the lesson-budget completion mode this all depends on', () => {
  it('is lesson_budget_exhausted at exactly 10 (lessons 11-12 are optional reviews)', () => {
    expect(WAVE_CONFIG.completion.mode).toBe('lesson_budget_exhausted');
    expect(WAVE_CONFIG.completion.maxLessonsPerWaveSoftCap).toBe(10);
  });
});

describe('level test no longer changes lessons', () => {
  it('a high start tier leaves the chapters, skipped senses and the wave in progress as they were', () => {
    const chapters = [{ chapterIndex: 0, headwordIds: ['a', 'b', 'c', 'd'] }];
    const app = makeApp(chapters);
    const wave = app.ensureWaveStarted(4)!;
    app.applyLevelTestResult('C2_3', null);
    expect(app.startTier).toBe('C2_3');
    expect(app.skippedSenses.size).toBe(0);
    expect(app.chapters).toEqual(chapters);
    expect(app.currentWave?.waveId).toBe(wave.waveId);
    expect(app.currentWave?.candidateHeadwordIds).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('wave completes at lesson 10; lessons 11-12 are optional reviews', () => {
  it('a new wave completes once its 10th lesson is done', async () => {
    const curriculum = await import('../../../stage12/src/curriculum.js');
    const app = makeApp([{ chapterIndex: 0, headwordIds: ['a', 'b', 'c', 'd'] }]);
    let wave = app.ensureWaveStarted(4)!;
    for (let i = 0; i < 9; i++) wave = curriculum.completeWaveIfReady(curriculum.incrementLessonsCompleted(wave), app.clock);
    expect(wave.status).toBe('in_progress');
    wave = curriculum.completeWaveIfReady(curriculum.incrementLessonsCompleted(wave), app.clock);
    expect(wave.lessonsCompleted).toBe(10);
    expect(wave.status).toBe('completed');
  });

  it('a wave saved with the old 12-lesson cap moves to the 10-lesson cap on load', async () => {
    const { withCoreLessonCap } = await import('../appState.js');
    const app = makeApp([{ chapterIndex: 0, headwordIds: ['a', 'b'] }]);
    const base = app.ensureWaveStarted(2)!;
    const old = { ...base, completionCriteria: { ...base.completionCriteria, maxLessonsPerWaveSoftCap: 12 } };
    expect(withCoreLessonCap({ ...old, lessonsCompleted: 10 }, app.clock).status).toBe('completed');
    const mid = withCoreLessonCap({ ...old, lessonsCompleted: 5 }, app.clock);
    expect(mid.status).toBe('in_progress');
    expect(mid.completionCriteria.maxLessonsPerWaveSoftCap).toBe(10);
    const done = { ...old, lessonsCompleted: 12, status: 'completed' as const };
    expect(withCoreLessonCap(done, app.clock)).toBe(done);
  });
});

describe('wave size is capped at what lessons 1-10 can teach (22 words)', () => {
  it('a big chapter splits into several waves of at most 22 words, in order, with nothing lost', async () => {
    const { WAVE_WORD_CAP, WAVE_TARGET_MAX, WAVE_TARGET_DEFAULT } = await import('../appState.js');
    expect(WAVE_WORD_CAP).toBe(22);
    expect(WAVE_TARGET_MAX).toBe(22);
    expect(WAVE_TARGET_DEFAULT).toBe(22);
    const words = Array.from({ length: 50 }, (_, i) => `w${i}`);
    const app = makeApp([{ chapterIndex: 0, headwordIds: words }]);
    const complete = (id: string) => {
      app.waves = app.waves.map((w) => (w.waveId === id ? { ...w, lessonsCompleted: 10, status: 'completed' as const, completedAtUtc: app.clock.now().toISOString() } : w));
    };
    const w1 = app.ensureWaveStarted(30)!; // asks for more than the cap
    expect(w1.candidateHeadwordIds).toEqual(words.slice(0, 22));
    expect(w1.targetNewWordCount).toBe(22);
    expect(w1.candidatePoolSize).toBe(22);
    complete(w1.waveId);
    expect(app.currentChapterIndex).toBe(0);
    const w2 = app.ensureWaveStarted(22)!;
    expect(w2.chapterIndex).toBe(0);
    expect(w2.candidateHeadwordIds).toEqual(words.slice(22, 44));
    complete(w2.waveId);
    const w3 = app.ensureWaveStarted(22)!;
    expect(w3.candidateHeadwordIds).toEqual(words.slice(44));
  });
});
