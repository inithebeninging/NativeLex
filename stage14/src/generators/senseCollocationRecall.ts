/** Stage 14: real linguistic fix for the production (slot 10) generator. "단순 동시 출현을 연어로
 * 인정하지 말고 문법적 결합 관계와 학습 의미가 일치해야 한다. 모든 산출 문제에 실제 sense_id를 연결하고
 * candidate 상태의 출제를 금지하라."
 *
 * The earlier collocationRecall.ts used Stage10's RAW, auto-extracted head/dependent
 * co-occurrence statistics (card.usage.collocations) -- confirmed by audit to contain real
 * grammatical/parser noise, not genuine teachable collocations: (affect, he) and (affect, she)
 * are pronoun-case errors (never "affect he" in real grammatical English -- only "affect him"),
 * (appreciate, it)/(accept, it) are contentless pronoun objects that teach nothing distinctive
 * about the word, and (bear, in) is a bare fragment of the fixed idiom "bear in mind" missing its
 * required complement. All of these are "simple co-occurrence", exactly what this task forbids.
 * It also always carried senseId: 'candidate' -- also now forbidden for production.
 *
 * This generator uses ONLY Stage14's own editorially-reviewed EnrichedSense.naturalCollocations
 * (real, grammatically well-formed, sense-specific phrases authored for teaching, e.g. "bear in
 * mind", "accept an offer") and requires the EXACT phrase to be found verbatim in a REAL Stage10
 * corpus example sentence (card.usage.examples) before ever generating a question -- this is both
 * a real grammatical-adjacency guarantee (the words are TOGETHER as an actual phrase, not just
 * co-occurring anywhere in a sentence) and a real meaning guarantee (the phrase was authored FOR
 * this specific sense). Every question carries the sense's REAL senseId. Measured real coverage:
 * 21/56 real enriched senses have at least one phrase that is both editorially-reviewed AND
 * verbatim-present in a real corpus example (see scripts/audit notes) -- narrower than the old
 * generator's unverified 17/50, but every single one of those 21 is now genuinely grounded on
 * all three axes (grammar, meaning, real sense_id), not just "two tokens appear somewhere in the
 * same sentence."
 */
import type { Card, GeneratedQuestion } from '../../../stage10/src/types.js';
import type { EnrichedSense } from '../types.js';

function revealHint(word: string): string {
  if (word.length <= 2) return `${word[0]}${'_'.repeat(word.length - 1)}`;
  return `${word[0]}${'_'.repeat(word.length - 1)} (${word.length} letters)`;
}

/** Regular-English surface-form tolerance for a NON-headword word in a collocation phrase (e.g.
 * editorial "remain stationary" matching real corpus "remained stationary", or "ambiguous
 * sentence" matching real "ambiguous sentences"). These are only extra alternatives offered to the
 * matcher -- an alternative that never actually occurs in real text (e.g. an irregular-verb
 * guess like "taked") is simply never matched, so this only ever widens what real, verbatim
 * corpus text can ground a question on; it never fabricates or asserts a form as correct. */
function regularSuffixAlternatives(word: string): string[] {
  const alts = new Set([word]);
  alts.add(`${word}s`);
  if (/[sxz]$|[cs]h$/i.test(word)) alts.add(`${word}es`);
  if (/[^aeiou]y$/i.test(word)) alts.add(`${word.slice(0, -1)}ies`);
  if (/e$/i.test(word)) {
    alts.add(`${word.slice(0, -1)}ing`);
    alts.add(`${word}d`);
  } else {
    alts.add(`${word}ing`);
    alts.add(`${word}ed`);
  }
  return [...alts];
}

/** Builds a regex that matches the editorial phrase verbatim in real text, with the headword's
 * OWN word position captured separately (as group 1) so it alone -- never the rest of the
 * phrase -- can be blanked. The headword position tolerates its own known real inflections;
 * other words in the phrase tolerate regular-English surface variation (see above). Returns null
 * if the phrase doesn't actually contain the headword as one of its own words (can't safely
 * identify what to blank). */
function buildPhrasePattern(phrase: string, headwordForms: string[]): RegExp | null {
  const words = phrase.split(/\s+/).filter(Boolean);
  const headIdx = words.findIndex((w) => headwordForms.some((f) => f.toLowerCase() === w.toLowerCase()));
  if (headIdx === -1) return null;
  const parts = words.map((w, i) => {
    if (i === headIdx) {
      const alt = headwordForms.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
      return `(${alt})`;
    }
    const alt = regularSuffixAlternatives(w)
      .map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|');
    return `(?:${alt})`;
  });
  return new RegExp(`\\b${parts.join('\\s+')}\\b`, 'i');
}

export function generateSenseCollocationRecall(headwordId: string, spelling: string, sense: EnrichedSense, card: Card, seed: number): GeneratedQuestion | null {
  const forms = [spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];

  for (const nc of sense.naturalCollocations) {
    const pattern = buildPhrasePattern(nc.phrase, forms);
    if (!pattern) continue;

    for (const example of card.usage.examples) {
      if (!example.text) continue;
      const m = pattern.exec(example.text);
      if (!m) continue;

      const matchedForm = m[1]!;
      const headStart = m.index + m[0].indexOf(matchedForm);
      const headEnd = headStart + matchedForm.length;
      const blanked = example.text.slice(0, headStart) + '____' + example.text.slice(headEnd);

      return {
        questionId: `${headwordId.slice(0, 12)}-collocation_recall-${sense.senseId.slice(0, 16)}-${seed}`,
        templateId: 'sense_collocation_recall.v1',
        headwordId,
        senseId: sense.senseId,
        questionType: 'collocation_recall' as unknown as GeneratedQuestion['questionType'],
        prompt: `실제 문장의 빈칸에 들어갈 단어를 입력하세요 (힌트: ${revealHint(matchedForm)}): "${blanked}"`,
        correctAnswer: matchedForm.toLowerCase(),
        acceptedAnswers: Array.from(new Set([matchedForm.toLowerCase(), spelling.toLowerCase()])),
        explanation: `실제 원문의 연어 표현: "${nc.phrase}" (${nc.source})`,
        difficultyIndicators: { senseCount: 1, exampleCount: sense.contextExamples.length, hasCollocationEvidence: true },
        requiredMastery: 'usage_ready',
        validationStatus: 'ready',
        provenance: { source: ['stage14.sense_enrichment.naturalCollocations', 'stage9.cards.usage.examples'] },
        generationSeed: seed,
        answerMode: 'typed_word',
      };
    }
  }
  return null;
}
