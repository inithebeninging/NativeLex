/** Stage 12 improvement (3/5): local-date boundary utility. Stage11's FSRS same-day-forward
 * guard (`lastForwardedDateByWord` in learningOrchestrator.ts) intentionally stays UTC-anchored
 * -- FSRS's own due-date math is timezone-agnostic, and changing that would alter real review
 * scheduling, which Stage11 explicitly forbids modifying. What Stage11 did NOT have is a
 * LEARNER-local notion of "today" for daily-lesson-goal purposes (see curriculum.ts's
 * DailyProgress) -- "today" for a lesson-count goal must mean the learner's calendar day, not
 * UTC's. This utility provides that, verified against boundary-crossing edge cases.
 */
export function localDateKey(utcDate: Date, utcOffsetMinutes: number): string {
  const shifted = new Date(utcDate.getTime() + utcOffsetMinutes * 60_000);
  return shifted.toISOString().slice(0, 10);
}

export function isSameLocalDay(a: Date, b: Date, utcOffsetMinutes: number): boolean {
  return localDateKey(a, utcOffsetMinutes) === localDateKey(b, utcOffsetMinutes);
}
