/** Stage 14: fills a lesson's role-slots (see lessonPacing.slotRolesForLesson -- 10 on most
 * lessons, 12 on the wave's 1st lesson) with real headwordIds.
 * Pure function -- every pool it draws from (new candidates, review-priority order, readiness,
 * enrichment availability) is computed by the caller from the real Stage11/12 engines and the
 * real Stage14 enrichment map; this module only decides WHICH pool each role draws from and what
 * happens when a pool runs short, it never invents a word or a readiness value.
 *
 * "아는 단어 심화 진입" (deepening entry for already-known words): deepening_discrimination slots
 * draw from words already INTRODUCED this wave (not brand new), and prefer ones with Stage14
 * enrichment data (real nuance/register/collocation content) over plain review of the same word --
 * this is the slot that actually delivers nuance/tone/register/collocation exposure, not a second
 * basic recognition question.
 */
import type { WaveState } from '../../../stage12/src/types.js';
import { lessonPhaseFor, slotRolesForLesson } from './lessonPacing.js';
import { LESSON_SLOT_COUNT, TODAY_CHECKS_PER_NEW_WORD, type DeepeningSubType, type LessonSlotPlan, type ReviewSource, type SlotAssignment, type SlotRole } from './types.js';

/** Fixed index -> sub-type mapping for the 4 deepening_discrimination slots -- there are always
 * exactly 4 per new_and_cumulative lesson (see lessonPacing.slotRolesForLesson), so no
 * distribution logic is needed the way the 3-way review split has. */
const DEEPENING_SUB_TYPES: readonly DeepeningSubType[] = ['nuance', 'novel_sentence', 'synonym_discrimination', 'collocation_discrimination'];

export interface SlotAssignmentInputs {
  wave: WaveState;
  lessonIndex: number; // 1-12, pure sequence position within the wave -- never a calendar day
  /** Not-yet-introduced candidates for THIS wave, already filtered for generable content by the
   * caller (mirrors Stage13 study.ts's existing canGenerateAnyQuestion pre-filter) -- order is
   * the caller's intake order, used as-is. */
  newCandidatePool: string[];
  /** Introduced-but-not-brand-new words this wave is eligible for deepening, in the caller's
   * preferred order (e.g. least-recently-deepened first). */
  introducedPool: string[];
  /** Words introduced in the immediately preceding lesson only -- feeds cumulative_review's
   * 'recent_lesson' source. */
  reviewPoolRecentLesson: string[];
  /** Unresolved/ungraduated words from any earlier wave or range -- feeds cumulative_review's
   * 'weak_earlier' source. */
  reviewPoolWeakEarlier: string[];
  /** FSRS-overdue or recently-answered-wrong words -- feeds cumulative_review's
   * 'long_term_or_wrong' source. */
  reviewPoolLongTermOrWrong: string[];
  /** Headwords with real Stage14 enrichment data available -- preferred, never required, for
   * deepening_discrimination. */
  enrichedHeadwordIds: ReadonlySet<string>;
  /** Headwords already given a production prompt this wave -- used only for VARIETY (don't ask
   * the same word to produce every single lesson); no longer an eligibility gate. "인식 객관식
   * 2회 성공 의존성을 제거": slot 10 no longer depends on any Stage11 mastery/readiness threshold
   * -- every lesson gets a real typed production question for SOME word, decided purely by
   * content resolution in Stage13 study.ts (collocation_recall -> chunk_blank -> definition_to_word
   * -> context_blank, never MCQ -- see that file for the chain). */
  alreadyProducedThisWave: ReadonlySet<string>;
}

/** "레슨당 동일 단어 최대 2회": across the WHOLE lesson's slots (lessonCounts is shared by every
 * role's fill), no headword is picked a 3rd time while any under-cap alternative exists anywhere
 * in `pool`. Cycles through `pool` starting at `cursor` to preserve the existing "distinct slots
 * whenever ANY variety exists" behavior. If every entry in `pool` is already at the cap, takes
 * the LEAST-used word across `pool` and `fallbackPool` -- under-cap whenever one exists, and
 * otherwise an evenly-spread repeat (never leaves a slot without real content, and never reaches
 * for a word the learner has not been taught: see assignLessonSlots' fallbackPool). Returns the
 * chosen word and the cursor position to resume from on the next call for this same role (cursor
 * only applies within `pool`; a least-used pick doesn't advance it). */
