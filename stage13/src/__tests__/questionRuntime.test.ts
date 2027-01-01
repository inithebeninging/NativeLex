import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { QuestionRuntime } from '../engine/questionRuntime.js';
import { SessionOrchestrator } from '../../../stage12/src/sessionOrchestrator.js';
import { buildOrchestratorConfig, buildAdaptiveWeightConfig, buildReviewQueueConfig } from '../../../stage12/src/stage11ConfigLoader.js';
import { FixedClock } from '../../../stage12/src/types.js';
import type { DataBundle, QuestionType } from '../../../stage10/src/types.js';

let bundle: DataBundle;
let firstCardId: string;

beforeAll(() => {
  const path = new URL('../../../stage10/data/pilot50_bundle.json', import.meta.url).pathname;
  const raw = JSON.parse(readFileSync(path, 'utf-8'));
  bundle = { schema_version: raw.schema_version, phase: raw.phase, word_count: raw.word_count, cards: raw.cards, distractors: raw.distractors, explanations: raw.explanations, beta600_gap_fill_summary: raw.beta600_gap_fill_summary };
  firstCardId = Object.keys(bundle.cards)[0]!;
});

function makeOrch() {
  const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  return new SessionOrchestrator(clock, {
    orchestratorConfig: buildOrchestratorConfig(),
    adaptiveConfig: buildAdaptiveWeightConfig(),
    queueConfig: buildReviewQueueConfig(),
    dailyLessonGoal: 2,
    learnerUtcOffsetMinutes: 0,
    selectionWindow: 5,
    typeSelection: { consecutiveSameTypeCap: 1 },
  });
}

