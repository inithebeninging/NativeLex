import { describe, expect, it } from 'vitest';
import { SessionOrchestrator } from '../sessionOrchestrator.js';
import { buildAdaptiveWeightConfig, buildOrchestratorConfig, buildReviewQueueConfig } from '../stage11ConfigLoader.js';
import { startWave, type ChapterSlice, type WaveConfig } from '../curriculum.js';
import { FixedClock } from '../types.js';
import type { LearningEvent } from '../types.js';

function makeEvent(overrides: Partial<LearningEvent>): LearningEvent {
  return {
    questionId: 'q', headwordId: 'bear', senseId: 'candidate', questionType: 'word_to_definition',
    result: 'correct', userAnswer: null, selectedDistractor: null, responseTimeMs: 1000, hintUsed: false,
    attemptCount: 1, answeredAt: Date.now(), selfRating: null, errorType: null, answerMode: 'multiple_choice',
    ...overrides,
  };
}

function makeOrchestrator(clock: FixedClock) {
  return new SessionOrchestrator(clock, {
    orchestratorConfig: buildOrchestratorConfig(),
    adaptiveConfig: buildAdaptiveWeightConfig(),
    queueConfig: buildReviewQueueConfig(),
    dailyLessonGoal: 2,
    learnerUtcOffsetMinutes: 0,
    selectionWindow: 5,
    typeSelection: { consecutiveSameTypeCap: 1 },
  });
}

describe('SessionOrchestrator integration', () => {
  it('recordAnswer forwards to Stage11 and updates extended mastery counters together', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const orch = makeOrchestrator(clock);
    orch.recordAnswer('e1', makeEvent({ result: 'skipped' }), 's1');
    expect(orch.extendedMastery.get('bear::recognition')?.skippedCount).toBe(1);
    expect(orch.stage11.mastery.get('bear::recognition')?.incorrect).toBe(1);
  });

  it('duplicate event ids are rejected by Stage11 and do not double-update extended mastery', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const orch = makeOrchestrator(clock);
    orch.recordAnswer('dup', makeEvent({}), null);
    const before = orch.extendedMastery.get('bear::recognition')?.base.evaluations;
    orch.recordAnswer('dup', makeEvent({}), null);
    const after = orch.extendedMastery.get('bear::recognition')?.base.evaluations;
    expect(before).toBe(after);
  });

  it('confirmWaveWordIfReady only records confirmation when the caller says the readiness bar is met', () => {
    const chapter: ChapterSlice = { chapterIndex: 0, headwordIds: ['bear', 'b', 'c', 'd'] };
    const waveConfig: WaveConfig = { candidateMultiplierDefault: 2, completion: { mode: 'either', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: 40 }, waveNewIntakeTaperStartRatio: 0.6 };
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const orch = makeOrchestrator(clock);
    let wave = startWave('beta600', chapter, 0, 2, new Set(), waveConfig, clock);
    wave = orch.confirmWaveWordIfReady(wave, 'bear', false);
    expect(wave.confirmedHeadwordIds).toHaveLength(0);
    wave = orch.confirmWaveWordIfReady(wave, 'bear', true);
    expect(wave.confirmedHeadwordIds).toEqual(['bear']);
  });

  it('completeLesson increments the daily progress counter', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const orch = makeOrchestrator(clock);
    expect(orch.dailyProgress.lessonsCompletedToday).toBe(0);
    orch.completeLesson();
    expect(orch.dailyProgress.lessonsCompletedToday).toBe(1);
  });

  it('advanceToLocalDate resets the daily progress without carrying debt', () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const orch = makeOrchestrator(clock);
    orch.completeLesson();
    orch.advanceToLocalDate('2026-01-02');
    expect(orch.dailyProgress.lessonsCompletedToday).toBe(0);
    expect(orch.dailyProgress.localDate).toBe('2026-01-02');
  });
});
