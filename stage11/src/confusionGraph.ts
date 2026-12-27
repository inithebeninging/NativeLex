/** Stage 11 section 7: personal, DIRECTED confusion graph -- strictly separate from Stage8's
 * base (population-level) relation data. complement->compliment and compliment->complement are
 * tracked as distinct edges since a given learner's confusion is rarely symmetric.
 */
import type { ConfusionKind, QuestionType } from './types.js';

export interface ConfusionEdge {
  id: string; // studiedHeadwordId -> wrongAnswerHeadwordId, directional
  studiedHeadwordId: string;
  wrongAnswerHeadwordId: string;
  senseId: string | null;
  pos: string | null;
  kind: ConfusionKind;
  questionTypes: Set<QuestionType>;
  confusionCount: number;
  lastConfusedAt: number | null;
  recentCorrectDiscriminations: number;
  intensity: number; // 0..1, recency+frequency weighted
  intensiveFocusActive: boolean;
}

export interface ConfusionTriggerConfig {
  mode: 'consecutive_2_same_type_wrong' | '3_of_last_5_wrong';
  intensityDecayOnSuccessStreak: number;
  intensityHalfLifeDays: number;
}

export const DEFAULT_TRIGGER: ConfusionTriggerConfig = {
  mode: '3_of_last_5_wrong',
  intensityDecayOnSuccessStreak: 2,
  intensityHalfLifeDays: 14,
};

function edgeId(studied: string, wrong: string, kind: ConfusionKind): string {
  return `${studied}->${wrong}::${kind}`;
}

export function recordConfusion(
  edges: Map<string, ConfusionEdge>,
  studiedHeadwordId: string,
  wrongAnswerHeadwordId: string,
  kind: ConfusionKind,
  questionType: QuestionType,
  senseId: string | null,
  pos: string | null,
  now: number
): ConfusionEdge {
  const id = edgeId(studiedHeadwordId, wrongAnswerHeadwordId, kind);
  const existing = edges.get(id);
  const base: ConfusionEdge = existing ?? {
    id,
    studiedHeadwordId,
    wrongAnswerHeadwordId,
    senseId,
    pos,
    kind,
    questionTypes: new Set(),
    confusionCount: 0,
    lastConfusedAt: null,
    recentCorrectDiscriminations: 0,
    intensity: 0,
    intensiveFocusActive: false,
  };
  // immutable update -- never mutate an edge object already stored in the map in place, so
  // callers holding an earlier reference (e.g. a "before" snapshot in a test) see a stable value.
  const edge: ConfusionEdge = {
    ...base,
    questionTypes: new Set(base.questionTypes).add(questionType),
    confusionCount: base.confusionCount + 1,
    lastConfusedAt: now,
    recentCorrectDiscriminations: 0,
    intensity: Math.min(1, base.intensity + 0.3),
  };
  edges.set(id, edge);
  return edge;
}

export function recordSuccessfulDiscrimination(
  edges: Map<string, ConfusionEdge>,
  studiedHeadwordId: string,
  wrongAnswerHeadwordId: string,
  kind: ConfusionKind,
  config: ConfusionTriggerConfig = DEFAULT_TRIGGER
): ConfusionEdge | null {
  const id = edgeId(studiedHeadwordId, wrongAnswerHeadwordId, kind);
  const existing = edges.get(id);
  if (!existing) return null;
  const recentCorrectDiscriminations = existing.recentCorrectDiscriminations + 1;
  let intensity = existing.intensity;
  let intensiveFocusActive = existing.intensiveFocusActive;
  if (recentCorrectDiscriminations >= config.intensityDecayOnSuccessStreak) {
    intensity = Math.max(0, intensity - 0.4);
    intensiveFocusActive = intensity > 0.3;
  }
  const edge: ConfusionEdge = { ...existing, recentCorrectDiscriminations, intensity, intensiveFocusActive };
  edges.set(id, edge);
  return edge;
}

export function decayIntensity(edge: ConfusionEdge, now: number, config: ConfusionTriggerConfig = DEFAULT_TRIGGER): ConfusionEdge {
  if (edge.lastConfusedAt === null) return edge;
  const daysSince = (now - edge.lastConfusedAt) / 86_400_000;
  const halfLives = daysSince / config.intensityHalfLifeDays;
  const decayed = edge.intensity * Math.pow(0.5, halfLives);
  return { ...edge, intensity: decayed, intensiveFocusActive: decayed > 0.3 };
}

/** Of the two trigger definitions the spec asks to compare, this evaluates a recent-result
 * window (most-recent-last) against BOTH and returns which would currently fire -- used by the
 * simulation to compare strategies without hardcoding one as "the" policy. */
export function evaluateTriggers(recentResults: boolean[] /* true = correct */): Record<ConfusionTriggerConfig['mode'], boolean> {
  const lastTwo = recentResults.slice(-2);
  const consecutive2Wrong = lastTwo.length === 2 && lastTwo.every((r) => !r);
  const lastFive = recentResults.slice(-5);
  const wrongInLastFive = lastFive.filter((r) => !r).length;
  const threeOfFiveWrong = lastFive.length === 5 && wrongInLastFive >= 3;
  return { consecutive_2_same_type_wrong: consecutive2Wrong, '3_of_last_5_wrong': threeOfFiveWrong };
}
