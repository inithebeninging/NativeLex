import { describe, expect, it } from 'vitest';
import { missingSignalQuestionTypes } from '../graduationPriority.js';
import { startGraduation } from '../graduation.js';
import type { MasterySignalConfig } from '../types.js';

const config: MasterySignalConfig = {
  deepeningTypes: new Set(['context_blank', 'context_meaning_choice', 'synonym_meaning_discrimination']),
  directRetrievalTypes: new Set(['definition_to_word', 'chunk_blank']),
  simpleTypes: new Set(['word_to_definition']),
  delayedRecallCheckpointDays: [3, 7],
  requiredDeepeningTypeCount: 2,
};

describe('missingSignalQuestionTypes', () => {
  it('a fresh word-sense needs both deepening types and a direct-retrieval type', () => {
    const types = missingSignalQuestionTypes(startGraduation('w1'), config);
    expect(types).toEqual(expect.arrayContaining(['context_blank', 'context_meaning_choice', 'synonym_meaning_discrimination', 'definition_to_word', 'chunk_blank']));
  });

  it('once direct retrieval is satisfied, only the missing deepening types remain', () => {
    const state = { ...startGraduation('w1'), directRetrievalSuccess: true, deepeningTypesSucceeded: ['context_blank'] };
    const types = missingSignalQuestionTypes(state, config);
    expect(types).toEqual(['context_meaning_choice', 'synonym_meaning_discrimination']);
  });

  it('once both deepening types and direct retrieval are satisfied, nothing is missing', () => {
    const state = { ...startGraduation('w1'), directRetrievalSuccess: true, deepeningTypesSucceeded: ['context_blank', 'synonym_meaning_discrimination'] };
    expect(missingSignalQuestionTypes(state, config)).toEqual([]);
  });
});
