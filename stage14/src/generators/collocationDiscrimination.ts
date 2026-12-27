/** Stage 14: slot 6's "Collocation·Chunk 변별" -- a genuine discrimination between the sense's
 * own correct collocation and an authored WRONG partner, grounded in a real corpus sentence.
 *
 * Deliberately scoped narrower than `naturalCollocations` itself: most noun/adjective
 * collocations ("ambiguous sentence", "new paradigm") don't have a safely "only one right
 * answer" wrong partner -- a different noun/adjective is usually just a different valid
 * collocation, not an incorrect one, which would reintroduce the exact multi-correct-answer risk
 * this project has repeatedly audited against. `collocationDiscriminations` is authored only for
 * patterns where the wrong partner is unambiguously ungrammatical for this exact sense (mainly
 * verb/adjective + preposition selection, e.g. "lead to" vs "lead for") -- see
 * `stage14/data/enrichment/*.json` for the authored entries and their individual rationale.
 *
 * Every question still requires the correctPhrase to be verbatim-present in a real Stage10
 * corpus example (same grounding discipline as senseCollocationRecall.ts) before it is ever
 * generated -- never a bare multiple-choice over two invented strings.
 */
import type { Card, GeneratedQuestion, QuestionOption } from '../../../stage10/src/types.js';
import { mulberry32, shuffle } from '../../../stage10/src/rng.js';
import type { EnrichedSense } from '../types.js';

function buildFullPhrasePattern(phrase: string): RegExp {
  const words = phrase.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`\\b${words.join('\\s+')}\\b`, 'i');
}

export function generateCollocationDiscrimination(headwordId: string, spelling: string, sense: EnrichedSense, card: Card, seed: number): GeneratedQuestion | null {
  for (const cd of sense.collocationDiscriminations ?? []) {
    const pattern = buildFullPhrasePattern(cd.correctPhrase);
    for (const example of card.usage.examples) {
      if (!example.text) continue;
      const m = pattern.exec(example.text);
      if (!m) continue;

      const blanked = example.text.slice(0, m.index) + '____' + example.text.slice(m.index + m[0].length);
      const rand = mulberry32(seed);
      const options: QuestionOption[] = shuffle(
        [
          { id: 'correct', label: cd.correctPhrase, isCorrect: true, basis: sense.groundingNotes },
          { id: 'wrong', label: cd.wrongPhrase, isCorrect: false, basis: cd.whyWrong },
        ],
        rand
      );

      return {
        questionId: `${headwordId.slice(0, 12)}-collocation_discrimination-${sense.senseId.slice(0, 16)}-${seed}`,
        templateId: 'sense_collocation_discrimination.v1',
        headwordId,
        senseId: sense.senseId,
        questionType: 'collocation_discrimination' as unknown as GeneratedQuestion['questionType'],
        prompt: `빈칸에 들어갈 올바른 표현을 고르세요: "${blanked}"`,
        options,
        correctAnswer: cd.correctPhrase,
        acceptedAnswers: [cd.correctPhrase],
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
