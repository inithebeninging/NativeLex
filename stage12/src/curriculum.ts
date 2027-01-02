/** Stage 12 section 1: Pool -> Chapter -> Wave -> Lesson. Pure functions/data only -- no
 * Date.now()/Math.random()/fs calls -- the caller injects Clock and an already-built
 * WordSummary[] pool. Reuses Stage11's reviewQueue.buildSessionQueue for the actual item
 * ordering inside a lesson (overdue/recent-wrong/new/etc prioritization is Stage11's job; this
 * file only decides WHICH words are in-scope for a given lesson/path and when a wave/chapter
 * is done).
 */
import { buildSessionQueue, type ReviewQueueConfig, type WordPools } from '../../stage11/src/reviewQueue.js';
import type { Clock, DailyProgress, LessonKind, LessonPlan, LessonPlanItem, LearningPath, PoolId, WaveCompletionCriteria, WaveState, WordSummary } from './types.js';

export interface ChapterSlice {
  chapterIndex: number;
  headwordIds: string[];
}

export function buildChapters(pool: WordSummary[], chapterSize: number): ChapterSlice[] {
  const chapters: ChapterSlice[] = [];
  for (let i = 0; i < pool.length; i += chapterSize) {
    chapters.push({ chapterIndex: chapters.length, headwordIds: pool.slice(i, i + chapterSize).map((w) => w.headwordId) });
  }
  return chapters;
}

export interface WaveConfig {
  candidateMultiplierDefault: number;
  completion: WaveCompletionCriteria;
  waveNewIntakeTaperStartRatio: number;
}

/** Starts a new wave. `alreadyAssignedInChapter` is every headwordId this chapter has already
 * handed to an earlier wave -- waves within one chapter never overlap on word assignment. */
export function startWave(
  poolId: PoolId,
  chapter: ChapterSlice,
  waveIndex: number,
  targetNewWordCount: number,
  alreadyAssignedInChapter: ReadonlySet<string>,
  config: WaveConfig,
  clock: Clock
): WaveState {
  const candidatePoolSize = Math.round(targetNewWordCount * config.candidateMultiplierDefault);
  const remaining = chapter.headwordIds.filter((h) => !alreadyAssignedInChapter.has(h));
  const candidateHeadwordIds = remaining.slice(0, candidatePoolSize);
  return {
    waveId: `${poolId}:ch${chapter.chapterIndex}:w${waveIndex}`,
    poolId,
    chapterIndex: chapter.chapterIndex,
    waveIndex,
    targetNewWordCount,
    candidatePoolSize,
    candidateHeadwordIds,
    introducedHeadwordIds: [],
    confirmedHeadwordIds: [],
    lessonsCompleted: 0,
    completionCriteria: config.completion,
    status: 'in_progress',
    startedAtUtc: clock.now().toISOString(),
    completedAtUtc: null,
    timeAttackUnlocked: false,
  };
}

/** How many more NOT-YET-introduced candidates this wave is currently willing to hand out.
 * Always allows reaching targetNewWordCount; beyond that, the oversupply buffer only keeps
 * flowing while progress (confirmed/target) is still below the taper threshold -- once enough
 * of the target is confirmed, remaining lesson budget goes to review/consolidation instead of
 * piling on more brand-new words. */
export function remainingIntakeBudget(wave: WaveState, config: WaveConfig): number {
  const notYetIntroduced = wave.candidateHeadwordIds.filter((h) => !wave.introducedHeadwordIds.includes(h));
  if (notYetIntroduced.length === 0) return 0;
  const progressRatio = wave.targetNewWordCount > 0 ? wave.confirmedHeadwordIds.length / wave.targetNewWordCount : 1;
  const pastTarget = wave.introducedHeadwordIds.length >= wave.targetNewWordCount;
  if (pastTarget && progressRatio >= config.waveNewIntakeTaperStartRatio) return 0;
  return notYetIntroduced.length;
}

export function nextIntakeCandidates(wave: WaveState, count: number, config: WaveConfig): string[] {
  const budget = Math.min(count, remainingIntakeBudget(wave, config));
  if (budget <= 0) return [];
  return wave.candidateHeadwordIds.filter((h) => !wave.introducedHeadwordIds.includes(h)).slice(0, budget);
}

