import { describe, expect, it } from 'vitest';
import type { GeneratedQuestion } from '../../../stage10/src/types.js';
import { mulberry32 } from '../../../stage10/src/rng.js';
import { isMultiSentenceReassembly } from '../lessonWave/slotQuestions.js';
import {
  answerCredit, bandFor, buildPart1, buildPart2, isCorrectChoice, judgePart1, scoreLevelTest, skippedSenseIds, startTierFor,
  tierIndex, TIERS, type LevelTestAnswer, type LevelTestItem, type Tier,
} from './levelTest.js';
import { LEVEL_TEST_ANCHORS } from './anchors.js';
import { allPrecheckPassed, isLikelyKnown, isSurePass, precheckSkippedSenses, type PrecheckAnswer } from './precheck.js';
import { loadAllEnrichment } from '../enrichmentLoader.js';

const q = (id: string): GeneratedQuestion =>
  ({ questionId: id, questionType: 'synonym_meaning_discrimination', answerMode: 'multiple_choice', prompt: id, correctAnswer: 'a',
     options: [{ id: 'o1', label: 'a', isCorrect: true }, { id: 'o2', label: 'b', isCorrect: false }] }) as unknown as GeneratedQuestion;

/** 3 levels x 3 tiers x 4 words, each word with one sense and one question per category. */
function fakePool(): LevelTestItem[] {
  const pool: LevelTestItem[] = [];
  for (const tier of TIERS) {
    for (let w = 0; w < 4; w++) {
      for (const category of ['vocabulary', 'nuance', 'collocation'] as const) {
        pool.push({ senseId: `s-${tier}-${w}`, headwordId: `h-${tier}-${w}`, level: tier.slice(0, 2) as 'B2', tier, category, question: q(`${tier}-${w}-${category}`) });
      }
    }
  }
  return pool;
}

describe('level test: Part 1 / Part 2 building', () => {
  it('Part 1 has 4 questions per level, all multiple choice, no word twice, mixed categories', () => {
    const p1 = buildPart1(fakePool(), mulberry32(1));
    expect(p1).toHaveLength(12);
    for (const level of ['B2', 'C1', 'C2']) expect(p1.filter((x) => x.level === level)).toHaveLength(4);
    expect(new Set(p1.map((x) => x.headwordId)).size).toBe(12);
    expect(p1.every((x) => x.question.answerMode === 'multiple_choice')).toBe(true);
    expect(new Set(p1.filter((x) => x.level === 'B2').map((x) => x.category)).size).toBe(3);
  });

  it('Part 2 has 6 questions of the judged level and repeats no Part 1 word', () => {
    const pool = fakePool();
    const rand = mulberry32(2);
    const p1 = buildPart1(pool, rand);
    const p2 = buildPart2(pool, 'C1', p1, rand);
    expect(p2).toHaveLength(6);
    expect(p2.every((x) => x.level === 'C1')).toBe(true);
    expect(p2.some((x) => p1.some((y) => y.headwordId === x.headwordId))).toBe(false);
  });

  it('is reproducible with the same seed', () => {
    const a = buildPart1(fakePool(), mulberry32(7)).map((x) => x.question.questionId);
    const b = buildPart1(fakePool(), mulberry32(7)).map((x) => x.question.questionId);
    expect(a).toEqual(b);
  });
});

