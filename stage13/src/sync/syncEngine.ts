/** Stage 13: push/pull/migrate logic against the learner_state table (see
 * supabase/migrations/0001_init.sql). Written against a narrow interface (not the full
 * SupabaseClient type) so it can be exercised against a local mock -- there is no real Supabase
 * project connected in this environment, so this logic is verified locally/mocked only (see
 * src/__tests__/syncEngine.test.ts), never reported as verified against a live project.
 */
import type { AppStateEnvelope } from '../storage/persistence.js';

export interface LearnerStateRow {
  user_id: string;
  schema_version: string;
  payload: AppStateEnvelope;
  updated_at: string;
}

export interface SyncTable {
  getRow(userId: string): Promise<LearnerStateRow | null>;
  insertRow(row: Pick<LearnerStateRow, 'user_id' | 'schema_version' | 'payload'>): Promise<LearnerStateRow>;
  /** Conditional update -- must only apply if the row's CURRENT updated_at still equals
   * `expectedUpdatedAt` (optimistic concurrency, mirroring the SQL migration's trigger-backed
   * updated_at column). Returns null if the condition did not hold (conflict). */
  updateRowIfUnchanged(userId: string, payload: AppStateEnvelope, schemaVersion: string, expectedUpdatedAt: string): Promise<LearnerStateRow | null>;
}

export type PushResult = { status: 'pushed'; row: LearnerStateRow } | { status: 'conflict' } | { status: 'no_client' };
export type PullResult = { status: 'found'; row: LearnerStateRow } | { status: 'empty' } | { status: 'no_client' };

export async function pullRemoteState(table: SyncTable | null, userId: string): Promise<PullResult> {
  if (!table) return { status: 'no_client' };
  const row = await table.getRow(userId);
  return row ? { status: 'found', row } : { status: 'empty' };
}

export async function pushLocalState(
  table: SyncTable | null,
  userId: string,
  envelope: AppStateEnvelope,
  knownRemoteUpdatedAt: string | null
): Promise<PushResult> {
  if (!table) return { status: 'no_client' };
  if (knownRemoteUpdatedAt === null) {
    const row = await table.insertRow({ user_id: userId, schema_version: envelope.schemaVersion, payload: envelope });
    return { status: 'pushed', row };
  }
  const row = await table.updateRowIfUnchanged(userId, envelope, envelope.schemaVersion, knownRemoteUpdatedAt);
  return row ? { status: 'pushed', row } : { status: 'conflict' };
}

export type MigrationDecision = 'pushed_as_initial' | 'remote_exists_use_remote' | 'remote_exists_keep_local';

/** First sign-in on a device that already has guest (local-only) progress. If the account has
 * no remote state yet, the guest progress becomes the account's initial state. If the account
 * ALREADY has remote state (e.g. signed in before on another device), this does NOT silently
 * pick a winner -- it reports the situation so the UI can ask the learner, matching "충돌 해결"
 * being an explicit decision, not a guess. */
export async function planGuestMigration(table: SyncTable | null, userId: string): Promise<{ decision: MigrationDecision; remoteRow: LearnerStateRow | null }> {
  if (!table) return { decision: 'remote_exists_keep_local', remoteRow: null };
  const existing = await table.getRow(userId);
  if (!existing) return { decision: 'pushed_as_initial', remoteRow: null };
  return { decision: 'remote_exists_use_remote', remoteRow: existing };
}
