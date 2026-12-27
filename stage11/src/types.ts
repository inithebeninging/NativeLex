/** Stage 11 types. QuestionType/ReadinessState/LearningEvent mirror Stage10's shapes exactly
 * (duplicated, not imported, to keep this package self-contained like Stage10 is) -- any
 * structural drift would be caught by the integration test that round-trips a real Stage10
 * GeneratedQuestion through ratingPolicy. */

export type QuestionType =
  | 'word_to_definition'
  | 'definition_to_word'
  | 'word_to_korean_gloss'
  | 'listening_word_choice'
  | 'spelling_confusion'
  | 'context_meaning_choice'
  | 'context_blank'
  | 'inflection_blank'
  | 'collocation_choice'
  | 'chunk_blank'
  | 'sentence_reassembly'
  | 'listening_dictation';

export type ReadinessState =
  | 'unseen'
  | 'introduced'
  | 'recognition_ready'
  | 'recall_ready'
  | 'usage_ready'
  | 'review_ready';

export type AnswerMode = 'multiple_choice' | 'typed_word' | 'typed_multi_word' | 'reassembly' | 'self_assessment';

export interface LearningEvent {
  questionId: string;
  headwordId: string;
  senseId: string;
  questionType: QuestionType;
  result: 'correct' | 'incorrect' | 'self_rated' | 'skipped';
  userAnswer: string | null;
  selectedDistractor: string | null;
  responseTimeMs: number | null;
  hintUsed: boolean;
  attemptCount: number;
  answeredAt: number; // epoch ms, UTC
  selfRating: number | null; // 1-4 if provided
  errorType: string | null;
  answerMode: AnswerMode;
}

export type MasteryAbility =
  | 'recognition'
  | 'active_recall'
  | 'spelling'
  | 'listening'
  | 'contextual_usage'
  | 'collocation_chunk'
  | 'semantic_distinction';

export type ConfusionKind = 'spelling' | 'semantic' | 'pronunciation' | 'inflection';

export type LearningStage = 'new' | 'learning' | 'advanced';

export interface Clock {
  now(): Date;
}

export class FixedClock implements Clock {
  constructor(private current: Date) {}
  now(): Date {
    return this.current;
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
  set(d: Date): void {
    this.current = d;
  }
}
