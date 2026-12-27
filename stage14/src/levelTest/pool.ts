/** Stage 14: the level test's question pool -- for every taught sense with a tier, at most one
 * multiple-choice question per category (vocabulary / nuance / collocation), built by the same
 * generators and leak guards lessons use (slotQuestions.levelTestQuestion). */
import type { Card } from '../../../stage10/src/types.js';
import type { WordEnrichment } from '../types.js';
import type { SlotQuestionResolver } from '../lessonWave/slotQuestions.js';
import { LEVEL_TEST_CONFIG, type LevelTestItem, type Tier } from './levelTest.js';

export function buildLevelTestPool(
  resolver: Pick<SlotQuestionResolver, 'levelTestQuestion'>,
  words: Iterable<WordEnrichment>,
  card: (headwordId: string) => Card | undefined,
  seed: number
): LevelTestItem[] {
  const pool: LevelTestItem[] = [];
  for (const w of words) {
    const c = card(w.headwordId);
    if (!c) continue;
    for (const sense of w.coreSenses) {
      if (!sense.level || !sense.tier) continue;
      for (const category of LEVEL_TEST_CONFIG.categoryOrder) {
        const question = resolver.levelTestQuestion(w.headwordId, c, sense, category, seed);
        if (question) pool.push({ senseId: sense.senseId, headwordId: w.headwordId, level: sense.level, tier: sense.tier as Tier, category, question });
      }
    }
  }
  return pool;
}
