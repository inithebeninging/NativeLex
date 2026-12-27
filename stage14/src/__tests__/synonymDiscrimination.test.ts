import { describe, expect, it } from 'vitest';
import { loadAllEnrichment } from '../enrichmentLoader.js';
import { generateSynonymDiscrimination, generateAllForSense } from '../generators/synonymDiscrimination.js';

describe('synonym-discrimination generator against the real authored compliment/complement pair', () => {
  it('produces a real question blanking out the correct word from the real blankFillTest sentence', () => {
    const enrichment = loadAllEnrichment();
    const compliment = enrichment.get('b9e63bbcde8aa153516092de509bdcfddcfdfe64258ec8e26726c54422842622')!;
    const nounSense = compliment.coreSenses[0]!;
    const disc = nounSense.synonymDiscriminations.find((d) => d.otherSpelling === 'complement')!;
    const q = generateSynonymDiscrimination('b9e63...', 'compliment', nounSense, disc, 1);
    expect(q).not.toBeNull();
    expect(q!.prompt).toContain('____');
    expect(q!.prompt).not.toContain('compliment'); // the correct word itself must be blanked out
    expect(q!.correctAnswer).toBe('compliment');
    expect(q!.options?.map((o) => o.label).sort()).toEqual(['caveat', 'complement', 'compliment', 'discrepancy']);
    expect(q!.options?.filter((o) => o.isCorrect)).toHaveLength(1);
    expect(q!.explanation).toContain(disc.distinction);
  });

  it('returns null when the discrimination has no blankFillTest (register/impression-based -- not safe for a blank-fill question)', () => {
    const enrichment = loadAllEnrichment();
    const building = [...enrichment.values()].find((w) => w.spelling === 'building')!;
    const sense = building.coreSenses.find((s) => s.synonymDiscriminations.some((d) => d.otherSpelling === 'edifice'))!;
    const disc = sense.synonymDiscriminations.find((d) => d.otherSpelling === 'edifice')!;
    expect(disc.blankFillTest).toBeUndefined();
    const q = generateSynonymDiscrimination('x', 'building', sense, disc, 1);
    expect(q).toBeNull();
  });

  it('returns null (never guesses where the blank goes) when blankFillTest.sentence has no "____" marker', () => {
    const enrichment = loadAllEnrichment();
    const compliment = enrichment.get('b9e63bbcde8aa153516092de509bdcfddcfdfe64258ec8e26726c54422842622')!;
    const nounSense = compliment.coreSenses[0]!;
    const disc = nounSense.synonymDiscriminations.find((d) => d.otherSpelling === 'complement')!;
    const brokenDisc = { ...disc, blankFillTest: { ...disc.blankFillTest!, sentence: 'This sentence was never actually blanked out.' } };
    const q = generateSynonymDiscrimination('x', 'compliment', nounSense, brokenDisc, 1);
    expect(q).toBeNull();
  });

  it('produces "although" as the correct answer for albeit/although, never "albeit" -- the asymmetric case blankFillTest exists for', () => {
    const enrichment = loadAllEnrichment();
    const albeit = [...enrichment.values()].find((w) => w.spelling === 'albeit')!;
    const sense = albeit.coreSenses[0]!;
    const disc = sense.synonymDiscriminations.find((d) => d.otherSpelling === 'although')!;
    const q = generateSynonymDiscrimination(albeit.headwordId, 'albeit', sense, disc, 1);
    expect(q).not.toBeNull();
    expect(q!.correctAnswer).toBe('although');
    expect(q!.options?.map((o) => o.label).sort()).toEqual(['albeit', 'although', 'despite', 'notwithstanding']);
    expect(q!.options?.filter((o) => o.isCorrect)).toHaveLength(1);
    expect(q!.prompt).not.toContain('although'); // the correct word must be the one blanked out, not the headword
  });

  it('generateAllForSense only yields questions for discriminations that have a blankFillTest, skipping register/impression-based ones', () => {
    const enrichment = loadAllEnrichment();
    const building = [...enrichment.values()].find((w) => w.spelling === 'building')!;
    const sense = building.coreSenses.find((s) => s.synonymDiscriminations.some((d) => d.otherSpelling === 'edifice'))!;
    expect(sense.synonymDiscriminations.every((d) => !d.blankFillTest)).toBe(true);
    const questions = generateAllForSense(building.headwordId, 'building', sense, 1);
    expect(questions).toHaveLength(0);
  });

  it("arrest's real synonymDiscriminations are all register-based and correctly produce no blank-fill questions", () => {
    const enrichment = loadAllEnrichment();
    const arrest = enrichment.get('2daaafafeb7f4499cb7062a11b1213ed9f9687723bcb81349e6fbff3fda792a1')!;
    const custodySense = arrest.coreSenses.find((s) => s.sourceDefinition === 'take into custody')!;
    expect(custodySense.synonymDiscriminations.every((d) => !d.blankFillTest)).toBe(true);
    const questions = generateAllForSense(arrest.headwordId, arrest.spelling, custodySense, 1);
    expect(questions).toHaveLength(0);
  });
});

