import { describe, expect, it } from 'vitest';
import { syncUserState, markerAfter, payloadFingerprint, type UserSyncPayload, type UserSyncRow, type UserSyncTable } from '../sync/userSync.js';
import { restoreLevelTestState, hasTakenLevelTest, loadStartTier, loadLevelTestHistory } from '../storage/levelTestStore.js';
import type { AppStateEnvelope } from '../storage/persistence.js';

// In-memory stand-in for public.user_sync (server-assigned, increasing updated_at).
function mockTable(): { table: UserSyncTable; rows: Map<string, UserSyncRow>; bump: (userId: string, payload: UserSyncPayload) => void } {
  const rows = new Map<string, UserSyncRow>();
  let t = Date.parse('2026-12-27T00:00:00Z');
  const stamp = () => new Date((t += 60_000)).toISOString();
  const write = (user_id: string, payload: UserSyncPayload) => {
    const row = { user_id, payload, updated_at: stamp() };
    rows.set(user_id, row);
    return row;
  };
  return {
    rows,
    bump: write,
    table: {
      async get(userId) { return rows.get(userId) ?? null; },
      async insert(userId, payload) { return write(userId, payload); },
      async updateIfUnchanged(userId, payload, expected) { return rows.get(userId)?.updated_at === expected ? write(userId, payload) : null; },
      async overwrite(userId, payload) { return write(userId, payload); },
    },
  };
}

function payload(opts: { savedAt: string; cards?: number; startTier?: string }): UserSyncPayload {
  const app = {
    schemaVersion: 'stage13-v1', fsrsCards: Array.from({ length: opts.cards ?? 1 }, (_, i) => ({ id: i })), mastery: [], intensiveProgress: [],
    confusionGraph: [], extendedMastery: [], appliedEventIds: [], waves: [], dailyProgress: {}, lexiconEntries: [],
    settings: { theme: 'system', learnerUtcOffsetMinutes: 0, dailyLessonGoal: 2, ttsEnabled: true }, lastSavedAtUtc: opts.savedAt,
  } as AppStateEnvelope;
  return { payloadVersion: 1, app, levelTest: { hasTakenLevelTest: (opts.cards ?? 1) > 0, startTier: opts.startTier ?? 'B2_1', history: [] }, skippedSenseIds: [] };
}

