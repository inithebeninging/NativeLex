/** Stage 12 section 5 simulation: Pilot50 and Beta600, driven through the FULL curriculum
 * stack (chapters -> waves -> lessons -> Daily/Review/My Lexicon paths), using Stage11's own
 * virtual-learner personas for pass/fail synthesis (reused, not reinvented) and an injected
 * FixedClock (no real waiting). Software-behavior test, not evidence of real learning gains --
 * same caveat Stage11 already carries.
 */
import { writeFileSync } from 'node:fs';
import { FixedClock } from '../types.js';
import type { LearningEvent, MasteryAbility, PoolId, QuestionType, ReadinessState, WordSummary } from '../types.js';
import { loadPool } from '../contentBundleLoader.js';
import { SessionOrchestrator } from '../sessionOrchestrator.js';
import { buildAdaptiveWeightConfig, buildOrchestratorConfig, buildReviewQueueConfig } from '../stage11ConfigLoader.js';
import {
  buildChapters, startWave, nextIntakeCandidates, recordIntroduced, completeWaveIfReady,
  incrementLessonsCompleted, buildDailyLessonPlan, buildReviewLessonPlan,
  buildTimeAttackPlan, hasReachedDailyGoal, type WaveConfig,
} from '../curriculum.js';
import { registerExpression, resolveMatch, identityForLexiconEntry, type MatchingPolicy } from '../myLexicon.js';
import { PERSONAS, simulateCorrectness } from '../../../stage11/src/simulation/virtualLearners.js';
import { localDateKey } from '../localDate.js';
import { mulberry32 } from '../../../stage11/src/rng.js';
import type { LexiconEntry } from '../types.js';

const OUT_DIR = new URL('../../output/', import.meta.url).pathname;

const ABILITY_MAPPING = buildOrchestratorConfig().abilityQuestionTypeMapping;
const MIN_READINESS_RANK: Record<QuestionType, number> = {
  word_to_definition: 0, definition_to_word: 0, word_to_korean_gloss: 0, listening_word_choice: 0,
  spelling_confusion: 2, context_meaning_choice: 3, context_blank: 3, inflection_blank: 3,
  collocation_choice: 4, chunk_blank: 4, sentence_reassembly: 4, listening_dictation: 3,
};
const READINESS_ORDER: ReadinessState[] = ['unseen', 'introduced', 'recognition_ready', 'recall_ready', 'usage_ready', 'review_ready'];
const TYPED_ANSWER_TYPES: Set<QuestionType> = new Set(['definition_to_word', 'word_to_korean_gloss', 'spelling_confusion', 'inflection_blank']);

function contentAvailable(word: WordSummary, type: QuestionType): boolean {
  if (type === 'collocation_choice') return word.collocationCount > 0;
  if (type === 'chunk_blank') return word.chunkCount > 0;
  if (type === 'context_blank' || type === 'context_meaning_choice' || type === 'sentence_reassembly' || type === 'listening_dictation') return word.exampleCount > 0;
  if (type === 'spelling_confusion') return word.hasValidatedSpellingDistractors;
  return true;
}

function eligibleTypesFor(word: WordSummary, readiness: ReadinessState): QuestionType[] {
  const rank = READINESS_ORDER.indexOf(readiness);
  return (Object.keys(MIN_READINESS_RANK) as QuestionType[]).filter((t) => MIN_READINESS_RANK[t] <= rank && contentAvailable(word, t));
}

function measureConsecutiveRepeat(picks: QuestionType[]): number {
  let same = 0;
  for (let i = 1; i < picks.length; i++) if (picks[i] === picks[i - 1]) same++;
  return picks.length > 1 ? same / (picks.length - 1) : 0;
}

function stageOf(readiness: ReadinessState): 'new' | 'learning' | 'advanced' {
  if (readiness === 'unseen' || readiness === 'introduced') return 'new';
  if (readiness === 'recognition_ready' || readiness === 'recall_ready') return 'learning';
  return 'advanced';
}

function abilityForType(type: QuestionType): MasteryAbility {
  for (const [ability, types] of Object.entries(ABILITY_MAPPING) as Array<[MasteryAbility, QuestionType[]]>) {
    if (types.includes(type)) return ability;
  }
  return 'recognition';
}

