import { describe, expect, it } from 'vitest';
import type { WaveState } from '../../../../stage12/src/types.js';
import { isArticleUnlocked, unlockedArticles } from '../articleUnlock.js';
import type { Article } from '../types.js';

function fakeWave(chapterIndex: number, status: WaveState['status']): WaveState {
  return {
    waveId: `w-${chapterIndex}`,
    poolId: 'pilot50',
    chapterIndex,
    waveIndex: 0,
    targetNewWordCount: 10,
    candidatePoolSize: 10,
    candidateHeadwordIds: [],
    introducedHeadwordIds: [],
    confirmedHeadwordIds: [],
    lessonsCompleted: status === 'completed' ? 12 : 3,
    completionCriteria: { mode: 'lesson_budget_exhausted', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: 12 },
    status,
    startedAtUtc: '2026-01-01T00:00:00.000Z',
    completedAtUtc: status === 'completed' ? '2026-01-12T00:00:00.000Z' : null,
    timeAttackUnlocked: status === 'completed',
  };
}

function fakeArticle(unlockChapterIndex: number): Article {
  return {
    articleId: `a-${unlockChapterIndex}`,
    title: 'Fixture',
    unlockChapterIndex,
    text: 'x'.repeat(150),
    mentions: [],
    comprehensionQuestions: [],
    authoredAtUtc: '2026-01-01T00:00:00.000Z',
    source: 'editorial_authored',
    lengthCategory: 'general',
  };
}

describe('isArticleUnlocked', () => {
  it('is locked while its chapter has no completed wave', () => {
    expect(isArticleUnlocked(fakeArticle(0), [fakeWave(0, 'in_progress')])).toBe(false);
  });

  it('unlocks once the chapter has a completed wave', () => {
    expect(isArticleUnlocked(fakeArticle(0), [fakeWave(0, 'completed')])).toBe(true);
  });

  it('does not unlock from a DIFFERENT chapter completing', () => {
    expect(isArticleUnlocked(fakeArticle(1), [fakeWave(0, 'completed')])).toBe(false);
  });
});

describe('unlockedArticles', () => {
  it('returns only the articles whose chapter has completed, leaving the rest out entirely', () => {
    const articles = new Map([
      ['a-0', fakeArticle(0)],
      ['a-1', fakeArticle(1)],
    ]);
    const waves = [fakeWave(0, 'completed'), fakeWave(1, 'in_progress')];
    const result = unlockedArticles(articles, waves);
    expect(result.map((a) => a.articleId)).toEqual(['a-0']);
  });
});
