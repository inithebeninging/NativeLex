/** Stage 11 section 12: storage interface designed for a future IndexedDB adapter. This stage
 * ships only an in-memory implementation + JSON save/restore (as required) -- no IndexedDB
 * code is written yet, but the interface shape is IndexedDB-compatible (async, key-based).
 */
export interface StorageAdapter {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
  delete(key: string): Promise<void>;
}

export class MemoryStorageAdapter implements StorageAdapter {
  private store = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> {
    return this.store.get(key) as T | undefined;
  }
  async set<T>(key: string, value: T): Promise<void> {
    this.store.set(key, value);
  }
  async keys(prefix?: string): Promise<string[]> {
    const all = Array.from(this.store.keys());
    return prefix ? all.filter((k) => k.startsWith(prefix)) : all;
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

export const STORAGE_SCHEMA_VERSION = 'stage11-v1';

export interface PersistedLearnerState {
  schemaVersion: string;
  userId: string;
  fsrsCards: unknown; // FsrsStore.toJSON() output
  mastery: unknown;
  intensiveProgress: unknown;
  confusionGraph: unknown;
  recentQuestionHistory: unknown;
  settings: unknown;
  /** Event ids already applied -- replaying the same event twice (e.g. a retried network sync)
   * must be a no-op, not a double-counted review. */
  appliedEventIds: string[];
  lastSavedAtUtc: string;
}

export function serializeState(partial: Omit<PersistedLearnerState, 'schemaVersion' | 'lastSavedAtUtc'>): PersistedLearnerState {
  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    lastSavedAtUtc: new Date().toISOString(),
    ...partial,
  };
}

export class EventDeduper {
  private applied = new Set<string>();
  constructor(initial: string[] = []) {
    for (const id of initial) this.applied.add(id);
  }
  hasApplied(eventId: string): boolean {
    return this.applied.has(eventId);
  }
  markApplied(eventId: string): void {
    this.applied.add(eventId);
  }
  toArray(): string[] {
    return Array.from(this.applied);
  }
}
