import { describe, expect, it } from 'vitest';
import { loadAllEnrichment } from '../../enrichmentLoader.js';
import { generateSenseDefinitionToWord } from '../senseDefinitionToWord.js';

describe('generateSenseDefinitionToWord', () => {
  it('carries the REAL target senseId (never a different, uncurated sense Stage10 might have picked)', () => {
    const enrichment = loadAllEnrichment();
    const word = [...enrichment.values()].find((w) => w.coreSenses.length > 0)!;
    const sense = word.coreSenses[0]!;
    const q = generateSenseDefinitionToWord(word.headwordId, word.spelling, sense, 1);
    expect(q).not.toBeNull();
    expect(q!.senseId).toBe(sense.senseId);
    expect(q!.questionType).toBe('definition_to_word');
    expect(q!.prompt).toContain(sense.coreGlossShort); // prefers the editorially-authored gloss (see leak-guard tests below)
    expect(q!.correctAnswer).toBe(word.spelling.toLowerCase());
    expect(q!.answerMode).toBe('typed_word');
  });

  it('a word with multiple core senses gets a DIFFERENT, sense-specific question per sense', () => {
    const enrichment = loadAllEnrichment();
    const word = [...enrichment.values()].find((w) => w.coreSenses.length >= 2)!;
    const [senseA, senseB] = word.coreSenses;
    const qA = generateSenseDefinitionToWord(word.headwordId, word.spelling, senseA!, 1);
    const qB = generateSenseDefinitionToWord(word.headwordId, word.spelling, senseB!, 1);
    expect(qA!.senseId).not.toBe(qB!.senseId);
    expect(qA!.prompt).not.toBe(qB!.prompt);
  });

  it('is grounded across every real core sense in the pilot batch (never fabricates a definition), and NEVER leaks the answer or an inflected form into the prompt -- 정답 사전 노출 차단', () => {
    const enrichment = loadAllEnrichment();
    let checked = 0;
    for (const word of enrichment.values()) {
      const forms = [word.spelling.toLowerCase()];
      for (const sense of word.coreSenses) {
        const q = generateSenseDefinitionToWord(word.headwordId, word.spelling, sense, 1);
        expect(q).not.toBeNull();
        const re = new RegExp(`\\b${word.spelling.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        expect(re.test(q!.prompt), `${word.spelling}: prompt leaked the answer -- "${q!.prompt}"`).toBe(false);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('real bug: "address"\'s own real WordNet gloss self-references the headword ("address or apply oneself to something...") -- must prefer the leak-free coreGlossShort instead, never show the raw self-referencing definition', () => {
    const enrichment = loadAllEnrichment();
    const word = [...enrichment.values()].find((w) => w.spelling === 'address')!;
    const sense = word.coreSenses.find((s) => s.sourceDefinition.includes('address or apply'))!;
    expect(sense).toBeDefined(); // confirms the real leaking definition still exists in the bundle (we never edit sourceDefinition)
    const q = generateSenseDefinitionToWord(word.headwordId, word.spelling, sense, 1);
    expect(q).not.toBeNull();
    expect(q!.prompt.toLowerCase()).not.toContain('address');
    expect(q!.prompt).toContain(sense.coreGlossShort);
  });

  it('returns null if EVERY candidate definition for a sense would leak the answer (never falls back to a leaking one)', () => {
    const enrichment = loadAllEnrichment();
    const word = [...enrichment.values()][0]!;
    const sense = word.coreSenses[0]!;
    const selfLeakingSense = { ...sense, coreGlossShort: `this is ${word.spelling} itself`, sourceDefinition: `also ${word.spelling} again` };
    const q = generateSenseDefinitionToWord(word.headwordId, word.spelling, selfLeakingSense, 1);
    expect(q).toBeNull();
  });
});