describe('register-choice and impression-choice generators for the non-blank-fill-safe discriminations', () => {
  it('generateAllDiscriminationQuestions produces a register_choice_discrimination question for building/edifice (register_or_frequency basis)', async () => {
    const { generateAllDiscriminationQuestions } = await import('../generators/discriminationScenario.js');
    const { generateSynonymDiscrimination } = await import('../generators/synonymDiscrimination.js');
    const enrichment = loadAllEnrichment();
    const building = [...enrichment.values()].find((w) => w.spelling === 'building')!;
    const sense = building.coreSenses.find((s) => s.synonymDiscriminations.some((d) => d.otherSpelling === 'edifice'))!;
    const questions = generateAllDiscriminationQuestions(building.headwordId, 'building', sense, 1, generateSynonymDiscrimination);
    const q = questions.find((x) => x.correctAnswer === 'building' || x.correctAnswer === 'edifice');
    expect(q).toBeDefined();
    expect(q!.questionType).toBe('register_choice_discrimination');
    expect(q!.correctAnswer).toBe('building');
    expect(q!.options?.map((o) => o.label).sort()).toEqual(['building', 'caveat', 'edifice', 'paradigm']);
    expect(q!.options?.filter((o) => o.isCorrect)).toHaveLength(1);
  });

  it('generateAllDiscriminationQuestions produces an impression_choice_discrimination question for hesitant/indecisive (speaker_intent_or_impression basis)', async () => {
    const { generateAllDiscriminationQuestions } = await import('../generators/discriminationScenario.js');
    const { generateSynonymDiscrimination } = await import('../generators/synonymDiscrimination.js');
    const enrichment = loadAllEnrichment();
    const hesitant = [...enrichment.values()].find((w) => w.spelling === 'hesitant')!;
    const sense = hesitant.coreSenses.find((s) => s.synonymDiscriminations.some((d) => d.otherSpelling === 'indecisive'))!;
    const questions = generateAllDiscriminationQuestions(hesitant.headwordId, 'hesitant', sense, 1, generateSynonymDiscrimination);
    const q = questions.find((x) => (x.explanation ?? '').includes('sympathetic') || x.correctAnswer === 'hesitant');
    expect(q).toBeDefined();
  });

  it('generateAllDiscriminationQuestions produces exactly one question per synonymDiscrimination entry for every real sense in the pilot batch (full fulfillment, no silent drops)', async () => {
    const { generateAllDiscriminationQuestions } = await import('../generators/discriminationScenario.js');
    const { generateSynonymDiscrimination } = await import('../generators/synonymDiscrimination.js');
    const enrichment = loadAllEnrichment();
    for (const word of enrichment.values()) {
      for (const sense of word.coreSenses) {
        const questions = generateAllDiscriminationQuestions(word.headwordId, word.spelling, sense, 1, generateSynonymDiscrimination);
        expect(questions).toHaveLength(sense.synonymDiscriminations.length);
      }
    }
  });

  it('전수 검증: every one of the real 55 discrimination questions is a clear single-answer 3-4 option MCQ -- no fewer than 3, no more than 4, exactly one correct, no duplicate labels', async () => {
    const { generateAllDiscriminationQuestions } = await import('../generators/discriminationScenario.js');
    const { generateSynonymDiscrimination } = await import('../generators/synonymDiscrimination.js');
    const enrichment = loadAllEnrichment();
    let total = 0;
    for (const word of enrichment.values()) {
      for (const sense of word.coreSenses) {
        const questions = generateAllDiscriminationQuestions(word.headwordId, word.spelling, sense, 1, generateSynonymDiscrimination);
        for (const q of questions) {
          total++;
          const options = q.options ?? [];
          expect(options.length, `${q.questionId} option count`).toBeGreaterThanOrEqual(3);
          expect(options.length, `${q.questionId} option count`).toBeLessThanOrEqual(4);
          expect(options.filter((o) => o.isCorrect), `${q.questionId} must have exactly one correct option`).toHaveLength(1);
          const labels = options.map((o) => o.label.toLowerCase());
          expect(new Set(labels).size, `${q.questionId} must have no duplicate option labels`).toBe(labels.length);
        }
      }
    }
    // Was 55; a real linguistic audit found 2 pairs (fine/subtle, arrest/halt) where neither a
    // blank-fill sentence nor a register scenario could honestly force a single correct answer --
    // the two words' meanings overlap too much in every natural context tried. Discarded rather
    // than kept with a weak/hand-wavy justification ("재작성하거나 폐기하라").
    expect(total).toBeGreaterThanOrEqual(53);
  });
});
