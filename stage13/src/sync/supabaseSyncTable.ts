/** Stage 13: the REAL SyncTable implementation, backed by Supabase's JS client against the
 * learner_state table from supabase/migrations/0001_init.sql. The pure merge/conflict logic in
 * syncEngine.ts never touches this file's types directly -- it only depends on the SyncTable
 * interface, so it can be tested without a live project.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppStateEnvelope } from '../storage/persistence.js';
import type { LearnerStateRow, SyncTable } from './syncEngine.js';

export function createSupabaseSyncTable(client: SupabaseClient): SyncTable {
  return {
    async getRow(userId) {
      const { data, error } = await client.from('learner_state').select('*').eq('user_id', userId).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as LearnerStateRow | null) ?? null;
    },
    async insertRow({ user_id, schema_version, payload }) {
      const { data, error } = await client.from('learner_state').insert({ user_id, schema_version, payload }).select().single();
      if (error) throw new Error(error.message);
      return data as LearnerStateRow;
    },
    async updateRowIfUnchanged(userId: string, payload: AppStateEnvelope, schemaVersion: string, expectedUpdatedAt: string) {
      const { data, error } = await client
        .from('learner_state')
        .update({ payload, schema_version: schemaVersion })
        .eq('user_id', userId)
        .eq('updated_at', expectedUpdatedAt)
        .select();
      if (error) throw new Error(error.message);
      const rows = (data as LearnerStateRow[] | null) ?? [];
      return rows[0] ?? null;
    },
  };
}
