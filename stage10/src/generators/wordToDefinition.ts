/** Type 1: word -> English definition (MCQ). Requires >=1 sense with english_definition and
 * >=3 plausible wrong definitions reachable via safe distractors; falls back to fewer options
 * (never fabricates a definition) and is disabled entirely with 0 senses. */
import type { Card, DataBundle, GeneratedQuestion } from '../types.js';
import { safeCandidates } from '../distractorSelector.js';
import { buildMcqOptions, difficultyIndicators, makeQuestionId, seededRand } from './common.js';

export function generateWordToDefinition(
  bundle: DataBundle,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const sense = card.senses.find((s) => s.english_definition);
  if (!sense) return null;

  const rand = seededRand(card.word.headword_id, 'word_to_definition', seed);
  const wrongDefs: string[] = [];
  for (const d of safeCandidates(bundle, card.word.headword_id, 'semantic_meaning')) {
    const otherCard = bundle.cards[d.candidate];
    const otherDef = otherCard?.senses.find((s) => s.english_definition)?.english_definition;
    if (otherDef) wrongDefs.push(otherDef);
  }
  if (wrongDefs.length === 0) return null;

  const { options, correctAnswer } = buildMcqOptions(sense.english_definition, wrongDefs, rand);
  return {
    questionId: makeQuestionId(card.word.headword_id, 'word_to_definition', seed),
    templateId: 'word_to_definition.v1',
    headwordId: card.word.headword_id,
    senseId: sense.sense_id,
    questionType: 'word_to_definition',
    prompt: `"${card.word.spelling}"의 뜻으로 알맞은 영영 정의를 고르세요.`,
    options,
    correctAnswer,
    acceptedAnswers: [correctAnswer],
    explanation: `출처: ${sense.source}`,
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'introduced',
    validationStatus: 'ready',
    provenance: { source: ['stage5b.headword_dictionary_senses_v2', 'stage9.cards'] },
    generationSeed: seed,
    answerMode: 'multiple_choice',
  };
}
