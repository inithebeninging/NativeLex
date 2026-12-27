import { describe, expect, it } from 'vitest';
import { excludeHomophoneCollisions, safeCandidates } from '../distractorSelector.js';
import type { Card, DataBundle } from '../types.js';

function makeCard(overrides: Partial<Card>): Card {
  return {
    schema_version: 'v1',
    word: {
      headword_id: 'target',
      spelling: 'bear',
      us_pronunciation_arpabet: ['B', 'EH1', 'R'],
      ipa: null,
      stress_pattern: '1',
      pronunciation_variants: [],
      pos_list: ['noun', 'verb'],
      etymology: null,
      inflections_and_derivatives: [],
    },
    senses: [],
    usage: { examples: [], collocations: [], chunks: [], phrasal_verbs: [], grammar_patterns: [] },
    contrast: {
      synonyms: [], antonyms: [], spelling_confusables: [], pronunciation_confusables: [],
      comparison_explanation_ids: [], context_distinctions: [], validated_distractors: [],
    },
    completeness: {},
    ...overrides,
  };
}

describe('safeCandidates', () => {
  it('excludes a candidate entirely if ANY row for it is ambiguous_answer, even if another row looks safe', () => {
    const bundle: DataBundle = {
      schema_version: 'v1',
      phase: 'pilot_50',
      word_count: 1,
      cards: {},
      explanations: {},
      beta600_gap_fill_summary: null,
      distractors: {
        target: [
          { candidate: 'bare', kind: 'spelling', status: 'distractor_candidate', pos_match: 1 },
          { candidate: 'bare', kind: 'semantic', status: 'ambiguous_answer', pos_match: 1 },
          { candidate: 'coin', kind: 'spelling', status: 'distractor_candidate', pos_match: 1 },
        ],
      },
    };
    const result = safeCandidates(bundle, 'target', 'any_safe');
    const candidates = result.map((r) => r.candidate);
    expect(candidates).not.toContain('bare');
    expect(candidates).toContain('coin');
  });

  it('never returns rejected_distractor rows', () => {
    const bundle: DataBundle = {
      schema_version: 'v1', phase: 'pilot_50', word_count: 1, cards: {}, explanations: {},
      beta600_gap_fill_summary: null,
      distractors: { target: [{ candidate: 'x', kind: 'grammar', status: 'rejected_distractor', pos_match: 0 }] },
    };
    expect(safeCandidates(bundle, 'target', 'any_safe')).toHaveLength(0);
  });
});

describe('excludeHomophoneCollisions', () => {
  it('removes a spelling that is marked as an identical pronunciation to the target', () => {
    const card = makeCard({
      contrast: {
        synonyms: [], antonyms: [], comparison_explanation_ids: [], context_distinctions: [], validated_distractors: [],
        spelling_confusables: [],
        pronunciation_confusables: [{ headword_id: 'h2', spelling: 'bare', relation: 'identical' }],
      },
    });
    const out = excludeHomophoneCollisions(card, ['bare', 'coin']);
    expect(out).toEqual(['coin']);
  });
});
