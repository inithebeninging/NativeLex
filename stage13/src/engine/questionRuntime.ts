/** Stage 13: the real integration point between Stage10's question generation/evaluation and
 * Stage11/12's adaptive-selection + FSRS/mastery/confusion engines. No mock questions, no mock
 * grading -- every question comes from Stage10's real generators over the real Pilot50 card
 * data, every grade comes from Stage10's real answerEvaluator, and the TYPE CHOICE (which of
 * the readiness-eligible types to ask) comes from Stage12's real adaptive weighting, not a
 * random pick.
 */
import { generateNextQuestion, type FactoryResult } from '../../../stage10/src/questionFactory.js';
import { evaluateAnswer, type EvaluationResult } from '../../../stage10/src/answerEvaluator.js';
import { buildFeedback, type Feedback } from '../../../stage10/src/feedbackEngine.js';
import { QuestionHistory } from '../../../stage10/src/questionHistory.js';
import { makeLearningEvent } from '../../../stage10/src/learningEvents.js';
import { eligibleTypes } from '../../../stage10/src/readinessPolicy.js';
import { ALL_QUESTION_TYPES } from '../../../stage10/src/generators/common.js';
import { GENERATORS } from '../../../stage10/src/generators/index.js';
import type { Card, DataBundle, GeneratedQuestion, QuestionType, WordReadinessRecord } from '../../../stage10/src/types.js';
import type { LearningEvent, LearningStage, ReadinessState } from '../../../stage12/src/types.js';
import type { SessionOrchestrator } from '../../../stage12/src/sessionOrchestrator.js';
import { mulberry32 } from '../../../stage10/src/rng.js';

function learningStageOf(readiness: ReadinessState): LearningStage {
  if (readiness === 'unseen' || readiness === 'introduced') return 'new';
  if (readiness === 'recognition_ready' || readiness === 'recall_ready') return 'learning';
  return 'advanced';
}

function toStage10Readiness(headwordId: string, state: ReadinessState): WordReadinessRecord {
  return { headwordId, state, recognitionSuccesses: 0, recallSuccesses: 0, usageSuccesses: 0 };
}

/** Re-derives which OTHER headword a chosen wrong MCQ option came from, by matching the
 * option's label text back against the bundle Stage10 generated it from. Stage10's
 * GeneratedQuestion options intentionally don't carry the originating headword id (its own
 * contract is text-only options) -- this looks up the SAME fact from the SAME data, never
 * invents one. Returns null for open-ended answer types, which is the correct "no discrete
 * wrong-word to blame" signal for Stage11's confusion graph. */
function resolveDistractorHeadwordId(question: GeneratedQuestion, selectedLabel: string, bundle: DataBundle): string | null {
  for (const [hid, card] of Object.entries(bundle.cards)) {
    if (hid === question.headwordId) continue;
    if (card.word.spelling === selectedLabel) return hid;
    if (card.senses.some((s) => s.english_definition === selectedLabel || s.korean_gloss === selectedLabel)) return hid;
  }
  return null;
}

export interface AskedQuestion {
  factoryResult: FactoryResult;
  shownAtMs: number;
  attemptCount: number;
  hintUsed: boolean;
}

export interface GradedAnswer {
  question: GeneratedQuestion;
  evaluation: EvaluationResult;
  feedback: Feedback;
  feedbackTier: 'first_mistake' | 'repeated_confusion' | 'persistent_confusion';
  comparisonExplanation: string | null;
  event: LearningEvent;
  orchestratorResult: ReturnType<SessionOrchestrator['recordAnswer']>;
}

/** Keeps, rewrites (e.g. tags a real sense) or drops (null) a generated question. */
export type QuestionFilter = (q: GeneratedQuestion) => GeneratedQuestion | null;
const keepAll: QuestionFilter = (q) => q;
const FILTER_RETRY_SEEDS = 6;
const NO_QUESTION: FactoryResult = { status: 'no_question_available', reason: 'every generated question was rejected by the question filter' };
/** What a practice-mode answer reports instead of the orchestrator's result: nothing was applied. */
const NOT_RECORDED = { applied: false } as unknown as ReturnType<SessionOrchestrator['recordAnswer']>;

export class QuestionRuntime {
  private readonly history = new Map<string, QuestionHistory>(); // per headwordId
  /** Practice lessons (unlocked levels): answers are graded and explained but never recorded --
   * no FSRS, mastery or confusion update. Set by study.ts for the practice session only. */
  practiceMode = false;
  private readonly lastServed = new Map<string, GeneratedQuestion[]>();

  constructor(
    private readonly orch: SessionOrchestrator,
    private readonly getBundle: () => DataBundle,
    private readonly seedBase: number
  ) {}

  private historyFor(headwordId: string): QuestionHistory {
    let h = this.history.get(headwordId);
    if (!h) {
      h = new QuestionHistory();
      this.history.set(headwordId, h);
    }
    return h;
  }

