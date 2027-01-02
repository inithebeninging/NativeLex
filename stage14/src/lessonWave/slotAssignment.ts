/** Stage 14: fills a wave lesson's 12 slots with real headwordIds, following LESSON_LAYOUT
 * (types.ts): which words a lesson asks about is decided by the lesson that introduced them.
 * Pure function -- every pool it draws from (new candidates, review-priority order, readiness,
 * enrichment availability) is computed by the caller from the real Stage11/12 engines and the
 * real Stage14 enrichment map; this module only decides WHICH pool each role draws from and what
 * happens when a pool runs short, it never invents a word or a readiness value.
 *
 * "아는 단어 심화 진입" (deepening entry for already-known words): deepening_discrimination slots
 * draw from words already INTRODUCED this wave (not brand new), and prefer ones with Stage14
 * enrichment data (real nuance/register/collocation content) over plain review of the same word --
 * this is the slot that actually delivers nuance/tone/register/collocation exposure, not a second
 * basic recognition question.
 */
import type { WaveState } from '../../../stage12/src/types.js';
import { lessonPhaseFor } from './lessonPacing.js';
import { wordsByLesson } from './waveLessonWords.js';
import { LESSON_LAYOUT, LESSON_SLOT_COUNT, type DeepeningSubType, type LessonSlotPlan, type ReviewSource, type SlotAssignment, type SlotRole } from './types.js';

/** Fixed index -> sub-type mapping for the 4 deepening_discrimination slots -- there are always
 * exactly 4 per new_and_cumulative lesson (see lessonPacing.slotRolesForLesson), so no
 * distribution logic is needed the way the 3-way review split has. */
const DEEPENING_SUB_TYPES: readonly DeepeningSubType[] = ['nuance', 'novel_sentence', 'synonym_discrimination', 'collocation_discrimination'];

export interface SlotAssignmentInputs {
  wave: WaveState;
  lessonIndex: number; // 1-12, pure sequence position within the wave -- never a calendar day
  /** Not-yet-introduced candidates for THIS wave, already filtered for generable content by the
   * caller (mirrors Stage13 study.ts's existing canGenerateAnyQuestion pre-filter) -- order is
   * the caller's intake order, used as-is. */
  newCandidatePool: string[];
  /** Introduced-but-not-brand-new words this wave is eligible for deepening, in the caller's
   * preferred order (e.g. least-recently-deepened first). */
  introducedPool: string[];
  /** Words introduced in the immediately preceding lesson only -- feeds cumulative_review's
   * 'recent_lesson' source. */
  reviewPoolRecentLesson: string[];
  /** Unresolved/ungraduated words from any earlier wave or range -- feeds cumulative_review's
   * 'weak_earlier' source. */
  reviewPoolWeakEarlier: string[];
  /** FSRS-overdue or recently-answered-wrong words -- feeds cumulative_review's
   * 'long_term_or_wrong' source. */
  reviewPoolLongTermOrWrong: string[];
  /** Headwords with real Stage14 enrichment data available -- preferred, never required, for
   * deepening_discrimination. */
  enrichedHeadwordIds: ReadonlySet<string>;
  /** Headwords already given a production prompt this wave -- used only for VARIETY (don't ask
   * the same word to produce every single lesson); no longer an eligibility gate. "인식 객관식
   * 2회 성공 의존성을 제거": slot 10 no longer depends on any Stage11 mastery/readiness threshold
   * -- every lesson gets a real typed production question for SOME word, decided purely by
   * content resolution in Stage13 study.ts (collocation_recall -> chunk_blank -> definition_to_word
   * -> context_blank, never MCQ -- see that file for the chain). */
  alreadyProducedThisWave: ReadonlySet<string>;
  /** Optional per-play seed. Which words a lesson introduces and how many questions each lesson
   * group gets never depend on it; it only shuffles the question order and review lessons'
   * random picks. Without it the plan is fully reproducible for the wave and lesson. */
  shuffleSeed?: string;
}

const FIRST_LESSON_NEW_WORDS = 4;
const STANDARD_NEW_WORDS = 2;

/** A quiz question to place: its word and where the word comes from. */
interface QuizPick {
  headwordId: string;
  /** 'new' = introduced in this lesson; otherwise the wave lesson that introduced it, or
   * 'outside' for a word from outside this wave (fallback only). */
  origin: 'new' | number | 'outside';
}

