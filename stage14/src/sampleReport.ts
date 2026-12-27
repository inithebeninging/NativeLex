/** Stage 14: produces real sample questions (not illustrations -- actual GeneratedQuestion
 * objects from the real generator, built from the real authored enrichment data) for every
 * synonymDiscrimination across the full enriched word set. This is the "문제 예시" deliverable.
 */
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAllEnrichment } from './enrichmentLoader.js';
import { generateSynonymDiscrimination } from './generators/synonymDiscrimination.js';
import { generateAllDiscriminationQuestions } from './generators/discriminationScenario.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE14_ROOT = join(__dirname, '..');

const enrichment = loadAllEnrichment();

const allQuestions: unknown[] = [];
for (const word of enrichment.values()) {
  for (const sense of word.coreSenses) {
    const questions = generateAllDiscriminationQuestions(word.headwordId, word.spelling, sense, 1, generateSynonymDiscrimination);
    for (const q of questions) {
      allQuestions.push({
        word: word.spelling,
        senseGloss: sense.coreGlossShort,
        questionId: q.questionId,
        questionType: q.questionType,
        prompt: q.prompt,
        options: q.options?.map((o) => ({ label: o.label, isCorrect: o.isCorrect })),
        correctAnswer: q.correctAnswer,
        explanation: q.explanation,
      });
    }
  }
}

writeFileSync(join(STAGE14_ROOT, 'output', 'sample_questions.json'), JSON.stringify(allQuestions, null, 2));
console.log(`sample_questions.json written -- ${allQuestions.length} real questions generated from ${enrichment.size} enriched words`);
for (const q of allQuestions as Array<{ word: string; prompt: string; options: Array<{ label: string }> }>) {
  console.log(`\n[${q.word}] ${q.prompt}`);
  console.log(`  options: ${q.options.map((o) => o.label).join(' / ')}`);
}
