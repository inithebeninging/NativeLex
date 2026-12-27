/** Six virtual learner personas. Pass/fail outcomes are SYNTHESIZED from each persona's
 * per-ability success probability -- this is an assumption, not a measurement of real human
 * learning, and is reported as such everywhere these personas are used. */
import type { MasteryAbility } from '../types.js';

export interface LearnerPersona {
  id: string;
  label: string;
  /** base P(correct) per ability, before mastery-based improvement over time */
  baseAccuracy: Record<MasteryAbility, number>;
  /** how much accuracy improves per successful FSRS review of that word (simple logistic-ish bump) */
  learningRate: number;
  /** probability the learner skips a given day entirely */
  dailySkipProbability: number;
  /** multiplies response time -- used only descriptively here, not for grading */
  responseTimeFactor: number;
  /** extra confusion probability specifically between spelling-confusable pairs */
  spellingConfusionBias: number;
}

export const PERSONAS: LearnerPersona[] = [
  {
    id: 'A', label: '대부분의 단어를 이미 아는 학습자',
    baseAccuracy: { recognition: 0.95, active_recall: 0.92, spelling: 0.9, listening: 0.88, contextual_usage: 0.9, collocation_chunk: 0.85, semantic_distinction: 0.88 },
    learningRate: 0.01, dailySkipProbability: 0.05, responseTimeFactor: 0.7, spellingConfusionBias: 0.02,
  },
  {
    id: 'B', label: '평균적인 중상급 학습자',
    baseAccuracy: { recognition: 0.75, active_recall: 0.6, spelling: 0.55, listening: 0.55, contextual_usage: 0.5, collocation_chunk: 0.45, semantic_distinction: 0.5 },
    learningRate: 0.03, dailySkipProbability: 0.1, responseTimeFactor: 1.0, spellingConfusionBias: 0.1,
  },
  {
    id: 'C', label: '의미는 알지만 활용에 약한 학습자',
    baseAccuracy: { recognition: 0.85, active_recall: 0.8, spelling: 0.5, listening: 0.5, contextual_usage: 0.35, collocation_chunk: 0.3, semantic_distinction: 0.5 },
    learningRate: 0.02, dailySkipProbability: 0.08, responseTimeFactor: 1.1, spellingConfusionBias: 0.1,
  },
  {
    id: 'D', label: '철자 혼동이 심한 학습자',
    baseAccuracy: { recognition: 0.7, active_recall: 0.55, spelling: 0.35, listening: 0.6, contextual_usage: 0.55, collocation_chunk: 0.45, semantic_distinction: 0.5 },
    learningRate: 0.02, dailySkipProbability: 0.1, responseTimeFactor: 1.0, spellingConfusionBias: 0.35,
  },
  {
    id: 'E', label: '신규 단어 기억에 어려움을 겪는 학습자',
    baseAccuracy: { recognition: 0.55, active_recall: 0.4, spelling: 0.4, listening: 0.4, contextual_usage: 0.35, collocation_chunk: 0.3, semantic_distinction: 0.35 },
    learningRate: 0.015, dailySkipProbability: 0.1, responseTimeFactor: 1.3, spellingConfusionBias: 0.15,
  },
  {
    id: 'F', label: '며칠 동안 학습하지 않는 학습자',
    baseAccuracy: { recognition: 0.7, active_recall: 0.55, spelling: 0.5, listening: 0.5, contextual_usage: 0.45, collocation_chunk: 0.4, semantic_distinction: 0.45 },
    learningRate: 0.02, dailySkipProbability: 0.4, responseTimeFactor: 1.0, spellingConfusionBias: 0.1,
  },
];

export function simulateCorrectness(
  persona: LearnerPersona,
  ability: MasteryAbility,
  reviewsSoFarForWord: number,
  rand: () => number
): boolean {
  const base = persona.baseAccuracy[ability];
  let improved = Math.min(0.98, base + persona.learningRate * reviewsSoFarForWord);
  if (ability === 'spelling') {
    improved = Math.max(0.05, improved - persona.spellingConfusionBias);
  }
  return rand() < improved;
}
