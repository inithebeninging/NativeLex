/** Stage 13: browser-side loader for Stage14's sense-enrichment data, mirroring
 * browserContentLoader.ts's fetch-based replacement for a Node readFileSync loader. The data
 * itself is produced read-only from stage14/data/enrichment/ by scripts/prepare_assets.mjs into
 * one flat {headwordId: WordEnrichment} map -- browsers can't readdir a directory of batch files,
 * so the merge happens once at asset-prep time, not per request.
 */
import type { WordEnrichment } from '../../../stage14/src/types.js';
import { applyNuanceScales } from '../../../stage14/src/nuance/nuanceScale.js';
import { NUANCE_SCALES } from './nuanceScales.js';

let cached: Map<string, WordEnrichment> | null = null;

export async function loadEnrichmentMap(basePath = './data/enrichment/'): Promise<Map<string, WordEnrichment>> {
  if (cached) return cached;
  try {
    const res = await fetch(`${basePath}enrichment.json`);
    if (!res.ok) throw new Error(`enrichment fetch failed: ${res.status}`);
    const raw: Record<string, WordEnrichment> = await res.json();
    // Optional synonym-intensity fields for the few senses that have them (display only).
    cached = applyNuanceScales(new Map(Object.entries(raw)), NUANCE_SCALES);
  } catch {
    // Enrichment is additive content, not required for the app's core loop -- no enrichment
    // available (offline edge case, or a build that hasn't run prepare_assets.mjs) degrades to
    // "no words enriched yet", never a boot failure.
    cached = new Map();
  }
  return cached;
}
