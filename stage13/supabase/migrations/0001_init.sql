-- Stage 13 sync schema. One row per signed-in user holding the FULL serialized learner state
-- (the same AppStateEnvelope shape persisted locally to IndexedDB) -- FSRS cards, mastery,
-- intensive progress, confusion graph, waves, daily progress, My Lexicon entries, settings.
-- No raw question content, no account/billing data, nothing beyond what's needed to resume
-- learning on another device.
--
-- Conflict policy (documented, not hidden): optimistic concurrency via `updated_at`. A push
-- must name the `updated_at` it last pulled; if the row has moved on since (another device
-- pushed first), the push is rejected and the client must pull-merge-retry instead of blindly
-- overwriting. This is last-write-wins AT THE WHOLE-ENVELOPE GRANULARITY, not a field-level
-- CRDT merge -- two devices making unsynced edits between pulls can still have one device's
-- edits lost on conflict (the rejected push), which is the honest tradeoff of this design.
-- Deletion of an entry (e.g. a removed My Lexicon item) propagates naturally because the push
-- always carries the full current envelope, never a partial diff.

create table if not exists public.learner_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  schema_version text not null,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.learner_state enable row level security;

-- RLS: a user can only ever see/write their OWN row. auth.uid() is the signed-in user's id,
-- supplied by Supabase Auth -- never trusted from client-sent data.
create policy "learner_state_select_own"
  on public.learner_state for select
  using (auth.uid() = user_id);

create policy "learner_state_insert_own"
  on public.learner_state for insert
  with check (auth.uid() = user_id);

create policy "learner_state_update_own"
  on public.learner_state for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "learner_state_delete_own"
  on public.learner_state for delete
  using (auth.uid() = user_id);

-- Keeps updated_at monotonic and server-assigned on every write, so the optimistic-concurrency
-- check in src/sync/syncEngine.ts can trust it (a client can never backdate its own row).
create or replace function public.set_learner_state_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists learner_state_touch_updated_at on public.learner_state;
create trigger learner_state_touch_updated_at
  before insert or update on public.learner_state
  for each row execute function public.set_learner_state_updated_at();
