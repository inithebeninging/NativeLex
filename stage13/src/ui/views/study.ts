/** Stage 13 Study view: Chapter -> Wave -> Lesson, rendering REAL Stage10-generated questions
 * and grading REAL answers through QuestionRuntime (Stage10 evaluator/feedback + Stage11/12
 * FSRS/mastery/confusion). No mock content anywhere in this file.
 */
import { app, meetsReadinessBar, WAVE_TARGET_DEFAULT, WAVE_TARGET_MIN, WAVE_TARGET_MAX, LESSON_BUDGET, WAVE_CONFIG, WAVE_WORD_CAP } from '../../appState.js';
import * as curriculum from '../../../../stage12/src/curriculum.js';
import type { LessonPlan, LessonPlanItem, WaveState } from '../../../../stage12/src/types.js';
import type { Card, GeneratedQuestion } from '../../../../stage10/src/types.js';
import type { GradedAnswer } from '../../engine/questionRuntime.js';
import { weightedPick } from '../../../../stage11/src/adaptivePractice.js';
import { escapeHtml, toast, openDialog, closeDialog, closeButton } from '../dom.js';
import { icon } from '../icons.js';
import { render } from '../renderLoop.js';
import { assignLessonSlots, type SlotAssignmentInputs } from '../../../../stage14/src/lessonWave/slotAssignment.js';
import { wordsByLesson } from '../../../../stage14/src/lessonWave/waveLessonWords.js';
import { guaranteeCollocationSlot, type CollocationTier } from '../../../../stage14/src/lessonWave/collocationGuarantee.js';
import { currentLessonIndex, lessonPhaseFor as waveLessonPhase, isWaveLessonsComplete, newWordCapacity, predictedLastNewWordLesson as lessonPacingPredict } from '../../../../stage14/src/lessonWave/lessonPacing.js';
import type { LessonSlotPlan, SlotAssignment } from '../../../../stage14/src/lessonWave/types.js';
import { WAVE_CORE_LESSONS, WAVE_TOTAL_LESSONS } from '../../../../stage14/src/lessonWave/types.js';
import { linkToCoreSense } from '../../../../stage14/src/generators/questionGuards.js';
import { answerIsTarget, targetForms } from '../../../../stage10/src/generators/answerLeak.js';
import { isArticleUnlocked } from '../../../../stage14/src/articles/articleUnlock.js';
import { isGraduated } from '../../../../stage14/src/mastery/graduation.js';
import { createSlotQuestionResolver, isMultiSentenceReassembly } from '../../../../stage14/src/lessonWave/slotQuestions.js';
import { renderPhraseOfDayCard } from './phraseOfDayCard.js';
import { openPhrasePractice } from './phraseDex.js';
import { addPracticeWords, loadPracticeDone, markPracticeDone, practiceLessonKey } from '../../storage/practiceStore.js';
import { navigateTo } from '../router.js';
import { InMemoryExampleMemory, LessonQuestionLog } from '../../../../stage14/src/lessonWave/slotQuestions.js';
import type { EnrichedSense } from '../../../../stage14/src/types.js';
import { crossWaveUnresolvedHeadwordIds } from '../../../../stage14/src/lessonWave/crossWaveReview.js';
import { totalExposuresForHeadword, hasUnmetGraduationSignal, prioritizeByExposureAndSignals, applyExposureHold, heldReviewDue } from '../../../../stage14/src/lessonWave/exposurePriority.js';
import { intensityAndCompare, NUANCE_TONE_LABELS, registerPills, toneBadge, toneBarClass } from '../nuanceScale.js';
import { findBlankCollocation, findCollocation, hasDeepCard, sensesInDisplayOrder } from '../../../../stage14/src/nuance/senseDisplay.js';
import { displayTone } from '../../../../stage14/src/nuance/displayTone.js';
import { buildPrecheckItems, isPrecheckActive, offerPrecheck, onPrecheckAction, renderPrecheck, takePrecheckTeachDirect } from './precheck.js';

/** Keeps a Stage10 question only if it teaches one of this word's core senses (see
 * questionGuards.ts's linkToCoreSense). */
function coreLinked(headwordId: string): (q: GeneratedQuestion) => GeneratedQuestion | null {
  // Only the word's ACTIVE senses (reached in the curriculum, not skipped by the level test).
  return (q) => {
    const taught = app.taughtEnrichment(headwordId);
    if (!taught || isMultiSentenceReassembly(q)) return null; // reassembly: one sentence only
    return linkToCoreSense(q, taught, app.contentStore.getCard(headwordId));
  };
}

/** Drops repeats of the same word beyond `maxPerWord` within one lesson, preserving order.
 * Fixes a real bug: Stage12's internal lesson-padding (cycling a short queue up to the full
 * lesson size) ignored Stage11's own minSpacingBetweenSameWord guarantee once padding kicked
 * in, so a lesson with few distinct candidate words could ask the SAME 3 words ~3x each. A
 * capped, explicit repeat (default 2) stays -- that is the intentional warmup-style exposure --
 * anything past the cap is the unintended duplicate the real-usage feedback flagged. */
export function capRepeats(items: LessonPlanItem[], maxPerWord = 2): LessonPlanItem[] {
  const counts = new Map<string, number>();
  const out: LessonPlanItem[] = [];
  for (const item of items) {
    const count = counts.get(item.headwordId) ?? 0;
    if (count >= maxPerWord) continue;
    counts.set(item.headwordId, count + 1);
    out.push(item);
  }
  return out;
}

const WEIGHT_BIASED_GROUPS = new Set(['new', 'intensive_in_progress']);

function wordLearnedness(headwordId: string): number {
  if (!app.options || !app.orch) return 0; // app not booted yet (e.g. a unit test) -- reads as "least learned"
  const abilities = Object.keys(app.options.orchestratorConfig.abilityQuestionTypeMapping);
  let total = 0;
  let count = 0;
  for (const ability of abilities) {
    const record = app.orch.stage11.mastery.get(`${headwordId}::${ability}`);
    if (record) {
      total += record.estimate;
      count++;
    }
  }
  return count > 0 ? total / count : 0; // an unevaluated/new word reads as 0 (least learned)
}

/** Weighted-random reorder WITHIN each existing Stage12 priority group (never across groups --
 * overdue/recent_wrong still always outrank new/intensive_in_progress exactly as Stage12's own
 * buildSessionQueue decided). Only the 'new' and 'intensive_in_progress' bands are biased,
 * favoring whichever word has the LOWER current mastery estimate so far -- "미학습 어휘에 가중치를
 * 부여해 무작위 출제". A brand-new, never-evaluated word has no mastery record at all and reads
 * as learnedness 0, i.e. the highest possible selection weight. */
export function weightedShuffleWithinBands(items: LessonPlanItem[], rand: () => number = Math.random): LessonPlanItem[] {
  const bandOrder: string[] = [];
  const bands = new Map<string, LessonPlanItem[]>();
  for (const item of items) {
    if (!bands.has(item.group)) {
      bands.set(item.group, []);
      bandOrder.push(item.group);
    }
    bands.get(item.group)!.push(item);
  }

  const out: LessonPlanItem[] = [];
  for (const group of bandOrder) {
    const bandItems = bands.get(group)!;
    if (!WEIGHT_BIASED_GROUPS.has(group) || bandItems.length <= 1) {
      out.push(...bandItems);
      continue;
    }
    const remaining = [...bandItems];
    while (remaining.length > 0) {
      const weights: Record<string, number> = {};
      for (const it of remaining) weights[it.headwordId] = Math.max(0.1, 1 - wordLearnedness(it.headwordId)) + 0.1;
      const pickedWord = weightedPick(weights, rand) ?? remaining[0]!.headwordId;
      const idx = remaining.findIndex((it) => it.headwordId === pickedWord);
      out.push(remaining[idx]!);
      remaining.splice(idx, 1);
    }
  }
  return out;
}

interface LessonSession {
  plan: LessonPlan;
  index: number;
  question: GeneratedQuestion | null;
  card: Card | null;
  shownAt: number;
  graded: GradedAnswer | null;
  attemptCount: number;
  hintUsed: boolean;
  correctCount: number;
  reassemblyPool: string[];
  reassemblyChosen: string[];
  kind: LessonPlan['kind'];
  path: LessonPlan['path'];
  /** Only set for a real 12-lesson-wave lesson (kind 'normal' + path 'daily' built via
   * buildWaveLessonSlotPlan) -- null for review/wave_comprehensive_review/chapter_cumulative_review
   * sessions, which keep their existing queue-based behavior untouched. Indexed in lockstep with
   * plan.items; carries the slot ROLE (context_intro/deepening_discrimination/cumulative_review/
   * conditional_production) that loadCurrentQuestion() branches on, and isFallback so the
   * conditional-production slot can tell a genuine production prompt from its safe substitute. */
  slotPlan: LessonSlotPlan | null;
  /** True once finalizeLessonCompletion() has actually run for this session -- guards against
   * running the completion bookkeeping twice AND, more importantly, is what makes it safe to
   * call that bookkeeping from TWO different places (see finalizeLessonCompletion's own comment
   * for why that's necessary). */
  completionRecorded: boolean;
  /** Set only for a context_intro slot whose headword has never been shown to the learner
   * before -- renders the recognition-check intro ("Do you know this word?") INSTEAD of a
   * question, blocking normal question rendering until dismissed. 'ask' = recognition check;
   * 'reveal' = definition/nuance/register/collocation teach screen (only reached via "Teach
   * me"). Null for every other slot, and for a context_intro slot whose word is already known. */
  /** 'ask' = recognition check (sentence + highlight, "do you know this word?"). 'reveal' =
   * definition/nuance/register/tone/collocation teach screen (only reached via "Teach me").
   * 'recap' = the sentence shown again, highlighted, ONE more time before moving on -- no
   * question, no grading (see dismissIntroWithoutQuiz). */
  /** fromPrecheck: the pre-check already asked about this word, so its intro still opens on the
   * example sentence but with only "Continue" (no second "Do you know this word?"). */
  /** 'reveal' is the word card's first page (core), 'deep' its second (nuance & deep) -- shown
   * only when the sense has something for it (hasDeepCard). */
  pendingIntro: { headwordId: string; card: Card; sense: EnrichedSense; stage: 'ask' | 'reveal' | 'deep' | 'recap'; thenAsk: boolean; fromPrecheck?: boolean } | null;
  /** headwordIds whose intro was already shown in THIS session, so no intro can ever loop. */
  introShown: Set<string>;
  /** headwordIds the learner marked "I already know this word" during THIS lesson's intro --
   * read by pickPostIntroQuestion to route that slot to a deepening question instead of the
   * warmup. */
  introKnownAlready: Set<string>;
  /** Words this lesson's pre-check already asked about without skipping them: their intro opens
   * on the teach screen, not on "Do you know this word?", showing the sense they missed (null =
   * the intro sense). See precheck.ts. */
  precheckTeachDirect: Map<string, string | null>;
  /** Question types and example sentences already used in this lesson (Stage14 slotQuestions.ts). */
  questionLog: LessonQuestionLog;
  /** Indices into plan.items that were answered wrong or skipped -- re-asked ONCE each, appended
   * to the end of this same lesson (see tryAppendRetries()), never carried into a future lesson. */
  wrongOrSkippedIndices: number[];
  /** True once the wrong/skipped retry batch has been appended -- guards against appending it
   * more than once (e.g. if one of the RETRY items is itself wrong/skipped again, it is not
   * re-queued a second time; one retry pass per lesson, not an infinite loop). */
  retriesAppended: boolean;
  /** plan.items index where the retry batch starts, for the UI's "Second try" indicator -- null
   * until tryAppendRetries() actually appends something. */
  retryStartIndex: number | null;
  /** Set once the lesson actually finishes (by finalizeLessonCompletion) -- null while still in
   * progress. "정답률 50% 이하 -> 레슨 미통과": a failed lesson still records all real learning
   * signals (graduation/lexicon/introduced flags happened as they occurred), it just doesn't
   * advance the wave's lesson counter -- the SAME lesson can simply be started again. */
  lessonPassed: boolean | null;
  /** Indices that were a pure recap (no question ever asked -- see dismissIntroWithoutQuiz),
   * excluded from both the numerator and denominator of the final pass/fail accuracy so a
   * never-tested exposure can't drag the score down. */
  recapOnlyIndices: Set<number>;
  /** "학습된 레슨은 개인이 선택하면 재학습할 수 있도록": true for a normal, progressing lesson; false
   * for a voluntary replay of an already-completed lesson (see startLessonReplay). Gates ONLY
   * the wave's lesson-counter/introduced-bookkeeping advance in finalizeLessonCompletion --
   * answering replay questions still feeds real FSRS/graduation signals either way, since that's
   * genuinely useful practice, just never double-counts toward the 12-lesson budget. */
  countsTowardWave: boolean;
  /** A practice lesson of an unlocked level: answers are graded and explained but nothing is
   * recorded (no FSRS, mastery, Word Dex, wave/chapter progress, taught or example history). */
  practice: boolean;
  /** Practice only: a throwaway copy of the example memory, so repeats are still avoided inside
   * the lesson without touching the saved one. */
  practiceMemory: InMemoryExampleMemory | null;
}

