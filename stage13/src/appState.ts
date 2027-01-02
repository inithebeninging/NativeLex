/** Stage 13: the app's single state container + bootstrap. Ties together the browser content/
 * config loaders, the real IndexedDB storage, and the Stage11/12 engines (via SessionOrchestrator)
 * into one object every view reads from and acts on.
 */
import type { Clock, LexiconEntry, ReadinessState, WaveState } from '../../stage12/src/types.js';
import { SessionOrchestrator, type SessionOrchestratorOptions } from '../../stage12/src/sessionOrchestrator.js';
import * as curriculum from '../../stage12/src/curriculum.js';
import { WAVE_CORE_LESSONS } from '../../stage14/src/lessonWave/types.js';
import { newWordCapacity } from '../../stage14/src/lessonWave/lessonPacing.js';
import type { ChapterSlice, WaveConfig } from '../../stage12/src/curriculum.js';
import { ContentStore, type ContentManifest } from './engine/browserContentLoader.js';
import { buildOrchestratorConfig, buildAdaptiveWeightConfig, buildReviewQueueConfig } from './engine/browserConfigLoader.js';
import { QuestionRuntime } from './engine/questionRuntime.js';
import { loadEnrichmentMap } from './engine/browserEnrichmentLoader.js';
import { loadArticlesMap } from './engine/browserArticleLoader.js';
import { loadDailyPhrases } from './engine/browserPhraseLoader.js';
import { clearSeenPhrases } from './storage/phraseStore.js';
import { clearPracticeDone } from './storage/practiceStore.js';
import type { DailyPhraseSet } from '../../stage14/src/phrases/phraseOfDay.js';
import { loadMasterySignalConfig } from './engine/browserMasterySignalConfigLoader.js';
import { IndexedDbStorageAdapter } from './storage/indexedDb.js';
import {
  loadRawAppState, buildOrchestratorFromEnvelope, serializeAppState, saveAppState,
  DEFAULT_SETTINGS, type AppSettings, type AppStateEnvelope,
} from './storage/persistence.js';
import { localDateKey } from '../../stage12/src/localDate.js';
import type { WordEnrichment } from '../../stage14/src/types.js';
import type { Article } from '../../stage14/src/articles/types.js';
import { graduationKey, startGraduation, recordGraduationEvent } from '../../stage14/src/mastery/graduation.js';
import type { GraduationState, MasterySignalConfig } from '../../stage14/src/mastery/types.js';
import { InMemoryExampleMemory } from '../../stage14/src/lessonWave/slotQuestions.js';
import { tierIndex, type LevelTestResult, type Tier } from '../../stage14/src/levelTest/levelTest.js';
import {
  loadStartTier, saveLevelTestAttempt, hasTakenLevelTest, loadLevelTestHistory, restoreLevelTestState,
  loadPrecheckSkips, addPrecheckSkips, clearPrecheckSkips, hasPrecheckSkipList,
} from './storage/levelTestStore.js';
import { USER_SYNC_PAYLOAD_VERSION, type UserSyncPayload } from './sync/userSync.js';

export class RealClock implements Clock {
  now(): Date {
    return new Date();
  }
}

/** Structure: a chapter is made of waves (as many as its words need), a wave is 12 lessons
 * (stage14 WAVE_TOTAL_LESSONS). Completion mode is 'lesson_budget_exhausted' at exactly
 * WAVE_CORE_LESSONS (10), not 'either': the wave counts as completed when its 10th lesson is done
 * (never earlier from confirmation alone), which opens the next wave and the article unlock
 * (wave.status === 'completed'). Lessons 11 and 12 are still lessons of the same wave --
 * review-only, no new words -- and keep counting in wave.lessonsCompleted up to 12 (study.ts
 * startWaveReviewLesson). Waves saved when the cap was 12 are brought to 10 on load
 * (withCoreLessonCap). */
/** A wave in progress that was saved with the old 12-lesson cap gets the 10-lesson cap, and
 * completes now if it already has 10 lessons done. Completed waves and all other fields stay as
 * saved, so the stored shape is unchanged. */
