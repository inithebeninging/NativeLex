/** Type 5: distinguish correct spelling from a known confusable pair (complement/compliment
 * style). Requires at least one non-inflection spelling_confusable entry. */
import type { Card, DataBundle, GeneratedQuestion } from '../types.js';
import { spellingCandidateSpellings } from '../distractorSelector.js';
import { buildMcqOptions, difficultyIndicators, makeQuestionId, seededRand } from './common.js';

export function generateSpellingConfusion(
  bundle: DataBundle,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const sense = card.senses.find((s) => s.english_definition);
  if (!sense) return null;
  const candidates = spellingCandidateSpellings(bundle, card, 6);
  if (candidates.length === 0) return null;

  const rand = seededRand(card.word.headword_id, 'spelling_confusion', seed);
  const { options, correctAnswer } = buildMcqOptions(
    card.word.spelling,
    candidates.map((c) => c.spelling),
    rand
  );
  return {
    questionId: makeQuestionId(card.word.headword_id, 'spelling_confusion', seed),
    templateId: 'spelling_confusion.v1',
    headwordId: card.word.headword_id,
    senseId: sense.sense_id,
    questionType: 'spelling_confusion',
    prompt: `다음 뜻에 맞는 올바른 철자를 고르세요: "${sense.english_definition}"`,
    options,
    correctAnswer,
    acceptedAnswers: [correctAnswer],
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'recognition_ready',
    validationStatus: 'ready',
    provenance: { source: ['stage8.spelling_confusion'] },
    generationSeed: seed,
    answerMode: 'multiple_choice',
  };
}
