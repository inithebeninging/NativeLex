/** Stage 11 section 3: thin wrapper around ts-fsrs 6.0.1 (MIT license, browser-compatible --
 * pure TS/JS, no Node built-ins). FSRS's own formulas/parameters are never modified here, only
 * configured via its documented generatorParameters() options.
 *
 * Card granularity: one FSRS card per (headwordId, senseId) when the sense is a confirmed,
 * disambiguated id -- NOT per question type (that would explode card count and review burden).
 * When a question's senseId is the Stage10 'candidate' placeholder (sense not disambiguated),
 * the review is recorded against a word-level fallback card instead of fabricating a
 * sense-specific memory success.
 */
import { createEmptyCard, fsrs, generatorParameters, Rating } from 'ts-fsrs';
import type { Clock } from './types.js';

export { Rating };
// Manual(0) is not a gradeable rating -- next() only accepts Again/Hard/Good/Easy (1-4).
export type FsrsRating = typeof Rating.Again | typeof Rating.Hard | typeof Rating.Good | typeof Rating.Easy;
// ts-fsrs's Card/RecordLog types are internal (not exported by name) -- derived structurally.
type FsrsCard = ReturnType<typeof createEmptyCard>;
type FsrsScheduler = ReturnType<typeof fsrs>;

export interface MemoryCardState {
  cardKey: string;
  headwordId: string;
  senseId: string | null; // null = word-level fallback card
  fsrsCard: FsrsCard;
  reviewLog: Array<{ rating: FsrsRating; reviewedAt: number }>;
}

export function cardKeyFor(headwordId: string, senseId: string): string {
  if (senseId === 'candidate' || !senseId) return `${headwordId}::_word_level`;
  return `${headwordId}::${senseId}`;
}

export class FsrsStore {
  private cards = new Map<string, MemoryCardState>();
  private scheduler: FsrsScheduler;

  constructor(
    private clock: Clock,
    requestRetention = 0.9
  ) {
    this.scheduler = fsrs(generatorParameters({ request_retention: requestRetention, enable_fuzz: false }));
  }

  private getOrCreate(headwordId: string, senseId: string): MemoryCardState {
    const key = cardKeyFor(headwordId, senseId);
    let state = this.cards.get(key);
    if (!state) {
      state = {
        cardKey: key,
        headwordId,
        senseId: key.endsWith('_word_level') ? null : senseId,
        fsrsCard: createEmptyCard(this.clock.now()),
        reviewLog: [],
      };
      this.cards.set(key, state);
    }
    return state;
  }

  get(headwordId: string, senseId: string): MemoryCardState | undefined {
    return this.cards.get(cardKeyFor(headwordId, senseId));
  }

  /** Registers a card for review WITHOUT fabricating a graded review event -- for a word that
   * should enter the review rotation from a non-quiz context (e.g. tapping it while reading an
   * article) where the learner hasn't actually been tested on it yet. A freshly created card's
   * `due` is "now" (see createEmptyCard), so it appears in dueCards() immediately, with no
   * reviewLog entry implying a recall judgment that never happened. Idempotent -- calling this
   * on a card that already exists (rated or not) is a no-op; it never resets real history. */
  ensureCard(headwordId: string, senseId: string): MemoryCardState {
    return this.getOrCreate(headwordId, senseId);
  }

  all(): MemoryCardState[] {
    return Array.from(this.cards.values());
  }

  applyRating(headwordId: string, senseId: string, rating: FsrsRating): MemoryCardState {
    const state = this.getOrCreate(headwordId, senseId);
    const now = this.clock.now();
    const result = this.scheduler.next(state.fsrsCard, now, rating);
    state.fsrsCard = result.card;
    state.reviewLog.push({ rating, reviewedAt: now.getTime() });
    return state;
  }

  retrievability(headwordId: string, senseId: string): number | null {
    const state = this.get(headwordId, senseId);
    if (!state) return null;
    return this.scheduler.retrievability(state.fsrsCard, this.clock.now());
  }

  dueCards(asOf?: Date): MemoryCardState[] {
    const t = (asOf ?? this.clock.now()).getTime();
    return this.all().filter((s) => s.fsrsCard.due.getTime() <= t);
  }

  toJSON(): unknown {
    return Array.from(this.cards.entries()).map(([key, state]) => ({
      key,
      headwordId: state.headwordId,
      senseId: state.senseId,
      fsrsCard: { ...state.fsrsCard, due: state.fsrsCard.due.toISOString(),
        last_review: state.fsrsCard.last_review ? state.fsrsCard.last_review.toISOString() : null },
      reviewLog: state.reviewLog,
    }));
  }

  static fromJSON(clock: Clock, requestRetention: number, data: unknown): FsrsStore {
    const store = new FsrsStore(clock, requestRetention);
    for (const entry of data as Array<{ key: string; headwordId: string; senseId: string | null; fsrsCard: Record<string, unknown>; reviewLog: Array<{ rating: FsrsRating; reviewedAt: number }> }>) {
      const fsrsCard = {
        ...entry.fsrsCard,
        due: new Date(entry.fsrsCard.due as string),
        last_review: entry.fsrsCard.last_review ? new Date(entry.fsrsCard.last_review as string) : undefined,
      } as FsrsCard;
      store.cards.set(entry.key, {
        cardKey: entry.key,
        headwordId: entry.headwordId,
        senseId: entry.senseId,
        fsrsCard,
        reviewLog: entry.reviewLog,
      });
    }
    return store;
  }
}
