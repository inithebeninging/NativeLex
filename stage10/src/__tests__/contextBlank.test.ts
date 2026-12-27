import { describe, expect, it } from 'vitest';
import { generateContextBlank } from '../generators/contextBlank.js';
import type { Card } from '../types.js';

function fakeCard(overrides: Partial<Card> = {}): Card {
  return {
    schema_version: 'stage9-v1',
    word: {
      headword_id: 'h1',
      spelling: 'address',
      us_pronunciation_arpabet: null,
      ipa: null,
      stress_pattern: null,
      pronunciation_variants: [],
      pos_list: ['noun'],
      etymology: null,
      inflections_and_derivatives: [],
    },
    senses: [],
    usage: {
      examples: [{ rank: 1, source_shard: 's1', sentence_id: 'sent1', text: 'This letter has the wrong address.', distribution_status: 'allowed_with_conditions', selection_method: 'reused_stage7_public' }],
      collocations: [],
      chunks: [],
      phrasal_verbs: [],
      grammar_patterns: [],
    },
    contrast: { synonyms: [] },
    completeness: {},
    ...overrides,
  } as Card;
}

describe('generateContextBlank', () => {
  it('blanks the target word with a plain underscore marker only -- no stray characters flanking it', () => {
    const q = generateContextBlank(fakeCard(), 1);
    expect(q).not.toBeNull();
    expect(q!.prompt).toBe('This letter has the wrong ____.');
    // regression guard: the blank marker must be exactly 4 ASCII underscores, never wrapped in
    // other characters (a prior bug hardcoded Arabic tatweel characters around it: 'ـ____ـ').
    expect(q!.prompt).not.toMatch(/[^\x00-\x7F]/);
  });

  it('the correct answer is the real word found in the sentence, not fabricated', () => {
    const q = generateContextBlank(fakeCard(), 1);
    expect(q!.correctAnswer).toBe('address');
  });
});
