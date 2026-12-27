import { describe, expect, it } from 'vitest';
import { buildSessionQueue, DEFAULT_QUEUE_CONFIG, type WordPools } from '../reviewQueue.js';

function emptyPools(overrides: Partial<WordPools> = {}): WordPools {
  return { overdue: [], dueToday: [], recentWrong: [], intensiveInProgress: [], newCandidates: [], longTermConfusion: [], mastered: [], ...overrides };
}

describe('reviewQueue', () => {
  it('reduces new word intake when the review backlog exceeds the configured threshold', () => {
    const bigBacklog = Array.from({ length: 40 }, (_, i) => `overdue${i}`);
    const pools = emptyPools({ overdue: bigBacklog, newCandidates: Array.from({ length: 20 }, (_, i) => `new${i}`) });
    const queue = buildSessionQueue(pools, DEFAULT_QUEUE_CONFIG);
    const newCount = queue.filter((q) => q.group === 'new').length;
    expect(newCount).toBeLessThan(DEFAULT_QUEUE_CONFIG.dailyNewWordCap);
  });

  it('does not force-carry an unmet quota -- new intake caps at the configured daily number, not more', () => {
    const pools = emptyPools({ newCandidates: Array.from({ length: 100 }, (_, i) => `new${i}`) });
    const queue = buildSessionQueue(pools, DEFAULT_QUEUE_CONFIG);
    expect(queue.filter((q) => q.group === 'new').length).toBe(DEFAULT_QUEUE_CONFIG.dailyNewWordCap);
  });

  it('applies minimum spacing between repeated appearances of the same word, falling back to placing anyway when spacing is impossible', () => {
    // Only one distinct word exists, so satisfying minSpacingBetweenSameWord=2 for the 2nd/3rd
    // placement is mathematically impossible -- there is nothing else to interleave with. The
    // documented fallback is to place the item anyway rather than drop it or loop forever.
    const pools = emptyPools({ overdue: ['w1', 'w1', 'w1'] });
    const queue = buildSessionQueue(pools, { ...DEFAULT_QUEUE_CONFIG, minSpacingBetweenSameWord: 2 });
    expect(queue).toHaveLength(3);
    expect(queue.every((q) => q.headwordId === 'w1')).toBe(true);

    // With enough distinct words to actually interleave, spacing must be honored.
    const spaced = emptyPools({ overdue: ['w1', 'w1', 'w1', 'w2', 'w3', 'w4'] });
    const spacedQueue = buildSessionQueue(spaced, { ...DEFAULT_QUEUE_CONFIG, minSpacingBetweenSameWord: 2 });
    for (let i = 1; i < spacedQueue.length; i++) {
      if (spacedQueue[i]!.headwordId === spacedQueue[i - 1]!.headwordId) {
        const distinctWords = new Set(spacedQueue.map((q) => q.headwordId)).size;
        expect(distinctWords).toBeLessThanOrEqual(1);
      }
    }
  });

  it('overdue items outrank new-word items', () => {
    const pools = emptyPools({ overdue: ['due1'], newCandidates: ['new1'] });
    const queue = buildSessionQueue(pools, DEFAULT_QUEUE_CONFIG);
    const overdueIdx = queue.findIndex((q) => q.headwordId === 'due1');
    const newIdx = queue.findIndex((q) => q.headwordId === 'new1');
    expect(overdueIdx).toBeLessThan(newIdx);
  });
});
