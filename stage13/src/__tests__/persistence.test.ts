import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDbStorageAdapter } from '../storage/indexedDb.js';
import {
  serializeAppState, saveAppState, loadRawAppState, buildOrchestratorFromEnvelope,
  exportBackup, validateBackup, DEFAULT_SETTINGS, BackupValidationError,
} from '../storage/persistence.js';
import { SessionOrchestrator, type SessionOrchestratorOptions } from '../../../stage12/src/sessionOrchestrator.js';
import { FixedClock } from '../../../stage12/src/types.js';
import { DEFAULT_INTENSIVE_CONFIG } from '../../../stage11/src/intensiveLearning.js';
import { DEFAULT_MASTERY_POLICY } from '../../../stage11/src/masteryTracker.js';
import { DEFAULT_TRIGGER } from '../../../stage11/src/confusionGraph.js';
import { DEFAULT_QUEUE_CONFIG } from '../../../stage11/src/reviewQueue.js';
import type { LearningEvent, MasteryAbility, QuestionType } from '../../../stage12/src/types.js';

const ABILITY_MAPPING: Record<MasteryAbility, QuestionType[]> = {
  recognition: ['word_to_definition'], active_recall: ['definition_to_word'], spelling: ['spelling_confusion'],
  listening: ['listening_word_choice'], contextual_usage: ['context_blank'], collocation_chunk: ['collocation_choice'],
  semantic_distinction: ['context_meaning_choice'],
};

function makeOptions(): SessionOrchestratorOptions {
  return {
    orchestratorConfig: { abilityQuestionTypeMapping: ABILITY_MAPPING, intensive: DEFAULT_INTENSIVE_CONFIG, mastery: DEFAULT_MASTERY_POLICY, confusionTrigger: DEFAULT_TRIGGER, requestRetention: 0.9, minSamplesForTimeSignal: 5 },
    adaptiveConfig: { abilityQuestionTypeMapping: ABILITY_MAPPING, initialAbilityWeights: { new: { recognition: 1 }, learning: { recognition: 1 }, advanced: { recognition: 1 } }, lowMasteryBoostFactor: 1.5, confusionBoostFactor: 1.8, recentOveruseDecay: 0.7, explorationFloor: 2 },
    queueConfig: DEFAULT_QUEUE_CONFIG,
    dailyLessonGoal: 2,
    learnerUtcOffsetMinutes: 0,
    selectionWindow: 5,
    typeSelection: { consecutiveSameTypeCap: 1 },
  };
}

function makeEvent(overrides: Partial<LearningEvent>): LearningEvent {
  return {
    questionId: 'q', headwordId: 'bear', senseId: 'candidate', questionType: 'word_to_definition',
    result: 'correct', userAnswer: null, selectedDistractor: null, responseTimeMs: 1000, hintUsed: false,
    attemptCount: 1, answeredAt: Date.now(), selfRating: null, errorType: null, answerMode: 'multiple_choice',
    ...overrides,
  };
}

describe('IndexedDbStorageAdapter (real IndexedDB, fake-indexeddb polyfill)', () => {
  it('round-trips get/set/keys/delete', async () => {
    const adapter = new IndexedDbStorageAdapter();
    await adapter.set('a', { x: 1 });
    await adapter.set('b', { x: 2 });
    expect(await adapter.get('a')).toEqual({ x: 1 });
    expect((await adapter.keys()).sort()).toEqual(['a', 'b']);
    await adapter.delete('a');
    expect(await adapter.get('a')).toBeUndefined();
  });
});

describe('persistence: serialize -> save -> load -> hydrate round-trip', () => {
  it('a fresh orchestrator with real activity survives a full save/restore cycle', async () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const options = makeOptions();
    const orch = new SessionOrchestrator(clock, options);
    orch.recordAnswer('e1', makeEvent({ result: 'incorrect', selectedDistractor: 'bare', questionType: 'spelling_confusion' }), null);
    orch.recordAnswer('e2', makeEvent({}), null);

    const envelope = serializeAppState(orch, [], [], DEFAULT_SETTINGS, clock.now().toISOString());
    const adapter = new IndexedDbStorageAdapter();
    await saveAppState(adapter, envelope);
    const loaded = await loadRawAppState(adapter);
    expect(loaded).toBeDefined();

    const restored = buildOrchestratorFromEnvelope(clock, options, loaded);
    expect(restored.orch.stage11.mastery.get('bear::recognition')?.evaluations).toBe(
      orch.stage11.mastery.get('bear::recognition')?.evaluations
    );
    expect(restored.orch.stage11.fsrs.get('bear', 'candidate')?.fsrsCard.reps).toBe(
      orch.stage11.fsrs.get('bear', 'candidate')?.fsrsCard.reps
    );
    expect(restored.orch.stage11.confusion.size).toBe(orch.stage11.confusion.size);

    // Duplicate-event replay must still be rejected after restore -- the deduper state travelled too.
    const replay = restored.orch.recordAnswer('e1', makeEvent({ result: 'incorrect', selectedDistractor: 'bare', questionType: 'spelling_confusion' }), null);
    expect(replay.applied).toBe(false);
  });

  it('remembers which words were really introduced, and treats an older save without that list as "none yet"', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const orch = new SessionOrchestrator(clock, makeOptions());
    const envelope = serializeAppState(orch, [], [], DEFAULT_SETTINGS, clock.now().toISOString(), [], [], [], [], ['bear', 'coin']);
    expect(buildOrchestratorFromEnvelope(clock, makeOptions(), envelope).taughtHeadwordIds).toEqual(['bear', 'coin']);
    const { taughtHeadwordIds: _omitted, ...legacy } = envelope;
    expect(buildOrchestratorFromEnvelope(clock, makeOptions(), legacy as typeof envelope).taughtHeadwordIds).toEqual([]);
  });

  it('a first-ever load (no saved envelope) produces a clean empty orchestrator, not a crash', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const restored = buildOrchestratorFromEnvelope(clock, makeOptions(), undefined);
    expect(restored.orch.stage11.mastery.size).toBe(0);
    expect(restored.waves).toEqual([]);
  });
});

describe('backup export/validate', () => {
  it('exportBackup + validateBackup round-trips through JSON', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const orch = new SessionOrchestrator(clock, makeOptions());
    orch.recordAnswer('e1', makeEvent({}), null);
    const envelope = serializeAppState(orch, [], [], DEFAULT_SETTINGS, clock.now().toISOString());
    const file = exportBackup(envelope);
    const roundtripped = JSON.parse(JSON.stringify(file));
    const validated = validateBackup(roundtripped);
    expect(validated.schemaVersion).toBe(envelope.schemaVersion);
  });

  it('rejects a foreign/malformed file instead of silently accepting it', () => {
    expect(() => validateBackup({ format: 'something-else' })).toThrow(BackupValidationError);
    expect(() => validateBackup({ format: 'nativelex-backup', version: 2, data: { schemaVersion: 'stage13-v1' } })).toThrow(BackupValidationError);
  });
});
