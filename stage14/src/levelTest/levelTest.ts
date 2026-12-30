/** Stage 14: adaptive level test -- Part 1 (12) + Part 2 (6), multiple choice only.
 *
 * Part 1: 4 questions each at B2, C1 and C2 -> a first level: the highest level that it and every
 * level below it passed; B2 when even B2 is not passed.
 * Part 2: 6 more questions at that level, none of Part 1's words -> where in the level to start:
 *   early  (about 0-2 right) -> <level>_1
 *   middle (about 3-4 right) -> <level>_2
 *   late   (about 5-6 right) -> <next level>_1   (C2 stays at C2_3)
 * Every sense whose tier comes before the start tier is skipped by the scheduler -- per sense, so a
 * word's advanced C1/C2 sense is never skipped just because its basic sense was.
 *
 * Accuracy rules:
 *  - Anchors (anchors.ts): one fixed word per tier is always in Part 1, another per tier in Part 2.
 *  - Confidence: each answer carries sure / unsure / guess. A right answer counts 1 / 0.6 / 0.2; a
 *    confidently wrong answer counts -0.5 (a misconception), other wrong answers 0.
 *  - Softening, so one question cannot move the start far:
 *    - one item is worth at most 1 point either way;
 *    - a Part 1 level that misses the pass mark by less than half a point still passes when the
 *      level above it passed outright (one slip does not drop a whole level);
 *    - a misconception in a tier the result would skip lowers the start by one tier, never more.
 *
 * Pure: questions come from a caller-built pool, randomness from an injected `rand`.
 */
import type { CefrLevel } from '../types.js';
import type { GeneratedQuestion } from '../../../stage10/src/types.js';
import type { LevelTestCategory } from '../lessonWave/slotQuestions.js';
import { LEVEL_TEST_ANCHORS, type LevelTestAnchor } from './anchors.js';

export type Tier = `${CefrLevel}_${1 | 2 | 3}`;
export const LEVELS: readonly CefrLevel[] = ['B2', 'C1', 'C2'];
export const TIERS: readonly Tier[] = ['B2_1', 'B2_2', 'B2_3', 'C1_1', 'C1_2', 'C1_3', 'C2_1', 'C2_2', 'C2_3'];

export type Confidence = 'sure' | 'unsure' | 'guess';
export const CONFIDENCES: readonly Confidence[] = ['sure', 'unsure', 'guess'];

export const LEVEL_TEST_CONFIG = {
  part1PerLevel: 4,
  /** Kept for reference: the pass mark in plain right answers (3 of 4 sure answers). */
  part1PassPerLevel: 3,
  /** Pass mark in weighted credit: 3 sure, or 2 sure + 1 unsure. */
  part1PassCredit: 2.6,
  /** A level within this much of the pass mark still passes if the level above passed outright. */
  part1NearMissMargin: 0.5,
  part2Count: 6,
  /** Part 2 bands, inclusive upper bounds in right answers; compared on credit with +0.5 slack so
   * plain sure answers give exactly 0-2 / 3-4 / 5-6. */
  earlyMaxCorrect: 2,
  middleMaxCorrect: 4,
  /** Credit per answer. */
  credit: {
    correct: { sure: 1, unsure: 0.6, guess: 0.2 },
    wrong: { sure: -0.5, unsure: 0, guess: 0 },
  } as const satisfies Record<'correct' | 'wrong', Record<Confidence, number>>,
  /** Most tiers a misconception can pull the start down. */
  misconceptionMaxDrop: 1,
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
  /** True for a fixed anchor item (anchors.ts). */
  anchor?: boolean;
}

/** One graded answer. A plain boolean (older callers) counts as a sure right answer or a
 * no-confidence wrong answer, i.e. exactly the old unweighted rule. */
export interface LevelTestAnswer {
  correct: boolean;
  confidence: Confidence;
}
export type AnswerInput = boolean | LevelTestAnswer;

export type Band = 'early' | 'middle' | 'late';

