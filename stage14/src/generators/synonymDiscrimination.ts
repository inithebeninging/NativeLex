/** Stage 14: a NEW question type -- synonym/confusable meaning discrimination -- built from the
 * enrichment data's synonymDiscriminations. Produces the SAME GeneratedQuestion shape Stage10's
 * generators produce (same type imported from Stage10, so it is a drop-in input to Stage10's
 * own answerEvaluator/feedbackEngine/QuestionHistory/Stage11-12 pipeline later), but its INPUT
 * contract necessarily differs from Stage10's generators: Stage10's DataBundle has no nuance/
 * register/synonym-discrimination fields at all (confirmed by audit -- they exist on CardSense
 * but are empty for all of Pilot50), so this generator takes the enrichment data directly rather
 * than a DataBundle. Stage10 itself is not modified.
 *
 * Design: shows a sentence with one word blanked out and asks the learner to choose between the
 * target word and its confusable/near-synonym. This is a genuine meaning-in-context
 * discrimination, not a definition-matching MCQ -- both options are plausible UNLESS you
 * understand the actual meaning difference.
 *
 * Reads discrimination.blankFillTest, NOT exampleContrast -- these are deliberately different
 * fields (see types.ts). exampleContrast is display-only (each word shown in its own good
 * sentence); blankFillTest is the actual quiz source: its `sentence` is authored ALREADY BLANKED
 * (contains a literal "____"), and `correctSpelling` names whichever word fills it -- not always
 * the headword (e.g. albeit/although: "although" is the only word that can ever be the uniquely-
 * correct answer in a bulletproof single-answer sentence, since "albeit" is a strict grammatical
 * subset of what "although" can do). Authoring the blank directly (rather than having the
 * generator find-and-replace the word in a full sentence) avoids both the ambiguity of which
 * occurrence/inflected form to blank and the risk of the word appearing elsewhere in the sentence
 * by coincidence. A question is only generated when blankFillTest is present, which the validator
 * requires exactly when answerSafety.basis is grammatical_constraint or semantic_incompatibility --
 * the two bases where a single "correct" answer is an honest, checkable fact.
 * register_or_frequency and speaker_intent_or_impression discriminations have no blankFillTest by
 * design (both words are correct there) and need a differently-framed question type
 * (register-choice / impression-choice), not this blank-fill generator.
 */
import type { GeneratedQuestion, QuestionOption } from '../../../stage10/src/types.js';
import { mulberry32, shuffle } from '../../../stage10/src/rng.js';
import type { EnrichedSense, SynonymDiscrimination } from '../types.js';

export type DiscriminationQuestionType = 'synonym_meaning_discrimination';

const DEFAULT_INSTRUCTION = 'Choose the word that correctly completes the sentence';
const NEUTRAL_INSTRUCTION = 'Choose the word that fits this context';

/** The default instruction contains the word "sentence"; when an option is that word (e.g. the
 * headword "sentence"), the instruction would show the answer, so a wording without it is used. */
function instructionFor(...optionSpellings: string[]): string {
  const instructionWords = new Set(DEFAULT_INSTRUCTION.toLowerCase().split(' '));
  return optionSpellings.some((o) => instructionWords.has(o.toLowerCase())) ? NEUTRAL_INSTRUCTION : DEFAULT_INSTRUCTION;
}

export function generateSynonymDiscrimination(
  headwordId: string,
  headwordSpelling: string,
  sense: EnrichedSense,
  discrimination: SynonymDiscrimination,
  seed: number
): GeneratedQuestion | null {
  const test = discrimination.blankFillTest;
  if (!test) return null; // no safe single-answer blank-fill test exists for this discrimination (register/impression-based -- needs a different question type)
  if (!test.sentence.includes('____')) return null; // malformed data -- never guess where the blank should go

  const correctSpelling = test.correctSpelling;
  const incorrectSpelling = correctSpelling === headwordSpelling ? discrimination.otherSpelling : headwordSpelling;

  const rand = mulberry32(seed);
  const options: QuestionOption[] = shuffle(
    [
      { id: 'correct', label: correctSpelling, isCorrect: true, basis: discrimination.answerSafety.rationale },
      { id: 'incorrect', label: incorrectSpelling, isCorrect: false, basis: `confusable/near-synonym: ${discrimination.sharedMeaning}` },
      ...(discrimination.additionalDistractors ?? []).map((label, i) => ({
        id: `distractor${i}`,
        label,
        isCorrect: false,
        basis: `does not fit this specific sentence`,
      })),
    ],
    rand
  );

  return {
    questionId: `${headwordId.slice(0, 12)}-synonym_meaning_discrimination-${sense.senseId.slice(0, 16)}-${seed}`,
    templateId: 'synonym_meaning_discrimination.v1',
    headwordId,
    senseId: sense.senseId,
    questionType: 'synonym_meaning_discrimination' as unknown as GeneratedQuestion['questionType'],
    prompt: `${instructionFor(correctSpelling, incorrectSpelling)}: "${test.sentence}"`,
    options,
    correctAnswer: correctSpelling,
    acceptedAnswers: [correctSpelling],
    explanation: `${discrimination.sharedMeaning} ${discrimination.distinction}`,
    difficultyIndicators: { senseCount: 1, exampleCount: 1, hasCollocationEvidence: sense.naturalCollocations.length > 0 },
    requiredMastery: 'recall_ready',
    validationStatus: 'ready',
    provenance: { source: ['stage14.sense_enrichment', 'editorial_authored'] },
    generationSeed: seed,
    answerMode: 'multiple_choice',
  };
}

/** Generates one discrimination question per synonymDiscrimination entry that has a usable
 * blankFillTest -- used by the sample/report scripts to show real output for a word. */
export function generateAllForSense(headwordId: string, headwordSpelling: string, sense: EnrichedSense, seedBase: number): GeneratedQuestion[] {
  const out: GeneratedQuestion[] = [];
  sense.synonymDiscriminations.forEach((disc, i) => {
    const q = generateSynonymDiscrimination(headwordId, headwordSpelling, sense, disc, seedBase + i);
    if (q) out.push(q);
  });
  return out;
}
