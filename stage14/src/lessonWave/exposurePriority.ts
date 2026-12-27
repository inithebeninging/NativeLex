/** Stage 14 scheduler layer: "3회 미만 노출 및 미충족 졸업 조건 우선 출제, 과다 노출 감쇠를 적용하라.
 * 기존 졸업 기준을 유지하고 의미별 평가 기회를 보장하라." Pure reordering/lookup helpers over
 * GraduationState the caller already holds -- never invents a word, never touches the graduation
 * bar itself (isGraduated/config are untouched; this module only decides pool ORDER). Shared by
 * both Stage13's live study.ts scheduler and Stage14's run.ts simulation so the same priority
 * logic is never duplicated/drifted between the two call sites.
 */
import { graduationSenseBucket, isGraduated } from '../mastery/graduation.js';
import type { GraduationState, MasterySignalConfig } from '../mastery/types.js';

/** Sums totalExposures across every sense bucket recorded for this headword (including the
 * shared '_word_level' bucket) -- scheduling operates per-headword, not per-sense, since the
 * pools it reorders (reviewPool/introducedPool) are headword-keyed. */
export function totalExposuresForHeadword(headwordId: string, graduationByKey: ReadonlyMap<string, GraduationState>): number {
  let total = 0;
  const prefix = `${headwordId}::`;
  for (const [key, state] of graduationByKey) {
    if (key.startsWith(prefix)) total += state.totalExposures;
  }
  return total;
}

/** True when at least one of this headword's real senses (or its word-level bucket, when it has
 * no disambiguated senses at all) has not yet cleared the existing graduation bar -- "의미별 평가
 * 기회를 보장": every sense gets its own chance to graduate, so a word stays priority-eligible
 * until ALL of its senses have, not just one. */
export function hasUnmetGraduationSignal(
  headwordId: string,
  senseIds: readonly string[],
  graduationByKey: ReadonlyMap<string, GraduationState>,
  config: MasterySignalConfig
): boolean {
  const buckets = senseIds.length > 0 ? senseIds.map((s) => graduationSenseBucket(s)) : [graduationSenseBucket(null)];
  for (const bucket of buckets) {
    const state = graduationByKey.get(`${headwordId}::${bucket}`);
    if (!state || !isGraduated(state, config)) return true;
  }
  return false;
}

/** Reorders a pool (never drops/invents a word): headwords that are under-exposed (<
 * underExposureThreshold total exposures) or have an unmet graduation signal move to the front,
 * in their original relative order; the rest are stably sorted by ascending exposure count so
 * the most-repeated words sink to the back ("과다 노출 감쇠"). */
export function prioritizeByExposureAndSignals(
  pool: readonly string[],
  exposureCounts: ReadonlyMap<string, number>,
  hasUnmetSignal: (headwordId: string) => boolean,
  underExposureThreshold = 3
): string[] {
  const scored = pool.map((headwordId, index) => {
    const exposures = exposureCounts.get(headwordId) ?? 0;
    const isPriority = exposures < underExposureThreshold || hasUnmetSignal(headwordId);
    return { headwordId, index, isPriority, exposures };
  });
  scored.sort((a, b) => {
    if (a.isPriority !== b.isPriority) return a.isPriority ? -1 : 1;
    if (a.exposures !== b.exposures) return a.exposures - b.exposures;
    return a.index - b.index;
  });
  return scored.map((s) => s.headwordId);
}

/** Exposure hold: a word that has been shown this many times and still has an unmet graduation
 * signal stops being pushed into lessons. Without it, the few words that cannot graduate soon
 * (e.g. a sense with only one generable deepening type) took most review slots late in a run
 * and reached 40+ exposures while other words got few. 15 was chosen by 60-lesson simulation
 * (5 seeds x 3 profiles): it is the highest value that keeps the exposure standard deviation at
 * or below 5 for every profile (20 left it at about 6). */
export const EXPOSURE_HOLD_THRESHOLD = 15;
/** A held word comes back for review at most once per this many days. */
export const HELD_REVIEW_INTERVAL_DAYS = 7;

export interface SchedulerPools {
  introduced: string[];
  recentLesson: string[];
  weakEarlier: string[];
  longTermOrWrong: string[];
}

/** Last calendar day any non-simple question touched this headword (any sense), or null. */
export function lastSeenLocalDate(headwordId: string, graduationByKey: ReadonlyMap<string, GraduationState>): string | null {
  let last: string | null = null;
  const prefix = `${headwordId}::`;
  for (const [key, state] of graduationByKey) {
    const d = state.lastStreakCountedLocalDate;
    if (key.startsWith(prefix) && d && (!last || d > last)) last = d;
  }
  return last;
}

/** True when a held word has rested long enough to come back for one review. FSRS due dates
 * cannot do this job: a word with several senses nearly always has some sense card due. */
export function heldReviewDue(
  headwordId: string,
  graduationByKey: ReadonlyMap<string, GraduationState>,
  todayLocalDate: string,
  intervalDays = HELD_REVIEW_INTERVAL_DAYS
): boolean {
  const last = lastSeenLocalDate(headwordId, graduationByKey);
  if (!last) return true;
  const days = Math.round((new Date(`${todayLocalDate}T00:00:00Z`).getTime() - new Date(`${last}T00:00:00Z`).getTime()) / 86_400_000);
  return days >= intervalDays;
}

/** Takes held words (>= `threshold` exposures, graduation still unmet) out of the deepening and
 * review pools. A held word is not dropped from learning: it stays in the long-term pool on the
 * days `reviewDue` allows (see heldReviewDue), so it keeps coming back on a slow review schedule
 * (and can still graduate there) instead of every lesson. Its graduation progress is untouched. */
export function applyExposureHold(
  pools: SchedulerPools,
  exposureCounts: ReadonlyMap<string, number>,
  hasUnmetSignal: (headwordId: string) => boolean,
  reviewDue: (headwordId: string) => boolean,
  threshold = EXPOSURE_HOLD_THRESHOLD
): SchedulerPools & { held: string[] } {
  const held = new Set<string>();
  for (const h of new Set([...pools.introduced, ...pools.recentLesson, ...pools.weakEarlier, ...pools.longTermOrWrong])) {
    if ((exposureCounts.get(h) ?? 0) >= threshold && hasUnmetSignal(h)) held.add(h);
  }
  const active = (h: string) => !held.has(h);
  return {
    introduced: pools.introduced.filter(active),
    recentLesson: pools.recentLesson.filter(active),
    weakEarlier: pools.weakEarlier.filter(active),
    longTermOrWrong: pools.longTermOrWrong.filter((h) => active(h) || reviewDue(h)),
    held: [...held],
  };
}
