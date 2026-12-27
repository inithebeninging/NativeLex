import type { MatchingPolicy } from '../../../stage12/src/myLexicon.js';
import type { LexiconStatus, LexiconType } from '../../../stage12/src/types.js';

interface RawLexiconPolicy {
  statusList: LexiconStatus[];
  typeList: LexiconType[];
  statusInitialWeight: Record<string, number>;
  matching: {
    exactSpellingSingleSenseConfidence: string;
    exactSpellingMultipleSenseConfidence: string;
    fuzzyMatchConfidence: string;
    noMatchConfidence: string;
    fuzzyMatchMaxEditDistance: number;
  };
  maxOriginalContextsStored: number;
}

let cached: RawLexiconPolicy | null = null;

export async function loadLexiconPolicy(path = './config/lexiconPolicy.json'): Promise<RawLexiconPolicy> {
  if (cached) return cached;
  const res = await fetch(path);
  if (!res.ok) throw new Error(`lexiconPolicy.json fetch failed: ${res.status}`);
  cached = await res.json();
  return cached!;
}

export async function buildMatchingPolicy(): Promise<MatchingPolicy> {
  const raw = await loadLexiconPolicy();
  return {
    exactSpellingSingleSenseConfidence: raw.matching.exactSpellingSingleSenseConfidence as MatchingPolicy['exactSpellingSingleSenseConfidence'],
    exactSpellingMultipleSenseConfidence: raw.matching.exactSpellingMultipleSenseConfidence as MatchingPolicy['exactSpellingMultipleSenseConfidence'],
    fuzzyMatchConfidence: raw.matching.fuzzyMatchConfidence as MatchingPolicy['fuzzyMatchConfidence'],
    noMatchConfidence: raw.matching.noMatchConfidence as MatchingPolicy['noMatchConfidence'],
    fuzzyMatchMaxEditDistance: raw.matching.fuzzyMatchMaxEditDistance,
  };
}
