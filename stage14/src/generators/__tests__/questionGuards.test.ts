import { describe, expect, it } from 'vitest';
import type { Card, GeneratedQuestion } from '../../../../stage10/src/types.js';
import { promptRevealsAnswer } from '../../../../stage10/src/generators/answerLeak.js';
import { leakGuarded, linkToCoreSense } from '../questionGuards.js';
import type { EnrichedSense, WordEnrichment } from '../../types.js';

function question(overrides: Partial<GeneratedQuestion>): GeneratedQuestion {
  return {
    questionId: 'q', templateId: 't', headwordId: 'w', senseId: 'candidate', questionType: 'context_blank',
    prompt: '', correctAnswer: 'address', acceptedAnswers: ['address'], answerMode: 'typed_word',
    ...overrides,
  } as GeneratedQuestion;
}

const sense = (senseId: string, examples: string[], collocations: string[] = []): EnrichedSense =>
  ({ senseId, contextExamples: examples.map((text) => ({ text, note: '', source: 'corpus' })), naturalCollocations: collocations.map((phrase) => ({ phrase, source: 'editorial' })) }) as unknown as EnrichedSense;

const address: WordEnrichment = {
  headwordId: 'w', spelling: 'address',
  coreSenses: [sense('wn::w::deal-with', ['The council promised to address the parking problem.'], ['address the issue'])],
} as unknown as WordEnrichment;

describe('answer leak check', () => {
  it('rejects a prompt that shows the answer in the sentence, in a hyphenated form, or in the instruction', () => {
    expect(promptRevealsAnswer(question({ prompt: 'The Gobi ____ is a cold desert.', correctAnswer: 'desert' }), ['desert'])).toBe(true);
    expect(promptRevealsAnswer(question({ prompt: 'Drug-____ superbugs ... methicillin-resistant Staphylococcus', correctAnswer: 'resistant' }), ['resistant'])).toBe(true);
    expect(promptRevealsAnswer(question({ questionType: 'synonym_meaning_discrimination' as GeneratedQuestion['questionType'], answerMode: 'multiple_choice', prompt: 'Choose the word that correctly completes the sentence: "a ten-year ____."', correctAnswer: 'sentence' }), ['sentence'])).toBe(true);
  });

  it('keeps a clean blank, a first-letter hint, and types that show the words by design', () => {
    expect(promptRevealsAnswer(question({ prompt: 'They need to ____ the issue.' }), ['address'])).toBe(false);
    expect(promptRevealsAnswer(question({ prompt: '(힌트: a______ (7 letters)): "Let\'s ____ the elephant in the room."' }), ['address'])).toBe(false);
    expect(promptRevealsAnswer(question({ questionType: 'sentence_reassembly', prompt: 'address / the / issue', correctAnswer: 'address' }), ['address'])).toBe(false);
  });

  it('does not apply when the answer is not the target word (e.g. a definition)', () => {
    expect(promptRevealsAnswer(question({ answerMode: 'multiple_choice', prompt: '"address" means?', correctAnswer: 'to deal with' }), ['address'])).toBe(false);
  });

  it('leakGuarded drops a leaking Stage14 question and keeps a clean one', () => {
    const card = { word: { spelling: 'desert', inflections_and_derivatives: [] } } as unknown as Card;
    const leaking = leakGuarded((_h: string) => question({ prompt: 'The Gobi ____ is a cold desert.', correctAnswer: 'desert' }), () => card);
    const clean = leakGuarded((_h: string) => question({ prompt: 'The Gobi ____ is cold.', correctAnswer: 'desert' }), () => card);
    expect(leaking('w')).toBeNull();
    expect(clean('w')).not.toBeNull();
  });
});

