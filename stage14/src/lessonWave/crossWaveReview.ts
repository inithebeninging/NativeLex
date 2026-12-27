/** Stage 14: "미숙달 어휘는 웨이브 종료... 후에도 학습을 유지" -- a word introduced in a wave that has
 * since completed (or even one still in progress) but never actually graduated must keep
 * surfacing for review, not vanish once its origin wave is done. Pure function over the full
 * wave history plus the caller's graduation map; no pool-specific assumptions (works the same
 * whether there are 5 waves or 500).
 *
 * Graduation is tracked per-SENSE (see mastery/graduation.ts's graduationKey, keyed
 * `${headwordId}::${senseId}`), but wave pools are headwordId-only -- a word counts as resolved
 * only once EVERY sense that has ever been tested for it has graduated. A headword with zero
 * graduation records at all (never evaluated against any signal) is always unresolved.
 */
import type { WaveState } from '../../../stage12/src/types.js';
import { graduationSenseBucket, isGraduated, startGraduation } from '../mastery/graduation.js';
import type { GraduationState, MasterySignalConfig } from '../mastery/types.js';

/** Real senses (from Stage14 enrichment) are the true locus of mastery; the shared '_word_level'
 * bucket only ever collects UNDISAMBIGUATED events (Stage10's own generic adaptive picks, mostly
 * via cumulative_review, which is deliberately not sense-targeted -- see study.ts's header
 * comment). By construction that bucket can gather at most ONE deepening-eligible type
 * (context_blank -- collocation_choice/chunk_blank are not deepening types, and
 * context_meaning_choice is usually attributed to a real sense when one exists), so requiring IT
 * to also satisfy "심화 2종" would make graduation permanently impossible for any word that has
 * ever received a single such event -- which is nearly every actively-reviewed word. Once real
 * sense-level evidence exists for a headword, the word-level bucket is excluded from the "every
 * sense must graduate" bar; it is consulted only as a last resort, for a word with no real sense
 * ever disambiguated at all (no enrichment, or Stage10 never attributed an event to a real
 * sense). */
/** The graduation state(s) that actually decide this headword's overall status.
 *
 * When `expectedSenseIds` is given (the word's REAL, complete core-sense list from Stage14
 * enrichment), every one of those senses is checked, even ones with no recorded event yet
 * (treated as a fresh, ungraduated state) -- this fixes a real bug where a multi-sense word could
 * be reported "fully graduated" the moment its FIRST-touched sense graduated, simply because its
 * other senses had not been exposed yet and so had no key in `graduationByKey` at all, making
 * "untested" silently look identical to "doesn't exist." As training continued and those other
 * senses got their first real exposure (starting ungraduated), the old, map-keys-only inference
 * would then flip the same word from "resolved" back to "unresolved" -- which in turn let
 * "조기 졸업" counts (recorded once, at the moment of that premature read, never pruned) exceed
 * the final graduated-word total, an early-graduation rate that could read over 100%.
 *
 * When `expectedSenseIds` is omitted (caller has no enrichment data for this word), falls back to
 * inferring purely from whichever buckets have been recorded so far: every real (non-word-level)
 * sense ever touched, or -- only when none exists -- the shared '_word_level' bucket. */
export function relevantGraduationStatesForWord(headwordId: string, graduationByKey: ReadonlyMap<string, GraduationState>, expectedSenseIds?: readonly string[]): GraduationState[] {
  const prefix = `${headwordId}::`;
  if (expectedSenseIds && expectedSenseIds.length > 0) {
    return expectedSenseIds.map((senseId) => graduationByKey.get(`${prefix}${graduationSenseBucket(senseId)}`) ?? startGraduation(headwordId, senseId));
  }
  const wordLevelKey = `${prefix}${graduationSenseBucket(null)}`;
  const realSenseStates: GraduationState[] = [];
  let wordLevelState: GraduationState | undefined;
  for (const [key, state] of graduationByKey) {
    if (!key.startsWith(prefix)) continue;
    if (key === wordLevelKey) wordLevelState = state;
    else realSenseStates.push(state);
  }
  if (realSenseStates.length > 0) return realSenseStates;
  return wordLevelState !== undefined ? [wordLevelState] : [];
}

export function isHeadwordFullyGraduated(headwordId: string, graduationByKey: ReadonlyMap<string, GraduationState>, config: MasterySignalConfig, expectedSenseIds?: readonly string[]): boolean {
  const states = relevantGraduationStatesForWord(headwordId, graduationByKey, expectedSenseIds);
  return states.length > 0 && states.every((s) => isGraduated(s, config));
}

/** Every headword ever introduced, across ALL waves regardless of status, that has not fully
 * graduated yet (across every sense tested for it) -- ordered by which wave introduced it (oldest
 * first), so the longest-overdue unresolved words surface before more recent ones. Confirmed-in-
 * its-wave words are excluded only if they've actually graduated; a word can be wave-confirmed
 * under the readiness bar alone (see study.ts's afterGrading) yet still not graduated, and must
 * keep surfacing in that case.
 *
 * `realSenseIdsByHeadword` (optional) supplies each word's REAL, complete core-sense list (from
 * Stage14 enrichment) so a multi-sense word is never judged against only whichever senses happen
 * to have a recorded event so far -- see relevantGraduationStatesForWord's comment. */
export function crossWaveUnresolvedHeadwordIds(
  waves: readonly WaveState[],
  graduationByKey: ReadonlyMap<string, GraduationState>,
  config: MasterySignalConfig,
  realSenseIdsByHeadword?: ReadonlyMap<string, readonly string[]>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const wave of waves) {
    for (const headwordId of wave.introducedHeadwordIds) {
      if (seen.has(headwordId)) continue;
      seen.add(headwordId);
      if (!isHeadwordFullyGraduated(headwordId, graduationByKey, config, realSenseIdsByHeadword?.get(headwordId))) out.push(headwordId);
    }
  }
  return out;
}
