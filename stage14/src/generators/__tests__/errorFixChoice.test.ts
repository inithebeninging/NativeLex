import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Card, DataBundle } from '../../../../stage10/src/types.js';
import { loadAllEnrichment } from '../../enrichmentLoader.js';
import { generateErrorFixChoice } from '../errorFixChoice.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUNDLE_PATH = join(__dirname, '..', '..', '..', '..', 'stage10', 'data', 'core220_bundle.json');

function loadBundle(): DataBundle {
  const raw = JSON.parse(readFileSync(BUNDLE_PATH, 'utf-8'));
  return { schema_version: raw.schema_version, phase: raw.phase, word_count: raw.word_count, cards: raw.cards, distractors: raw.distractors, explanations: raw.explanations, beta600_gap_fill_summary: raw.beta600_gap_fill_summary };
}

describe('generateErrorFixChoice: pick the natural full sentence, one word swapped', () => {
  it('"lead" offers the real corpus sentence vs. the same sentence with "to" swapped to "for"', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'lead')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses.find((s) => (s.collocationDiscriminations ?? []).length > 0)!;
    const q = generateErrorFixChoice(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe(sense.senseId);
    expect(q!.senseId).not.toBe('candidate');
    expect(q!.answerMode).toBe('multiple_choice');
    expect(q!.options).toHaveLength(2);

    const correct = q!.options!.find((o) => o.isCorrect)!;
    const wrong = q!.options!.find((o) => !o.isCorrect)!;
    expect(correct.label).toBe(q!.correctAnswer);
    expect(correct.label.toLowerCase()).toContain('lead to');
    expect(wrong.label.toLowerCase()).toContain('lead for');
    // Every other word in the sentence must be untouched -- only the differing token swapped.
    expect(wrong.label.replace(/for/i, 'to')).toBe(correct.label);
  });

  it('returns null (never fabricates) for a sense with no authored collocationDiscriminations', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'affect')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses[0]!;
    const q = generateErrorFixChoice(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).toBeNull();
  });

  it('is grounded for every real authored collocationDiscrimination sense (8 at time of writing), each a real senseId with exactly 2 full-sentence options', () => {
    const bundle = loadBundle();
    const enrichment = loadAllEnrichment();
    let found = 0;
    for (const word of enrichment.values()) {
      const card = bundle.cards[word.headwordId];
      if (!card) continue;
      for (const sense of word.coreSenses) {
        if ((sense.collocationDiscriminations ?? []).length === 0) continue;
        const q = generateErrorFixChoice(word.headwordId, word.spelling, sense, card, 1);
        expect(q, `${word.spelling} should ground an error_fix_choice question`).not.toBeNull();
        expect(q!.senseId).toBe(sense.senseId);
        expect(q!.senseId).not.toBe('candidate');
        expect(q!.options).toHaveLength(2);
        expect(q!.options!.filter((o) => o.isCorrect)).toHaveLength(1);
        found++;
      }
    }
    expect(found).toBeGreaterThanOrEqual(8);
  });
});
