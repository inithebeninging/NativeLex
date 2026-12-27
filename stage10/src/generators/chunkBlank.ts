/** Type 10: fill in the missing word of a confirmed chunk/phrase (Stage7 chunks.confirmed=1
 * only -- unconfirmed candidates are never used as question material). */
import type { Card, GeneratedQuestion } from '../types.js';
import { difficultyIndicators, makeQuestionId } from './common.js';

export function generateChunkBlank(card: Card, seed: number): GeneratedQuestion | null {
  const chunk = card.usage.chunks.find((c) => c.confirmed && c.phrase.includes(' '));
  if (!chunk) return null;

  const words = chunk.phrase.split(' ');
  const targetIdx = words.findIndex((w) => w.toLowerCase() === card.word.spelling.toLowerCase());
  const blankIdx = targetIdx >= 0 ? targetIdx : Math.floor(words.length / 2);
  const correctAnswer = words[blankIdx]!;
  const blanked = words.map((w, i) => (i === blankIdx ? '____' : w)).join(' ');

  return {
    questionId: makeQuestionId(card.word.headword_id, 'chunk_blank', seed),
    templateId: 'chunk_blank.v1',
    headwordId: card.word.headword_id,
    senseId: 'candidate',
    questionType: 'chunk_blank',
    prompt: `빈칸을 채워 표현을 완성하세요: "${blanked}"`,
    correctAnswer,
    acceptedAnswers: [correctAnswer],
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'usage_ready',
    validationStatus: 'ready',
    provenance: { source: ['stage7.chunks (confirmed=1)'] },
    generationSeed: seed,
    answerMode: 'typed_word',
  };
}