let session: LessonSession | null = null;

export type LessonKindRequest = 'normal' | 'wave_comprehensive_review' | 'chapter_cumulative_review' | 'review';

/** Builds the next lesson for the ACTIVE 12-lesson wave (see stage14/src/lessonWave) -- returns
 * both the LessonPlan (for the existing session machinery) and the LessonSlotPlan it was built
 * from (so loadCurrentQuestion can branch on each item's role). Returns null only if the wave is
 * already complete -- any number of lessons can be done in one sitting, there is no per-day cap
 * ("일차" never gates anything -- a lesson is a pure sequence position, not a calendar day).
 *
 * `lessonIndexOverride` is set ONLY for a voluntary replay of an already-completed lesson (see
 * startLessonReplay) -- it bypasses the "wave already complete" guard (a finished wave is
 * EXACTLY when replay is most wanted) and asks for that specific lesson's role template instead
 * of "whichever lesson comes next". The content pools themselves still reflect the wave's
 * CURRENT real state (no historical snapshot is stored per lesson), so a replay of an early
 * lesson after later words are introduced gracefully degrades via assignLessonSlots' existing
 * pool-exhaustion reroute -- never fakes a "new word" slot that has nothing left to introduce. */
function buildWaveLessonSlotPlan(wave: WaveState, lessonIndexOverride?: number): { plan: LessonPlan; slotPlan: LessonSlotPlan } | null {
  if (lessonIndexOverride === undefined && isWaveLessonsComplete(wave)) return null;

  const lessonIndex = lessonIndexOverride ?? currentLessonIndex(wave);
  // A lesson that already introduced words (a failed lesson started again, or an earlier lesson
  // replayed) is played with those same words -- never with fresh words from the pool, which
  // would pile extra words onto this lesson number.
  const ownWords = wordsByLesson(wave).get(lessonIndex) ?? [];
  const candidateRequest = ownWords.length > 0 ? ownWords : curriculum.nextIntakeCandidates(wave, LESSON_BUDGET.questionsPerLesson, WAVE_CONFIG);
  const newCandidatePool = candidateRequest.filter((hid) => {
    if (app.deadCandidateWords.has(hid)) return false;
    // Every sense skipped (level test or lesson pre-check): nothing left to introduce.
    if (app.isFullySkipped(hid)) return false;
    const card = app.contentStore.getCard(hid);
    if (!card) return false; // not loaded yet this session -- NOT a content verdict, don't blacklist
    if (app.runtime.canGenerateAnyQuestion(hid, card)) return true;
    app.deadCandidateWords.add(hid);
    return false;
  });

  // FSRS and the recently-wrong list outlive a wave reset, so they can still hold words this wave
  // has not introduced (again) yet. Those wait for their own context_intro slot.
  const everIntroduced = new Set(app.waves.flatMap((w) => w.introducedHeadwordIds));
  const dueNow = app.orch.stage11.fsrs.dueCards(app.clock.now()).map((c) => c.headwordId);
  // "미숙달 어휘는 웨이브 종료... 후에도 학습을 유지": any word that has never actually graduated
  // (across ALL waves/chapters, not just this one) keeps surfacing for review even once its own
  // wave -- and the review slots that originally covered it -- have moved on to something else.
  // "조기 졸업" 오판 방지: a multi-sense word must never be judged resolved based on only the ONE
  // sense touched so far -- its real, complete core-sense list (from enrichment) is required so
  // not-yet-exposed senses count as unmet, not "don't exist" (see crossWaveReview.ts's
  // relevantGraduationStatesForWord comment for the bug this fixes).
  const realSenseIdsByHeadword = new Map<string, readonly string[]>(Array.from(app.enrichment.keys()).map((h) => [h, app.activeSenses(h).map((s) => s.senseId)]));
  const unresolvedAcrossWaves = crossWaveUnresolvedHeadwordIds(app.waves, app.graduation, app.masterySignalConfig, realSenseIdsByHeadword);
  // "의미별 평가 기회를 보장": deepening_discrimination must not lose access to a word just because
  // its origin wave ended -- a word introduced late in a 12-lesson wave would otherwise get only
  // a lesson or two of deepening access before the wave moves to review-only lessons and then to
  // the NEXT chapter's wave entirely, nowhere near enough distinct lessons to ever build "유효
  // 문제 3연속 정답" (which needs >=3 separate lessons). Cross-wave unresolved words keep their
  // sense-targeted deepening chance for as long as they remain unresolved.
  const introducedPoolRaw = Array.from(new Set([...wave.introducedHeadwordIds, ...unresolvedAcrossWaves]));

  // 3 real distinct cumulative_review sources (see lessonWave/types.ts ReviewSource), not one
  // merged pool: recent_lesson = just the immediately preceding lesson's new words; weak_earlier
  // = unresolved/ungraduated from any earlier range; long_term_or_wrong = FSRS-overdue or
  // recently answered wrong.
  const reviewPoolRecentLessonRaw = app.lastLessonIntroducedFor(wave.waveId);
  const reviewPoolWeakEarlierRaw = unresolvedAcrossWaves;
  const reviewPoolLongTermOrWrongRaw = Array.from(new Set([...dueNow, ...app.recentlyWrongHeadwordIds])).filter((h) => everIntroduced.has(h));

  // "3회 미만 노출 및 미충족 졸업 조건 우선 출제, 과다 노출 감쇠를 적용하라": reorders (never drops or
  // invents) the review/introduced pools so under-exposed words and words with a still-ungraduated
  // sense surface first, while the most-repeated words sink toward the back -- see
  // lessonWave/exposurePriority.ts. assignLessonSlots itself then enforces the separate
  // "레슨당 동일 단어 최대 2회" structural cap on top of whatever order it receives.
  const exposureScopeIds = Array.from(new Set([...reviewPoolRecentLessonRaw, ...reviewPoolWeakEarlierRaw, ...reviewPoolLongTermOrWrongRaw, ...introducedPoolRaw]));
  const exposureCounts = new Map(exposureScopeIds.map((hid) => [hid, totalExposuresForHeadword(hid, app.graduation)]));
  const hasUnmetSignal = (hid: string): boolean =>
    hasUnmetGraduationSignal(hid, app.activeSenses(hid).map((s) => s.senseId), app.graduation, app.masterySignalConfig);
  // Exposure hold (see exposurePriority.ts): an over-exposed, still-ungraduated word only comes
  // back when FSRS says it is due.
  const pools = applyExposureHold(
    { introduced: introducedPoolRaw, recentLesson: reviewPoolRecentLessonRaw, weakEarlier: reviewPoolWeakEarlierRaw, longTermOrWrong: reviewPoolLongTermOrWrongRaw },
    exposureCounts, hasUnmetSignal, (hid) => heldReviewDue(hid, app.graduation, app.localDateToday())
  );
  const reviewPoolRecentLesson = prioritizeByExposureAndSignals(pools.recentLesson, exposureCounts, hasUnmetSignal);
  const reviewPoolWeakEarlier = prioritizeByExposureAndSignals(pools.weakEarlier, exposureCounts, hasUnmetSignal);
  const reviewPoolLongTermOrWrong = prioritizeByExposureAndSignals(pools.longTermOrWrong, exposureCounts, hasUnmetSignal);
  const introducedPoolPrioritized = prioritizeByExposureAndSignals(pools.introduced, exposureCounts, hasUnmetSignal);

  // "인식 객관식 2회 성공 의존성을 제거": slot 10 no longer gates on any Stage11 mastery/readiness
  // threshold -- assignLessonSlots just picks a real word (preferring variety), and study.ts's own
  // resolveSlotQuestion resolves it into a real typed word/chunk/collocation production question
  // every lesson (see that function's conditional_production branch).
  const inputs: SlotAssignmentInputs = {
    wave,
    lessonIndex,
    newCandidatePool,
    introducedPool: introducedPoolPrioritized,
    reviewPoolRecentLesson,
    reviewPoolWeakEarlier,
    reviewPoolLongTermOrWrong,
    enrichedHeadwordIds: new Set(app.enrichment.keys()),
    alreadyProducedThisWave: app.producedSetForWave(wave.waveId),
    // New-word assignment stays fixed; each play shuffles question order and review picks.
    shuffleSeed: String(Math.floor(Math.random() * 1_000_000_000)),
  };
  const slotPlan = guaranteeCollocationSlot(assignLessonSlots(inputs), collocationTier, introducedPoolPrioritized);
  const items: LessonPlanItem[] = slotPlan.slots.map((s) => ({ headwordId: s.headwordId, group: s.role, priorityScore: 50 }));
  const plan: LessonPlan = {
    lessonId: `wd-${Date.now()}`,
    path: 'daily',
    kind: 'normal',
    waveId: wave.waveId,
    items,
    targetQuestionCount: items.length,
    estimatedMinutes: Math.round((items.length * LESSON_BUDGET.secondsPerQuestionEstimate) / 60 * 10) / 10,
  };
  return { plan, slotPlan };
}

function buildLessonPlan(kind: LessonKindRequest = 'normal'): LessonPlan | null {
  if (kind === 'normal') return null; // handled by startLesson() directly via buildWaveLessonSlotPlan
  const rawPlan = buildRawLessonPlan(kind);
  if (!rawPlan) return null;
  // Applied uniformly regardless of which branch produced the plan: Stage12's own internal
  // padding (cycling a short queue up to a fixed question count) ignores spacing once it kicks
  // in, which previously caused the same handful of words to repeat ~3x each in one sitting --
  // most visibly in brand-new lessons, but the comprehensive/cumulative review plans force their
  // own questionsPerLesson up to at least 10 too, so they were just as exposed to it. The
  // 12-lesson wave's own lesson plan (built separately in buildWaveLessonSlotPlan) is NEVER
  // passed through this reordering -- its slot order (intro, deepening, review, production) is a
  // deliberate contract, not a priority queue to be shuffled.
  return { ...rawPlan, items: capRepeats(weightedShuffleWithinBands(rawPlan.items), 2) };
}

