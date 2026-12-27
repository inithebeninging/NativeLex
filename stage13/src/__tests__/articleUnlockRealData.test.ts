import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadArticlesMap } from '../engine/browserArticleLoader.js';
import { isArticleUnlocked } from '../../../stage14/src/articles/articleUnlock.js';
import type { WaveState } from '../../../stage12/src/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = join(__dirname, '..', '..', 'public');

const originalFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input).replace(/^\.\//, '');
    const path = join(PUBLIC_ROOT, url);
    const body = readFileSync(path, 'utf-8');
    return new Response(body, { status: 200 });
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

function completedWave(chapterIndex: number): WaveState {
  return {
    waveId: `pilot50:ch${chapterIndex}:w0`,
    poolId: 'pilot50',
    chapterIndex,
    waveIndex: 0,
    targetNewWordCount: 22,
    candidatePoolSize: 22,
    candidateHeadwordIds: [],
    introducedHeadwordIds: [],
    confirmedHeadwordIds: [],
    lessonsCompleted: 12,
    completionCriteria: { mode: 'lesson_budget_exhausted', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: 12 },
    status: 'completed',
    startedAtUtc: '2026-01-01T00:00:00.000Z',
    completedAtUtc: '2026-01-05T00:00:00.000Z',
    timeAttackUnlocked: true,
  };
}

/** Reproduces the real "12 lessons finished, article doesn't unlock" bug report end-to-end
 * against the REAL prepared articles.json (the same file the deployed app serves) rather than a
 * synthetic single-article fixture -- catches any mismatch between the article pack's real
 * unlockChapterIndex values and the real chapter count/boundaries. */
describe('article unlock against the real prepared Pilot50 article pack', () => {
  it('finishing a wave in EVERY real chapter (0, 1, 2) unlocks at least one real article each', async () => {
    const articles = await loadArticlesMap('data/articles/');
    expect(articles.size).toBeGreaterThan(0);

    for (const chapterIndex of [0, 1, 2]) {
      const waves = [completedWave(chapterIndex)];
      const unlocked = [...articles.values()].filter((a) => isArticleUnlocked(a, waves));
      expect(unlocked.length, `chapter ${chapterIndex} should unlock at least one real article`).toBeGreaterThan(0);
      for (const a of unlocked) expect(a.unlockChapterIndex).toBe(chapterIndex);
    }
  });

  it('every real article\'s unlockChapterIndex actually corresponds to a chapter that exists (0-9 for the current 10-chapter Core220 manifest)', async () => {
    const articles = await loadArticlesMap('data/articles/');
    for (const a of articles.values()) {
      expect(a.unlockChapterIndex, `article "${a.articleId}" has unlockChapterIndex=${a.unlockChapterIndex}`).toBeGreaterThanOrEqual(0);
      expect(a.unlockChapterIndex, `article "${a.articleId}" has unlockChapterIndex=${a.unlockChapterIndex}`).toBeLessThanOrEqual(9);
    }
  });
});
