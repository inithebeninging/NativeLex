import { describe, expect, it } from 'vitest';
import {
  findMatchCandidates,
  resolveMatch,
  identityForLexiconEntry,
  registerExpression,
  confirmMatch,
  rejectMatch,
  statusWeight,
  filterEntries,
  orderByStatusWeight,
  type MatchingPolicy,
} from '../myLexicon.js';
import type { LexiconEntry, WordSummary } from '../types.js';

function makeWord(overrides: Partial<WordSummary> & { headwordId: string; spelling: string }): WordSummary {
  return {
    posList: [], senseCount: 1, hasMultipleSenses: false, exampleCount: 5, collocationCount: 0, chunkCount: 0,
    phrasalVerbCount: 0, hasPronunciation: true, chunkPhrases: [], phrasalVerbPhrases: [], collocationPairs: [],
    spellingConfusableCount: 0, spellingConfusablesSample: [], pronunciationConfusableCount: 0,
    pronunciationConfusablesSample: [], hasValidatedSemanticDistractors: true, hasValidatedSpellingDistractors: true,
    hasValidatedPronunciationDistractors: true, hasValidatedGrammarDistractors: true,
    ...overrides,
  };
}

const POOL: WordSummary[] = [
  makeWord({ headwordId: 'h1', spelling: 'run', hasMultipleSenses: true }),
  makeWord({ headwordId: 'h2', spelling: 'jog', hasMultipleSenses: false }),
  makeWord({ headwordId: 'h3', spelling: 'bear', chunkPhrases: ['bear in mind'] }),
  makeWord({ headwordId: 'h4', spelling: 'give', phrasalVerbPhrases: ['give up'] }),
  makeWord({ headwordId: 'h5', spelling: 'strong', collocationPairs: [{ head: 'strong', dependent: 'coffee' }] }),
];

const POLICY: MatchingPolicy = {
  exactSpellingSingleSenseConfidence: 'auto_high',
  exactSpellingMultipleSenseConfidence: 'needs_confirmation',
  fuzzyMatchConfidence: 'needs_confirmation',
  noMatchConfidence: 'unmatched_manual',
  fuzzyMatchMaxEditDistance: 1,
};

describe('myLexicon: matching', () => {
  it('an unambiguous single-sense spelling match is auto_high', () => {
    const res = resolveMatch('jog', POOL, POLICY);
    expect(res.confidence).toBe('auto_high');
    expect(res.linkedHeadwordId).toBe('h2');
  });

  it('a spelling match on a word with multiple senses is never auto-resolved', () => {
    const res = resolveMatch('run', POOL, POLICY);
    expect(res.confidence).toBe('needs_confirmation');
    expect(res.linkedHeadwordId).toBe('h1'); // candidate surfaced, but not auto-confirmed
  });

  it('an unambiguous chunk-phrase match is auto_high', () => {
    const res = resolveMatch('bear in mind', POOL, POLICY);
    expect(res.confidence).toBe('auto_high');
    expect(res.linkedHeadwordId).toBe('h3');
  });

  it('an unambiguous phrasal-verb match is auto_high', () => {
    const res = resolveMatch('give up', POOL, POLICY);
    expect(res.confidence).toBe('auto_high');
    expect(res.linkedHeadwordId).toBe('h4');
  });

  it('an unambiguous collocation-pair match is auto_high', () => {
    const res = resolveMatch('strong coffee', POOL, POLICY);
    expect(res.confidence).toBe('auto_high');
    expect(res.linkedHeadwordId).toBe('h5');
  });

  it('a single-token typo within edit distance is a fuzzy match needing confirmation, not auto-linked', () => {
    const res = resolveMatch('jogg', POOL, POLICY); // 1 edit from 'jog'... wait jog->jogg is insertion, distance 1
    expect(res.confidence).toBe('needs_confirmation');
    expect(res.candidates.some((c) => c.matchedOn === 'fuzzy_spelling')).toBe(true);
  });

  it('fuzzy matching never applies to multi-word phrases', () => {
    const res = findMatchCandidates('bear in miind', POOL, 2); // typo'd phrase
    expect(res).toHaveLength(0);
  });

  it('no match at all is unmatched_manual with no linked id', () => {
    const res = resolveMatch('zzqqxx totally unknown phrase', POOL, POLICY);
    expect(res.confidence).toBe('unmatched_manual');
    expect(res.linkedHeadwordId).toBeNull();
  });
});

describe('myLexicon: identity sharing vs standalone', () => {
  it('a confirmed match shares the SAME FSRS/mastery identity as the dictionary word', () => {
    const entry: LexiconEntry = {
      id: 'e1', expression: 'jog', status: 'new_to_me', type: 'word', originalContexts: [], source: null,
      meaning: null, personalNote: null, createdAtUtc: '2026-01-01T00:00:00Z', linkedHeadwordId: 'h2',
      linkedSenseId: null, matchConfidence: 'auto_high',
    };
    expect(identityForLexiconEntry(entry)).toEqual({ headwordId: 'h2', senseId: 'candidate' });
  });

  it('an unmatched entry gets its own standalone identity, never collides with a real headword', () => {
    const entry: LexiconEntry = {
      id: 'e2', expression: 'my made up phrase', status: 'new_to_me', type: 'sentence', originalContexts: [],
      source: null, meaning: 'something personal', personalNote: null, createdAtUtc: '2026-01-01T00:00:00Z',
      linkedHeadwordId: null, linkedSenseId: null, matchConfidence: 'unmatched_manual',
    };
    const id = identityForLexiconEntry(entry);
    expect(id.headwordId).toBe('lexicon:e2');
  });
});

