/** Stage 14: a second, CORPUS-STATISTICS-BACKED strategy for the same `collocation_recall`
 * question type as senseCollocationRecall.ts's editorial one -- tried as a FALLBACK after it,
 * never instead of it, since the editorial phrases remain the most carefully reviewed source.
 * Exists because editorial authoring only covers a fraction of Pilot50's senses; this widens
 * coverage using Stage7's own raw head/dependent co-occurrence stats (card.usage.collocations),
 * but ONLY the slice of that data this project has NOT already banned: #176 found real
 * grammatical noise in `verb_dobj` specifically (bare-pronoun "direct objects" that are actually
 * mis-parsed SUBJECTS, e.g. "arrest he" from a relative clause -- confirmed still present in the
 * raw bundle, 22 such pairs across Pilot50, all exclusively under verb_dobj). `verb_dobj` is
 * excluded entirely here; only the five POS patterns confirmed grammatical regardless of lexical
 * choice are used (verb+preposition, noun+preposition, verb+particle, adjective+noun,
 * adverb+adjective), each rendered in its own real surface word order (the raw {head, dependent}
 * pair's order is NOT always the real English word order -- "adj_noun"/"adv_adj" need the
 * dependent FIRST, e.g. "new address", not "address new").
 *
 * "고신뢰도(PMI + 품사 패턴)": `confidence === 'high'` is this project's own PMI-derived (logdice)
 * confidence tier; combined with the POS-pattern allowlist above, this is the stricter two-part
 * filter that avoids reintroducing the banned verb_dobj noise. Every candidate must still be
 * found VERBATIM, adjacent, in a real corpus example sentence and pass the Span Validator before
 * a question is ever built -- raw co-occurrence statistics alone are never enough.
 *
 * Carries the Sense Lock contract like every Stage14 generator: requires an already-resolved
 * `sense`, never a raw/candidate one, and always stamps the question with `sense.senseId`.
 */
import type { Card, GeneratedQuestion } from '../../../stage10/src/types.js';
import { mulberry32, shuffle } from '../../../stage10/src/rng.js';
import type { EnrichedSense } from '../types.js';
import { validateBlankSpan } from './spanValidator.js';

function revealHint(word: string): string {
  if (word.length <= 2) return `${word[0]}${'_'.repeat(word.length - 1)}`;
  return `${word[0]}${'_'.repeat(word.length - 1)} (${word.length} letters)`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** pattern_type -> real English surface order. 'head_first' means "<headword> <dependent>"
 * (verb+prep, noun+prep, verb+particle); 'dependent_first' means "<dependent> <headword>"
 * (adjective/adverb modifiers, which precede what they modify in English). */
const SAFE_PATTERNS: Record<string, 'head_first' | 'dependent_first'> = {
  verb_prep: 'head_first',
  noun_prep: 'head_first',
  verb_particle: 'head_first',
  adj_noun: 'dependent_first',
  adv_adj: 'dependent_first',
};

function buildPattern(headForms: string[], dependent: string, order: 'head_first' | 'dependent_first'): RegExp {
  const headAlt = headForms.map(escapeRe).join('|');
  const dep = escapeRe(dependent);
  return order === 'head_first'
    ? new RegExp(`\\b(${headAlt})\\b\\s+\\b${dep}\\b`, 'i')
    : new RegExp(`\\b${dep}\\b\\s+\\b(${headAlt})\\b`, 'i');
}

export function generateCollocationRecallFromCorpus(
  headwordId: string,
  spelling: string,
  sense: EnrichedSense,
  card: Card,
  seed: number
): GeneratedQuestion | null {
  const headForms = [spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];
  const rand = mulberry32(seed);

  const eligible = card.usage.collocations.filter(
    (c) => c.confidence === 'high' && c.pattern_type in SAFE_PATTERNS && c.head.toLowerCase() === spelling.toLowerCase()
  );
  const ranked = [...eligible].sort((a, b) => (b.logdice ?? 0) - (a.logdice ?? 0));
  // Shuffle (seeded, reproducible) so repeated calls for the same word don't always serve the
  // exact same highest-logdice pair every time -- real variety, not just the single top stat.
  const candidates = shuffle(ranked, rand);

  for (const colloc of candidates) {
    const order = SAFE_PATTERNS[colloc.pattern_type]!;
    const pattern = buildPattern(headForms, colloc.dependent, order);

    for (const example of card.usage.examples) {
      if (!example.text) continue;
      const m = pattern.exec(example.text);
      if (!m) continue;

      const matchedForm = m[1]!;
      const headStart = m.index + m[0].indexOf(matchedForm);
      const headEnd = headStart + matchedForm.length;
      if (!validateBlankSpan(example.text, { start: headStart, end: headEnd }, matchedForm)) continue;

      const blanked = example.text.slice(0, headStart) + '____' + example.text.slice(headEnd);
      // Another form of the answer left elsewhere in the sentence (e.g. "squares") would give it away.
      if (blanked.toLowerCase().includes(spelling.toLowerCase()) || blanked.toLowerCase().includes(matchedForm.toLowerCase())) continue;
      const phrase = order === 'head_first' ? `${spelling} ${colloc.dependent}` : `${colloc.dependent} ${spelling}`;

      return {
        questionId: `${headwordId.slice(0, 12)}-collocation_recall-${sense.senseId.slice(0, 16)}-corpus-${seed}`,
        templateId: 'collocation_recall_corpus.v1',
        headwordId,
        senseId: sense.senseId,
        questionType: 'collocation_recall' as unknown as GeneratedQuestion['questionType'],
        prompt: `실제 문장의 빈칸에 들어갈 단어를 입력하세요 (힌트: ${revealHint(matchedForm)}): "${blanked}"`,
        correctAnswer: matchedForm.toLowerCase(),
        acceptedAnswers: Array.from(new Set([matchedForm.toLowerCase(), spelling.toLowerCase()])),
        explanation: `실제 원문의 연어 표현: "${phrase}" (logDice=${colloc.logdice ?? 'n/a'}, 신뢰도=${colloc.confidence}, 패턴=${colloc.pattern_type})`,
        difficultyIndicators: { senseCount: 1, exampleCount: sense.contextExamples.length, hasCollocationEvidence: true },
        requiredMastery: 'usage_ready',
        validationStatus: 'ready',
        provenance: { source: ['stage7.collocations (high-confidence, safe POS pattern)', 'stage9.cards.usage.examples'] },
        generationSeed: seed,
        answerMode: 'typed_word',
      };
    }
  }
  return null;
}
