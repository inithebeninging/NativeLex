/** Level-test result, kept in localStorage (no accounts in this app): `hasTakenLevelTest`,
 * `startTier`, and a small history of past attempts. Only the start point lives here --
 * FSRS, graduation and every other learning record stay in the app state and are never touched
 * by taking, skipping or retaking the test. */
import type { LevelTestResult, Tier } from '../../../stage14/src/levelTest/levelTest.js';
import { TIERS } from '../../../stage14/src/levelTest/levelTest.js';

export const LEVEL_TEST_KEYS = {
  taken: 'hasTakenLevelTest',
  startTier: 'startTier',
  history: 'levelTestHistory',
  /** Senses the learner skipped in a lesson pre-check (stage14 levelTest/precheck.ts). */
  precheckSkips: 'precheckSkippedSenseIds',
} as const;
export const DEFAULT_START_TIER: Tier = 'B2_1';
const MAX_HISTORY = 20;

export interface LevelTestAttempt {
  takenAtUtc: string;
  /** null when the learner skipped the test and started from B2_1. */
  result: LevelTestResult | null;
  startTier: Tier;
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // e.g. storage disabled by the browser
  }
}

export function hasTakenLevelTest(store: KeyValueStorage | null = storage()): boolean {
  return store?.getItem(LEVEL_TEST_KEYS.taken) === 'true';
}

export function loadStartTier(store: KeyValueStorage | null = storage()): Tier {
  const t = store?.getItem(LEVEL_TEST_KEYS.startTier);
  return t && (TIERS as readonly string[]).includes(t) ? (t as Tier) : DEFAULT_START_TIER;
}

export function loadLevelTestHistory(store: KeyValueStorage | null = storage()): LevelTestAttempt[] {
  try {
    const raw = store?.getItem(LEVEL_TEST_KEYS.history);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLevelTestAttempt(attempt: LevelTestAttempt, store: KeyValueStorage | null = storage()): void {
  if (!store) return;
  store.setItem(LEVEL_TEST_KEYS.taken, 'true');
  store.setItem(LEVEL_TEST_KEYS.startTier, attempt.startTier);
  store.setItem(LEVEL_TEST_KEYS.history, JSON.stringify([...loadLevelTestHistory(store), attempt].slice(-MAX_HISTORY)));
}

export function loadPrecheckSkips(store: KeyValueStorage | null = storage()): string[] {
  try {
    const raw = store?.getItem(LEVEL_TEST_KEYS.precheckSkips);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** True once a pre-check list was ever written on this device (even an empty, cleared one). */
export function hasPrecheckSkipList(store: KeyValueStorage | null = storage()): boolean {
  return store?.getItem(LEVEL_TEST_KEYS.precheckSkips) != null;
}

/** Adds sense ids to the pre-check skip list (deduplicated); returns the full list. */
export function addPrecheckSkips(senseIds: readonly string[], store: KeyValueStorage | null = storage()): string[] {
  const merged = Array.from(new Set([...loadPrecheckSkips(store), ...senseIds]));
  store?.setItem(LEVEL_TEST_KEYS.precheckSkips, JSON.stringify(merged));
  return merged;
}

export function clearPrecheckSkips(store: KeyValueStorage | null = storage()): void {
  store?.setItem(LEVEL_TEST_KEYS.precheckSkips, JSON.stringify([]));
}

/** Writes level-test keys downloaded by account sync back to localStorage as they were saved on
 * the other device (no new attempt is recorded). An unknown startTier falls back to the default. */
export function restoreLevelTestState(
  state: { hasTakenLevelTest: boolean; startTier: string; history: LevelTestAttempt[]; precheckSkippedSenseIds?: string[] },
  store: KeyValueStorage | null = storage(),
): void {
  if (!store) return;
  // Payloads from older app versions have no pre-check list: keep this device's list then.
  if (Array.isArray(state.precheckSkippedSenseIds)) store.setItem(LEVEL_TEST_KEYS.precheckSkips, JSON.stringify(state.precheckSkippedSenseIds));
  store.setItem(LEVEL_TEST_KEYS.taken, state.hasTakenLevelTest ? 'true' : 'false');
  store.setItem(LEVEL_TEST_KEYS.startTier, (TIERS as readonly string[]).includes(state.startTier) ? state.startTier : DEFAULT_START_TIER);
  store.setItem(LEVEL_TEST_KEYS.history, JSON.stringify((state.history ?? []).slice(-MAX_HISTORY)));
}
