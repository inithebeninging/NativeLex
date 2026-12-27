/** Type 9: choose the word that correctly collocates with the target, from Stage7's confirmed
 * (logDice-ranked) collocation pairs. Wrong options come from the word's own safe distractor
 * pool, not arbitrary words, so they remain plausible but incorrect combinations. */
import type { Card, DataBundle, GeneratedQuestion } from '../types.js';
import { safeCandidates } from '../distractorSelector.js';
import { buildMcqOptions, difficultyIndicators, makeQuestionId, seededRand } from './common.js';

export function generateCollocationChoice(
  bundle: DataBundle,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const colloc = [...card.usage.collocations].sort((a, b) => (b.logdice ?? 0) - (a.logdice ?? 0))[0];
  if (!colloc) return null;

  const rand = seededRand(card.word.headword_id, 'collocation_choice', seed);
  const wrongWords: string[] = [];
  for (const d of safeCandidates(bundle, card.word.headword_id, 'any_safe')) {
    const sp = bundle.cards[d.candidate]?.word.spelling;
    if (sp) wrongWords.push(sp);
  }
  if (wrongWords.length === 0) return null;

  const isHeadTarget = colloc.head.toLowerCase() === card.word.spelling.toLowerCase();
  const correctAnswer = isHeadTarget ? colloc.dependent : colloc.head;
  const { options } = buildMcqOptions(correctAnswer, wrongWords, rand);
  const promptWord = isHeadTarget ? `${card.word.spelling} ___` : `___ ${card.word.spelling}`;
  return {
    questionId: makeQuestionId(card.word.headword_id, 'collocation_choice', seed),
    templateId: 'collocation_choice.v1',
    headwordId: card.word.headword_id,
    senseId: 'candidate',
    questionType: 'collocation_choice',
    prompt: `자연스러운 연어(collocation)를 고르세요: "${promptWord}" (${colloc.pattern_type})`,
    options,
    correctAnswer,
    acceptedAnswers: [correctAnswer],
    explanation: `logDice=${colloc.logdice ?? 'n/a'}, 신뢰도=${colloc.confidence}`,
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'usage_ready',
    validationStatus: 'ready',
    provenance: { source: ['stage7.collocations'] },
    generationSeed: seed,
    answerMode: 'multiple_choice',
  };
}
