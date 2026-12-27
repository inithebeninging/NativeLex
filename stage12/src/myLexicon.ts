/** Stage 12 section 3: My Lexicon. Pure functions over LexiconEntry[] + an injected WordSummary
 * pool -- no fs/Date.now()/Math.random() in this file; callers inject Clock/ids.
 *
 * Matching: expressions are matched against the existing word/phrase pool (headword spelling,
 * chunk phrases, phrasal-verb phrases, collocation pairs). A single unambiguous exact match is
 * 'auto_high'. A spelling match that lands on a WORD with multiple senses is deliberately
 * downgraded to 'needs_confirmation' -- never guess which sense the learner meant. Anything
 * fuzzy or multi-candidate is also 'needs_confirmation'. No match at all is 'unmatched_manual'
 * -- the entry is then studied from the user's own typed fields only, never from
 * AI-fabricated definitions/examples.
 */
import type { LexiconEntry, LexiconMatchConfidence, LexiconStatus, LexiconType, LexiconOriginalContext, WordSummary } from './types.js';

function normalize(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i]![0] = i;
  for (let j = 0; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
    }
  }
  return dp[a.length]![b.length]!;
}

export type MatchKind = 'headword_spelling' | 'chunk_phrase' | 'phrasal_verb_phrase' | 'collocation_pair' | 'fuzzy_spelling';

export interface MatchCandidate {
  headwordId: string;
  matchedOn: MatchKind;
  hasMultipleSenses: boolean;
}

export function findMatchCandidates(expression: string, pool: WordSummary[], maxEditDistance: number): MatchCandidate[] {
  const norm = normalize(expression);
  const exact: MatchCandidate[] = [];
  for (const w of pool) {
    if (normalize(w.spelling) === norm) exact.push({ headwordId: w.headwordId, matchedOn: 'headword_spelling', hasMultipleSenses: w.hasMultipleSenses });
    if (w.chunkPhrases.some((p) => normalize(p) === norm)) exact.push({ headwordId: w.headwordId, matchedOn: 'chunk_phrase', hasMultipleSenses: w.hasMultipleSenses });
    if (w.phrasalVerbPhrases.some((p) => normalize(p) === norm)) exact.push({ headwordId: w.headwordId, matchedOn: 'phrasal_verb_phrase', hasMultipleSenses: w.hasMultipleSenses });
    if (w.collocationPairs.some((c) => normalize(`${c.head} ${c.dependent}`) === norm)) {
      exact.push({ headwordId: w.headwordId, matchedOn: 'collocation_pair', hasMultipleSenses: w.hasMultipleSenses });
    }
  }
  if (exact.length > 0) return exact;

  // Fuzzy fallback only for single-token expressions -- a typo'd single word, not a misremembered phrase.
  if (norm.includes(' ') || norm.length === 0) return [];
  const fuzzy: MatchCandidate[] = [];
  for (const w of pool) {
    const wNorm = normalize(w.spelling);
    if (Math.abs(wNorm.length - norm.length) > maxEditDistance) continue;
    if (levenshtein(wNorm, norm) <= maxEditDistance && wNorm !== norm) {
      fuzzy.push({ headwordId: w.headwordId, matchedOn: 'fuzzy_spelling', hasMultipleSenses: w.hasMultipleSenses });
    }
  }
  return fuzzy;
}

export interface MatchingPolicy {
  exactSpellingSingleSenseConfidence: LexiconMatchConfidence;
  exactSpellingMultipleSenseConfidence: LexiconMatchConfidence;
  fuzzyMatchConfidence: LexiconMatchConfidence;
  noMatchConfidence: LexiconMatchConfidence;
  fuzzyMatchMaxEditDistance: number;
}

export interface MatchResolution {
  confidence: LexiconMatchConfidence;
  linkedHeadwordId: string | null;
  candidates: MatchCandidate[];
}

export function resolveMatch(expression: string, pool: WordSummary[], policy: MatchingPolicy): MatchResolution {
  const candidates = findMatchCandidates(expression, pool, policy.fuzzyMatchMaxEditDistance);
  if (candidates.length === 0) {
    return { confidence: policy.noMatchConfidence, linkedHeadwordId: null, candidates };
  }
  const exactSpelling = candidates.filter((c) => c.matchedOn === 'headword_spelling');
  if (exactSpelling.length === 1 && candidates.length === 1) {
    const c = exactSpelling[0]!;
    return {
      confidence: c.hasMultipleSenses ? policy.exactSpellingMultipleSenseConfidence : policy.exactSpellingSingleSenseConfidence,
      linkedHeadwordId: c.headwordId,
      candidates,
    };
  }
  if (candidates.length === 1 && candidates[0]!.matchedOn !== 'fuzzy_spelling') {
    // single unambiguous exact match on a chunk/phrasal-verb/collocation phrase
    return { confidence: 'auto_high', linkedHeadwordId: candidates[0]!.headwordId, candidates };
  }
  // multiple candidates, or fuzzy-only, or an ambiguous exact-spelling-with-other-matches case
  return { confidence: policy.fuzzyMatchConfidence, linkedHeadwordId: candidates[0]!.headwordId, candidates };
}

