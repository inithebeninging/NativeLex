/** Type 8: distinguish which inflected form fits a real sentence. Requires >=1 known inflected
 * form AND an example sentence that verifiably contains ONE of {base, inflections} verbatim --
 * never guesses which form "should" appear. */
import type { Card, GeneratedQuestion } from '../types.js';
import { buildMcqOptions, difficultyIndicators, makeQuestionId, seededRand } from './common.js';

function findForm(text: string, forms: string[]): { form: string; start: number; end: number } | null {
  for (const form of forms) {
    const re = new RegExp(`\\b${form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    const m = re.exec(text);
    if (m) return { form: m[0], start: m.index, end: m.index + m[0].length };
  }
  return null;
}

export function generateInflectionBlank(card: Card, seed: number): GeneratedQuestion | null {
  if (card.word.inflections_and_derivatives.length === 0) return null;
  const forms = [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];

  for (const example of card.usage.examples) {
    if (!example.text) continue;
    const found = findForm(example.text, forms);
    if (!found) continue;
    const wrongForms = forms.filter((f) => f.toLowerCase() !== found.form.toLowerCase());
    if (wrongForms.length === 0) continue;

    const rand = seededRand(card.word.headword_id, 'inflection_blank', seed);
    const blanked = example.text.slice(0, found.start) + '____' + example.text.slice(found.end);
    const { options, correctAnswer } = buildMcqOptions(found.form, wrongForms, rand);
    return {
      questionId: makeQuestionId(card.word.headword_id, 'inflection_blank', seed),
      templateId: 'inflection_blank.v1',
      headwordId: card.word.headword_id,
      senseId: 'candidate',
      questionType: 'inflection_blank',
      prompt: `빈칸에 알맞은 형태를 고르세요: "${blanked}"`,
      options,
      correctAnswer,
      acceptedAnswers: [correctAnswer],
      sentenceId: example.sentence_id,
      difficultyIndicators: difficultyIndicators(card),
      requiredMastery: 'recall_ready',
      validationStatus: 'ready',
      provenance: { source: ['stage7b.inflection_v2', 'text search'] },
      generationSeed: seed,
      answerMode: 'multiple_choice',
    };
  }
  return null;
}