export function withCoreLessonCap(wave: WaveState, clock: Clock): WaveState {
  const c = wave.completionCriteria;
  if (wave.status !== 'in_progress' || c.mode !== 'lesson_budget_exhausted' || c.maxLessonsPerWaveSoftCap <= WAVE_CORE_LESSONS) return wave;
  return curriculum.completeWaveIfReady({ ...wave, completionCriteria: { ...c, maxLessonsPerWaveSoftCap: WAVE_CORE_LESSONS } }, clock);
}

export const WAVE_CONFIG: WaveConfig = {
  candidateMultiplierDefault: 2.5,
  completion: { mode: 'lesson_budget_exhausted', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: WAVE_CORE_LESSONS },
  waveNewIntakeTaperStartRatio: 0.6,
};
export const LESSON_BUDGET = { questionsPerLesson: 10, secondsPerQuestionEstimate: 18 };
/** Most words one wave can hold: what lessons 1-10 can introduce (4 + 2*9 = 22, from
 * lessonPacing.newWordCapacity). ensureWaveStarted never gives a wave more candidates than this,
 * so a bigger chapter simply gets more waves instead of words that are never taught. */
export const WAVE_WORD_CAP = newWordCapacity(WAVE_CORE_LESSONS);
export const WAVE_TARGET_MIN = 5;
export const WAVE_TARGET_MAX = WAVE_WORD_CAP;
/** 웨이브당 22단어: 첫 레슨에 4개, 이후 레슨마다 2개씩 (4 + 2*9 = 22) -- lessonPacing.slotRolesForLesson와
 * 일치해야 한다. 단어 도입은 일차(날짜)가 아니라 레슨 단위로 진행된다 (lessonPacing.lessonPhaseFor 참고).
 * 지금은 챕터 크기(prepare_assets.mjs의 CHAPTER_SIZE)도 22라서 한 챕터가 한 웨이브에 들어가지만,
 * 챕터가 커지면 WAVE_WORD_CAP 때문에 웨이브가 여러 개로 나뉜다. */
export const WAVE_TARGET_DEFAULT = WAVE_WORD_CAP;

export class AppState {
  clock = new RealClock();
  storage = new IndexedDbStorageAdapter();
  contentStore = new ContentStore();
  orch!: SessionOrchestrator;
  runtime!: QuestionRuntime;
  manifest!: ContentManifest;
  chapters: ChapterSlice[] = [];
  waves: WaveState[] = [];
  lexiconEntries: LexiconEntry[] = [];
  settings: AppSettings = DEFAULT_SETTINGS;
  options!: SessionOrchestratorOptions;
  /** Words whose card has no generable question at all (checked via
   * runtime.canGenerateAnyQuestion). In-memory only, rebuilt cheaply if lost on reload --
   * deliberately NOT written into WaveState, so a content-deficient word never gets falsely
   * marked "introduced" (which would otherwise leave a permanent zombie entry in the wave's
   * intensive_in_progress pool). See study.ts buildLessonPlan(). */
  deadCandidateWords = new Set<string>();
  /** Stage14 sense-enrichment data, keyed by headwordId -- only a subset of Pilot50 has it so
   * far (see stage14's fulfillment report); every caller treats an absent entry as "no
   * enrichment yet", never an error. */
  enrichment: Map<string, WordEnrichment> = new Map();
  /** Level-test start point (localStorage) and the senses it skips -- every sense in an earlier
   * tier. Skipping is per sense; lesson order itself is fixed by the tier-ordered chapters. */
  startTier: Tier = 'B2_1';
  skippedSenses = new Set<string>();
  /** Senses skipped by a lesson pre-check (localStorage) -- unioned into skippedSenses. */
  precheckSkipped = new Set<string>();
  /** The chapter each sense is taught in (manifest senseIdsByHeadword). */
  senseChapter = new Map<string, number>();
  /** Stage14 article content, keyed by articleId. */
  articles: Map<string, Article> = new Map();
  /** Phrase of the day set (separate from lessons); null if it could not be loaded. */
  dailyPhrases: DailyPhraseSet | null = null;
  /** headwordIds already given a conditional-production prompt, per waveId (Stage14) --
   * persisted so a production word isn't re-asked every single day once it qualifies. */
  producedThisWave = new Map<string, Set<string>>();
  /** headwordIds introduced in the immediately preceding lesson of each wave, per waveId
   * (Stage14) -- feeds cumulative_review's 'recent_lesson' source. Overwritten (not
   * accumulated) each time a lesson completes, since it means ONLY "the lesson just before
   * this one", never the whole wave's history. */
  lastLessonIntroducedByWave = new Map<string, string[]>();
  /** Headwords recently answered incorrectly (any wave/word, cross-wave) -- feeds
   * cumulative_review's 'long_term_or_wrong' source alongside FSRS-overdue words. Capped ring
   * buffer, most recent first. */
  recentlyWrongHeadwordIds: string[] = [];
  /** Headwords whose intro screen has actually been shown -- the single gate study.ts uses before
   * asking any question about a word. Distinct from WaveState.introducedHeadwordIds, which older
   * versions also filled in for words that were only ever quizzed. */
  taughtHeadwordIds = new Set<string>();
  /** Example sentences each word has already been shown with (see Stage14 slotQuestions.ts). */
  exampleMemory = new InMemoryExampleMemory();
  /** Per-(headwordId, senseId) mastery-graduation state (Stage14) -- cross-wave, cross-chapter,
   * persisted. Keyed exactly like Stage11 FSRS's own cardKeyFor (real senseId, or the shared
   * '_word_level' bucket for Stage10's 'candidate' placeholder) -- see mastery/graduation.ts's
   * header comment. General-purpose (keyed only by headwordId/senseId and questionType strings,
   * see config/masterySignals.json), never assumes a specific word pool. */
  graduation = new Map<string, GraduationState>();
  masterySignalConfig!: MasterySignalConfig;
  /** When the learner state was last saved locally (account sync's "latest wins" clock). */
  lastSavedAtUtc: string | null = null;