function buildRawLessonPlan(kind: LessonKindRequest): LessonPlan | null {
  if (kind === 'review') {
    // Review path: Stage11's FSRS-due queue across the ENTIRE history, not scoped to the
    // current wave -- deliberately independent of Daily (see buildDailyLessonPlan below).
    const overdueAcrossAllWaves = app.orch.stage11.fsrs.dueCards(app.clock.now()).map((c) => c.headwordId);
    if (overdueAcrossAllWaves.length === 0) return null;
    return curriculum.buildReviewLessonPlan(`r-${Date.now()}`, { overdueAcrossAllWaves, dueTodayAcrossAllWaves: [], longTermConfusion: [], queueConfig: app.options.queueConfig }, LESSON_BUDGET);
  }

  const wave = app.currentWave;
  if (!wave) return null;

  if (kind === 'wave_comprehensive_review') {
    return curriculum.buildWaveComprehensiveReviewPlan(`wcr-${Date.now()}`, wave, LESSON_BUDGET);
  }
  if (kind === 'chapter_cumulative_review') {
    const allConfirmed = app.waves.flatMap((w) => w.confirmedHeadwordIds);
    return curriculum.buildChapterCumulativeReviewPlan(`ccr-${Date.now()}`, allConfirmed, LESSON_BUDGET);
  }
  return null;
}

export function startLessonWithPlan(plan: LessonPlan | null, slotPlan: LessonSlotPlan | null = null, countsTowardWave = true, practice = false): void {
  if (!practice) app.practiceChapter = null;
  app.runtime.practiceMode = practice;
  if (!plan || plan.items.length === 0) {
    toast('No lesson could be built right now.');
    return;
  }
  session = {
    practice, practiceMemory: practice ? new InMemoryExampleMemory(app.exampleMemory.entries()) : null,
    plan, index: 0, question: null, card: null, shownAt: 0, graded: null, attemptCount: 1, hintUsed: false, correctCount: 0,
    reassemblyPool: [], reassemblyChosen: [], kind: plan.kind, path: plan.path, slotPlan, completionRecorded: false, pendingIntro: null, introShown: new Set(), introKnownAlready: new Set(), precheckTeachDirect: takePrecheckTeachDirect(), questionLog: new LessonQuestionLog(),
    wrongOrSkippedIndices: [], retriesAppended: false, retryStartIndex: null, lessonPassed: null, recapOnlyIndices: new Set(),
    countsTowardWave,
  };
  loadCurrentQuestion();
  render();
}

/** A practice lesson (level-test unlock): lesson `lessonIndex` of the `part`-th wave-sized slice
 * of a chapter, built on a throwaway wave that is never saved -- as if the lessons before it had
 * been played. Nothing it does is recorded (see LessonSession.practice). */
async function startPracticeLesson(chapterIndex: number, part: number, lessonIndex: number): Promise<void> {
  const chapter = app.chapters[chapterIndex];
  if (!chapter || !app.isChapterOpenForPractice(chapterIndex) || !(lessonIndex >= 1 && lessonIndex <= WAVE_TOTAL_LESSONS)) return;
  await app.contentStore.ensureChaptersLoadedUpTo(chapterIndex);
  const words = chapter.headwordIds.slice(part * WAVE_WORD_CAP, (part + 1) * WAVE_WORD_CAP);
  if (words.length === 0) return;
  const base = curriculum.startWave('pilot50', { chapterIndex, headwordIds: words }, part, WAVE_WORD_CAP, new Set(), WAVE_CONFIG, app.clock);
  const wave: WaveState = {
    ...base,
    waveId: `practice:${base.waveId}`,
    lessonsCompleted: lessonIndex - 1,
    introducedHeadwordIds: base.candidateHeadwordIds.slice(0, newWordCapacity(Math.min(lessonIndex - 1, WAVE_CORE_LESSONS))),
  };
  app.practiceChapter = chapterIndex;
  const built = buildWaveLessonSlotPlan(wave, lessonIndex);
  if (!built || built.plan.items.length === 0) {
    app.practiceChapter = null;
    toast('This practice lesson could not be built right now.');
    return;
  }
  currentPracticeKey = practiceLessonKey(chapterIndex, part, lessonIndex);
  // First-time study gets a pre-check on this practice lesson's own new words (its context_intro
  // slots) that the learner hasn't been taught; a practice lesson already finished has none.
  // Words that stay still get their word introduction.
  if (loadPracticeDone().has(currentPracticeKey)) {
    startLessonWithPlan(built.plan, built.slotPlan, false, true);
    return;
  }
  const untaught = Array.from(new Set(built.slotPlan.slots.filter((sl) => sl.role === 'context_intro').map((sl) => sl.headwordId)))
    .filter((h) => !app.taughtHeadwordIds.has(h));
  const precheckItems = buildPrecheckItems(untaught, Date.now() % 100000);
  if (precheckItems.length > 0) {
    offerPrecheck(precheckItems, (outcome) => {
      const kept = withoutHeadwords(built, outcome.removedHeadwordIds);
      if (outcome.completeLesson || kept.plan.items.length === 0) completeLessonNow(kept, true);
      else startLessonWithPlan(kept.plan, kept.slotPlan, false, true);
      render();
    }, false);
    render();
    return;
  }
  startLessonWithPlan(built.plan, built.slotPlan, false, true);
}

/** The lesson without the slots of these words (pre-check skips / masteries). Nothing replaces
 * them, so the lesson simply gets shorter. */
function withoutHeadwords(built: { plan: LessonPlan; slotPlan: LessonSlotPlan }, removed: ReadonlySet<string>): { plan: LessonPlan; slotPlan: LessonSlotPlan } {
  if (removed.size === 0) return built;
  const keep = built.slotPlan.slots.map((s) => !removed.has(s.headwordId));
  const items = built.plan.items.filter((_, i) => keep[i]);
  return {
    plan: { ...built.plan, items, targetQuestionCount: items.length, estimatedMinutes: Math.round((items.length * LESSON_BUDGET.secondsPerQuestionEstimate) / 60 * 10) / 10 },
    slotPlan: { ...built.slotPlan, slots: built.slotPlan.slots.filter((_, i) => keep[i]) },
  };
}

/** The pre-check took every new word out of the lesson: the lesson is recorded as done right
 * away (no question to grade counts as passed) and its completion screen is shown. */
function completeLessonNow(built: { plan: LessonPlan; slotPlan: LessonSlotPlan }, practice = false): void {
  app.runtime.practiceMode = practice;
  if (!practice) app.practiceChapter = null;
  session = {
    plan: { ...built.plan, items: [], targetQuestionCount: 0 }, index: 0, question: null, card: null, shownAt: 0, graded: null, attemptCount: 1, hintUsed: false, correctCount: 0,
    reassemblyPool: [], reassemblyChosen: [], kind: built.plan.kind, path: built.plan.path, slotPlan: { ...built.slotPlan, slots: [] }, completionRecorded: false, pendingIntro: null, introShown: new Set(), introKnownAlready: new Set(), precheckTeachDirect: takePrecheckTeachDirect(), questionLog: new LessonQuestionLog(),
    wrongOrSkippedIndices: [], retriesAppended: false, retryStartIndex: null, lessonPassed: null, recapOnlyIndices: new Set(),
    countsTowardWave: !practice, practice, practiceMemory: practice ? new InMemoryExampleMemory() : null,
  };
  finalizeLessonCompletion();
  render();
}

/** "학습된 레슨은 개인이 선택하면 재학습할 수 있도록": voluntarily redo a SPECIFIC already-completed
 * lesson number, for practice -- works whether `wave` is still in_progress (replaying an
 * earlier lesson mid-wave) or already 'completed' (replaying from the Wave Complete screen).
 * Never advances the wave's lesson counter or re-records introduced-word bookkeeping (see
 * countsTowardWave on LessonSession) -- answering its questions still updates real FSRS/
 * graduation state, since that's genuine practice, just doesn't double-count progress. */
export function startLessonReplay(wave: WaveState, lessonIndex: number): void {
  app.practiceChapter = null;
  const built = buildWaveLessonSlotPlan(wave, lessonIndex);
  if (!built) {
    toast('This lesson could not be rebuilt for replay right now.');
    return;
  }
  startLessonWithPlan(built.plan, built.slotPlan, false);
}

export function startLesson(kind: LessonKindRequest = 'normal'): void {
  app.practiceChapter = null; // a practice lesson left mid-way (e.g. during its pre-check) is over
  app.runtime.practiceMode = false;
  if (kind === 'normal') {
    const wave = app.currentWave;
    if (!wave) {
      toast('No lesson could be built right now.');
      return;
    }
    const built = buildWaveLessonSlotPlan(wave);
    if (!built) {
      toast('This wave is complete.');
      return;
    }
    // Optional pre-check of this lesson's new words (see precheck.ts). Words it takes out of the
    // lesson (skipped or mastered) lose their slots -- no other word is pulled in to fill them --
    // and when it takes out every one of them the lesson completes at once.
    const newWords = Array.from(new Set(built.slotPlan.slots.filter((s) => s.role === 'context_intro').map((s) => s.headwordId)))
      .filter((h) => !app.taughtHeadwordIds.has(h) && !wave.introducedHeadwordIds.includes(h));
    const precheckItems = buildPrecheckItems(newWords, Date.now() % 100000);
    if (precheckItems.length > 0) {
      offerPrecheck(precheckItems, (outcome) => {
        const kept = withoutHeadwords(built, outcome.removedHeadwordIds);
        if (outcome.completeLesson || kept.plan.items.length === 0) completeLessonNow(kept);
        else startLessonWithPlan(kept.plan, kept.slotPlan);
        render();
      });
      render();
      return;
    }
    startLessonWithPlan(built.plan, built.slotPlan);
    return;
  }
  startLessonWithPlan(buildLessonPlan(kind));
}

/** Every slot's question comes from Stage14's shared resolver (slotQuestions.ts) -- the same
 * code the simulation runs, so what the simulation measures (≥1 collocation question per lesson,
 * a mix of question types, a different example sentence for each question) is what the app
 * does. The runtime calls below are the non-recording peek* variants: the resolver compares
 * several candidates and only the one actually served is recorded (recordServedQuestion). */
const slotResolver = createSlotQuestionResolver({
  enrichment: (h) => app.taughtEnrichment(h),
  card: (h) => app.contentStore.getCard(h),
  graduationFor: (h, senseId) => app.graduationFor(h, senseId),
  // A getter: the config is loaded asynchronously at app start, after this module is evaluated.
  get masterySignalConfig() {
    return app.masterySignalConfig;
  },
  forcedType: (h, card, type, seed) => app.runtime.peekForcedType(card, type, seed, coreLinked(h)),
  adaptive: (h, card, priorityTypes, seed) => app.runtime.peekNext(h, card, priorityTypes, coreLinked(h), seed),
});

function collocationTier(headwordId: string): CollocationTier {
  return slotResolver.collocationTier(headwordId);
}

/** Records the question about to be shown: question history (what askNext used to do), the
 * lesson's type/example log, and the word's used-example memory (persisted). */
function recordServedQuestion(q: GeneratedQuestion): void {
  if (session?.practice) {
    slotResolver.recordServed(q, session.questionLog, session.practiceMemory!);
    return;
  }
  app.runtime.recordServed(q.headwordId, q);
  if (session) slotResolver.recordServed(q, session.questionLog, app.exampleMemory);
}

function resolveSlotQuestion(headwordId: string, card: Card, slot: SlotAssignment | null): GeneratedQuestion | null {
  if (!session) return null;
  const seed = Math.floor(Math.random() * 1_000_000);
  // A plan item with no slot (non-wave lessons) is a plain review question.
  const effective: SlotAssignment = slot ?? { headwordId, role: 'cumulative_review' } as SlotAssignment;
  return slotResolver.resolveSlotQuestion(effective, card, seed, session.questionLog, session.practiceMemory ?? app.exampleMemory, session.introKnownAlready.has(headwordId));
}

/** "틀린문제 혹은 체크하고 넘어간(skip한) 문제는 각 레슨에서 한번 더 재출제 (마지막에)": appends one
 * retry per wrong/skipped item to the END of this same lesson, exactly once (never queues the
 * retries' own wrong/skipped results again -- one retry pass per lesson, not an infinite loop).
 * Reuses the SAME plan.items entries (same headwordId/role) so the normal loadCurrentQuestion/
 * resolveSlotQuestion machinery regenerates a real question for them with no special-casing.
 * Returns true if anything was appended (caller must NOT finalize the lesson yet in that case). */
