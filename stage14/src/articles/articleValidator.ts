/** Stage 14: validates authored article content against the REAL Pilot50 bundle and against the
 * same anti-formulaic / single-answer-safety discipline enrichmentValidator.ts enforces for
 * vocabulary questions, applied here to comprehension questions instead.
 */
import type { Pilot50Bundle } from '../pilot50Bundle.js';
import type { Article } from './types.js';
import { LENGTH_CAPS, wordCount } from './articleMetrics.js';

export interface ArticleValidationIssue {
  articleId: string;
  issue: string;
}

const MIN_PROSE_LENGTH = 20;
const MIN_ARTICLE_LENGTH = 100;

function nonTrivial(text: string | null, field: string, articleId: string, issues: ArticleValidationIssue[]): void {
  if (!text || text.trim().length < MIN_PROSE_LENGTH) {
    issues.push({ articleId, issue: `${field} is missing or too short to be a real explanation (got: "${text}")` });
  }
}

export function validateArticle(article: Article, bundle: Pilot50Bundle): ArticleValidationIssue[] {
  const issues: ArticleValidationIssue[] = [];
  const id = article.articleId;

  if (!article.title.trim()) issues.push({ articleId: id, issue: 'title is empty' });
  if (article.text.trim().length < MIN_ARTICLE_LENGTH) {
    issues.push({ articleId: id, issue: `text is only ${article.text.trim().length} chars -- too short to be a real reading passage (min ${MIN_ARTICLE_LENGTH})` });
  }
  if (article.unlockChapterIndex < 0) issues.push({ articleId: id, issue: 'unlockChapterIndex must be >= 0' });

  // "일반 450단어·특별 장문 800단어 이내" -- a corpus_excerpt that naturally runs long should be
  // tagged 'special_long_form' rather than silently exceeding its declared cap.
  const cap = LENGTH_CAPS[article.lengthCategory];
  const words = wordCount(article);
  if (words > cap) {
    issues.push({ articleId: id, issue: `text is ${words} words, over the ${article.lengthCategory} cap of ${cap}` });
  }

  // A corpus_excerpt's text IS the real original passage -- it must carry real, specific
  // attribution, never be indistinguishable from self-authored content. An editorial piece must
  // NOT carry attribution, so the two can never be silently confused either direction.
  if (article.source === 'corpus_excerpt') {
    const a = article.attribution;
    if (!a) {
      issues.push({ articleId: id, issue: "source is 'corpus_excerpt' but attribution is missing -- a real excerpt must always carry real provenance" });
    } else {
      for (const field of ['title', 'author', 'publicationYear', 'license', 'sourceUrl', 'documentId'] as const) {
        if (!a[field] || !a[field].trim()) issues.push({ articleId: id, issue: `attribution.${field} is missing or empty` });
      }
    }
  } else if (article.attribution) {
    issues.push({ articleId: id, issue: "source is 'editorial_authored' but attribution is present -- self-authored content must never carry corpus provenance" });
  }

  // Every mention must actually be where it claims to be in the text, and must trace back to a
  // real headword (or one of its real inflections) in the bundle -- never a fabricated span.
  for (const m of article.mentions) {
    const actual = article.text.slice(m.charStart, m.charEnd);
    if (actual.toLowerCase() !== m.spelling.toLowerCase()) {
      issues.push({ articleId: id, issue: `mention for '${m.spelling}' (headword ${m.headwordId}) has a stale span -- text at [${m.charStart},${m.charEnd}) is actually "${actual}"` });
    }
    const card = bundle.cards[m.headwordId];
    if (!card) {
      issues.push({ articleId: id, issue: `mention headwordId '${m.headwordId}' not found in the real Pilot50 bundle` });
      continue;
    }
    const knownForms = [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)].map((s) => s.toLowerCase());
    if (!knownForms.includes(m.spelling.toLowerCase())) {
      issues.push({ articleId: id, issue: `mention spelling '${m.spelling}' is not the headword '${card.word.spelling}' or any of its known inflections` });
    }
  }

  if (article.comprehensionQuestions.length === 0) {
    issues.push({ articleId: id, issue: 'no comprehensionQuestions -- a macro-understanding quiz is required for every article' });
  }

  for (const q of article.comprehensionQuestions) {
    const tag = `comprehensionQuestion[${q.id}]`;
    nonTrivial(q.prompt, `${tag}.prompt`, id, issues);
    nonTrivial(q.explanation, `${tag}.explanation`, id, issues);

    const correctCount = q.options.filter((o) => o.isCorrect).length;
    if (correctCount !== 1) {
      issues.push({ articleId: id, issue: `${tag} has ${correctCount} correct options -- exactly one is required (never zero, never ambiguous multiple answers)` });
    }
    for (const opt of q.options) {
      if (!opt.isCorrect) {
        // "원문 일치만으로 정답을 결정하지 마라": every wrong option must carry an explicit, specific
        // reason grounded in the text -- never left to "it just doesn't match as well".
        nonTrivial(opt.whyWrong, `${tag}.option[${opt.id}].whyWrong`, id, issues);
      }
    }
  }

  return issues;
}
