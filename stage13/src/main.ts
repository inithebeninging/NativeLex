/** Stage 13 entry point: boots the app, wires the router to each real view, and delegates every
 * click/submit/change to the right view's action handler.
 */
import './style.css';
import { app } from './appState.js';
import { currentRoute, navigateTo, renderNav, ROUTES, type Route } from './ui/router.js';
import { setRenderFn } from './ui/renderLoop.js';
import { toast, closeDialog, escapeHtml } from './ui/dom.js';
import { applyTheme, nextTheme } from './ui/theme.js';
import { renderHome } from './ui/views/home.js';
import { renderStudy, onStudyAction, startLesson, dueReviewCount } from './ui/views/study.js';
import { renderLexicon, onLexiconAction, handleLexiconFormSubmit, onLexiconFilterChange } from './ui/views/lexicon.js';
import { renderReview } from './ui/views/review.js';
import { renderArticle, onArticleAction } from './ui/views/article.js';
import { renderWordDex, onWordDexAction } from './ui/views/wordDex.js';
import { renderSettings, onSettingsAction, handleRestoreFile, confirmRestore, initSyncStatus, handleAuthSubmit } from './ui/views/settings.js';
import { renderLevelTest, onLevelTestAction, maybeShowLevelTestOnboarding } from './ui/views/levelTest.js';
import { hasReachedDailyGoal } from '../../stage12/src/curriculum.js';

const main = document.querySelector<HTMLElement>('#main')!;

async function renderRoute(): Promise<void> {
  const route = currentRoute();
  const due = dueReviewCount();
  const dailyBadge = app.orch && !hasReachedDailyGoal(app.orch.dailyProgress) ? app.orch.dailyProgress.dailyLessonGoal - app.orch.dailyProgress.lessonsCompletedToday : undefined;
  renderNav(route, { review: due || undefined, study: dailyBadge });

  if (route === 'home') renderHome(main);
  else if (route === 'study') renderStudy(main);
  else if (route === 'lexicon') await renderLexicon(main);
  else if (route === 'review') renderReview(main);
  else if (route === 'article') renderArticle(main);
  else if (route === 'dex') await renderWordDex(main);
  else if (route === 'settings') renderSettings(main);
  else if (route === 'leveltest') renderLevelTest(main);
}

setRenderFn(() => {
  renderRoute().catch((error) => toast(error instanceof Error ? error.message : 'Something went wrong.'));
});

function openSettingsDialog(): void {
  navigateTo('settings');
}

async function handleAction(event: Event): Promise<void> {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!target) return;
  const action = target.dataset.action!;

  if (action === 'close') {
    closeDialog();
    return;
  }
  if (action === 'settings') {
    openSettingsDialog();
    return;
  }
  if (action === 'theme-toggle') {
    const next = nextTheme(app.settings.theme);
    app.settings = { ...app.settings, theme: next };
    applyTheme(next);
    await app.persist();
    return;
  }
  if (action === 'confirm-restore') {
    await confirmRestore();
    return;
  }
  if (action === 'start-review-lesson') {
    navigateTo('study');
    startLesson('review');
    return;
  }

  const route = currentRoute();
  try {
    if (action.startsWith('level-test-') && (await onLevelTestAction(action, target))) return;
    if (route === 'study') {
      await onStudyAction(action, target);
    } else if (route === 'lexicon') {
      await onLexiconAction(action, target);
    } else if (route === 'settings') {
      await onSettingsAction(action, target);
    } else if (route === 'article') {
      await onArticleAction(action, target);
    } else if (route === 'dex') {
      await onWordDexAction(action, target);
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : 'Something went wrong -- your saved records are unaffected.');
  }
}

document.addEventListener('click', (event) => {
  handleAction(event).catch((error) => toast(error instanceof Error ? error.message : 'Something went wrong.'));
});

document.addEventListener('change', (event) => {
  const el = event.target as HTMLElement;
  if (el.id === 'lexicon-status-filter' || el.id === 'lexicon-type-filter') {
    onLexiconFilterChange(el as HTMLSelectElement);
  }
});

document.addEventListener('submit', async (event) => {
  const form = event.target as HTMLFormElement;
  if (form.id === 'lexicon-form') {
    event.preventDefault();
    await handleLexiconFormSubmit(form);
  } else if (form.id === 'auth-form') {
    event.preventDefault();
    await handleAuthSubmit(form);
  }
});

document.querySelector<HTMLInputElement>('#restore-file')?.addEventListener('change', async (event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) await handleRestoreFile(file);
});

window.addEventListener('hashchange', () => {
  renderRoute().catch((error) => toast(error instanceof Error ? error.message : 'Something went wrong.'));
  window.scrollTo(0, 0);
});

async function boot(): Promise<void> {
  try {
    await app.boot();
    applyTheme(app.settings.theme);
    await initSyncStatus();
    if (!ROUTES.includes(currentRoute())) navigateTo('home');
    await renderRoute();
    maybeShowLevelTestOnboarding();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => toast('Offline setup did not finish. Online study is available.'));
    }
  } catch (error) {
    main.innerHTML = `<section class="panel"><h1>We couldn't open your notebook.</h1><p>${escapeHtml(error instanceof Error ? error.message : String(error))}</p><p>Check your connection and allow browser storage, then reload this page. Existing saved records have not been replaced.</p><button class="button" onclick="location.reload()">Reload</button></section>`;
  }
}

boot();