describe('account sync (public.user_sync) -- latest wins, never loses data by accident', () => {
  it('first sign-in with no cloud row uploads this device', async () => {
    const { table, rows } = mockTable();
    const out = await syncUserState(table, 'u1', payload({ savedAt: '2026-12-26T00:00:00Z' }), null);
    expect(out.action).toBe('uploaded');
    expect(rows.get('u1')?.payload.app.fsrsCards).toHaveLength(1);
  });

  it('an empty guest notebook on a new device downloads the cloud copy instead of overwriting it', async () => {
    const { table, bump } = mockTable();
    bump('u1', payload({ savedAt: '2026-12-01T00:00:00Z', cards: 5 }));
    const out = await syncUserState(table, 'u1', payload({ savedAt: '2026-12-30T00:00:00Z', cards: 0 }), null);
    expect(out.action).toBe('downloaded');
    expect(out.row.payload.app.fsrsCards).toHaveLength(5);
  });

  it('only this device changed -> upload; only the cloud changed -> download; nothing changed -> in sync', async () => {
    const { table, bump } = mockTable();
    const local = payload({ savedAt: '2026-12-26T00:00:00Z', cards: 2 });
    const first = await syncUserState(table, 'u1', local, null);
    let marker = markerAfter('u1', first, local);

    expect((await syncUserState(table, 'u1', local, marker)).action).toBe('in_sync');

    const studied = payload({ savedAt: '2026-12-26T01:00:00Z', cards: 3 });
    const up = await syncUserState(table, 'u1', studied, marker);
    expect(up.action).toBe('uploaded');
    marker = markerAfter('u1', up, studied);

    bump('u1', payload({ savedAt: '2026-12-26T02:00:00Z', cards: 9 })); // another device synced
    const down = await syncUserState(table, 'u1', studied, marker);
    expect(down.action).toBe('downloaded');
    expect(down.row.payload.app.fsrsCards).toHaveLength(9);
  });

  it('a re-save with a new timestamp but the same records is not a local change', async () => {
    const { table, bump } = mockTable();
    const local = payload({ savedAt: '2026-12-26T00:00:00Z', cards: 2 });
    const marker = markerAfter('u1', await syncUserState(table, 'u1', local, null), local);
    bump('u1', payload({ savedAt: '2026-12-26T02:00:00Z', cards: 9 }));
    const reopened = payload({ savedAt: '2027-01-05T00:00:00Z', cards: 2 }); // much later stamp, same data
    expect(payloadFingerprint(reopened)).toBe(payloadFingerprint(local));
    expect((await syncUserState(table, 'u1', reopened, marker)).action).toBe('downloaded');
  });

  it('both changed -> the later updated_at / save time wins', async () => {
    const { table, bump } = mockTable();
    const local = payload({ savedAt: '2026-12-26T00:00:00Z', cards: 2 });
    const marker = markerAfter('u1', await syncUserState(table, 'u1', local, null), local);
    bump('u1', payload({ savedAt: '2026-12-27T00:05:00Z', cards: 7 })); // cloud row stamped 2026-12-27T00:02Z
    const olderLocal = payload({ savedAt: '2026-12-27T00:01:00Z', cards: 3 });
    expect((await syncUserState(table, 'u1', olderLocal, marker)).action).toBe('downloaded');
    const newerLocal = payload({ savedAt: '2026-12-28T00:00:00Z', cards: 4 });
    const out = await syncUserState(table, 'u1', newerLocal, marker);
    expect(out.action).toBe('uploaded');
    expect(out.row.payload.app.fsrsCards).toHaveLength(4);
  });

  it('"Upload this device" overwrites the cloud even when the cloud is newer', async () => {
    const { table, bump, rows } = mockTable();
    bump('u1', payload({ savedAt: '2027-01-01T00:00:00Z', cards: 9 }));
    const out = await syncUserState(table, 'u1', payload({ savedAt: '2026-01-01T00:00:00Z', cards: 1 }), null, 'push');
    expect(out.action).toBe('uploaded');
    expect(rows.get('u1')?.payload.app.fsrsCards).toHaveLength(1);
  });

  it('a write that races another device takes the other device\'s newer row', async () => {
    const { table, bump } = mockTable();
    bump('u1', payload({ savedAt: '2026-12-01T00:00:00Z', cards: 1 }));
    const racing: UserSyncTable = {
      ...table,
      async updateIfUnchanged(userId, p, expected) {
        bump('u1', payload({ savedAt: '2026-12-29T00:00:00Z', cards: 8 }));
        return table.updateIfUnchanged(userId, p, expected);
      },
    };
    const out = await syncUserState(racing, 'u1', payload({ savedAt: '2027-02-01T00:00:00Z', cards: 2 }), null);
    expect(out.action).toBe('downloaded');
    expect(out.row.payload.app.fsrsCards).toHaveLength(8);
  });
});

describe('restoreLevelTestState (downloaded level-test keys)', () => {
  function memoryStore() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  }
  it('writes hasTakenLevelTest, startTier and history back as saved, without adding an attempt', () => {
    const store = memoryStore();
    restoreLevelTestState({ hasTakenLevelTest: true, startTier: 'C1_2', history: [{ takenAtUtc: 'x', result: null, startTier: 'C1_2' }] }, store);
    expect(hasTakenLevelTest(store)).toBe(true);
    expect(loadStartTier(store)).toBe('C1_2');
    expect(loadLevelTestHistory(store)).toHaveLength(1);
  });
  it('falls back to the default tier for an unknown value', () => {
    const store = memoryStore();
    restoreLevelTestState({ hasTakenLevelTest: false, startTier: 'Z9', history: [] }, store);
    expect(loadStartTier(store)).toBe('B2_1');
    expect(hasTakenLevelTest(store)).toBe(false);
  });
});
