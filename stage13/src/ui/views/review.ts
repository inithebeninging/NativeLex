/** Stage 13 Review: Stage11's FSRS-due queue across the learner's ENTIRE history, independent
 * of wave/chapter boundaries -- deliberately separate from Study's Daily path.
 */
import { app } from '../../appState.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../dom.js';

export function renderReview(main: HTMLElement): void {
  const due = app.orch.stage11.fsrs.dueCards(app.clock.now());
  main.innerHTML = `<div class="study-wrap">
    <span class="eyebrow muted">LONG-TERM REVIEW</span>
    <h1 style="margin-top:10px">A little practice, your way.</h1>
    <p class="muted">This is your full review schedule across every chapter and wave you've studied -- not limited to the wave you're currently on.</p>
    <div class="panel" style="margin-top:24px">
      <div class="section-head"><h2>${due.length} ${due.length === 1 ? 'card is' : 'cards are'} due now</h2>${icon('repeat')}</div>
      ${due.length
        ? `<div class="word-row" style="border-top:0"><div><strong>${due.length} due</strong><span class="sub">${due.slice(0, 5).map((c) => escapeHtml(c.headwordId.slice(0, 8))).join(', ')}${due.length > 5 ? '…' : ''}</span></div></div><button class="button" data-action="start-review-lesson">${icon('layers')}Start review</button>`
        : `<p class="muted">Nothing is due right now. Reviews will appear here as FSRS schedules them -- coming back after a few days off is completely normal and won't pile up into a forced catch-up session.</p>`}
    </div>
  </div>`;
}
