import { describe, expect, it } from 'vitest';
import { generateSenseContextBlank } from '../senseContextBlank.js';
import { loadAllEnrichment } from '../../enrichmentLoader.js';

describe('generateSenseContextBlank: sense-matched, real senseId carried (no "candidate")', () => {
  it('blanks the target word inside a REAL example authored for this specific sense', () => {
    const enrichment = loadAllEnrichment();
    const address = [...enrichment.values()].find((w) => w.spelling === 'address')!;
    const sense = address.coreSenses.find((s) => s.contextExamples.length > 0)!;
    const q = generateSenseContextBlank(address.headwordId, address.spelling, sense, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe(sense.senseId); // the REAL sense, never 'candidate'
    expect(q!.senseId).not.toBe('candidate');
    expect(q!.questionType).toBe('context_blank');
    expect(q!.answerMode).toBe('typed_word');
    expect(q!.prompt).toContain('____');
    expect(q!.prompt).not.toMatch(/[^\x00-\x7F]/); // plain ASCII blank, no stray characters
  });

  it('returns null (never fabricates) when none of the sense\'s own examples contain the word', () => {
    const enrichment = loadAllEnrichment();
    const address = [...enrichment.values()].find((w) => w.spelling === 'address')!;
    const sense = address.coreSenses[0]!;
    const noExamplesSense = { ...sense, contextExamples: [] };
    expect(generateSenseContextBlank(address.headwordId, address.spelling, noExamplesSense, 1)).toBeNull();
  });

  it('works across multiple real enriched words, not a single lucky fixture', () => {
    const enrichment = loadAllEnrichment();
    let found = 0;
    for (const word of enrichment.values()) {
      for (const sense of word.coreSenses) {
        const q = generateSenseContextBlank(word.headwordId, word.spelling, sense, 1);
        if (q) {
          found++;
          expect(q.senseId).toBe(sense.senseId);
          break;
        }
      }
      if (found >= 5) break;
    }
    expect(found).toBeGreaterThanOrEqual(5);
  });
});