describe('myLexicon: registration dedup', () => {
  it('registering the same expression twice appends a context instead of duplicating the entry', () => {
    let entries: LexiconEntry[] = [];
    let idCounter = 0;
    const makeId = () => `id${idCounter++}`;
    const r1 = registerExpression(entries, { expression: 'give up', status: 'new_to_me', type: 'phrasal_verb', meaning: null, personalNote: null, source: 'book', contextText: 'I will never give up.' }, POOL, POLICY, 20, '2026-01-01T00:00:00Z', makeId);
    expect(r1.isNew).toBe(true);
    entries = r1.entries;
    const r2 = registerExpression(entries, { expression: 'Give Up', status: 'new_to_me', type: 'phrasal_verb', meaning: null, personalNote: null, source: 'podcast', contextText: 'Never give up on your dreams.' }, POOL, POLICY, 20, '2026-01-02T00:00:00Z', makeId);
    expect(r2.isNew).toBe(false);
    expect(r2.entries).toHaveLength(1);
    expect(r2.entry.originalContexts).toHaveLength(2);
  });

  it('caps stored original contexts at the configured maximum', () => {
    let entries: LexiconEntry[] = [];
    let idCounter = 0;
    const makeId = () => `id${idCounter++}`;
    let result = registerExpression(entries, { expression: 'run', status: 'new_to_me', type: 'word', meaning: null, personalNote: null, source: null, contextText: 'ctx0' }, POOL, POLICY, 2, '2026-01-01T00:00:00Z', makeId);
    for (let i = 1; i < 5; i++) {
      result = registerExpression(result.entries, { expression: 'run', status: 'new_to_me', type: 'word', meaning: null, personalNote: null, source: null, contextText: `ctx${i}` }, POOL, POLICY, 2, '2026-01-01T00:00:00Z', makeId);
    }
    expect(result.entry.originalContexts).toHaveLength(2);
    expect(result.entry.originalContexts[1]!.text).toBe('ctx4');
  });
});

describe('myLexicon: user confirmation flow', () => {
  it('confirmMatch resolves a needs_confirmation entry to a specific headword+sense', () => {
    const entry: LexiconEntry = {
      id: 'e3', expression: 'run', status: 'new_to_me', type: 'word', originalContexts: [], source: null,
      meaning: null, personalNote: null, createdAtUtc: '2026-01-01T00:00:00Z', linkedHeadwordId: null,
      linkedSenseId: null, matchConfidence: 'needs_confirmation',
    };
    const confirmed = confirmMatch(entry, 'h1', 'sense_run_2');
    expect(confirmed.matchConfidence).toBe('auto_high');
    expect(confirmed.linkedSenseId).toBe('sense_run_2');
  });

  it('rejectMatch forces an entry to standalone (unmatched) study', () => {
    const entry: LexiconEntry = {
      id: 'e4', expression: 'run', status: 'new_to_me', type: 'word', originalContexts: [], source: null,
      meaning: null, personalNote: null, createdAtUtc: '2026-01-01T00:00:00Z', linkedHeadwordId: 'h1',
      linkedSenseId: null, matchConfidence: 'needs_confirmation',
    };
    const rejected = rejectMatch(entry);
    expect(rejected.matchConfidence).toBe('unmatched_manual');
    expect(rejected.linkedHeadwordId).toBeNull();
  });
});

describe('myLexicon: status/type weighting and filters', () => {
  const entries: LexiconEntry[] = [
    { id: 'a', expression: 'a', status: 'forgotten', type: 'word', originalContexts: [], source: null, meaning: null, personalNote: null, createdAtUtc: '2026-01-01T00:00:00Z', linkedHeadwordId: null, linkedSenseId: null, matchConfidence: 'unmatched_manual' },
    { id: 'b', expression: 'b', status: 'know_it_dont_use_it', type: 'idiom', originalContexts: [], source: null, meaning: null, personalNote: null, createdAtUtc: '2026-01-02T00:00:00Z', linkedHeadwordId: null, linkedSenseId: null, matchConfidence: 'unmatched_manual' },
    { id: 'c', expression: 'c', status: 'new_to_me', type: 'word', originalContexts: [], source: null, meaning: null, personalNote: null, createdAtUtc: '2026-01-03T00:00:00Z', linkedHeadwordId: null, linkedSenseId: null, matchConfidence: 'unmatched_manual' },
  ];
  const weightPolicy = { statusInitialWeight: { new_to_me: 1.6, forgotten: 1.8, know_it_dont_use_it: 0.8 } };

  it('forgotten/new_to_me get a higher initial weight than know_it_dont_use_it', () => {
    expect(statusWeight('forgotten', weightPolicy)).toBeGreaterThan(statusWeight('know_it_dont_use_it', weightPolicy));
  });

  it('filters by status and by type independently', () => {
    expect(filterEntries(entries, { status: 'forgotten' })).toHaveLength(1);
    expect(filterEntries(entries, { type: 'word' })).toHaveLength(2);
    expect(filterEntries(entries, { status: 'new_to_me', type: 'word' })).toHaveLength(1);
  });

  it('orders by status weight, highest first', () => {
    const ordered = orderByStatusWeight(entries, weightPolicy);
    expect(ordered[0]!.status).toBe('forgotten');
    expect(ordered[ordered.length - 1]!.status).toBe('know_it_dont_use_it');
  });
});
