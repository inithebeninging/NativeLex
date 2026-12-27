/** Stage 14: Node-side loader for config/masterySignals.json. A browser-side fetch-based twin
 * lives in Stage13 (browserMasterySignalConfigLoader.ts), mirroring every other Stage14 config's
 * Node/browser split (enrichmentLoader.ts / browserEnrichmentLoader.ts etc.).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MasterySignalConfig } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(__dirname, '..', '..', 'config', 'masterySignals.json');

interface RawMasterySignalConfig {
  deepening_types: string[];
  direct_retrieval_types: string[];
  simple_types: string[];
  delayed_recall_checkpoint_days: number[];
  required_deepening_type_count: number;
}

function toConfig(raw: RawMasterySignalConfig): MasterySignalConfig {
  return {
    deepeningTypes: new Set(raw.deepening_types),
    directRetrievalTypes: new Set(raw.direct_retrieval_types),
    simpleTypes: new Set(raw.simple_types),
    delayedRecallCheckpointDays: raw.delayed_recall_checkpoint_days,
    requiredDeepeningTypeCount: raw.required_deepening_type_count,
  };
}

export function loadMasterySignalConfig(path: string = CONFIG_PATH): MasterySignalConfig {
  const raw: RawMasterySignalConfig = JSON.parse(readFileSync(path, 'utf-8'));
  return toConfig(raw);
}
