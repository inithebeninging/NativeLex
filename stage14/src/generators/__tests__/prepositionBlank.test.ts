import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Card, DataBundle } from '../../../../stage10/src/types.js';
import { loadAllEnrichment } from '../../enrichmentLoader.js';
import { generatePrepositionBlank } from '../prepositionBlank.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUNDLE_PATH = join(__dirname, '..', '..', '..', '..', 'stage10', 'data', 'core220_bundle.json');

function loadBundle(): DataBundle {
  const raw = JSON.parse(readFileSync(BUNDLE_PATH, 'utf-8'));
  return { schema_version: raw.schema_version, phase: raw.phase, word_count: raw.word_count, cards: raw.cards, distractors: raw.distractors, explanations: raw.explanations, beta600_gap_fill_summary: raw.beta600_gap_fill_summary };
}

describe('generatePrepositionBlank: blanks only the preposition in a real, verified collocation', () => {
  it('"lead" blanks "to" in a real corpus sentence, offering 4 single-answer-safe options', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'lead')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses.find((s) => (s.collocationDiscriminations ?? []).length > 0)!;
    const q = generatePrepositionBlank(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe(sense.senseId);
    expect(q!.senseId).not.toBe('candidate');
    expect(q!.answerMode).toBe('multiple_choice');
    expect(q!.correctAnswer).toBe('to');
    expect(q!.options).toHaveLength(4);
    expect(q!.options!.filter((o) => o.isCorrect)).toHaveLength(1);
    expect(q!.options!.find((o) => o.isCorrect)!.label).toBe('to');
    expect(q!.options!.map((o) => o.label)).toContain('for'); // the authored wrong preposition
    expect(q!.prompt).toContain('____');
    expect(q!.prompt.toLowerCase()).not.toContain('lead to'); // the full correct phrase must not leak
  });

  it('returns null for a sense whose collocationDiscriminations differ by a non-preposition word', () => {
    // Every real authored entry today happens to be preposition-based; this guards the scoping
    // rule itself (isPreposition gate) rather than asserting on content that may not exist yet.
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'affect')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses[0]!;
    expect(sense.collocationDiscriminations ?? []).toHaveLength(0);
    const q = generatePrepositionBlank(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).toBeNull();
  });

  it('is grounded for every real authored preposition-discrimination sense (8 at time of writing), each a real senseId with exactly 4 options', () => {
    const bundle = loadBundle();
    const enrichment = loadAllEnrichment();
    let found = 0;
    for (const word of enrichment.values()) {
      const card = bundle.cards[word.headwordId];
      if (!card) continue;
      for (const sense of word.coreSenses) {
        if ((sense.collocationDiscriminations ?? []).length === 0) continue;
        const q = generatePrepositionBlank(word.headwordId, word.spelling, sense, card, 1);
        expect(q, `${word.spelling} should ground a preposition_blank question`).not.toBeNull();
        expect(q!.senseId).toBe(sense.senseId);
        expect(q!.senseId).not.toBe('candidate');
        expect(q!.options).toHaveLength(4);
        found++;
      }
    }
    expect(found).toBeGreaterThanOrEqual(8);
  });
});
