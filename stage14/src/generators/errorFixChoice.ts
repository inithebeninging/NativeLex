/** Stage 14: "오류 교정 선택" -- shows the learner TWO full sentences, one the real, verified
 * corpus original and one with exactly ONE word substituted (the same preposition/collocate
 * `collocationDiscriminations` already authors a wrong partner for) to create a genuinely
 * ungrammatical version, and asks which one sounds natural. Reuses the SAME authored, safety-
 * reviewed {correctPhrase, wrongPhrase, whyWrong} pairs as collocationDiscrimination.ts and
 * prepositionBlank.ts -- no new, unverified content is authored for this template.
 *
 * The wrong sentence is built by substituting ONLY the differing word inside the real matched
 * span, so every other word keeps its real, original surface form (inflection, capitalization,
 * punctuation) verbatim from the corpus -- never a rewritten or paraphrased sentence.
 *
 * There is no blank here (both options show the full sentence), so the Span Validator's
 * "answer must not leak elsewhere" half does not apply (the word is SUPPOSED to be visible in
 * context) -- only its other half, span/answer consistency, is relevant, and is checked directly
 * below rather than through that shared helper (which is written for blank-style questions).
 */
import type { Card, GeneratedQuestion, QuestionOption } from '../../../stage10/src/types.js';
import { mulberry32, shuffle } from '../../../stage10/src/rng.js';
import type { EnrichedSense } from '../types.js';
import { findSingleWordDiff } from './collocationDiff.js';

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFullPhrasePattern(phrase: string): RegExp {
  const words = phrase.split(/\s+/).filter(Boolean).map(escapeRe);
  return new RegExp(`\\b${words.join('\\s+')}\\b`, 'i');
}

export function generateErrorFixChoice(
  headwordId: string,
  spelling: string,
  sense: EnrichedSense,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const rand = mulberry32(seed);

  for (const cd of sense.collocationDiscriminations ?? []) {
    const diff = findSingleWordDiff(cd.correctPhrase, cd.wrongPhrase);
    if (!diff) continue;

    const pattern = buildFullPhrasePattern(cd.correctPhrase);
    for (const example of card.usage.examples) {
      if (!example.text) continue;
      const m = pattern.exec(example.text);
      if (!m) continue;

      const localIdx = m[0].toLowerCase().indexOf(diff.correctWord.toLowerCase());
      if (localIdx === -1) continue; // defensive: the differing word isn't actually inside the matched span
      const start = m.index + localIdx;
      const end = start + diff.correctWord.length;
      if (example.text.slice(start, end).toLowerCase() !== diff.correctWord.toLowerCase()) continue; // span/answer consistency

      const correctSentence = example.text;
      const wrongSentence = example.text.slice(0, start) + diff.wrongWord + example.text.slice(end);

      const options: QuestionOption[] = shuffle(
        [
          { id: 'correct', label: correctSentence, isCorrect: true, basis: sense.groundingNotes },
          { id: 'wrong', label: wrongSentence, isCorrect: false, basis: cd.whyWrong },
        ],
        rand
      );

      return {
        questionId: `${headwordId.slice(0, 12)}-error_fix_choice-${sense.senseId.slice(0, 16)}-${seed}`,
        templateId: 'error_fix_choice.v1',
        headwordId,
        senseId: sense.senseId,
        questionType: 'error_fix_choice' as unknown as GeneratedQuestion['questionType'],
        prompt: '다음 중 자연스러운 문장을 고르세요.',
        options,
        correctAnswer: correctSentence,
        acceptedAnswers: [correctSentence],
        explanation: cd.whyWrong,
        sentenceId: example.sentence_id,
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
