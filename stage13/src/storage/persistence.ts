/** Stage 13: saves/restores the full learner state (Stage11 FSRS/mastery/intensive/confusion
 * + Stage12 waves/dailyProgress/lexicon/extendedMastery) to/from a StorageAdapter, and
 * exports/imports the same envelope as a downloadable JSON backup (matching the existing
 * app's backup UX).
 *
 * Stage11's LearningOrchestrator intentionally exposes `fsrs` as a readonly FIELD with no
 * "load existing cards into me" method (FsrsStore.fromJSON is a static factory that returns a
 * NEW instance) -- correct encapsulation for normal use, but it means a from-scratch restore
 * has no public API to inject a hydrated store into an already-constructed orchestrator. Rather
 * than modify Stage11, this file does the narrowest possible controlled substitution (one
 * commented cast) immediately after construction, before the orchestrator is handed to any
 * other code. Everything else restores through real public API (constructor param, or
 * Map.set on the already-public Maps).
 */
import { FsrsStore } from '../../../stage11/src/fsrsAdapter.js';
import type { StorageAdapter } from '../../../stage11/src/storageInterface.js';
import { SessionOrchestrator, type SessionOrchestratorOptions } from '../../../stage12/src/sessionOrchestrator.js';
import type { WaveState, LexiconEntry, Clock } from '../../../stage12/src/types.js';

const STATE_KEY = 'nativelex-app-state-v1';
export const SCHEMA_VERSION = 'stage13-v1';

export interface SerializedConfusionEdge {
  id: string;
  studiedHeadwordId: string;
  wrongAnswerHeadwordId: string;
  senseId: string | null;
  pos: string | null;
  kind: string;
  questionTypes: string[];
  confusionCount: number;
  lastConfusedAt: number | null;
  recentCorrectDiscriminations: number;
  intensity: number;
  intensiveFocusActive: boolean;
}

export interface AppSettings {
  theme: 'light' | 'dark' | 'system';
  learnerUtcOffsetMinutes: number;
  dailyLessonGoal: number;
  ttsEnabled: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  learnerUtcOffsetMinutes: -new Date().getTimezoneOffset(),
  dailyLessonGoal: 2,
  ttsEnabled: true,
};

export interface AppStateEnvelope {
  schemaVersion: string;
  fsrsCards: unknown;
  mastery: Array<{ key: string; record: unknown }>;
  intensiveProgress: Array<{ key: string; record: unknown }>;
  confusionGraph: SerializedConfusionEdge[];
  extendedMastery: Array<{ key: string; record: unknown }>;
  appliedEventIds: string[];
  waves: WaveState[];
  dailyProgress: unknown;
  lexiconEntries: LexiconEntry[];
  settings: AppSettings;
  lastSavedAtUtc: string;
  /** headwordIds already given a conditional-production prompt, per waveId (Stage14) -- optional
   * so older/test-constructed envelopes without it still satisfy this type; absent just means
   * none recorded yet (equivalent to an empty array, never an error -- see
   * buildOrchestratorFromEnvelope). */
  producedThisWave?: Array<{ waveId: string; headwordIds: string[] }>;
  /** Mastery-graduation state per headword (Stage14) -- same "absent means none yet"
   * compatibility as producedThisWave. */
  graduation?: Array<{ headwordId: string; state: unknown }>;
  /** headwordIds introduced in the immediately preceding lesson, per waveId (Stage14) -- feeds
   * cumulative_review's 'recent_lesson' source. Same "absent means none yet" compatibility. */
  lastLessonIntroducedByWave?: Array<{ waveId: string; headwordIds: string[] }>;
  /** Headwords recently answered incorrectly, cross-wave (Stage14) -- feeds cumulative_review's
   * 'long_term_or_wrong' source. Same "absent means none yet" compatibility. */
  recentlyWrongHeadwordIds?: string[];
  /** Headwords whose intro screen the learner has actually been shown. Absent in older saves,
   * which could mark a word "introduced" without ever showing it -- those words then simply get
   * their intro the next time they come up. */
  taughtHeadwordIds?: string[];
  /** Per word, the example sentences already shown in questions, oldest first (Stage14
   * slotQuestions.ts uses it to give each question a different example). Absent means none yet. */
  usedExampleKeysByWord?: Array<{ headwordId: string; keys: string[] }>;
  /** Where the main path starts (chapter index), when the learner moved it to their level-test
   * level. Absent means chapter 1 (0). */
  pathStartChapterIndex?: number;
}

export function serializeAppState(
  orch: SessionOrchestrator,
  waves: WaveState[],
  lexiconEntries: LexiconEntry[],
  settings: AppSettings,
  nowIso: string,
  producedThisWave: Array<{ waveId: string; headwordIds: string[] }> = [],
  graduation: Array<{ headwordId: string; state: unknown }> = [],
  lastLessonIntroducedByWave: Array<{ waveId: string; headwordIds: string[] }> = [],
  recentlyWrongHeadwordIds: string[] = [],
  taughtHeadwordIds: string[] = [],
  usedExampleKeysByWord: Array<{ headwordId: string; keys: string[] }> = []
): AppStateEnvelope {
  const confusionGraph: SerializedConfusionEdge[] = Array.from(orch.stage11.confusion.values()).map((e) => ({
    ...e,
    questionTypes: Array.from(e.questionTypes),
  }));
  return {
    schemaVersion: SCHEMA_VERSION,
    fsrsCards: orch.stage11.fsrs.toJSON(),
    mastery: Array.from(orch.stage11.mastery.entries()).map(([key, record]) => ({ key, record })),
    intensiveProgress: Array.from(orch.stage11.intensive.entries()).map(([key, record]) => ({ key, record })),
    confusionGraph,
    extendedMastery: Array.from(orch.extendedMastery.entries()).map(([key, record]) => ({ key, record })),
    appliedEventIds: orch.appliedEventIds(),
    waves,
    dailyProgress: orch.dailyProgress,
    lexiconEntries,
    settings,
    lastSavedAtUtc: nowIso,
    producedThisWave,
    graduation,
    lastLessonIntroducedByWave,
    recentlyWrongHeadwordIds,
    taughtHeadwordIds,
    usedExampleKeysByWord,
  };
}

