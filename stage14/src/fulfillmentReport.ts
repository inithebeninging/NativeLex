/** Stage 14: measures how much of Pilot50 has real, validated enrichment so far, against the
 * full 50-word pool. Reports both a raw "core senses enriched / total senses in source" ratio
 * (which will look small for a while, since most of each word's long WordNet sense list is
 * intentionally never enriched) and a "words with at least one validated core sense" ratio,
 * which is the more honest progress signal for this task.
 */
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAllEnrichment } from './enrichmentLoader.js';
import { loadPilot50Bundle } from './pilot50Bundle.js';
import { validateEnrichment } from './enrichmentValidator.js';
import { generateSynonymDiscrimination } from './generators/synonymDiscrimination.js';
import { generateAllDiscriminationQuestions } from './generators/discriminationScenario.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE14_ROOT = join(__dirname, '..');

const enrichment = loadAllEnrichment();
const bundle = loadPilot50Bundle();
const issues = validateEnrichment(enrichment, bundle);

const allWords = Object.values(bundle.cards);
const totalWords = allWords.length;
const totalSensesInSource = allWords.reduce((sum, c) => sum + c.senses.length, 0);

const perWord = allWords.map((card) => {
  const e = enrichment.get(card.word.headword_id);
  return {
    headwordId: card.word.headword_id,
    spelling: card.word.spelling,
    totalSensesInSource: card.senses.length,
    coreSensesEnriched: e?.coreSenses.length ?? 0,
    enriched: !!e,
    validationIssues: issues.filter((i) => i.headwordId === card.word.headword_id).length,
  };
}).sort((a, b) => a.spelling.localeCompare(b.spelling));

const wordsEnriched = perWord.filter((w) => w.enriched && w.validationIssues === 0).length;
const totalCoreSensesEnriched = perWord.reduce((sum, w) => sum + w.coreSensesEnriched, 0);

// Multi-answer-safety / question-generation fulfillment: every synonymDiscrimination entry
// should produce exactly one real question, of whichever type its answerSafety.basis actually
// supports (blank-fill for grammatical_constraint/semantic_incompatibility, register-choice or
// impression-choice for the other two) -- never a silent drop and never a strict blank-fill
// question for a basis that can't honestly guarantee one correct answer.
let totalDiscriminations = 0;
let questionsGenerated = 0;
const byQuestionType: Record<string, number> = {};
for (const word of enrichment.values()) {
  for (const sense of word.coreSenses) {
    totalDiscriminations += sense.synonymDiscriminations.length;
    const questions = generateAllDiscriminationQuestions(word.headwordId, word.spelling, sense, 1, generateSynonymDiscrimination);
    questionsGenerated += questions.length;
    for (const q of questions) {
      byQuestionType[q.questionType] = (byQuestionType[q.questionType] ?? 0) + 1;
    }
  }
}

const report = {
  measuredAtUtc: new Date().toISOString(),
  scope: 'Pilot50 (50 words) -- Beta600 expansion explicitly deferred until this batch is approved',
  wordsEnrichedAndValidated: wordsEnriched,
  totalWords,
  wordFulfillmentRate: Math.round((wordsEnriched / totalWords) * 1000) / 1000,
  totalCoreSensesEnriched,
  totalSensesInSource,
  rawSenseCoverageRatio: Math.round((totalCoreSensesEnriched / totalSensesInSource) * 1000) / 1000,
  rawSenseCoverageRatioCaveat: 'This ratio looks small by design -- most words have many rare/technical WordNet senses (e.g. arrest has 20, light has 110) that are intentionally excluded per-word with a documented rationale, not left unenriched by oversight. "wordFulfillmentRate" (at least one validated core sense per word) is the more meaningful progress signal for this task.',
  validationIssuesTotal: issues.length,
  discriminationQuestionFulfillment: {
    totalDiscriminations,
    questionsGenerated,
    fulfillmentRate: totalDiscriminations === 0 ? null : Math.round((questionsGenerated / totalDiscriminations) * 1000) / 1000,
    byQuestionType,
    note: 'Every synonymDiscrimination should yield exactly one question, of the type its answerSafety.basis actually supports -- a rate below 1.0 means some discrimination is missing its required blankFillTest/registerChoice/impressionChoice scenario.',
  },
  perWord,
};

writeFileSync(join(STAGE14_ROOT, 'output', 'fulfillment_report.json'), JSON.stringify(report, null, 2));
console.log(`fulfillment_report.json written -- ${wordsEnriched}/${totalWords} words enriched+validated (${(report.wordFulfillmentRate * 100).toFixed(1)}%), ${totalCoreSensesEnriched} core senses total`);
