/** Stage 10 section 11: the event shape handed to Stage11's FSRS/adaptive engine. The question
 * factory only EMITS these -- it never schedules reviews itself, keeping generation and the
 * long-term scheduler fully decoupled as required. */
import type { GeneratedQuestion, LearningEvent } from './types.js';

export function makeLearningEvent(
  question: GeneratedQuestion,
  params: {
    result: LearningEvent['result'];
    userAnswer: string | null;
    selectedDistractor: string | null;
    responseTimeMs: number | null;
    hintUsed: boolean;
    attemptCount: number;
    selfRating: number | null;
    errorType: string | null;
  }
): LearningEvent {
  return {
    questionId: question.questionId,
    headwordId: question.headwordId,
    senseId: question.senseId,
    questionType: question.questionType,
    result: params.result,
    userAnswer: params.userAnswer,
    selectedDistractor: params.selectedDistractor,
    responseTimeMs: params.responseTimeMs,
    hintUsed: params.hintUsed,
    attemptCount: params.attemptCount,
    answeredAt: Date.now(),
    selfRating: params.selfRating,
    errorType: params.errorType,
  };
}
