/** Type 11: reassemble a shuffled real example sentence back into order. */
import type { Card, GeneratedQuestion } from '../types.js';
import { difficultyIndicators, makeQuestionId, seededRand } from './common.js';
import { shuffle } from '../rng.js';

export function generateSentenceReassembly(card: Card, seed: number): GeneratedQuestion | null {
  const example = card.usage.examples.find((e) => e.text && e.text.trim().split(/\s+/).length >= 4);
  if (!example || !example.text) return null;

  const words = example.text.trim().split(/\s+/);
  const rand = seededRand(card.word.headword_id, 'sentence_reassembly', seed);
  const shuffled = shuffle(words, rand);
  return {
    questionId: makeQuestionId(card.word.headword_id, 'sentence_reassembly', seed),
    templateId: 'sentence_reassembly.v1',
    headwordId: card.word.headword_id,
    senseId: 'candidate',
    questionType: 'sentence_reassembly',
    prompt: `다음 단어들을 올바른 순서로 배열하세요: ${shuffled.join(' / ')}`,
    correctAnswer: words.join(' '),
    acceptedAnswers: [words.join(' ')],
    sentenceId: example.sentence_id,
    explanation: '구두점 생략 등 사소한 차이는 허용될 수 있습니다 (answerEvaluator 정책 참조).',
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'usage_ready',
    validationStatus: 'ready',
    provenance: { source: ['stage7.selected_examples_public'] },
    generationSeed: seed,
    answerMode: 'reassembly',
  };
}
