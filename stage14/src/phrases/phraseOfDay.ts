/** Stage 14: the "1-minute phrase of the day" -- one phrase per local day from
 * data/phrases/phrases_daily.json (built by scripts/build_phrases_daily.py). Separate from the
 * lessons: nothing here is scheduled, graded or recorded. */
import type { Register } from '../types.js';

export interface DailyPhrase {
  id: string;
  expression: string;
  /** Short meaning note from the source list, e.g. "cause" for "lead to"; null if none. */
  meaningNote: string | null;
  register: Register;
  /** English definition: Wiktionary (CC BY-SA 4.0), else editorial (definitionSource 'editorial'). */
  definition: string | null;
  definitionSource: string | null;
  example: string;
  exampleSource: string;
  list: string;
  listRank: number;
  /** Optional editorial tone. Only 'negative' is used (rose colour); absent in today's data. */
  tone?: 'negative';
}

export interface DailyPhraseSet {
  schemaVersion: string;
  phrases: DailyPhrase[];
}

/** The phrase for a local date key ("YYYY-MM-DD"): days since 1970-01-01, modulo the set size,
 * so every phrase comes up once before any repeats. Null for an empty set or a bad key. */
export function phraseOfDay(set: DailyPhraseSet | null, localDateKey: string): DailyPhrase | null {
  if (!set || set.phrases.length === 0) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDateKey);
  if (!m) return null;
  const days = Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
  const n = set.phrases.length;
  return set.phrases[((days % n) + n) % n]!;
}
