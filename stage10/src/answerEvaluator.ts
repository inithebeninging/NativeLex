/** Stage 10 section 7: answer evaluation. Normalization rules are deliberately per-question-
 * type -- spelling questions never forgive a spelling difference, while free-text context/
 * dictation answers tolerate case/whitespace/punctuation differences that aren't the point of
 * the question. British/American spelling variants are only accepted when the question's own
 * acceptedAnswers list already includes them (never silently inferred here). */
import type { AnswerMode, GeneratedQuestion, QuestionType } from './types.js';

export type EvaluationResult = {
  correct: boolean;
  /** true when the answer differs from the canonical one only by a typo-level edit distance,
   * as opposed to picking a genuinely different (wrong) word. */
  typoOnly: boolean;
  normalizedUser: string;
  matchedAccepted: string | null;
};

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

function basicNormalize(s: string): string {
  return s.trim().replace(/\s+/g, ' ');
}

/** Case-insensitive but letter-exact -- for typed_word spelling (case is not the point of a
 * recall/definition question, but the letters are). */
function caseInsensitiveNormalize(s: string): string {
  return basicNormalize(s).toLowerCase();
}

function looseNormalize(s: string): string {
  return caseInsensitiveNormalize(s).replace(/[.,!?;:"'`]/g, '');
}

/** Spelling-sensitive types never forgive an edit -- that IS the point of the question. */
const STRICT_SPELLING_TYPES = new Set<QuestionType>(['spelling_confusion', 'definition_to_word', 'word_to_korean_gloss']);

export function evaluateAnswer(question: GeneratedQuestion, userAnswer: string): EvaluationResult {
  const mode: AnswerMode = question.answerMode;

  if (mode === 'self_assessment') {
    return { correct: false, typoOnly: false, normalizedUser: userAnswer, matchedAccepted: null };
  }

  if (mode === 'multiple_choice') {
    const normalizedUser = basicNormalize(userAnswer);
    const match = question.acceptedAnswers.find((a) => basicNormalize(a) === normalizedUser) ?? null;
    return { correct: match !== null, typoOnly: false, normalizedUser, matchedAccepted: match };
  }

  if (mode === 'reassembly') {
    const normalizedUser = looseNormalize(userAnswer);
    const match = question.acceptedAnswers.find((a) => looseNormalize(a) === normalizedUser) ?? null;
    return { correct: match !== null, typoOnly: false, normalizedUser, matchedAccepted: match };
  }

  // typed_word / typed_multi_word. "strict" only disables typo-distance forgiveness below --
  // case is never pedagogically meaningful for a typed word, so both branches fold case.
  const strict = STRICT_SPELLING_TYPES.has(question.questionType);
  const normalizedUser = strict ? caseInsensitiveNormalize(userAnswer) : looseNormalize(userAnswer);
  const normalizedAccepted = question.acceptedAnswers.map((a) =>
    strict ? caseInsensitiveNormalize(a) : looseNormalize(a)
  );

  const exactIdx = normalizedAccepted.findIndex((a) => a === normalizedUser);
  if (exactIdx >= 0) {
    return { correct: true, typoOnly: false, normalizedUser, matchedAccepted: question.acceptedAnswers[exactIdx]! };
  }

  if (!strict) {
    // Allow a small typo-distance match for free-text (non-spelling) answers only, and flag it
    // explicitly as typo-level rather than silently grading it identically to an exact match.
    for (let i = 0; i < normalizedAccepted.length; i++) {
      const dist = levenshtein(normalizedUser, normalizedAccepted[i]!);
      const threshold = Math.max(1, Math.floor(normalizedAccepted[i]!.length * 0.15));
      if (dist > 0 && dist <= threshold) {
        return { correct: true, typoOnly: true, normalizedUser, matchedAccepted: question.acceptedAnswers[i]! };
      }
    }
  }

  return { correct: false, typoOnly: false, normalizedUser, matchedAccepted: null };
}
