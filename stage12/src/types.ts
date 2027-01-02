/** Stage 12 types: curriculum (Pool -> Chapter -> Wave -> Lesson) + My Lexicon. Deliberately
 * NOT duplicated from Stage11 -- this stage is explicitly asked to REUSE the Stage10/11 TS
 * engines, so the shared vocabulary types (QuestionType/ReadinessState/MasteryAbility/
 * LearningEvent/Clock/FixedClock) are re-exported from Stage11's own source via a relative
 * import, so the two stages can never drift apart silently.
 */
export type {
  QuestionType,
  ReadinessState,
  AnswerMode,
  LearningEvent,
  MasteryAbility,
  ConfusionKind,
  LearningStage,
  Clock,
} from '../../stage11/src/types.js';
export { FixedClock } from '../../stage11/src/types.js';

export type PoolId = 'pilot50' | 'beta600';

/** A lightweight per-word content-availability summary -- counts/flags only, never full
 * definition/example text, derived from Stage10's Pilot50 bundle or Stage12's own Beta600
 * summary export (both read-only extractions of already-existing Stage7-10 data). */
export interface WordSummary {
  headwordId: string;
  spelling: string;
  posList: string[];
  senseCount: number;
  hasMultipleSenses: boolean;
  exampleCount: number;
  collocationCount: number;
  chunkCount: number;
  phrasalVerbCount: number;
  hasPronunciation: boolean;
  chunkPhrases: string[];
  phrasalVerbPhrases: string[];
  collocationPairs: Array<{ head: string; dependent: string }>;
  spellingConfusableCount: number;
  spellingConfusablesSample: string[];
  pronunciationConfusableCount: number;
  pronunciationConfusablesSample: string[];
  hasValidatedSemanticDistractors: boolean;
  hasValidatedSpellingDistractors: boolean;
  hasValidatedPronunciationDistractors: boolean;
  hasValidatedGrammarDistractors: boolean;
}

export interface ChapterDef {
  chapterIndex: number;
  headwordIds: string[];
}

export type WaveCompletionMode = 'all_target_words_confirmed' | 'lesson_budget_exhausted' | 'either';

export interface WaveCompletionCriteria {
  mode: WaveCompletionMode;
  minReadinessForConfirmed: import('../../stage11/src/types.js').ReadinessState;
  maxLessonsPerWaveSoftCap: number;
}

export type WaveStatus = 'in_progress' | 'completed';

export interface WaveState {
  waveId: string;
  poolId: PoolId;
  chapterIndex: number;
  waveIndex: number;
  targetNewWordCount: number; // user-chosen, 5-15
  candidatePoolSize: number; // targetNewWordCount * multiplier (2-3x), spread across lessons
  candidateHeadwordIds: string[]; // the oversupplied candidate pool drawn from the chapter
  introducedHeadwordIds: string[]; // candidates actually shown at least once so far
  /** headwordId -> the wave lesson (1-12) in which it was introduced. Optional: saves from before
   * it existed derive it from introducedHeadwordIds order (stage14 lessonWave/waveLessonWords). */
  introducedAtLesson?: Record<string, number>;
  confirmedHeadwordIds: string[]; // reached minReadinessForConfirmed
  lessonsCompleted: number;
  completionCriteria: WaveCompletionCriteria;
  status: WaveStatus;
  startedAtUtc: string;
  completedAtUtc: string | null;
  timeAttackUnlocked: boolean;
}

export type LearningPath = 'daily' | 'review' | 'my_lexicon';

export type LessonKind = 'normal' | 'wave_comprehensive_review' | 'chapter_cumulative_review' | 'time_attack';

export interface LessonPlanItem {
  headwordId: string;
  group: string; // Stage11 QueueGroup, kept as string here to avoid a hard type-level coupling
  priorityScore: number;
}

export interface LessonPlan {
  lessonId: string;
  path: LearningPath;
  kind: LessonKind;
  waveId: string | null; // null for review/my_lexicon paths
  items: LessonPlanItem[];
  targetQuestionCount: number;
  estimatedMinutes: number;
}

export interface DailyProgress {
  localDate: string; // YYYY-MM-DD, learner's local calendar day
  lessonsCompletedToday: number;
  dailyLessonGoal: number;
  goalReachedAtUtc: string | null;
}

// ---- My Lexicon ----

export type LexiconStatus = 'know_it_dont_use_it' | 'new_to_me' | 'forgotten';

export type LexiconType = 'word' | 'phrasal_verb' | 'idiom' | 'collocation' | 'chunk' | 'sentence' | 'other';

export type LexiconMatchConfidence = 'auto_high' | 'needs_confirmation' | 'unmatched_manual';

export interface LexiconOriginalContext {
  text: string;
  source: string | null; // free text or URL
  capturedAtUtc: string;
}

export interface LexiconEntry {
  id: string;
  expression: string;
  status: LexiconStatus;
  type: LexiconType;
  originalContexts: LexiconOriginalContext[];
  source: string | null;
  meaning: string | null;
  personalNote: string | null;
  createdAtUtc: string;
  linkedHeadwordId: string | null;
  linkedSenseId: string | null;
  matchConfidence: LexiconMatchConfidence;
}
