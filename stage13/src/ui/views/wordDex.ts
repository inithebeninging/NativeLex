/** Stage 13 Word Dex: one card per word the learner has ever been shown (any headword with
 * real exposure recorded in Stage14 graduation state) -- never a manually-saved list, unlike My
 * Lexicon. A not-yet-mastered word's card shows only its spelling. Once every one of its real
 * core senses has graduated (reused from mastery/graduation.ts + lessonWave/crossWaveReview.ts,
 * the SAME check the engine itself uses -- never a separate "unlocked" flag), the same card
 * unlocks full info: pronunciation, each sense's definition/nuance/register/collocations.
 * Nothing about a card's existence or unlock state is persisted separately -- both are computed
 * live from existing graduation + enrichment data, so the dex can never drift out of sync with
 * real mastery.
 */
import { app, ensureAllChaptersLoadedForMatching } from '../../appState.js';
import { isHeadwordFullyGraduated } from '../../../../stage14/src/lessonWave/crossWaveReview.js';
import type { GraduationState } from '../../../../stage14/src/mastery/types.js';
import { escapeHtml } from '../dom.js';
import { icon } from '../icons.js';
import { render } from '../renderLoop.js';
import { speakText } from './study.js';
import { registerPills, renderNuanceScale, toneBarClass } from '../nuanceScale.js';
import { loadPracticeWords } from '../../storage/practiceStore.js';
import { sensesInDisplayOrder } from '../../../../stage14/src/nuance/senseDisplay.js';
import { dexTab, onPhraseDexAction, renderPhraseTab, setDexTab } from './phraseDex.js';

/** The Words / Phrases switch -- only when the phrase set loaded (else the Dex looks as before). */
function renderDexTabs(): string {
  if (!app.dailyPhrases) return '';
  const tab = (id: 'words' | 'phrases', label: string) => `<button class="dex-tab${dexTab() === id ? ' active' : ''}" data-action="dex-tab" data-tab="${id}" aria-pressed="${dexTab() === id}">${label}</button>`;
  return `<div class="dex-tabs" role="group" aria-label="Word Dex sections">${tab('words', 'Words')}${tab('phrases', 'Phrases')}</div>`;
}

let openHeadwordId: string | null = null;

function realSenseIdsByHeadword(): Map<string, readonly string[]> {
  return new Map(Array.from(app.enrichment.values()).map((w) => [w.headwordId, w.coreSenses.map((s) => s.senseId)]));
}

/** Every headword with at least one real recorded exposure (any sense, any wave) -- never a
 * manually-saved list. Pure (takes graduation explicitly) so it's unit-testable without
 * bootstrapping the full app singleton. */
export function everShownHeadwordIds(graduation: ReadonlyMap<string, GraduationState>): string[] {
  const ids = new Set<string>();
  for (const state of graduation.values()) {
    if (state.totalExposures > 0) ids.add(state.headwordId);
  }
  return Array.from(ids);
}

interface DexCardInfo {
  headwordId: string;
  spelling: string;
  mastered: boolean;
}

/** The Word Dex's words: every word with a recorded exposure, plus the target words of lessons
 * the learner studied -- words introduced in main-path lessons (taught) and in finished practice
 * lessons. Pure, so it is unit-testable. */
export function dexHeadwordIds(graduation: ReadonlyMap<string, GraduationState>, taught: Iterable<string>, practiceWords: Iterable<string>): string[] {
  return Array.from(new Set([...everShownHeadwordIds(graduation), ...taught, ...practiceWords]));
}

function dexCards(): DexCardInfo[] {
  const senseIds = realSenseIdsByHeadword();
  return dexHeadwordIds(app.graduation, app.taughtHeadwordIds, loadPracticeWords())
    .map((headwordId) => {
      const card = app.contentStore.getCard(headwordId);
      const mastered = isHeadwordFullyGraduated(headwordId, app.graduation, app.masterySignalConfig, senseIds.get(headwordId));
      return { headwordId, spelling: card?.word.spelling ?? headwordId, mastered };
    })
    .sort((a, b) => a.spelling.localeCompare(b.spelling));
}