  eligibleTypesFor(headwordId: string): QuestionType[] {
    const readiness = this.orch.stage11.intensive.get(headwordId)?.readiness ?? 'unseen';
    return eligibleTypes(toStage10Readiness(headwordId, readiness), ALL_QUESTION_TYPES);
  }

  /** Ranks readiness-eligible types by Stage12's real adaptive weights (ability mastery,
   * confusion boost, recent-overuse decay, consecutive-type cap -- all reused, not
   * reimplemented), then tries Stage10's generator for each in that order until one actually
   * produces a question, falling back to Stage10's own unrestricted search as a last resort so
   * a word is never silently skipped just because its top-weighted type lacks content. */
  /** Dry-run content-availability check -- does NOT touch QuestionHistory or count as a real
   * exposure. Used to pre-filter candidate new words BEFORE they're committed to a lesson plan,
   * so a word whose card genuinely lacks any generable content (e.g. no sense has an English
   * definition, no pronunciation data) never silently consumes a "new word" slot every single
   * lesson forever -- callers should mark such a word introduced-but-unconfirmable instead of
   * re-requesting it indefinitely (see appState.ts/study.ts). */
  canGenerateAnyQuestion(headwordId: string, card: Card): boolean {
    const bundle = this.getBundle();
    const readiness = this.orch.stage11.intensive.get(headwordId)?.readiness ?? 'unseen';
    const stage10Readiness = toStage10Readiness(headwordId, readiness);
    const eligible = eligibleTypes(stage10Readiness, ALL_QUESTION_TYPES);
    for (const type of eligible) {
      if (GENERATORS[type](bundle, card, 1) !== null) return true;
    }
    return false;
  }

  /** Dry run for one specific type, bypassing readiness like askForcedType but recording nothing. */
  canGenerateType(card: Card, type: QuestionType, filter: QuestionFilter = keepAll): boolean {
    return this.generateFiltered(card, type, 1, filter) !== null;
  }

  /** One type, with `filter` applied (see questionGuards.ts). A generator picks its content by
   * seed, so a rejected pick is retried with a few other seeds before giving up. */
  private generateFiltered(card: Card, type: QuestionType, seed: number, filter: QuestionFilter): GeneratedQuestion | null {
    for (let attempt = 0; attempt < FILTER_RETRY_SEEDS; attempt++) {
      const raw = GENERATORS[type](this.getBundle(), card, seed + attempt * 7919);
      if (!raw) return null;
      const kept = filter(raw);
      if (kept) return kept;
    }
    return null;
  }

  /** Stage14's 12-day wave: context_intro slots (1-2) deliberately show a context-inference
   * question as a brand-new word's FIRST exposure, before any definition -- Stage10's own
   * readinessPolicy reserves context_blank/context_meaning_choice (and usage_ready-gated types
   * like collocation_choice/chunk_blank) for higher readiness specifically to protect normal
   * adaptive practice from ambushing a true beginner (see readinessPolicy.ts's comment). That
   * gate is correct for the adaptive flow and is left untouched; this method is a deliberate,
   * narrowly-scoped bypass of it for ONLY the slots that need one, calling Stage10's generator
   * directly (generators themselves are not readiness-gated -- only eligibleTypes()/askNext's
   * ranking is) rather than weakening the gate for every other caller. Returns null (never
   * invents a fallback type here) if this specific card genuinely has no content for that type --
   * the caller tries the next type in its own fallback chain, or falls back to askNext. */
  askForcedType(headwordId: string, card: Card, type: QuestionType, seed: number, filter: QuestionFilter = keepAll): GeneratedQuestion | null {
    const question = this.generateFiltered(card, type, seed, filter);
    if (question) {
      this.historyFor(headwordId).record(question);
      const served = this.lastServed.get(headwordId) ?? [];
      this.lastServed.set(headwordId, [...served, question].slice(-10));
    }
    return question;
  }

  /** Same as askForcedType but records nothing -- for callers that compare several candidates
   * and then record only the one they serve (see recordServed). */
  peekForcedType(card: Card, type: QuestionType, seed: number, filter: QuestionFilter = keepAll): GeneratedQuestion | null {
    return this.generateFiltered(card, type, seed, filter);
  }

  /** Same choice as askNext, with a caller-given seed, recording nothing. */
  peekNext(headwordId: string, card: Card, priorityTypes: QuestionType[], filter: QuestionFilter, seed: number): GeneratedQuestion | null {
    const result = this.chooseNext(headwordId, card, priorityTypes, filter, this.seedBase + seed);
    return result.status === 'no_question_available' ? null : result.question;
  }

