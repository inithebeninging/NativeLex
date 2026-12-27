/** The small "1-minute phrase" card: expression + register tag + English definition (when the
 * dictionary has one) + one example line. Shown at the
 * bottom of Home and on the lesson completion screen; purely for reading, nothing is recorded. */
import { app } from '../../appState.js';
import { escapeHtml } from '../dom.js';
import { phraseOfDay } from '../../../../stage14/src/phrases/phraseOfDay.js';
import { REGISTER_LABELS } from './study.js';

export function renderPhraseOfDayCard(): string {
  const p = phraseOfDay(app.dailyPhrases, app.localDateToday());
  if (!p) return '';
  return `<section class="panel phrase-of-day" aria-label="Phrase of the day">
    <div class="section-head"><span class="eyebrow muted">1-MINUTE PHRASE · TODAY</span><span class="pill">${escapeHtml(REGISTER_LABELS[p.register] ?? p.register)}</span></div>
    <h2 style="margin-top:6px">${escapeHtml(p.expression)}${p.meaningNote ? ` <span class="muted" style="font-size:15px">(${escapeHtml(p.meaningNote)})</span>` : ''}</h2>
    ${p.definition ? `<p class="definition" style="margin-top:6px">${escapeHtml(p.definition)}</p>` : ''}
    <p class="example" style="margin-top:6px">${escapeHtml(p.example)}</p>
    <p class="muted" style="font-size:12px;margin-top:6px">${escapeHtml(p.exampleSource)}${p.definitionSource ? ` · Definition: ${escapeHtml(p.definitionSource)}` : ''}</p>
  </section>`;
}