describe('level test: scoring', () => {
  const items = (levels: string[]) => levels.map((level) => ({ level }) as LevelTestItem);
  const p1 = items([...Array(4).fill('B2'), ...Array(4).fill('C1'), ...Array(4).fill('C2')]);
  const answers = (b2: number, c1: number, c2: number) => [0, 1, 2].flatMap((lv) => Array.from({ length: 4 }, (_, i) => i < [b2, c1, c2][lv]!));

  it('Part 1 level is the highest level passed with every lower level passed too', () => {
    expect(judgePart1(p1, answers(2, 4, 4)).level).toBe('B2'); // B2 not passed -> B2, even with C1/C2 right
    expect(judgePart1(p1, answers(3, 2, 4)).level).toBe('B2');
    expect(judgePart1(p1, answers(4, 3, 1)).level).toBe('C1');
    expect(judgePart1(p1, answers(3, 3, 3)).level).toBe('C2');
  });

  it('Part 2 bands: 0-2 early, 3-4 middle, 5-6 late', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(bandFor)).toEqual(['early', 'early', 'early', 'middle', 'middle', 'late', 'late']);
  });

  it('start tiers: early -> _1, middle -> _2, late -> next level _1, C2 late -> C2_3', () => {
    expect(startTierFor('B2', 'early')).toBe('B2_1');
    expect(startTierFor('C1', 'middle')).toBe('C1_2');
    expect(startTierFor('B2', 'late')).toBe('C1_1');
    expect(startTierFor('C1', 'late')).toBe('C2_1');
    expect(startTierFor('C2', 'late')).toBe('C2_3');
  });

  it('scores a full test', () => {
    const r = scoreLevelTest(p1, answers(4, 3, 1), [true, true, true, true, false, false]);
    expect(r).toMatchObject({ part1Level: 'C1', part2Correct: 4, band: 'middle', startTier: 'C1_2' });
  });
});

describe('level test: skipping', () => {
  it('skips per sense: every sense in a tier before the start tier, none after', () => {
    const tiers = new Map<string, Tier>([['bank-money', 'B2_1'], ['bank-river', 'C1_1'], ['x', 'C1_2'], ['y', 'C2_3']]);
    expect(skippedSenseIds('C1_2', tiers)).toEqual(new Set(['bank-money', 'bank-river']));
    expect(skippedSenseIds('B2_2', tiers)).toEqual(new Set(['bank-money'])); // the river sense stays
    expect(skippedSenseIds('B2_1', tiers).size).toBe(0);
  });

  it('grades by option id without any side effect', () => {
    expect(isCorrectChoice(q('a'), 'o1')).toBe(true);
    expect(isCorrectChoice(q('a'), 'o2')).toBe(false);
    expect(isCorrectChoice(q('a'), 'nope')).toBe(false);
  });
});

describe('sentence reassembly: one sentence only', () => {
  const reassembly = (answer: string) => ({ questionType: 'sentence_reassembly', correctAnswer: answer }) as GeneratedQuestion;
  it('flags answers that span more than one sentence', () => {
    expect(isMultiSentenceReassembly(reassembly('The fish is not thrown away. It feeds cats.'))).toBe(true);
    expect(isMultiSentenceReassembly(reassembly('“Stop!” she said. Then she left.'))).toBe(true);
    expect(isMultiSentenceReassembly(reassembly('We should proceed carefully.'))).toBe(false);
    expect(isMultiSentenceReassembly(reassembly('Mr. Smith arrived at 3 p.m'))).toBe(true); // conservative: abbreviations count as a break
    expect(isMultiSentenceReassembly({ questionType: 'context_blank', correctAnswer: 'A. B.' } as GeneratedQuestion)).toBe(false);
  });
});

