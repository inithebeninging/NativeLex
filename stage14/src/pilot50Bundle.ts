/** Stage 14: read-only loader for Stage10's existing Pilot50 bundle -- same file every prior
 * stage has read from, never copied or modified. Used to cross-reference enrichment content
 * against the REAL senses/definitions so authored content can never silently drift from them.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUNDLE_PATH = join(__dirname, '..', '..', 'stage10', 'data', 'nativelex_bundle.json');

export interface Pilot50Sense {
  sense_id: string;
  pos: string | null;
  english_definition: string;
  korean_gloss: string | null;
}

export interface Pilot50Card {
  word: { headword_id: string; spelling: string; pos_list: string[]; inflections_and_derivatives: Array<{ headword_id: string; spelling: string }> };
  senses: Pilot50Sense[];
}

export interface Pilot50Bundle {
  word_count: number;
  cards: Record<string, Pilot50Card>;
}

let cached: Pilot50Bundle | null = null;

export function loadPilot50Bundle(): Pilot50Bundle {
  if (!cached) {
    cached = JSON.parse(readFileSync(BUNDLE_PATH, 'utf-8'));
  }
  return cached!;
}
