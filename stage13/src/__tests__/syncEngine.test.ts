import { describe, expect, it } from 'vitest';
import { pullRemoteState, pushLocalState, planGuestMigration, type SyncTable, type LearnerStateRow } from '../sync/syncEngine.js';
import type { AppStateEnvelope } from '../storage/persistence.js';

// A local, in-memory mock of the learner_state table -- NOT a real Supabase project. This
// verifies the push/pull/conflict/migration LOGIC in syncEngine.ts honestly; it is not evidence
// that sync works against a real deployed project, which this environment has no credentials
// for (see Stage13 README "account/sync" section).
function makeMockTable(): { table: SyncTable; rows: Map<string, LearnerStateRow> } {
  const rows = new Map<string, LearnerStateRow>();
  let clock = 0;
  const table: SyncTable = {
    async getRow(userId) {
      return rows.get(userId) ?? null;
    },
    async insertRow({ user_id, schema_version, payload }) {
      const row: LearnerStateRow = { user_id, schema_version, payload, updated_at: String(++clock) };
      rows.set(user_id, row);
      return row;
    },
    async updateRowIfUnchanged(userId, payload, schemaVersion, expectedUpdatedAt) {
      const existing = rows.get(userId);
      if (!existing || existing.updated_at !== expectedUpdatedAt) return null;
      const row: LearnerStateRow = { user_id: userId, schema_version: schemaVersion, payload, updated_at: String(++clock) };
      rows.set(userId, row);
      return row;
    },
  };
  return { table, rows };
}

function makeEnvelope(overrides: Partial<AppStateEnvelope> = {}): AppStateEnvelope {
  return {
    schemaVersion: 'stage13-v1', fsrsCards: [], mastery: [], intensiveProgress: [], confusionGraph: [],
    extendedMastery: [], appliedEventIds: [], waves: [], dailyProgress: {}, lexiconEntries: [],
    settings: { theme: 'system', learnerUtcOffsetMinutes: 0, dailyLessonGoal: 2, ttsEnabled: true },
    lastSavedAtUtc: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('syncEngine: pull/push/conflict', () => {
  it('pulling with no client configured reports no_client, not a crash', async () => {
    const result = await pullRemoteState(null, 'u1');
    expect(result.status).toBe('no_client');
  });

  it('pulling a user with no row yet reports empty', async () => {
    const { table } = makeMockTable();
    const result = await pullRemoteState(table, 'u1');
    expect(result.status).toBe('empty');
  });

  it('the first push for a user (no known remote state) inserts', async () => {
    const { table } = makeMockTable();
    const result = await pushLocalState(table, 'u1', makeEnvelope(), null);
    expect(result.status).toBe('pushed');
  });

  it('a push with the correct expected updated_at succeeds and advances the version', async () => {
    const { table } = makeMockTable();
    const first = await pushLocalState(table, 'u1', makeEnvelope(), null);
    if (first.status !== 'pushed') throw new Error('expected pushed');
    const second = await pushLocalState(table, 'u1', makeEnvelope({ lastSavedAtUtc: 'later' }), first.row.updated_at);
    expect(second.status).toBe('pushed');
  });

  it('a stale push (another device already wrote) is rejected as a conflict, not silently overwritten', async () => {
    const { table } = makeMockTable();
    const first = await pushLocalState(table, 'u1', makeEnvelope(), null);
    if (first.status !== 'pushed') throw new Error('expected pushed');
    // Device A pushes again using the correct version.
    const deviceAPush = await pushLocalState(table, 'u1', makeEnvelope({ lastSavedAtUtc: 'A' }), first.row.updated_at);
    if (deviceAPush.status !== 'pushed') throw new Error('expected pushed');
    // Device B still thinks the OLD version is current (it never pulled Device A's change).
    const deviceBPush = await pushLocalState(table, 'u1', makeEnvelope({ lastSavedAtUtc: 'B' }), first.row.updated_at);
    expect(deviceBPush.status).toBe('conflict');
    // Device A's write must still be intact -- never silently clobbered by B's stale push.
    const latest = await pullRemoteState(table, 'u1');
    if (latest.status !== 'found') throw new Error('expected found');
    expect(latest.row.payload.lastSavedAtUtc).toBe('A');
  });
});

describe('syncEngine: guest -> account migration', () => {
  it('a brand-new account with no remote state adopts the guest progress as its initial state', async () => {
    const { table } = makeMockTable();
    const plan = await planGuestMigration(table, 'new-user');
    expect(plan.decision).toBe('pushed_as_initial');
  });

  it('an account that already has remote state does NOT silently pick a winner', async () => {
    const { table } = makeMockTable();
    await pushLocalState(table, 'existing-user', makeEnvelope(), null);
    const plan = await planGuestMigration(table, 'existing-user');
    expect(plan.decision).toBe('remote_exists_use_remote');
    expect(plan.remoteRow).not.toBeNull();
  });
});
