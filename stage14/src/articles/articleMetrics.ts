/** Stage 14: derived display metrics for an article (task #157 -- "제목·출처·단어 수·예상 시간을
 * 표시하라"). wordCount/estimatedReadingMinutes are always DERIVED from the real `text` at read
 * time, never stored as a separate field that could drift out of sync with the actual prose --
 * the same "single source of truth, re-validated at load time" discipline ArticleMention's
 * charStart/charEnd already follow (see types.ts).
 */
import type { Article } from './types.js';

/** 일반 450단어 · 특별 장문 800단어 (task #157's two length tiers). A `corpus_excerpt` is never
 * rewritten to fit a cap -- if a real excerpt naturally runs long, it is tagged
 * 'special_long_form' instead of being trimmed into an incoherent fragment. */
export const LENGTH_CAPS: Record<Article['lengthCategory'], number> = {
  general: 450,
  special_long_form: 800,
};

const WORDS_PER_MINUTE = 200;

export function wordCount(article: Pick<Article, 'text'>): number {
  const trimmed = article.text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function estimatedReadingMinutes(article: Pick<Article, 'text'>): number {
  const minutes = wordCount(article) / WORDS_PER_MINUTE;
  return Math.max(1, Math.round(minutes));
}

export function exceedsLengthCap(article: Article): boolean {
  return wordCount(article) > LENGTH_CAPS[article.lengthCategory];
}