const WAVE_CONFIG: WaveConfig = {
  candidateMultiplierDefault: 2.5,
  completion: { mode: 'either', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: 40 },
  waveNewIntakeTaperStartRatio: 0.6,
};
const LESSON_BUDGET = { questionsPerLesson: 10, secondsPerQuestionEstimate: 18 };
const LEXICON_POLICY: MatchingPolicy = {
  exactSpellingSingleSenseConfidence: 'auto_high', exactSpellingMultipleSenseConfidence: 'needs_confirmation',
  fuzzyMatchConfidence: 'needs_confirmation', noMatchConfidence: 'unmatched_manual', fuzzyMatchMaxEditDistance: 1,
};

interface DayRow {
  day: number; poolId: PoolId; personaId: string; skipped: boolean; lessonsCompletedToday: number;
  dailyGoalReached: boolean; dailyQuestions: number; reviewQuestions: number; newWordsIntroduced: number;
  waveIndex: number; chapterIndex: number; waveStatus: string; reviewBacklogAcrossAll: number;
  forcedAbsenceDay: boolean;
}

function runOne(poolId: PoolId, personaId: string, totalDays: number, seed: number, forcedAbsenceStartDay: number) {
  const persona = PERSONAS.find((p) => p.id === personaId)!;
  const pool = loadPool(poolId);
  const chapterSize = poolId === 'pilot50' ? 10 : 50;
  const chapters = buildChapters(pool, chapterSize);
  const wordBywId = new Map(pool.map((w) => [w.headwordId, w]));
  const clock = new FixedClock(new Date(Date.UTC(2026, 0, 1, 9, 0, 0)));
  const rand = mulberry32(seed);

  const orch = new SessionOrchestrator(clock, {
    orchestratorConfig: buildOrchestratorConfig(),
    adaptiveConfig: buildAdaptiveWeightConfig(),
    queueConfig: buildReviewQueueConfig(),
    dailyLessonGoal: 2,
    learnerUtcOffsetMinutes: 0,
    selectionWindow: 5,
    typeSelection: { consecutiveSameTypeCap: 1 },
  });

  let chapterIndex = 0;
  const assignedInChapter = new Set<string>();
  let wave = startWave(poolId, chapters[0]!, 0, 10, assignedInChapter, WAVE_CONFIG, clock);
  const completedWaves: Array<{ waveId: string; chapterIndex: number; waveIndex: number; timeAttackUnlocked: boolean }> = [];
  const completedChapters: number[] = [];

  let lexiconEntries: LexiconEntry[] = [];
  let lexiconIdCounter = 0;
  const lexiconMakeId = () => `lex-${personaId}-${lexiconIdCounter++}`;
  let lexiconAutoHigh = 0, lexiconNeedsConfirmation = 0, lexiconUnmatched = 0, lexiconDeduped = 0;

  const rows: DayRow[] = [];
  const allTypePicks: QuestionType[] = [];

  function processOneItem(headwordId: string): { type: QuestionType; correct: boolean } {
    const word = wordBywId.get(headwordId);
    const readiness = orch.stage11.intensive.get(headwordId)?.readiness ?? 'unseen';
    const eligible = word ? eligibleTypesFor(word, readiness) : ['word_to_definition' as QuestionType];
    const stage = stageOf(readiness);
    const type = orch.pickNextType(stage, headwordId, eligible.length > 0 ? eligible : ['word_to_definition'], rand) ?? 'word_to_definition';
    const ability = abilityForType(type);
    const reviewsSoFar = orch.stage11.fsrs.get(headwordId, 'candidate')?.fsrsCard.reps ?? 0;
    const correct = simulateCorrectness(persona, ability, reviewsSoFar, rand);
    const otherWords = pool.filter((w) => w.headwordId !== headwordId);
    const distractor = !correct && otherWords.length > 0 ? otherWords[Math.floor(rand() * otherWords.length)]!.headwordId : null;
    const event: LearningEvent = {
      questionId: `${headwordId}-${clock.now().getTime()}-${Math.floor(rand() * 1e9)}`,
      headwordId, senseId: 'candidate', questionType: type, result: correct ? 'correct' : 'incorrect',
      userAnswer: null, selectedDistractor: distractor, responseTimeMs: Math.round(1000 * persona.responseTimeFactor),
      hintUsed: false, attemptCount: 1, answeredAt: clock.now().getTime(), selfRating: null, errorType: null,
      answerMode: TYPED_ANSWER_TYPES.has(type) ? 'typed_word' : type === 'sentence_reassembly' ? 'reassembly' : 'multiple_choice',
    };
    const sentenceKey = `${headwordId}:${type}`;
    const result = orch.recordAnswer(event.questionId, event, sentenceKey, {});
    if (result.applied) {
      allTypePicks.push(type);
      wave = recordIntroduced(wave, [headwordId]);
      const meetsBar = READINESS_ORDER.indexOf(result.readiness) >= READINESS_ORDER.indexOf(wave.completionCriteria.minReadinessForConfirmed);
      wave = orch.confirmWaveWordIfReady(wave, headwordId, meetsBar);
    }
    return { type, correct };
  }

  function advanceWaveAndChapterIfNeeded(): void {
    wave = completeWaveIfReady(wave, clock);
    if (wave.status !== 'completed' || completedWaves.some((w) => w.waveId === wave.waveId)) return;

    completedWaves.push({ waveId: wave.waveId, chapterIndex: wave.chapterIndex, waveIndex: wave.waveIndex, timeAttackUnlocked: wave.timeAttackUnlocked });
    for (const h of wave.candidateHeadwordIds) assignedInChapter.add(h);
    // Time Attack: unlocked, exercised once here, never feeds back into any completion check.
    buildTimeAttackPlan(`ta-${wave.waveId}`, wave, { questionCount: 5, timeLimitSeconds: 60 }, rand);

    const chapterFullyAssigned = chapters[chapterIndex]!.headwordIds.every((h) => assignedInChapter.has(h));
    if (chapterFullyAssigned) {
      if (!completedChapters.includes(chapterIndex)) completedChapters.push(chapterIndex);
      if (chapterIndex + 1 < chapters.length) chapterIndex += 1;
    }

    const nextChapter = chapters[chapterIndex]!;
    const remainingInChapter = nextChapter.headwordIds.filter((h) => !assignedInChapter.has(h));
    if (remainingInChapter.length > 0) {
      const nextWaveIndex = chapterFullyAssigned ? 0 : wave.waveIndex + 1;
      wave = startWave(poolId, nextChapter, nextWaveIndex, 10, assignedInChapter, WAVE_CONFIG, clock);
    }
  }

  for (let day = 1; day <= totalDays; day++) {
    clock.set(new Date(Date.UTC(2026, 0, 1, 9, 0, 0) + day * 86_400_000));
    const localDate = localDateKey(clock.now(), 0);
    orch.advanceToLocalDate(localDate);

    const forcedAbsenceDay = day >= forcedAbsenceStartDay && day < forcedAbsenceStartDay + 10;
    const skipped = forcedAbsenceDay || rand() < persona.dailySkipProbability;

    let dailyQuestions = 0;
    let reviewQuestions = 0;
    let newWordsIntroduced = 0;

    if (!skipped) {
      const lessonsThisDay = 2 + (rand() < 0.2 ? 1 : 0); // sometimes one extra lesson beyond the goal
      for (let lesson = 0; lesson < lessonsThisDay; lesson++) {
        advanceWaveAndChapterIfNeeded();
        const newCandidates = nextIntakeCandidates(wave, 3, WAVE_CONFIG);
        const overdueInWave = orch.stage11.fsrs.dueCards(clock.now()).map((c) => c.headwordId).filter((h) => wave.candidateHeadwordIds.includes(h));
        const plan = buildDailyLessonPlan(`d-${day}-${lesson}`, { wave, overdueInWave, recentWrongInWave: [], newCandidates, queueConfig: buildReviewQueueConfig() }, LESSON_BUDGET);
        const beforeIntroduced = wave.introducedHeadwordIds.length;
        for (const item of plan.items) processOneItem(item.headwordId);
        newWordsIntroduced += Math.max(0, wave.introducedHeadwordIds.length - beforeIntroduced);
        dailyQuestions += plan.items.length;
        wave = incrementLessonsCompleted(wave);
        orch.completeLesson();
      }

      if (day % 7 === 0) {
        const overdueAll = orch.stage11.fsrs.dueCards(clock.now()).map((c) => c.headwordId);
        const reviewPlan = buildReviewLessonPlan(`r-${day}`, { overdueAcrossAllWaves: overdueAll, dueTodayAcrossAllWaves: [], longTermConfusion: [], queueConfig: buildReviewQueueConfig() }, LESSON_BUDGET);
        for (const item of reviewPlan.items) processOneItem(item.headwordId);
        reviewQuestions += reviewPlan.items.length;
      }

      if (day % 10 === 0) {
        const candidateWord = pool[Math.floor(rand() * pool.length)]!;
        const expression = rand() < 0.5 ? candidateWord.spelling : `my own phrase ${day}`;
        const result = registerExpression(lexiconEntries, {
          expression, status: rand() < 0.5 ? 'new_to_me' : 'forgotten', type: 'word', meaning: null,
          personalNote: null, source: 'simulation', contextText: `context sentence on day ${day}`,
        }, pool, LEXICON_POLICY, 20, clock.now().toISOString(), lexiconMakeId);
        if (!result.isNew) lexiconDeduped++;
        else if (result.entry.matchConfidence === 'auto_high') lexiconAutoHigh++;
        else if (result.entry.matchConfidence === 'needs_confirmation') lexiconNeedsConfirmation++;
        else lexiconUnmatched++;
        lexiconEntries = result.entries;
        const identity = identityForLexiconEntry(result.entry);
        processOneItem(identity.headwordId);
      }

      advanceWaveAndChapterIfNeeded();
    }

    rows.push({
      day, poolId, personaId, skipped, lessonsCompletedToday: orch.dailyProgress.lessonsCompletedToday,
      dailyGoalReached: hasReachedDailyGoal(orch.dailyProgress), dailyQuestions, reviewQuestions, newWordsIntroduced,
      waveIndex: wave.waveIndex, chapterIndex: wave.chapterIndex, waveStatus: wave.status,
      reviewBacklogAcrossAll: orch.stage11.fsrs.dueCards(clock.now()).length, forcedAbsenceDay,
    });
  }

  return {
    rows,
    summary: {
      poolId, personaId, totalDays, wavesCompleted: completedWaves.length, chaptersCompleted: completedChapters.length,
      timeAttackUnlocks: completedWaves.filter((w) => w.timeAttackUnlocked).length,
      lexicon: { autoHigh: lexiconAutoHigh, needsConfirmation: lexiconNeedsConfirmation, unmatched: lexiconUnmatched, deduped: lexiconDeduped, total: lexiconEntries.length },
      finalReviewBacklog: rows[rows.length - 1]!.reviewBacklogAcrossAll,
      totalQuestionsAsked: allTypePicks.length,
      sameTypeConsecutiveRate: measureConsecutiveRepeat(allTypePicks),
    },
  };
}

