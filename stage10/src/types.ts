/** Stage 10 core types. No field here is ever fabricated by a generator -- every value traces
 * back to a Stage7/7B/8/9 artifact already stored in the data bundle. */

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

/** Readiness state for OUTPUT ELIGIBILITY of a question type for a given word -- distinct from
 * FSRS long-term memory state (that's Stage11's concern). */
export type ReadinessState =
  | 'unseen'
  | 'introduced'
  | 'recognition_ready'
  | 'recall_ready'
  | 'usage_ready'
  | 'review_ready';

export type AnswerMode = 'multiple_choice' | 'typed_word' | 'typed_multi_word' | 'reassembly' | 'self_assessment';

export type ValidationStatus = 'ready' | 'held' | 'self_assessment_mode';

export type SenseStatus =
  | 'dictionary_grounded'
  | 'corpus_grounded'
  | 'machine_inferred'
  | 'editorial_verified'
  | 'review_required'
  | 'unavailable';

export type DistractorStatus =
  | 'related_word'
  | 'confusion_candidate'
  | 'distractor_candidate'
  | 'validated_distractor'
  | 'ambiguous_answer'
  | 'rejected_distractor';

export interface Provenance {
  /** Which Stage artifact(s) this question's content came from, for traceability. */
  source: string[];
}

export interface QuestionOption {
  id: string;
  label: string;
  isCorrect: boolean;
  /** Why this option is safe/unsafe to show, kept for debugging and for the review export. */
  basis?: string;
}

export interface TargetSpan {
  sourceShard: string;
  sentenceId: string;
  charStart: number;
  charEnd: number;
}

export interface GeneratedQuestion {
  questionId: string;
  templateId: string;
  headwordId: string;
  /** Either a concrete sense id, or 'candidate' when the sense is not fully disambiguated. */
  senseId: string | 'candidate';
  questionType: QuestionType;
  prompt: string;
  options?: QuestionOption[];
  correctAnswer: string;
  acceptedAnswers: string[];
  sentenceId?: string;
  targetSpan?: TargetSpan;
  explanation?: string;
  difficultyIndicators: {
    senseCount: number;
    exampleCount: number;
    hasCollocationEvidence: boolean;
  };
  requiredMastery: ReadinessState;
  validationStatus: ValidationStatus;
  provenance: Provenance;
  generationSeed: number;
  answerMode: AnswerMode;
}

export interface DistractorRecord {
  candidate: string;
  kind: 'semantic' | 'spelling' | 'pronunciation' | 'grammar';
  status: DistractorStatus;
  pos_match: 0 | 1 | null;
}

export interface ExplanationRecord {
  type: string;
  a: string;
  b: string | null;
  text: string;
}

export interface CardSense {
  sense_id: string;
  pos: string | null;
  english_definition: string;
  korean_gloss: string | null;
  core_meaning: string | null;
  advanced_or_peripheral_meaning: string | null;
  register: string[];
  connotation: string | null;
  nuance: string | null;
  usage_context: string | null;
  source: string;
  verification_status: SenseStatus;
  needs_editorial: boolean;
}

export interface CardExample {
  rank: number;
  source_shard: string;
  sentence_id: string;
  text: string | null;
  distribution_status: string | null;
  selection_method: string;
}

export interface CardCollocation {
  head: string;
  dependent: string;
  pattern_type: string;
  logdice: number | null;
  confidence: string;
}

export interface CardChunk {
  phrase: string;
  pattern_type: string;
  confirmed: boolean;
}

export interface CardWord {
  headword_id: string;
  spelling: string;
  us_pronunciation_arpabet: string[] | null;
  ipa: string | null;
  stress_pattern: string | null;
  pronunciation_variants: Array<{ variant: number; phonemes: string[]; stress_pattern: string }>;
  pos_list: string[];
  etymology: string | null;
  inflections_and_derivatives: Array<{ headword_id: string; spelling: string }>;
}

export interface ContrastEntry {
  headword_id: string;
  spelling: string | null;
  relation_type?: string;
  similarity?: number | null;
  levenshtein?: number;
  status?: string;
  relation?: string;
}

export interface Card {
  schema_version: string;
  word: CardWord;
  senses: CardSense[];
  usage: {
    examples: CardExample[];
    collocations: CardCollocation[];
    chunks: CardChunk[];
    phrasal_verbs: CardChunk[];
    grammar_patterns: Array<{ other_headword: string; feature: string; value: string | null }>;
  };
  contrast: {
    synonyms: ContrastEntry[];
    antonyms: ContrastEntry[];
    spelling_confusables: ContrastEntry[];
    pronunciation_confusables: ContrastEntry[];
    comparison_explanation_ids: string[];
    context_distinctions: unknown[];
    validated_distractors: string[];
  };
  completeness: Record<string, unknown>;
}

export interface DataBundle {
  schema_version: string;
  phase: string;
  word_count: number;
  cards: Record<string, Card>;
  distractors: Record<string, DistractorRecord[]>;
  explanations: Record<string, ExplanationRecord>;
  beta600_gap_fill_summary: unknown;
}

export interface HistoryEntry {
  headwordId: string;
  questionType: QuestionType;
  sentenceId?: string;
  targetSpanKey?: string;
  correctAnswer: string;
  distractorIds: string[];
  correctOptionPosition?: number;
  askedAt: number;
}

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
  answeredAt: number;
  selfRating: number | null;
  errorType: string | null;
}

export interface WordReadinessRecord {
  headwordId: string;
  state: ReadinessState;
  /** Simple counters a mock history can bump -- Stage11 will replace with FSRS-grounded logic. */
  recognitionSuccesses: number;
  recallSuccesses: number;
  usageSuccesses: number;
}
