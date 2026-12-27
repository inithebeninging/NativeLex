/** Stage 13: browser-side fetch-based twin of Stage14's masterySignalConfigLoader.ts. */
import type { MasterySignalConfig } from '../../../stage14/src/mastery/types.js';

interface RawMasterySignalConfig {
  deepening_types: string[];
  direct_retrieval_types: string[];
  simple_types: string[];
  delayed_recall_checkpoint_days: number[];
  required_deepening_type_count: number;
}

let cached: MasterySignalConfig | null = null;

export async function loadMasterySignalConfig(path = './config/masterySignals.json'): Promise<MasterySignalConfig> {
  if (cached) return cached;
  const res = await fetch(path);
  if (!res.ok) throw new Error(`masterySignals.json fetch failed: ${res.status}`);
  const raw: RawMasterySignalConfig = await res.json();
  cached = {
    deepeningTypes: new Set(raw.deepening_types),
    directRetrievalTypes: new Set(raw.direct_retrieval_types),
    simpleTypes: new Set(raw.simple_types),
    delayedRecallCheckpointDays: raw.delayed_recall_checkpoint_days,
    requiredDeepeningTypeCount: raw.required_deepening_type_count,
  };
  return cached;
}