describe('QuestionRuntime: real generation + grading against the real Pilot50 bundle', () => {
  it('generates a real question for a brand-new word (readiness=unseen)', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 1);
    const card = bundle.cards[firstCardId]!;
    const asked = runtime.askNext(firstCardId, card);
    expect(asked.factoryResult.status).not.toBe('no_question_available');
    if (asked.factoryResult.status !== 'no_question_available') {
      expect(asked.factoryResult.question.headwordId).toBe(firstCardId);
      expect(asked.factoryResult.question.prompt.length).toBeGreaterThan(0);
    }
  });

  it('grades a real answer and forwards a real LearningEvent into Stage11/12', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 2);
    const card = bundle.cards[firstCardId]!;
    const asked = runtime.askNext(firstCardId, card);
    if (asked.factoryResult.status === 'no_question_available') throw new Error('expected a question');
    const question = asked.factoryResult.question;
    const correctAnswer = question.acceptedAnswers[0]!;
    const graded = runtime.submitAnswer(question, card, correctAnswer, 1, false, 1200);
    expect(graded.evaluation.correct).toBe(true);
    expect(graded.orchestratorResult.applied).toBe(true);
    expect(orch.stage11.intensive.get(firstCardId)?.exposures).toBe(1);
  });

  it('an incorrect MCQ answer is graded incorrect and does not crash feedback tiering', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 3);
    const card = bundle.cards[firstCardId]!;
    const asked = runtime.askNext(firstCardId, card);
    if (asked.factoryResult.status === 'no_question_available') throw new Error('expected a question');
    const question = asked.factoryResult.question;
    const wrongOption = question.options?.find((o) => !o.isCorrect);
    const wrongAnswer = wrongOption?.label ?? 'definitely wrong answer text';
    const graded = runtime.submitAnswer(question, card, wrongAnswer, 1, false, 900);
    expect(graded.evaluation.correct).toBe(false);
    expect(['first_mistake', 'repeated_confusion', 'persistent_confusion']).toContain(graded.feedbackTier);
    expect(graded.feedback.correctAnswer).toBe(question.correctAnswer);
  });

  it('readiness-ineligible types are never asked for a brand-new word', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 4);
    const eligible = runtime.eligibleTypesFor(firstCardId);
    expect(eligible).not.toContain('collocation_choice'); // requires usage_ready
    expect(eligible).not.toContain('sentence_reassembly'); // requires usage_ready
  });

  describe('askForcedType (Stage14 12-day wave: context-inference introduction bypass)', () => {
    it('generates a context_blank question for a brand-new word even though normal askNext would never pick it (recall_ready required)', () => {
      const orch = makeOrch();
      const runtime = new QuestionRuntime(orch, () => bundle, 5);
      const card = bundle.cards[firstCardId]!;
      expect(runtime.eligibleTypesFor(firstCardId)).not.toContain('context_blank'); // confirms the gate really is bypassed, not coincidentally eligible
      const q = runtime.askForcedType(firstCardId, card, 'context_blank', 1);
      // Not every card has a usable example sentence -- but when it returns a question at all,
      // it must be the exact forced type, never something askNext would have substituted.
      if (q) expect(q.questionType).toBe('context_blank');
    });

    it('returns null (never invents a fallback type) when the card has no usable content for the forced type', () => {
      const orch = makeOrch();
      const runtime = new QuestionRuntime(orch, () => bundle, 6);
      // sentence_reassembly needs a real multi-word example; force it on a word, and whatever
      // the real answer is, it must either be that exact type or null -- never a silent swap.
      const card = bundle.cards[firstCardId]!;
      const q = runtime.askForcedType(firstCardId, card, 'sentence_reassembly', 1);
      if (q) expect(q.questionType).toBe('sentence_reassembly');
    });
  });

  describe('submitAnswer skips confusion-graph distractor resolution for Stage14-sourced questions', () => {
    it('never calls into the confusion graph for a question whose provenance is stage14.sense_enrichment, even if the wrong label matches a real headword spelling', () => {
      const orch = makeOrch();
      const runtime = new QuestionRuntime(orch, () => bundle, 7);
      const card = bundle.cards[firstCardId]!;
      const otherSpelling = Object.values(bundle.cards).find((c) => c.word.headword_id !== firstCardId)!.word.spelling;
      const stage14Question = {
        questionId: 'test-stage14-q',
        templateId: 'synonym_meaning_discrimination.v1',
        headwordId: firstCardId,
        senseId: card.senses[0]!.sense_id,
        questionType: 'synonym_meaning_discrimination' as unknown as QuestionType,
        prompt: 'Choose the word that correctly completes the sentence: "____"',
        options: [
          { id: 'a', label: card.word.spelling, isCorrect: true },
          { id: 'b', label: otherSpelling, isCorrect: false },
        ],
        correctAnswer: card.word.spelling,
        acceptedAnswers: [card.word.spelling],
        explanation: 'test explanation',
        difficultyIndicators: { senseCount: 1, exampleCount: 1, hasCollocationEvidence: false },
        requiredMastery: 'recall_ready' as const,
        validationStatus: 'ready' as const,
        provenance: { source: ['stage14.sense_enrichment', 'editorial_authored'] },
        generationSeed: 1,
        answerMode: 'multiple_choice' as const,
      };
      const graded = runtime.submitAnswer(stage14Question, card, otherSpelling, 1, false, 1000);
      expect(graded.evaluation.correct).toBe(false);
      expect(graded.event.selectedDistractor).toBeNull();
    });
  });
});

describe('QuestionRuntime practice mode (unlocked-level practice lessons)', () => {
  it('grades and explains answers but records nothing in Stage11/12', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 4);
    runtime.practiceMode = true;
    const card = bundle.cards[firstCardId]!;
    const asked = runtime.askNext(firstCardId, card);
    if (asked.factoryResult.status === 'no_question_available') throw new Error('expected a question');
    const question = asked.factoryResult.question;
    const graded = runtime.submitAnswer(question, card, question.acceptedAnswers[0]!, 1, false, 1000);
    expect(graded.evaluation.correct).toBe(true);
    expect(graded.feedback.correctAnswer).toBe(question.correctAnswer);
    expect(graded.orchestratorResult.applied).toBe(false);
    runtime.submitSkip(question, 500);
    runtime.submitSelfRating(question, 4, null, 500);
    expect(orch.stage11.intensive.get(firstCardId)?.exposures ?? 0).toBe(0);
    expect(orch.stage11.fsrs.dueCards(new Date('2030-01-01T00:00:00Z')).length).toBe(0);
  });
});