/** Small deterministic PRNG (review lessons' random picks): same wave + lesson, same picks. */
function seededRandom(seedText: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Earlier-lesson groups for lesson N (2-10) with their question counts, newest first:
 * [N-1], [N-2], [1..N-3]. A group with no lesson hands its share to the oldest group that has
 * one (lesson 2: lesson 1 x6; lesson 3: lesson 2 x2 + lesson 1 x4). */
export function earlierLessonQuota(lessonIndex: number): Array<{ lessons: number[]; count: number }> {
  const [prev, before, older] = LESSON_LAYOUT.earlierLessonShares;
  const groups = [
    { lessons: lessonIndex - 1 >= 1 ? [lessonIndex - 1] : [], count: prev },
    { lessons: lessonIndex - 2 >= 1 ? [lessonIndex - 2] : [], count: before },
    { lessons: Array.from({ length: Math.max(0, lessonIndex - 3) }, (_, i) => i + 1), count: older },
  ];
  const present = groups.filter((g) => g.lessons.length > 0);
  if (present.length === 0) return [];
  const oldest = present[present.length - 1]!;
  const moved = groups.filter((g) => g.lessons.length === 0).reduce((a, g) => a + g.count, 0);
  return present.map((g) => ({ lessons: g.lessons, count: g.count + (g === oldest ? moved : 0) }));
}

export function assignLessonSlots(inputs: SlotAssignmentInputs): LessonSlotPlan {
  const phase = lessonPhaseFor(inputs.wave, inputs.lessonIndex);
  const cap = LESSON_LAYOUT.maxQuestionsPerWord;
  const byLesson = wordsByLesson(inputs.wave);
  // Within a lesson's words, the caller's priority order first (under-exposed / unmet signals).
  const rank = new Map(inputs.introducedPool.map((h, i) => [h, i]));
  const prioritized = (ws: readonly string[]) => [...ws].sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9));
  const uses = new Map<string, number>();
  const take = (h: string) => uses.set(h, (uses.get(h) ?? 0) + 1);
  const underCap = (h: string) => (uses.get(h) ?? 0) < cap;

  /** Up to `count` questions spread over `words` (round-robin, at most `cap` each). */
  function fill(words: readonly string[], count: number, origin: (h: string) => QuizPick['origin']): QuizPick[] {
    const out: QuizPick[] = [];
    for (let round = 0; round < cap && out.length < count; round++) {
      for (const h of words) {
        if (out.length >= count) break;
        if (!underCap(h)) continue;
        take(h);
        out.push({ headwordId: h, origin: origin(h) });
      }
    }
    return out;
  }
  const lessonOf = (h: string): QuizPick['origin'] => {
    for (const [l, ws] of byLesson) if (ws.includes(h)) return l;
    return 'outside';
  };
  const waveWordsOldestFirst = [...byLesson.keys()].sort((a, b) => a - b).flatMap((l) => prioritized(byLesson.get(l)!));
  /** Shortfall: any other word of this wave (oldest first), then words from outside the wave. */
  const topUp = (count: number): QuizPick[] => {
    const inWave = fill(waveWordsOldestFirst, count, lessonOf);
    const outside = [...inputs.reviewPoolWeakEarlier, ...inputs.reviewPoolLongTermOrWrong].filter((h) => !byLesson.size || lessonOf(h) === 'outside');
    return [...inWave, ...fill(Array.from(new Set(outside)), count - inWave.length, () => 'outside')];
  };

  let newWords: string[] = [];
  let earlier: QuizPick[] = [];
  let news: QuizPick[] = [];
  const total = LESSON_LAYOUT.slotsPerLesson;

  if (phase === 'review_only') {
    // Lessons 11-12: the last three word lessons x2 each, then random words of the wave.
    const lessons = [...byLesson.keys()].sort((a, b) => a - b).slice(-LESSON_LAYOUT.reviewRecentLessons);
    for (const l of lessons) earlier.push(...fill(prioritized(byLesson.get(l)!), LESSON_LAYOUT.reviewPerRecentLesson, () => l));
    const rand = seededRandom(`${inputs.wave.waveId}:${inputs.lessonIndex}${inputs.shuffleSeed === undefined ? '' : `:${inputs.shuffleSeed}`}`);
    const shuffled = [...waveWordsOldestFirst];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    earlier.push(...fill(shuffled, total - earlier.length, lessonOf));
  } else {
    const wanted = inputs.lessonIndex === 1 ? FIRST_LESSON_NEW_WORDS : STANDARD_NEW_WORDS;
    newWords = inputs.newCandidatePool.slice(0, wanted);
    const questionSlots = total - newWords.length;
    news = fill(newWords, newWords.length * LESSON_LAYOUT.questionsPerNewWord, () => 'new');
    for (const g of earlierLessonQuota(inputs.lessonIndex)) {
      const words = prioritized(g.lessons.flatMap((l) => byLesson.get(l) ?? []));
      earlier.push(...fill(words, g.count, lessonOf));
    }
    // Fewer new words or thin groups: keep the lesson at its size with other earlier words.
    const missing = questionSlots - news.length - earlier.length;
    if (missing > 0) earlier.push(...topUp(missing));
    // Lesson 1 (no earlier lessons): more questions on its own new words if slots remain.
    const stillMissing = questionSlots - news.length - earlier.length;
    if (stillMissing > 0) news.push(...fill(newWords, stillMissing, () => 'new'));
  }
  if (phase === 'review_only' && earlier.length < total) earlier.push(...topUp(total - earlier.length));

  // A per-play seed shuffles the question order within earlier words and within new words.
  if (inputs.shuffleSeed !== undefined) {
    const rand = seededRandom(`order:${inputs.wave.waveId}:${inputs.lessonIndex}:${inputs.shuffleSeed}`);
    const mix = <T,>(xs: T[]) => { for (let i = xs.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [xs[i], xs[j]] = [xs[j]!, xs[i]!]; } };
    mix(earlier);
    mix(news);
  }

  // Order: introductions first, then the questions with earlier words and this lesson's new
  // words alternating (an earlier word first), so a new word is never asked right after its intro.
  const quiz: QuizPick[] = [];
  for (let i = 0, j = 0; i < earlier.length || j < news.length; ) {
    if (i < earlier.length) quiz.push(earlier[i++]!);
    if (j < news.length) quiz.push(news[j++]!);
  }

  // Roles: a new word's first question is an easy "learned today" check; then the 4 deepening
  // sub-types; the rest are reviews labelled by the word's lesson; the last earlier-word slot
  // (else the last slot) asks a production question, preferring a word not yet produced.
  const slots: SlotAssignment[] = newWords.map((headwordId) => ({ role: 'context_intro' as SlotRole, headwordId, isFallback: false }));
  const seenNew = new Set<string>();
  let deep = 0;
  const quizSlots: SlotAssignment[] = quiz.map((q) => {
    const fromLesson = typeof q.origin === 'number' ? q.origin : undefined;
    if (q.origin === 'new' && !seenNew.has(q.headwordId)) {
      seenNew.add(q.headwordId);
      return { role: 'cumulative_review', headwordId: q.headwordId, reviewSource: 'today', isFallback: false };
    }
    if (phase !== 'review_only' && deep < DEEPENING_SUB_TYPES.length) {
      const sub = DEEPENING_SUB_TYPES[deep++]!;
      return { role: 'deepening_discrimination', headwordId: q.headwordId, deepeningSubType: sub, fromLesson, isFallback: !inputs.enrichedHeadwordIds.has(q.headwordId) };
    }
    const reviewSource: ReviewSource = q.origin === 'new' ? 'today' : q.origin === 'outside' ? 'weak_earlier' : q.origin === inputs.lessonIndex - 1 ? 'recent_lesson' : 'earlier_lesson';
    return { role: 'cumulative_review', headwordId: q.headwordId, reviewSource, fromLesson, isFallback: q.origin === 'outside' };
  });
  if (quizSlots.length > 0) {
    const reviewIdx = quizSlots.map((s, i) => ({ s, i })).filter(({ s }) => s.role === 'cumulative_review' && s.reviewSource !== 'today');
    const fresh = reviewIdx.filter(({ s }) => !inputs.alreadyProducedThisWave.has(s.headwordId));
    const pick = (fresh.length > 0 ? fresh : reviewIdx).at(-1)?.i ?? quizSlots.length - 1;
    const s = quizSlots[pick]!;
    quizSlots[pick] = { role: 'conditional_production', headwordId: s.headwordId, fromLesson: s.fromLesson, isFallback: false };
  }
  slots.push(...quizSlots);
  return { waveId: inputs.wave.waveId, lessonIndex: inputs.lessonIndex, phase, slots };
}

export type { SlotRole };
export { LESSON_SLOT_COUNT };
