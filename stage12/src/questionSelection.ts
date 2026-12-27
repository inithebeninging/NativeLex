/** Stage 12 improvements (1/5 and 2/5): fixes the sameTypeRate regression Stage11 measured
 * (0.234 -> 0.426) honestly -- the regression happened because the Stage11 simulation's
 * ability-weighted strategy applied recency dedup to WORD selection only, never fed real
 * recent-type counts into computeTypeWeights, and had no consecutive-same-type cap. Stage11's
 * adaptivePractice.ts itself is reused unmodified (computeTypeWeights/weightedPick) -- this
 * file is the missing caller-side wiring: three INDEPENDENT recency windows (word / sentence /
 * type, never conflated into one generic "recent items" list) plus a consecutive-type cap with
 * an explicit fallback when the cap would eliminate every eligible type.
 */
import { computeTypeWeights, weightedPick, type AdaptiveWeightConfig } from '../../stage11/src/adaptivePractice.js';
import type { AbilityRecord } from '../../stage11/src/masteryTracker.js';
import type { ConfusionEdge } from '../../stage11/src/confusionGraph.js';
import type { LearningStage, MasteryAbility, QuestionType } from './types.js';

export class RecencyWindow<T> {
  private items: T[] = [];
  constructor(private readonly maxWindow: number) {}
  record(item: T): void {
    this.items.push(item);
    if (this.items.length > this.maxWindow) this.items.shift();
  }
  lastN(n: number): T[] {
    return this.items.slice(-n);
  }
  counts(): Map<T, number> {
    const m = new Map<T, number>();
    for (const i of this.items) m.set(i, (m.get(i) ?? 0) + 1);
    return m;
  }
}

/** Word / sentence / question-type repetition are tracked as three SEPARATE windows -- a
 * sentence repeat and a word repeat are different failure modes and must never share one
 * dedup counter (conflating them was part of why Stage10's "76.7%" was ambiguous about which
 * kind of repeat it actually measured). */
export interface SelectionHistory {
  words: RecencyWindow<string>;
  sentences: RecencyWindow<string>;
  types: RecencyWindow<QuestionType>;
}

export function createSelectionHistory(maxWindow = 5): SelectionHistory {
  return { words: new RecencyWindow(maxWindow), sentences: new RecencyWindow(maxWindow), types: new RecencyWindow(maxWindow) };
}

export function recordSelection(history: SelectionHistory, headwordId: string, sentenceKey: string | null, type: QuestionType): void {
  history.words.record(headwordId);
  if (sentenceKey) history.sentences.record(sentenceKey);
  history.types.record(type);
}

export interface TypeSelectionConfig {
  /** How many of the MOST RECENT picks are blocked from repeating, e.g. 1 = never the same
   * type twice in a row. Only a soft block -- see fallback below. */
  consecutiveSameTypeCap: number;
}

export function pickQuestionTypeWithDedup(
  stage: LearningStage,
  masteryByAbility: Partial<Record<MasteryAbility, AbilityRecord>>,
  activeConfusions: ConfusionEdge[],
  eligibleTypes: QuestionType[],
  history: SelectionHistory,
  adaptiveConfig: AdaptiveWeightConfig,
  selectionConfig: TypeSelectionConfig,
  rand: () => number
): QuestionType | null {
  if (eligibleTypes.length === 0) return null;

  const recentTypeCounts: Partial<Record<QuestionType, number>> = {};
  for (const [t, c] of history.types.counts()) recentTypeCounts[t] = c;

  const weights = computeTypeWeights(stage, masteryByAbility, activeConfusions, recentTypeCounts, eligibleTypes, adaptiveConfig);

  const blocked = new Set(history.types.lastN(selectionConfig.consecutiveSameTypeCap));
  const filtered: Partial<Record<QuestionType, number>> = {};
  let filteredTotal = 0;
  for (const t of eligibleTypes) {
    if (blocked.has(t)) continue;
    filtered[t] = weights[t];
    filteredTotal += weights[t] ?? 0;
  }
  // Fallback: if the consecutive-cap would block every eligible type (e.g. only one type is
  // eligible at all), fall back to the unblocked distribution rather than returning null.
  const finalWeights = filteredTotal > 0 ? (filtered as Record<QuestionType, number>) : weights;
  return weightedPick(finalWeights, rand);
}
