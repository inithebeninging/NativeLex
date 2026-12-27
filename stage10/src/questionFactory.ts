/** Stage 10 orchestrator. Ties together readiness gating, generators, distractor safety (via
 * the generators themselves), and repetition avoidance. Explicit fallback policy when nothing
 * new can be generated: try progressively looser constraints before ever re-serving an old
 * question, and NEVER silently fail -- the caller always gets a typed result explaining why.
 */
import type { Card, DataBundle, GeneratedQuestion, QuestionType, WordReadinessRecord } from './types.js';
import { ALL_QUESTION_TYPES } from './generators/common.js';
import { GENERATORS } from './generators/index.js';
import { eligibleTypes } from './readinessPolicy.js';
import { QuestionHistory } from './questionHistory.js';
import { mulberry32, shuffle } from './rng.js';

export type FactoryResult =
  | { status: 'generated'; question: GeneratedQuestion }
  | { status: 'fallback_repeat'; question: GeneratedQuestion }
  | { status: 'no_question_available'; reason: string };

export interface FactoryOptions {
  seed: number;
  preferredTypes?: QuestionType[];
  allowRepeatFallback?: boolean;
}

export function generateNextQuestion(
  bundle: DataBundle,
  card: Card,
  readiness: WordReadinessRecord,
  history: QuestionHistory,
  lastServed: GeneratedQuestion[],
  options: FactoryOptions
): FactoryResult {
  const eligible = eligibleTypes(readiness, options.preferredTypes ?? ALL_QUESTION_TYPES);
  if (eligible.length === 0) {
    return { status: 'no_question_available', reason: `no eligible question type for readiness=${readiness.state}` };
  }

  const rand = mulberry32(options.seed);
  const orderedTypes = shuffle(eligible, rand);

  for (const type of orderedTypes) {
    const generator = GENERATORS[type];
    const candidate = generator(bundle, card, options.seed);
    if (!candidate) continue;
    if (!history.wouldRepeat(candidate)) {
      return { status: 'generated', question: candidate };
    }
  }

  if (options.allowRepeatFallback !== false) {
    for (const type of orderedTypes) {
      const generator = GENERATORS[type];
      const candidate = generator(bundle, card, options.seed + 1);
      if (candidate) {
        return { status: 'fallback_repeat', question: candidate };
      }
    }
    const prior = lastServed.find((q) => eligible.includes(q.questionType));
    if (prior) return { status: 'fallback_repeat', question: prior };
  }

  return { status: 'no_question_available', reason: 'all eligible generators returned null (insufficient data) and no repeat fallback available' };
}