function tryAppendRetries(): boolean {
  if (!session || session.retriesAppended || session.wrongOrSkippedIndices.length === 0) return false;
  session.retriesAppended = true;
  session.retryStartIndex = session.plan.items.length;
  const retryItems = session.wrongOrSkippedIndices.map((i) => session!.plan.items[i]!);
  session.plan = { ...session.plan, items: [...session.plan.items, ...retryItems] };
  if (session.slotPlan) {
    const retrySlots = session.wrongOrSkippedIndices.map((i) => session!.slotPlan!.slots[i]!);
    session.slotPlan = { ...session.slotPlan, slots: [...session.slotPlan.slots, ...retrySlots] };
  }
  return true;
}

/** Runs the once-per-lesson completion bookkeeping (Stage11 completeLesson, and -- only for a
 * real 12-lesson-wave lesson -- the lesson counter/pacing advance). Called from TWO places: the
 * normal "Next" click path in nextQuestion(), AND loadCurrentQuestion()'s own skip-forward
 * recursion (a card/question that genuinely can't be generated for the LAST slot used to just
 * render the completion screen via the index-overflow check below without ever running this --
 * a lesson could visually "finish" while never actually counting towards the wave's 12-lesson
 * budget). completionRecorded makes both call sites safe to use.
 *
 * "최종적으로 정답률 50 이하면 레슨 미통과": a failed lesson still keeps every real learning signal
 * that already happened (graduation events, lexicon saves, wave.introducedHeadwordIds -- all
 * recorded as each answer/intro happened, not deferred to here) -- only the WAVE's lesson counter
 * is withheld, so the same lesson's content can simply be started again. */
function finalizeLessonCompletion(): void {
  if (!session || session.completionRecorded) return;
  const totalItems = session.plan.items.length;
  const gradableItems = totalItems - session.recapOnlyIndices.size;
  const accuracy = gradableItems > 0 ? session.correctCount / gradableItems : 1;
  const passed = accuracy > 0.5;
  session.completionRecorded = true;
  session.lessonPassed = passed;
  if (session.practice) {
    // Practice records nothing (not even daily progress) -- only the "done" mark of a passed one.
    if (passed && currentPracticeKey) {
      markPracticeDone(currentPracticeKey);
      // Its target words (the words it introduced) join the Word Dex as studying cards.
      addPracticeWords(Array.from(session.introShown));
    }
    return;
  }
  app.orch.completeLesson();
  if (session.slotPlan && session.countsTowardWave && passed) {
    // The lesson's own wave: lessons 11-12 run on a wave that already completed at lesson 10 (and
    // the next wave may be in progress by then).
    const lessonWave = app.waves.find((w) => w.waveId === session!.plan.waveId) ?? app.currentWave;
    const wave = lessonWave && lessonWave.lessonsCompleted < WAVE_TOTAL_LESSONS ? lessonWave : null;
    if (wave) {
      const incremented = curriculum.incrementLessonsCompleted(wave);
      app.updateWave(curriculum.completeWaveIfReady(incremented, app.clock));
      // This lesson's own new-word slots -- becomes NEXT lesson's cumulative_review
      // 'recent_lesson' source (see buildWaveLessonSlotPlan). Overwritten, not accumulated: it
      // means ONLY "the lesson just before this one".
      const introducedThisLesson = Array.from(new Set(session.slotPlan.slots.filter((s) => s.role === 'context_intro').map((s) => s.headwordId)));
      app.recordLastLessonIntroduced(wave.waveId, introducedThisLesson);
    }
  }
  if (!session?.practice) app.persist().catch(() => undefined);
}

function loadCurrentQuestion(): void {
  if (!session) return;
  if (session.index >= session.plan.items.length) {
    if (tryAppendRetries()) {
      loadCurrentQuestion();
      return;
    }
    finalizeLessonCompletion();
    return;
  }
  const item = session.plan.items[session.index]!;
  const card = app.contentStore.getCard(item.headwordId);
  if (!card) {
    session.index++;
    loadCurrentQuestion();
    return;
  }
  const slot = session.slotPlan?.slots[session.index] ?? null;

  // No question is ever asked about a word whose intro the learner has not seen, whatever slot or
  // session type it turns up in (older saves can hold words that were quizzed but never shown).
  // A context_intro slot whose word is new to this wave also gets the recognition-check
  // intro FIRST ("Do you know this word?"), not a question -- see onStudyAction's intro-*
  // actions for what happens next. Only brand-new words go through this; a context_intro slot
  // whose word is somehow already introduced (defensive -- shouldn't normally happen, this
  // role's pool is new-candidates-only) just falls through to a normal question below.
  const newToWave = slot?.role === 'context_intro' && !app.currentWave?.introducedHeadwordIds.includes(item.headwordId);
  // A practice lesson introduces only its own new words (its context_intro slots): words of the
  // lessons before it count as already introduced there, as on the main path.
  const needsIntro = session.practice ? slot?.role === 'context_intro' : newToWave || !app.taughtHeadwordIds.has(item.headwordId);
  if (needsIntro && !session.introShown.has(item.headwordId)) {
    const teachDirect = session.precheckTeachDirect.has(item.headwordId);
    const missedSenseId = session.precheckTeachDirect.get(item.headwordId) ?? null;
    const sense = (missedSenseId ? app.enrichment.get(item.headwordId)?.coreSenses.find((s) => s.senseId === missedSenseId) : undefined) ?? app.introSense(item.headwordId);
    if (sense) {
      session.pendingIntro = { headwordId: item.headwordId, card, sense, stage: 'ask', thenAsk: slot?.role !== 'context_intro', fromPrecheck: teachDirect };
      session.question = null;
      session.card = card;
      return;
    }
    // No enrichment data for this word (shouldn't happen for Pilot50, defensive only) -- fall
    // through to the old guess-from-context behavior rather than blocking the lesson.
  }

  const shownAtMs = Date.now();
  const question = resolveSlotQuestion(item.headwordId, card, slot);
  if (!question) {
    session.index++;
    loadCurrentQuestion();
    return;
  }
  recordServedQuestion(question);
  session.question = question;
  session.card = card;
  session.shownAt = shownAtMs;
  session.graded = null;
  session.attemptCount = 1;
  session.hintUsed = false;

  // A genuine (non-fallback) production prompt was just asked -- never re-ask this exact word to
  // produce again this wave once it has had its turn.
  if (slot?.role === 'conditional_production' && !slot.isFallback && session.plan.waveId && !session.practice) {
    app.markProduced(session.plan.waveId, item.headwordId);
  }

  if (session.question.answerMode === 'reassembly') {
    const marker = '배열하세요: ';
    const idx = session.question.prompt.indexOf(marker);
    const tokens = idx >= 0 ? session.question.prompt.slice(idx + marker.length).split(' / ') : session.question.correctAnswer.split(' ');
    session.reassemblyPool = tokens;
    session.reassemblyChosen = [];
  }

  // Wave bookkeeping: this word has now genuinely been shown in the current wave.
  const wave = session.practice ? null : app.currentWave;
  if (wave && wave.candidateHeadwordIds.includes(item.headwordId)) {
    app.updateWave(curriculum.recordIntroduced(wave, [item.headwordId]));
  }

  // Auto-play listening questions once per question load -- called from within a click-handler
  // call stack (start-lesson / next-question / submit*), so it stays inside the user-gesture
  // window browsers require for speech synthesis.
  if (session.question.questionType.startsWith('listening_')) {
    speakText(session.question.correctAnswer);
  }
}

/** Records mastery-graduation evidence for ANY headword (pool-agnostic -- not gated on whether
 * it belongs to a wave), then -- only for a word that actually belongs to the current wave --
 * confirms it IF AND ONLY IF it meets both the existing readiness bar AND has graduated across
 * all three cognitive signals (see stage14/src/mastery). The readiness bar alone used to be
 * sufficient; it no longer is -- a word that merely streaks through one easy question type never
 * graduates, and keeps being re-exposed past the old bar, past 17 exposures, and past its wave's
 * own end, until it genuinely does. */
function afterGrading(headwordId: string, senseId: string | null, questionType: string, correct: boolean, responseTimeMs?: number): void {
  if (session?.practice) return;
  app.recordGraduation(headwordId, senseId, questionType, correct, responseTimeMs);
  // Feeds cumulative_review's 'long_term_or_wrong' source (see buildWaveLessonSlotPlan).
  if (!correct) app.recordWrongAnswer(headwordId);

  const wave = app.currentWave;
  if (!wave || !wave.candidateHeadwordIds.includes(headwordId)) return;
  const readiness = app.orch.stage11.intensive.get(headwordId)?.readiness ?? 'unseen';
  const meetsBar = meetsReadinessBar(readiness, wave.completionCriteria.minReadinessForConfirmed);
  const graduated = isGraduated(app.graduationFor(headwordId, senseId), app.masterySignalConfig);
  const next = app.orch.confirmWaveWordIfReady(wave, headwordId, meetsBar && graduated);
  app.updateWave(curriculum.completeWaveIfReady(next, app.clock));
}

function submitTyped(value: string): void {
  if (!session?.question || !session.card) return;
  const responseTimeMs = Date.now() - session.shownAt;
  session.graded = app.runtime.submitAnswer(session.question, session.card, value, session.attemptCount, session.hintUsed, responseTimeMs);
  const correct = session.graded.evaluation.correct;
  if (correct) session.correctCount++;
  else session.wrongOrSkippedIndices.push(session.index);
  afterGrading(session.question.headwordId, session.question.senseId, session.question.questionType, correct, responseTimeMs);
  if (!session?.practice) app.persist().catch(() => undefined);
  // First-try-correct, no hint used: skip the feedback panel and "Next" click entirely and move
  // straight on -- only a wrong answer, a retry, or a hint-assisted answer needs the explanation
  // (including the nuance-type comparisonExplanation renderFeedback already shows) and an
  // explicit confirm before advancing.
  if (correct && session.attemptCount === 1 && !session.hintUsed) {
    nextQuestion();
    return;
  }
  render();
}

function submitMcq(optionLabel: string): void {
  submitTyped(optionLabel);
}

/** "Skip without revealing the meaning" (real-usage feedback request): the result is routed
 * through Stage11/12 like any other skip (Again rating, skippedCount tracked separately from
 * incorrect), but -- unlike every other submit* function here -- the returned GradedAnswer is
 * deliberately NEVER stored into session.graded, so renderActiveSession() can never show its
 * feedback panel (which contains the correct answer/definition) for this question. Advances
 * immediately instead of waiting for a "Next" click. */
function submitSkip(): void {
  if (!session?.question) return;
  const responseTimeMs = Date.now() - session.shownAt;
  app.runtime.submitSkip(session.question, responseTimeMs);
  session.wrongOrSkippedIndices.push(session.index);
  afterGrading(session.question.headwordId, session.question.senseId, session.question.questionType, false, responseTimeMs);
  if (!session?.practice) app.persist().catch(() => undefined);
  nextQuestion();
}

function submitSelfRating(rating: 1 | 2 | 3 | 4): void {
  if (!session?.question) return;
  const responseTimeMs = Date.now() - session.shownAt;
  session.graded = app.runtime.submitSelfRating(session.question, rating, null, responseTimeMs);
  if (session.graded.evaluation.correct) session.correctCount++;
  else session.wrongOrSkippedIndices.push(session.index);
  afterGrading(session.question.headwordId, session.question.senseId, session.question.questionType, session.graded.evaluation.correct, responseTimeMs);
  if (!session?.practice) app.persist().catch(() => undefined);
  render();
}

