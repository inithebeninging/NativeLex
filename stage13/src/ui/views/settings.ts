/** Stage 13 Settings: backup/export/restore, theme, daily goal, and the optional account/sync
 * panel. Sign-in is always optional -- every feature above this panel works fully offline as a
 * guest, matching "로그인 선택 사항, 게스트 학습 가능."
 */
import { app } from '../../appState.js';
import { exportBackup, validateBackup, BackupValidationError } from '../../storage/persistence.js';
import { isSyncConfigured, getSupabaseClient, signInWithPassword, signUpWithPassword, signOut, getCurrentUserId, cleanAuthParamsFromUrl } from '../../sync/supabaseClient.js';
import { createSupabaseUserSyncTable } from '../../sync/supabaseUserSyncTable.js';
import { syncUserState, markerAfter, type SyncMarker } from '../../sync/userSync.js';
import { escapeHtml, toast, openDialog, closeDialog, closeButton } from '../dom.js';
import { icon } from '../icons.js';
import { render } from '../renderLoop.js';
import { applyTheme } from '../theme.js';

let syncStatus: 'offline' | 'online' | 'syncing' = 'offline';
let signedInEmail: string | null = null;
let lastSyncedAt: string | null = null;

const SYNC_MARKER_KEY = 'nativelex-sync-marker';

function loadMarker(): SyncMarker | null {
  try {
    const raw = localStorage.getItem(SYNC_MARKER_KEY);
    return raw ? (JSON.parse(raw) as SyncMarker) : null;
  } catch {
    return null;
  }
}

function saveMarker(marker: SyncMarker | null): void {
  try {
    if (marker) localStorage.setItem(SYNC_MARKER_KEY, JSON.stringify(marker));
    else localStorage.removeItem(SYNC_MARKER_KEY);
  } catch {
    /* storage disabled: the next sync just compares timestamps without a marker */
  }
}

/** On boot: picks up an existing session (or the ?code= an email-confirmation link returned with) and, when
 * signed in, syncs once. Guests and unconfigured deployments return immediately. */
export async function initSyncStatus(): Promise<void> {
  if (!isSyncConfigured()) return;
  const supabase = getSupabaseClient();
  let userId: string | null = null;
  try {
    userId = await getCurrentUserId();
  } finally {
    cleanAuthParamsFromUrl();
  }
  if (!userId || !supabase) return;
  const { data } = await supabase.auth.getSession();
  signedInEmail = data.session?.user.email ?? null;
  syncStatus = 'online';
  await syncNow(null, { quiet: true });
}

