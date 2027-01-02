/** Stage 14: "collocation 문제는 레슨 중 한 번 이상 나오도록 고정하라". Runs on an already-filled
 * LessonSlotPlan and pins exactly one slot to a word that can really produce a collocation
 * question, instead of hoping the word that happened to land there has such content.
 * Pure function: the caller says which words can produce what, and which words are taught.
 */
import type { LessonSlotPlan, SlotAssignment } from './types.js';

/** 2 = a real collocation question (discrimination/preposition/error-fix/recall), 1 = only a
 * chunk blank ("gold ____"), 0 = neither. */
export type CollocationTier = 0 | 1 | 2;

const MAX_SAME_WORD_PER_LESSON = 2;

export function guaranteeCollocationSlot(plan: LessonSlotPlan, tierOf: (headwordId: string) => CollocationTier, taughtPool: readonly string[]): LessonSlotPlan {
  const slots: SlotAssignment[] = plan.slots.map((s) => ({ ...s }));
  // The collocation slot of a normal lesson; a review_only lesson has none, so its last review
  // slot is used. Never a context_intro slot.
  let target = slots.findIndex((s) => s.deepeningSubType === 'collocation_discrimination');
  if (target === -1) target = slots.map((s) => s.role).lastIndexOf('cumulative_review');
  if (target === -1) target = slots.map((s) => s.role).lastIndexOf('deepening_discrimination');
  if (target === -1) return plan;

  const slot = slots[target]!;
  const uses = (h: string) => slots.filter((s, i) => i !== target && s.headwordId === h).length;

  // This lesson's new words come last: their intro card already showed their sentence, and a
  // word's collocation often lives in that same sentence.
  const newWords = new Set(slots.filter((s) => s.role === 'context_intro').map((s) => s.headwordId));
  for (const [tier, allowNew] of [[2, false], [1, false], [2, true], [1, true]] as const) {
    const fits = (h: string) => tierOf(h) === tier && (allowNew || !newWords.has(h));
    if (fits(slot.headwordId)) {
      slot.requiresCollocation = true;
      return { ...plan, slots: collocationFirst(slots, target) };
    }
    // Swapping two question slots' words keeps every word's per-lesson count and every lesson's
    // share of questions unchanged; each word carries its own origin (fromLesson / source label).
    const swap = slots.find((s, i) => i !== target && s.role !== 'context_intro' && fits(s.headwordId));
    if (swap) {
      const origin = (x: SlotAssignment) => ({ headwordId: x.headwordId, fromLesson: x.fromLesson, reviewSource: x.reviewSource });
      const a = origin(slot), b = origin(swap);
      const put = (x: SlotAssignment, o: ReturnType<typeof origin>) => {
        x.headwordId = o.headwordId;
        if (o.fromLesson === undefined) delete x.fromLesson; else x.fromLesson = o.fromLesson;
        if (x.role === 'cumulative_review') x.reviewSource = o.reviewSource ?? (o.fromLesson === undefined ? 'today' : plan.lessonIndex - 1 === o.fromLesson ? 'recent_lesson' : 'earlier_lesson');
        else delete x.reviewSource;
      };
      put(slot, b);
      put(swap, a);
      slot.requiresCollocation = true;
      return { ...plan, slots: collocationFirst(slots, target) };
    }
    if (!allowNew) continue; // replacing a word (below) is the last resort, after every swap
    const pool = [...taughtPool, ...slots.map((s) => s.headwordId)].filter((h) => tierOf(h) === tier);
    const pick = pool.find((h) => uses(h) < MAX_SAME_WORD_PER_LESSON) ?? pool[0];
    if (pick !== undefined) {
      slot.headwordId = pick;
      delete slot.reviewSource;
      delete slot.fromLesson;
      slot.requiresCollocation = true;
      return { ...plan, slots: collocationFirst(slots, target) };
    }
  }
  return plan; // no taught word has any collocation or chunk content at all
}

/** The pinned collocation question goes before the other question on the same word: a word's
 * collocation often lives in its only example sentence, and the other question can pick another
 * sentence (or none), while the collocation question cannot. */
function collocationFirst(slots: SlotAssignment[], target: number): SlotAssignment[] {
  const earlier = slots.findIndex((s, i) => i < target && s.role !== 'context_intro' && s.headwordId === slots[target]!.headwordId);
  if (earlier === -1) return slots;
  const out = [...slots];
  [out[earlier], out[target]] = [out[target]!, out[earlier]!];
  return out;
}