function nextQuestion(): void {
  if (!session) return;
  session.index++;
  if (session.index >= session.plan.items.length) {
    if (tryAppendRetries()) {
      loadCurrentQuestion();
      render();
      return;
    }
    // Only a real 12-lesson-wave lesson (kind 'normal' + path 'daily', built via
    // buildWaveLessonSlotPlan -- slotPlan is non-null exactly then) advances the wave's lesson
    // counter. wave_comprehensive_review/chapter_cumulative_review/review sessions share
    // kind/path values with other plans but never carry a slotPlan, so they can be completed
    // freely without affecting the wave's 12-lesson budget -- doing a comprehensive review never
    // burns a lesson of the wave's budget. See finalizeLessonCompletion() for why this same call
    // also has to live in loadCurrentQuestion().
    finalizeLessonCompletion();
    render();
    return;
  }
  loadCurrentQuestion();
  render();
}

function endSession(): void {
  session = null;
  currentPracticeKey = null;
  app.practiceChapter = null;
  app.runtime.practiceMode = false;
  render();
}

/** Any 'listening_*' question type needs an audio control regardless of its answerMode -- this
 * was previously only wired for self_assessment (long listening_dictation), so
 * listening_word_choice (answerMode='multiple_choice', prompt is a literal "[TTS 재생]"
 * placeholder) rendered as a plain MCQ with NO audio ever playing at all, making it
 * unanswerable. Fixed by rendering this control for every listening_* type, once, here. */
function listeningControl(q: GeneratedQuestion): string {
  if (!q.questionType.startsWith('listening_')) return '';
  const ttsSupported = 'speechSynthesis' in window;
  return `<div class="actions" style="margin-bottom:18px">
    <button class="icon-button" data-action="speak" data-text="${escapeHtml(q.correctAnswer)}" aria-label="Play audio" ${ttsSupported ? '' : 'disabled title="Speech is not supported on this device"'}>${icon('sound')}</button>
    <span class="muted" style="font-size:13px">${ttsSupported ? 'Tap to listen again.' : "This device does not support text-to-speech, so this can't be played. Try a different device."}</span>
  </div>`;
}

function renderQuestionBody(q: GeneratedQuestion, graded: GradedAnswer | null): string {
  const listening = listeningControl(q);
  if (q.answerMode === 'multiple_choice') {
    return listening + `<div class="mcq-options">${(q.options ?? []).map((o) => {
      let cls = 'mcq-option';
      if (graded) {
        if (o.label === graded.feedback.correctAnswer) cls += ' correct';
        else if (o.label === graded.evaluation.normalizedUser && !graded.evaluation.correct) cls += ' incorrect';
      }
      return `<button class="${cls}" data-action="mcq-option" data-label="${escapeHtml(o.label)}" ${graded ? 'disabled' : ''}>${escapeHtml(o.label)}</button>`;
    }).join('')}</div>`;
  }
  if (q.answerMode === 'reassembly' && session) {
    // Sentence building is typed: the words are shown as a word bank (the prompt lists them too)
    // and the learner types the whole sentence. Graded as before (reassembly: case and
    // punctuation ignored).
    return listening + `<div class="word-bank" aria-label="Words to use">${session.reassemblyPool.map((w) => `<span class="word-chip">${escapeHtml(w)}</span>`).join('')}</div>
      <p class="muted" style="margin-top:10px">Type the sentence using all of these words.</p>
      <div class="type-answer"><input id="typed-answer" type="text" placeholder="Type the sentence" autocomplete="off" ${graded ? 'disabled' : ''} value="${escapeHtml(graded?.evaluation.normalizedUser ?? '')}"></div>
      ${graded ? '' : '<div class="actions" style="margin-top:14px"><button class="button" data-action="typed-submit">Check sentence</button></div>'}`;
  }
  if (q.answerMode === 'self_assessment') {
    return listening + `<p class="muted">Listen, then rate how well you understood it yourself -- this one can't be auto-graded.</p>
      ${graded ? '' : `<div class="ratings" style="margin-top:20px"><button class="rating again" data-action="self-rate" data-rating="1">Didn't follow<small>Again</small></button><button class="rating" data-action="self-rate" data-rating="2">Partly<small>Hard</small></button><button class="rating known" data-action="self-rate" data-rating="3">Understood<small>Good</small></button></div>`}`;
  }
  // typed_word / typed_multi_word
  return listening + `<div class="type-answer"><input id="typed-answer" type="text" placeholder="Type your answer" autocomplete="off" ${graded ? 'disabled' : ''} value="${escapeHtml(graded?.evaluation.normalizedUser ?? '')}"></div>
    ${graded ? '' : '<div class="actions" style="margin-top:14px"><button class="button" data-action="typed-submit">Check</button></div>'}`;
}

/** The feedback example, with the word and (after answering, so no spoiler) its collocation. */
function feedbackExampleHtml(graded: GradedAnswer): string {
  const text = graded.feedback.exampleSentence ?? '';
  const h = graded.question.headwordId;
  const card = app.contentStore.getCard(h);
  const forms = card ? [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)] : [];
  const collocations = (app.enrichment.get(h)?.coreSenses ?? []).flatMap((s) => s.naturalCollocations.map((c) => c.phrase));
  return highlightWithCollocation(text, forms, collocations);
}

function renderFeedback(graded: GradedAnswer): string {
  const tierLabel = { first_mistake: 'FEEDBACK', repeated_confusion: 'LOOK CLOSELY -- A FAMILIAR MIX-UP', persistent_confusion: 'FOCUSED COMPARISON' }[graded.feedbackTier];
  return `<div class="feedback-tier ${graded.evaluation.correct ? '' : 'incorrect'}">
    <span class="mini-label">${graded.evaluation.correct ? 'CORRECT' : tierLabel}</span>
    <p style="margin:10px 0 0"><strong>${escapeHtml(graded.feedback.correctAnswer)}</strong>${graded.feedback.pos ? ` · ${escapeHtml(graded.feedback.pos)}` : ''}</p>
    ${graded.feedback.englishDefinition ? `<p class="muted" style="margin:6px 0 0">${escapeHtml(graded.feedback.englishDefinition)}</p>` : ''}
    ${graded.feedback.exampleSentence && graded.feedbackTier !== 'first_mistake' ? `<blockquote class="example" style="font-size:17px">${feedbackExampleHtml(graded)}</blockquote>` : ''}
    ${graded.comparisonExplanation ? `<div class="nuance" style="margin-top:14px"><span class="mini-label">COMPARISON</span><p>${escapeHtml(graded.comparisonExplanation)}</p></div>` : ''}
    ${graded.feedback.note ? `<p class="muted" style="margin-top:10px;font-size:13px">${escapeHtml(graded.feedback.note)}</p>` : ''}
  </div>`;
}

/** "학습된 레슨은 개인이 선택하면 재학습할 수 있도록": a small picker of already-completed lesson
 * numbers (1..upToLesson) the learner can voluntarily redo -- see startLessonReplay. Renders
 * nothing when there's nothing completed yet to replay. */
function renderLessonReplayPicker(wave: WaveState, upToLesson: number): string {
  if (upToLesson < 1) return '';
  const buttons = Array.from({ length: upToLesson }, (_, i) => i + 1)
    .map((l) => `<button class="button secondary small" data-action="replay-lesson" data-wave-id="${escapeHtml(wave.waveId)}" data-lesson="${l}">Lesson ${l}</button>`)
    .join('');
  return `<div class="panel" style="margin-top:14px"><p class="muted" style="margin-bottom:10px">Redo any lesson you've already done, just for practice -- it won't change your wave progress.</p><div class="actions" style="flex-wrap:wrap">${buttons}</div></div>`;
}

/** The wave's 12-dot lesson track: done, current, and (title) which lessons are review-only. */
function lessonTrack(wave: WaveState, current: number | null): string {
  // "(review)" on a FUTURE dot is a forward-looking prediction (see predictedLastNewWordLesson's
  // own comment); lessons 11-12 are always review-only (lessonPacing.lessonPhaseFor).
  const predictedLastNewWordLesson = Math.min(lessonPacingPredict(wave.candidateHeadwordIds.length), WAVE_CORE_LESSONS);
  return Array.from({ length: WAVE_TOTAL_LESSONS }, (_, i) => i + 1)
    .map((l) => `<span class="dot ${l <= wave.lessonsCompleted ? 'confirmed' : l === current ? 'introduced' : ''}" title="Lesson ${l}${l > predictedLastNewWordLesson ? ' (review)' : ''}"></span>`)
    .join('');
}

/** Starts lesson 11 or 12 of a wave that already completed at lesson 10. It is a normal lesson of
 * that wave (review-only, no new words) and counts toward the wave's 12 lessons. */
function startWaveReviewLesson(wave: WaveState): void {
  if (wave.lessonsCompleted < WAVE_CORE_LESSONS || wave.lessonsCompleted >= WAVE_TOTAL_LESSONS) return;
  const built = buildWaveLessonSlotPlan(wave, wave.lessonsCompleted + 1);
  if (!built) {
    toast('This lesson could not be built right now.');
    return;
  }
  startLessonWithPlan(built.plan, built.slotPlan, true);
}

function renderWaveIntro(wave: WaveState): string {
  const confirmed = wave.confirmedHeadwordIds.length;
  const introduced = wave.introducedHeadwordIds.length;
  const target = wave.targetNewWordCount;
  const lesson = currentLessonIndex(wave);
  const phase = waveLessonPhase(wave, lesson);
  return `<div class="panel"><div class="section-head"><h2>Chapter ${wave.chapterIndex + 1} · Wave ${wave.waveIndex + 1}</h2><span class="pill">Lesson ${lesson} of ${WAVE_TOTAL_LESSONS}</span></div>
    <div class="wave-track">${lessonTrack(wave, lesson)}</div>
    <p class="muted">${phase === 'review_only' ? 'Review lesson -- no new words today, just consolidating what you already have.' : `${introduced} of ${wave.candidateHeadwordIds.length} candidate words introduced so far (${confirmed}/${target} confirmed).`}</p>
    <div class="actions"><button class="button" data-action="start-lesson">${icon('layers')}Start lesson (${LESSON_BUDGET.questionsPerLesson} questions, ~10 min)</button><button class="text-button" data-action="reset-wave-confirm">Reset this wave</button></div>
    </div>
    ${renderLessonReplayPicker(wave, lesson - 1)}`;
}

function chapterLevels(): Map<number, string> {
  return app.chapterLevels();
}

/** The level the learner opened on the Study screen (null = only the level list is shown). */
let openLevel: string | null = null;

function chapterDone(chapterIndex: number): boolean {
  const chapter = app.chapters[chapterIndex];
  return !!chapter && curriculum.isChapterComplete(chapter, app.waves, true);
}

/** Levels as a short list; only the opened level shows its chapters and their waves. */
function renderLevels(displayChapterIndex: number): string {
  const levels = chapterLevels();
  const order: string[] = [];
  const chaptersByLevel = new Map<string, number[]>();
  for (const c of app.chapters) {
    const level = levels.get(c.chapterIndex) ?? 'Other';
    if (!chaptersByLevel.has(level)) {
      chaptersByLevel.set(level, []);
      order.push(level);
    }
    chaptersByLevel.get(level)!.push(c.chapterIndex);
  }
  const currentLevel = levels.get(displayChapterIndex) ?? null;
  const rows = order.map((level) => {
    const chapters = chaptersByLevel.get(level)!;
    const done = chapters.filter((i) => chapterDone(i)).length;
    const status = done === chapters.length ? 'done' : level === currentLevel ? 'current' : '';
    const isOpen = openLevel === level;
    return `<button class="level-row ${status}${isOpen ? ' open' : ''}" data-action="${isOpen ? 'close-level' : 'open-level'}" data-level="${escapeHtml(level)}" aria-expanded="${isOpen}">
      <strong>${escapeHtml(level)}</strong><span class="muted">${done}/${chapters.length} chapters${level === currentLevel ? ' · you are here' : ''}</span><span class="level-caret">${isOpen ? '−' : '+'}</span></button>
      ${isOpen ? renderLevelDetail(chapters, displayChapterIndex) : ''}`;
  });
  return `<div class="panel" style="margin-top:14px"><div class="section-head"><h2>Levels</h2></div><div class="level-list">${rows.join('')}</div></div>`;
}

