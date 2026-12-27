import { describe, expect, it } from 'vitest';
import { applyEvaluation, emptyAbilityRecord } from '../masteryTracker.js';
import type { LearningEvent } from '../types.js';

function event(result: LearningEvent['result']): LearningEvent {
  return {
    questionId: 'q', headwordId: 'h', senseId: 'candidate', questionType: 'word_to_definition',
    result, userAnswer: null, selectedDistractor: null, responseTimeMs: 1000, hintUsed: false,
    attemptCount: 1, answeredAt: 1000, selfRating: null, errorType: null, answerMode: 'multiple_choice',
  };
}

describe('masteryTracker', () => {
  it('distinguishes unavailable (no content) from insufficient_data (content exists, few attempts)', () => {
    const unavailable = emptyAbilityRecord('collocation_chunk', false);
    expect(unavailable.confidence).toBe('unavailable');

    const insufficient = applyEvaluation(emptyAbilityRecord('recognition', true), event('correct'));
    expect(insufficient.confidence).toBe('insufficient_data');
  });

  it('never reports a confident 0% from zero attempts', () => {
    const record = emptyAbilityRecord('recognition', true);
    expect(record.evaluations).toBe(0);
    expect(record.confidence).not.toBe('confident');
  });

  it('promotes out of unavailable once content/evaluation actually occurs', () => {
    const unavailable = emptyAbilityRecord('listening', false);
    const afterEval = applyEvaluation(unavailable, event('correct'));
    expect(afterEval.confidence).not.toBe('unavailable');
  });

  it('reaches confident status only after the configured minimum evaluation count', () => {
    let record = emptyAbilityRecord('spelling', true);
    for (let i = 0; i < 4; i++) record = applyEvaluation(record, event('correct'));
    expect(record.confidence).toBe('insufficient_data');
    record = applyEvaluation(record, event('correct'));
    expect(record.evaluations).toBe(5);
    expect(record.confidence).not.toBe('insufficient_data');
  });
});
