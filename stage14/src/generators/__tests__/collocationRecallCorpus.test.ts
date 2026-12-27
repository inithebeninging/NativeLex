import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Card, DataBundle } from '../../../../stage10/src/types.js';
import { loadAllEnrichment } from '../../enrichmentLoader.js';
import { generateCollocationRecallFromCorpus } from '../collocationRecallCorpus.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUNDLE_PATH = join(__dirname, '..', '..', '..', '..', 'stage10', 'data', 'core220_bundle.json');

function loadBundle(): DataBundle {
  const raw = JSON.parse(readFileSync(BUNDLE_PATH, 'utf-8'));
  return { schema_version: raw.schema_version, phase: raw.phase, word_count: raw.word_count, cards: raw.cards, distractors: raw.distractors, explanations: raw.explanations, beta600_gap_fill_summary: raw.beta600_gap_fill_summary };
}

describe('generateCollocationRecallFromCorpus: high-confidence, safe-POS-pattern corpus fallback', () => {
  it('never uses verb_dobj (the banned pronoun-object noise, e.g. "arrest he") for "arrest"', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'arrest')!;
    const bad = card.usage.collocations.find((c) => c.pattern_type === 'verb_dobj' && c.dependent.toLowerCase() === 'he');
    expect(bad).toBeDefined(); // confirms the noisy raw stat genuinely exists in the bundle
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    for (const sense of word.coreSenses) {
      for (let seed = 1; seed <= 10; seed++) {
        const q = generateCollocationRecallFromCorpus(card.word.headword_id, card.word.spelling, sense, card, seed);
        if (q) expect(q.correctAnswer).not.toBe('he');
      }
    }
  });

  it('is grounded for at least one real sense, carries a real (non-candidate) senseId, typed answer mode, and a first-letter hint', () => {
    const bundle = loadBundle();
    const enrichment = loadAllEnrichment();
    let found = 0;
    for (const word of enrichment.values()) {
      const card = bundle.cards[word.headwordId];
      if (!card) continue;
      for (const sense of word.coreSenses) {
        const q = generateCollocationRecallFromCorpus(word.headwordId, word.spelling, sense, card, 1);
        if (!q) continue;
        found++;
        expect(q.senseId).toBe(sense.senseId);
        expect(q.senseId).not.toBe('candidate');
        expect(q.answerMode).toBe('typed_word');
        expect(q.questionType).toBe('collocation_recall');
        expect(q.prompt).toContain('힌트');
        expect(q.prompt.toLowerCase()).not.toContain(q.correctAnswer.toLowerCase()); // 정답 사전 노출 차단
      }
    }
    expect(found).toBeGreaterThan(0);
  });

  it('returns null (never fabricates) for a sense with no high-confidence, safe-pattern collocation', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'bear')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses[0]!;
    const hasSafeHighConfidence = card.usage.collocations.some(
      (c) => c.confidence === 'high' && ['verb_prep', 'noun_prep', 'verb_particle', 'adj_noun', 'adv_adj'].includes(c.pattern_type)
    );
    if (!hasSafeHighConfidence) {
      const q = generateCollocationRecallFromCorpus(card.word.headword_id, card.word.spelling, sense, card, 1);
      expect(q).toBeNull();
    }
  });
});
