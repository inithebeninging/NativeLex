import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { QuestionRuntime } from '../engine/questionRuntime.js';
import { SessionOrchestrator } from '../../../stage12/src/sessionOrchestrator.js';
import { buildOrchestratorConfig, buildAdaptiveWeightConfig, buildReviewQueueConfig } from '../../../stage12/src/stage11ConfigLoader.js';
import { FixedClock } from '../../../stage12/src/types.js';
import type { DataBundle, Card } from '../../../stage10/src/types.js';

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
    dailyLessonGoal: 2, learnerUtcOffsetMinutes: 0, selectionWindow: 5,
    typeSelection: { consecutiveSameTypeCap: 1 },
  });
}

function makeEmptyCard(headwordId: string): Card {
  return {
    schema_version: '1', word: { headword_id: headwordId, spelling: 'zzz', us_pronunciation_arpabet: null, ipa: null, stress_pattern: null, pronunciation_variants: [], pos_list: [], etymology: null, inflections_and_derivatives: [] },
    senses: [], usage: { examples: [], collocations: [], chunks: [], phrasal_verbs: [], grammar_patterns: [] },
    contrast: { synonyms: [], antonyms: [], spelling_confusables: [], pronunciation_confusables: [], comparison_explanation_ids: [], context_distinctions: [], validated_distractors: [] },
    completeness: {},
  };
}

describe('QuestionRuntime.canGenerateAnyQuestion (hotfix: missing new-word introduction)', () => {
  it('a real, content-rich Pilot50 word CAN generate a question', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 1);
    const card = bundle.cards[firstCardId]!;
    expect(runtime.canGenerateAnyQuestion(firstCardId, card)).toBe(true);
  });

  it('a card with no senses, no pronunciation, no examples CANNOT generate any question', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 1);
    const emptyCard = makeEmptyCard('empty-word');
    expect(runtime.canGenerateAnyQuestion('empty-word', emptyCard)).toBe(false);
  });

  it('is a true dry run -- repeated calls never pollute QuestionHistory, so the next real askNext is still a fresh "generated" (not a fallback_repeat)', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 1);
    const card = bundle.cards[firstCardId]!;
    runtime.canGenerateAnyQuestion(firstCardId, card);
    runtime.canGenerateAnyQuestion(firstCardId, card);
    runtime.canGenerateAnyQuestion(firstCardId, card);
    const asked = runtime.askNext(firstCardId, card);
    expect(asked.factoryResult.status).toBe('generated');
  });
});

describe('QuestionRuntime.submitSkip (feature: skip without revealing the meaning)', () => {
  it('records a skipped result, not correct/incorrect, and still forwards to Stage11/12', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 1);
    const card = bundle.cards[firstCardId]!;
    const asked = runtime.askNext(firstCardId, card);
    if (asked.factoryResult.status === 'no_question_available') throw new Error('expected a question');
    const graded = runtime.submitSkip(asked.factoryResult.question, 500);
    expect(graded.event.result).toBe('skipped');
    expect(graded.evaluation.correct).toBe(false);
    expect(graded.orchestratorResult.applied).toBe(true);
  });

  it('a skip is tracked separately from an incorrect answer in Stage12 extended mastery (skippedCount)', () => {
    const orch = makeOrch();
    const runtime = new QuestionRuntime(orch, () => bundle, 1);
    const card = bundle.cards[firstCardId]!;
    const asked = runtime.askNext(firstCardId, card);
    if (asked.factoryResult.status === 'no_question_available') throw new Error('expected a question');
    const question = asked.factoryResult.question;
    runtime.submitSkip(question, 500);
    const abilities = orch.stage11.abilitiesForType(question.questionType);
    expect(abilities.length).toBeGreaterThan(0);
    for (const ability of abilities) {
      expect(orch.extendedMastery.get(`${firstCardId}::${ability}`)?.skippedCount).toBe(1);
    }
  });
});