  graduationFor(headwordId: string, senseId: string | null = null): GraduationState {
    const key = graduationKey(headwordId, senseId);
    let state = this.graduation.get(key);
    if (!state) {
      state = startGraduation(headwordId, senseId);
      this.graduation.set(key, state);
    }
    return state;
  }

  /** Records one graded answer's evidence toward this word-SENSE's mastery graduation. "의미 간
   * ... 교차 인정을 금지": this call ONLY ever touches the one (headwordId, senseId) bucket the
   * event was actually for -- never any other sense of the same word. Safe to call for every
   * answer, for any headword -- not gated on whether the word belongs to a wave, since mastery
   * tracking itself is pool/wave-agnostic. */
  recordGraduation(headwordId: string, senseId: string | null, questionType: string, correct: boolean, responseTimeMs?: number): GraduationState {
    const key = graduationKey(headwordId, senseId);
    const event = { questionType, correct, localDate: this.localDateToday(), responseTimeMs };
    const next = recordGraduationEvent(this.graduationFor(headwordId, senseId), event, this.masterySignalConfig);
    this.graduation.set(key, next);
    return next;
  }

  producedSetForWave(waveId: string): Set<string> {
    let set = this.producedThisWave.get(waveId);
    if (!set) {
      set = new Set();
      this.producedThisWave.set(waveId, set);
    }
    return set;
  }

  markProduced(waveId: string, headwordId: string): void {
    this.producedSetForWave(waveId).add(headwordId);
  }

  lastLessonIntroducedFor(waveId: string): string[] {
    return this.lastLessonIntroducedByWave.get(waveId) ?? [];
  }

  recordLastLessonIntroduced(waveId: string, headwordIds: string[]): void {
    this.lastLessonIntroducedByWave.set(waveId, headwordIds);
  }

  recordWrongAnswer(headwordId: string): void {
    const cap = 20;
    this.recentlyWrongHeadwordIds = [headwordId, ...this.recentlyWrongHeadwordIds.filter((h) => h !== headwordId)].slice(0, cap);
  }

