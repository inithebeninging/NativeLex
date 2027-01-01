import { describe, expect, it } from 'vitest';
import { capRepeats, weightedShuffleWithinBands } from '../ui/views/study.js';
import type { LessonPlanItem } from '../../../stage12/src/types.js';

function item(headwordId: string, group: string, priorityScore = 50): LessonPlanItem {
  return { headwordId, group, priorityScore };
}

describe('capRepeats (duplicate-question bug fix)', () => {
  it('keeps up to maxPerWord occurrences of the same word, dropping the rest', () => {
    const items = [item('a', 'new'), item('b', 'new'), item('a', 'new'), item('a', 'new'), item('b', 'new'), item('a', 'new')];
    const out = capRepeats(items, 2);
    expect(out.filter((i) => i.headwordId === 'a')).toHaveLength(2);
    expect(out.filter((i) => i.headwordId === 'b')).toHaveLength(2);
  });

  it('preserves relative order', () => {
    const items = [item('a', 'new'), item('b', 'new'), item('a', 'new'), item('c', 'new')];
    const out = capRepeats(items, 2);
    expect(out.map((i) => i.headwordId)).toEqual(['a', 'b', 'a', 'c']);
  });

  it('a lesson with only 1 distinct word no longer explodes into N copies to hit a fixed count', () => {
    // Reproduces the exact real-usage bug: Stage12's internal padding used to cycle a single
    // word up to questionsPerLesson (e.g. 10) copies. capRepeats caps it at the intentional
    // warmup allowance instead.
    const padded = Array.from({ length: 10 }, () => item('onlyword', 'new'));
    const out = capRepeats(padded, 2);
    expect(out).toHaveLength(2);
  });
});

describe('weightedShuffleWithinBands (unlearned-word weighting)', () => {
  it('never moves an item across group boundaries -- cross-group priority order (overdue > new) is untouched', () => {
    const items = [item('o1', 'overdue', 100), item('n1', 'new', 40), item('n2', 'new', 40), item('o2', 'overdue', 100)];
    const out = weightedShuffleWithinBands(items, () => 0.5);
    // both overdue items must appear before any 'new' item that was originally after them --
    // group membership and group order are preserved even if within-group order changes.
    const groups = out.map((i) => i.group);
    expect(groups).toEqual(['overdue', 'overdue', 'new', 'new']);
  });

  it('leaves non-biased groups (e.g. recent_wrong, mastered) in their original order', () => {
    const items = [item('r1', 'recent_wrong'), item('r2', 'recent_wrong'), item('r3', 'recent_wrong')];
    const out = weightedShuffleWithinBands(items, () => 0.99);
    expect(out.map((i) => i.headwordId)).toEqual(['r1', 'r2', 'r3']);
  });

  it('is a pure reorder -- same multiset of items in, same multiset out', () => {
    const items = [item('a', 'new'), item('b', 'new'), item('c', 'intensive_in_progress'), item('d', 'overdue')];
    const out = weightedShuffleWithinBands(items, Math.random);
    expect(out.map((i) => i.headwordId).sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('dueWordPreview (Study due-review banner)', () => {
  it('shows real spellings, never internal ids, and caps the list', async () => {
    const { dueWordPreview } = await import('../ui/views/study.js');
    const spelling: Record<string, string> = { 'kaikki::aaa::0': 'bell', 'kaikki::bbb::0': 'commit' };
    expect(dueWordPreview(['kaikki::aaa::0', 'kaikki::bbb::0', 'kaikki::zzz::0'], (h) => spelling[h])).toBe('bell, commit');
    const many = Array.from({ length: 7 }, (_, i) => `id${i}`);
    expect(dueWordPreview(many, (h) => `w${h.slice(2)}`)).toBe('w0, w1, w2, w3, w4…');
  });
});