export function recordIntroduced(wave: WaveState, headwordIds: string[]): WaveState {
  const set = new Set(wave.introducedHeadwordIds);
  const fresh = headwordIds.filter((h) => !set.has(h));
  if (fresh.length === 0) return wave;
  for (const h of fresh) set.add(h);
  // The lesson being played is the one after the last completed.
  const lesson = wave.lessonsCompleted + 1;
  const introducedAtLesson = { ...(wave.introducedAtLesson ?? {}) };
  for (const h of fresh) introducedAtLesson[h] = lesson;
  return { ...wave, introducedHeadwordIds: Array.from(set), introducedAtLesson };
}

export function recordConfirmed(wave: WaveState, headwordId: string): WaveState {
  if (wave.confirmedHeadwordIds.includes(headwordId)) return wave;
  return { ...wave, confirmedHeadwordIds: [...wave.confirmedHeadwordIds, headwordId] };
}

export function isWaveComplete(wave: WaveState): boolean {
  const allTargetConfirmed = wave.confirmedHeadwordIds.length >= wave.targetNewWordCount;
  const budgetExhausted = wave.lessonsCompleted >= wave.completionCriteria.maxLessonsPerWaveSoftCap;
  switch (wave.completionCriteria.mode) {
    case 'all_target_words_confirmed':
      return allTargetConfirmed;
    case 'lesson_budget_exhausted':
      return budgetExhausted;
    case 'either':
    default:
      return allTargetConfirmed || budgetExhausted;
  }
}

export function completeWaveIfReady(wave: WaveState, clock: Clock): WaveState {
  if (wave.status === 'completed' || !isWaveComplete(wave)) return wave;
  return { ...wave, status: 'completed', completedAtUtc: clock.now().toISOString(), timeAttackUnlocked: true };
}

export function isChapterComplete(chapter: ChapterSlice, waves: WaveState[], requireAllWavesCompleted: boolean): boolean {
  const chapterWaves = waves.filter((w) => w.chapterIndex === chapter.chapterIndex);
  const assigned = new Set(chapterWaves.flatMap((w) => w.candidateHeadwordIds));
  const fullyAssigned = chapter.headwordIds.every((h) => assigned.has(h));
  if (!fullyAssigned) return false;
  if (!requireAllWavesCompleted) return true;
  return chapterWaves.length > 0 && chapterWaves.every((w) => w.status === 'completed');
}

// ---- Lesson plan building ----

export interface LessonBudget {
  questionsPerLesson: number;
  secondsPerQuestionEstimate: number;
}

function toLessonPlan(lessonId: string, path: LearningPath, kind: LessonKind, waveId: string | null, raw: Array<{ headwordId: string; group: string; priorityScore: number }>, budget: LessonBudget): LessonPlan {
  const items: LessonPlanItem[] = [];
  if (raw.length === 0) {
    return { lessonId, path, kind, waveId, items: [], targetQuestionCount: budget.questionsPerLesson, estimatedMinutes: 0 };
  }
  for (let i = 0; i < budget.questionsPerLesson; i++) items.push(raw[i % raw.length]!);
  const estimatedMinutes = Math.round((items.length * budget.secondsPerQuestionEstimate) / 60 * 10) / 10;
  return { lessonId, path, kind, waveId, items, targetQuestionCount: budget.questionsPerLesson, estimatedMinutes };
}

export interface DailyLessonInputs {
  wave: WaveState;
  overdueInWave: string[]; // Stage11 FSRS-due words that belong to THIS wave only
  recentWrongInWave: Array<{ headwordId: string; sessionsAgo: number }>;
  newCandidates: string[]; // already filtered by remainingIntakeBudget by the caller
  queueConfig: ReviewQueueConfig;
}

/** Daily path: current wave ONLY. Deliberately never mixes in prior-wave FSRS review -- that is
 * exclusively the Review path's job (see buildReviewLessonPlan). */
export function buildDailyLessonPlan(lessonId: string, input: DailyLessonInputs, budget: LessonBudget): LessonPlan {
  const pools: WordPools = {
    overdue: input.overdueInWave,
    dueToday: [],
    recentWrong: input.recentWrongInWave,
    intensiveInProgress: input.wave.introducedHeadwordIds.filter((h) => !input.wave.confirmedHeadwordIds.includes(h)),
    newCandidates: input.newCandidates,
    longTermConfusion: [],
    mastered: [],
  };
  const queue = buildSessionQueue(pools, input.queueConfig);
  return toLessonPlan(lessonId, 'daily', 'normal', input.wave.waveId, queue, budget);
}

export interface ReviewLessonInputs {
  overdueAcrossAllWaves: string[];
  dueTodayAcrossAllWaves: string[];
  longTermConfusion: string[];
  queueConfig: ReviewQueueConfig;
}

