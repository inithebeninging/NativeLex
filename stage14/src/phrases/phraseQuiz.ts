/** Stage 14: optional phrase practice -- a short multiple-choice round (meaning or blank) built
 * from phrases the learner has seen. Nothing is scheduled or recorded; randomness is injected. */
import type { DailyPhrase } from './phraseOfDay.js';
import { phraseKind } from './phraseKind.js';

export type PhraseQuizType = 'meaning' | 'blank';

export interface PhraseQuizItem {
  phraseId: string;
  type: PhraseQuizType;
  /** meaning: the definition; blank: the example with the phrase replaced by "____". */
  prompt: string;
  options: string[];
  answer: string;
}

export const PHRASE_QUIZ_CONFIG = { roundSize: 5, options: 4 } as const;

/** The example with the phrase blanked, or null when the example doesn't contain it as written. */
export function blankExample(p: Pick<DailyPhrase, 'expression' | 'example'>): string | null {
  const expr = p.expression.trim();
  if (!expr || /[()]/.test(expr)) return null;
  const re = new RegExp(`\\b${expr.replace(/[.*+?^${}|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\b`, 'i');
  return re.test(p.example) ? p.example.replace(re, '____') : null;
}

function shuffle<T>(items: T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** One round: up to roundSize questions from `pool` (phrases to practise); wrong options come
 * from `all` (same kind first). Returns [] when there aren't enough distinct phrases. */
export function buildPhraseQuiz(pool: DailyPhrase[], all: DailyPhrase[], rand: () => number, roundSize: number = PHRASE_QUIZ_CONFIG.roundSize): PhraseQuizItem[] {
  const n = PHRASE_QUIZ_CONFIG.options;
  const distinct = new Map(all.map((p) => [p.expression.toLowerCase(), p]));
  if (distinct.size < n) return [];
  const items: PhraseQuizItem[] = [];
  for (const p of shuffle(pool, rand).slice(0, roundSize)) {
    const blank = blankExample(p);
    const type: PhraseQuizType = blank && (!p.definition || rand() < 0.5) ? 'blank' : 'meaning';
    const prompt = type === 'blank' ? blank! : p.definition;
    if (!prompt) continue;
    const others = [...distinct.values()].filter((o) => o.expression.toLowerCase() !== p.expression.toLowerCase());
    const kind = phraseKind(p);
    const sameKind = shuffle(others.filter((o) => phraseKind(o) === kind), rand);
    const rest = shuffle(others.filter((o) => phraseKind(o) !== kind), rand);
    const wrong = [...sameKind, ...rest].slice(0, n - 1).map((o) => o.expression);
    items.push({ phraseId: p.id, type, prompt, options: shuffle([p.expression, ...wrong], rand), answer: p.expression });
  }
  return items;
}
