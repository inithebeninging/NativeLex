/** Stage 14: shared Span Validator for any blank-fill generator. "빈칸 문제 생성 직후 Span
 * Validator를 통과하지 못하면 즉시 reject" -- called right after a candidate blank span is located,
 * before a question is ever built from it. Rejects on either of the two failure modes named by
 * that rule:
 *  - the blanked slice of the REAL text doesn't actually equal the stated correct answer (a
 *    mis-measured offset would blank the wrong substring, or blank partway through a word);
 *  - the target word still appears, whole-word, anywhere in the text OUTSIDE the blank (the
 *    answer would leak into the learner's own view of the sentence).
 * Scoped to single-token blanks (this project's own blank-style generators -- context_blank,
 * collocation_recall, preposition_blank -- always blank exactly one word, never a multi-word
 * phrase); a full-sentence multiple-choice template like error_fix_choice has no blank at all and
 * does not use this.
 */
export interface BlankSpan {
  start: number;
  end: number;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function validateBlankSpan(originalText: string, span: BlankSpan, correctAnswer: string): boolean {
  const spanText = originalText.slice(span.start, span.end);
  if (spanText.toLowerCase() !== correctAnswer.toLowerCase()) return false;

  const remainder = originalText.slice(0, span.start) + originalText.slice(span.end);
  const leak = new RegExp(`\\b${escapeRegExp(correctAnswer)}\\b`, 'i');
  return !leak.test(remainder);
}