export async function saveAppState(adapter: StorageAdapter, envelope: AppStateEnvelope): Promise<void> {
  await adapter.set(STATE_KEY, envelope);
}

export async function loadRawAppState(adapter: StorageAdapter): Promise<AppStateEnvelope | undefined> {
  return adapter.get<AppStateEnvelope>(STATE_KEY);
}

export interface RestoredApp {
  orch: SessionOrchestrator;
  waves: WaveState[];
  lexiconEntries: LexiconEntry[];
  settings: AppSettings;
  producedThisWave: Array<{ waveId: string; headwordIds: string[] }>;
  graduation: Array<{ headwordId: string; state: unknown }>;
  lastLessonIntroducedByWave: Array<{ waveId: string; headwordIds: string[] }>;
  recentlyWrongHeadwordIds: string[];
  taughtHeadwordIds: string[];
  usedExampleKeysByWord: Array<{ headwordId: string; keys: string[] }>;
}

/** Builds a fresh SessionOrchestrator and hydrates it from a saved/restored envelope. */
export function buildOrchestratorFromEnvelope(clock: Clock, options: SessionOrchestratorOptions, envelope: AppStateEnvelope | undefined): RestoredApp {
  const orch = new SessionOrchestrator(clock, options, envelope?.appliedEventIds ?? []);
  if (!envelope) {
    return { orch, waves: [], lexiconEntries: [], settings: DEFAULT_SETTINGS, producedThisWave: [], graduation: [], lastLessonIntroducedByWave: [], recentlyWrongHeadwordIds: [], taughtHeadwordIds: [], usedExampleKeysByWord: [] };
  }

  // Controlled substitution -- see file header. Done once, immediately, before any other code
  // touches `orch`.
  (orch.stage11 as unknown as { fsrs: FsrsStore }).fsrs = FsrsStore.fromJSON(clock, options.orchestratorConfig.requestRetention, envelope.fsrsCards);

  orch.stage11.mastery.clear();
  for (const { key, record } of envelope.mastery) orch.stage11.mastery.set(key, record as never);

  orch.stage11.intensive.clear();
  for (const { key, record } of envelope.intensiveProgress) orch.stage11.intensive.set(key, record as never);

  orch.stage11.confusion.clear();
  for (const e of envelope.confusionGraph) {
    orch.stage11.confusion.set(e.id, { ...e, questionTypes: new Set(e.questionTypes) } as never);
  }

  orch.extendedMastery.clear();
  for (const { key, record } of envelope.extendedMastery) orch.extendedMastery.set(key, record as never);

  orch.dailyProgress = envelope.dailyProgress as never;

  return {
    orch,
    waves: envelope.waves,
    lexiconEntries: envelope.lexiconEntries,
    settings: envelope.settings,
    producedThisWave: envelope.producedThisWave ?? [],
    graduation: envelope.graduation ?? [],
    lastLessonIntroducedByWave: envelope.lastLessonIntroducedByWave ?? [],
    recentlyWrongHeadwordIds: envelope.recentlyWrongHeadwordIds ?? [],
    taughtHeadwordIds: envelope.taughtHeadwordIds ?? [],
    usedExampleKeysByWord: envelope.usedExampleKeysByWord ?? [],
  };
}

export interface BackupFile {
  format: 'nativelex-backup';
  version: 2;
  exportedAt: string;
  data: AppStateEnvelope;
}

export function exportBackup(envelope: AppStateEnvelope): BackupFile {
  return { format: 'nativelex-backup', version: 2, exportedAt: new Date().toISOString(), data: envelope };
}

export class BackupValidationError extends Error {}

/** Validates a backup file's SHAPE before it is ever handed to buildOrchestratorFromEnvelope --
 * a malformed/foreign file must fail loudly, not silently corrupt local state. */
export function validateBackup(value: unknown): AppStateEnvelope {
  if (!value || typeof value !== 'object') throw new BackupValidationError('Not a valid backup file.');
  const v = value as Record<string, unknown>;
  if (v.format !== 'nativelex-backup' || v.version !== 2) throw new BackupValidationError('Choose a NativeLex V2 backup.');
  const data = v.data as Record<string, unknown> | undefined;
  if (!data || data.schemaVersion !== SCHEMA_VERSION) throw new BackupValidationError('Backup schema version does not match this app version.');
  if (!Array.isArray(data.mastery) || !Array.isArray(data.intensiveProgress) || !Array.isArray(data.confusionGraph) || !Array.isArray(data.extendedMastery) || !Array.isArray(data.appliedEventIds) || !Array.isArray(data.waves) || !Array.isArray(data.lexiconEntries)) {
    throw new BackupValidationError('Backup is missing required fields.');
  }
  return data as unknown as AppStateEnvelope;
}
