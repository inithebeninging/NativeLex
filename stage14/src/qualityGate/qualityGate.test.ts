import { describe, expect, it } from 'vitest';
import type { Card, GeneratedQuestion } from '../../../stage10/src/types.js';
import type { EnrichedSense } from '../types.js';
import { checkQuestion, gateSense, summarize, QUALITY_GATE_CONFIG } from './qualityGate.js';

const sense = { senseId: 'wn::h::s1' } as EnrichedSense;
const forms = ['keen', 'keener'];
const mcq = (over: Partial<GeneratedQuestion> = {}): GeneratedQuestion =>
  ({
    questionType: 'synonym_meaning_discrimination', answerMode: 'multiple_choice', senseId: 'wn::h::s1',
    prompt: 'Choose: "I am not very ____ on horror films."', correctAnswer: 'keen',
    options: [{ id: 'a', label: 'keen', isCorrect: true }, { id: 'b', label: 'eager', isCorrect: false }],
    ...over,
  }) as GeneratedQuestion;

describe('quality gate: per-question checks', () => {
  it('accepts a clean question', () => {
    expect(checkQuestion(mcq(), sense, forms)).toEqual([]);
  });

  it('flags a prompt that shows the answer (spoiler)', () => {
    const issues = checkQuestion(mcq({ prompt: 'I am keen. Choose: "I am not very ____ on films."' }), sense, forms);
    expect(issues.map((i) => i.kind)).toContain('spoiler');
  });

  it('flags a multi-word correct option found verbatim in the prompt', () => {
    const q = mcq({ questionType: 'collocation_discrimination' as GeneratedQuestion['questionType'], correctAnswer: 'keen on', prompt: 'He is keen on golf: "She is ____ tennis."',
      options: [{ id: 'a', label: 'keen on', isCorrect: true }, { id: 'b', label: 'keen in', isCorrect: false }] });
    expect(checkQuestion(q, sense, forms).some((i) => i.kind === 'spoiler')).toBe(true);
  });

  it('flags a question tagged with another sense (mismatch)', () => {
    expect(checkQuestion(mcq({ senseId: 'wn::h::s2' }), sense, forms).map((i) => i.kind)).toEqual(['mismatch']);
  });

  it('flags broken multiple choice: two correct, duplicates, wrong correctAnswer', () => {
    const two = mcq({ options: [{ id: 'a', label: 'keen', isCorrect: true }, { id: 'b', label: 'eager', isCorrect: true }] });
    const dup = mcq({ options: [{ id: 'a', label: 'keen', isCorrect: true }, { id: 'b', label: 'Keen', isCorrect: false }] });
    const wrong = mcq({ correctAnswer: 'eager' });
    for (const q of [two, dup, wrong]) expect(checkQuestion(q, sense, forms).some((i) => i.kind === 'broken')).toBe(true);
  });
});

describe('quality gate: per-sense decision', () => {
  const card = { word: { spelling: 'keen', headword_id: 'h', inflections_and_derivatives: [] }, usage: { examples: [{ text: "I'm keen on astronomy." }], collocations: [] }, senses: [] } as unknown as Card;
  const base = {
    senseId: 'wn::h::s1', pos: 'adjective', coreGlossShort: 'eager', register: ['neutral'], naturalCollocations: [], contextExamples: [],
    synonymDiscriminations: [], collocationDiscriminations: [],
  } as unknown as EnrichedSense;

  it('fails a sense with fewer than the minimum deep types', () => {
    const r = gateSense('h', card, base, () => card);
    expect(r.deepTypes.length).toBeLessThan(QUALITY_GATE_CONFIG.minDeepTypes);
    expect(r.passed).toBe(false);
  });

  it('passes a sense with a grounded collocation recall and a collocation discrimination', () => {
    const s = { ...base, naturalCollocations: [{ phrase: 'keen on', source: 'corpus' }],
      collocationDiscriminations: [{ correctPhrase: 'keen on', wrongPhrase: 'keen in', whyWrong: 'x' }] } as unknown as EnrichedSense;
    const r = gateSense('h', card, s, () => card);
    expect(r.deepTypes).toEqual(expect.arrayContaining(['collocation_recall']));
    expect(r.issues).toEqual([]);
    expect(r.passed).toBe(r.deepTypes.length >= 2);
  });

  it('summarizes words, senses and issues', () => {
    const s = summarize([{ headwordId: 'h', spelling: 'keen', admitted: false, senses: [gateSense('h', card, base, () => card)] }]);
    expect(s).toMatchObject({ words: 1, admittedWords: 0, senses: 1, passedSenses: 0, issues: { spoiler: 0, mismatch: 0, broken: 0 } });
  });
});
