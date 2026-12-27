/** Per-CEFR-level progress for the home screen: how many core senses of each level (B2/C1/C2,
 * summed over its three tiers B2_1..C2_3) the learner has studied or graduated, out of all
 * senses of that level, plus how many the level test skipped. Pure and read-only: it only reads
 * enrichment tiers and existing graduation state, never FSRS or the scheduler. */
import { graduationKey, isGraduated } from '../../../stage14/src/mastery/graduation.js';
import type { GraduationState, MasterySignalConfig } from '../../../stage14/src/mastery/types.js';
import { LEVELS, TIERS } from '../../../stage14/src/levelTest/levelTest.js';
import type { WordEnrichment } from '../../../stage14/src/types.js';

export type CefrLevelName = (typeof LEVELS)[number];

export interface LevelProgress {
  level: CefrLevelName;
  /** Every core sense tagged with one of this level's three tiers. */
  total: number;
  /** Senses with at least one real exposure (graduated ones included). */
  learned: number;
  graduated: number;
  /** Senses the level test marked as skipped (counted in total, shown separately). */
  skipped: number;
  learnedPercent: number;
  graduatedPercent: number;
}

function percent(n: number, total: number): number {
  return total === 0 ? 0 : Math.round((n / total) * 100);
}

export function levelProgress(
  enrichment: ReadonlyMap<string, WordEnrichment>,
  graduation: ReadonlyMap<string, GraduationState>,
  skippedSenses: ReadonlySet<string>,
  config: MasterySignalConfig,
): LevelProgress[] {
  const counts = new Map(LEVELS.map((l) => [l, { total: 0, learned: 0, graduated: 0, skipped: 0 }]));
  for (const word of enrichment.values()) {
    for (const sense of word.coreSenses) {
      if (!sense.tier || !TIERS.includes(sense.tier)) continue;
      const c = counts.get(sense.tier.slice(0, 2) as CefrLevelName)!;
      c.total++;
      if (skippedSenses.has(sense.senseId)) c.skipped++;
      const state = graduation.get(graduationKey(word.headwordId, sense.senseId));
      if (state && state.totalExposures > 0) c.learned++;
      if (state && isGraduated(state, config)) c.graduated++;
    }
  }
  return LEVELS.map((level) => {
    const c = counts.get(level)!;
    return { level, ...c, learnedPercent: percent(c.learned, c.total), graduatedPercent: percent(c.graduated, c.total) };
  });
}
