/** Stage 14: runs the level test once per scenario (B2 early, C1 middle, C2 late) against the real
 * question pool, with scripted answers, and reports what the scheduler would then skip.
 *
 *   npx tsx src/simulation/levelTestScenarios.ts
 *
 * Writes output/level_test_scenarios.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Card, DataBundle, GeneratedQuestion, QuestionType } from '../../../stage10/src/types.js';
import { GENERATORS } from '../../../stage10/src/generators/index.js';
import { mulberry32 } from '../../../stage10/src/rng.js';
import { loadAllEnrichment } from '../enrichmentLoader.js';
import { linkToCoreSense } from '../generators/questionGuards.js';
import { createSlotQuestionResolver } from '../lessonWave/slotQuestions.js';
import { startGraduation } from '../mastery/graduation.js';
import { loadMasterySignalConfig } from '../mastery/masterySignalConfigLoader.js';
import { buildLevelTestPool } from '../levelTest/pool.js';
import { buildPart1, buildPart2, judgePart1, scoreLevelTest, skippedSenseIds, type LevelTestItem, type Tier } from '../levelTest/levelTest.js';
import type { CefrLevel } from '../types.js';

const STAGE14_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_ROOT = join(STAGE14_ROOT, '..');

interface Scenario {
  name: string;
  /** How many of each Part 1 level's 4 questions the scripted learner gets right. */
  part1Correct: Record<CefrLevel, number>;
  part2Correct: number;
}

const SCENARIOS: Scenario[] = [
  { name: 'B2 early', part1Correct: { B2: 2, C1: 1, C2: 0 }, part2Correct: 1 },
  { name: 'C1 middle', part1Correct: { B2: 4, C1: 3, C2: 1 }, part2Correct: 4 },
  { name: 'C2 late', part1Correct: { B2: 4, C1: 4, C2: 4 }, part2Correct: 6 },
];

function main(): void {
  const raw = JSON.parse(readFileSync(join(REPO_ROOT, 'stage10', 'data', 'nativelex_bundle.json'), 'utf-8'));
  const bundle: DataBundle = { schema_version: raw.schema_version, phase: raw.phase, word_count: raw.word_count, cards: raw.cards, distractors: raw.distractors, explanations: raw.explanations, beta600_gap_fill_summary: null };
  const enrichment = loadAllEnrichment();
  const curriculum = JSON.parse(readFileSync(join(STAGE14_ROOT, 'data', 'curriculum', 'curriculum_order.json'), 'utf-8'));
  const config = loadMasterySignalConfig();

  const forced = (card: Card, type: QuestionType, seed: number): GeneratedQuestion | null => {
    for (let k = 0; k < 6; k++) {
      const q = GENERATORS[type](bundle, card, seed + k * 7919);
      if (!q) return null;
      const kept = linkToCoreSense(q, enrichment.get(card.word.headword_id), card);
      if (kept) return kept;
    }
    return null;
  };
  const resolver = createSlotQuestionResolver({
    enrichment: (h) => enrichment.get(h),
    card: (h) => bundle.cards[h],
    graduationFor: (h, s) => startGraduation(h, s),
    masterySignalConfig: config,
    forcedType: (_h, card, type, seed) => forced(card, type, seed),
    adaptive: () => null,
  });

  const pool = buildLevelTestPool(resolver, enrichment.values(), (h) => bundle.cards[h], 11);
  const tierBySense = new Map<string, Tier>(curriculum.units.map((u: { senseId: string; tier: Tier }) => [u.senseId, u.tier]));
  const spelling = (h: string) => bundle.cards[h]!.word.spelling;
  const poolSummary = Object.fromEntries(['B2', 'C1', 'C2'].map((l) => [l, Object.fromEntries(['vocabulary', 'nuance', 'collocation'].map((c) => [c, pool.filter((x) => x.level === l && x.category === c).length]))]));

  const reports = SCENARIOS.map((sc, i) => {
    const rand = mulberry32(1000 + i);
    const part1 = buildPart1(pool, rand);
    // Scripted answers: the first N questions of each level right, the rest wrong.
    const seen: Record<string, number> = {};
    const part1Answers = part1.map((item) => (seen[item.level] = (seen[item.level] ?? 0) + 1) <= sc.part1Correct[item.level]);
    const level = judgePart1(part1, part1Answers).level;
    const part2 = buildPart2(pool, level, part1, rand);
    const part2Answers = part2.map((_, k) => k < sc.part2Correct);
    const result = scoreLevelTest(part1, part1Answers, part2Answers, part2);
    const skipped = skippedSenseIds(result.startTier, tierBySense);

    // The first chapter that still teaches something, and its first 4 words.
    const firstChapter = curriculum.chapters.find((ch: { senseIdsByHeadword: Record<string, string[]> }) => Object.values(ch.senseIdsByHeadword).some((ids) => ids.some((id) => !skipped.has(id))));
    const firstWords = firstChapter ? Object.entries(firstChapter.senseIdsByHeadword as Record<string, string[]>).filter(([, ids]) => ids.some((id) => !skipped.has(id))).slice(0, 4).map(([h, ids]) => `${spelling(h)} (${tierBySense.get(ids.find((id) => !skipped.has(id))!)})`) : [];
    // A polysemous word whose basic sense is skipped but an advanced sense is kept.
    const split = Array.from(enrichment.values()).find((w) => w.coreSenses.some((s) => skipped.has(s.senseId)) && w.coreSenses.some((s) => !skipped.has(s.senseId)));
    const describe = (items: LevelTestItem[]) => items.map((x) => `${x.anchor ? '[anchor] ' : ''}${x.level}/${x.tier} ${x.category} ${spelling(x.headwordId)} [${x.question.questionType}]`);
    return {
      scenario: sc.name,
      part1: describe(part1),
      anchors: { part1: part1.filter((x) => x.anchor).length, part2: part2.filter((x) => x.anchor).length },
      part1CorrectByLevel: result.part1CorrectByLevel,
      part1Level: result.part1Level,
      part2: describe(part2),
      part2Correct: result.part2Correct,
      band: result.band,
      startTier: result.startTier,
      skippedSenses: skipped.size,
      keptSenses: tierBySense.size - skipped.size,
      part2RepeatsPart1Word: part2.some((x) => part1.some((y) => y.headwordId === x.headwordId)),
      firstChapterIndex: firstChapter?.chapterIndex ?? null,
      firstWords,
      senseLevelSkipExample: split ? `${split.spelling}: ${split.coreSenses.map((s) => `${s.tier}${skipped.has(s.senseId) ? ' skipped' : ' kept'}`).join(', ')}` : null,
    };
  });

  const out = { poolSize: pool.length, poolByLevelAndCategory: poolSummary, scenarios: reports };
  writeFileSync(join(STAGE14_ROOT, 'output', 'level_test_scenarios.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main();