/** The practice lesson being played (practiceLessonKey), so finishing it can mark it done. */
let currentPracticeKey: string | null = null;

/** Practice lessons of a chapter (level-test unlock): per wave-sized part of the chapter, its 12
 * lessons, playable any time. Practice records nothing. */
function renderPracticeLessons(ci: number): string {
  const words = app.chapters[ci]?.headwordIds.length ?? 0;
  const parts = Math.max(1, Math.ceil(words / WAVE_WORD_CAP));
  const done = loadPracticeDone();
  return Array.from({ length: parts }, (_, part) => {
    const buttons = Array.from({ length: WAVE_TOTAL_LESSONS }, (_, i) => i + 1)
      .map((l) => {
        const isDone = done.has(practiceLessonKey(ci, part, l));
        return `<button class="lesson-chip${isDone ? ' done' : ''}" data-action="start-practice" data-chapter="${ci}" data-part="${part}" data-lesson="${l}" title="Practice lesson ${l}${l > WAVE_CORE_LESSONS ? ' (review)' : ''}${isDone ? ' -- done' : ''}" aria-label="Practice lesson ${l}${isDone ? ', done' : ''}">${l}</button>`;
      })
      .join('');
    return `<li class="practice-row"><span class="muted">${parts > 1 ? `Wave ${part + 1} practice` : 'Practice'}</span><span class="lesson-chips">${buttons}</span></li>`;
  }).join('');
}

function renderLevelDetail(chapterIndices: number[], displayChapterIndex: number): string {
  const levels = chapterLevels();
  const blocks = chapterIndices.map((ci) => {
    const waves = app.waves.filter((w) => w.chapterIndex === ci).sort((a, b) => a.waveIndex - b.waveIndex);
    const waveLines = waves.map((w) => {
      const reviewLeft = w.status === 'completed' && w.lessonsCompleted < WAVE_TOTAL_LESSONS;
      const status = w.status !== 'completed'
        ? `In progress · Lesson ${currentLessonIndex(w)} of ${WAVE_TOTAL_LESSONS}`
        : reviewLeft
          ? `Next wave open · Lesson ${w.lessonsCompleted + 1} of ${WAVE_TOTAL_LESSONS} (review) left`
          : `Done · ${WAVE_TOTAL_LESSONS} of ${WAVE_TOTAL_LESSONS} lessons`;
      const button = reviewLeft
        ? ` <button class="text-button" data-action="start-wave-lesson" data-wave-id="${escapeHtml(w.waveId)}">Start lesson ${w.lessonsCompleted + 1}</button>`
        : w.status === 'completed' ? ` <button class="text-button" data-action="replay-lesson" data-wave-id="${escapeHtml(w.waveId)}" data-lesson="1">Redo lesson 1</button>` : '';
      return `<li>Wave ${w.waveIndex + 1} <span class="muted">${status}</span>${button}</li>`;
    });
    const note = waves.length > 0 ? '' : ci < displayChapterIndex || chapterDone(ci) ? '<li class="muted">Nothing left to learn here</li>' : ci === displayChapterIndex ? '<li class="muted">Next up</li>' : '<li class="muted">Not started yet</li>';
    const open = app.isChapterOpenForPractice(ci, levels);
    const practice = open ? renderPracticeLessons(ci) : '<li class="muted">Locked -- above your level for now</li>';
    return `<div class="level-chapter${ci === displayChapterIndex ? ' current' : ''}"><strong>Chapter ${ci + 1}</strong>${chapterDone(ci) ? ` <span class="muted">· done</span>` : ''}<ul>${waveLines.join('')}${note}${practice}</ul></div>`;
  });
  return `<div class="level-detail">${blocks.join('')}</div>`;
}

function renderWaveComplete(wave: WaveState): string {
  const article = [...app.articles.values()].find((a) => isArticleUnlocked(a, app.waves) && a.unlockChapterIndex === wave.chapterIndex);
  const next = wave.lessonsCompleted + 1;
  const reviewLeft = next <= WAVE_TOTAL_LESSONS;
  return `<div class="panel"><div class="section-head"><h2>${reviewLeft ? `Chapter ${wave.chapterIndex + 1} · Wave ${wave.waveIndex + 1}` : `Wave complete -- all ${WAVE_TOTAL_LESSONS} lessons done`}</h2>${reviewLeft ? `<span class="pill">Lesson ${next} of ${WAVE_TOTAL_LESSONS}</span>` : icon('check')}</div>
    ${reviewLeft ? `<div class="wave-track">${lessonTrack(wave, next)}</div>
    <p class="muted">Lesson ${WAVE_CORE_LESSONS} done -- the next wave is open. Lessons ${WAVE_CORE_LESSONS + 1} and ${WAVE_TOTAL_LESSONS} review this wave's words (no new words).</p>
    <div class="actions"><button class="button" data-action="start-wave-lesson" data-wave-id="${escapeHtml(wave.waveId)}">${icon('layers')}Start lesson ${next} (review)</button></div>` : ''}
    <p class="muted" style="margin-top:14px">${wave.confirmedHeadwordIds.length} of ${wave.targetNewWordCount} target words reached this wave's confirmation bar. Time Attack is now unlocked -- it's a timed challenge, not a requirement to move on.</p>
    ${article ? `<div class="capture-note" style="margin-top:14px"><blockquote>${icon('book')} "${escapeHtml(article.title)}" is now unlocked.</blockquote><a class="button lime" href="#article/${encodeURIComponent(article.articleId)}" style="margin-top:10px">Read it</a></div>` : ''}
    <div class="actions" style="margin-top:14px"><button class="button" data-action="start-wave-review">Comprehensive wave review</button><button class="button secondary" data-action="start-time-attack">${icon('lightning')}Time Attack</button><button class="button ghost" data-action="next-wave">Start next wave</button></div></div>
    ${renderLessonReplayPicker(wave, Math.min(wave.lessonsCompleted, WAVE_TOTAL_LESSONS))}`;
}

/** "bell, commit, rumor…": the due words by their real spelling (never an internal headword id),
 * at most `max` of them. Words with no known spelling are left out of the preview. */
export function dueWordPreview(headwordIds: readonly string[], spellingOf: (h: string) => string | undefined, max = 5): string {
  const words = headwordIds.map(spellingOf).filter((w): w is string => !!w);
  return words.slice(0, max).join(', ') + (words.length > max ? '…' : '');
}

/** Set when the learner taps "Not now" on the path suggestion (this visit only). */
let pathSuggestionDismissed = false;

/** The level test's suggestion -- never forced -- to start the main path at the learner's level. */
function renderPathSuggestion(): string {
  if (pathSuggestionDismissed) return '';
  const levels = chapterLevels();
  const target = app.suggestedPathStart(levels);
  if (target === null) return '';
  const level = escapeHtml(levels.get(target) ?? app.startTier);
  return `<div class="due-banner" data-testid="path-suggestion">${icon('layers')}<div><strong>Your level test says ${level}</strong><span class="muted">Suggested: start your path at ${level} (chapter ${target + 1}). Levels up to ${level} stay open for practice either way.</span></div><button class="button small" data-action="move-path" data-chapter="${target}">Start at ${level}</button><button class="text-button" data-action="dismiss-path-suggestion">Not now</button></div>`;
}

/** Study's due-review banner (the old separate Review page): FSRS-due cards across everything
 * studied, whatever the wave or chapter. "Review now" runs a session of only those cards. */
function renderDueBanner(): string {
  const due = app.orch.stage11.fsrs.dueCards(app.clock.now());
  if (due.length === 0) return '';
  const preview = dueWordPreview(due.map((c) => c.headwordId), (h) => app.enrichment.get(h)?.spelling ?? app.contentStore.getCard(h)?.word.spelling);
  return `<div class="due-banner" data-testid="due-banner">${icon('repeat')}<div><strong>${due.length} ${due.length === 1 ? 'card' : 'cards'} due</strong>${preview ? `<span class="muted">${escapeHtml(preview)}</span>` : ''}</div><button class="button small" data-action="start-review-lesson">Review now</button></div>`;
}

export function renderStudy(main: HTMLElement): void {
  if (isPrecheckActive()) {
    renderPrecheck(main);
    return;
  }
  if (session) {
    renderActiveSession(main);
    return;
  }

  const wave = app.currentWave;
  // app.currentWave only ever returns an IN-PROGRESS wave, and app.currentChapterIndex's own
  // getter already jumps to the NEXT chapter the instant the current one has no in-progress
  // wave -- so without this check, the moment a wave hits lesson 12 and flips to 'completed',
  // the view would silently skip straight past its own "wave complete" screen (and the article
  // it just unlocked) and jump to "start a wave" for the chapter after it. Showing the most
  // recently completed wave here until the learner explicitly clicks "Start next wave" is what
  // actually makes that screen (and the unlocked-article link on it) reachable at all.
  const lastCompleted = !wave ? app.waves.filter((w) => w.status === 'completed').slice(-1)[0] : undefined;
  const displayChapterIndex = wave ? wave.chapterIndex : lastCompleted ? lastCompleted.chapterIndex : app.currentChapterIndex;
  const chapter = app.chapters[displayChapterIndex];

  if (!chapter) {
    main.innerHTML = `<div class="study-wrap"><h1>All chapters complete</h1><p class="muted">You've worked through every chapter in this pool. Keep your skills sharp in Review and My Lexicon.</p></div>`;
    return;
  }

  main.innerHTML = `<div class="study-wrap">
    <span class="eyebrow muted">YOUR CURRICULUM</span>
    <h1 style="margin-top:10px">${escapeHtml(chapterLevels().get(displayChapterIndex) ?? '')} · Chapter ${displayChapterIndex + 1} of ${app.chapters.length}</h1>
    ${renderPathSuggestion()}
    ${renderDueBanner()}
    ${app.dailyPhrases ? `<div class="actions" style="margin:-4px 0 14px;justify-content:flex-end"><button class="text-button" data-action="practice-phrases">Practice phrases</button></div>` : ''}
    ${wave ? renderWaveIntro(wave) : lastCompleted ? renderWaveComplete(lastCompleted) : `<div class="panel"><p class="muted">Ready to start a new wave in this chapter.</p><div class="form-grid" style="max-width:260px"><label class="field">New words this wave<input id="wave-target" type="number" min="${WAVE_TARGET_MIN}" max="${WAVE_TARGET_MAX}" value="${WAVE_TARGET_DEFAULT}"></label></div><button class="button" data-action="start-wave" style="margin-top:14px">Start wave</button></div>`}
    ${renderLevels(displayChapterIndex)}
  </div>`;
}

/** Wraps the first match of any of `forms` in `text` with <mark> -- same word-boundary,
 * case-insensitive matching discipline the generators use, just for display highlighting
 * instead of blanking. Escapes everything else so no part of the sentence is ever
 * double-escaped or left unescaped. */
function highlightWord(text: string, forms: readonly string[]): string {
  for (const form of forms) {
    const re = new RegExp(`\\b(${form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\b`, 'i');
    const m = re.exec(text);
    if (m) {
      return `${escapeHtml(text.slice(0, m.index))}<mark>${escapeHtml(m[1]!)}</mark>${escapeHtml(text.slice(m.index + m[1]!.length))}`;
    }
  }
  return escapeHtml(text);
}


/** A blank-fill prompt with the collocation around the blank softly highlighted (the blank stays
 * a blank, so nothing is given away). A typed blank with no such collocation gets the answer's
 * first letter as a hint instead, so "He writes ____" is not open to any word. Rendered inside
 * <p class="definition">; the hint closes it and opens its own paragraph. */
