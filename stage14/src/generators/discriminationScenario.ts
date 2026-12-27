/** Stage 14: the two discrimination question types for synonymDiscriminations where BOTH words
 * are grammatically and semantically fine in a blanked sentence (basis register_or_frequency or
 * speaker_intent_or_impression -- see types.ts/enrichmentValidator.ts). A plain fill-the-blank
 * question would have two defensible answers for these, which is exactly the multiple-correct-
 * answer risk this task was asked to rule out, so neither type asks "which word completes this
 * sentence." Instead each describes a SITUATION (a register/formality context, or a communicative
 * intent/impression) and asks which word the speaker would actually reach for -- a question whose
 * correctness depends on situational fit, not on a sentence the other word also happens to fit.
 *
 * Same GeneratedQuestion shape as generators/synonymDiscrimination.ts, same reasoning for taking
 * enrichment data directly rather than a Stage10 DataBundle. Stage10 itself is not modified.
 */
import type { GeneratedQuestion, QuestionOption } from '../../../stage10/src/types.js';
import { mulberry32, shuffle } from '../../../stage10/src/rng.js';
import type { EnrichedSense, SynonymDiscrimination } from '../types.js';

function buildOptions(
  correctSpelling: string,
  headwordSpelling: string,
  otherSpelling: string,
  whyCorrect: string,
  sharedMeaning: string,
  additionalDistractors: readonly string[],
  rand: () => number
): QuestionOption[] {
  const incorrectSpelling = correctSpelling === headwordSpelling ? otherSpelling : headwordSpelling;
  return shuffle(
    [
      { id: 'correct', label: correctSpelling, isCorrect: true, basis: whyCorrect },
      { id: 'incorrect', label: incorrectSpelling, isCorrect: false, basis: `fits the shared meaning (${sharedMeaning}) but not this specific situation` },
      ...additionalDistractors.map((label, i) => ({
        id: `distractor${i}`,
        label,
        isCorrect: false,
        basis: `does not fit this specific situation`,
      })),
    ],
    rand
  );
}

export function generateRegisterChoiceQuestion(
  headwordId: string,
  headwordSpelling: string,
  sense: EnrichedSense,
  discrimination: SynonymDiscrimination,
  seed: number
): GeneratedQuestion | null {
  const scenario = discrimination.registerChoice;
  if (!scenario) return null;

  const rand = mulberry32(seed);
  const options = buildOptions(
    scenario.correctSpelling,
    headwordSpelling,
    discrimination.otherSpelling,
    scenario.whyCorrect,
    discrimination.sharedMeaning,
    discrimination.additionalDistractors ?? [],
    rand
  );

  return {
    questionId: `${headwordId.slice(0, 12)}-register_choice_discrimination-${sense.senseId.slice(0, 16)}-${seed}`,
    templateId: 'register_choice_discrimination.v1',
    headwordId,
    senseId: sense.senseId,
    questionType: 'register_choice_discrimination' as unknown as GeneratedQuestion['questionType'],
    prompt: `Which word fits this situation best? ${scenario.scenarioDescription}`,
    options,
    correctAnswer: scenario.correctSpelling,
    acceptedAnswers: [scenario.correctSpelling],
    explanation: scenario.whyCorrect,
    difficultyIndicators: { senseCount: 1, exampleCount: 1, hasCollocationEvidence: sense.naturalCollocations.length > 0 },
    requiredMastery: 'recall_ready',
    validationStatus: 'ready',
    provenance: { source: ['stage14.sense_enrichment', 'editorial_authored'] },
    generationSeed: seed,
    answerMode: 'multiple_choice',
  };
}

export function generateImpressionChoiceQuestion(
  headwordId: string,
  headwordSpelling: string,
  sense: EnrichedSense,
  discrimination: SynonymDiscrimination,
  seed: number
): GeneratedQuestion | null {
  const scenario = discrimination.impressionChoice;
  if (!scenario) return null;

  const rand = mulberry32(seed);
  const options = buildOptions(
    scenario.correctSpelling,
    headwordSpelling,
    discrimination.otherSpelling,
    scenario.whyCorrect,
    discrimination.sharedMeaning,
    discrimination.additionalDistractors ?? [],
    rand
  );

  return {
    questionId: `${headwordId.slice(0, 12)}-impression_choice_discrimination-${sense.senseId.slice(0, 16)}-${seed}`,
    templateId: 'impression_choice_discrimination.v1',
    headwordId,
    senseId: sense.senseId,
    questionType: 'impression_choice_discrimination' as unknown as GeneratedQuestion['questionType'],
    prompt: `Which word matches the impression the speaker wants to give? ${scenario.impressionDescription}`,
    options,
    correctAnswer: scenario.correctSpelling,
    acceptedAnswers: [scenario.correctSpelling],
    explanation: scenario.whyCorrect,
    difficultyIndicators: { senseCount: 1, exampleCount: 1, hasCollocationEvidence: sense.naturalCollocations.length > 0 },
    requiredMastery: 'recall_ready',
    validationStatus: 'ready',
    provenance: { source: ['stage14.sense_enrichment', 'editorial_authored'] },
    generationSeed: seed,
    answerMode: 'multiple_choice',
  };
}

/** Dispatches each synonymDiscrimination to whichever of the three generator types actually
 * applies to it (blank-fill, register-choice, or impression-choice), based on which scenario
 * field is present -- the validator enforces that exactly one is, so every discrimination entry
 * yields exactly one question here, never zero and never a guess at the wrong type. */
export function generateAllDiscriminationQuestions(
  headwordId: string,
  headwordSpelling: string,
  sense: EnrichedSense,
  seedBase: number,
  generateBlankFill: (headwordId: string, headwordSpelling: string, sense: EnrichedSense, discrimination: SynonymDiscrimination, seed: number) => GeneratedQuestion | null
): GeneratedQuestion[] {
  const out: GeneratedQuestion[] = [];
  sense.synonymDiscriminations.forEach((disc, i) => {
    const seed = seedBase + i;
    const q = disc.blankFillTest
      ? generateBlankFill(headwordId, headwordSpelling, sense, disc, seed)
      : disc.registerChoice
        ? generateRegisterChoiceQuestion(headwordId, headwordSpelling, sense, disc, seed)
        : generateImpressionChoiceQuestion(headwordId, headwordSpelling, sense, disc, seed);
    if (q) out.push(q);
  });
  return out;
}