  /** Records a question chosen through peekForcedType/peekNext as served. */
  recordServed(headwordId: string, question: GeneratedQuestion): void {
    this.historyFor(headwordId).record(question);
    const served = this.lastServed.get(headwordId) ?? [];
    this.lastServed.set(headwordId, [...served, question].slice(-10));
  }

  /** `priorityTypes` (optional): "미충족 졸업 조건에 해당하는 문제를 우선 출제하라" -- when the
   * caller knows which question types would close a word's still-missing graduation signal(s)
   * (see mastery/graduationPriority.ts), those types are tried FIRST, ahead of Stage12's own
   * adaptive weighting, as long as they are already in the readiness-eligible set (this never
   * bypasses the readiness gate, only reorders within it). */
  askNext(headwordId: string, card: Card, priorityTypes: QuestionType[] = [], filter: QuestionFilter = keepAll): AskedQuestion {
    const result = this.chooseNext(headwordId, card, priorityTypes, filter, this.seedBase + Math.floor(Math.random() * 1_000_000));
    if (result.status !== 'no_question_available') this.recordServed(headwordId, result.question);
    return { factoryResult: result, shownAtMs: Date.now(), attemptCount: 1, hintUsed: false };
  }

  private chooseNext(headwordId: string, card: Card, priorityTypes: QuestionType[], filter: QuestionFilter, seed: number): FactoryResult {
    const bundle = this.getBundle();
    const readiness = this.orch.stage11.intensive.get(headwordId)?.readiness ?? 'unseen';
    const stage10Readiness = toStage10Readiness(headwordId, readiness);
    const eligible = eligibleTypes(stage10Readiness, ALL_QUESTION_TYPES);
    const history = this.historyFor(headwordId);
    const served = this.lastServed.get(headwordId) ?? [];
    const rand = mulberry32(seed);

    const ranked = this.rankTypesByWeight(headwordId, learningStageOf(readiness), eligible, rand);
    const prioritized = priorityTypes.length === 0 ? ranked : [...ranked.filter((t) => priorityTypes.includes(t)), ...ranked.filter((t) => !priorityTypes.includes(t))];
    let result: FactoryResult | null = null;
    for (const type of prioritized) {
      const attempt = generateNextQuestion(bundle, card, stage10Readiness, history, served, { seed, preferredTypes: [type] });
      const kept = attempt.status !== 'no_question_available' ? filter(attempt.question) : null;
      if (kept) {
        result = { ...attempt, question: kept } as FactoryResult;
        break;
      }
    }
    if (!result) {
      const attempt = generateNextQuestion(bundle, card, stage10Readiness, history, served, { seed });
      const kept = attempt.status !== 'no_question_available' ? filter(attempt.question) : null;
      result = kept ? ({ ...attempt, question: kept } as FactoryResult) : NO_QUESTION;
    }
    return result;
  }

  private rankTypesByWeight(headwordId: string, stage: LearningStage, eligible: QuestionType[], rand: () => number): QuestionType[] {
    const remaining = [...eligible];
    const ranked: QuestionType[] = [];
    while (remaining.length > 0) {
      const pick = this.orch.pickNextType(stage, headwordId, remaining, rand) ?? remaining[0]!;
      ranked.push(pick);
      remaining.splice(remaining.indexOf(pick), 1);
    }
    return ranked;
  }