  /** "챕터도 마찬가지 [다음 웨이브로 계속 진행]": never skips a chapter just because its MOST
   * RECENT wave completed -- a chapter can host several waves (e.g. a learner picks a smaller
   * custom wave target than the chapter has words for), and the chapter isn't actually done
   * until isChapterComplete says every word is assigned AND every one of its waves finished.
   * Walking forward from chapter 0 (rather than "lastCompleted + 1") means a chapter with
   * leftover unassigned words always gets offered another wave before moving on. */
  get currentChapterIndex(): number {
    const inProgress = this.waves.find((w) => w.status === 'in_progress');
    if (inProgress) return inProgress.chapterIndex;
    for (let i = Math.min(this.pathStartChapterIndex, this.chapters.length); i < this.chapters.length; i++) {
      // A chapter whose every sense the level test skipped has nothing left to teach.
      if (this.chapters[i]!.headwordIds.length === 0) continue;
      if (!curriculum.isChapterComplete(this.chapters[i]!, this.waves, true)) return i;
    }
    return this.chapters.length;
  }

  /** Where the main path starts. 0 = chapter 1; the learner may move it to the first chapter of
   * their level-test level (suggested, never forced -- see movePathStart). Chapters before it
   * are not completed, just outside the main path (still open for practice). Saved in the
   * envelope as an optional field. */
  pathStartChapterIndex = 0;

  /** The chapter of the practice lesson being played, in memory only: lets that lesson use its
   * chapter's senses even when the chapter lies beyond the main path. */
  practiceChapter: number | null = null;

  /** Each chapter's level: the tier most of its senses have (chapters follow tier order). */
  chapterLevels(): Map<number, string> {
    const tierOf = new Map<string, string>();
    for (const w of this.enrichment.values()) for (const s of w.coreSenses) if (s.tier) tierOf.set(s.senseId, s.tier);
    const out = new Map<number, string>();
    for (const c of this.manifest.chapters) {
      const counts = new Map<string, number>();
      for (const ids of Object.values(c.senseIdsByHeadword ?? {})) for (const id of ids) {
        const t = tierOf.get(id);
        if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
      }
      const top = [...counts.entries()].sort((x, y) => y[1] - x[1])[0];
      out.set(c.chapterIndex, top ? top[0] : 'Other');
    }
    return out;
  }

  /** Level test unlock: every chapter up to and including the learner's level (plus anything up
   * to the main path's current chapter) can be played any time as practice. Practice records
   * nothing, so it never marks a lesson or word as learned. */
  isChapterOpenForPractice(chapterIndex: number, levels: Map<number, string> = this.chapterLevels()): boolean {
    if (chapterIndex <= this.currentChapterIndex) return true;
    const t = tierIndex((levels.get(chapterIndex) ?? '') as Tier);
    return t >= 0 && t <= tierIndex(this.startTier);
  }

  /** An article of this chapter can be read without finishing one of the chapter's waves: the
   * chapter is behind the main path (e.g. skipped by "Start at <level>") or at/below the level the
   * learner's level test gave -- the chapters whose lessons are open for practice, minus the
   * current one, whose article still waits for its wave. Without a level test, only the path. */
  isChapterArticleOpen(chapterIndex: number, tested: boolean = hasTakenLevelTest()): boolean {
    if (chapterIndex < this.currentChapterIndex) return true;
    return tested && chapterIndex !== this.currentChapterIndex && this.isChapterOpenForPractice(chapterIndex);
  }

  /** The first chapter of the learner's level-test level, when the main path is still before it
   * (the suggestion to start there); null otherwise. */
  suggestedPathStart(levels: Map<number, string> = this.chapterLevels()): number | null {
    const first = this.manifest.chapters.find((c) => levels.get(c.chapterIndex) === this.startTier)?.chapterIndex;
    if (first === undefined || first <= this.currentChapterIndex || this.pathStartChapterIndex >= first) return null;
    return first;
  }

  /** Moves the main path's start (the learner's choice). Refused while the wave in progress has
   * real progress (finish or reset it first); an untouched wave in progress is dropped. */
  async movePathStart(chapterIndex: number): Promise<boolean> {
    const wave = this.currentWave;
    if (wave && (wave.lessonsCompleted > 0 || wave.introducedHeadwordIds.length > 0)) return false;
    if (wave) this.resetCurrentWave();
    this.pathStartChapterIndex = Math.max(0, Math.min(chapterIndex, this.chapters.length));
    await this.contentStore.ensureChaptersLoadedUpTo(this.currentChapterIndex);
    if (!this.currentWave && this.currentChapterIndex < this.chapters.length) this.ensureWaveStarted(WAVE_TARGET_DEFAULT);
    await this.persist();
    return true;
  }

