/** Optional account sync against public.user_sync (supabase/migrations/0002_user_sync.sql).
 * Pure decision logic over a narrow table interface, so it is unit-tested without a live
 * project. Guests never reach this code: without sign-in the app is localStorage/IndexedDB only.
 *
 * Conflict rule ("updated_at 기준 최신 우선"), using a per-device sync marker (the remote
 * updated_at last synced + a fingerprint of this device's records at that moment, so merely
 * opening the app or re-saving unchanged data never counts as a local change):
 *  - no cloud row                      -> upload
 *  - only this device changed          -> upload
 *  - only the cloud changed            -> download
 *  - both changed / first sync here    -> the later timestamp wins (this device's last save,
 *                                         app.lastSavedAtUtc, vs the row's server updated_at); an
 *                                         EMPTY local notebook never overwrites cloud data
 *  - neither changed                   -> nothing
 * "Upload this device" (force 'push') overwrites the cloud with this device's data. */
import type { AppStateEnvelope } from '../storage/persistence.js';
import type { LevelTestAttempt } from '../storage/levelTestStore.js';

export const USER_SYNC_PAYLOAD_VERSION = 1;

export interface UserSyncPayload {
  payloadVersion: number;
  /** Full local learner state: FSRS cards, graduation (Word Dex is derived from it), waves... */
  app: AppStateEnvelope;
  /** precheckSkippedSenseIds is optional: absent in payloads written before lesson pre-checks. */
  levelTest: { hasTakenLevelTest: boolean; startTier: string; history: LevelTestAttempt[]; precheckSkippedSenseIds?: string[] };
  /** Derived from startTier + content tiers (plus pre-check skips); stored for reference,
   * recomputed on download. */
  skippedSenseIds: string[];
}

export interface UserSyncRow {
  user_id: string;
  payload: UserSyncPayload;
  updated_at: string;
}

export interface UserSyncTable {
  get(userId: string): Promise<UserSyncRow | null>;
  insert(userId: string, payload: UserSyncPayload): Promise<UserSyncRow>;
  /** Applies only if the row's updated_at still equals expectedUpdatedAt; null on conflict. */
  updateIfUnchanged(userId: string, payload: UserSyncPayload, expectedUpdatedAt: string): Promise<UserSyncRow | null>;
  /** Unconditional overwrite (the manual "Upload this device" button). */
  overwrite(userId: string, payload: UserSyncPayload): Promise<UserSyncRow>;
}

/** What this device knew at its last successful sync, per user. */
export interface SyncMarker {
  userId: string;
  remoteUpdatedAt: string;
  /** payloadFingerprint of this device's records right after that sync. */
  localFingerprint: string;
}

/** Fingerprint of the learner records, ignoring the save timestamp. FNV-1a over the JSON. */
export function payloadFingerprint(payload: UserSyncPayload): string {
  const text = JSON.stringify({ ...payload, app: { ...payload.app, lastSavedAtUtc: '' } });
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${text.length}:${h.toString(16)}`;
}

export type SyncOutcome =
  | { action: 'uploaded'; row: UserSyncRow }
  | { action: 'downloaded'; row: UserSyncRow }
  | { action: 'in_sync'; row: UserSyncRow };

export function isEmptyNotebook(payload: UserSyncPayload): boolean {
  const fsrs = payload.app.fsrsCards;
  const fsrsCount = Array.isArray(fsrs) ? fsrs.length : fsrs && typeof fsrs === 'object' ? Object.keys(fsrs).length : 0;
  return fsrsCount === 0 && (payload.app.graduation?.length ?? 0) === 0 && payload.app.lexiconEntries.length === 0 && !payload.levelTest.hasTakenLevelTest;
}

const time = (iso: string): number => new Date(iso).getTime() || 0;

export function decideDirection(local: UserSyncPayload, remote: UserSyncRow, marker: SyncMarker | null): 'upload' | 'download' | 'none' {
  const known = marker && marker.userId === remote.user_id ? marker : null;
  const localChanged = !known || payloadFingerprint(local) !== known.localFingerprint;
  const remoteChanged = !known || remote.updated_at !== known.remoteUpdatedAt;
  if (!localChanged && !remoteChanged) return 'none';
  if (localChanged && !remoteChanged) return 'upload';
  if (!localChanged && remoteChanged) return 'download';
  if (isEmptyNotebook(local)) return 'download';
  if (isEmptyNotebook(remote.payload)) return 'upload';
  return time(local.app.lastSavedAtUtc) > time(remote.updated_at) ? 'upload' : 'download';
}

export async function syncUserState(
  table: UserSyncTable,
  userId: string,
  local: UserSyncPayload,
  marker: SyncMarker | null,
  force: 'push' | null = null,
): Promise<SyncOutcome> {
  if (force === 'push') return { action: 'uploaded', row: await table.overwrite(userId, local) };
  const remote = await table.get(userId);
  if (!remote) return { action: 'uploaded', row: await table.insert(userId, local) };
  const direction = decideDirection(local, remote, marker);
  if (direction === 'none') return { action: 'in_sync', row: remote };
  if (direction === 'download') return { action: 'downloaded', row: remote };
  const pushed = await table.updateIfUnchanged(userId, local, remote.updated_at);
  if (pushed) return { action: 'uploaded', row: pushed };
  // Another device wrote between our read and write: its write is newer, take it.
  const latest = await table.get(userId);
  if (!latest) return { action: 'uploaded', row: await table.insert(userId, local) };
  return { action: 'downloaded', row: latest };
}

/** The marker to store after an outcome is applied; `localAfter` is this device's payload
 * AFTER applying it (a download is re-serialized locally, so fingerprint the local copy). */
export function markerAfter(userId: string, outcome: SyncOutcome, localAfter: UserSyncPayload): SyncMarker {
  return { userId, remoteUpdatedAt: outcome.row.updated_at, localFingerprint: payloadFingerprint(localAfter) };
}