function toCsv(rows: DayRow[]): string {
  const header = 'day,poolId,personaId,skipped,lessonsCompletedToday,dailyGoalReached,dailyQuestions,reviewQuestions,newWordsIntroduced,waveIndex,chapterIndex,waveStatus,reviewBacklogAcrossAll,forcedAbsenceDay';
  const lines = rows.map((r) => [r.day, r.poolId, r.personaId, r.skipped, r.lessonsCompletedToday, r.dailyGoalReached, r.dailyQuestions, r.reviewQuestions, r.newWordsIntroduced, r.waveIndex, r.chapterIndex, r.waveStatus, r.reviewBacklogAcrossAll, r.forcedAbsenceDay].join(','));
  return [header, ...lines].join('\n');
}

const RUNS: Array<{ poolId: PoolId; personaId: string; days: number }> = [
  { poolId: 'pilot50', personaId: 'B', days: 60 },
  { poolId: 'pilot50', personaId: 'E', days: 60 },
  { poolId: 'pilot50', personaId: 'F', days: 60 },
  { poolId: 'beta600', personaId: 'B', days: 90 },
  { poolId: 'beta600', personaId: 'E', days: 90 },
  { poolId: 'beta600', personaId: 'F', days: 90 },
];

const allRows: DayRow[] = [];
const summaries: unknown[] = [];
for (const run of RUNS) {
  const { rows, summary } = runOne(run.poolId, run.personaId, run.days, 12345 + run.poolId.length + run.personaId.charCodeAt(0), Math.floor(run.days / 2));
  allRows.push(...rows);
  summaries.push(summary);
  console.log(`${run.poolId}/${run.personaId}: ${JSON.stringify(summary)}`);
}

writeFileSync(OUT_DIR + 'curriculum_simulation.csv', toCsv(allRows));
writeFileSync(OUT_DIR + 'curriculum_summary.json', JSON.stringify(summaries, null, 2));
console.log('wrote curriculum_simulation.csv, curriculum_summary.json');
