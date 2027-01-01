/** The small "1-minute phrase" card: expression + kind badge + English definition (when the
 * dictionary has one) + one example line, colour-coded by phrase kind like the words' tone bar.
 * Shown at the bottom of Home and on the lesson completion screen (never lengthens a lesson);
 * showing it adds the phrase to Word Dex > Phrases. Nothing else is recorded. */
import { app } from '../../appState.js';
import { escapeHtml } from '../dom.js';
import { phraseOfDay, type DailyPhrase } from '../../../../stage14/src/phrases/phraseOfDay.js';
import { phraseKind, PHRASE_KIND_LABELS } from '../../../../stage14/src/phrases/phraseKind.js';
import { markPhraseSeen } from '../../storage/phraseStore.js';

/** The kind badge (colour from .phrase-<kind>). */
export function phraseKindBadge(p: DailyPhrase): string {
  const kind = phraseKind(p);
  return `<span class="tone-badge phrase-${kind}">${PHRASE_KIND_LABELS[kind]}</span>`;
}

/** Classes for a phrase box: left colour bar + light tint of its kind. */
export function phraseBoxClass(p: DailyPhrase): string {
  return `phrase-box phrase-${phraseKind(p)}`;
}

export function renderPhraseOfDayCard(): string {
  const p = phraseOfDay(app.dailyPhrases, app.localDateToday());
  if (!p) return '';
  markPhraseSeen(p.id, app.localDateToday());
  return `<section class="panel phrase-of-day ${phraseBoxClass(p)}" aria-label="Phrase of the day">
    <div class="section-head"><span class="eyebrow muted">1-MINUTE PHRASE · TODAY</span>${phraseKindBadge(p)}</div>
    <h2 style="margin-top:6px">${escapeHtml(p.expression)}${p.meaningNote ? ` <span class="muted" style="font-size:15px">(${escapeHtml(p.meaningNote)})</span>` : ''}</h2>
    ${p.definition ? `<p class="definition" style="margin-top:6px">${escapeHtml(p.definition)}</p>` : ''}
    <p class="example" style="margin-top:6px">${escapeHtml(p.example)}</p>
    <p class="muted" style="font-size:12px;margin-top:6px">${escapeHtml(p.exampleSource)}${p.definitionSource ? ` · Definition: ${escapeHtml(p.definitionSource)}` : ''}</p>
  </section>`;
}
