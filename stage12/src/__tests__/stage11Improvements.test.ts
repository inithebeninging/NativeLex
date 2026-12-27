import { describe, expect, it } from 'vitest';
import { localDateKey, isSameLocalDay } from '../localDate.js';
import { createSelectionHistory, recordSelection, pickQuestionTypeWithDedup } from '../questionSelection.js';
import { emptyExtendedRecord, applyEvaluationExtended, effectiveConfidence, PRODUCTION_LEANING_ABILITIES } from '../masteryExtensions.js';
import { emptyAbilityRecord, DEFAULT_MASTERY_POLICY } from '../../../stage11/src/masteryTracker.js';
import type { LearningEvent, QuestionType } from '../types.js';
import { buildAdaptiveWeightConfig } from '../stage11ConfigLoader.js';

function makeEvent(overrides: Partial<LearningEvent>): LearningEvent {
  return {
    questionId: 'q', headwordId: 'bear', senseId: 'candidate', questionType: 'word_to_definition',
    result: 'correct', userAnswer: null, selectedDistractor: null, responseTimeMs: 1000, hintUsed: false,
    attemptCount: 1, answeredAt: Date.now(), selfRating: null, errorType: null, answerMode: 'multiple_choice',
    ...overrides,
  };
}

describe('improvement 3: local date boundary', () => {
  it('UTC date and a negative-offset local date can disagree near midnight UTC', () => {
    const nearMidnightUtc = new Date('2026-03-01T00:30:00Z');
    const utc = nearMidnightUtc.toISOString().slice(0, 10);
    const localNegOffset = localDateKey(nearMidnightUtc, -9 * 60); // UTC-9
    expect(utc).toBe('2026-03-01');
    expect(localNegOffset).toBe('2026-02-28'); // learner's local day hasn't rolled over yet
  });

  it('isSameLocalDay agrees for two timestamps on the same local calendar day despite crossing UTC midnight', () => {
    const a = new Date('2026-03-01T23:00:00Z'); // 14:00 local at UTC-9
    const b = new Date('2026-03-02T02:00:00Z'); // 17:00 local at UTC-9, same local day
    expect(isSameLocalDay(a, b, -9 * 60)).toBe(true);
  });

  it('a genuine local-day rollover is detected even with a positive offset', () => {
    const a = new Date('2026-03-01T10:00:00Z');
    const b = new Date('2026-03-02T10:00:00Z');
    expect(isSameLocalDay(a, b, 9 * 60)).toBe(false);
  });
});

describe('improvement 1+2: type-dedup with consecutive cap and fallback', () => {
  const eligible: QuestionType[] = ['word_to_definition', 'definition_to_word', 'listening_word_choice'];
  const adaptiveConfig = buildAdaptiveWeightConfig();

  it('blocks an immediately-repeated type when alternatives exist', () => {
    const history = createSelectionHistory(5);
    recordSelection(history, 'bear', null, 'word_to_definition');
    const picks = new Set<QuestionType>();
    for (let i = 0; i < 20; i++) {
      const rand = (() => {
        let seed = i / 20;
        return () => seed;
      })();
      const t = pickQuestionTypeWithDedup('new', {}, [], eligible, history, adaptiveConfig, { consecutiveSameTypeCap: 1 }, rand);
      if (t) picks.add(t);
    }
    expect(picks.has('word_to_definition')).toBe(false); // blocked -- was the last pick, alternatives exist
  });

  it('falls back to allowing a repeat when it is the ONLY eligible type', () => {
    const history = createSelectionHistory(5);
    recordSelection(history, 'bear', null, 'word_to_definition');
    const t = pickQuestionTypeWithDedup('new', {}, [], ['word_to_definition'], history, adaptiveConfig, { consecutiveSameTypeCap: 1 }, () => 0.5);
    expect(t).toBe('word_to_definition');
  });

  it('tracks word / sentence / type repetition as independent windows', () => {
    const history = createSelectionHistory(3);
    recordSelection(history, 'bear', 's1', 'word_to_definition');
    recordSelection(history, 'bear', 's1', 'definition_to_word'); // same word+sentence, different type
    expect(history.words.counts().get('bear')).toBe(2);
    expect(history.sentences.counts().get('s1')).toBe(2);
    expect(history.types.counts().get('word_to_definition')).toBe(1);
    expect(history.types.counts().get('definition_to_word')).toBe(1);
  });
});

describe('improvement 4: skip vs incorrect distinguished in stats', () => {
  it('a skip and a wrong answer both count toward Stage11 incorrect, but Stage12 tracks skips separately', () => {
    let rec = emptyExtendedRecord(emptyAbilityRecord('recognition', true));
    rec = applyEvaluationExtended(rec, makeEvent({ result: 'incorrect' }), DEFAULT_MASTERY_POLICY);
    rec = applyEvaluationExtended(rec, makeEvent({ result: 'skipped' }), DEFAULT_MASTERY_POLICY);
    expect(rec.base.incorrect).toBe(2); // Stage11's own field, unmodified semantics
    expect(rec.skippedCount).toBe(1); // Stage12's added distinction
  });
});

describe('improvement 5: MCQ-only streak never confirms production-leaning abilities', () => {
  it('a long MCQ-correct streak stays capped at low_confidence for contextual_usage', () => {
    let rec = emptyExtendedRecord(emptyAbilityRecord('contextual_usage', true));
    for (let i = 0; i < 10; i++) {
      rec = applyEvaluationExtended(rec, makeEvent({ result: 'correct', answerMode: 'multiple_choice', questionType: 'context_meaning_choice' }), DEFAULT_MASTERY_POLICY);
    }
    expect(rec.base.confidence).toBe('confident'); // Stage11's own math says confident
    expect(effectiveConfidence(rec, 'contextual_usage')).toBe('low_confidence'); // Stage12 downgrades it
  });

  it('one genuine non-MCQ success is enough to unlock confident for a production-leaning ability', () => {
    let rec = emptyExtendedRecord(emptyAbilityRecord('contextual_usage', true));
    for (let i = 0; i < 9; i++) {
      rec = applyEvaluationExtended(rec, makeEvent({ result: 'correct', answerMode: 'multiple_choice', questionType: 'context_meaning_choice' }), DEFAULT_MASTERY_POLICY);
    }
    rec = applyEvaluationExtended(rec, makeEvent({ result: 'correct', answerMode: 'typed_multi_word', questionType: 'context_blank' }), DEFAULT_MASTERY_POLICY);
    expect(effectiveConfidence(rec, 'contextual_usage')).toBe('confident');
  });

  it('recognition is NOT gated -- an MCQ-only streak can reach confident normally', () => {
    expect(PRODUCTION_LEANING_ABILITIES.has('recognition')).toBe(false);
    let rec = emptyExtendedRecord(emptyAbilityRecord('recognition', true));
    for (let i = 0; i < 10; i++) {
      rec = applyEvaluationExtended(rec, makeEvent({ result: 'correct', answerMode: 'multiple_choice' }), DEFAULT_MASTERY_POLICY);
    }
    expect(effectiveConfidence(rec, 'recognition')).toBe('confident');
  });
});