describe('level test: anchors', () => {
  const anchorPool = (): LevelTestItem[] => {
    const pool = fakePool();
    // Make one existing sense per tier an anchor (part 1) and another one (part 2).
    return pool;
  };
  const anchors = TIERS.flatMap((tier) => [
    { tier, part: 1 as const, spelling: `a1-${tier}`, senseId: `s-${tier}-0` },
    { tier, part: 2 as const, spelling: `a2-${tier}`, senseId: `s-${tier}-1` },
  ]);

  it('Part 1 always holds every Part 1 anchor, 3 per level plus 1 random', () => {
    for (const seed of [1, 2, 3, 99]) {
      const p1 = buildPart1(anchorPool(), mulberry32(seed), anchors);
      expect(p1).toHaveLength(12);
      for (const tier of TIERS) expect(p1.some((x) => x.senseId === `s-${tier}-0` && x.anchor)).toBe(true);
      expect(p1.filter((x) => x.anchor)).toHaveLength(9);
      expect(new Set(p1.map((x) => x.headwordId)).size).toBe(12);
    }
  });

  it('Part 2 holds the judged level\'s Part 2 anchors and never a Part 1 word', () => {
    const pool = anchorPool();
    const rand = mulberry32(5);
    const p1 = buildPart1(pool, rand, anchors);
    const p2 = buildPart2(pool, 'C1', p1, rand, anchors);
    expect(p2).toHaveLength(6);
    for (const tier of ['C1_1', 'C1_2', 'C1_3']) expect(p2.some((x) => x.senseId === `s-${tier}-1` && x.anchor)).toBe(true);
    expect(p2.some((x) => p1.some((y) => y.headwordId === x.headwordId))).toBe(false);
  });

  it('an anchor missing from the pool is replaced by a random item', () => {
    const p1 = buildPart1(fakePool(), mulberry32(1), [{ tier: 'B2_1', part: 1, spelling: 'x', senseId: 'not-in-pool' }]);
    expect(p1).toHaveLength(12);
    expect(p1.some((x) => x.anchor)).toBe(false);
  });

  it('every shipped anchor is a real sense with that tier, two distinct words per tier', () => {
    const tierBySense = new Map<string, string | undefined>();
    for (const w of loadAllEnrichment().values()) for (const s of w.coreSenses) tierBySense.set(s.senseId, s.tier);
    for (const a of LEVEL_TEST_ANCHORS) expect(tierBySense.get(a.senseId), a.spelling).toBe(a.tier);
    for (const tier of TIERS) {
      const ofTier = LEVEL_TEST_ANCHORS.filter((a) => a.tier === tier);
      expect(ofTier.map((a) => a.part).sort()).toEqual([1, 2]);
    }
    expect(new Set(LEVEL_TEST_ANCHORS.map((a) => a.spelling)).size).toBe(LEVEL_TEST_ANCHORS.length);
  });
});

describe('level test: confidence weighting and softening', () => {
  const lv = (level: string, tier: string) => ({ level, tier }) as LevelTestItem;
  const p1 = [...['B2_1', 'B2_2', 'B2_3', 'B2_1'].map((t) => lv('B2', t)), ...['C1_1', 'C1_2', 'C1_3', 'C1_1'].map((t) => lv('C1', t)), ...['C2_1', 'C2_2', 'C2_3', 'C2_1'].map((t) => lv('C2', t))];
  const A = (correct: boolean, confidence: 'sure' | 'unsure' | 'guess'): LevelTestAnswer => ({ correct, confidence });
  const S = A(true, 'sure'), U = A(true, 'unsure'), G = A(true, 'guess'), X = A(false, 'unsure'), M = A(false, 'sure');

  it('credits: right sure 1 > unsure 0.6 > guess 0.2; sure-wrong is a -0.5 misconception', () => {
    expect([S, U, G, X, M].map(answerCredit)).toEqual([1, 0.6, 0.2, 0, -0.5]);
    expect(answerCredit(true)).toBe(1);
    expect(answerCredit(false)).toBe(0);
  });

  it('lucky guesses do not pass a level; unsure answers count partly', () => {
    expect(judgePart1(p1, [S, S, G, G, X, X, X, X, X, X, X, X]).level).toBe('B2'); // B2 2.4 -> not passed, nothing above
    expect(judgePart1(p1, [S, S, U, X, S, S, S, X, X, X, X, X]).level).toBe('C1'); // B2 2.6 passes
    expect(judgePart1(p1, [S, G, G, G, S, S, S, S, S, S, S, S]).level).toBe('B2'); // 1.6: too far below even with C1/C2 strong
  });

  it('one slip one level down does not drop a whole level when the level above passed outright', () => {
    // B2 = 2 sure + 1 guess = 2.2 (near miss), C1 passed outright -> still C1+
    expect(judgePart1(p1, [S, S, G, X, S, S, S, X, X, X, X, X]).level).toBe('C1');
    // same B2 but C1 only a near miss too -> B2
    expect(judgePart1(p1, [S, S, G, X, S, S, G, X, X, X, X, X]).level).toBe('B2');
  });

  it('a misconception lowers the level\'s credit', () => {
    expect(judgePart1(p1, [S, S, S, M, X, X, X, X, X, X, X, X]).creditByLevel.B2).toBe(2.5);
  });

  it('Part 2 bands use credit: guesses barely move the start', () => {
    expect(scoreLevelTest(p1, [S, S, S, S, X, X, X, X, X, X, X, X], [S, S, S, S, G, G]).band).toBe('middle'); // 4.4
    expect(scoreLevelTest(p1, [S, S, S, S, X, X, X, X, X, X, X, X], [S, S, S, S, S, X]).band).toBe('late');
    expect(scoreLevelTest(p1, [S, S, S, S, X, X, X, X, X, X, X, X], [S, S, G, G, X, X]).band).toBe('early'); // 2.4
    expect(scoreLevelTest(p1, [S, S, S, S, X, X, X, X, X, X, X, X], [S, S, G, G, G, X]).band).toBe('middle'); // 2.6
  });

  it('a misconception in a skipped tier pulls the start down by one tier only', () => {
    const plain = scoreLevelTest(p1, [S, S, S, S, S, S, S, S, X, X, X, X], [S, S, S, S, X, X]);
    expect(plain.startTier).toBe('C1_2');
    const p2Items = ['C1_1', 'C1_2', 'C1_3', 'C1_1', 'C1_2', 'C1_3'].map((t) => lv('C1', t));
    // Sure-wrong on a C1_1 Part 2 item (below C1_2) -> C1_1, and never further.
    const r = scoreLevelTest(p1, [S, S, S, S, S, S, S, S, X, X, X, X], [M, S, S, S, S, X], p2Items);
    expect(r.startTier).toBe('C1_1');
    expect(r.adjustedFrom).toBe('C1_2');
    // Many misconceptions far below still move it one tier.
    const r2 = scoreLevelTest(p1, [S, S, S, M, S, S, S, S, M, X, X, X], [S, S, S, S, M, M], p2Items);
    expect(tierIndex(r2.startTier)).toBeGreaterThanOrEqual(tierIndex(r2.adjustedFrom ?? r2.startTier) - 1);
    // A misconception at or above the start tier does not move it.
    expect(scoreLevelTest(p1, [S, S, S, S, S, S, S, S, M, X, X, X], [S, S, S, S, X, X]).startTier).toBe('C1_2');
  });
});

