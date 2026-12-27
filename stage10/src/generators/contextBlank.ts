/** Type 7: fill in the blank with the target word, using a real example sentence. The card's
 * example text does not carry the original char_start/char_end (Stage9's card schema did not
 * propagate it), so this generator locates the word via whole-word, case-insensitive search for
 * the spelling or any known inflected form -- not a guess, just text search -- and disables
 * itself for that example if no form can be found verbatim in the sentence.
 */
import type { Card, GeneratedQuestion } from '../types.js';
import { difficultyIndicators, makeQuestionId } from './common.js';

function findWordSpan(text: string, forms: string[]): { form: string; start: number; end: number } | null {
  for (const form of forms) {
    const re = new RegExp(`\\b${form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    const m = re.exec(text);
    if (m) return { form: m[0], start: m.index, end: m.index + m[0].length };
  }
  return null;
}

export function generateContextBlank(card: Card, seed: number): GeneratedQuestion | null {
  const forms = [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];
  for (const example of card.usage.examples) {
    if (!example.text) continue;
    const span = findWordSpan(example.text, forms);
    if (!span) continue;
    const blanked = example.text.slice(0, span.start) + '____' + example.text.slice(span.end);
    return {
      questionId: makeQuestionId(card.word.headword_id, 'context_blank', seed),
      templateId: 'context_blank.v1',
      headwordId: card.word.headword_id,
      senseId: 'candidate',
      questionType: 'context_blank',
      prompt: blanked,
      correctAnswer: span.form,
      acceptedAnswers: Array.from(new Set([span.form, card.word.spelling])),
      sentenceId: example.sentence_id,
      targetSpan: {
        sourceShard: example.source_shard,
        sentenceId: example.sentence_id,
        charStart: span.start,
        charEnd: span.end,
      },
      explanation: '문법적으로 가능한 다른 활용형이 있을 수 있습니다 (복수 정답 가능).',
      difficultyIndicators: difficultyIndicators(card),
      requiredMastery: 'recall_ready',
      validationStatus: 'ready',
      provenance: { source: ['stage7.selected_examples_public', 'text search (not annotated span)'] },
      generationSeed: seed,
      answerMode: 'typed_word',
    };
  }
  return null;
}