function blankPromptHtml(q: GeneratedQuestion, card: Card, answered: boolean): string {
  if (!/_{2,}/.test(q.prompt)) return escapeHtml(q.prompt);
  const forms = [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];
  const collocations = (app.enrichment.get(q.headwordId)?.coreSenses ?? []).flatMap((s) => s.naturalCollocations.map((c) => c.phrase));
  const c = findBlankCollocation(q.prompt, collocations, forms);
  if (c) return `${escapeHtml(q.prompt.slice(0, c.start))}<span class="colloc-mark" title="Collocation">${escapeHtml(q.prompt.slice(c.start, c.end))}</span>${escapeHtml(q.prompt.slice(c.end))}`;
  const first = q.correctAnswer.trim().charAt(0);
  // Typed prompts that already carry their own letter hint ("힌트: s_____") need no second one.
  if (answered || !q.answerMode.startsWith('typed') || !first || /힌트|hint/i.test(q.prompt)) return escapeHtml(q.prompt);
  return `${escapeHtml(q.prompt)}</p><p class="muted blank-hint" style="margin-top:4px;font-size:14px">Hint: starts with <strong>${escapeHtml(first)}</strong>`;
}

/** Like highlightWord, plus a soft highlight on a collocation of the word when the sentence holds
 * one. Only for screens where the answer is already known (teach, recap, feedback) -- never in
 * a question, so it can't give an answer away. */
function highlightWithCollocation(text: string, forms: readonly string[], collocations: readonly string[]): string {
  const c = findCollocation(text, collocations, forms);
  if (!c) return highlightWord(text, forms);
  return `${highlightWord(text.slice(0, c.start), [])}<span class="colloc-mark" title="Collocation">${highlightWord(text.slice(c.start, c.end), forms)}</span>${highlightWord(text.slice(c.end), [])}`;
}

/** The word's senses in display order (easier first; the data's order is not changed). */
function displaySenses(headwordId: string): EnrichedSense[] {
  return sensesInDisplayOrder(app.enrichment.get(headwordId)?.coreSenses ?? []);
}

/** A word with several meanings: every other meaning, each with its tone colour, under the one
 * being taught -- so the learner sees the whole word, not just this sense. */
function renderOtherSenses(headwordId: string, currentSenseId: string): string {
  const others = displaySenses(headwordId).filter((s) => s.senseId !== currentSenseId);
  if (others.length === 0) return '';
  return `<div class="other-senses" data-testid="other-senses">
    <span class="mini-label">ALSO MEANS (${others.length})</span>
    ${others.map((s) => {
      const tone = displayTone(s);
      return `<div class="other-sense${toneBarClass(s)}">${s.pos ? `<span class="muted other-sense-pos">${escapeHtml(s.pos)}</span> ` : ''}${escapeHtml(s.coreGlossShort)}${tone ? ` <span class="tone-badge tone-${tone}">${NUANCE_TONE_LABELS[tone]}</span>` : ''}</div>`;
    }).join('')}
  </div>`;
}

function renderWordIntro(pending: NonNullable<LessonSession['pendingIntro']>): string {
  const { card, sense, stage } = pending;
  const spelling = card.word.spelling;
  const forms = [spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];
  if (stage === 'ask') {
    const example = sense.contextExamples[0];
    return `<div class="study-wrap">
      <div class="study-meta"><span>New word</span><button class="text-button" data-action="end-session">End session</button></div>
      <section class="study-card">
        <span class="eyebrow muted">${escapeHtml(spelling)}</span>
        <div class="actions" style="margin:10px 0 18px"><button class="icon-button" data-action="speak" data-text="${escapeHtml(spelling)}" aria-label="Play pronunciation">${icon('sound')}</button></div>
        ${example ? `<blockquote class="example" style="font-size:17px">${highlightWord(example.text, forms)}</blockquote>` : ''}
        ${pending.fromPrecheck ? '' : '<p class="muted" style="margin-top:14px">Do you know this word?</p>'}
      </section>
      ${pending.fromPrecheck
        ? '<div class="actions" style="margin-top:18px;justify-content:flex-end"><button class="button" data-action="intro-teach">Continue</button></div>'
        : `<div class="actions" style="margin-top:18px;justify-content:space-between">
        <button class="button secondary" data-action="intro-know">I know this word</button>
        <button class="button" data-action="intro-teach">Teach me</button>
      </div>`}
    </div>`;
  }
  if (stage === 'recap') {
    const example = sense.contextExamples[0];
    return `<div class="study-wrap">
      <div class="study-meta"><span>New word</span><button class="text-button" data-action="end-session">End session</button></div>
      <section class="study-card">
        <span class="eyebrow muted">${escapeHtml(spelling)}</span>
        <div class="actions" style="margin:10px 0 18px"><button class="icon-button" data-action="speak" data-text="${escapeHtml(spelling)}" aria-label="Play pronunciation">${icon('sound')}</button></div>
        ${example ? `<blockquote class="example" style="font-size:17px">${highlightWithCollocation(example.text, forms, sense.naturalCollocations.map((c) => c.phrase))}</blockquote>` : ''}
      </section>
      <div class="actions" style="margin-top:18px;justify-content:flex-end"><button class="button" data-action="intro-recap-continue">Continue</button></div>
    </div>`;
  }
  const senses = displaySenses(pending.headwordId);
  const others = senses.filter((s) => s.senseId !== sense.senseId);
  const hasDeep = hasDeepCard(sense, others.length);
  const pager = hasDeep ? `<span class="card-pager" aria-label="Page ${stage === 'deep' ? 2 : 1} of 2">${stage === 'deep' ? '2' : '1'}/2</span>` : '';
  const meaningBadge = senses.length > 1 ? `<span class="pill meaning-badge" title="This word has ${senses.length} meanings">Meaning ${senses.findIndex((s) => s.senseId === sense.senseId) + 1}/${senses.length}</span>` : '';
  const head = `<div class="word-card-head"><span class="word-card-headword">${escapeHtml(spelling)}</span>${sense.pos ? `<span class="muted word-card-pos">${escapeHtml(sense.pos)}</span>` : ''}${toneBadge(sense)}${meaningBadge}</div>`;
  if (stage === 'deep') {
    const collocations = sense.naturalCollocations.slice(0, 3);
    return `<div class="study-wrap">
    <div class="study-meta"><span>New word · Nuance &amp; more</span>${pager}<button class="text-button" data-action="end-session">End session</button></div>
    <section class="study-card word-card${toneBarClass(sense)}" data-testid="word-card-deep">
      ${head}
      ${intensityAndCompare(sense)}
      ${sense.nuance ? `<div class="nuance" style="margin-top:14px"><span class="mini-label">NUANCE</span><p>${escapeHtml(sense.nuance)}</p></div>` : ''}
      ${sense.tone ? `<div class="nuance" style="margin-top:14px"><span class="mini-label">TONE</span><p>${escapeHtml(sense.tone)}</p></div>` : ''}
      ${registerPills(sense)}
      ${collocations.length > 0 ? `<div class="nuance" style="margin-top:14px"><span class="mini-label">COLLOCATIONS</span><p>${collocations.map((c) => `<span class="colloc-mark">${escapeHtml(c.phrase)}</span>`).join(' · ')}</p></div>` : ''}
      ${renderOtherSenses(pending.headwordId, sense.senseId)}
    </section>
    <div class="actions" style="margin-top:18px;justify-content:space-between"><button class="text-button" data-action="intro-prev-card">← Back</button><button class="button" data-action="intro-continue">Continue</button></div>
  </div>`;
  }
  const example = sense.contextExamples[0];
  return `<div class="study-wrap">
    <div class="study-meta"><span>New word</span>${pager}<button class="text-button" data-action="end-session">End session</button></div>
    <section class="study-card word-card word-card-core${toneBarClass(sense)}" data-testid="word-card-core">
      ${head}
      <p class="word-card-gloss">${escapeHtml(sense.coreGlossShort)}</p>
      ${example ? `<blockquote class="example word-card-example">${highlightWithCollocation(example.text, forms, sense.naturalCollocations.map((c) => c.phrase))}</blockquote>` : ''}
    </section>
    <div class="actions" style="margin-top:18px;justify-content:flex-end">${hasDeep
      ? '<button class="button" data-action="intro-next-card">Nuance &amp; compare →</button>'
      : '<button class="button" data-action="intro-continue">Continue</button>'}</div>
  </div>`;
}

