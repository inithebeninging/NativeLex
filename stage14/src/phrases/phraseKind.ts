/** Stage 14: a phrase's kind for colour coding (same look as the words' nuanceTone bar). Derived
 * only from fields the data really has -- never guessed from the meaning:
 *  - phrasal: a Wiktionary verb entry ending in a particle ("take up", "deal with")
 *  - idiom:   a Wiktionary set phrase or interjection ("no idea", "oh well")
 *  - negative: editorial tone 'negative' (optional field, not in today's data)
 *  - else the register: formal / academic / informal / neutral */
import type { DailyPhrase } from './phraseOfDay.js';

export type PhraseKind = 'phrasal' | 'idiom' | 'negative' | 'formal' | 'academic' | 'informal' | 'neutral';

export const PHRASE_KIND_LABELS: Record<PhraseKind, string> = {
  phrasal: 'Phrasal verb',
  idiom: 'Set phrase',
  negative: 'Negative',
  formal: 'Formal',
  academic: 'Academic',
  informal: 'Informal',
  neutral: 'Neutral',
};

const PARTICLES = new Set([
  'up', 'out', 'off', 'on', 'in', 'down', 'away', 'back', 'over', 'through', 'around', 'about', 'with', 'into',
  'for', 'to', 'of', 'at', 'along', 'apart', 'across', 'by', 'forward', 'ahead',
]);

/** The dictionary part of speech from definitionSource, e.g. 'Wiktionary: "deal with" (verb), ...' -> 'verb'. */
export function phrasePos(p: Pick<DailyPhrase, 'definitionSource'>): string | null {
  const m = /\(([a-z_]+)\)/.exec(p.definitionSource ?? '');
  return m ? m[1]! : null;
}

export function phraseKind(p: Pick<DailyPhrase, 'expression' | 'register' | 'definitionSource' | 'tone'>): PhraseKind {
  if (p.tone === 'negative') return 'negative';
  const pos = phrasePos(p);
  const words = p.expression.trim().toLowerCase().split(/\s+/);
  if (pos === 'verb' && words.length >= 2 && PARTICLES.has(words[words.length - 1]!)) return 'phrasal';
  if (pos === 'phrase' || pos === 'intj') return 'idiom';
  if (p.register === 'formal' || p.register === 'academic' || p.register === 'informal') return p.register;
  return 'neutral';
}