export function renderSettings(main: HTMLElement): void {
  const ttsAvailable = 'speechSynthesis' in window;
  main.innerHTML = `
  <span class="eyebrow muted">YOUR NOTEBOOK, KEPT SAFE</span>
  <h1 style="margin-top:10px">Settings</h1>

  <div class="panel">
    <h2>Appearance</h2>
    <div class="actions"><button class="button secondary" data-action="theme-cycle">Theme: ${app.settings.theme}</button></div>
  </div>

  <div class="panel" style="margin-top:18px">
    <h2>Level</h2>
    <p class="muted">Your level: <strong data-testid="start-tier">${app.startTier}</strong>. It only decides which new words a lesson pre-check may let you skip -- lessons, reviews, graduation and everything you studied are kept.</p>
    <div class="actions"><button class="button secondary" data-action="level-test-retake">Retake level test</button></div>
    ${app.precheckSkipped.size > 0 ? `<p class="muted" style="margin-top:12px" data-testid="precheck-skip-count">${app.precheckSkipped.size} sense(s) skipped as already known in lesson pre-checks.</p>
    <div class="actions"><button class="button ghost small" data-action="restore-precheck-skips">Bring them back into lessons</button></div>` : ''}
  </div>

  <div class="panel" style="margin-top:18px">
    <h2>Daily goal</h2>
    <label class="field" style="max-width:220px"><span>Lessons per day</span><input id="daily-goal-input" type="number" min="1" max="10" value="${app.settings.dailyLessonGoal}"></label>
    <button class="button secondary small" data-action="save-daily-goal" style="margin-top:10px">Save</button>
  </div>

  <div class="panel" style="margin-top:18px">
    <h2>Backup</h2>
    <p class="muted">Learning records are stored in this browser on this device. Export a backup before clearing browser data or changing devices.</p>
    <div class="actions"><button class="button" data-action="backup">Export backup</button><button class="button secondary" data-action="restore">Restore backup</button></div>
    <p class="muted" style="margin-top:12px">Start over: clears all waves, chapters, reviews and the Word Dex. Your settings, lexicon entries and level are kept.</p>
    <div class="actions"><button class="button ghost small" data-action="reset-progress">Reset learning progress</button></div>
  </div>

  <div class="account-panel" data-testid="account-panel">
    <h2>Account & sync</h2>
    <div class="sync-status ${syncStatus}"><span class="dot"></span>${syncStatus !== 'offline' ? `Signed in as ${escapeHtml(signedInEmail ?? '')}${syncStatus === 'syncing' ? ' -- syncing…' : ''}` : isSyncConfigured() ? 'Not signed in -- learning as a guest on this device' : 'Sync is not configured for this deployment'}</div>
    ${isSyncConfigured() ? (syncStatus !== 'offline' ? `
      ${lastSyncedAt ? `<p class="muted" style="margin-top:8px;font-size:13px">Last synced ${escapeHtml(new Date(lastSyncedAt).toLocaleString())}. The newer copy wins when both changed.</p>` : ''}
      <div class="actions" style="margin-top:14px"><button class="button secondary small" data-action="sync-now" ${syncStatus === 'syncing' ? 'disabled' : ''}>${icon('cloud')}Sync now</button><button class="button ghost small" data-action="sync-upload" ${syncStatus === 'syncing' ? 'disabled' : ''}>Upload this device</button><button class="button ghost small" data-action="sign-out">Sign out</button></div>
      <p class="muted" style="margin-top:8px;font-size:12px">"Upload this device" replaces the cloud copy with this device's records.</p>
    ` : `
      <p class="muted" style="margin-top:8px;font-size:13px">Optional. Sign in to keep reviews, graduation, Word Dex and your level on every device.</p>
      <form id="auth-form" class="form-grid" style="margin-top:14px;max-width:320px">
        <label class="field">Email<input name="email" type="email" autocomplete="email" required placeholder="you@example.com"></label>
        <label class="field">Password<input name="password" type="password" autocomplete="current-password" required minlength="6"></label>
        <div class="actions"><button class="button small" type="submit">${icon('user')}Sign in</button><button class="button secondary small" type="button" data-action="sign-up">Create account</button></div>
      </form>
    `) : `<p class="muted" style="margin-top:10px;font-size:13px">Set VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY and apply supabase/migrations/0002_user_sync.sql to enable this.</p>`}
  </div>

  <details style="margin-top:24px"><summary>Content, sources, and limits</summary>
    <p>50 Pilot sample words, real question generation (Stage10), real FSRS scheduling (Stage11), real curriculum pacing (Stage12). Beta600 (600 words) is intentionally held back from this build.</p>
    <p class="notice">${'serviceWorker' in navigator ? 'Offline support is available on supported secure browsers.' : 'This browser does not support offline app caching.'}</p>
    <p class="notice">${ttsAvailable ? 'Text-to-speech is available on this device.' : 'This browser/device does not support speech synthesis -- pronunciation playback will be unavailable.'}</p>
  </details>`;
}

export async function onSettingsAction(action: string, target: HTMLElement): Promise<void> {
  if (action === 'reset-progress') {
    openDialog(`<div class="dialog-head"><h2>Reset all learning progress?</h2>${closeButton()}</div><p>This deletes every wave, chapter, review schedule and Word Dex record on this device${signedInEmail ? ' and, at the next sync, in your account' : ''}, and starts again from lesson 1. Settings, lexicon entries and your level are kept. This cannot be undone -- export a backup first if you may want it back.</p><div class="actions"><button class="button" data-action="confirm-reset-progress">Reset progress</button><button class="button secondary" data-action="backup">Export backup first</button></div>`);
    return;
  }
  if (action === 'confirm-reset-progress') {
    await app.resetLearningProgress();
    closeDialog();
    // Reload so no lesson or pre-check still open in memory outlives the reset.
    location.reload();
    return;
  }
  if (action === 'restore-precheck-skips') {
    app.clearPrecheckSkips();
    await app.persist();
    toast('Pre-check skips cleared -- those words come back in future lessons.');
    render();
    return;
  }
  if (action === 'theme-cycle') {
    const order: Array<typeof app.settings.theme> = ['system', 'dark', 'light'];
    const next = order[(order.indexOf(app.settings.theme) + 1) % order.length]!;
    app.settings = { ...app.settings, theme: next };
    applyTheme(next);
    await app.persist();
    render();
  } else if (action === 'save-daily-goal') {
    const input = document.querySelector<HTMLInputElement>('#daily-goal-input');
    const goal = Math.max(1, Math.min(10, Number(input?.value) || 2));
    app.settings = { ...app.settings, dailyLessonGoal: goal };
    app.orch.dailyProgress = { ...app.orch.dailyProgress, dailyLessonGoal: goal };
    await app.persist();
    toast('Daily goal saved.');
  } else if (action === 'backup') {
    exportBackupFile();
  } else if (action === 'restore') {
    document.querySelector<HTMLInputElement>('#restore-file')?.click();
  } else if (action === 'sign-up') {
    const form = target.closest<HTMLFormElement>('#auth-form');
    const creds = form && readCredentials(form);
    if (!creds) return;
    const { error, needsConfirmation } = await signUpWithPassword(creds.email, creds.password);
    if (error) toast(`Sign-up failed: ${error}`);
    else if (needsConfirmation) toast(`Check ${creds.email} to confirm your account, then sign in.`);
    else await afterSignIn();
  } else if (action === 'sync-now') {
    await syncNow(null);
  } else if (action === 'sync-upload') {
    await syncNow('push');
  } else if (action === 'sign-out') {
    await signOut();
    saveMarker(null);
    syncStatus = 'offline';
    signedInEmail = null;
    lastSyncedAt = null;
    render();
    toast('Signed out. Your records stay on this device.');
  }
}

