/** Stage 10 section 6: distractor selection and safety. Pulls candidates already classified by
 * Stage8's distractor status machine -- never re-derives "is this a safe wrong answer" from raw
 * similarity scores here. ambiguous_answer and rejected_distractor are always excluded from
 * single-answer options. Pronunciation-identical pairs are excluded specifically from listening
 * question option sets (the question would have no fair answer by sound alone).
 */
import type { Card, DataBundle, DistractorRecord } from './types.js';

export type DistractorPurpose = 'spelling' | 'pronunciation' | 'semantic_meaning' | 'grammar' | 'any_safe';

const SAFE_STATUSES = new Set(['distractor_candidate']);
const UNSAFE_STATUSES = new Set(['ambiguous_answer', 'rejected_distractor']);

/** A candidate word can appear multiple times in bundle.distractors[headwordId] under
 * different `kind`s (e.g. flagged both as a safe spelling-confusion candidate AND as an
 * ambiguous_answer via the semantic-relation path). Being safe under ONE kind does not make it
 * safe overall -- if ANY row for that (target, candidate) pair is ambiguous_answer or
 * rejected_distractor, the candidate is excluded everywhere for this target, conservatively. */
function unsafeCandidateSet(bundle: DataBundle, headwordId: string): Set<string> {
  const all = bundle.distractors[headwordId] ?? [];
  const unsafe = new Set<string>();
  for (const d of all) {
    if (UNSAFE_STATUSES.has(d.status)) unsafe.add(d.candidate);
  }
  return unsafe;
}

export function safeCandidates(
  bundle: DataBundle,
  headwordId: string,
  purpose: DistractorPurpose
): DistractorRecord[] {
  const all = bundle.distractors[headwordId] ?? [];
  const unsafe = unsafeCandidateSet(bundle, headwordId);
  return all.filter((d) => {
    if (unsafe.has(d.candidate)) return false;
    if (!SAFE_STATUSES.has(d.status)) return false;
    if (purpose === 'any_safe') return true;
    if (purpose === 'spelling') return d.kind === 'spelling';
    if (purpose === 'pronunciation') return d.kind === 'pronunciation';
    if (purpose === 'semantic_meaning') return d.kind === 'semantic';
    if (purpose === 'grammar') return d.kind === 'grammar';
    return false;
  });
}

/** For listening-by-sound questions: never offer two options that sound identical -- the
 * question would be unanswerable from audio alone. Uses the pronunciation_confusables on the
 * card, not the generic distractor pool, since that is the authoritative identical/similar
 * classification from Stage8. */
export function excludeHomophoneCollisions(card: Card, optionSpellings: string[]): string[] {
  const identicalSet = new Set(
    card.contrast.pronunciation_confusables
      .filter((c) => c.relation === 'identical')
      .map((c) => c.spelling)
      .filter((s): s is string => s !== null)
  );
  return optionSpellings.filter((s) => !identicalSet.has(s));
}

export function spellingCandidateSpellings(
  bundle: DataBundle,
  card: Card,
  limit: number
): Array<{ headwordId: string; spelling: string }> {
  // card.contrast.spelling_confusables is Stage9's raw spelling-distance list -- it does NOT
  // carry Stage8's ambiguous_answer/rejected_distractor safety status, so it is cross-checked
  // against the unsafe set here rather than trusted on its own (root cause of a real leak
  // found in Stage10 simulation: a rejected_distractor word was offered as a spelling option).
  const unsafe = unsafeCandidateSet(bundle, card.word.headword_id);
  const out: Array<{ headwordId: string; spelling: string }> = [];
  for (const c of card.contrast.spelling_confusables) {
    if (c.status === 'excluded_pure_inflection') continue;
    if (unsafe.has(c.headword_id)) continue;
    if (c.spelling) out.push({ headwordId: c.headword_id, spelling: c.spelling });
    if (out.length >= limit) break;
  }
  return out;
}

export function pronunciationIdenticalCandidates(card: Card): ContrastLike[] {
  return card.contrast.pronunciation_confusables.filter((c) => c.relation === 'identical');
}

type ContrastLike = Card['contrast']['pronunciation_confusables'][number];

/** Returns true if using `candidateSenseOrWord` as a wrong answer for `targetHeadwordId` risks
 * a second valid meaning being graded wrong -- i.e. the candidate is actually one of the
 * target's OWN other senses. Caller must then narrow the question's context/sense explicitly
 * rather than silently accept the ambiguity. */
export function isSameWordDifferentSense(card: Card, candidateHeadwordId: string): boolean {
  return card.word.headword_id === candidateHeadwordId;
}
