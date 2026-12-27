/** Stage 14: an article unlocks the moment ANY wave in its chapter reaches 'completed' status --
 * reuses Stage12's own WaveState.status field as the single source of truth (no duplicate
 * "wave done" concept introduced here). Stage13 is responsible for configuring its WaveConfig so
 * that 'completed' actually means "12 lessons finished" (see lessonPacing.ts for the lesson-
 * counting side of that same 12-lesson structure) -- this module does not assume any particular
 * completion criterion, it only asks "has this chapter's wave finished, by whatever rule Stage13
 * is using."
 */
import type { WaveState } from '../../../stage12/src/types.js';
import type { Article } from './types.js';

export function isArticleUnlocked(article: Article, waves: readonly WaveState[]): boolean {
  return waves.some((w) => w.chapterIndex === article.unlockChapterIndex && w.status === 'completed');
}

export function unlockedArticles(articles: ReadonlyMap<string, Article>, waves: readonly WaveState[]): Article[] {
  return [...articles.values()].filter((a) => isArticleUnlocked(a, waves));
}
