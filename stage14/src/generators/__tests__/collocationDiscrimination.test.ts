import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Card, DataBundle } from '../../../../stage10/src/types.js';
import { loadAllEnrichment } from '../../enrichmentLoader.js';
import { generateCollocationDiscrimination } from '../collocationDiscrimination.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUNDLE_PATH = join(__dirname, '..', '..', '..', '..', 'stage10', 'data', 'core220_bundle.json');

function loadBundle(): DataBundle {
  const raw = JSON.parse(readFileSync(BUNDLE_PATH, 'utf-8'));
  return { schema_version: raw.schema_version, phase: raw.phase, word_count: raw.word_count, cards: raw.cards, distractors: raw.distractors, explanations: raw.explanations, beta600_gap_fill_summary: raw.beta600_gap_fill_summary };
}

describe('generateCollocationDiscrimination: real preposition-selection discrimination, grounded in a real corpus sentence', () => {
  it('"lead" discriminates "lead to" (correct) from "lead for" (ungrammatical), blanking the real corpus sentence', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'lead')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses.find((s) => (s.collocationDiscriminations ?? []).length > 0)!;
    expect(sense).toBeDefined();
    const q = generateCollocationDiscrimination(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe(sense.senseId);
    expect(q!.senseId).not.toBe('candidate');
    expect(q!.answerMode).toBe('multiple_choice');
    expect(q!.correctAnswer).toBe('lead to');
    expect(q!.options).toHaveLength(2);
    expect(q!.options!.map((o) => o.label).sort()).toEqual(['lead for', 'lead to']);
    expect(q!.options!.find((o) => o.label === 'lead to')!.isCorrect).toBe(true);
    expect(q!.options!.find((o) => o.label === 'lead for')!.isCorrect).toBe(false);
    expect(q!.prompt).toContain('____');
    expect(q!.prompt.toLowerCase()).not.toContain('lead to'); // 정답 사전 노출 차단 -- the correct phrase itself must not leak into the blanked prompt
  });

  it('returns null (never fabricates) for a sense with no authored collocationDiscriminations', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'affect')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses[0]!;
    expect(sense.collocationDiscriminations ?? []).toHaveLength(0);
    const q = generateCollocationDiscrimination(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).toBeNull();
  });

  it('is grounded for all 8 real authored preposition-discrimination senses, each carrying a real (non-candidate) senseId and exactly 2 options', () => {
    const bundle = loadBundle();
    const enrichment = loadAllEnrichment();
    let found = 0;
    for (const word of enrichment.values()) {
      const card = bundle.cards[word.headwordId];
      if (!card) continue;
      for (const sense of word.coreSenses) {
        if ((sense.collocationDiscriminations ?? []).length === 0) continue;
        const q = generateCollocationDiscrimination(word.headwordId, word.spelling, sense, card, 1);
        expect(q, `${word.spelling} should ground a real corpus sentence for its authored collocationDiscrimination`).not.toBeNull();
        expect(q!.senseId).toBe(sense.senseId);
        expect(q!.senseId).not.toBe('candidate');
        expect(q!.options).toHaveLength(2);
        found++;
      }
    }
    expect(found).toBeGreaterThanOrEqual(8); // real measured count at time of writing -- lead, except, proceed, reluctant, resistant, unwilling, arrest, discrepancy
  });
});
