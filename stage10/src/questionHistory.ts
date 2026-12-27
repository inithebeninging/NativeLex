/** Stage 10 section 9: repetition avoidance. Caller owns persistence (browser storage, etc.) --
 * this class only holds an in-memory recent-history window and the dedup rules. */
import type { GeneratedQuestion, HistoryEntry, QuestionType } from './types.js';

export interface HistoryLimits {
  maxWindow: number;
  maxConsecutiveSameType: number;
}

const DEFAULT_LIMITS: HistoryLimits = { maxWindow: 50, maxConsecutiveSameType: 3 };

export class QuestionHistory {
  private entries: HistoryEntry[] = [];
  private limits: HistoryLimits;

  constructor(limits: Partial<HistoryLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  record(q: GeneratedQuestion, correctOptionPosition?: number): void {
    this.entries.push({
      headwordId: q.headwordId,
      questionType: q.questionType,
      sentenceId: q.sentenceId,
      targetSpanKey: q.targetSpan ? `${q.targetSpan.sentenceId}:${q.targetSpan.charStart}` : undefined,
      correctAnswer: q.correctAnswer,
      distractorIds: (q.options ?? []).filter((o) => !o.isCorrect).map((o) => o.id),
      correctOptionPosition,
      askedAt: Date.now(),
    });
    if (this.entries.length > this.limits.maxWindow) {
      this.entries.splice(0, this.entries.length - this.limits.maxWindow);
    }
  }

  /** Returns true if generating `candidate` right now would violate a dedup rule. */
  wouldRepeat(candidate: GeneratedQuestion): boolean {
    const recentSameSentence = this.entries.some(
      (e) => candidate.sentenceId && e.sentenceId === candidate.sentenceId && e.headwordId === candidate.headwordId
    );
    if (recentSameSentence) return true;

    if (candidate.targetSpan) {
      const key = `${candidate.targetSpan.sentenceId}:${candidate.targetSpan.charStart}`;
      if (this.entries.some((e) => e.targetSpanKey === key)) return true;
    }

    const lastN = this.entries.slice(-this.limits.maxConsecutiveSameType);
    if (
      lastN.length === this.limits.maxConsecutiveSameType &&
      lastN.every((e) => e.questionType === candidate.questionType)
    ) {
      return true;
    }

    return false;
  }

  recentTypes(n: number): QuestionType[] {
    return this.entries.slice(-n).map((e) => e.questionType);
  }

  size(): number {
    return this.entries.length;
  }
}
