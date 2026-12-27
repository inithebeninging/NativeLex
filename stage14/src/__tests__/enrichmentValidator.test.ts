import { describe, expect, it } from 'vitest';
import { loadAllEnrichment } from '../enrichmentLoader.js';
import { loadPilot50Bundle } from '../pilot50Bundle.js';
import { validateEnrichment } from '../enrichmentValidator.js';
import type { WordEnrichment } from '../types.js';

describe('enrichment validator against the real authored pilot batch', () => {
  it('the real authored 5-word batch has zero validation issues', () => {
    const enrichment = loadAllEnrichment();
    const bundle = loadPilot50Bundle();
    const issues = validateEnrichment(enrichment, bundle);
    expect(issues).toEqual([]);
  });

  it('loaded at least the original 5 pilot words (expansion batches add more, never remove these)', () => {
    const enrichment = loadAllEnrichment();
    const spellings = new Set(Array.from(enrichment.values()).map((w) => w.spelling));
    for (const original of ['albeit', 'arrest', 'building', 'compliment', 'hesitant']) {
      expect(spellings.has(original)).toBe(true);
    }
    expect(enrichment.size).toBeGreaterThanOrEqual(5);
  });
});

describe('enrichment validator catches real problems (not just a rubber stamp)', () => {
  function baseWord(overrides: Partial<WordEnrichment> = {}): WordEnrichment {
    const bundle = loadPilot50Bundle();
    const card = bundle.cards[Object.keys(bundle.cards)[0]!]!;
    return {
      headwordId: card.word.headword_id,
      spelling: card.word.spelling,
      totalSensesInSource: card.senses.length,
      coreSenses: [],
      excludedSenseRationale: 'A sufficiently long rationale explaining why senses were excluded.',
      enrichedAtUtc: '2026-01-01T00:00:00Z',
      confidence: 'editorial_authored',
      ...overrides,
    };
  }

  it('flags a sourceDefinition that has drifted from the real bundle', () => {
    const bundle = loadPilot50Bundle();
    const card = bundle.cards[Object.keys(bundle.cards)[0]!]!;
    const realSense = card.senses[0]!;
    const word = baseWord({
      coreSenses: [{
        senseId: realSense.sense_id, pos: realSense.pos, sourceDefinition: 'THIS DOES NOT MATCH THE REAL DEFINITION',
        coreGlossShort: 'a short gloss here that is long enough', register: ['neutral'],
        connotation: 'a long enough connotation description for the validator to accept',
        tone: 'a long enough tone description for the validator to accept',
        nuance: 'a long enough nuance description for the validator to accept as real content',
        naturalCollocations: [{ phrase: 'x', source: 'editorial' }],
        contextExamples: [{ text: 'An example.', note: 'a long enough note explaining why this example was chosen', source: 'editorial' }],
        synonymDiscriminations: [],
        groundingNotes: 'a long enough grounding note for the validator to accept as real',
      }],
    });
    const issues = validateEnrichment(new Map([[word.headwordId, word]]), bundle);
    expect(issues.some((i) => i.issue.includes('drifted'))).toBe(true);
  });

  it('flags a too-short/formulaic field (e.g. a one-word nuance)', () => {
    const bundle = loadPilot50Bundle();
    const card = bundle.cards[Object.keys(bundle.cards)[0]!]!;
    const realSense = card.senses[0]!;
    const word = baseWord({
      coreSenses: [{
        senseId: realSense.sense_id, pos: realSense.pos, sourceDefinition: realSense.english_definition,
        coreGlossShort: 'a short gloss here that is long enough', register: ['neutral'],
        connotation: 'a long enough connotation description for the validator to accept',
        tone: 'a long enough tone description for the validator to accept',
        nuance: 'short', // deliberately too short / formulaic
        naturalCollocations: [{ phrase: 'x', source: 'editorial' }],
        contextExamples: [{ text: 'An example.', note: 'a long enough note explaining why this example was chosen', source: 'editorial' }],
        synonymDiscriminations: [],
        groundingNotes: 'a long enough grounding note for the validator to accept as real',
      }],
    });
    const issues = validateEnrichment(new Map([[word.headwordId, word]]), bundle);
    expect(issues.some((i) => i.issue.includes('nuance'))).toBe(true);
  });

  it('flags duplicated (copy-pasted) nuance text across two senses of the same word', () => {
    const bundle = loadPilot50Bundle();
    const card = bundle.cards[Object.keys(bundle.cards)[0]!]!;
    if (card.senses.length < 2) throw new Error('test fixture needs a word with >=2 senses');
    const identicalNuance = 'This exact same sentence is reused for both senses, which is formulaic filling.';
    const makeSense = (idx: number) => ({
      senseId: card.senses[idx]!.sense_id, pos: card.senses[idx]!.pos, sourceDefinition: card.senses[idx]!.english_definition,
      coreGlossShort: 'a short gloss here that is long enough', register: ['neutral' as const],
      connotation: 'a long enough connotation description for the validator to accept',
      tone: 'a long enough tone description for the validator to accept',
      nuance: identicalNuance,
      naturalCollocations: [{ phrase: 'x', source: 'editorial' as const }],
      contextExamples: [{ text: 'An example.', note: 'a long enough note explaining why this example was chosen', source: 'editorial' as const }],
      synonymDiscriminations: [],
      groundingNotes: 'a long enough grounding note for the validator to accept as real',
    });
    const word = baseWord({ coreSenses: [makeSense(0), makeSense(1)] });
    const issues = validateEnrichment(new Map([[word.headwordId, word]]), bundle);
    expect(issues.some((i) => i.issue.includes('IDENTICAL'))).toBe(true);
  });

  it('flags a headwordId that does not exist in the real bundle at all', () => {
    const word = baseWord({ headwordId: 'totally-fake-id-not-in-bundle' });
    const bundle = loadPilot50Bundle();
    const issues = validateEnrichment(new Map([[word.headwordId, word]]), bundle);
    expect(issues.some((i) => i.issue.includes('not found'))).toBe(true);
  });

  function senseWithDiscrimination(card: ReturnType<typeof loadPilot50Bundle>['cards'][string], additionalDistractors?: string[]) {
    const realSense = card.senses[0]!;
    return {
      senseId: realSense.sense_id, pos: realSense.pos, sourceDefinition: realSense.english_definition,
      coreGlossShort: 'a short gloss here that is long enough', register: ['neutral' as const],
      connotation: 'a long enough connotation description for the validator to accept',
      tone: 'a long enough tone description for the validator to accept',
      nuance: 'a long enough nuance description for the validator to accept as real content',
      naturalCollocations: [{ phrase: 'x', source: 'editorial' as const }],
      contextExamples: [{ text: 'An example.', note: 'a long enough note explaining why this example was chosen', source: 'editorial' as const }],
      synonymDiscriminations: [{
        otherSpelling: 'wrongword', otherHeadwordId: null, sharedMeaning: 'a long enough shared-meaning description here',
        distinction: 'a long enough distinction description for the validator to accept as real content',
        exampleContrast: { target: 'Target sentence.', other: 'Other sentence.' },
        answerSafety: { basis: 'semantic_incompatibility' as const, isSingleAnswerSafe: true, rationale: 'a long enough rationale for why this is a hard checkable fact' },
        blankFillTest: { sentence: 'The ____ was clear.', correctSpelling: card.word.spelling },
        ...(additionalDistractors !== undefined ? { additionalDistractors } : {}),
      }],
      groundingNotes: 'a long enough grounding note for the validator to accept as real',
    };
  }

  it('flags a discrimination with no additionalDistractors (would only produce a bare 2-option MCQ)', () => {
    const bundle = loadPilot50Bundle();
    const card = bundle.cards[Object.keys(bundle.cards)[0]!]!;
    const word = baseWord({ coreSenses: [senseWithDiscrimination(card)] });
    const issues = validateEnrichment(new Map([[word.headwordId, word]]), bundle);
    expect(issues.some((i) => i.issue.includes('additionalDistractors must have 1-2 entries'))).toBe(true);
  });

  it('flags a discrimination whose additionalDistractors duplicates the target/other word', () => {
    const bundle = loadPilot50Bundle();
    const card = bundle.cards[Object.keys(bundle.cards)[0]!]!;
    const word = baseWord({ coreSenses: [senseWithDiscrimination(card, [card.word.spelling, 'safeword'])] });
    const issues = validateEnrichment(new Map([[word.headwordId, word]]), bundle);
    expect(issues.some((i) => i.issue.includes('duplicates the target/other word'))).toBe(true);
  });

  it('flags a discrimination whose additionalDistractors has internal duplicates', () => {
    const bundle = loadPilot50Bundle();
    const card = bundle.cards[Object.keys(bundle.cards)[0]!]!;
    const word = baseWord({ coreSenses: [senseWithDiscrimination(card, ['sameword', 'sameword'])] });
    const issues = validateEnrichment(new Map([[word.headwordId, word]]), bundle);
    expect(issues.some((i) => i.issue.includes('duplicate entries'))).toBe(true);
  });

  it('accepts a discrimination with exactly 2 valid additionalDistractors', () => {
    const bundle = loadPilot50Bundle();
    const card = bundle.cards[Object.keys(bundle.cards)[0]!]!;
    const word = baseWord({ coreSenses: [senseWithDiscrimination(card, ['safewordone', 'safewordtwo'])] });
    const issues = validateEnrichment(new Map([[word.headwordId, word]]), bundle);
    expect(issues.filter((i) => i.issue.includes('additionalDistractors'))).toEqual([]);
  });
});