/** The identity to use for FSRS/mastery progress for this entry. A matched entry (auto_high)
 * shares the SAME identity as the dictionary word/sense -- learning the word elsewhere and
 * learning it via this lexicon entry update the same memory record, never a duplicate one.
 * An entry still awaiting confirmation, or truly unmatched, gets its own standalone identity. */
export function identityForLexiconEntry(entry: LexiconEntry): { headwordId: string; senseId: string } {
  if (entry.matchConfidence === 'auto_high' && entry.linkedHeadwordId) {
    return { headwordId: entry.linkedHeadwordId, senseId: entry.linkedSenseId ?? 'candidate' };
  }
  return { headwordId: `lexicon:${entry.id}`, senseId: 'candidate' };
}

export interface RegisterInput {
  expression: string;
  status: LexiconStatus;
  type: LexiconType;
  meaning: string | null;
  personalNote: string | null;
  source: string | null;
  contextText: string | null;
}

export interface RegisterResult {
  entries: LexiconEntry[];
  entry: LexiconEntry;
  isNew: boolean;
}

/** Registers an expression, or -- if an entry with the same normalized expression already
 * exists -- appends the new context to it instead of creating a duplicate entry. */
export function registerExpression(
  entries: LexiconEntry[],
  input: RegisterInput,
  pool: WordSummary[],
  policy: MatchingPolicy,
  maxOriginalContexts: number,
  nowIso: string,
  makeId: () => string
): RegisterResult {
  const norm = normalize(input.expression);
  const existingIdx = entries.findIndex((e) => normalize(e.expression) === norm);
  const context: LexiconOriginalContext | null = input.contextText ? { text: input.contextText, source: input.source, capturedAtUtc: nowIso } : null;

  if (existingIdx >= 0) {
    const existing = entries[existingIdx]!;
    const originalContexts = context ? [...existing.originalContexts, context].slice(-maxOriginalContexts) : existing.originalContexts;
    const updated: LexiconEntry = { ...existing, originalContexts };
    const next = entries.slice();
    next[existingIdx] = updated;
    return { entries: next, entry: updated, isNew: false };
  }

  const match = resolveMatch(input.expression, pool, policy);
  const entry: LexiconEntry = {
    id: makeId(),
    expression: input.expression,
    status: input.status,
    type: input.type,
    originalContexts: context ? [context] : [],
    source: input.source,
    meaning: input.meaning,
    personalNote: input.personalNote,
    createdAtUtc: nowIso,
    linkedHeadwordId: match.confidence === 'auto_high' ? match.linkedHeadwordId : null,
    linkedSenseId: null,
    matchConfidence: match.confidence,
  };
  return { entries: [...entries, entry], entry, isNew: true };
}

/** User resolves a 'needs_confirmation' entry by picking one of the candidate headwords (and,
 * if that word has multiple senses, a specific sense) -- never done automatically. */
export function confirmMatch(entry: LexiconEntry, headwordId: string, senseId: string | null): LexiconEntry {
  return { ...entry, linkedHeadwordId: headwordId, linkedSenseId: senseId, matchConfidence: 'auto_high' };
}

export function rejectMatch(entry: LexiconEntry): LexiconEntry {
  return { ...entry, linkedHeadwordId: null, linkedSenseId: null, matchConfidence: 'unmatched_manual' };
}

export interface StatusWeightPolicy {
  statusInitialWeight: Partial<Record<LexiconStatus, number>>;
}

export function statusWeight(status: LexiconStatus, policy: StatusWeightPolicy): number {
  return policy.statusInitialWeight[status] ?? 1;
}

export interface LexiconFilter {
  status?: LexiconStatus;
  type?: LexiconType;
}

export function filterEntries(entries: LexiconEntry[], filter: LexiconFilter): LexiconEntry[] {
  return entries.filter((e) => (filter.status === undefined || e.status === filter.status) && (filter.type === undefined || e.type === filter.type));
}

/** Weighted selection order for a lexicon-only practice queue -- status weight first, then a
 * stable tiebreak on createdAtUtc so the order is deterministic for the same input. */
export function orderByStatusWeight(entries: LexiconEntry[], policy: StatusWeightPolicy): LexiconEntry[] {
  return [...entries].sort((a, b) => {
    const wa = statusWeight(a.status, policy);
    const wb = statusWeight(b.status, policy);
    if (wa !== wb) return wb - wa;
    return a.createdAtUtc.localeCompare(b.createdAtUtc);
  });
}
