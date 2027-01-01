/** Stage 14: display helpers for the word card (teach screen). Display only -- the data's own
 * sense order and every scheduling decision are untouched.
 *  - sensesInDisplayOrder: a polysemous word's senses, easier (lower tier) first, stable
 *  - findCollocation: where one of a sense's collocations occurs in a sentence (headword
 *    inflections allowed), for highlighting after the answer is known
 *  - hasDeepCard: whether the second "nuance & deep" card has anything to show */
import type { EnrichedSense } from '../types.js';
import { tierIndex, type Tier } from '../levelTest/levelTest.js';

export function sensesInDisplayOrder<T extends Pick<EnrichedSense, 'tier'>>(senses: readonly T[]): T[] {
  const rank = (s: T) => {
    const i = s.tier ? tierIndex(s.tier as Tier) : -1;
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return senses.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The first collocation found in `text`: tokens equal to one of the headword's `forms` match
 * any of its forms ("make a decision" finds "made a decision"). Null when none occurs. */
export function findCollocation(text: string, collocations: readonly string[], forms: readonly string[]): { start: number; end: number; phrase: string } | null {
  const formSet = new Set(forms.map((f) => f.toLowerCase()));
  const formAlt = forms.length > 0 ? `(?:${[...forms].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})` : null;
  for (const phrase of collocations) {
    const tokens = phrase.trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 2) continue;
    const pattern = tokens.map((t) => (formAlt && formSet.has(t.toLowerCase()) ? formAlt : escapeRe(t))).join('\\s+');
    const m = new RegExp(`\\b${pattern}\\b`, 'i').exec(text);
    if (m) return { start: m.index, end: m.index + m[0].length, phrase };
  }
  return null;
}

export function hasDeepCard(sense: Pick<EnrichedSense, 'intensity' | 'compareWith' | 'nuance' | 'tone' | 'naturalCollocations' | 'register'>, otherSenseCount: number): boolean {
  return Boolean(
    sense.intensity ||
      (sense.compareWith?.length ?? 0) > 0 ||
      sense.nuance?.trim() ||
      sense.tone?.trim() ||
      (sense.naturalCollocations?.length ?? 0) > 0 ||
      otherSenseCount > 0
  );
}
