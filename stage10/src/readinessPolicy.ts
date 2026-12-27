/** Stage 10 section 5: readiness-gated eligibility. This state describes OUTPUT-SIDE question
 * eligibility ("is this word ready to be shown a context/collocation question yet"), and is
 * intentionally separate from FSRS's long-term memory-strength state -- Stage11 owns that.
 * No fixed question order is enforced; this only computes which TYPES are eligible right now.
 */
import type { QuestionType, ReadinessState, WordReadinessRecord } from './types.js';

const READINESS_ORDER: ReadinessState[] = [
  'unseen',
  'introduced',
  'recognition_ready',
  'recall_ready',
  'usage_ready',
  'review_ready',
];

/** question type -> minimum readiness state required before it is eligible. */
const MIN_READINESS: Record<QuestionType, ReadinessState> = {
  // Introduction-level types are deliberately available from the very first encounter ('unseen')
  // -- "처음 보는 단어에 어려운 문맥 문제를 즉시 출제하지 않는다" means context/collocation/chunk
  // types wait, not that the word's very first exposure has nothing to show at all.
  word_to_definition: 'unseen',
  definition_to_word: 'unseen',
  word_to_korean_gloss: 'unseen',
  listening_word_choice: 'unseen',
  spelling_confusion: 'recognition_ready',
  context_meaning_choice: 'recall_ready',
  context_blank: 'recall_ready',
  inflection_blank: 'recall_ready',
  collocation_choice: 'usage_ready',
  chunk_blank: 'usage_ready',
  sentence_reassembly: 'usage_ready',
  listening_dictation: 'recall_ready',
};

function rank(state: ReadinessState): number {
  return READINESS_ORDER.indexOf(state);
}

export function isEligible(record: WordReadinessRecord, type: QuestionType): boolean {
  const required = MIN_READINESS[type];
  return rank(record.state) >= rank(required);
}

export function eligibleTypes(record: WordReadinessRecord, allTypes: QuestionType[]): QuestionType[] {
  return allTypes.filter((t) => isEligible(record, t));
}

/** Advances readiness from a mock learning record. This is a simple monotonic state machine for
 * Stage10 validation only -- NOT the real mastery-transition policy (that is Stage11's FSRS-
 * integrated scope). Thresholds are deliberately small and documented here, not hidden. */
export function advanceReadiness(record: WordReadinessRecord): WordReadinessRecord {
  const next = { ...record };
  if (next.state === 'unseen') {
    next.state = 'introduced';
  } else if (next.state === 'introduced' && next.recognitionSuccesses >= 1) {
    next.state = 'recognition_ready';
  } else if (next.state === 'recognition_ready' && next.recognitionSuccesses >= 3) {
    next.state = 'recall_ready';
  } else if (next.state === 'recall_ready' && next.recallSuccesses >= 2) {
    next.state = 'usage_ready';
  } else if (next.state === 'usage_ready' && next.usageSuccesses >= 2) {
    next.state = 'review_ready';
  }
  return next;
}

export function initialReadiness(headwordId: string): WordReadinessRecord {
  return { headwordId, state: 'unseen', recognitionSuccesses: 0, recallSuccesses: 0, usageSuccesses: 0 };
}