  /** Grades a real answer and forwards it through the full Stage11/12 pipeline (FSRS rating,
   * mastery, intensive progress, confusion graph) -- the SAME event object is what gets
   * persisted, so there is no divergence between what the UI shows and what gets scored. */
  submitAnswer(
    question: GeneratedQuestion,
    card: Card,
    userAnswer: string,
    attemptCount: number,
    hintUsed: boolean,
    responseTimeMs: number
  ): GradedAnswer {
    const bundle = this.getBundle();
    const evaluation = evaluateAnswer(question, userAnswer);
    const feedback = buildFeedback(question, card, evaluation);

    // Stage14-sourced questions (sense-enrichment discrimination/scenario types) carry their own
    // "wrong option" as a plain English word chosen for its MEANING contrast, not as a Pilot50
    // confusion-graph edge -- resolveDistractorHeadwordId matches purely by spelling/definition
    // text, so if that wrong word happens to also be a real Pilot50 headword (e.g. "praise",
    // "construction") it would otherwise get wired into Stage11's confusion graph with an
    // undefined ConfusionKind (Stage11's QUESTION_TYPE_TO_CONFUSION_KIND map only covers its own
    // 12 question types). Skipping distractor resolution here avoids that mismatch without
    // touching Stage11 at all -- the discrimination explanation on screen already explains the
    // wrong option, so no confusion-graph edge is lost in any way the learner would notice.
    const isStage14Sourced = question.provenance.source.includes('stage14.sense_enrichment');
    const selectedDistractor = !isStage14Sourced && !evaluation.correct && evaluation.matchedAccepted === null
      ? resolveDistractorHeadwordId(question, evaluation.normalizedUser || userAnswer, bundle)
      : null;

    // Stage10's LearningEvent lacks answerMode; Stage11/12 require it for rating conservatism,
    // so the Stage12-shaped event is built directly rather than cast from Stage10's narrower one.
    const stage10Event = makeLearningEvent(question, {
      result: evaluation.correct ? 'correct' : 'incorrect',
      userAnswer: evaluation.normalizedUser,
      selectedDistractor,
      responseTimeMs,
      hintUsed,
      attemptCount,
      selfRating: null,
      errorType: null,
    });
    const event: LearningEvent = { ...stage10Event, answerMode: question.answerMode };

    const orchestratorResult = this.practiceMode ? NOT_RECORDED : this.orch.recordAnswer(event.questionId, event, question.sentenceId ?? null, {});

    let feedbackTier: GradedAnswer['feedbackTier'] = 'first_mistake';
    let comparisonExplanation: string | null = null;
    if (!evaluation.correct && selectedDistractor) {
      const edge = Array.from(this.orch.stage11.confusion.values()).find(
        (e) => e.studiedHeadwordId === question.headwordId && e.wrongAnswerHeadwordId === selectedDistractor
      );
      if (edge) {
        if (edge.intensiveFocusActive) feedbackTier = 'persistent_confusion';
        else if (edge.confusionCount >= 2) feedbackTier = 'repeated_confusion';
        if (feedbackTier !== 'first_mistake') {
          const found = Object.values(bundle.explanations).find(
            (e) => (e.a === question.headwordId && e.b === selectedDistractor) || (e.a === selectedDistractor && e.b === question.headwordId)
          );
          comparisonExplanation = found?.text ?? null;
        }
      }
    }

    return { question, evaluation, feedback, feedbackTier, comparisonExplanation, event, orchestratorResult };
  }

  /** Stage10's evaluateAnswer always returns correct:false for answerMode='self_assessment'
   * (e.g. a listening_dictation sentence too long to auto-grade reliably) -- grading such a
   * question is never run through evaluateAnswer at all; the learner's own 1-4 self-rating IS
   * the result, exactly like Stage11's ratingPolicy self-rating path expects. */
  submitSelfRating(question: GeneratedQuestion, selfRating: 1 | 2 | 3 | 4, userAnswer: string | null, responseTimeMs: number): GradedAnswer {
    const stage10Event = makeLearningEvent(question, {
      result: 'self_rated',
      userAnswer,
      selectedDistractor: null,
      responseTimeMs,
      hintUsed: false,
      attemptCount: 1,
      selfRating,
      errorType: null,
    });
    const event: LearningEvent = { ...stage10Event, answerMode: question.answerMode };
    const orchestratorResult = this.practiceMode ? NOT_RECORDED : this.orch.recordAnswer(event.questionId, event, question.sentenceId ?? null, {});
    const feedback: Feedback = {
      correct: selfRating >= 3,
      userAnswer: userAnswer ?? '',
      correctAnswer: question.correctAnswer,
      englishDefinition: null,
      pos: null,
      exampleSentence: null,
      note: null,
    };
    return { question, evaluation: { correct: selfRating >= 3, typoOnly: false, normalizedUser: userAnswer ?? '', matchedAccepted: null }, feedback, feedbackTier: 'first_mistake', comparisonExplanation: null, event, orchestratorResult };
  }

  /** "Skip without revealing the meaning": a genuine pass, not a guess and not a reveal-then-
   * confirm. Routed through Stage11/12 exactly like any other skipped event (Again rating;
   * Stage12's masteryExtensions.skippedCount increments separately from incorrect) -- the only
   * thing specific to this method is that the caller (study.ts) must never render the returned
   * feedback's correctAnswer/definition on screen for a skip. */
  submitSkip(question: GeneratedQuestion, responseTimeMs: number): GradedAnswer {
    const stage10Event = makeLearningEvent(question, {
      result: 'skipped',
      userAnswer: null,
      selectedDistractor: null,
      responseTimeMs,
      hintUsed: false,
      attemptCount: 1,
      selfRating: null,
      errorType: null,
    });
    const event: LearningEvent = { ...stage10Event, answerMode: question.answerMode };
    const orchestratorResult = this.practiceMode ? NOT_RECORDED : this.orch.recordAnswer(event.questionId, event, question.sentenceId ?? null, {});
    const feedback: Feedback = {
      correct: false, userAnswer: '', correctAnswer: question.correctAnswer,
      englishDefinition: null, pos: null, exampleSentence: null, note: null,
    };
    return { question, evaluation: { correct: false, typoOnly: false, normalizedUser: '', matchedAccepted: null }, feedback, feedbackTier: 'first_mistake', comparisonExplanation: null, event, orchestratorResult };
  }
}