describe('lesson pre-check', () => {
  it('skips only sure right answers on senses within 2 tiers of the start tier', () => {
    const answers: PrecheckAnswer[] = [
      { senseId: 'a', tier: 'B2_3', correct: true, confidence: 'sure' },
      { senseId: 'b', tier: 'B2_3', correct: true, confidence: 'unsure' },
      { senseId: 'c', tier: 'B2_3', correct: false, confidence: 'sure' },
      { senseId: 'd', tier: 'C1_1', correct: true, confidence: 'sure' }, // 3 above B2_1: too far
      { senseId: 'e', tier: undefined, correct: true, confidence: 'sure' },
      { senseId: 'f', tier: 'B2_1', correct: true, confidence: 'guess' },
    ];
    expect(precheckSkippedSenses(answers, 'B2_1')).toEqual(['a']);
    expect(precheckSkippedSenses(answers, 'B2_2')).toEqual(['a', 'd']);
  });

  it('likely-known window', () => {
    expect(isLikelyKnown('C1_2', 'C1_1')).toBe(true);
    expect(isLikelyKnown('C2_1', 'C1_1')).toBe(false);
    expect(isLikelyKnown('B2_1', 'C2_3')).toBe(true);
    expect(isLikelyKnown(undefined, 'B2_1')).toBe(false);
  });
});

describe('lesson pre-check: all passed -> deep check', () => {
  const sure = (senseId: string): PrecheckAnswer => ({ senseId, tier: 'B2_1', correct: true, confidence: 'sure' });
  it('needs every offered word answered and skipped', () => {
    expect(allPrecheckPassed([sure('a'), sure('b')], 2, 'B2_1')).toBe(true);
    expect(allPrecheckPassed([sure('a')], 2, 'B2_1')).toBe(false); // "skip the rest" after one
    expect(allPrecheckPassed([sure('a'), { ...sure('b'), confidence: 'unsure' }], 2, 'B2_1')).toBe(false);
    expect(allPrecheckPassed([], 0, 'B2_1')).toBe(false);
  });
  it('a deep-check answer passes only when right and sure', () => {
    expect(isSurePass({ correct: true, confidence: 'sure' })).toBe(true);
    expect(isSurePass({ correct: true, confidence: 'guess' })).toBe(false);
    expect(isSurePass({ correct: false, confidence: 'sure' })).toBe(false);
  });
});
