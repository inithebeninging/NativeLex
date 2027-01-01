/** Stage 14: the 12-lesson wave calendar. Pure functions only -- no Date.now()/fs. "Lesson" here
 * is a pure sequence position (1st, 2nd, ... lesson of the wave), never a calendar day -- a
 * wave's lesson index advances purely from wave.lessonsCompleted (Stage12 WaveState, read-only,
 * never mutated here), and any number of lessons can be completed in one sitting.
 */
import type { WaveState } from '../../../stage12/src/types.js';
import { WAVE_CORE_LESSONS, WAVE_TOTAL_LESSONS, type SlotRole, type WaveLessonPhase } from './types.js';

/** The index (1-indexed) of the wave's lesson about to be played, derived SOLELY from how many
 * of this wave's lessons have actually been completed -- never from elapsed calendar time. A
 * wave that has completed all 12 lessons has no "next lesson" (isWaveLessonsComplete is true
 * instead). */
export function currentLessonIndex(wave: WaveState): number {
  return Math.min(wave.lessonsCompleted + 1, WAVE_TOTAL_LESSONS);
}

export function isWaveLessonsComplete(wave: WaveState): boolean {
  return wave.lessonsCompleted >= WAVE_TOTAL_LESSONS;
}

/** "도입 단어는 일차가 아니라 레슨에 따라 도입, 단어 풀이 소진될 때까지 도입을 계속": whether this
 * lesson should introduce new words is decided by the wave's actual candidate pool, never by a
 * fixed lesson number -- a wave keeps introducing words every lesson for as long as any
 * candidate remains unintroduced, and only becomes review_only once the pool is genuinely
 * exhausted (which, under the default pacing, happens to land around lesson 10 for a 22-word
 * wave, but shifts naturally for a smaller/larger custom wave target). */
export function hasUnintroducedWords(wave: WaveState): boolean {
  return wave.candidateHeadwordIds.some((h) => !wave.introducedHeadwordIds.includes(h));
}

export function lessonPhase(wave: WaveState): WaveLessonPhase {
  return hasUnintroducedWords(wave) ? 'new_and_cumulative' : 'review_only';
}

/** The phase of a given lesson of the wave: lessons after WAVE_CORE_LESSONS (11 and 12) are always
 * review-only, whatever is left in the pool; earlier lessons follow lessonPhase. */
export function lessonPhaseFor(wave: WaveState, lessonIndex: number): WaveLessonPhase {
  return lessonIndex > WAVE_CORE_LESSONS ? 'review_only' : lessonPhase(wave);
}

/** 단어 도입(context_intro)은 독립된 학습 과정이다: 나머지 8개 슬롯(심화 4 + 복습 3 + 산출 1)의
 * 예산을 깎아 끼워 넣지 않고, 그 레슨에 필요한 만큼 추가로 얹는다. 웨이브의 첫 레슨은 4개, 이후
 * new_and_cumulative 레슨은 2개씩 -- 단어 풀이 소진되어 review_only가 될 때까지 계속된다. */
const FIRST_LESSON_NEW_WORD_COUNT = 4;
const STANDARD_NEW_WORD_COUNT = 2;

/** Predicts how many lessons it would take, under the default pacing above, to introduce
 * `poolSize` candidate words -- a forward-looking UI hint only (e.g. marking a FUTURE lesson dot
 * as "(review)" in a progress dial before it has actually been played). The wave's real,
 * authoritative phase decision for any lesson that has actually started is always lessonPhase
 * (pool-state-driven), never this prediction -- this just lets the UI show a reasonable guess
 * for lessons that haven't happened yet. */
export function predictedLastNewWordLesson(poolSize: number): number {
  if (poolSize <= FIRST_LESSON_NEW_WORD_COUNT) return 1;
  return 1 + Math.ceil((poolSize - FIRST_LESSON_NEW_WORD_COUNT) / STANDARD_NEW_WORD_COUNT);
}

/** How many new words lessons 1..`lessons` can introduce under the pacing above (4 in lesson 1,
 * then 2 per lesson): 22 for the 10 word-introducing lessons of a wave. A wave must never claim
 * more candidate words than this, or the extra ones would never be taught (lessons 11-12 are
 * review-only). */
export function newWordCapacity(lessons: number = WAVE_CORE_LESSONS): number {
  if (lessons <= 0) return 0;
  return FIRST_LESSON_NEW_WORD_COUNT + STANDARD_NEW_WORD_COUNT * (lessons - 1);
}

/** The role template for a lesson, given its sequence position and the real phase already
 * decided for it (see lessonPhase -- pool-exhaustion-driven, not lesson-number-driven).
 * new_and_cumulative lessons introduce new words (context_intro, independent of the other slots
 * -- see comment above), deepen recently-introduced ones (4 deepening_discrimination slots),
 * review (3 cumulative_review slots), and a single conditional_production slot. review_only
 * lessons never introduce a new word -- all remaining slots are cumulative review, with the
 * same single production slot last. */
export function slotRolesForLesson(lessonIndex: number, phase: WaveLessonPhase): SlotRole[] {
  if (phase === 'review_only') {
    return [...Array(9).fill('cumulative_review' as SlotRole), 'conditional_production'];
  }
  const newWordCount = lessonIndex === 1 ? FIRST_LESSON_NEW_WORD_COUNT : STANDARD_NEW_WORD_COUNT;
  return [
    ...Array(newWordCount).fill('context_intro' as SlotRole),
    'deepening_discrimination', 'deepening_discrimination', 'deepening_discrimination', 'deepening_discrimination',
    'cumulative_review', 'cumulative_review', 'cumulative_review',
    'conditional_production',
  ];
}
