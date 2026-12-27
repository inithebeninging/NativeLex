import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Card, DataBundle } from '../../../../stage10/src/types.js';
import { loadAllEnrichment } from '../../enrichmentLoader.js';
import { generateSenseCollocationRecall } from '../senseCollocationRecall.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUNDLE_PATH = join(__dirname, '..', '..', '..', '..', 'stage10', 'data', 'core220_bundle.json');

function loadBundle(): DataBundle {
  const raw = JSON.parse(readFileSync(BUNDLE_PATH, 'utf-8'));
  return { schema_version: raw.schema_version, phase: raw.phase, word_count: raw.word_count, cards: raw.cards, distractors: raw.distractors, explanations: raw.explanations, beta600_gap_fill_summary: raw.beta600_gap_fill_summary };
}

describe('generateSenseCollocationRecall: real-sense-linked, phrase-verified production', () => {
  it('"bear" grounds on "can\'t bear" (a real editorial collocation verbatim-present in a real corpus example), blanking only the headword', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'bear')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses.find((s) => s.naturalCollocations.some((nc) => nc.phrase === "can't bear"))!;
    const q = generateSenseCollocationRecall(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe(sense.senseId); // REAL senseId, never 'candidate'
    expect(q!.senseId).not.toBe('candidate');
    expect(q!.answerMode).toBe('typed_word');
    expect(q!.options).toBeUndefined();
    expect(q!.correctAnswer).toBe('bear');
    expect(q!.prompt.toLowerCase()).not.toContain('bear'); // 정답 사전 노출 차단
    expect(q!.explanation).toContain("can't bear");
  });

  it('never grounds on a bare, uncurated raw auto-collocation (e.g. "bear in" without "mind") -- only a real, editorially-reviewed, verbatim-matched phrase counts', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'bear')!;
    // The raw corpus stats include (bear, in, verb_prep) with no "mind" required -- confirm this
    // generator's sense.naturalCollocations-only design does not accept that bare fragment.
    const rawBareIn = card.usage.collocations.find((c) => c.dependent === 'in' && c.pattern_type === 'verb_prep');
    expect(rawBareIn).toBeDefined(); // the noisy raw stat genuinely exists in the bundle
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    for (const sense of word.coreSenses) {
      for (const nc of sense.naturalCollocations) {
        expect(nc.phrase).not.toBe('bear in'); // never authored as a bare fragment
      }
    }
  });

  it('"bear in mind" was removed from the endure/tolerate sense -- it is an independent idiom meaning "remember/keep in consideration", not "put up with something unpleasant", and must never be generated from the wrong sense', () => {
    const enrichment = loadAllEnrichment();
    const word = [...enrichment.values()].find((w) => w.spelling === 'bear')!;
    for (const sense of word.coreSenses) {
      for (const nc of sense.naturalCollocations) {
        expect(nc.phrase).not.toBe('bear in mind');
      }
    }
  });

  it('returns null (never fabricates) for a sense whose naturalCollocations never appear verbatim in any real corpus example', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'affect')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses[0]!;
    // 'affect your mood' / 'directly affect' / 'affect the outcome' are editorially authored and
    // real dictionary-sound phrases, but none is verbatim in affect's actual 10 corpus examples.
    const q = generateSenseCollocationRecall(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).toBeNull();
  });

  it('is grounded for multiple real Pilot50 senses, never a single lucky fixture, and every grounded question carries a real (non-candidate) senseId', () => {
    const bundle = loadBundle();
    const enrichment = loadAllEnrichment();
    let found = 0;
    for (const word of enrichment.values()) {
      const card = bundle.cards[word.headwordId];
      if (!card) continue;
      for (const sense of word.coreSenses) {
        const q = generateSenseCollocationRecall(word.headwordId, word.spelling, sense, card, 1);
        if (q) {
          found++;
          expect(q.senseId).toBe(sense.senseId);
          expect(q.senseId).not.toBe('candidate');
          expect(q.answerMode).toBe('typed_word');
        }
      }
    }
    expect(found).toBeGreaterThanOrEqual(17); // real measured coverage: 20/56 strict + 2 non-head-inflection-tolerant at time of writing
  });

  it('"ambiguous sentence" grounds on the real corpus plural "ambiguous sentences" -- the non-headword word in the phrase must tolerate its own natural inflected surface form, not just the headword', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'ambiguous')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses.find((s) => s.naturalCollocations.some((nc) => nc.phrase === 'ambiguous sentence'))!;
    const q = generateSenseCollocationRecall(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe(sense.senseId);
    expect(q!.correctAnswer).toBe('ambiguous');
    expect(q!.prompt).toContain('sentences'); // the real corpus text's plural form, never rewritten
  });

  it('"remain stationary" grounds on the real corpus past tense "remained stationary"', () => {
    const bundle = loadBundle();
    const card: Card = Object.values(bundle.cards).find((c) => c.word.spelling === 'stationary')!;
    const enrichment = loadAllEnrichment();
    const word = enrichment.get(card.word.headword_id)!;
    const sense = word.coreSenses.find((s) => s.naturalCollocations.some((nc) => nc.phrase === 'remain stationary'))!;
    const q = generateSenseCollocationRecall(card.word.headword_id, card.word.spelling, sense, card, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe(sense.senseId);
    expect(q!.correctAnswer).toBe('stationary');
    expect(q!.prompt).toContain('remained'); // the real corpus text's past-tense form, never rewritten
  });
});
