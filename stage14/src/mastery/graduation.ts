/** Stage 14: pure graduation state machine. No Date.now()/fs here -- callers pass the local date
 * string (same YYYY-MM-DD convention as Stage12's localDateKey) and already-classified event
 * data; this module only decides which signal(s) an event satisfies and whether the full bar
 * has now been cleared, for one (headwordId, senseId) pair at a time. No cross-sense crediting
 * anywhere in this file -- see types.ts's header comment.
 */
import type { GraduationEvent, GraduationState, MasterySignalConfig } from './types.js';

/** Mirrors Stage11 fsrsAdapter.cardKeyFor's own bucketing exactly: a real senseId, or the shared
 * '_word_level' bucket for Stage10's 'candidate' placeholder (sense not yet disambiguated). */
export function graduationSenseBucket(senseId: string | null | undefined): string {
  return !senseId || senseId === 'candidate' ? '_word_level' : senseId;
}

export function graduationKey(headwordId: string, senseId: string | null | undefined): string {
  return `${headwordId}::${graduationSenseBucket(senseId)}`;
}

export function startGraduation(headwordId: string, senseId: string | null | undefined = null): GraduationState {
  return {
    headwordId,
    senseId: graduationSenseBucket(senseId),
    firstExposureLocalDate: null,
    lastStreakCountedLocalDate: null,
    directRetrievalSuccess: false,
    delayedRecallSuccess: false,
    deepeningTypesSucceeded: [],
    validStreak: 0,
    bestValidStreak: 0,
    totalResponseTimeMs: 0,
    responseTimeSampleCount: 0,
    totalExposures: 0,
  };
}

function daysBetween(aLocalDate: string, bLocalDate: string): number {
  const a = new Date(`${aLocalDate}T00:00:00Z`).getTime();
  const b = new Date(`${bLocalDate}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

function withResponseTime(state: GraduationState, event: GraduationEvent): GraduationState {
  if (event.responseTimeMs == null) return state;
  return {
    ...state,
    totalResponseTimeMs: state.totalResponseTimeMs + event.responseTimeMs,
    responseTimeSampleCount: state.responseTimeSampleCount + 1,
  };
}

function withFirstExposure(state: GraduationState, event: GraduationEvent): GraduationState {
  const next = state.firstExposureLocalDate ? state : { ...state, firstExposureLocalDate: event.localDate };
  return { ...next, totalExposures: next.totalExposures + 1 };
}

export function recordGraduationEvent(state: GraduationState, event: GraduationEvent, config: MasterySignalConfig): GraduationState {
  // "단순 문제는 제외": a simple-type event is a real exposure (and a real response-time sample)
  // but can never advance any signal, streak included.
  if (config.simpleTypes.has(event.questionType)) {
    return withResponseTime(withFirstExposure(state, event), event);
  }

  const withExposure = withFirstExposure(state, event);
  const firstExposureLocalDate = withExposure.firstExposureLocalDate!;

  // "유효 문제 3연속 정답은 하루 최대 1회 인정": ONLY the streak is capped at one counted event per
  // calendar day -- a second same-day non-simple event (right or wrong) leaves the streak
  // untouched rather than incrementing OR resetting it twice in one sitting.
  const streakAlreadyCountedToday = withExposure.lastStreakCountedLocalDate === event.localDate;
  const validStreak = streakAlreadyCountedToday ? withExposure.validStreak : event.correct ? withExposure.validStreak + 1 : 0;
  const lastStreakCountedLocalDate = streakAlreadyCountedToday ? withExposure.lastStreakCountedLocalDate : event.localDate;

  // "직접 인출과 심화 2종은 당일에도 각각 인정": no day-cap on these two WITHIN this sense's own
  // bucket -- every correct non-simple event on THIS sense can satisfy them, same day as other
  // events or not. Never credited from a different sense (caller passes the correct per-sense
  // GraduationState in; this function never looks at any other sense's state).
  let deepeningTypesSucceeded = withExposure.deepeningTypesSucceeded;
  let directRetrievalSuccess = withExposure.directRetrievalSuccess;
  let delayedRecallSuccess = withExposure.delayedRecallSuccess;

  if (event.correct) {
    if (config.deepeningTypes.has(event.questionType) && !deepeningTypesSucceeded.includes(event.questionType)) {
      deepeningTypesSucceeded = [...deepeningTypesSucceeded, event.questionType];
    }
    if (config.directRetrievalTypes.has(event.questionType)) directRetrievalSuccess = true;
    const gapDays = daysBetween(firstExposureLocalDate, event.localDate);
    // "D+3 이후 지연 회상": the smallest configured checkpoint already covers "or later"
    // checkpoints -- see masterySignals.json's _note.
    if (config.delayedRecallCheckpointDays.some((d) => gapDays >= d)) delayedRecallSuccess = true;
  }

  const next: GraduationState = {
    ...withExposure,
    lastStreakCountedLocalDate,
    directRetrievalSuccess,
    delayedRecallSuccess,
    deepeningTypesSucceeded,
    validStreak,
    bestValidStreak: Math.max(withExposure.bestValidStreak, validStreak),
  };
  return withResponseTime(next, event);
}

/** Graduation needs exactly three signals: a direct-retrieval success, correct answers on at
 * least `requiredDeepeningTypeCount` distinct deepening types, and a delayed recall (D+3 or
 * later). The consecutive-correct streak is no longer a condition; it is still tracked in
 * GraduationState as a statistic. All three signals only ever move forward, so a sense that has
 * graduated stays graduated ("진행도는 보존된다"). */
export function isGraduated(state: GraduationState, config: MasterySignalConfig): boolean {
  if (state.masteredByCheckLocalDate) return true;
  return (
    state.directRetrievalSuccess &&
    state.delayedRecallSuccess &&
    state.deepeningTypesSucceeded.length >= config.requiredDeepeningTypeCount
  );
}

export function graduationProgress(state: GraduationState, config: MasterySignalConfig): number {
  if (state.masteredByCheckLocalDate) return 1;
  const parts = [
    state.directRetrievalSuccess ? 1 : 0,
    state.delayedRecallSuccess ? 1 : 0,
    Math.min(1, state.deepeningTypesSucceeded.length / config.requiredDeepeningTypeCount),
  ];
  return parts.reduce((a, b) => a + b, 0) / parts.length;
}

/** "반응 속도를 기록": average response time across every event this sense has ever logged one
 * for, simple types included. Null when no sample has been recorded yet. */
export function averageResponseTimeMs(state: GraduationState): number | null {
  return state.responseTimeSampleCount > 0 ? state.totalResponseTimeMs / state.responseTimeSampleCount : null;
}
