/** Stage 11 orchestrator: wires FSRS, intensive learning, mastery tracking, and the confusion
 * graph together around a single processEvent() entry point, reusing Stage10's LearningEvent
 * shape as the sole input. Duplicate event ids are rejected via EventDeduper before anything
 * else is touched.
 */
import { FsrsStore, Rating, type FsrsRating } from './fsrsAdapter.js';
import { mapEventToRating, type ResponseTimeBaseline } from './ratingPolicy.js';
import {
  applyEvaluation,
  emptyAbilityRecord,
  type AbilityRecord,
  type MasteryPolicy,
  DEFAULT_MASTERY_POLICY,
} from './masteryTracker.js';
import {
  recordConfusion,
  recordSuccessfulDiscrimination,
  type ConfusionEdge,
  type ConfusionTriggerConfig,
  DEFAULT_TRIGGER,
} from './confusionGraph.js';
import {
  recordExposure,
  startIntensiveProgress,
  type IntensiveProgress,
  type IntensiveSessionConfig,
  DEFAULT_INTENSIVE_CONFIG,
} from './intensiveLearning.js';
import { EventDeduper } from './storageInterface.js';
import type { Clock, ConfusionKind, LearningEvent, MasteryAbility, QuestionType, ReadinessState } from './types.js';

const QUESTION_TYPE_TO_CONFUSION_KIND: Record<QuestionType, ConfusionKind> = {
  word_to_definition: 'semantic',
  definition_to_word: 'semantic',
  word_to_korean_gloss: 'semantic',
  listening_word_choice: 'pronunciation',
  spelling_confusion: 'spelling',
  context_meaning_choice: 'semantic',
  context_blank: 'semantic',
  inflection_blank: 'inflection',
  collocation_choice: 'semantic',
  chunk_blank: 'semantic',
  sentence_reassembly: 'semantic',
  listening_dictation: 'pronunciation',
};

export interface OrchestratorConfig {
  abilityQuestionTypeMapping: Record<MasteryAbility, QuestionType[]>;
  intensive: IntensiveSessionConfig;
  mastery: MasteryPolicy;
  confusionTrigger: ConfusionTriggerConfig;
  requestRetention: number;
  minSamplesForTimeSignal: number;
}

export class LearningOrchestrator {
  readonly fsrs: FsrsStore;
  readonly mastery = new Map<string, AbilityRecord>(); // key: headwordId::ability
  readonly intensive = new Map<string, IntensiveProgress>(); // key: headwordId
  readonly confusion = new Map<string, ConfusionEdge>();
  private readonly deduper: EventDeduper;
  private readonly responseTimeSamples = new Map<QuestionType, number[]>();
  /** Guards against counting a SECOND FSRS review for the same word on the same calendar day --
   * even if an intensive block completes mid-session and a later same-day event would otherwise
   * fall into the "normal post-intensive review" branch. Prevents same-day repetition from being
   * recorded as if real time-based forgetting/recall had occurred twice. */
  private readonly lastForwardedDateByWord = new Map<string, string>();

  constructor(
    private clock: Clock,
    private config: OrchestratorConfig,
    appliedEventIds: string[] = []
  ) {
    this.fsrs = new FsrsStore(clock, config.requestRetention);
    this.deduper = new EventDeduper(appliedEventIds);
  }

  private masteryKey(headwordId: string, ability: MasteryAbility): string {
    return `${headwordId}::${ability}`;
  }

  abilitiesForType(type: QuestionType): MasteryAbility[] {
    const out: MasteryAbility[] = [];
    for (const [ability, types] of Object.entries(this.config.abilityQuestionTypeMapping) as Array<[MasteryAbility, QuestionType[]]>) {
      if (types.includes(type)) out.push(ability);
    }
    return out;
  }

  getOrInitMastery(headwordId: string, ability: MasteryAbility, contentAvailable: boolean): AbilityRecord {
    const key = this.masteryKey(headwordId, ability);
    let rec = this.mastery.get(key);
    if (!rec) {
      rec = emptyAbilityRecord(ability, contentAvailable);
      this.mastery.set(key, rec);
    }
    return rec;
  }

  getOrInitIntensive(headwordId: string): IntensiveProgress {
    let p = this.intensive.get(headwordId);
    if (!p) {
      p = startIntensiveProgress(headwordId);
      this.intensive.set(headwordId, p);
    }
    return p;
  }

