/** Loads the phrase-of-the-day set prepared by scripts/prepare_assets.mjs. A missing or broken
 * file just means no phrase card -- never an error for the rest of the app. */
import type { DailyPhraseSet } from '../../../stage14/src/phrases/phraseOfDay.js';

let cached: DailyPhraseSet | null | undefined;

export async function loadDailyPhrases(basePath = './data/phrases/'): Promise<DailyPhraseSet | null> {
  if (cached !== undefined) return cached;
  try {
    const res = await fetch(`${basePath}phrases_daily.json`);
    if (!res.ok) throw new Error(`phrases fetch failed: ${res.status}`);
    cached = (await res.json()) as DailyPhraseSet;
  } catch {
    cached = null;
  }
  return cached;
}