  /** Chapter slices for the scheduler: each chapter keeps only the words that still have an
   * unskipped sense taught there. Order is never changed. */
  private applyChapterSlices(): void {
    this.chapters = this.manifest.chapters.map((c) => ({
      chapterIndex: c.chapterIndex,
      headwordIds: c.headwordIds.filter((h) => (c.senseIdsByHeadword?.[h] ?? []).some((id) => !this.skippedSenses.has(id))),
    }));
  }

  /** Only lesson pre-checks skip senses. The level test no longer does: its start tier is saved
   * and used by the pre-check, but every learner gets the full curriculum. */
  private computeSkippedSenses(): void {
    this.skippedSenses = new Set(this.precheckSkipped);
  }

  /** True when the word has enrichment but every sense is skipped (level test or pre-check). */
  isFullySkipped(headwordId: string): boolean {
    const senses = this.enrichment.get(headwordId)?.coreSenses ?? [];
    return senses.length > 0 && senses.every((s) => this.skippedSenses.has(s.senseId));
  }

  /** Lesson pre-check: skips these senses from now on. Like a level-test skip it only removes
   * senses from lessons -- FSRS, graduation and Word Dex are untouched, and the wave in progress
   * keeps running (a fully skipped word just stops being offered as a new word). */
  applyPrecheckSkips(senseIds: readonly string[]): void {
    if (senseIds.length === 0) return;
    this.precheckSkipped = new Set(addPrecheckSkips(senseIds));
    this.computeSkippedSenses();
    this.applyChapterSlices();
  }

  /** Pre-check + deep check passed: every core sense of the word is recorded as mastered (so the
   * Word Dex shows it mastered) and skipped from lessons, like any pre-check skip. No FSRS card is
   * written; the existing graduation and skip lists only gain entries. */
  markMasteredByCheck(headwordId: string): void {
    const senses = this.enrichment.get(headwordId)?.coreSenses ?? [];
    if (senses.length === 0) return;
    const today = this.localDateToday();
    for (const s of senses) {
      const state = this.graduationFor(headwordId, s.senseId);
      this.graduation.set(graduationKey(headwordId, s.senseId), {
        ...state,
        masteredByCheckLocalDate: state.masteredByCheckLocalDate ?? today,
        firstExposureLocalDate: state.firstExposureLocalDate ?? today,
        totalExposures: Math.max(1, state.totalExposures),
      });
    }
    this.applyPrecheckSkips(senses.map((s) => s.senseId));
  }

  /** Settings: brings every pre-check-skipped sense back into lessons. */
  clearPrecheckSkips(): void {
    clearPrecheckSkips();
    this.precheckSkipped = new Set();
    this.computeSkippedSenses();
    this.applyChapterSlices();
    if (!this.currentWave && this.currentChapterIndex < this.chapters.length) this.ensureWaveStarted(WAVE_TARGET_DEFAULT);
  }

  /** Settings "Reset learning progress": clears every learning record -- FSRS cards, mastery,
   * graduation (so the Word Dex too), waves and chapter progress, daily progress, question and
   * example history, pre-check skips -- and starts again at chapter 1, wave 1. Kept: settings,
   * the learner's own lexicon entries, and the level-test result. */
  async resetLearningProgress(): Promise<void> {
    const { settings, lexiconEntries } = this;
    clearSeenPhrases();
    clearPracticeDone();
    this.applyEnvelope(undefined);
    this.settings = settings;
    this.lexiconEntries = lexiconEntries;
    this.orch.dailyProgress = { ...this.orch.dailyProgress, dailyLessonGoal: settings.dailyLessonGoal };
    this.orch.advanceToLocalDate(this.localDateToday());
    clearPrecheckSkips();
    this.precheckSkipped = new Set();
    this.computeSkippedSenses();
    this.applyChapterSlices();
    this.runtime = new QuestionRuntime(this.orch, () => this.contentStore.getMergedBundle(), Date.now());
    await this.contentStore.ensureChaptersLoadedUpTo(this.currentChapterIndex);
    this.ensureWaveStarted(WAVE_TARGET_DEFAULT);
    await this.persist();
  }