function renderCard(info: DexCardInfo): string {
  if (!info.mastered) {
    return `<div class="dex-card locked"><span class="dex-spelling">${escapeHtml(info.spelling)}</span><span class="mini-label muted">Studying</span></div>`;
  }
  return `<button class="dex-card unlocked" data-action="dex-open" data-headword="${escapeHtml(info.headwordId)}"><span class="dex-spelling">${escapeHtml(info.spelling)}</span><span class="mini-label">Mastered</span></button>`;
}

function renderDetail(headwordId: string): string {
  const card = app.contentStore.getCard(headwordId);
  const enrichment = app.enrichment.get(headwordId);
  if (!card || !enrichment) return '';
  const spelling = card.word.spelling;
  return `<div class="panel" style="margin-top:16px">
    <div class="section-head"><h2>${escapeHtml(spelling)}</h2><button class="text-button" data-action="dex-close">Close</button></div>
    <div class="actions" style="margin:10px 0 18px"><button class="icon-button" data-action="speak" data-text="${escapeHtml(spelling)}" aria-label="Play pronunciation">${icon('sound')}</button></div>
    ${sensesInDisplayOrder(enrichment.coreSenses)
      .map(
        (sense, i) => `<div class="${i > 0 ? 'nuance' : ''}${toneBarClass(sense)}" style="${i > 0 ? 'margin-top:18px;padding-top:18px;border-top:1px solid var(--line)' : ''}">
        <p class="definition">${escapeHtml(sense.coreGlossShort)}</p>
        ${renderNuanceScale(sense, spelling)}
        ${sense.nuance ? `<div class="nuance" style="margin-top:10px"><span class="mini-label">NUANCE</span><p>${escapeHtml(sense.nuance)}</p></div>` : ''}
        ${registerPills(sense)}
        ${sense.naturalCollocations.length > 0 ? `<div class="nuance" style="margin-top:10px"><span class="mini-label">COLLOCATIONS</span><p>${sense.naturalCollocations.map((c) => escapeHtml(c.phrase)).join(' · ')}</p></div>` : ''}
      </div>`
      )
      .join('')}
  </div>`;
}

export async function renderWordDex(main: HTMLElement): Promise<void> {
  await ensureAllChaptersLoadedForMatching();
  const cards = dexCards();

  if (app.dailyPhrases && dexTab() === 'phrases') {
    main.innerHTML = `<div class="study-wrap">
      <span class="eyebrow muted">YOUR COLLECTION</span>
      <h1 style="margin-top:10px">Word Dex</h1>
      ${renderDexTabs()}
      ${renderPhraseTab()}
    </div>`;
    return;
  }

  if (cards.length === 0) {
    main.innerHTML = `<div class="study-wrap">
      <span class="eyebrow muted">YOUR COLLECTION</span>
      <h1 style="margin-top:10px">Word Dex</h1>
      ${renderDexTabs()}
      <p class="muted">Words you've studied will show up here as cards. Start a lesson to begin filling it in.</p>
    </div>`;
    return;
  }

  const masteredCount = cards.filter((c) => c.mastered).length;
  main.innerHTML = `<div class="study-wrap">
    <span class="eyebrow muted">YOUR COLLECTION</span>
    <h1 style="margin-top:10px">Word Dex</h1>
    ${renderDexTabs()}
    <p class="muted">${masteredCount} of ${cards.length} studied words fully mastered -- tap a mastered card to see everything about it.</p>
    <div class="dex-grid">${cards.map(renderCard).join('')}</div>
    ${openHeadwordId ? renderDetail(openHeadwordId) : ''}
  </div>`;
}

export async function onWordDexAction(action: string, target: HTMLElement): Promise<void> {
  if (onPhraseDexAction(action, target)) {
    render();
    return;
  }
  if (action === 'dex-tab') {
    setDexTab(target.dataset.tab === 'phrases' ? 'phrases' : 'words');
    render();
  } else if (action === 'dex-open') {
    openHeadwordId = target.dataset.headword ?? null;
    render();
  } else if (action === 'dex-close') {
    openHeadwordId = null;
    render();
  } else if (action === 'speak') {
    speakText(target.dataset.text ?? '');
  }
}
