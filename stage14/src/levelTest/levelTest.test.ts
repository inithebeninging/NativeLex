import { describe, expect, it } from 'vitest';
import type { GeneratedQuestion } from '../../../stage10/src/types.js';
import { mulberry32 } from '../../../stage10/src/rng.js';
import { isMultiSentenceReassembly } from '../lessonWave/slotQuestions.js';
import {
  bandFor, buildPart1, buildPart2, isCorrectChoice, judgePart1, scoreLevelTest, skippedSenseIds, startTierFor,
  TIERS, type LevelTestItem, type Tier,
} from './levelTest.js';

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
