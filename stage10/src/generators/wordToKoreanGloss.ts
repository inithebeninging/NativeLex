/** Type 3: word -> Korean gloss. Stage9 never populated korean_gloss (no Korean dictionary
 * source anywhere upstream) -- this generator is therefore expected to return null for every
 * current card, demonstrating the "데이터 없으면 비활성화" requirement honestly rather than
 * faking a translation. */
import type { Card, DataBundle, GeneratedQuestion } from '../types.js';
import { difficultyIndicators, makeQuestionId } from './common.js';

export function generateWordToKoreanGloss(
  _bundle: DataBundle,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const sense = card.senses.find((s) => s.korean_gloss);
  if (!sense || !sense.korean_gloss) return null;

  return {
    questionId: makeQuestionId(card.word.headword_id, 'word_to_korean_gloss', seed),
    templateId: 'word_to_korean_gloss.v1',
    headwordId: card.word.headword_id,
    senseId: sense.sense_id,
    questionType: 'word_to_korean_gloss',
    prompt: `"${card.word.spelling}"의 한국어 뜻을 입력하세요.`,
    correctAnswer: sense.korean_gloss,
    acceptedAnswers: [sense.korean_gloss],
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'introduced',
    validationStatus: 'ready',
    provenance: { source: ['stage9.cards (korean_gloss)'] },
    generationSeed: seed,
    answerMode: 'typed_word',
  };
}
