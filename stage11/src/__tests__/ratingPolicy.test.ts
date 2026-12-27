import { describe, expect, it } from 'vitest';
import { mapEventToRating } from '../ratingPolicy.js';
import { Rating } from '../fsrsAdapter.js';
import type { LearningEvent } from '../types.js';

function baseEvent(overrides: Partial<LearningEvent>): LearningEvent {
  return {
    questionId: 'q1', headwordId: 'h1', senseId: 'candidate', questionType: 'word_to_definition',
    result: 'correct', userAnswer: 'x', selectedDistractor: null, responseTimeMs: 2000,
    hintUsed: false, attemptCount: 1, answeredAt: Date.now(), selfRating: null, errorType: null,
    answerMode: 'multiple_choice', ...overrides,
  };
}

describe('mapEventToRating', () => {
  it('always maps a failure to Again', () => {
    const r = mapEventToRating(baseEvent({ result: 'incorrect' }), { minSamplesForTimeSignal: 5 });
    expect(r).toBe(Rating.Again);
  });

  it('never maps a single-choice MCQ success to Easy', () => {
    const r = mapEventToRating(baseEvent({ answerMode: 'multiple_choice' }), { minSamplesForTimeSignal: 5 });
    expect(r).toBe(Rating.Good);
    expect(r).not.toBe(Rating.Easy);
  });

  it('caps a reveal-then-retry "correct" answer at Hard, never Good/Easy', () => {
    const r = mapEventToRating(baseEvent({ attemptCount: 2, answerMode: 'typed_word' }), { minSamplesForTimeSignal: 5 });
    expect(r).toBe(Rating.Hard);
  });

  it('caps a hint-assisted correct answer at Hard', () => {
    const r = mapEventToRating(baseEvent({ hintUsed: true, answerMode: 'typed_word' }), { minSamplesForTimeSignal: 5 });
    expect(r).toBe(Rating.Hard);
  });

  it('defaults to Good (not Easy) when there is not enough response-time history yet', () => {
    const r = mapEventToRating(baseEvent({ answerMode: 'typed_word', responseTimeMs: 500 }), { minSamplesForTimeSignal: 5 });
    expect(r).toBe(Rating.Good);
  });

  it('self-rating lower than the auto rating wins (more conservative)', () => {
    const r = mapEventToRating(
      baseEvent({ result: 'self_rated', selfRating: 1, answerMode: 'multiple_choice' }),
      { minSamplesForTimeSignal: 5 }
    );
    expect(r).toBe(Rating.Again);
  });
});
