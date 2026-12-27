import { describe, expect, it } from 'vitest';
import { evaluateAnswer } from '../answerEvaluator.js';
import type { GeneratedQuestion } from '../types.js';

function baseQuestion(overrides: Partial<GeneratedQuestion>): GeneratedQuestion {
  return {
    questionId: 'q1',
    templateId: 't1',
    headwordId: 'h1',
    senseId: 'candidate',
    questionType: 'definition_to_word',
    prompt: 'p',
    correctAnswer: 'complement',
    acceptedAnswers: ['complement'],
    difficultyIndicators: { senseCount: 1, exampleCount: 1, hasCollocationEvidence: false },
    requiredMastery: 'unseen',
    validationStatus: 'ready',
    provenance: { source: [] },
    generationSeed: 1,
    answerMode: 'typed_word',
    ...overrides,
  };
}

describe('evaluateAnswer', () => {
  it('accepts case-insensitive typed answers', () => {
    const q = baseQuestion({});
    expect(evaluateAnswer(q, 'COMPLEMENT').correct).toBe(true);
  });

  it('does NOT forgive a genuine spelling confusion (complement vs compliment)', () => {
    const q = baseQuestion({});
    const r = evaluateAnswer(q, 'compliment');
    expect(r.correct).toBe(false);
  });

  it('tolerates a single-character typo for non-strict typed answers', () => {
    const q = baseQuestion({ questionType: 'context_blank', acceptedAnswers: ['mitigate'], correctAnswer: 'mitigate' });
    const r = evaluateAnswer(q, 'mitigat');
    expect(r.correct).toBe(true);
    expect(r.typoOnly).toBe(true);
  });

  it('MCQ requires exact label match after whitespace trim', () => {
    const q = baseQuestion({
      answerMode: 'multiple_choice',
      options: [
        { id: 'a', label: 'bear', isCorrect: true },
        { id: 'b', label: 'bare', isCorrect: false },
      ],
      correctAnswer: 'bear',
      acceptedAnswers: ['bear'],
    });
    expect(evaluateAnswer(q, '  bear  ').correct).toBe(true);
    expect(evaluateAnswer(q, 'bare').correct).toBe(false);
  });

  it('self_assessment mode never auto-grades correct', () => {
    const q = baseQuestion({ answerMode: 'self_assessment' });
    expect(evaluateAnswer(q, 'complement').correct).toBe(false);
  });

  it('reassembly ignores punctuation and case differences', () => {
    const q = baseQuestion({
      answerMode: 'reassembly',
      correctAnswer: 'This is a test.',
      acceptedAnswers: ['This is a test.'],
    });
    expect(evaluateAnswer(q, 'this is a test').correct).toBe(true);
  });
});
