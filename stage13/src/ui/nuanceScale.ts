/** Word-card nuance visuals: a nuance-type colour bar + badge, an intensity gauge (4/5 ■■■■□) and,
 * when the sense names words to compare with, a small intensity comparison bar for its group.
 * Every function returns '' for a sense without the data, so existing cards render unchanged. */
import type { EnrichedSense } from '../../../stage14/src/types.js';
import { comparisonRows, intensityGauge, MAX_INTENSITY } from '../../../stage14/src/nuance/nuanceScale.js';
import { NUANCE_SCALES } from '../engine/nuanceScales.js';
import { displayTone, type DisplayTone } from '../../../stage14/src/nuance/displayTone.js';
import { escapeHtml } from './dom.js';

export const REGISTER_LABELS: Record<string, string> = {
  neutral: 'Neutral',
  formal: 'Formal',
  informal: 'Informal',
  official: 'Official',
  academic: 'Academic',
  literature: 'Literature',
};

export const NUANCE_TONE_LABELS: Record<DisplayTone, string> = {
  academic: 'Academic',
  official: 'Official',
  literature: 'Literary',
  neutral: 'Neutral',
  formal: 'Formal',
  informal: 'Informal',
  positive: 'Positive',
  negative: 'Negative',
  offensive: 'Offensive',
};

/** The sense's register pills, minus the one the tone badge already says (e.g. "Neutral"). */
export function registerPills(sense: EnrichedSense): string {
  const tone = displayTone(sense);
  const shown = sense.register.filter((r) => r !== tone);
  return shown.length > 0 ? `<div class="actions" style="margin-top:10px">${shown.map((r) => `<span class="pill">${escapeHtml(REGISTER_LABELS[r] ?? r)}</span>`).join('')}</div>` : '';
}

/** Class for the card's left colour bar + light tint ('' when the sense has no tone at all).
 * The tone comes from displayTone: the editorial nuanceTone, else connotation/register. */
export function toneBarClass(sense: EnrichedSense): string {
  const tone = displayTone(sense);
  return tone ? ` tone-bar tone-tint tone-${tone}` : '';
}

export function renderNuanceScale(sense: EnrichedSense, spelling: string): string {
  const tone = displayTone(sense);
  if (!tone && !sense.intensity) return '';
  const badge = tone ? `<span class="tone-badge tone-${tone}">${NUANCE_TONE_LABELS[tone]}</span>` : '';
  const gauge = sense.intensity
    ? `<span class="intensity-gauge" aria-label="Intensity ${sense.intensity} of ${MAX_INTENSITY}"><span class="mini-label">INTENSITY</span> <span aria-hidden="true">${intensityGauge(sense.intensity)}</span></span>`
    : '';
  const rows = comparisonRows(sense, spelling, NUANCE_SCALES.groups);
  const group = sense.nuanceGroup ? NUANCE_SCALES.groups[sense.nuanceGroup] : undefined;
  const compare =
    rows.length > 0
      ? `<div class="intensity-compare" role="list" aria-label="Intensity compared with similar words">
        <span class="mini-label">${escapeHtml((group?.label ?? 'Compare').toUpperCase())} · MILD → STRONG</span>
        ${rows
          .map(
            (r) => `<div class="cmp-row${r.current ? ' current' : ''}" role="listitem" aria-label="${escapeHtml(r.word)}: ${r.intensity} of ${MAX_INTENSITY}">
          <span class="cmp-word">${escapeHtml(r.word)}</span><span class="cmp-track"><span class="cmp-fill" style="width:${(r.intensity / MAX_INTENSITY) * 100}%"></span></span><span class="cmp-num">${r.intensity}</span>
        </div>`
          )
          .join('')}
      </div>`
      : '';
  return `<div class="nuance-scale">
    <div class="nuance-scale-head">${badge}${gauge}</div>
    ${compare}
  </div>`;
}

/** Just the tone badge ('' without a tone) -- the word card's first page. */
export function toneBadge(sense: EnrichedSense): string {
  const tone = displayTone(sense);
  return tone ? `<span class="tone-badge tone-${tone}">${NUANCE_TONE_LABELS[tone]}</span>` : '';
}

/** Intensity gauge + compare-with word chips ('' without either) -- the word card's second page. */
export function intensityAndCompare(sense: EnrichedSense): string {
  const gauge = sense.intensity
    ? `<span class="intensity-gauge" aria-label="Intensity ${sense.intensity} of ${MAX_INTENSITY}"><span class="mini-label">INTENSITY</span> <span aria-hidden="true">${intensityGauge(sense.intensity)}</span></span>`
    : '';
  const compare = (sense.compareWith ?? []).length > 0
    ? `<div class="compare-chips"><span class="mini-label">COMPARE WITH</span>${sense.compareWith!.map((w) => `<span class="word-chip">${escapeHtml(w)}</span>`).join('')}</div>`
    : '';
  return gauge || compare ? `<div class="nuance-scale">${gauge ? `<div class="nuance-scale-head">${gauge}</div>` : ''}${compare}</div>` : '';
}