function exportBackupFile(): void {
  const file = exportBackup(app.toEnvelope());
  const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `nativelex-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Backup exported. Keep it somewhere you can find again.');
}

export async function handleRestoreFile(file: File): Promise<void> {
  try {
    if (file.size > 20 * 1024 * 1024) throw new BackupValidationError('Choose a backup smaller than 20 MB.');
    const envelope = validateBackup(JSON.parse(await file.text()));
    openDialog(`<div class="dialog-head"><h2>Restore this notebook?</h2>${closeButton()}</div><p>This replaces this device's current records with the backup's saved progress. Export your current notebook first if you need both copies.</p><div class="actions"><button class="button" data-action="confirm-restore">Replace with backup</button><button class="button secondary" data-action="backup">Export current notebook first</button></div>`);
    (window as unknown as { __pendingRestore?: unknown }).__pendingRestore = envelope;
  } catch (error) {
    toast(error instanceof Error ? error.message : 'The backup could not be read.');
  }
}

export async function confirmRestore(): Promise<void> {
  const envelope = (window as unknown as { __pendingRestore?: ReturnType<typeof validateBackup> }).__pendingRestore;
  if (!envelope) return;
  app.applyEnvelope(envelope);
  applyTheme(app.settings.theme);
  await app.persist();
  closeDialog();
  render();
  toast('Backup restored on this device.');
}

async function syncNow(force: 'push' | null, opts: { quiet?: boolean } = {}): Promise<void> {
  const supabase = getSupabaseClient();
  const userId = await getCurrentUserId();
  if (!supabase || !userId) return;
  syncStatus = 'syncing';
  if (!opts.quiet) render();
  try {
    const outcome = await syncUserState(createSupabaseUserSyncTable(supabase), userId, app.toSyncPayload(), loadMarker(), force);
    if (outcome.action === 'downloaded') {
      await app.applySyncPayload(outcome.row.payload);
      applyTheme(app.settings.theme);
    }
    saveMarker(markerAfter(userId, outcome, app.toSyncPayload()));
    lastSyncedAt = new Date().toISOString();
    if (outcome.action === 'downloaded') toast('Pulled the newer records from your account.');
    else if (!opts.quiet) toast(outcome.action === 'uploaded' ? 'Synced -- this device was uploaded.' : 'Already in sync.');
  } catch (error) {
    toast(error instanceof Error ? `Sync failed: ${error.message}` : 'Sync failed.');
  } finally {
    syncStatus = 'online';
    render();
  }
}

function readCredentials(form: HTMLFormElement): { email: string; password: string } | null {
  if (!form.reportValidity()) return null;
  const data = new FormData(form);
  return { email: String(data.get('email') ?? '').trim(), password: String(data.get('password') ?? '') };
}

async function afterSignIn(): Promise<void> {
  const { data } = (await getSupabaseClient()?.auth.getSession()) ?? { data: { session: null } };
  signedInEmail = data.session?.user.email ?? null;
  syncStatus = 'online';
  render();
  await syncNow(null);
}

/** Submit of the sign-in form (button or Enter key). */
export async function handleAuthSubmit(form: HTMLFormElement): Promise<void> {
  const creds = readCredentials(form);
  if (!creds) return;
  const { error } = await signInWithPassword(creds.email, creds.password);
  if (error) toast(`Sign-in failed: ${error}`);
  else await afterSignIn();
}