  /** The senses of a word that lessons may teach and test now: reached in the curriculum (its
   * chapter is the current one or earlier) and not skipped by the level test. */
  activeSenses(headwordId: string): WordEnrichment['coreSenses'] {
    const senses = this.enrichment.get(headwordId)?.coreSenses ?? [];
    const reached = Math.max(this.currentChapterIndex, this.practiceChapter ?? -1);
    return senses.filter((s) => !this.skippedSenses.has(s.senseId) && (this.senseChapter.get(s.senseId) ?? 0) <= reached);
  }

  /** The word's enrichment limited to its active senses -- what lessons use. Undefined when the
   * word has no active sense. Word Dex keeps using the full `enrichment`. */
  taughtEnrichment(headwordId: string): WordEnrichment | undefined {
    const w = this.enrichment.get(headwordId);
    if (!w) return undefined;
    const senses = this.activeSenses(headwordId);
    if (senses.length === 0) return undefined;
    return senses.length === w.coreSenses.length ? w : { ...w, coreSenses: senses };
  }

  /** The sense a word's intro should present in the current chapter: the first active sense
   * this chapter teaches, else its first active sense. */
  introSense(headwordId: string): WordEnrichment['coreSenses'][number] | undefined {
    const active = this.activeSenses(headwordId);
    const chapter = this.practiceChapter ?? this.currentChapterIndex;
    return active.find((s) => this.senseChapter.get(s.senseId) === chapter) ?? active[0];
  }

  /** Applies a level-test result (or a skip, result null): saves it to localStorage and sets the
   * start tier. Lessons, chapters and the wave in progress are not changed by it (the start tier
   * only limits which words a lesson pre-check may skip). FSRS, graduation, Word Dex and lexicon
   * records are never touched. */
  applyLevelTestResult(startTier: Tier, result: LevelTestResult | null): void {
    saveLevelTestAttempt({ takenAtUtc: this.clock.now().toISOString(), result, startTier });
    this.startTier = startTier;
    if (!this.currentWave && this.currentChapterIndex < this.chapters.length) this.ensureWaveStarted(WAVE_TARGET_DEFAULT);
  }

  get currentWave(): WaveState | null {
    return this.waves.find((w) => w.status === 'in_progress') ?? null;
  }

  localDateToday(): string {
    return localDateKey(this.clock.now(), this.settings.learnerUtcOffsetMinutes);
  }

  async boot(): Promise<void> {
    const envelope = await loadRawAppState(this.storage);
    this.settings = envelope?.settings ?? DEFAULT_SETTINGS;

    const [orchestratorConfig, adaptiveConfig] = await Promise.all([buildOrchestratorConfig(), buildAdaptiveWeightConfig()]);
    this.options = {
      orchestratorConfig,
      adaptiveConfig,
      queueConfig: buildReviewQueueConfig(),
      dailyLessonGoal: this.settings.dailyLessonGoal,
      learnerUtcOffsetMinutes: this.settings.learnerUtcOffsetMinutes,
      selectionWindow: 5,
      typeSelection: { consecutiveSameTypeCap: 1 },
    };

    this.applyEnvelope(envelope);
    this.masterySignalConfig = await loadMasterySignalConfig();
    this.orch.advanceToLocalDate(this.localDateToday());

    this.manifest = await this.contentStore.loadManifest();
    this.senseChapter = new Map(this.manifest.chapters.flatMap((c) => Object.values(c.senseIdsByHeadword ?? {}).flat().map((id) => [id, c.chapterIndex] as [string, number])));

    this.runtime = new QuestionRuntime(this.orch, () => this.contentStore.getMergedBundle(), Date.now());

    const [enrichment, articles, dailyPhrases] = await Promise.all([loadEnrichmentMap(), loadArticlesMap(), loadDailyPhrases()]);
    this.dailyPhrases = dailyPhrases;
    this.enrichment = enrichment;
    this.articles = articles;
    this.startTier = loadStartTier();
    this.precheckSkipped = new Set(loadPrecheckSkips());
    this.computeSkippedSenses();
    this.applyChapterSlices();

    await this.contentStore.ensureChaptersLoadedUpTo(this.currentChapterIndex);
    this.contentStore.prefetchNextChapter(this.currentChapterIndex);

    if (!this.currentWave && this.currentChapterIndex < this.chapters.length) {
      this.ensureWaveStarted(WAVE_TARGET_DEFAULT);
    }
  }

