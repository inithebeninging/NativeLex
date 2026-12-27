/** Stage 12: Node-only loader that normalizes Pilot50 (Stage10's full card bundle) and Beta600
 * (Stage12's own lightweight summary export) into the SAME WordSummary[] shape, so the rest of
 * the engine (curriculum.ts, myLexicon.ts, simulation) never has to branch on pool format.
 * This file uses node:fs and is NOT part of the browser-safe core -- a real app would fetch/
 * bundle the JSON itself and pass WordSummary[] straight into the pure engine functions.
 */
import { readFileSync } from 'node:fs';
import type { PoolId, WordSummary } from './types.js';

const PILOT50_PATH = new URL('../../stage10/data/pilot50_bundle.json', import.meta.url).pathname;
const BETA600_PATH = new URL('../data/beta600_summary.json', import.meta.url).pathname;

interface Pilot50Card {
  word: { headword_id: string; spelling: string; pos_list: string[]; us_pronunciation_arpabet: string[] | null; ipa: string | null };
  senses: unknown[];
  usage: {
    examples: unknown[];
    collocations: Array<{ head: string; dependent: string }>;
    chunks: Array<{ phrase: string }>;
    phrasal_verbs: Array<{ phrase: string }>;
  };
  contrast: {
    spelling_confusables: Array<{ headword_id: string | null }>;
    pronunciation_confusables: Array<{ headword_id: string | null }>;
  };
}

interface Pilot50Bundle {
  cards: Record<string, Pilot50Card>;
  distractors: Record<string, Array<{ candidate: string; kind: string; status: string }>>;
}

function summarizePilot50Card(headwordId: string, card: Pilot50Card, distractors: Array<{ kind: string; status: string }>): WordSummary {
  const kinds = new Set(distractors.filter((d) => d.status === 'validated_distractor').map((d) => d.kind));
  return {
    headwordId,
    spelling: card.word.spelling,
    posList: card.word.pos_list ?? [],
    senseCount: card.senses.length,
    hasMultipleSenses: card.senses.length > 1,
    exampleCount: card.usage.examples.length,
    collocationCount: card.usage.collocations.length,
    chunkCount: card.usage.chunks.length,
    phrasalVerbCount: card.usage.phrasal_verbs.length,
    hasPronunciation: !!(card.word.us_pronunciation_arpabet || card.word.ipa),
    chunkPhrases: card.usage.chunks.map((c) => c.phrase).filter(Boolean),
    phrasalVerbPhrases: card.usage.phrasal_verbs.map((c) => c.phrase).filter(Boolean),
    collocationPairs: card.usage.collocations.filter((c) => c.head && c.dependent).map((c) => ({ head: c.head, dependent: c.dependent })),
    spellingConfusableCount: card.contrast.spelling_confusables.length,
    spellingConfusablesSample: card.contrast.spelling_confusables.slice(0, 5).map((c) => c.headword_id).filter((x): x is string => !!x),
    pronunciationConfusableCount: card.contrast.pronunciation_confusables.length,
    pronunciationConfusablesSample: card.contrast.pronunciation_confusables.slice(0, 5).map((c) => c.headword_id).filter((x): x is string => !!x),
    hasValidatedSemanticDistractors: kinds.has('semantic'),
    hasValidatedSpellingDistractors: kinds.has('spelling'),
    hasValidatedPronunciationDistractors: kinds.has('pronunciation'),
    hasValidatedGrammarDistractors: kinds.has('grammar'),
  };
}

function loadPilot50(): WordSummary[] {
  const bundle: Pilot50Bundle = JSON.parse(readFileSync(PILOT50_PATH, 'utf-8'));
  return Object.entries(bundle.cards).map(([hid, card]) => summarizePilot50Card(hid, card, bundle.distractors[hid] ?? []));
}

function loadBeta600(): WordSummary[] {
  const bundle: { words: WordSummary[] } = JSON.parse(readFileSync(BETA600_PATH, 'utf-8'));
  return bundle.words;
}

const cache = new Map<PoolId, WordSummary[]>();

export function loadPool(poolId: PoolId): WordSummary[] {
  const cached = cache.get(poolId);
  if (cached) return cached;
  const words = poolId === 'pilot50' ? loadPilot50() : loadBeta600();
  cache.set(poolId, words);
  return words;
}
