/** "정답 사전 노출 차단": a question whose answer IS the target word (or one of its known forms)
 * must not show that word anywhere in its pre-answer prompt -- not in the sentence
 * ("methicillin-resistant", "The Gobi ____ is a cold desert.") and not in the instruction text
 * either ("completes the sentence" when the answer is "sentence"). Pure check, shared by every
 * generator layer (wrapped around GENERATORS here, and around Stage14's own generators). */
import type { Card, GeneratedQuestion } from '../types.js';

/** Types that show the answer's words BY DESIGN (reorder the given words, transcribe audio,
 * pick the heard word) -- the word being visible is the task, not a leak. */
const EXEMPT_TYPES: ReadonlySet<string> = new Set(['sentence_reassembly', 'listening_dictation', 'listening_word_choice']);

export function targetForms(card: Card): string[] {
  const forms = [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];
  return [...new Set(forms.map((f) => f.trim().toLowerCase()).filter((f) => f.length > 0))];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsForm(text: string, form: string): boolean {
  return new RegExp(`(?<![A-Za-z])${escapeRegExp(form)}(?![A-Za-z])`, 'i').test(text);
}

/** True when the expected answer is the target word itself: an exact form for any answer mode,
 * or (typed answers only) a phrase that contains one, e.g. "under arrest". */
export function answerIsTarget(q: Pick<GeneratedQuestion, 'correctAnswer' | 'answerMode'>, forms: readonly string[]): boolean {
  const answer = (q.correctAnswer ?? '').trim().toLowerCase();
  if (answer.length === 0) return false;
  if (forms.includes(answer)) return true;
  return q.answerMode.startsWith('typed') && forms.some((f) => containsForm(answer, f));
}

export function promptRevealsAnswer(q: GeneratedQuestion, forms: readonly string[]): boolean {
  if (EXEMPT_TYPES.has(q.questionType)) return false;
  if (!answerIsTarget(q, forms)) return false;
  // A letter-count hint ("힌트: a______ (7 letters)") shows only the first letter, never the word.
  const prompt = q.prompt.replace(/힌트:[^)]*\)/g, '');
  return forms.some((f) => containsForm(prompt, f));
}
