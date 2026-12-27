-- NativeLex optional account sync (Supabase email/password sign-in). One row per signed-in user; payload is the
-- client's UserSyncPayload (src/sync/userSync.ts): the full local learner state (FSRS,
-- graduation -> Word Dex, waves, lexicon, settings) plus the level-test keys kept in
-- localStorage (hasTakenLevelTest, startTier, history) and the derived skippedSenseIds.
-- updated_at is server-assigned on every write; the client uses it for "latest wins" and for
-- optimistic concurrency (a push names the updated_at it last saw).

create table if not exists public.user_sync (
  user_id uuid primary key references auth.users (id) on delete cascade,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.user_sync enable row level security;

drop policy if exists "user_sync_select_own" on public.user_sync;
create policy "user_sync_select_own" on public.user_sync for select using (auth.uid() = user_id);
drop policy if exists "user_sync_insert_own" on public.user_sync;
create policy "user_sync_insert_own" on public.user_sync for insert with check (auth.uid() = user_id);
drop policy if exists "user_sync_update_own" on public.user_sync;
create policy "user_sync_update_own" on public.user_sync for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "user_sync_delete_own" on public.user_sync;
create policy "user_sync_delete_own" on public.user_sync for delete using (auth.uid() = user_id);

create or replace function public.set_user_sync_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists user_sync_touch_updated_at on public.user_sync;
create trigger user_sync_touch_updated_at
  before insert or update on public.user_sync
  for each row execute function public.set_user_sync_updated_at();
