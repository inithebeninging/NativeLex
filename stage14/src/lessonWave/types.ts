/** Stage 14: types for the 12-lesson curriculum wave. Deliberately reuses Stage12's WaveState as
 * the source of truth for WORD assignment (candidate/introduced/confirmed pools) and for the
 * lesson index itself (wave.lessonsCompleted) -- this module only adds the within-lesson slot
 * composition on top, as a sibling concept, never a replacement of Stage12's own fields.
 * Stage10/11/12 source files are not modified anywhere in this feature. There is deliberately no
 * calendar-day lock here -- "lesson" is a pure sequence position (1st, 2nd, ... lesson of the
 * wave), never a calendar day: a wave's lesson index advances purely from wave.lessonsCompleted,
 * and any number of lessons can be completed in one sitting.
 */
export type WaveLessonPhase = 'new_and_cumulative' | 'review_only';

/** The 4 roles a lesson slot can play. A new_and_cumulative lesson's context_intro slots come
 * first (2 per lesson, except the wave's 1st lesson which gets 4 -- see
 * lessonPacing.slotRolesForLesson), then 4 deepening_discrimination, 3 cumulative_review, and 1
 * conditional_production -- context_intro is an independent step added on top of that fixed 8,
 * not carved out of a fixed total, so the 1st lesson is 12 slots while later new_and_cumulative
 * lessons are 10. A lesson becomes review_only exactly when the wave has no unintroduced
 * candidate word left (not at a fixed lesson number -- see lessonPacing.lessonPhase): all
 * remaining slots are cumulative_review and the last slot stays conditional_production. */
export type SlotRole = 'context_intro' | 'deepening_discrimination' | 'cumulative_review' | 'conditional_production';

/** The 3 real, distinct sources a `cumulative_review` slot's word can come from -- previously
 * merged into one undifferentiated pool. 'recent_lesson': introduced in the immediately
 * preceding lesson. 'weak_earlier': unresolved/ungraduated from any earlier wave/range.
 * 'long_term_or_wrong': FSRS-overdue or recently answered wrong. */
export type ReviewSource = 'recent_lesson' | 'weak_earlier' | 'long_term_or_wrong' | 'today' | 'earlier_lesson';

/** The 12-slot lesson layout ("12문제 구성"). Every wave lesson has 12 slots:
 *  - lesson 1: its 4 new words (intro) + 2 questions on each of them
 *  - lessons 2-10: 2 new words (intro) + 2 questions on each + 6 questions on earlier lessons'
 *    words: lesson 2 -> lesson 1 x6; lesson 3 -> lesson 2 x2, lesson 1 x4; lesson N>=4 ->
 *    lesson N-1 x2, lesson N-2 x2, lessons 1..N-3 x2 (a group with no lesson hands its share to
 *    the oldest group that exists)
 *  - review lessons 11-12: 2 questions each on the words of lessons 8, 9, 10 (the last three
 *    lessons that introduced words), then 6 on words drawn at random from the whole wave
 * One collocation question is still pinned in every lesson (collocationGuarantee.ts). */
export const LESSON_LAYOUT = {
  slotsPerLesson: 12,
  questionsPerNewWord: 2,
  /** Earlier-lesson questions in lessons 2-10: [previous lesson, the one before, all older]. */
  earlierLessonShares: [2, 2, 2] as const,
  /** Review lessons: questions for each of the last three word lessons, then random ones. */
  reviewPerRecentLesson: 2,
  reviewRecentLessons: 3,
  reviewRandomQuestions: 6,
  /** Questions per word per lesson (introductions do not count). */
  maxQuestionsPerWord: 2,
} as const;

/** The 4 real, distinct sub-types a `deepening_discrimination` slot's question can be --
 * previously one undifferentiated rotation. 'nuance': register/impression fit.
 * 'novel_sentence': apply the word to a sentence NOT already shown this word's intro.
 * 'synonym_discrimination': blank-fill between the word and a near-synonym/confusable.
 * 'collocation_discrimination': choose the correct vs. an authored-wrong collocation partner. */
export type DeepeningSubType = 'nuance' | 'novel_sentence' | 'synonym_discrimination' | 'collocation_discrimination';

export const WAVE_TOTAL_LESSONS = 12;
/** Structure: a chapter is made of waves (as many as its word pool needs -- a bigger chapter simply
 * gets more waves), and a wave is WAVE_TOTAL_LESSONS (12) lessons. Lessons 1..WAVE_CORE_LESSONS
 * (10) introduce the wave's words; finishing lesson 10 completes the wave for progress, so the
 * next wave opens. Lessons 11 and 12 stay in the same wave as review-only lessons (never a new
 * word -- see lessonPacing.lessonPhaseFor). */
export const WAVE_CORE_LESSONS = 10;
/** The standard lesson length (every lesson after the wave's 1st). The 1st lesson is longer (see
 * lessonPacing.slotRolesForLesson) since it introduces 4 new words instead of 2, added on top of
 * this same fixed 8-slot core. */
export const LESSON_SLOT_COUNT = 12;

export interface SlotAssignment {
  role: SlotRole;
  headwordId: string;
  /** Only set when role === 'cumulative_review' -- which of the 3 real sources this slot's word
   * came from. */
  reviewSource?: ReviewSource;
  /** The wave lesson that introduced this slot's word (for the label, e.g. "lesson 2 word");
   * unset for this lesson's new words and words from outside the wave. */
  fromLesson?: number;
  /** Only set when role === 'deepening_discrimination' -- which of the 4 real sub-types this
   * slot should ask. */
  deepeningSubType?: DeepeningSubType;
  /** Set on the one slot per lesson that must ask a collocation question (see
   * collocationGuarantee.ts); its word is known to be able to produce one. */
  requiresCollocation?: boolean;
  /** true if this slot's role could not be filled with its ideal pool and fell back to a safe
   * substitute (e.g. no word had enrichment data for deepening, or -- for conditional_production --
   * no word existed in the wave at all) -- surfaced so callers/tests can see degradation rather
   * than it being silent. */
  isFallback: boolean;
}

export interface LessonSlotPlan {
  waveId: string;
  lessonIndex: number; // 1-12, pure sequence position within the wave -- never a calendar day
  phase: WaveLessonPhase;
  slots: SlotAssignment[]; // LESSON_SLOT_COUNT (see LESSON_LAYOUT): introductions first, then the questions
}
