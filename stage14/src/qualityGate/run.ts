/** Runs the quality gate over the current pool (Core220) or an expansion batch.
 *
 *   npx tsx src/qualityGate/run.ts                       # Core220 (bundle + data/enrichment)
 *   npx tsx src/qualityGate/run.ts --batch expansion_b01 # an expansion batch
 *
 * Writes output/quality_gate_<name>.json; exits 1 when any served question has an issue.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Card } from '../../../stage10/src/types.js';
import type { WordEnrichment } from '../types.js';
import { loadAllEnrichment } from '../enrichmentLoader.js';
import { gateWord, summarize } from './qualityGate.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO = join(ROOT, '..');

function main(): void {
  const i = process.argv.indexOf('--batch');
  const batch = i >= 0 ? process.argv[i + 1] : null;
  let cards: Record<string, Card>;
  let words: WordEnrichment[];
  if (batch) {
    const dir = join(ROOT, 'data', 'expansion', 'batches', batch);
    cards = JSON.parse(readFileSync(join(dir, 'cards.json'), 'utf-8')).cards;
    words = JSON.parse(readFileSync(join(dir, 'enrichment.json'), 'utf-8')).words;
  } else {
    cards = JSON.parse(readFileSync(join(REPO, 'stage10', 'data', 'core220_bundle.json'), 'utf-8')).cards;
    words = Array.from(loadAllEnrichment().values());
  }
  const getCard = (h: string) => cards[h];
  const results = words.filter((w) => cards[w.headwordId]).map((w) => gateWord(w, cards[w.headwordId]!, getCard));
  const summary = summarize(results);
  const failing = results.flatMap((r) => r.senses.filter((s) => !s.passed).map((s) => ({ spelling: r.spelling, senseId: s.senseId, deepTypes: s.deepTypes, issues: s.issues })));
  const name = batch ?? 'core220';
  const out = join(ROOT, 'output', `quality_gate_${name}.json`);
  writeFileSync(out, JSON.stringify({ summary, failing, results }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  console.log(`failing senses: ${failing.length} -> ${out}`);
  for (const f of failing.slice(0, 15)) console.log(`  ${f.spelling} ${f.senseId.split('::').pop()} deep=[${f.deepTypes.join(',')}] issues=${f.issues.map((x) => `${x.kind}:${x.questionType}:${x.detail}`).join(' | ')}`);
  if (summary.issues.spoiler + summary.issues.mismatch + summary.issues.broken > 0) process.exitCode = 1;
  void existsSync;
}

main();
