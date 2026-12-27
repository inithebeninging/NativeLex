/** Stage 11 section 9: per-session word selection across the 7 priority groups. Only selects
 * INDIVIDUAL learning items for one session -- pool/chapter/wave curriculum sequencing is
 * explicitly deferred to Stage12.
 */
export type QueueGroup =
  | 'overdue'
  | 'due_today'
  | 'recent_wrong'
  | 'intensive_in_progress'
  | 'new'
  | 'long_term_confusion'
  | 'mastered';

export interface QueueItem {
  headwordId: string;
  group: QueueGroup;
  priorityScore: number;
}

export interface ReviewQueueConfig {
  recentWrongPriorityBoost: number;
  recentWrongBoostDecayPerSession: number;
  dailyNewWordCap: number;
  reduceNewIntakeWhenBacklogOver: number;
  minSpacingBetweenSameWord: number;
}

export const DEFAULT_QUEUE_CONFIG: ReviewQueueConfig = {
  recentWrongPriorityBoost: 1.5,
  recentWrongBoostDecayPerSession: 0.7,
  dailyNewWordCap: 10,
  reduceNewIntakeWhenBacklogOver: 30,
  minSpacingBetweenSameWord: 2,
};

export interface WordPools {
  overdue: string[];
  dueToday: string[];
  recentWrong: Array<{ headwordId: string; sessionsAgo: number }>;
  intensiveInProgress: string[];
  newCandidates: string[];
  longTermConfusion: string[];
  mastered: string[];
}

export function buildSessionQueue(pools: WordPools, config: ReviewQueueConfig = DEFAULT_QUEUE_CONFIG): QueueItem[] {
  const items: QueueItem[] = [];

  for (const h of pools.overdue) items.push({ headwordId: h, group: 'overdue', priorityScore: 100 });
  for (const h of pools.dueToday) items.push({ headwordId: h, group: 'due_today', priorityScore: 80 });
  for (const h of pools.intensiveInProgress) items.push({ headwordId: h, group: 'intensive_in_progress', priorityScore: 90 });

  for (const { headwordId, sessionsAgo } of pools.recentWrong) {
    const boost = config.recentWrongPriorityBoost * Math.pow(config.recentWrongBoostDecayPerSession, sessionsAgo);
    items.push({ headwordId, group: 'recent_wrong', priorityScore: 70 * boost });
  }

  for (const h of pools.longTermConfusion) items.push({ headwordId: h, group: 'long_term_confusion', priorityScore: 60 });

  // new word intake: reduced when the review backlog (overdue + due today) is large, and never
  // force-carried over if yesterday's quota went unmet (caller simply does not add a "debt" pool).
  const backlog = pools.overdue.length + pools.dueToday.length;
  const effectiveNewCap = backlog > config.reduceNewIntakeWhenBacklogOver ? Math.max(0, Math.floor(config.dailyNewWordCap / 2)) : config.dailyNewWordCap;
  for (const h of pools.newCandidates.slice(0, effectiveNewCap)) {
    items.push({ headwordId: h, group: 'new', priorityScore: 40 });
  }

  for (const h of pools.mastered) items.push({ headwordId: h, group: 'mastered', priorityScore: 10 });

  items.sort((a, b) => b.priorityScore - a.priorityScore);
  return applyMinSpacing(items, config.minSpacingBetweenSameWord);
}

function applyMinSpacing(items: QueueItem[], minSpacing: number): QueueItem[] {
  const out: QueueItem[] = [];
  const lastSeenIndex = new Map<string, number>();
  const pending = [...items];
  while (pending.length > 0) {
    let placed = false;
    for (let i = 0; i < pending.length; i++) {
      const item = pending[i]!;
      const last = lastSeenIndex.get(item.headwordId);
      if (last === undefined || out.length - last >= minSpacing) {
        out.push(item);
        lastSeenIndex.set(item.headwordId, out.length - 1);
        pending.splice(i, 1);
        placed = true;
        break;
      }
    }
    if (!placed) {
      // nothing could satisfy spacing right now (small queue) -- place the best remaining anyway
      const item = pending.shift()!;
      out.push(item);
      lastSeenIndex.set(item.headwordId, out.length - 1);
    }
  }
  return out;
}
