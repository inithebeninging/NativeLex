import { describe, expect, it } from 'vitest';
import { AppState } from '../appState.js';
import { FixedClock } from '../../../stage11/src/types.js';

/** 4 chapters: B2_1, B2_1, C1_1, C2_1 (by their senses' tiers). */
function makeApp(startTier: 'B2_1' | 'C1_1'): AppState {
  const app = new AppState();
  app.clock = new FixedClock(new Date('2027-01-01T00:00:00Z'));
  const tiers = ['B2_1', 'B2_1', 'C1_1', 'C2_1'];
  app.manifest = { chapters: tiers.map((_, i) => ({ chapterIndex: i, headwordIds: [`h${i}`], senseIdsByHeadword: { [`h${i}`]: [`s${i}`] } })) } as never;
  app.enrichment = new Map(tiers.map((t, i) => [`h${i}`, { headwordId: `h${i}`, spelling: `w${i}`, coreSenses: [{ senseId: `s${i}`, tier: t }] }])) as never;
  app.chapters = tiers.map((_, i) => ({ chapterIndex: i, headwordIds: [`h${i}`] }));
  app.waves = [];
  app.startTier = startTier;
  app.contentStore = { ensureChaptersLoadedUpTo: async () => undefined } as never;
  app.persist = async () => undefined;
  return app;
}

describe('level test unlock', () => {
  it('opens every chapter up to the test level for practice; above it stays locked', () => {
    const app = makeApp('C1_1');
    expect([0, 1, 2, 3].map((i) => app.isChapterOpenForPractice(i))).toEqual([true, true, true, false]);
    expect([0, 1, 2, 3].map((i) => makeApp('B2_1').isChapterOpenForPractice(i))).toEqual([true, true, false, false]);
  });

  it('articles: chapters open by the level test (not the current one), and chapters behind the path', async () => {
    const app = makeApp('C1_1');
    expect([0, 1, 2, 3].map((i) => app.isChapterArticleOpen(i, true))).toEqual([false, true, true, false]);
    expect([0, 1, 2, 3].map((i) => app.isChapterArticleOpen(i, false))).toEqual([false, false, false, false]);
    expect(await app.movePathStart(2)).toBe(true);
    expect([0, 1, 2, 3].map((i) => app.isChapterArticleOpen(i, false))).toEqual([true, true, false, false]);
  });

  it('suggests (never forces) starting the path at the test level', async () => {
    const app = makeApp('C1_1');
    expect(app.currentChapterIndex).toBe(0); // the path still starts at chapter 1
    expect(app.suggestedPathStart()).toBe(2);
    expect(makeApp('B2_1').suggestedPathStart()).toBeNull(); // already at the test level
    expect(await app.movePathStart(2)).toBe(true);
    expect(app.currentChapterIndex).toBe(2);
    expect(app.currentWave?.chapterIndex).toBe(2);
    expect(app.suggestedPathStart()).toBeNull();
    // Earlier chapters are not completed -- just outside the path, still open for practice.
    expect(app.waves.some((w) => w.chapterIndex < 2)).toBe(false);
    expect(app.isChapterOpenForPractice(0)).toBe(true);
  });

  it('will not move the path away from a wave with real progress', async () => {
    const app = makeApp('C1_1');
    const wave = app.ensureWaveStarted(22)!;
    app.waves = [{ ...wave, lessonsCompleted: 1 }];
    expect(await app.movePathStart(2)).toBe(false);
    expect(app.currentChapterIndex).toBe(0);
  });
});
