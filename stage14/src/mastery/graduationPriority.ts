/** Stage 14: "미충족 졸업 조건에 해당하는 문제를 우선 출제하라" -- given a word-SENSE's current
 * graduation state, returns the question types that would help close whichever signal(s) IT
 * specifically is still missing, in priority order. Strictly per-sense (see types.ts's header
 * comment) -- never looks at any other sense's state.
 *
 * delayed_recall and the valid streak have no SPECIFIC type they need (any non-simple type
 * extends the streak, or satisfies recall once the day-gap is met), so they contribute nothing
 * here beyond what "ask any non-simple type" already covers via the caller's existing chain.
 */
import type { GraduationState, MasterySignalConfig } from './types.js';

export function missingSignalQuestionTypes(state: GraduationState, config: MasterySignalConfig): string[] {
  const out: string[] = [];

  // "심화 2종" is the hardest to clear by chance (needs 2 DISTINCT types) -- surface whichever
  // deepening types haven't succeeded yet first.
  if (state.deepeningTypesSucceeded.length < config.requiredDeepeningTypeCount) {
    for (const t of config.deepeningTypes) {
      if (!state.deepeningTypesSucceeded.includes(t)) out.push(t);
    }
  }

  if (!state.directRetrievalSuccess) {
    for (const t of config.directRetrievalTypes) out.push(t);
  }

  return [...new Set(out)];
}