export interface LevelTestResult {
  part1CorrectByLevel: Record<CefrLevel, number>;
  part1Level: CefrLevel;
  part2Correct: number;
  band: Band;
  startTier: Tier;
  /** Weighted credit per Part 1 level (absent in results saved before confidence existed). */
  part1CreditByLevel?: Record<CefrLevel, number>;
  part2Credit?: number;
  /** Confidently wrong answers, Part 1 + Part 2. */
  misconceptions?: number;
  /** The start tier before the misconception correction, when it applied. */
  adjustedFrom?: Tier;
}

export function tierIndex(tier: Tier): number {
  return TIERS.indexOf(tier);
}

function normalize(a: AnswerInput | undefined): LevelTestAnswer {
  if (a === undefined) return { correct: false, confidence: 'unsure' };
  if (typeof a === 'boolean') return { correct: a, confidence: a ? 'sure' : 'unsure' };
  return a;
}

export function answerCredit(a: AnswerInput): number {
  const { correct, confidence } = normalize(a);
  return LEVEL_TEST_CONFIG.credit[correct ? 'correct' : 'wrong'][confidence];
}

const round2 = (x: number): number => Math.round(x * 100) / 100;

function shuffle<T>(items: T[], rand: () => number): T[] {
  return items.map((item) => ({ item, r: rand() })).sort((a, b) => a.r - b.r).map((x) => x.item);
}

/** Picks `count` items, rotating categories and preferring the tiers least used so far, never two
 * items of the same word. Falls back to any category when one runs out. */
