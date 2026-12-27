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

  for (const tier of [2, 1] as const) {
    const fits = (h: string) => tierOf(h) === tier;
    if (fits(slot.headwordId)) {
      slot.requiresCollocation = true;
      return { ...plan, slots };
    }
    // Swapping keeps every word's per-lesson count unchanged. Review slots are not swapped: their
    // word has to match their "just learned"/"long-term" source label.
    const swap = slots.find((s, i) => i !== target && (s.role === 'deepening_discrimination' || s.role === 'conditional_production') && fits(s.headwordId));
    if (swap && slot.role === 'deepening_discrimination') {
      [swap.headwordId, slot.headwordId] = [slot.headwordId, swap.headwordId];
      slot.requiresCollocation = true;
      return { ...plan, slots };
    }
    const pool = [...taughtPool, ...slots.map((s) => s.headwordId)].filter(fits);
    const pick = pool.find((h) => uses(h) < MAX_SAME_WORD_PER_LESSON) ?? pool[0];
    if (pick !== undefined) {
      slot.headwordId = pick;
      delete slot.reviewSource;
      slot.requiresCollocation = true;
      return { ...plan, slots };
    }
  }
  return plan; // no taught word has any collocation or chunk content at all
}
