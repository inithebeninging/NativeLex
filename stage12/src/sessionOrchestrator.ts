/** Stage 12: the single entry point tying the Stage11 LearningOrchestrator (FSRS/mastery/
 * intensive/confusion, reused verbatim) together with Stage12's own curriculum/lexicon/
 * question-selection layers. Browser-safe: no fs, only an injected Clock.
 */
import { LearningOrchestrator, type OrchestratorConfig } from '../../stage11/src/learningOrchestrator.js';
import { emptyAbilityRecord } from '../../stage11/src/masteryTracker.js';
import type { AdaptiveWeightConfig } from '../../stage11/src/adaptivePractice.js';
import type { ReviewQueueConfig } from '../../stage11/src/reviewQueue.js';
import { emptyExtendedRecord, applyEvaluationExtended, effectiveConfidence, type ExtendedAbilityRecord } from './masteryExtensions.js';
import { createSelectionHistory, recordSelection, pickQuestionTypeWithDedup, type SelectionHistory, type TypeSelectionConfig } from './questionSelection.js';
import { localDateKey } from './localDate.js';
import * as curriculum from './curriculum.js';
import type { Clock, DailyProgress, LearningEvent, LearningStage, MasteryAbility, QuestionType, WaveState } from './types.js';

export interface SessionOrchestratorOptions {
  orchestratorConfig: OrchestratorConfig;
  adaptiveConfig: AdaptiveWeightConfig;
  queueConfig: ReviewQueueConfig;
  dailyLessonGoal: number;
  learnerUtcOffsetMinutes: number;
  selectionWindow: number;
  typeSelection: TypeSelectionConfig;
}

export class SessionOrchestrator {
  readonly stage11: LearningOrchestrator;
  readonly extendedMastery = new Map<string, ExtendedAbilityRecord>();
  readonly selectionHistory: SelectionHistory;
  dailyProgress: DailyProgress;

  constructor(
    private clock: Clock,
    private readonly options: SessionOrchestratorOptions,
    appliedEventIds: string[] = []
  ) {
    this.stage11 = new LearningOrchestrator(clock, options.orchestratorConfig, appliedEventIds);
    this.selectionHistory = createSelectionHistory(options.selectionWindow);
    this.dailyProgress = curriculum.startDailyProgress(localDateKey(clock.now(), options.learnerUtcOffsetMinutes), options.dailyLessonGoal);
  }

  private extendedKey(headwordId: string, ability: MasteryAbility): string {
    return `${headwordId}::${ability}`;
  }

  private getOrInitExtended(headwordId: string, ability: MasteryAbility, contentAvailable: boolean): ExtendedAbilityRecord {
    const key = this.extendedKey(headwordId, ability);
    let rec = this.extendedMastery.get(key);
    if (!rec) {
      rec = emptyExtendedRecord(emptyAbilityRecord(ability, contentAvailable));
      this.extendedMastery.set(key, rec);
    }
    return rec;
  }

  /** Picks the next question type for a word, applying Stage11's ability weights PLUS
   * Stage12's type-dedup/consecutive-cap fix (see questionSelection.ts). */
  pickNextType(stage: LearningStage, headwordId: string, eligibleTypes: QuestionType[], rand: () => number): QuestionType | null {
    const masteryByAbility: Partial<Record<MasteryAbility, import('../../stage11/src/masteryTracker.js').AbilityRecord>> = {};
    for (const ability of Object.keys(this.options.orchestratorConfig.abilityQuestionTypeMapping) as MasteryAbility[]) {
      const rec = this.stage11.mastery.get(this.extendedKey(headwordId, ability));
      if (rec) masteryByAbility[ability] = rec;
    }
    const activeConfusions = Array.from(this.stage11.confusion.values()).filter((e) => e.studiedHeadwordId === headwordId);
    return pickQuestionTypeWithDedup(stage, masteryByAbility, activeConfusions, eligibleTypes, this.selectionHistory, this.options.adaptiveConfig, this.options.typeSelection, rand);
  }

  /** Records one answered question: forwards to Stage11 (FSRS/mastery/intensive/confusion,
   * unmodified), updates Stage12's extended counters (skip vs incorrect, non-MCQ evidence), and
   * updates the word/sentence/type selection-history windows. */
  recordAnswer(
    eventId: string,
    event: LearningEvent,
    sentenceKey: string | null,
    contentAvailabilityByAbility: Partial<Record<MasteryAbility, boolean>> = {}
  ): ReturnType<LearningOrchestrator['processEvent']> {
    const result = this.stage11.processEvent(eventId, event, contentAvailabilityByAbility);
    if (result.applied) {
      for (const ability of this.stage11.abilitiesForType(event.questionType)) {
        const contentAvailable = contentAvailabilityByAbility[ability] ?? true;
        const existing = this.getOrInitExtended(event.headwordId, ability, contentAvailable);
        this.extendedMastery.set(this.extendedKey(event.headwordId, ability), applyEvaluationExtended(existing, event, this.options.orchestratorConfig.mastery));
      }
      recordSelection(this.selectionHistory, event.headwordId, sentenceKey, event.questionType);
    }
    return result;
  }

  effectiveAbilityConfidence(headwordId: string, ability: MasteryAbility) {
    const rec = this.extendedMastery.get(this.extendedKey(headwordId, ability));
    if (!rec) return 'unavailable' as const;
    return effectiveConfidence(rec, ability);
  }

  /** Called when the caller determines a wave's introduced word has reached the configured
   * confirmation readiness -- kept external (not auto-detected here) since readiness rank
   * comparison belongs to the caller's own eligibility logic (mirrors Stage10's
   * readinessPolicy, not duplicated into Stage12). */
  confirmWaveWordIfReady(wave: WaveState, headwordId: string, meetsConfirmationBar: boolean): WaveState {
    if (!meetsConfirmationBar) return wave;
    return curriculum.recordConfirmed(wave, headwordId);
  }

  advanceToLocalDate(currentLocalDate: string): void {
    this.dailyProgress = curriculum.syncToLocalDate(this.dailyProgress, currentLocalDate, this.dailyProgress.dailyLessonGoal);
  }

  completeLesson(): void {
    this.dailyProgress = curriculum.recordLessonCompleted(this.dailyProgress, this.clock.now().toISOString());
  }

  appliedEventIds(): string[] {
    return this.stage11.appliedEventIds();
  }
}
