/** UserSyncTable backed by supabase-js against public.user_sync (RLS: own row only). */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { UserSyncPayload, UserSyncRow, UserSyncTable } from './userSync.js';

export function createSupabaseUserSyncTable(client: SupabaseClient): UserSyncTable {
  const table = () => client.from('user_sync');
  return {
    async get(userId) {
      const { data, error } = await table().select('*').eq('user_id', userId).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as UserSyncRow | null) ?? null;
    },
    async insert(userId, payload: UserSyncPayload) {
      const { data, error } = await table().insert({ user_id: userId, payload }).select().single();
      if (error) throw new Error(error.message);
      return data as UserSyncRow;
    },
    async updateIfUnchanged(userId, payload, expectedUpdatedAt) {
      const { data, error } = await table().update({ payload }).eq('user_id', userId).eq('updated_at', expectedUpdatedAt).select();
      if (error) throw new Error(error.message);
      return ((data as UserSyncRow[] | null) ?? [])[0] ?? null;
    },
    async overwrite(userId, payload) {
      const { data, error } = await table().upsert({ user_id: userId, payload }, { onConflict: 'user_id' }).select().single();
      if (error) throw new Error(error.message);
      return data as UserSyncRow;
    },
  };
}
