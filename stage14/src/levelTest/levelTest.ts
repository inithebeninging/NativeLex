/** Stage 14: adaptive level test -- Part 1 (12) + Part 2 (6), multiple choice only.
 *
 * Part 1: 4 questions each at B2, C1 and C2 -> a first level: the highest level that it and every
 * level below it passed (>= passPerLevel of 4 correct); B2 when even B2 is not passed.
 * Part 2: 6 more questions at that level, none of Part 1's words -> where in the level to start:
 *   0-2 correct (early)  -> <level>_1
 *   3-4 correct (middle) -> <level>_2
 *   5-6 correct (late)   -> <next level>_1   (C2 stays at C2_3)
 * Every sense whose tier comes before the start tier is skipped by the scheduler -- per sense, so a
 * word's advanced C1/C2 sense is never skipped just because its basic sense was.
 *
 * Pure: questions come from a caller-built pool, randomness from an injected `rand`.
 */
import type { CefrLevel } from '../types.js';
import type { GeneratedQuestion } from '../../../stage10/src/types.js';
import type { LevelTestCategory } from '../lessonWave/slotQuestions.js';

export type Tier = `${CefrLevel}_${1 | 2 | 3}`;
export const LEVELS: readonly CefrLevel[] = ['B2', 'C1', 'C2'];
export const TIERS: readonly Tier[] = ['B2_1', 'B2_2', 'B2_3', 'C1_1', 'C1_2', 'C1_3', 'C2_1', 'C2_2', 'C2_3'];

export const LEVEL_TEST_CONFIG = {
  part1PerLevel: 4,
  part1PassPerLevel: 3,
  part2Count: 6,
  /** Part 2 correct-answer bands, inclusive upper bounds. */
  earlyMaxCorrect: 2,
  middleMaxCorrect: 4,
  /** Category rotation, so each level mixes vocabulary, nuance and collocation questions. */
  categoryOrder: ['vocabulary', 'nuance', 'collocation'] as readonly LevelTestCategory[],
} as const;

export interface LevelTestItem {
  senseId: string;
  headwordId: string;
  level: CefrLevel;
  tier: Tier;
  category: LevelTestCategory;
  question: GeneratedQuestion;
}

export type Band = 'early' | 'middle' | 'late';

export interface LevelTestResult {
  part1CorrectByLevel: Record<CefrLevel, number>;
  part1Level: CefrLevel;
  part2Correct: number;
  band: Band;
  startTier: Tier;
}

export function tierIndex(tier: Tier): number {
  return TIERS.indexOf(tier);
}

/** Picks `count` items, rotating categories and preferring the tiers least used so far, never two
 * items of the same word. Falls back to any category when one runs out. */
function pick(pool: LevelTestItem[], count: number, usedWords: Set<string>, rand: () => number): LevelTestItem[] {
  const shuffled = pool.map((item) => ({ item, r: rand() })).sort((a, b) => a.r - b.r).map((x) => x.item);
  const out: LevelTestItem[] = [];
  const tierUse = new Map<Tier, number>();
  for (let i = 0; out.length < count && i < count * 3; i++) {
    const wanted = LEVEL_TEST_CONFIG.categoryOrder[out.length % LEVEL_TEST_CONFIG.categoryOrder.length]!;
    const free = shuffled.filter((x) => !usedWords.has(x.headwordId));
    if (free.length === 0) break;
    const byCategory = free.filter((x) => x.category === wanted);
    const from = byCategory.length > 0 ? byCategory : free;
    const leastUsed = Math.min(...from.map((x) => tierUse.get(x.tier) ?? 0));
    const choice = from.find((x) => (tierUse.get(x.tier) ?? 0) === leastUsed)!;
    out.push(choice);
    usedWords.add(choice.headwordId);
    tierUse.set(choice.tier, (tierUse.get(choice.tier) ?? 0) + 1);
  }
  return out;
}

export function buildPart1(pool: LevelTestItem[], rand: () => number): LevelTestItem[] {
  const usedWords = new Set<string>();
  return LEVELS.flatMap((level) => pick(pool.filter((x) => x.level === level), LEVEL_TEST_CONFIG.part1PerLevel, usedWords, rand));
}

export function buildPart2(pool: LevelTestItem[], level: CefrLevel, part1: LevelTestItem[], rand: () => number): LevelTestItem[] {
  const usedWords = new Set(part1.map((x) => x.headwordId));
  const usedSenses = new Set(part1.map((x) => x.senseId));
  return pick(pool.filter((x) => x.level === level && !usedSenses.has(x.senseId)), LEVEL_TEST_CONFIG.part2Count, usedWords, rand);
}

export function judgePart1(items: LevelTestItem[], correct: boolean[]): { level: CefrLevel; correctByLevel: Record<CefrLevel, number> } {
  const correctByLevel = { B2: 0, C1: 0, C2: 0 } as Record<CefrLevel, number>;
  items.forEach((item, i) => {
    if (correct[i]) correctByLevel[item.level]++;
  });
  let level: CefrLevel = 'B2';
  for (const l of LEVELS) {
    if (correctByLevel[l] >= LEVEL_TEST_CONFIG.part1PassPerLevel) level = l;
    else break;
  }
  return { level, correctByLevel };
}

export function bandFor(part2Correct: number): Band {
  if (part2Correct <= LEVEL_TEST_CONFIG.earlyMaxCorrect) return 'early';
  if (part2Correct <= LEVEL_TEST_CONFIG.middleMaxCorrect) return 'middle';
  return 'late';
}

export function startTierFor(level: CefrLevel, band: Band): Tier {
  if (band === 'early') return `${level}_1`;
  if (band === 'middle') return `${level}_2`;
  const next = LEVELS[LEVELS.indexOf(level) + 1];
  return next ? `${next}_1` : 'C2_3';
}

export function scoreLevelTest(part1: LevelTestItem[], part1Correct: boolean[], part2Correct: boolean[]): LevelTestResult {
  const { level, correctByLevel } = judgePart1(part1, part1Correct);
  const p2 = part2Correct.filter(Boolean).length;
  const band = bandFor(p2);
  return { part1CorrectByLevel: correctByLevel, part1Level: level, part2Correct: p2, band, startTier: startTierFor(level, band) };
}

/** Sense ids the scheduler skips for a start tier: every sense in an earlier tier. */
export function skippedSenseIds(startTier: Tier, tierBySense: ReadonlyMap<string, Tier>): Set<string> {
  const start = tierIndex(startTier);
  return new Set(Array.from(tierBySense).filter(([, t]) => tierIndex(t) < start).map(([id]) => id));
}

/** Grades one multiple-choice answer by option id, without touching any learning record. */
export function isCorrectChoice(q: GeneratedQuestion, optionId: string): boolean {
  return q.options?.find((o) => o.id === optionId)?.isCorrect === true;
}
