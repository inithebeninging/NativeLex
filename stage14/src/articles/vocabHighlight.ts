/** Stage 14: pure text/markup computation for the article viewer -- highlighting every target
 * vocabulary mention, and specifically underlining the ones the learner doesn't know yet
 * ("미숙지 어휘 밑줄"). No DOM/HTML here; Stage13's view layer turns this into markup, this module
 * only decides WHICH spans get which treatment and WHERE the sentence boundaries are for the
 * one-tap context save.
 */
import type { ReadinessState } from '../../../stage12/src/types.js';
import type { Article, ArticleMention } from './types.js';

export type HighlightTreatment = 'known' | 'unknown';

export interface HighlightedMention extends ArticleMention {
  treatment: HighlightTreatment;
}

const READINESS_ORDER: ReadinessState[] = ['unseen', 'introduced', 'recognition_ready', 'recall_ready', 'usage_ready', 'review_ready'];

function meetsBar(state: ReadinessState, bar: ReadinessState): boolean {
  return READINESS_ORDER.indexOf(state) >= READINESS_ORDER.indexOf(bar);
}

/** Every mention is highlighted as a target word; mentions below `knownBar` additionally get the
 * 'unknown' treatment (rendered underlined) -- a word the learner has never seen at all
 * (readiness defaulting to 'unseen') is always treated as unknown, never silently skipped. */
export function computeHighlights(article: Article, readinessByHeadword: ReadonlyMap<string, ReadinessState>, knownBar: ReadinessState = 'recall_ready'): HighlightedMention[] {
  return [...article.mentions]
    .sort((a, b) => a.charStart - b.charStart)
    .map((m) => ({
      ...m,
      treatment: meetsBar(readinessByHeadword.get(m.headwordId) ?? 'unseen', knownBar) ? 'known' : ('unknown' as HighlightTreatment),
    }));
}

/** The sentence containing a given mention, for the one-tap "save this word in its real context"
 * action (feeds Stage12's myLexicon.registerExpression as contextText). Splits on
 * ./!/? followed by whitespace-or-end -- good enough for editorially-authored prose where every
 * sentence boundary is a real period, never a heuristic over messy scraped text. */
export function sentenceAroundMention(article: Article, mention: ArticleMention): string {
  const text = article.text;
  const boundary = /[.!?](?:\s|$)/g;
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(text)) !== null) {
    const end = match.index + 1;
    if (end > mention.charStart) {
      return text.slice(start, end).trim();
    }
    start = match.index + match[0].length;
  }
  return text.slice(start).trim();
}
