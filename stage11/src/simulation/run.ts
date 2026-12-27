/** Stage 11 section 13: 30-day and 90-day simulations for 6 virtual learners, using an
 * injected FixedClock (no real waiting). Content realism (which words/question types exist)
 * comes from Stage10's real Pilot50 data bundle; PASS/FAIL outcomes are synthesized from the
 * persona model in virtualLearners.ts -- this file is a software-behavior test, not evidence
 * of real learning-efficiency gains.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { FixedClock } from '../types.js';
import type { LearningEvent, MasteryAbility, QuestionType, ReadinessState } from '../types.js';
import { LearningOrchestrator, type OrchestratorConfig } from '../learningOrchestrator.js';
import { PERSONAS, simulateCorrectness } from './virtualLearners.js';
import { buildSessionQueue, DEFAULT_QUEUE_CONFIG, type WordPools } from '../reviewQueue.js';
import { computeTypeWeights, weightedPick, type AdaptiveWeightConfig } from '../adaptivePractice.js';
import { DEFAULT_INTENSIVE_CONFIG } from '../intensiveLearning.js';
import { DEFAULT_MASTERY_POLICY } from '../masteryTracker.js';
import { DEFAULT_TRIGGER } from '../confusionGraph.js';
import { mulberry32 } from '../rng.js';

const OUT_DIR = new URL('../../output/', import.meta.url).pathname;
const BUNDLE_PATH = new URL('../../../stage10/data/pilot50_bundle.json', import.meta.url).pathname;

interface Bundle {
  cards: Record<string, { word: { headword_id: string; spelling: string }; usage: { collocations: unknown[]; chunks: unknown[]; examples: unknown[] } }>;
}
const bundle: Bundle = JSON.parse(readFileSync(BUNDLE_PATH, 'utf-8'));
const headwordIds = Object.keys(bundle.cards);

const ABILITY_MAPPING: Record<MasteryAbility, QuestionType[]> = {
  recognition: ['word_to_definition', 'listening_word_choice'],
  active_recall: ['definition_to_word', 'word_to_korean_gloss'],
  spelling: ['spelling_confusion', 'inflection_blank'],
  listening: ['listening_word_choice', 'listening_dictation'],
  contextual_usage: ['context_blank', 'context_meaning_choice', 'sentence_reassembly'],
  collocation_chunk: ['collocation_choice', 'chunk_blank'],
  semantic_distinction: ['context_meaning_choice', 'word_to_definition'],
};

const MIN_READINESS_RANK: Record<QuestionType, number> = {
  word_to_definition: 0, definition_to_word: 0, word_to_korean_gloss: 0, listening_word_choice: 0,
  spelling_confusion: 2, context_meaning_choice: 3, context_blank: 3, inflection_blank: 3,
  collocation_choice: 4, chunk_blank: 4, sentence_reassembly: 4, listening_dictation: 3,
};
const READINESS_ORDER: ReadinessState[] = ['unseen', 'introduced', 'recognition_ready', 'recall_ready', 'usage_ready', 'review_ready'];

function contentAvailable(headwordId: string, type: QuestionType): boolean {
  const card = bundle.cards[headwordId];
  if (!card) return false;
  if (type === 'collocation_choice') return card.usage.collocations.length > 0;
  if (type === 'chunk_blank') return card.usage.chunks.length > 0;
  if (type === 'context_blank' || type === 'context_meaning_choice' || type === 'sentence_reassembly' || type === 'listening_dictation') {
    return card.usage.examples.length > 0;
  }
  return true;
}

function eligibleTypes(readiness: ReadinessState, headwordId: string): QuestionType[] {
  const rank = READINESS_ORDER.indexOf(readiness);
  return (Object.keys(MIN_READINESS_RANK) as QuestionType[]).filter(
    (t) => MIN_READINESS_RANK[t] <= rank && contentAvailable(headwordId, t)
  );
}

const ORCH_CONFIG: OrchestratorConfig = {
  abilityQuestionTypeMapping: ABILITY_MAPPING,
  intensive: DEFAULT_INTENSIVE_CONFIG,
  mastery: DEFAULT_MASTERY_POLICY,
  confusionTrigger: DEFAULT_TRIGGER,
  requestRetention: 0.9,
  minSamplesForTimeSignal: 5,
};

const ADAPTIVE_CONFIG: AdaptiveWeightConfig = {
  abilityQuestionTypeMapping: ABILITY_MAPPING,
  initialAbilityWeights: {
    new: { recognition: 35, active_recall: 30, spelling: 15, listening: 15, contextual_usage: 5, collocation_chunk: 0, semantic_distinction: 0 },
    learning: { recognition: 20, active_recall: 25, spelling: 10, listening: 15, contextual_usage: 20, collocation_chunk: 5, semantic_distinction: 5 },
    advanced: { recognition: 10, active_recall: 15, spelling: 10, listening: 10, contextual_usage: 30, collocation_chunk: 12, semantic_distinction: 13 },
  },
  lowMasteryBoostFactor: 1.4,
  confusionBoostFactor: 1.5,
  recentOveruseDecay: 0.8,
  explorationFloor: 2,
};

function stageOf(readiness: ReadinessState): 'new' | 'learning' | 'advanced' {
  if (readiness === 'unseen' || readiness === 'introduced') return 'new';
  if (readiness === 'recognition_ready' || readiness === 'recall_ready') return 'learning';
  return 'advanced';
}

interface DayMetrics {
  day: number;
  personaId: string;
  skipped: boolean;
  questionsAsked: number;
  newWordsIntroduced: number;
  reviewsScheduled: number;
  reviewBacklog: number;
  earlyExits: number;
  intensiveRepeats: number;
  avgRetrievability: number;
}

function runPersonaSimulation(personaId: string, totalDays: number, seed: number): DayMetrics[] {
  const persona = PERSONAS.find((p) => p.id === personaId)!;
  const clock = new FixedClock(new Date(Date.UTC(2026, 0, 1, 9, 0, 0)));
  const orch = new LearningOrchestrator(clock, ORCH_CONFIG);
  const rand = mulberry32(seed);
  const metrics: DayMetrics[] = [];
  const introduced = new Set<string>();
  const newQueue = [...headwordIds];
  let eventCounter = 0;

  for (let day = 1; day <= totalDays; day++) {
    const skipped = rand() < persona.dailySkipProbability;
    let questionsAsked = 0;
    let newWordsIntroduced = 0;
    let earlyExits = 0;
    let intensiveRepeats = 0;

    if (!skipped) {
      const overdue = orch.fsrs.dueCards(clock.now()).map((c) => c.headwordId).filter((h, i, a) => a.indexOf(h) === i);
      const intensiveInProgress = Array.from(orch.intensive.values()).filter((p) => !p.completed).map((p) => p.headwordId);
      const backlog = overdue.length;
      const pools: WordPools = {
        overdue,
        dueToday: [],
        recentWrong: [],
        intensiveInProgress,
        newCandidates: newQueue.filter((h) => !introduced.has(h)),
        longTermConfusion: Array.from(orch.confusion.values()).filter((e) => e.intensiveFocusActive).map((e) => e.studiedHeadwordId),
        mastered: [],
      };
      const queue = buildSessionQueue(pools, DEFAULT_QUEUE_CONFIG).slice(0, 30);

      for (const item of queue) {
        if (item.group === 'new' && !introduced.has(item.headwordId)) {
          introduced.add(item.headwordId);
          newWordsIntroduced++;
        }
        const intensiveProgress = orch.getOrInitIntensive(item.headwordId);
        const readiness = intensiveProgress.readiness;
        const types = eligibleTypes(readiness, item.headwordId);
        if (types.length === 0) continue;

        const masteryByAbility: Partial<Record<MasteryAbility, ReturnType<typeof orch.getOrInitMastery>>> = {};
        for (const a of Object.keys(ABILITY_MAPPING) as MasteryAbility[]) {
          masteryByAbility[a] = orch.getOrInitMastery(item.headwordId, a, true);
        }
        const weights = computeTypeWeights(stageOf(readiness), masteryByAbility, [], {}, types, ADAPTIVE_CONFIG);
        const chosenType = weightedPick(weights, rand) ?? types[0]!;
        const abilities = orch.abilitiesForType(chosenType);
        const ability = abilities[0] ?? 'recognition';

        const priorReviews = orch.fsrs.get(item.headwordId, 'candidate')?.reviewLog.length ?? 0;
        const correct = simulateCorrectness(persona, ability, priorReviews, rand);
        if (intensiveProgress.completed) intensiveRepeats++;

        eventCounter++;
        const event: LearningEvent = {
          questionId: `sim-${personaId}-${day}-${eventCounter}`,
          headwordId: item.headwordId,
          senseId: 'candidate',
          questionType: chosenType,
          result: correct ? 'correct' : 'incorrect',
          userAnswer: null,
          selectedDistractor: correct ? null : 'synthetic_distractor',
          responseTimeMs: Math.round(3000 * persona.responseTimeFactor),
          hintUsed: false,
          attemptCount: 1,
          answeredAt: clock.now().getTime(),
          selfRating: null,
          errorType: correct ? null : 'synthetic',
          answerMode: chosenType === 'spelling_confusion' ? 'multiple_choice' : 'typed_word',
        };
        const result = orch.processEvent(event.questionId, event);
        if (orch.getOrInitIntensive(item.headwordId).exitReason === 'early_exit' && !intensiveProgress.completed && orch.getOrInitIntensive(item.headwordId).completed) {
          earlyExits++;
        }
        questionsAsked++;
        void result;
      }
    }

    const dueCount = orch.fsrs.dueCards(new Date(clock.now().getTime() + 86_400_000)).length;
    const retrievabilities = orch.fsrs.all().map((c) => orch.fsrs.retrievability(c.headwordId, c.senseId ?? 'candidate') ?? 0);
    const avgRetrievability = retrievabilities.length ? retrievabilities.reduce((a, b) => a + b, 0) / retrievabilities.length : 0;

    metrics.push({
      day, personaId, skipped, questionsAsked, newWordsIntroduced,
      reviewsScheduled: dueCount, reviewBacklog: orch.fsrs.dueCards(clock.now()).length,
      earlyExits, intensiveRepeats, avgRetrievability: Number(avgRetrievability.toFixed(4)),
    });

    clock.advance(24 * 3600 * 1000);
  }
  return metrics;
}

function toCsv(rows: DayMetrics[]): string {
  const header = 'day,personaId,skipped,questionsAsked,newWordsIntroduced,reviewsScheduled,reviewBacklog,earlyExits,intensiveRepeats,avgRetrievability';
  const lines = rows.map((r) => `${r.day},${r.personaId},${r.skipped},${r.questionsAsked},${r.newWordsIntroduced},${r.reviewsScheduled},${r.reviewBacklog},${r.earlyExits},${r.intensiveRepeats},${r.avgRetrievability}`);
  return [header, ...lines].join('\n');
}

const all30: DayMetrics[] = [];
const all90: DayMetrics[] = [];
for (const persona of PERSONAS) {
  all30.push(...runPersonaSimulation(persona.id, 30, 1000 + persona.id.charCodeAt(0)));
  all90.push(...runPersonaSimulation(persona.id, 90, 2000 + persona.id.charCodeAt(0)));
}

writeFileSync(OUT_DIR + 'simulation_30days.csv', toCsv(all30));
writeFileSync(OUT_DIR + 'simulation_90days.csv', toCsv(all90));

// ---- learner profile comparison summary ----
const comparisonRows = ['personaId,label,totalQuestions_90d,totalNewWords_90d,finalAvgRetrievability_90d,skippedDays_90d'];
for (const persona of PERSONAS) {
  const rows = all90.filter((r) => r.personaId === persona.id);
  const totalQ = rows.reduce((a, r) => a + r.questionsAsked, 0);
  const totalNew = rows.reduce((a, r) => a + r.newWordsIntroduced, 0);
  const finalRet = rows[rows.length - 1]?.avgRetrievability ?? 0;
  const skippedDays = rows.filter((r) => r.skipped).length;
  comparisonRows.push(`${persona.id},${persona.label},${totalQ},${totalNew},${finalRet},${skippedDays}`);
}
writeFileSync(OUT_DIR + 'learner_profile_comparison.csv', comparisonRows.join('\n'));

console.log(JSON.stringify({
  days30_rows: all30.length, days90_rows: all90.length,
  note: '정답/오답은 가상 학습자 모델에서 합성된 값 -- 실제 인간 학습 효과 측정 아님',
}, null, 2));
