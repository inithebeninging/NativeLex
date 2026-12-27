/** Stage 14: article (reading-content) types. Articles are bundled, editorially-authored JSON --
 * same "no real-time AI API" discipline as the enrichment data (see types.ts's header comment):
 * authored offline by the editorial pass, never generated live in the running app. Each article
 * is tied to one Pilot50 chapter and unlocks when that chapter's wave reaches 12 completed
 * lessons (Stage13's WaveState.status === 'completed' once its WAVE_CONFIG is set to a 12-lesson
 * budget -- see lessonPacing.ts/types.ts for the lesson-pacing side of that same 12-lesson structure).
 */

/** A single occurrence of a target vocabulary word inside the article text. charStart/charEnd are
 * byte offsets into `Article.text`, always re-validated against the literal text at load time
 * (never trusted blindly) so a manually-authored span can never silently drift out of sync with
 * the prose. */
export interface ArticleMention {
  headwordId: string;
  spelling: string; // the literal surface form as it appears in the text (may be inflected)
  charStart: number;
  charEnd: number;
}

export interface ComprehensionOption {
  id: string;
  label: string;
  isCorrect: boolean;
  /** Required when isCorrect is false -- the SPECIFIC reason this option is wrong, grounded in
   * what the text actually says (contradicted, or a detail the text never supports), never a
   * generic "less likely" placeholder. This is the same discipline as
   * enrichmentValidator's answerSafety.rationale: correctness must never be decided by surface
   * text-overlap alone. */
  whyWrong: string | null;
}

export interface ComprehensionQuestion {
  id: string;
  /** Macro-level gist/inference question about the article AS A WHOLE -- never answerable by
   * matching one isolated phrase verbatim, which is what "원문 일치만으로 정답을 결정하지 마라"
   * rules out for this content type specifically. */
  prompt: string;
  options: ComprehensionOption[];
  explanation: string;
}

/** Real provenance for a genuine excerpt pulled from Stage6b's corpus_expansion.sqlite (the same
 * public-domain Gutenberg corpus Stage7's example sentences are drawn from) -- the ACTUAL
 * original text, trimmed to a coherent passage, never rewritten. Required whenever
 * Article.source is 'corpus_excerpt'; absent for 'editorial_authored' pieces, so the two can
 * never be confused. */
export interface CorpusAttribution {
  title: string;
  author: string;
  publicationYear: string;
  /** "Public domain (US)" etc., copied verbatim from the corpus's own catalog metadata --
   * never asserted independently of that source. */
  license: string;
  sourceUrl: string;
  /** Which real document/chapter in the corpus this was pulled from, for traceability back to
   * the sqlite row it came from. */
  documentId: string;
}

export interface Article {
  articleId: string;
  title: string;
  /** Which Pilot50 chapter this article is grounded in and unlocked by. */
  unlockChapterIndex: number;
  text: string;
  mentions: ArticleMention[];
  comprehensionQuestions: ComprehensionQuestion[];
  authoredAtUtc: string;
  /** 'corpus_excerpt': the text IS the real original passage (see `attribution`), never rewritten.
   * 'editorial_authored': newly written for this pass, used only when no real passage in the
   * available corpus naturally covers this chapter's vocabulary -- kept honest and distinct,
   * never presented as if it were a found excerpt. */
  source: 'corpus_excerpt' | 'editorial_authored';
  /** Required when source is 'corpus_excerpt', absent otherwise. */
  attribution?: CorpusAttribution;
  /** Which length cap this article is held to (task #157 -- "일반 450단어·특별 장문 800단어
   * 이내"): 'general' (450 words) is the default target for new selections; 'special_long_form'
   * (800 words) is for a genuine corpus excerpt that naturally runs long and would lose
   * coherence if trimmed further -- never an excuse to pad an editorial piece. wordCount/
   * estimatedReadingMinutes are deliberately NOT stored fields; see articleMetrics.ts, which
   * derives both from `text` itself at display/validation time so they can never drift stale. */
  lengthCategory: 'general' | 'special_long_form';
}