/** Review path: Stage11's FSRS long-term queue across the learner's ENTIRE history, regardless
 * of which wave/chapter a word originally came from. No new-word intake here. */
export function buildReviewLessonPlan(lessonId: string, input: ReviewLessonInputs, budget: LessonBudget): LessonPlan {
  const pools: WordPools = {
    overdue: input.overdueAcrossAllWaves,
    dueToday: input.dueTodayAcrossAllWaves,
    recentWrong: [],
    intensiveInProgress: [],
    newCandidates: [],
    longTermConfusion: input.longTermConfusion,
    mastered: [],
  };
  const queue = buildSessionQueue(pools, input.queueConfig);
  return toLessonPlan(lessonId, 'review', 'normal', null, queue, budget);
}

export function buildWaveComprehensiveReviewPlan(lessonId: string, wave: WaveState, budget: LessonBudget): LessonPlan {
  const words = Array.from(new Set([...wave.introducedHeadwordIds, ...wave.confirmedHeadwordIds]));
  const raw = words.map((h) => ({ headwordId: h, group: 'wave_comprehensive_review', priorityScore: 50 }));
  return toLessonPlan(lessonId, 'daily', 'wave_comprehensive_review', wave.waveId, raw, { ...budget, questionsPerLesson: Math.max(budget.questionsPerLesson, words.length) });
}

export function buildChapterCumulativeReviewPlan(lessonId: string, allConfirmedHeadwordIdsSoFar: string[], budget: LessonBudget): LessonPlan {
  const raw = allConfirmedHeadwordIdsSoFar.map((h) => ({ headwordId: h, group: 'chapter_cumulative_review', priorityScore: 50 }));
  return toLessonPlan(lessonId, 'daily', 'chapter_cumulative_review', null, raw, budget);
}

export interface TimeAttackConfig {
  questionCount: number;
  timeLimitSeconds: number;
}

/** Unlocked on wave completion. Deliberately produces a plan but no completion-gating value --
 * callers must never feed a Time Attack score into isWaveComplete/isChapterComplete. */
export function buildTimeAttackPlan(lessonId: string, wave: WaveState, config: TimeAttackConfig, rand: () => number): LessonPlan {
  const pool = [...wave.confirmedHeadwordIds, ...wave.introducedHeadwordIds];
  const shuffled = [...pool].sort(() => rand() - 0.5);
  const words = shuffled.slice(0, config.questionCount);
  const raw = words.map((h) => ({ headwordId: h, group: 'time_attack', priorityScore: 50 }));
  return {
    lessonId,
    path: 'daily',
    kind: 'time_attack',
    waveId: wave.waveId,
    items: raw,
    targetQuestionCount: config.questionCount,
    estimatedMinutes: Math.round((config.timeLimitSeconds / 60) * 10) / 10,
  };
}

// ---- Daily goal tracking (no force-carry of an unmet goal) ----

export function startDailyProgress(localDate: string, dailyLessonGoal: number): DailyProgress {
  return { localDate, lessonsCompletedToday: 0, dailyLessonGoal, goalReachedAtUtc: null };
}

/** Called once per lesson completion AND whenever the caller re-derives "today" from the
 * learner's local timezone. If the local date has rolled over, the goal simply resets -- no
 * debt/carry-over field is ever added, matching Stage11's reviewQueue precedent of never
 * force-carrying an unmet quota into the next period. */
export function syncToLocalDate(progress: DailyProgress, currentLocalDate: string, dailyLessonGoal: number): DailyProgress {
  if (progress.localDate === currentLocalDate) return progress;
  return startDailyProgress(currentLocalDate, dailyLessonGoal);
}

export function recordLessonCompleted(progress: DailyProgress, nowUtcIso: string): DailyProgress {
  const lessonsCompletedToday = progress.lessonsCompletedToday + 1;
  const justReachedGoal = progress.goalReachedAtUtc === null && lessonsCompletedToday >= progress.dailyLessonGoal;
  return {
    ...progress,
    lessonsCompletedToday,
    goalReachedAtUtc: justReachedGoal ? nowUtcIso : progress.goalReachedAtUtc,
  };
}

export function hasReachedDailyGoal(progress: DailyProgress): boolean {
  return progress.goalReachedAtUtc !== null;
}

export function incrementLessonsCompleted(wave: WaveState): WaveState {
  return { ...wave, lessonsCompleted: wave.lessonsCompleted + 1 };
}