  private responseTimeBaseline(type: QuestionType): ResponseTimeBaseline | undefined {
    const samples = this.responseTimeSamples.get(type);
    if (!samples || samples.length === 0) return undefined;
    const sorted = [...samples].sort((a, b) => a - b);
    const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
    return { questionType: type, sampleCount: sorted.length, p50Ms: pick(0.5), p85Ms: pick(0.85) };
  }

  /** Main entry point. Returns what happened, for test/simulation introspection. */
  processEvent(
    eventId: string,
    event: LearningEvent,
    contentAvailabilityByAbility: Partial<Record<MasteryAbility, boolean>> = {}
  ): { applied: boolean; fsrsRating: FsrsRating | null; forwardedToFsrs: boolean; readiness: ReadinessState } {
    if (this.deduper.hasApplied(eventId)) {
      return { applied: false, fsrsRating: null, forwardedToFsrs: false, readiness: this.getOrInitIntensive(event.headwordId).readiness };
    }
    this.deduper.markApplied(eventId);

    if (event.responseTimeMs !== null) {
      const arr = this.responseTimeSamples.get(event.questionType) ?? [];
      arr.push(event.responseTimeMs);
      this.responseTimeSamples.set(event.questionType, arr);
    }

    for (const ability of this.abilitiesForType(event.questionType)) {
      const existing = this.getOrInitMastery(event.headwordId, ability, contentAvailabilityByAbility[ability] ?? true);
      this.mastery.set(this.masteryKey(event.headwordId, ability), applyEvaluation(existing, event, this.config.mastery));
    }

    const correct = event.result === 'correct';
    if (!correct && event.selectedDistractor) {
      recordConfusion(
        this.confusion,
        event.headwordId,
        event.selectedDistractor,
        QUESTION_TYPE_TO_CONFUSION_KIND[event.questionType],
        event.questionType,
        event.senseId,
        null,
        this.clock.now().getTime()
      );
    } else if (correct && event.selectedDistractor) {
      recordSuccessfulDiscrimination(
        this.confusion,
        event.headwordId,
        event.selectedDistractor,
        QUESTION_TYPE_TO_CONFUSION_KIND[event.questionType],
        this.config.confusionTrigger
      );
    }

    const intensiveProgress = this.getOrInitIntensive(event.headwordId);
    let forwardedToFsrs = false;
    let fsrsRating: FsrsRating | null = null;
    const today = this.clock.now().toISOString().slice(0, 10);
    const alreadyForwardedToday = this.lastForwardedDateByWord.get(event.headwordId) === today;

    if (!intensiveProgress.completed) {
      const step = recordExposure(intensiveProgress, correct, this.config.intensive);
      this.intensive.set(event.headwordId, step.progress);
      if (step.shouldForwardToFsrs && !alreadyForwardedToday) {
        fsrsRating = mapEventToRating(event, { baseline: this.responseTimeBaseline(event.questionType), minSamplesForTimeSignal: this.config.minSamplesForTimeSignal });
        this.fsrs.applyRating(event.headwordId, event.senseId, fsrsRating);
        forwardedToFsrs = true;
        this.lastForwardedDateByWord.set(event.headwordId, today);
      }
    } else if (!alreadyForwardedToday) {
      fsrsRating = mapEventToRating(event, { baseline: this.responseTimeBaseline(event.questionType), minSamplesForTimeSignal: this.config.minSamplesForTimeSignal });
      this.fsrs.applyRating(event.headwordId, event.senseId, fsrsRating);
      forwardedToFsrs = true;
      this.lastForwardedDateByWord.set(event.headwordId, today);
      // post-intensive: a successful long-term review is the signal that promotes a word all
      // the way to 'review_ready' (vs. the intensive block itself only reaching 'usage_ready').
      if (correct && intensiveProgress.readiness === 'usage_ready') {
        this.intensive.set(event.headwordId, { ...intensiveProgress, readiness: 'review_ready' });
      }
    }

    return { applied: true, fsrsRating, forwardedToFsrs, readiness: this.intensive.get(event.headwordId)!.readiness };
  }

  appliedEventIds(): string[] {
    return this.deduper.toArray();
  }
}

export { Rating };
