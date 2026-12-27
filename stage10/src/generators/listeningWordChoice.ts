/** Type 4: hear the word (TTS), choose the correct spelling. Requires ARPAbet pronunciation
 * data. Never offers a homophone pair as two distinguishable options (that would be
 * unanswerable from audio alone) -- excludeHomophoneCollisions enforces this. */
import type { Card, DataBundle, GeneratedQuestion } from '../types.js';
import { excludeHomophoneCollisions, safeCandidates } from '../distractorSelector.js';
import { buildMcqOptions, difficultyIndicators, makeQuestionId, seededRand } from './common.js';

export function generateListeningWordChoice(
  bundle: DataBundle,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  if (!card.word.us_pronunciation_arpabet) return null;

  const rand = seededRand(card.word.headword_id, 'listening_word_choice', seed);
  const candidateSpellings = new Set<string>();
  for (const d of safeCandidates(bundle, card.word.headword_id, 'any_safe')) {
    const sp = bundle.cards[d.candidate]?.word.spelling;
    if (sp) candidateSpellings.add(sp);
  }
  const safe = excludeHomophoneCollisions(card, Array.from(candidateSpellings));
  if (safe.length === 0) return null;

  const { options, correctAnswer } = buildMcqOptions(card.word.spelling, safe, rand);
  return {
    questionId: makeQuestionId(card.word.headword_id, 'listening_word_choice', seed),
    templateId: 'listening_word_choice.v1',
    headwordId: card.word.headword_id,
    senseId: 'candidate',
    questionType: 'listening_word_choice',
    prompt: '[TTS 재생] 들은 단어를 고르세요.',
    options,
    correctAnswer,
    acceptedAnswers: [correctAnswer],
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'introduced',
    validationStatus: 'ready',
    provenance: { source: ['stage5b.cmudict_entries', 'browser TTS (런타임)'] },
    generationSeed: seed,
    answerMode: 'multiple_choice',
  };
}
