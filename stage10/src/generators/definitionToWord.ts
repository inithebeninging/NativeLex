/** Type 2: English definition -> word (typed answer, with inflection variants accepted). */
import type { Card, DataBundle, GeneratedQuestion } from '../types.js';
import { difficultyIndicators, makeQuestionId } from './common.js';

/** Some real WordNet glosses self-reference the headword as a lead-in synonym (e.g. "spring"'s own
 * english_definition is "the season of growth; spring; the beginning of spring") -- using that text
 * as the prompt would show the answer inside the question itself (정답 사전 노출 차단). Skip any
 * sense whose definition leaks the headword or a known inflected form; never fabricate a definition. */
function leaksAnswer(text: string, forms: readonly string[]): boolean {
  return forms.some((f) => new RegExp(`\\b${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
}

export function generateDefinitionToWord(
  bundle: DataBundle,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const forms = [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];
  const sense = card.senses.find((s) => s.english_definition && !leaksAnswer(s.english_definition, forms));
  if (!sense) return null;

  const accepted = [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];
  return {
    questionId: makeQuestionId(card.word.headword_id, 'definition_to_word', seed),
    templateId: 'definition_to_word.v1',
    headwordId: card.word.headword_id,
    senseId: sense.sense_id,
    questionType: 'definition_to_word',
    prompt: `다음 정의에 맞는 단어를 입력하세요: "${sense.english_definition}"`,
    correctAnswer: card.word.spelling,
    acceptedAnswers: accepted,
    explanation: `출처: ${sense.source}`,
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'introduced',
    validationStatus: 'ready',
    provenance: { source: ['stage5b.headword_dictionary_senses_v2'] },
    generationSeed: seed,
    answerMode: 'typed_word',
  };
}