  ensureWaveStarted(targetNewWordCount: number): WaveState | null {
    if (this.currentWave) return this.currentWave;
    const chapter = this.chapters[this.currentChapterIndex];
    if (!chapter) return null;
    const assigned = new Set(this.waves.filter((w) => w.chapterIndex === chapter.chapterIndex).flatMap((w) => w.candidateHeadwordIds));
    const remaining = chapter.headwordIds.filter((h) => !assigned.has(h));
    if (remaining.length === 0) return null;
    const waveIndex = this.waves.filter((w) => w.chapterIndex === chapter.chapterIndex).length;
    const started = curriculum.startWave('pilot50', chapter, waveIndex, Math.min(targetNewWordCount, WAVE_WORD_CAP), assigned, WAVE_CONFIG, this.clock);
    // Stage12 sizes the candidate pool as target x candidateMultiplier; cap it at what lessons
    // 1-10 can teach, leaving the rest of the chapter for its next wave.
    const candidateHeadwordIds = started.candidateHeadwordIds.slice(0, WAVE_WORD_CAP);
    const wave: WaveState = { ...started, candidateHeadwordIds, candidatePoolSize: Math.min(started.candidatePoolSize, WAVE_WORD_CAP) };
    this.waves = [...this.waves, wave];
    return wave;
  }

  /** "현재 웨이브 초기화": deletes the ACTIVE (in_progress) wave entirely -- not just marks it
   * abandoned -- so its candidate words are freed back up for a genuinely fresh wave in the
   * same chapter (same mechanism as ensureWaveStarted's own "assigned" check: a removed wave's
   * candidateHeadwordIds no longer count as assigned to anything). Only clears THIS wave's own
   * per-wave bookkeeping (producedThisWave, lastLessonIntroducedByWave) -- real learning signals
   * (FSRS/graduation/Word Dex, keyed by headword/sense, not by wave) are untouched, since a
   * learner who already studied a word genuinely did, regardless of which wave introduced it.
   * No-op (returns false) if no wave is currently in progress. */
  resetCurrentWave(): boolean {
    const wave = this.currentWave;
    if (!wave) return false;
    this.waves = this.waves.filter((w) => w.waveId !== wave.waveId);
    this.producedThisWave.delete(wave.waveId);
    this.lastLessonIntroducedByWave.delete(wave.waveId);
    return true;
  }

  updateWave(updated: WaveState): void {
    this.waves = this.waves.map((w) => (w.waveId === updated.waveId ? updated : w));
  }

  /** The full learner state as saved locally (also what backups and account sync carry). */
  toEnvelope(): AppStateEnvelope {
    const producedThisWave = Array.from(this.producedThisWave.entries()).map(([waveId, set]) => ({ waveId, headwordIds: Array.from(set) }));
    const graduation = Array.from(this.graduation.values()).map((state) => ({ headwordId: state.headwordId, state }));
    const lastLessonIntroducedByWave = Array.from(this.lastLessonIntroducedByWave.entries()).map(([waveId, headwordIds]) => ({ waveId, headwordIds }));
    const envelope = serializeAppState(
      this.orch, this.waves, this.lexiconEntries, this.settings, this.clock.now().toISOString(),
      producedThisWave, graduation, lastLessonIntroducedByWave, this.recentlyWrongHeadwordIds,
      Array.from(this.taughtHeadwordIds),
      this.exampleMemory.entries().map(([headwordId, keys]) => ({ headwordId, keys }))
    );
    // Only when moved, so saves (and sync fingerprints) of everyone else stay exactly as before.
    return this.pathStartChapterIndex > 0 ? { ...envelope, pathStartChapterIndex: this.pathStartChapterIndex } : envelope;
  }