function pickUnderCap(pool: string[], lessonCounts: Map<string, number>, cursor: number, cap: number, fallbackPool: string[]): { headwordId: string; nextCursor: number } {
  for (let step = 0; step < pool.length; step++) {
    const idx = (cursor + step) % pool.length;
    const headwordId = pool[idx]!;
    if ((lessonCounts.get(headwordId) ?? 0) < cap) {
      return { headwordId, nextCursor: idx + 1 };
    }
  }
  return { headwordId: leastUsed([...pool, ...fallbackPool], lessonCounts)!, nextCursor: cursor };
}

function leastUsed(pool: string[], lessonCounts: Map<string, number>): string | undefined {
  let best: string | undefined;
  for (const h of pool) {
    if (best === undefined || (lessonCounts.get(h) ?? 0) < (lessonCounts.get(best) ?? 0)) best = h;
  }
  return best;
}

const MAX_SAME_WORD_PER_LESSON = 2;

function cycleFillUnderCap(pool: string[], count: number, lessonCounts: Map<string, number>, fallbackPool: string[]): string[] {
  if (pool.length === 0 || count <= 0) return [];
  const out: string[] = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const { headwordId, nextCursor } = pickUnderCap(pool, lessonCounts, cursor, MAX_SAME_WORD_PER_LESSON, fallbackPool);
    out.push(headwordId);
    lessonCounts.set(headwordId, (lessonCounts.get(headwordId) ?? 0) + 1);
    cursor = nextCursor;
  }
  return out;
}

/** deepening_discrimination pool: introduced words, enrichment-available ones first (that is the
 * entire point of this slot), then any other introduced word as a safe non-enrichment fallback
 * (still a real review of a known word, just without nuance content -- never left empty just
 * because most of Pilot50 isn't enriched yet). */
function deepeningPool(inputs: SlotAssignmentInputs): { pool: string[]; enrichedCount: number } {
  const enriched = inputs.introducedPool.filter((h) => inputs.enrichedHeadwordIds.has(h));
  const plain = inputs.introducedPool.filter((h) => !inputs.enrichedHeadwordIds.has(h));
  return { pool: [...enriched, ...plain], enrichedCount: enriched.length };
}

/** Every lesson gets a real typed production question for SOME word (see this file's header and
 * study.ts's resolveSlotQuestion for the content chain) -- this just picks WHICH word, preferring
 * one not yet asked to produce this wave for variety, never gating on any mastery/readiness
 * threshold. isFallback is true only when truly no word exists at all for this wave. */
function pickProductionCandidate(inputs: SlotAssignmentInputs, fallbackPool: string[], lessonCounts: Map<string, number>): { headwordId: string | null; isFallback: boolean } {
  const candidates = [...inputs.wave.confirmedHeadwordIds, ...inputs.introducedPool, ...fallbackPool];
  const underCap = (h: string) => (lessonCounts.get(h) ?? 0) < MAX_SAME_WORD_PER_LESSON;
  const notYetProduced = candidates.find((h) => !inputs.alreadyProducedThisWave.has(h) && underCap(h));
  if (notYetProduced) return { headwordId: notYetProduced, isFallback: false };
  // No not-yet-produced-this-wave word is still under this lesson's repeat cap -- any other
  // under-cap candidate is still preferable to breaking the cap.
  const anyUnderCap = candidates.find(underCap);
  if (anyUnderCap) return { headwordId: anyUnderCap, isFallback: false };
  // Everyone eligible is already at the per-lesson cap -- repeat the least-used one rather than
  // leaving the slot empty; still real content, just exceeding the cap as a last resort.
  const repeat = leastUsed(candidates, lessonCounts);
  if (repeat !== undefined) return { headwordId: repeat, isFallback: false };
  return { headwordId: null, isFallback: true };
}

/** Splits a review-slot count as evenly as possible across the 3 real sources, in source order
 * (recent_lesson, weak_earlier, long_term_or_wrong) -- 3 slots -> [1,1,1], 9 slots -> [3,3,3];
 * any remainder goes to the earlier sources first. */
function splitThreeWays(total: number): [number, number, number] {
  const base = Math.floor(total / 3);
  const rem = total % 3;
  return [base + (rem > 0 ? 1 : 0), base + (rem > 1 ? 1 : 0), base];
}

