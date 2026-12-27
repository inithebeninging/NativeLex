import { describe, expect, it } from 'vitest';
import { LearningOrchestrator, type OrchestratorConfig } from '../learningOrchestrator.js';
import { FixedClock } from '../types.js';
import type { LearningEvent, MasteryAbility, QuestionType } from '../types.js';
import { DEFAULT_INTENSIVE_CONFIG } from '../intensiveLearning.js';
import { DEFAULT_MASTERY_POLICY } from '../masteryTracker.js';
import { DEFAULT_TRIGGER } from '../confusionGraph.js';

const ABILITY_MAPPING: Record<MasteryAbility, QuestionType[]> = {
  recognition: ['word_to_definition'], active_recall: ['definition_to_word'], spelling: ['spelling_confusion'],
  listening: ['listening_word_choice'], contextual_usage: ['context_blank'], collocation_chunk: ['collocation_choice'],
  semantic_distinction: ['context_meaning_choice'],
};
const CONFIG: OrchestratorConfig = {
  abilityQuestionTypeMapping: ABILITY_MAPPING, intensive: DEFAULT_INTENSIVE_CONFIG, mastery: DEFAULT_MASTERY_POLICY,
  confusionTrigger: DEFAULT_TRIGGER, requestRetention: 0.9, minSamplesForTimeSignal: 5,
};

function makeEvent(overrides: Partial<LearningEvent>): LearningEvent {
  return {
    questionId: 'q', headwordId: 'bear', senseId: 'candidate', questionType: 'word_to_definition',
    result: 'correct', userAnswer: null, selectedDistractor: null, responseTimeMs: 1000, hintUsed: false,
    attemptCount: 1, answeredAt: Date.now(), selfRating: null, errorType: null, answerMode: 'multiple_choice',
    ...overrides,
  };
}

describe('LearningOrchestrator', () => {
  it('rejects a duplicate event id as a no-op (idempotent replay)', () => {
    const orch = new LearningOrchestrator(new FixedClock(new Date('2026-01-01T00:00:00Z')), CONFIG);
    const r1 = orch.processEvent('e1', makeEvent({}));
    const cardBefore = orch.fsrs.get('bear', 'candidate');
    const r2 = orch.processEvent('e1', makeEvent({}));
    const cardAfter = orch.fsrs.get('bear', 'candidate');
    expect(r1.applied).toBe(true);
    expect(r2.applied).toBe(false);
    expect(cardAfter?.fsrsCard.reps).toBe(cardBefore?.fsrsCard.reps);
  });

  it('only forwards the first success of an intensive block to FSRS, not every same-session repeat', () => {
    const orch = new LearningOrchestrator(new FixedClock(new Date('2026-01-01T00:00:00Z')), CONFIG);
    let forwardedCount = 0;
    for (let i = 0; i < 4; i++) {
      const r = orch.processEvent(`e${i}`, makeEvent({ questionId: `q${i}` }));
      if (r.forwardedToFsrs) forwardedCount++;
    }
    expect(forwardedCount).toBe(1);
  });

  it('survives a pause-and-resume: clock jumps forward, due cards appear correctly', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const orch = new LearningOrchestrator(clock, CONFIG);
    // complete the intensive block so the word enters normal FSRS review
    for (let i = 0; i < 4; i++) orch.processEvent(`e${i}`, makeEvent({ questionId: `q${i}` }));
    expect(orch.fsrs.dueCards(clock.now())).toHaveLength(0);
    clock.advance(30 * 24 * 3600 * 1000); // jump 30 days forward without any events in between
    expect(orch.fsrs.dueCards(clock.now()).length).toBeGreaterThan(0);
  });

  it('records a directed confusion edge only on incorrect answers with a selected distractor', () => {
    const orch = new LearningOrchestrator(new FixedClock(new Date('2026-01-01T00:00:00Z')), CONFIG);
    orch.processEvent('e1', makeEvent({ result: 'incorrect', selectedDistractor: 'bare', questionType: 'spelling_confusion' }));
    expect(orch.confusion.size).toBe(1);
    const edge = Array.from(orch.confusion.values())[0]!;
    expect(edge.studiedHeadwordId).toBe('bear');
    expect(edge.wrongAnswerHeadwordId).toBe('bare');
  });
});
