/** Stage 12 section 5: storage. Reuses Stage11's StorageAdapter/MemoryStorageAdapter/
 * EventDeduper verbatim (IndexedDB-shaped interface, in-memory + JSON for this stage) and adds
 * ONLY the new state Stage11 didn't have: wave/chapter progress, daily lesson goal tracking,
 * My Lexicon entries, and the extended mastery counters from masteryExtensions.ts.
 */
export { MemoryStorageAdapter, EventDeduper } from '../../stage11/src/storageInterface.js';
export type { StorageAdapter } from '../../stage11/src/storageInterface.js';

import type { DailyProgress, LexiconEntry, WaveState } from './types.js';
import type { ExtendedAbilityRecord } from './masteryExtensions.js';

export const STAGE12_SCHEMA_VERSION = 'stage12-v1';

export interface ExtendedMasteryRow {
  key: string; // `${headwordId}::${ability}`
  record: ExtendedAbilityRecord;
}

export interface PersistedCurriculumState {
  schemaVersion: string;
  /** Stage11's own serializeState() output -- stored as an opaque passthrough so Stage12 never
   * has to understand or re-derive Stage11's internal shape. */
  stage11State: unknown;
  waves: WaveState[];
  dailyProgress: DailyProgress;
  lexiconEntries: LexiconEntry[];
  extendedMastery: ExtendedMasteryRow[];
  lastSavedAtUtc: string;
}

export function serializeCurriculumState(
  partial: Omit<PersistedCurriculumState, 'schemaVersion' | 'lastSavedAtUtc'>,
  nowIso: string
): PersistedCurriculumState {
  return { schemaVersion: STAGE12_SCHEMA_VERSION, lastSavedAtUtc: nowIso, ...partial };
}