function pick(pool: LevelTestItem[], count: number, usedWords: Set<string>, rand: () => number, tierUse = new Map<Tier, number>()): LevelTestItem[] {
  const shuffled = shuffle(pool, rand);
  const out: LevelTestItem[] = [];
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

/** The anchor items of one level and part that the pool can serve (vocabulary preferred), then
 * random items up to `count`, in shuffled order. */
function pickWithAnchors(
  levelPool: LevelTestItem[], count: number, usedWords: Set<string>, rand: () => number, anchors: readonly LevelTestAnchor[]
): LevelTestItem[] {
  const anchored: LevelTestItem[] = [];
  const tierUse = new Map<Tier, number>();
  for (const a of anchors) {
    if (anchored.length >= count) break;
    const options = levelPool.filter((x) => x.senseId === a.senseId && !usedWords.has(x.headwordId));
    const choice = LEVEL_TEST_CONFIG.categoryOrder.map((c) => options.find((o) => o.category === c)).find((x) => x !== undefined);
    if (!choice) continue;
    anchored.push({ ...choice, anchor: true });
    usedWords.add(choice.headwordId);
    tierUse.set(choice.tier, (tierUse.get(choice.tier) ?? 0) + 1);
  }
  const rest = pick(levelPool.filter((x) => !anchored.some((y) => y.senseId === x.senseId)), count - anchored.length, usedWords, rand, tierUse);
  return shuffle([...anchored, ...rest], rand);
}

function anchorsFor(level: CefrLevel, part: 1 | 2, anchors: readonly LevelTestAnchor[]): LevelTestAnchor[] {
  return anchors.filter((a) => a.part === part && a.tier.startsWith(level));
}

export function buildPart1(pool: LevelTestItem[], rand: () => number, anchors: readonly LevelTestAnchor[] = LEVEL_TEST_ANCHORS): LevelTestItem[] {
  const usedWords = new Set<string>();
  // Part 2 anchors are kept out of Part 1 so Part 2 can always use them.
  const reserved = new Set(anchors.filter((a) => a.part === 2).map((a) => a.senseId));
  const reservedWords = new Set(pool.filter((x) => reserved.has(x.senseId)).map((x) => x.headwordId));
  const open = pool.filter((x) => !reservedWords.has(x.headwordId));
  return LEVELS.flatMap((level) =>
    pickWithAnchors(open.filter((x) => x.level === level), LEVEL_TEST_CONFIG.part1PerLevel, usedWords, rand, anchorsFor(level, 1, anchors))
  );
}

export function buildPart2(
  pool: LevelTestItem[], level: CefrLevel, part1: LevelTestItem[], rand: () => number, anchors: readonly LevelTestAnchor[] = LEVEL_TEST_ANCHORS
): LevelTestItem[] {
  const usedWords = new Set(part1.map((x) => x.headwordId));
  const usedSenses = new Set(part1.map((x) => x.senseId));
  return pickWithAnchors(
    pool.filter((x) => x.level === level && !usedSenses.has(x.senseId)), LEVEL_TEST_CONFIG.part2Count, usedWords, rand, anchorsFor(level, 2, anchors)
  );
}

export function judgePart1(
  items: LevelTestItem[], answers: AnswerInput[]
): { level: CefrLevel; correctByLevel: Record<CefrLevel, number>; creditByLevel: Record<CefrLevel, number> } {
  const correctByLevel = { B2: 0, C1: 0, C2: 0 } as Record<CefrLevel, number>;
  const creditByLevel = { B2: 0, C1: 0, C2: 0 } as Record<CefrLevel, number>;
  items.forEach((item, i) => {
    const a = normalize(answers[i]);
    if (a.correct) correctByLevel[item.level]++;
    creditByLevel[item.level] += answerCredit(a);
  });
  for (const l of LEVELS) creditByLevel[l] = round2(creditByLevel[l]);
  const { part1PassCredit: pass, part1NearMissMargin: margin } = LEVEL_TEST_CONFIG;
  const passes = (i: number): boolean => {
    const credit = creditByLevel[LEVELS[i]!];
    if (credit >= pass) return true;
    const above = LEVELS[i + 1];
    return credit >= pass - margin && above !== undefined && creditByLevel[above] >= pass;
  };
  let level: CefrLevel = 'B2';
  for (let i = 0; i < LEVELS.length; i++) {
    if (passes(i)) level = LEVELS[i]!;
    else break;
  }
  return { level, correctByLevel, creditByLevel };
}

/** Band for a Part 2 score -- right answers or weighted credit. */
export function bandFor(part2Credit: number): Band {
  if (part2Credit < LEVEL_TEST_CONFIG.earlyMaxCorrect + 0.5) return 'early';
  if (part2Credit < LEVEL_TEST_CONFIG.middleMaxCorrect + 0.5) return 'middle';
  return 'late';
}

export function startTierFor(level: CefrLevel, band: Band): Tier {
  if (band === 'early') return `${level}_1`;
  if (band === 'middle') return `${level}_2`;
  const next = LEVELS[LEVELS.indexOf(level) + 1];
  return next ? `${next}_1` : 'C2_3';
}

/** Scores a full test. `part2Items` (optional for older callers) lets Part 2 misconceptions count
 * toward the one-tier correction too. */
export function scoreLevelTest(
  part1: LevelTestItem[], part1Answers: AnswerInput[], part2Answers: AnswerInput[], part2Items: LevelTestItem[] = []
): LevelTestResult {
  const { level, correctByLevel, creditByLevel } = judgePart1(part1, part1Answers);
  const p2 = part2Answers.map(normalize);
  const part2Correct = p2.filter((a) => a.correct).length;
  const part2Credit = round2(Math.max(0, p2.reduce((sum, a) => sum + answerCredit(a), 0)));
  const band = bandFor(part2Credit);
  const computed = startTierFor(level, band);

  const misconceptionTiers = [
    ...part1.map((item, i) => ({ item, a: normalize(part1Answers[i]) })),
    ...part2Items.map((item, i) => ({ item, a: p2[i] ?? normalize(undefined) })),
  ]
    .filter(({ item, a }) => !a.correct && a.confidence === 'sure' && item.tier !== undefined)
    .map(({ item }) => tierIndex(item.tier));
  const start = tierIndex(computed);
  const below = misconceptionTiers.filter((t) => t >= 0 && t < start);
  const startTier = below.length > 0 ? TIERS[Math.max(Math.min(...below), start - LEVEL_TEST_CONFIG.misconceptionMaxDrop)]! : computed;

  return {
    part1CorrectByLevel: correctByLevel,
    part1Level: level,
    part2Correct,
    band,
    startTier,
    part1CreditByLevel: creditByLevel,
    part2Credit,
    misconceptions: misconceptionTiers.length,
    ...(startTier !== computed ? { adjustedFrom: computed } : {}),
  };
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
