/** Stage 14: blanks ONLY the preposition inside a real, verified "<target word> + preposition"
 * collocation -- a narrower, more targeted twin of collocationDiscrimination.ts's whole-phrase
 * blank, for the specific (and most frequent, in this content) case where what actually
 * distinguishes the correct phrase from the authored wrong one is a single preposition. Reuses
 * the SAME authored, safety-reviewed `collocationDiscriminations` pairs -- no new, unverified
 * content is authored for this template. 4-option multiple choice: the real correct preposition,
 * the authored wrong one (with its real `whyWrong` rationale attached), plus filler prepositions
 * from a small closed class, so the option set stays unambiguous (never two defensibly-correct
 * prepositions in the same set).
 */
import type { Card, GeneratedQuestion, QuestionOption } from '../../../stage10/src/types.js';
import { mulberry32, shuffle } from '../../../stage10/src/rng.js';
import type { EnrichedSense } from '../types.js';
import { validateBlankSpan } from './spanValidator.js';
import { findSingleWordDiff, isPreposition, PREPOSITIONS } from './collocationDiff.js';

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFullPhrasePattern(phrase: string): RegExp {
  const words = phrase.split(/\s+/).filter(Boolean).map(escapeRe);
  return new RegExp(`\\b${words.join('\\s+')}\\b`, 'i');
}

export function generatePrepositionBlank(
  headwordId: string,
  spelling: string,
  sense: EnrichedSense,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const rand = mulberry32(seed);

  for (const cd of sense.collocationDiscriminations ?? []) {
    const diff = findSingleWordDiff(cd.correctPhrase, cd.wrongPhrase);
    if (!diff || !isPreposition(diff.correctWord)) continue; // scoped to preposition-only diffs

    const pattern = buildFullPhrasePattern(cd.correctPhrase);
    for (const example of card.usage.examples) {
      if (!example.text) continue;
      const m = pattern.exec(example.text);
      if (!m) continue;

      const prepRe = new RegExp(`\\b${escapeRe(diff.correctWord)}\\b`, 'i');
      const prepMatch = prepRe.exec(m[0]);
      if (!prepMatch) continue;
      const prepStart = m.index + prepMatch.index;
      const prepEnd = prepStart + prepMatch[0].length;
      if (!validateBlankSpan(example.text, { start: prepStart, end: prepEnd }, prepMatch[0])) continue;

      const blanked = example.text.slice(0, prepStart) + '____' + example.text.slice(prepEnd);
      const correctLabel = prepMatch[0].toLowerCase();
      const wrongLabel = diff.wrongWord.toLowerCase();
      const fillers = [...PREPOSITIONS].filter((p) => p !== correctLabel && p !== wrongLabel);
      const chosenWrong = [wrongLabel, ...shuffle(fillers, rand).slice(0, 2)];
      const options: QuestionOption[] = shuffle(
        [
          { id: 'correct', label: correctLabel, isCorrect: true },
          ...chosenWrong.map((w, i) => ({
            id: `wrong${i}`,
            label: w,
            isCorrect: false,
            basis: w === wrongLabel ? cd.whyWrong : undefined,
          })),
        ],
        rand
      );

      return {
        questionId: `${headwordId.slice(0, 12)}-preposition_blank-${sense.senseId.slice(0, 16)}-${seed}`,
        templateId: 'preposition_blank.v1',
        headwordId,
        senseId: sense.senseId,
        questionType: 'preposition_blank' as unknown as GeneratedQuestion['questionType'],
        prompt: `빈칸에 들어갈 전치사를 고르세요: "${blanked}"`,
        options,
        correctAnswer: correctLabel,
        acceptedAnswers: [correctLabel],
        explanation: cd.whyWrong,
        difficultyIndicators: { senseCount: 1, exampleCount: sense.contextExamples.length, hasCollocationEvidence: true },
        requiredMastery: 'usage_ready',
        validationStatus: 'ready',
        provenance: { source: ['stage14.sense_enrichment.collocationDiscriminations', 'stage9.cards.usage.examples'] },
        generationSeed: seed,
        answerMode: 'multiple_choice',
      };
    }
  }
  return null;
}
