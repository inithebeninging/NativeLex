/** Type 6: given a real example sentence, choose which meaning/paraphrase fits. Requires an
 * example sentence plus >=1 corpus/dictionary-grounded sense and a safe semantic distractor. */
import type { Card, DataBundle, GeneratedQuestion } from '../types.js';
import { safeCandidates } from '../distractorSelector.js';
import { buildMcqOptions, difficultyIndicators, makeQuestionId, seededRand } from './common.js';

export function generateContextMeaningChoice(
  bundle: DataBundle,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const example = card.usage.examples.find((e) => e.text);
  const sense = card.senses.find(
    (s) => s.english_definition && (s.verification_status === 'corpus_grounded' || s.verification_status === 'dictionary_grounded')
  );
  if (!example || !sense) return null;

  const rand = seededRand(card.word.headword_id, 'context_meaning_choice', seed);
  const wrongDefs: string[] = [];
  for (const other of card.senses) {
    if (other.sense_id !== sense.sense_id && other.english_definition) wrongDefs.push(other.english_definition);
  }
  for (const d of safeCandidates(bundle, card.word.headword_id, 'semantic_meaning')) {
    const def = bundle.cards[d.candidate]?.senses.find((s) => s.english_definition)?.english_definition;
    if (def) wrongDefs.push(def);
  }
  if (wrongDefs.length === 0) return null;

  const { options, correctAnswer } = buildMcqOptions(sense.english_definition, wrongDefs, rand);
  return {
    questionId: makeQuestionId(card.word.headword_id, 'context_meaning_choice', seed),
    templateId: 'context_meaning_choice.v1',
    headwordId: card.word.headword_id,
    senseId: sense.sense_id,
    questionType: 'context_meaning_choice',
    prompt: `문장에서 "${card.word.spelling}"의 의미로 알맞은 것을 고르세요: "${example.text}"`,
    options,
    correctAnswer,
    acceptedAnswers: [correctAnswer],
    sentenceId: example.sentence_id,
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'recall_ready',
    validationStatus: sense.verification_status === 'corpus_grounded' ? 'ready' : 'self_assessment_mode',
    provenance: { source: ['stage7.selected_examples', 'stage7.sense_disambiguation'] },
    generationSeed: seed,
    answerMode: 'multiple_choice',
  };
}
