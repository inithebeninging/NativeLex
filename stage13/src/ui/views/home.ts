import { app } from '../../appState.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../dom.js';
import { dueReviewCount } from './study.js';
import { renderPhraseOfDayCard } from './phraseOfDayCard.js';
import { levelProgress } from '../../progress/levelProgress.js';

export function renderHome(main: HTMLElement): void {
  const wave = app.currentWave;
  const chapterIndex = app.currentChapterIndex;
  const due = dueReviewCount();
  const confirmedTotal = app.waves.reduce((sum, w) => sum + w.confirmedHeadwordIds.length, 0);
  const wordCount = app.manifest?.wordCount ?? 0;
  const dailyDone = app.orch?.dailyProgress.lessonsCompletedToday ?? 0;
  const dailyGoal = app.orch?.dailyProgress.dailyLessonGoal ?? app.settings.dailyLessonGoal;
  const levels = app.masterySignalConfig ? levelProgress(app.enrichment, app.graduation, app.skippedSenses, app.masterySignalConfig) : [];
  const today = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'short', day: 'numeric' }).format(new Date());

  main.innerHTML = `
  <div class="topline"><span>${escapeHtml(today)}</span><span class="device-label">${icon('device')}Your personal notebook <a href="#settings" class="text-button">Settings</a></span></div>
  <div class="greeting"><span class="eyebrow muted">YOUR ENGLISH, A LITTLE CLOSER</span><h1 style="margin-top:10px">Make room for new words.</h1><p>Chapter ${chapterIndex + 1} · ${wave ? `Wave ${wave.waveIndex + 1}` : 'Ready for a new wave'}</p></div>
  <section class="hero"><div class="hero-copy"><span class="eyebrow">A FEW MINUTES, WELL SPENT</span>
    <h2>${wave ? `${wave.confirmedHeadwordIds.length} of ${wave.targetNewWordCount} confirmed this wave` : 'Start your next wave'}</h2>
    <p>${due ? `${due} reviews are ready for another look.` : 'Your curriculum is ready whenever you are.'}</p>
    <a class="button lime" href="#study">${icon('layers')}${wave ? 'Continue studying' : 'Start a wave'}</a>
  </div><div class="hero-art" aria-hidden="true"></div></section>
  <section class="stats" aria-label="Your study summary">
    <div class="stat"><div class="stat-icon">${icon('book')}</div><div><strong>${confirmedTotal}<span style="font-size:14px"> / ${wordCount}</span></strong><span>Words confirmed</span></div></div>
    <div class="stat"><div class="stat-icon">${icon('repeat')}</div><div><strong>${due}</strong><span>Ready to review</span></div></div>
    <div class="stat"><div class="stat-icon">${icon('collect')}</div><div><strong>${app.lexiconEntries.length}</strong><span>Lexicon entries</span></div></div>
  </section>
  <section class="panel level-progress" aria-label="Progress by level" data-testid="level-progress"><div class="section-head"><h2>Progress by level</h2></div>
    ${levels.map((l) => `<div class="level-row" data-level="${l.level}">
      <div class="level-head"><strong>Lvl ${l.level}</strong><span>${l.learned} learned · ${l.graduated} graduated / ${l.total} senses · ${l.graduatedPercent}%</span></div>
      <div class="meter level-meter" role="img" aria-label="${l.level}: ${l.learnedPercent}% learned, ${l.graduatedPercent}% graduated"><span class="learned" style="width:${l.learnedPercent}%"></span><span class="graduated" style="width:${l.graduatedPercent}%"></span></div>
      ${l.skipped ? `<p class="muted level-skipped">${l.skipped} skipped by the level test</p>` : ''}
    </div>`).join('')}
  </section>
  <div class="columns">
    <section class="panel"><div class="section-head"><h2>Today</h2><a href="#study" class="text-button">Go to Study</a></div>
      <p class="muted">${dailyDone} of ${dailyGoal} lessons today${dailyDone >= dailyGoal ? ' -- goal reached, more lessons are always welcome.' : '.'}</p>
      <div class="meter"><span style="width:${Math.min(100, (dailyDone / Math.max(1, dailyGoal)) * 100)}%"></span></div>
    </section>
    <section class="panel"><div class="section-head"><h2>Found in real life</h2><a href="#lexicon" class="text-button">My Lexicon</a></div>
      <div class="capture-note"><blockquote>${app.lexiconEntries.length ? escapeHtml(app.lexiconEntries[app.lexiconEntries.length - 1]!.expression) : '"Wait, how would I use that?"'}</blockquote><p class="muted">Save words you discover, forget, or understand but don't yet use.</p></div>
      <a class="button secondary small" href="#lexicon">${icon('plus')}Capture an expression</a>
    </section>
  </div>
  ${renderPhraseOfDayCard()}
  <p class="app-footer">Pilot edition · ${wordCount} words · Records stay on this device unless you sign in to sync.</p>`;
}