export function assignLessonSlots(inputs: SlotAssignmentInputs): LessonSlotPlan {
  const phase = lessonPhaseFor(inputs.wave, inputs.lessonIndex);
  const baseRoles = slotRolesForLesson(inputs.lessonIndex, phase);

  // "매 레슨에 새로운 단어 주는거 맞는지 확인": a wave's new-candidate pool is capped by its chapter
  // size, which is sized to match the default 22-word wave target (4 on lesson 1 + 2/lesson for
  // 9 more lessons = 22) -- but a SMALLER custom wave target, or a chapter with fewer words
  // remaining, can still legitimately run the pool dry before lessonPhase would otherwise have
  // switched to review_only (e.g. a race between this lesson's own intake request and another
  // slot already having consumed the last candidate). When that happens, a context_intro slot
  // must NOT get silently filled with an already-introduced word while still being
  // labeled/treated as "new" (study.ts's slotLabel shows "New word -- warmup" for this role, and
  // only skips the recognition-check intro if the word happens to already be introduced -- which
  // would make the label a lie). Any context_intro slot that can't get a genuinely new word this
  // lesson is rerouted to deepening_discrimination instead -- honest real review/nuance content
  // for an already-known word, strictly better than a fake "new word" slot for the same
  // already-known word -- before any pool-filling below ever runs.
  const requestedContextIntroCount = baseRoles.filter((r) => r === 'context_intro').length;
  const genuineNewCount = Math.min(requestedContextIntroCount, inputs.newCandidatePool.length);
  const roles = [...baseRoles];
  let rerouteNeeded = requestedContextIntroCount - genuineNewCount;
  for (let i = 0; i < roles.length && rerouteNeeded > 0; i++) {
    if (roles[i] === 'context_intro') {
      roles[i] = 'deepening_discrimination';
      rerouteNeeded--;
    }
  }

  const { pool: deepPool, enrichedCount } = deepeningPool(inputs);

  const contextIntroCount = roles.filter((r) => r === 'context_intro').length;
  const deepeningCount = roles.filter((r) => r === 'deepening_discrimination').length;
  const reviewCount = roles.filter((r) => r === 'cumulative_review').length;
  const [recentLessonCount, weakEarlierCount, longTermOrWrongCount] = splitThreeWays(reviewCount);

  // "레슨당 동일 단어 최대 2회": one counter shared across every role's fill below, for this single
  // call (one lesson) -- see pickUnderCap/cycleFillUnderCap. Blends in the shared fallbackPool
  // whenever a role's own pool is too small to fill `count` slots without breaking the cap (e.g.
  // a 1-word pool can supply at most 2 of the slots it's asked for) -- same "never repeat one
  // constant word" motivation as the original fallback-on-empty design, just extended to also
  // cover "too small", not only "literally empty".
  const lessonCounts = new Map<string, number>();

  // Filled first: these slots come first in the lesson, so their words count as taught for every
  // slot after them. contextIntroCount never exceeds newCandidatePool.length (rerouted above).
  const contextIntroFinal = cycleFillUnderCap(inputs.newCandidatePool, contextIntroCount, lessonCounts, []);

  // Shared pool for any role whose OWN ideal pool runs short -- most importantly on the very 1st
  // lesson, where no review/deepening content exists yet. Holds ONLY words the learner has been
  // taught: already-introduced ones first, then the ones this same lesson introduces. It used to
  // also include the wave's whole unintroduced candidate list, which made lesson 1 quiz words
  // that had never been shown (and then marked them introduced, so their intro never came).
  const fallbackPool = Array.from(
    new Set([
      ...inputs.reviewPoolRecentLesson, ...inputs.reviewPoolWeakEarlier, ...inputs.reviewPoolLongTermOrWrong,
      ...inputs.introducedPool, ...inputs.wave.introducedHeadwordIds, ...contextIntroFinal,
    ])
  );

  function effectivePool(ownPool: string[], count: number): { pool: string[]; usedFallback: boolean } {
    if (ownPool.length === 0) return { pool: fallbackPool, usedFallback: count > 0 };
    if (ownPool.length * MAX_SAME_WORD_PER_LESSON < count) {
      return { pool: Array.from(new Set([...ownPool, ...fallbackPool])), usedFallback: true };
    }
    return { pool: ownPool, usedFallback: false };
  }

  const deepening = effectivePool(deepPool, deepeningCount);
  const deepeningFinal = cycleFillUnderCap(deepening.pool, deepeningCount, lessonCounts, fallbackPool);

  const recentLesson = effectivePool(inputs.reviewPoolRecentLesson, recentLessonCount);
  const recentLessonFinal = cycleFillUnderCap(recentLesson.pool, recentLessonCount, lessonCounts, fallbackPool);

  const weakEarlier = effectivePool(inputs.reviewPoolWeakEarlier, weakEarlierCount);
  const weakEarlierFinal = cycleFillUnderCap(weakEarlier.pool, weakEarlierCount, lessonCounts, fallbackPool);

  const longTermOrWrong = effectivePool(inputs.reviewPoolLongTermOrWrong, longTermOrWrongCount);
  const longTermOrWrongFinal = cycleFillUnderCap(longTermOrWrong.pool, longTermOrWrongCount, lessonCounts, fallbackPool);

  const reviewSourcePools: Array<{ source: ReviewSource; final: string[]; usedFallback: boolean; count: number }> = [
    { source: 'recent_lesson', final: recentLessonFinal, usedFallback: recentLesson.usedFallback, count: recentLessonCount },
    { source: 'weak_earlier', final: weakEarlierFinal, usedFallback: weakEarlier.usedFallback, count: weakEarlierCount },
    { source: 'long_term_or_wrong', final: longTermOrWrongFinal, usedFallback: longTermOrWrong.usedFallback, count: longTermOrWrongCount },
  ];

  const production = pickProductionCandidate(inputs, fallbackPool, lessonCounts);
  if (production.headwordId) lessonCounts.set(production.headwordId, (lessonCounts.get(production.headwordId) ?? 0) + 1);

  // Flattened in fixed source order (recent_lesson, weak_earlier, long_term_or_wrong) -- each
  // cumulative_review role occurrence in `roles` is consumed sequentially against this, so the
  // first recentLessonCount review slots get 'recent_lesson', the next weakEarlierCount get
  // 'weak_earlier', and the rest get 'long_term_or_wrong'.
  const reviewFlat = reviewSourcePools.flatMap(({ source, final, usedFallback }) =>
    final.map((headwordId) => ({ headwordId, source, isFallback: usedFallback }))
  );

  // Today's words: after the wave's 1st lesson (which already quizzes its own new words through
  // the fallback pool), each word this lesson introduces gets a quiz later in the lesson, right
  // after the deepening slots -- so a lesson mixes today's words with earlier days' words.
  const todayChecks = inputs.lessonIndex >= 2 && phase !== 'review_only'
    ? contextIntroFinal.flatMap((h) => Array.from({ length: TODAY_CHECKS_PER_NEW_WORD }, () => h))
    : [];
  for (const h of todayChecks) lessonCounts.set(h, (lessonCounts.get(h) ?? 0) + 1);

  const slots: SlotAssignment[] = [];
  let ci = 0, dp = 0, rv = 0;
  let todayInserted = todayChecks.length === 0;
  const insertToday = () => {
    if (todayInserted) return;
    todayInserted = true;
    for (const headwordId of todayChecks) slots.push({ role: 'cumulative_review', headwordId, reviewSource: 'today', isFallback: false });
  };
  for (const role of roles) {
    if (role !== 'context_intro' && role !== 'deepening_discrimination') insertToday();
    if (role === 'context_intro') {
      slots.push({ role, headwordId: contextIntroFinal[ci] ?? 'unavailable', isFallback: false });
      ci++;
    } else if (role === 'deepening_discrimination') {
      slots.push({ role, headwordId: deepeningFinal[dp] ?? 'unavailable', deepeningSubType: DEEPENING_SUB_TYPES[dp], isFallback: dp >= enrichedCount });
      dp++;
    } else if (role === 'cumulative_review') {
      const entry = reviewFlat[rv];
      slots.push({ role, headwordId: entry?.headwordId ?? 'unavailable', reviewSource: entry?.source, isFallback: entry?.isFallback ?? true });
      rv++;
    } else {
      slots.push({ role: 'conditional_production', headwordId: production.headwordId ?? 'unavailable', isFallback: production.isFallback });
    }
  }
  insertToday();

  return { waveId: inputs.wave.waveId, lessonIndex: inputs.lessonIndex, phase, slots };
}

export type { SlotRole };
export { LESSON_SLOT_COUNT };