  /** Replaces the in-memory learner state with a saved envelope (boot, backup restore, sync
   * download). Same restore path for all three, so none of them can drop graduation etc. */
  applyEnvelope(envelope: AppStateEnvelope | null | undefined): void {
    if (envelope) this.settings = envelope.settings;
    this.lastSavedAtUtc = envelope?.lastSavedAtUtc ?? null;
    this.pathStartChapterIndex = envelope?.pathStartChapterIndex ?? 0;
    const restored = buildOrchestratorFromEnvelope(this.clock, this.options, envelope ?? undefined);
    this.orch = restored.orch;
    this.waves = restored.waves.map((w) => withCoreLessonCap(w, this.clock));
    this.lexiconEntries = restored.lexiconEntries;
    this.producedThisWave = new Map(restored.producedThisWave.map((p) => [p.waveId, new Set(p.headwordIds)]));
    this.lastLessonIntroducedByWave = new Map(restored.lastLessonIntroducedByWave.map((p) => [p.waveId, p.headwordIds]));
    this.recentlyWrongHeadwordIds = restored.recentlyWrongHeadwordIds;
    this.taughtHeadwordIds = new Set(restored.taughtHeadwordIds);
    this.exampleMemory = new InMemoryExampleMemory(restored.usedExampleKeysByWord.map((e) => [e.headwordId, e.keys]));
    // Legacy saves written before sense-level keying existed carry a GraduationState with no
    // senseId field -- graduationKey's own undefined-handling buckets those into '_word_level'
    // automatically, so no explicit migration step is needed beyond reading state.senseId.
    this.graduation = new Map(
      restored.graduation.map((g) => {
        const state = g.state as GraduationState;
        return [graduationKey(state.headwordId ?? g.headwordId, state.senseId), state];
      })
    );
  }

  /** Account-sync payload: the full envelope plus the level-test keys kept in localStorage. */
  toSyncPayload(): UserSyncPayload {
    const envelope = this.toEnvelope();
    return {
      payloadVersion: USER_SYNC_PAYLOAD_VERSION,
      // The time of the last real save, not "now", so "latest wins" compares actual changes.
      app: { ...envelope, lastSavedAtUtc: this.lastSavedAtUtc ?? envelope.lastSavedAtUtc },
      levelTest: {
        hasTakenLevelTest: hasTakenLevelTest(), startTier: this.startTier, history: loadLevelTestHistory(),
        // Only once pre-check was used, so payloads (and sync fingerprints) of learners who never
        // used it stay exactly as before.
        ...(hasPrecheckSkipList() ? { precheckSkippedSenseIds: Array.from(this.precheckSkipped) } : {}),
      },
      skippedSenseIds: Array.from(this.skippedSenses),
    };
  }

  /** Applies a downloaded sync payload: learner state, then the level-test keys (written back to
   * localStorage as-is, no new attempt recorded), then the derived skipped senses / chapter
   * slices. The level-test logic itself is unchanged. */
  async applySyncPayload(payload: UserSyncPayload): Promise<void> {
    this.applyEnvelope(payload.app);
    this.orch.advanceToLocalDate(this.localDateToday());
    restoreLevelTestState(payload.levelTest);
    this.startTier = loadStartTier();
    this.precheckSkipped = new Set(loadPrecheckSkips());
    this.computeSkippedSenses();
    this.applyChapterSlices();
    await this.contentStore.ensureChaptersLoadedUpTo(this.currentChapterIndex);
    if (!this.currentWave && this.currentChapterIndex < this.chapters.length) this.ensureWaveStarted(WAVE_TARGET_DEFAULT);
    await this.persist();
  }

  async persist(): Promise<void> {
    const envelope = this.toEnvelope();
    await saveAppState(this.storage, envelope);
    this.lastSavedAtUtc = envelope.lastSavedAtUtc;
  }
}

export const app = new AppState();

export const READINESS_ORDER: ReadinessState[] = ['unseen', 'introduced', 'recognition_ready', 'recall_ready', 'usage_ready', 'review_ready'];

export function meetsReadinessBar(readiness: ReadinessState, bar: ReadinessState): boolean {
  return READINESS_ORDER.indexOf(readiness) >= READINESS_ORDER.indexOf(bar);
}

export async function ensureAllChaptersLoadedForMatching(): Promise<void> {
  await app.contentStore.ensureChaptersLoadedUpTo(app.chapters.length - 1);
}
