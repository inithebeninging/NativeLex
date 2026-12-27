/** Stage 14: shared helper for the two generators built on `EnrichedSense.collocationDiscriminations`
 * (preposition_blank, error_fix_choice) -- both key off the SAME authored {correctPhrase,
 * wrongPhrase} pairs, which always differ by exactly one word, and need to find which word and
 * where before they can build a blank or a substitution.
 */
export const PREPOSITIONS = new Set([
  'to', 'for', 'in', 'on', 'at', 'with', 'of', 'from', 'about', 'into', 'onto', 'upon', 'by',
  'over', 'under', 'through', 'across', 'among', 'between', 'against', 'toward', 'towards',
  'off', 'out', 'up', 'down', 'before', 'after', 'during', 'without', 'within', 'behind',
  'beneath', 'beside', 'around',
]);

export interface PhraseDiff {
  index: number;
  correctWord: string;
  wrongWord: string;
}

/** Returns the single differing word pair between two equal-length phrases, or null when they
 * don't differ in EXACTLY one position -- never guesses at a multi-word or unequal-length diff. */
export function findSingleWordDiff(correctPhrase: string, wrongPhrase: string): PhraseDiff | null {
  const a = correctPhrase.split(/\s+/).filter(Boolean);
  const b = wrongPhrase.split(/\s+/).filter(Boolean);
  if (a.length !== b.length) return null;

  let diffIndex = -1;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.toLowerCase() !== b[i]!.toLowerCase()) {
      if (diffIndex !== -1) return null; // more than one word differs -- not a safe single swap
      diffIndex = i;
    }
  }
  if (diffIndex === -1) return null;
  return { index: diffIndex, correctWord: a[diffIndex]!, wrongWord: b[diffIndex]! };
}

export function isPreposition(word: string): boolean {
  return PREPOSITIONS.has(word.toLowerCase());
}
