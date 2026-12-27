import { describe, expect, it } from 'vitest';
import { guaranteeCollocationSlot, type CollocationTier } from '../collocationGuarantee.js';
import type { LessonSlotPlan, SlotAssignment } from '../types.js';

const S = (role: SlotAssignment['role'], headwordId: string, extra: Partial<SlotAssignment> = {}): SlotAssignment => ({ role, headwordId, isFallback: false, ...extra });
const tiers = (t: Record<string, CollocationTier>) => (h: string): CollocationTier => t[h] ?? 0;

function normal(): LessonSlotPlan {
  return {
    waveId: 'w', lessonIndex: 1, phase: 'new_and_cumulative',
    slots: [
      S('context_intro', 'a'), S('context_intro', 'b'),
      S('deepening_discrimination', 'a', { deepeningSubType: 'nuance' }),
      S('deepening_discrimination', 'b', { deepeningSubType: 'collocation_discrimination' }),
      S('cumulative_review', 'c', { reviewSource: 'recent_lesson' }),
      S('conditional_production', 'd'),
    ],
  };
}
const pinned = (p: LessonSlotPlan) => p.slots.filter((s) => s.requiresCollocation);

describe('guaranteeCollocationSlot', () => {
  it('keeps the slot word when it already has a real collocation question', () => {
    const out = guaranteeCollocationSlot(normal(), tiers({ b: 2, a: 2 }), []);
    expect(pinned(out).map((s) => s.headwordId)).toEqual(['b']);
  });

  it('swaps with another deepening slot, leaving per-word counts unchanged', () => {
    const before = normal();
    const out = guaranteeCollocationSlot(before, tiers({ a: 2, b: 1 }), []);
    expect(pinned(out).map((s) => s.headwordId)).toEqual(['a']);
    expect(out.slots.map((s) => s.headwordId).sort()).toEqual(before.slots.map((s) => s.headwordId).sort());
    expect(before.slots[3]!.headwordId).toBe('b'); // input not mutated
  });

  it('takes a taught word from the pool before settling for a chunk blank', () => {
    const out = guaranteeCollocationSlot(normal(), tiers({ b: 1, x: 2 }), ['x']);
    expect(pinned(out).map((s) => s.headwordId)).toEqual(['x']);
  });

  it('pins the last review slot in a review_only lesson, which has no collocation slot of its own', () => {
    const plan: LessonSlotPlan = { waveId: 'w', lessonIndex: 12, phase: 'review_only', slots: [S('cumulative_review', 'a'), S('cumulative_review', 'b', { reviewSource: 'weak_earlier' }), S('conditional_production', 'c')] };
    const out = guaranteeCollocationSlot(plan, tiers({ x: 2 }), ['x']);
    expect(out.slots[1]).toMatchObject({ headwordId: 'x', requiresCollocation: true });
    expect(out.slots[1]!.reviewSource).toBeUndefined();
  });

  it('never invents one: leaves the plan alone when no taught word has content', () => {
    expect(pinned(guaranteeCollocationSlot(normal(), tiers({}), ['x']))).toHaveLength(0);
  });
});
