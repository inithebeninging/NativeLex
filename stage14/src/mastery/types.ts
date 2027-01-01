/** Stage 14: mastery-graduation signals. A word-SENSE is only allowed to graduate (be confirmed,
 * and thereby stop being re-exposed as an active learning target) once it has shown evidence
 * across THREE independent, config-driven bars -- a run of correct answers on one easy, repeatable
 * type is deliberately not sufficient on its own, even if Stage11's own short-term intensive
 * block already considers 3 consecutive successes enough to exit its block (that's a SEPARATE,
 * lower-level decision about session pacing, not about whether the word is actually mastered).
 *
 * Strictly per (headwordId, senseId) -- "의미 간 숙련도 및 심화 조건 교차 인정을 금지": an earlier
 * revision tracked deepening-type diversity at the WORD level specifically to route around
 * Stage10's generators inconsistently tagging senseId (context_blank/collocation_choice/
 * chunk_blank always used the word-level 'candidate' placeholder regardless of which sense their
 * example actually illustrated). That word-level design is explicitly prohibited now: evidence
 * for one sense must never count toward another sense's bar, full stop. The real fix is upstream
 * instead -- generators/senseContextBlank.ts generates a genuinely sense-grounded context-blank
 * question (real EnrichedSense.contextExamples, real target senseId), so deepening evidence is
 * now correctly attributable to one specific sense from the start, and this module never needs to
 * paper over a keying mismatch by widening its own granularity.
 *
 * Keying mirrors Stage11 FSRS's own fsrsAdapter.cardKeyFor convention exactly (real senseId, or
 * '_word_level' for Stage10's 'candidate' placeholder -- still used by word-level-only types like
 * definition_to_word/chunk_blank, which legitimately cannot be sense-attributed and are graded
 * purely on direct_retrieval/delayed_recall, never on deepening diversity).
 */
export type MasterySignal = 'direct_retrieval' | 'delayed_recall' | 'deepening_diversity';

export interface MasterySignalConfig {
  /** Question types that exercise genuine nuance/discrimination (unfamiliar-context style
   * questions) -- "심화" content. Graduation requires success on at least
   * `requiredDeepeningTypeCount` DISTINCT types from this set, not just one, WITHIN the same
   * sense's GraduationState. */
  deepeningTypes: ReadonlySet<string>;
  /** Question types that require producing/recalling the word from its meaning, not merely
   * recognizing it -- "직접 인출". At least one success from this set is required. */
  directRetrievalTypes: ReadonlySet<string>;
  /** "단순 문제는 제외": question types that are excluded from EVERY graduation signal (they still
   * count as a real exposure for firstExposureLocalDate/response-time bookkeeping, but can never
   * advance direct_retrieval, delayed_recall, deepening_diversity, or the valid streak). */
  simpleTypes: ReadonlySet<string>;
  /** "D+3 또는 D+7 이후 회상": a correct, non-simple answer counts as delayed recall once the gap
   * since first exposure meets or exceeds the SMALLEST listed checkpoint (3 already implies "or
   * later", which is what makes 7 a redundant-but-explicit second checkpoint -- kept as two
   * entries so a future tuning pass can split them into independent bars without a schema
   * change). */
  delayedRecallCheckpointDays: readonly number[];
  /** "심화 2종": number of DISTINCT deepeningTypes that must each have at least one correct
   * answer, within the SAME sense. */
  requiredDeepeningTypeCount: number;
}

export interface GraduationState {
  headwordId: string;
  /** Real core senseId, or the '_word_level' bucket when the sense was never disambiguated
   * (Stage10's 'candidate' placeholder) -- see this file's header comment. */
  senseId: string;
  /** Local date (YYYY-MM-DD) of this sense's very first exposure, regardless of correctness or
   * question type -- delayed_recall is measured from here, not from the first counted success. */
  firstExposureLocalDate: string | null;
  /** Local date the valid-streak counter was last touched -- enforces "유효 문제 3연속 정답은
   * 하루 최대 1회 인정" SPECIFICALLY for the streak: at most one non-simple event per calendar day
   * can move it (increment-or-reset), so a 3-streak inherently spans 3+ different days. This cap
   * does NOT apply to direct_retrieval or deepening_diversity -- "직접 인출과 심화 2종은 당일에도
   * 각각 인정" means both of those can each be satisfied by any correct non-simple event, same day
   * or not, with no dedup. */
  lastStreakCountedLocalDate: string | null;
  directRetrievalSuccess: boolean;
  delayedRecallSuccess: boolean;
  /** Distinct deepeningTypes with at least one correct answer, FOR THIS SENSE ONLY -- order of
   * first success. Never credited from a different sense's event (see this file's header). */
  deepeningTypesSucceeded: readonly string[];
  /** Current run of consecutive correct answers, counted at most once per calendar day (see
   * lastStreakCountedLocalDate). Reset to 0 by an incorrect answer on the day it is allowed to
   * count. */
  validStreak: number;
  /** High-water mark of validStreak, for progress reporting even after a reset. */
  bestValidStreak: number;
  /** Sum of responseTimeMs across every event that carried one (simple events included --
   * "반응 속도를 기록" is a recording requirement, not a gate, so it is tracked independently of
   * which events count toward graduation signals). */
  totalResponseTimeMs: number;
  responseTimeSampleCount: number;
  /** Count of every event ever recorded for this sense, simple types included -- the scheduling
   * layer's "3회 미만 노출 ... 우선 출제" / "과다 노출 감쇠" signals (see lessonWave/exposurePriority.ts)
   * read this; it is never a graduation bar itself. */
  totalExposures: number;
  /** Local date this sense was marked mastered by a lesson pre-check plus its deep check (a sure
   * right answer on the word, then on another sense or a collocation of it). Optional: absent in
   * every older save and for every sense mastered the normal way. */
  masteredByCheckLocalDate?: string;
}

export interface GraduationEvent {
  questionType: string;
  correct: boolean;
  localDate: string;
  /** Optional: not every call site has a response time (e.g. tests, or self-assessment flows) --
   * recorded when present, never required. */
  responseTimeMs?: number;
}
