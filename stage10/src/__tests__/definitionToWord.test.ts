import { describe, expect, it } from 'vitest';
import { generateDefinitionToWord } from '../generators/definitionToWord.js';
import type { Card, CardSense, DataBundle } from '../types.js';

function fakeSense(overrides: Partial<CardSense> = {}): CardSense {
  return {
    sense_id: 's1',
    pos: null,
    english_definition: 'a definition',
    korean_gloss: null,
    core_meaning: null,
    advanced_or_peripheral_meaning: null,
    register: [],
    connotation: null,
    nuance: null,
    usage_context: null,
    source: 'test',
    verification_status: 'verified',
    needs_editorial: false,
    ...overrides,
  } as CardSense;
}

function fakeCard(senses: CardSense[], spelling = 'spring'): Card {
  return {
    schema_version: 'stage9-v1',
    word: {
      headword_id: 'h1',
      spelling,
      us_pronunciation_arpabet: null,
      ipa: null,
      stress_pattern: null,
      pronunciation_variants: [],
      pos_list: ['noun'],
      etymology: null,
      inflections_and_derivatives: [],
    },
    senses,
    usage: { examples: [], collocations: [], chunks: [], phrasal_verbs: [], grammar_patterns: [] },
    contrast: { synonyms: [] },
    completeness: {},
  } as unknown as Card;
}

describe('generateDefinitionToWord (Stage10 generic fallback, reachable via cumulative_review)', () => {
  it('real bug: "spring"\'s first-defined sense self-references the headword ("the season of growth; spring; the beginning of spring") -- must skip it and use the next non-leaking sense instead', () => {
    const senses = [
      fakeSense({ sense_id: 's-leak', english_definition: 'the season of growth; spring; the beginning of spring' }),
      fakeSense({ sense_id: 's-clean', english_definition: 'a resilient metal coil' }),
    ];
    const card = fakeCard(senses, 'spring');
    const q = generateDefinitionToWord({} as DataBundle, card, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe('s-clean');
    expect(q!.prompt.toLowerCase()).not.toContain('spring');
  });

  it('returns null (never fabricates) when every sense with a definition leaks the headword or an inflected form', () => {
    const senses = [fakeSense({ sense_id: 's-leak', english_definition: 'relating to spring in some way' })];
    const card = fakeCard(senses, 'spring');
    const q = generateDefinitionToWord({} as DataBundle, card, 1);
    expect(q).toBeNull();
  });

  it('still picks the first sense with a definition when none of them leak (unchanged happy path)', () => {
    const senses = [
      fakeSense({ sense_id: 's-no-def', english_definition: '' }),
      fakeSense({ sense_id: 's-first-clean', english_definition: 'a resilient metal coil' }),
      fakeSense({ sense_id: 's-second-clean', english_definition: 'a season of the year' }),
    ];
    const card = fakeCard(senses, 'spring');
    const q = generateDefinitionToWord({} as DataBundle, card, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe('s-first-clean');
  });
});