describe('synonym discrimination instruction', () => {
  it('uses a wording without the word "sentence" when "sentence" is one of the options, so the question is no longer dropped', async () => {
    const { generateSynonymDiscrimination } = await import('../synonymDiscrimination.js');
    const disc = { otherSpelling: 'verdict', sharedMeaning: '', distinction: '', answerSafety: { rationale: '' }, blankFillTest: { sentence: 'The judge handed down a ten-year ____.', correctSpelling: 'sentence' } };
    const q = generateSynonymDiscrimination('w', 'sentence', { senseId: 's', naturalCollocations: [] } as never, disc as never, 1)!;
    expect(q.prompt.startsWith('Choose the word that fits this context:')).toBe(true);
    expect(promptRevealsAnswer(q, ['sentence'])).toBe(false);
    const other = generateSynonymDiscrimination('w', 'verdict', { senseId: 's', naturalCollocations: [] } as never, { ...disc, otherSpelling: 'ruling', blankFillTest: { sentence: 'The jury reached a ____.', correctSpelling: 'verdict' } } as never, 1)!;
    expect(other.prompt.startsWith('Choose the word that correctly completes the sentence:')).toBe(true);
  });
});

describe('core-sense link', () => {
  it('drops an untagged question whose sentence belongs to a sense that was never taught (address = postal address)', () => {
    expect(linkToCoreSense(question({ prompt: 'This letter has the wrong ____.' }), address)).toBeNull();
    expect(linkToCoreSense(question({ questionType: 'chunk_blank', prompt: '빈칸을 채워 표현을 완성하세요: "email ____"' }), address)).toBeNull();
  });

  it('drops a phrase made only of function words around the blank, even if it occurs in a core example', () => {
    const principal = { headwordId: 'p', spelling: 'principal', coreSenses: [sense('wn::p::head', ['She met the principal after school.'])] } as unknown as WordEnrichment;
    const vague = question({ questionType: 'chunk_blank', prompt: '빈칸을 채워 표현을 완성하세요: "the ____"', correctAnswer: 'principal' });
    expect(linkToCoreSense(vague, principal)).toBeNull();
    const specific = question({ questionType: 'chunk_blank', prompt: '빈칸을 채워 표현을 완성하세요: "met the ____"', correctAnswer: 'principal' });
    expect(linkToCoreSense(specific, principal)?.senseId).toBe('wn::p::head');
  });

  it('drops a question explicitly tagged with a non-core sense', () => {
    expect(linkToCoreSense(question({ senseId: 'wn::w::postal', questionType: 'context_meaning_choice' }), address)).toBeNull();
  });

  it('keeps and tags a question whose sentence or phrase matches a core sense', () => {
    const fromExample = linkToCoreSense(question({ prompt: 'The council promised to ____ the parking problem.' }), address);
    expect(fromExample?.senseId).toBe('wn::w::deal-with');
    const fromPhrase = linkToCoreSense(question({ questionType: 'chunk_blank', prompt: '빈칸을 채워 표현을 완성하세요: "____ the issue"' }), address);
    expect(fromPhrase?.senseId).toBe('wn::w::deal-with');
  });

  it('drops a multiple-choice question whose wrong options are the word\'s own other definitions', () => {
    const card = { senses: [{ english_definition: 'To deal with a problem.' }, { english_definition: 'A place where someone lives.' }] } as unknown as Card;
    const mixed = question({ senseId: 'wn::w::deal-with', answerMode: 'multiple_choice', options: [
      { id: 'c', label: 'To deal with a problem.', isCorrect: true }, { id: 'w', label: 'A place where someone lives.', isCorrect: false },
    ] } as Partial<GeneratedQuestion>);
    expect(linkToCoreSense(mixed, address, card)).toBeNull();
  });

  it('keeps a question already tagged with a core sense, and leaves words without curated senses alone', () => {
    const tagged = question({ senseId: 'wn::w::deal-with' });
    expect(linkToCoreSense(tagged, address)).toBe(tagged);
    const untagged = question({ prompt: 'This letter has the wrong ____.' });
    expect(linkToCoreSense(untagged, undefined)).toBe(untagged);
  });
});