function renderActiveSession(main: HTMLElement): void {
  if (!session) return;
  if (session.pendingIntro) {
    main.innerHTML = renderWordIntro(session.pendingIntro);
    return;
  }
  if (session.index >= session.plan.items.length) {
    const total = session.plan.items.length;
    const passed = session.lessonPassed ?? true;
    main.innerHTML = session.practice
      ? `<div class="study-wrap result"><span class="eyebrow muted">PRACTICE DONE</span><div class="result-big">${session.correctCount}/${total}</div><h1>${passed ? 'Practice lesson done.' : 'Good practice.'}</h1><p class="muted">${passed ? 'It is now marked done in Levels. ' : 'Under half right this time, so it is not marked done yet -- try it again whenever you like. '}Practice is just for you: your path, reviews and Word Dex are unchanged.</p><div class="actions" style="justify-content:center;margin-top:20px"><button class="button" data-action="end-session">Back to Study</button></div></div>`
      : total === 0
      ? `<div class="study-wrap result"><span class="eyebrow muted">LESSON COMPLETE</span><div class="result-big">${icon('check')}</div><h1>You already knew this lesson's words.</h1><p class="muted">The pre-check took every new word out of this lesson, so it counts as done. Mastered words are in your Word Dex.</p><div class="actions" style="justify-content:center;margin-top:20px"><button class="button" data-action="end-session">Back to Study</button></div></div>`
      : passed
      ? `<div class="study-wrap result"><span class="eyebrow muted">LESSON COMPLETE</span><div class="result-big">${session.correctCount}/${total}</div><h1>Nicely done.</h1><p class="muted">Your progress is saved. Confirmed words stay confirmed; unconfirmed words simply continue next time -- a lesson ending never marks a word mastered on its own.</p><div class="actions" style="justify-content:center;margin-top:20px"><button class="button" data-action="end-session">Back to Study</button></div><div style="margin-top:24px;text-align:left">${renderPhraseOfDayCard()}</div></div>`
      : `<div class="study-wrap result"><span class="eyebrow muted">LESSON NOT PASSED</span><div class="result-big">${session.correctCount}/${total}</div><h1>Let's try this one again.</h1><p class="muted">You got under half right this time. Nothing you got right is lost -- it just needs one more pass before this lesson moves the wave forward. Start the lesson again whenever you're ready.</p><div class="actions" style="justify-content:center;margin-top:20px"><button class="button" data-action="end-session">Back to Study</button></div><div style="margin-top:24px;text-align:left">${renderPhraseOfDayCard()}</div></div>`;
    return;
  }
  const q = session.question;
  const card = session.card;
  if (!q || !card) {
    main.innerHTML = `<div class="study-wrap"><p class="muted">Preparing your next question…</p></div>`;
    return;
  }
  const graded = session.graded;
  const slotLabel: Record<string, string> = {
    context_intro: 'New word -- warmup',
    conditional_production: 'Your turn to produce it',
  };
  const reviewSourceLabel: Record<string, string> = {
    today: 'Check -- learned today',
    recent_lesson: 'Review -- just learned',
    earlier_lesson: 'Review -- earlier lesson',
    weak_earlier: 'Review -- weak spot',
    long_term_or_wrong: 'Review -- long-term',
  };
  const deepeningSubTypeLabel: Record<string, string> = {
    nuance: 'Nuance & usage',
    novel_sentence: 'Apply it in a new sentence',
    synonym_discrimination: 'Synonym check',
    // Only used when the real discrimination content exists for this word -- see the
    // questionType-based override just below for the recall-only fallback case.
    collocation_discrimination: 'Collocation -- which is right?',
  };
  const currentSlot = session.slotPlan?.slots[session.index];
  const slotRole = currentSlot?.role;
  const collocationHeading =
    (q.questionType as string) === 'preposition_blank'
      ? 'Collocation -- preposition check'
      : (q.questionType as string) === 'error_fix_choice'
        ? 'Collocation -- spot the natural one'
        : (q.questionType as string) !== 'collocation_discrimination'
          ? 'Collocation -- fill it in' // recall, never mislabeled as a discrimination
          : deepeningSubTypeLabel.collocation_discrimination;
  const slotHeading =
    currentSlot?.requiresCollocation
      ? collocationHeading
      : slotRole === 'cumulative_review'
      ? currentSlot?.reviewSource
        ? `${reviewSourceLabel[currentSlot.reviewSource]}${currentSlot.fromLesson ? ` (lesson ${currentSlot.fromLesson} word)` : ''}`
        : 'Review'
      : slotRole === 'context_intro'
        ? session.introKnownAlready.has(currentSlot?.headwordId ?? '')
          ? 'Already known -- nuance & usage' // "이미 아는 단어라면 바로 심화 문제 진입"
          : slotLabel.context_intro
        : slotRole === 'deepening_discrimination'
          ? currentSlot?.deepeningSubType === 'collocation_discrimination'
            ? collocationHeading
            : currentSlot?.deepeningSubType
              ? deepeningSubTypeLabel[currentSlot.deepeningSubType]
              : 'Nuance & usage' // universal fallback fired (no sub-type-specific content at all)
          : slotRole
            ? slotLabel[slotRole]
            : undefined;
  main.innerHTML = `<div class="study-wrap">
    <div class="study-meta"><span>${session.path === 'review' ? 'Review' : session.kind === 'wave_comprehensive_review' ? 'Wave review' : session.kind === 'chapter_cumulative_review' ? 'Chapter review' : slotHeading ? `${session.practice ? 'Practice · ' : ''}Lesson ${session.slotPlan?.lessonIndex} -- ${slotHeading}` : session.practice ? 'Practice' : 'Lesson'}${session.retryStartIndex !== null && session.index >= session.retryStartIndex ? ' · Second try' : ''}</span><button class="text-button" data-action="end-session">End session</button></div>
    <progress value="${session.index}" max="${session.plan.items.length}"></progress>
    <div class="study-meta"><span>${session.index + 1} of ${session.plan.items.length}</span><span class="pill">${escapeHtml(q.questionType)}</span></div>
    <section class="study-card">
      ${!graded && (q.answerMode.startsWith('typed') || answerIsTarget(q, targetForms(card))) ? '' : `<span class="eyebrow muted">${escapeHtml(card.word.spelling)}</span>`}
      <p class="definition" style="margin-top:14px">${q.answerMode === 'reassembly' ? escapeHtml('다음 단어들을 올바른 순서로 입력해 문장을 완성하세요.') : blankPromptHtml(q, card, graded !== null)}</p>
      ${renderQuestionBody(q, graded)}
    </section>
    ${graded ? renderFeedback(graded) : `<div class="actions" style="margin-top:18px"><button class="text-button" data-action="skip-question">Skip -- don't show me the answer</button></div>`}
    ${graded ? `<div class="actions" style="margin-top:18px;justify-content:flex-end"><button class="button" data-action="next-question">Next</button></div>` : ''}
  </div>`;
}

function markIntroShown(headwordId: string): void {
  session?.introShown.add(headwordId);
  if (session?.practice) return;
  app.taughtHeadwordIds.add(headwordId);
  const wave = app.currentWave;
  if (wave?.candidateHeadwordIds.includes(headwordId)) app.updateWave(curriculum.recordIntroduced(wave, [headwordId]));
  app.persist().catch(() => undefined);
}

/** Dismisses the current word-intro (either path) and loads this slot's real question --
 * reuses loadCurrentQuestion() rather than duplicating question-resolution logic, now that the
 * word is marked introduced and (if applicable) introKnownAlready routes it to deepening
 * content instead of the warmup (see pickPostIntroQuestion). */
function dismissIntro(markKnownAlready: boolean): void {
  if (!session?.pendingIntro) return;
  const { headwordId } = session.pendingIntro;
  markIntroShown(headwordId);
  if (markKnownAlready) session.introKnownAlready.add(headwordId);
  session.pendingIntro = null;
  loadCurrentQuestion();
  render();
}

/** The "don't know" path's final step, reached from the recap re-show of the sentence (see
 * renderWordIntro's 'recap' stage): advances straight to the NEXT slot with no question ever
 * asked for this one -- pickPostIntroQuestion only produces a question when the word was marked
 * already-known, so testing a brand-new word's recall seconds after first seeing it never
 * happens here; real testing happens on a later lesson's deepening slots instead. Marks this
 * index as a pure recap so finalizeLessonCompletion's accuracy excludes it from both sides of
 * the ratio -- a never-tested exposure can't drag the score down. */
function dismissIntroWithoutQuiz(): void {
  if (!session?.pendingIntro) return;
  const { headwordId, thenAsk } = session.pendingIntro;
  markIntroShown(headwordId);
  if (thenAsk) {
    // Late intro in front of a review/deepening slot: that slot still owes its own question.
    session.pendingIntro = null;
    loadCurrentQuestion();
    render();
    return;
  }
  session.recapOnlyIndices.add(session.index);
  session.pendingIntro = null;
  nextQuestion();
}

export async function onStudyAction(action: string, target: HTMLElement): Promise<void> {
  if (onPrecheckAction(action, target)) return;
  if (action === 'intro-know') {
    dismissIntro(true);
  } else if (action === 'intro-teach') {
    if (session?.pendingIntro) session.pendingIntro = { ...session.pendingIntro, stage: 'reveal' };
    render();
  } else if (action === 'intro-next-card') {
    if (session?.pendingIntro) session.pendingIntro = { ...session.pendingIntro, stage: 'deep' };
    render();
  } else if (action === 'intro-prev-card') {
    if (session?.pendingIntro) session.pendingIntro = { ...session.pendingIntro, stage: 'reveal' };
    render();
  } else if (action === 'intro-continue') {
    if (session?.pendingIntro) session.pendingIntro = { ...session.pendingIntro, stage: 'recap' };
    render();
  } else if (action === 'intro-recap-continue') {
    dismissIntroWithoutQuiz();
  } else if (action === 'start-wave') {
    const input = document.querySelector<HTMLInputElement>('#wave-target');
    const target10 = Math.max(WAVE_TARGET_MIN, Math.min(WAVE_TARGET_MAX, Number(input?.value) || WAVE_TARGET_DEFAULT));
    app.ensureWaveStarted(target10);
    await app.persist();
    render();
  } else if (action === 'start-lesson') {
    startLesson('normal');
  } else if (action === 'start-wave-lesson') {
    const wave = app.waves.find((w) => w.waveId === target.dataset.waveId);
    if (wave) startWaveReviewLesson(wave);
  } else if (action === 'start-wave-review') {
    startLesson('wave_comprehensive_review');
  } else if (action === 'start-time-attack') {
    toast('Time Attack is unlocked -- a scored timed round is coming to this screen soon. It never gates your progress.');
  } else if (action === 'next-wave') {
    const wave = app.currentWave;
    if (wave) app.waves = app.waves.map((w) => (w.waveId === wave.waveId ? { ...w, status: 'completed' as const } : w));
    const started = app.ensureWaveStarted(WAVE_TARGET_DEFAULT);
    // "다음 웨이브로 안 넘어가는건 파일럿이어서 그런가?": ensureWaveStarted returns null when every
    // chapter's words are already fully assigned -- previously this just silently re-rendered
    // the SAME completed-wave screen with no explanation, which looked exactly like a broken
    // button. Now it says plainly why, instead of looking stuck.
    if (!started) toast("You've worked through every chapter in this pool -- there's no next wave to start yet.");
    await app.persist();
    render();
  } else if (action === 'practice-phrases') {
    if (!openPhrasePractice()) toast('Meet a phrase on Home first -- then you can practise it here.');
    navigateTo('dex');
  } else if (action === 'start-practice') {
    await startPracticeLesson(Number(target.dataset.chapter), Number(target.dataset.part), Number(target.dataset.lesson));
  } else if (action === 'move-path') {
    const moved = await app.movePathStart(Number(target.dataset.chapter));
    if (!moved) toast('Finish or reset the wave in progress first -- your progress there is kept.');
    render();
  } else if (action === 'dismiss-path-suggestion') {
    pathSuggestionDismissed = true;
    render();
  } else if (action === 'open-level' || action === 'close-level') {
    openLevel = action === 'open-level' ? (target.dataset.level ?? null) : null;
    render();
  } else if (action === 'replay-lesson') {
    const waveId = target.dataset.waveId;
    const lessonNum = Number(target.dataset.lesson);
    const wave = app.waves.find((w) => w.waveId === waveId);
    if (wave && Number.isFinite(lessonNum)) startLessonReplay(wave, lessonNum);
  } else if (action === 'reset-wave-confirm') {
    openDialog(`<div class="dialog-head"><h2>Reset this wave?</h2>${closeButton()}</div><p>This deletes all progress in the CURRENT wave (lessons completed, words confirmed) so you can start it over from scratch. Words you've already studied keep their own real review history elsewhere -- only this wave's own progress is cleared. This can't be undone.</p><div class="actions"><button class="button" data-action="reset-wave">Reset wave</button><button class="button secondary" data-action="close">Cancel</button></div>`);
  } else if (action === 'reset-wave') {
    closeDialog();
    if (app.resetCurrentWave()) {
      await app.persist();
      toast('Wave reset -- start a fresh one whenever you\'re ready.');
    }
    render();
  } else if (action === 'mcq-option') {
    submitMcq(target.dataset.label ?? '');
  } else if (action === 'typed-submit') {
    const input = document.querySelector<HTMLInputElement>('#typed-answer');
    submitTyped(input?.value ?? '');
  } else if (action === 'self-rate') {
    submitSelfRating(Number(target.dataset.rating) as 1 | 2 | 3 | 4);
  } else if (action === 'reassembly-pick' && session) {
    const idx = Number(target.dataset.index);
    const [word] = session.reassemblyPool.splice(idx, 1);
    if (word !== undefined) session.reassemblyChosen.push(word);
    render();
  } else if (action === 'reassembly-clear' && session && session.question) {
    session.reassemblyPool = [...session.reassemblyPool, ...session.reassemblyChosen];
    session.reassemblyChosen = [];
    render();
  } else if (action === 'reassembly-submit' && session) {
    submitTyped(session.reassemblyChosen.join(' '));
  } else if (action === 'next-question') {
    nextQuestion();
  } else if (action === 'end-session') {
    endSession();
  } else if (action === 'speak') {
    speakText(target.dataset.text ?? '');
  } else if (action === 'skip-question') {
    submitSkip();
  }
}

let voicesReadyListenerAttached = false;

/** Fixes a Stage13 regression: the original web/dist app's speak() had an onerror handler and
 * picked an en-US voice explicitly; this was dropped when Study's speak action was rewritten
 * for Stage13, so playback failures were silent (real-usage feedback: "TTS 재생 오류"). Also
 * handles the common browser quirk where getVoices() returns [] on the very first call (voices
 * load asynchronously) by listening once for 'voiceschanged' so at least the NEXT utterance can
 * pick a voice, rather than silently settling for whatever default the browser happens to use. */
export function speakText(text: string): void {
  if (!('speechSynthesis' in window)) {
    toast('This device does not support text-to-speech.');
    return;
  }
  if (!text.trim()) return;
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-US';
  const voice = speechSynthesis.getVoices().find((v) => v.lang === 'en-US');
  if (voice) utterance.voice = voice;
  else if (!voicesReadyListenerAttached) {
    voicesReadyListenerAttached = true;
    speechSynthesis.addEventListener('voiceschanged', () => undefined, { once: true });
  }
  utterance.onerror = () => toast('Speech could not play. Check the voices installed on this device.');
  speechSynthesis.speak(utterance);
}

export function dueReviewCount(): number {
  return app.orch?.stage11.fsrs.dueCards(app.clock.now()).length ?? 0;
}
