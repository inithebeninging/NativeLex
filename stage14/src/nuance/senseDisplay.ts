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

/** A partner word that may carry a regular ending: make -> make/makes/maked/making,
 * write -> writes/writing, rely -> relys (harmless). Irregular forms (made, wrote) do not match. */
function withEnding(t: string): string {
  if (!/^[A-Za-z]{3,}$/.test(t)) return escapeRe(t);
  if (t.toLowerCase().endsWith('e')) return `${escapeRe(t.slice(0, -1))}(?:e|es|ed|ing)`;
  return `${escapeRe(t)}(?:s|es|ed|ing)?`;
}

/** In a blank-fill prompt, the collocation the blank sits in: one of the phrase's words is the
 * blank ("____"), the others are visible ("She writes a ____." finds "write a letter"; "____ a
 * decision" finds "make a decision"). Returns the span of the visible phrase including the
 * blank, or null. The blank is never filled in, so this gives no answer away -- it only points at
 * the words the answer goes with. */
export function findBlankCollocation(prompt: string, collocations: readonly string[], forms: readonly string[]): { start: number; end: number; phrase: string } | null {
  if (!/_{2,}/.test(prompt)) return null;
  const formSet = new Set(forms.map((f) => f.toLowerCase()));
  const formAlt = forms.length > 0 ? `(?:${[...forms].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})` : null;
  let best: { start: number; end: number; phrase: string } | null = null;
  for (const phrase of collocations) {
    const tokens = phrase.trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 2) continue;
    for (let b = 0; b < tokens.length; b++) {
      const pattern = tokens.map((t, i) => (i === b ? '_{2,}' : formAlt && formSet.has(t.toLowerCase()) ? formAlt : withEnding(t))).join('\\s+');
      const m = new RegExp(`(?<![A-Za-z])${pattern}(?![A-Za-z])`, 'i').exec(prompt);
      // The longest visible phrase wins (more context for the learner).
      if (m && (!best || m[0].length > best.end - best.start)) best = { start: m.index, end: m.index + m[0].length, phrase };
    }
  }
  return best;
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
