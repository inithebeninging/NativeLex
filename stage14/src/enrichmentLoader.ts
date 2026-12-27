/** Stage 14: loads the additive enrichment JSON files (never touches Stage9/10 data) into a
 * Map keyed by headwordId. Node-only (readFileSync) -- a browser-facing loader can be added
 * later the same way Stage13 added browserContentLoader.ts for Stage10's data.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WordEnrichment } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENRICHMENT_DIR = join(__dirname, '..', 'data', 'enrichment');

interface EnrichmentBatchFile {
  schemaVersion: string;
  batchLabel: string;
  words: WordEnrichment[];
}

export function loadAllEnrichment(): Map<string, WordEnrichment> {
  const map = new Map<string, WordEnrichment>();
  const files = readdirSync(ENRICHMENT_DIR).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    const batch: EnrichmentBatchFile = JSON.parse(readFileSync(join(ENRICHMENT_DIR, file), 'utf-8'));
    for (const word of batch.words) {
      if (map.has(word.headwordId)) {
        throw new Error(`duplicate enrichment for headwordId ${word.headwordId} (word ${word.spelling}) -- found in ${file}`);
      }
      map.set(word.headwordId, word);
    }
  }
  return map;
}
