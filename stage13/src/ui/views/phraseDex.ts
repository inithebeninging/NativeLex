/** Word Dex > Phrases: every phrase the learner has been shown (kept apart from the word cards),
 * plus optional practice -- a short meaning/blank quiz on those phrases. Practice records
 * nothing (no FSRS, no word stats). Shown only when the phrase set loaded. */
import { app } from '../../appState.js';
import { escapeHtml } from '../dom.js';
import type { DailyPhrase } from '../../../../stage14/src/phrases/phraseOfDay.js';
import { buildPhraseQuiz, type PhraseQuizItem } from '../../../../stage14/src/phrases/phraseQuiz.js';
import { loadSeenPhrases } from '../../storage/phraseStore.js';
import { phraseBoxClass, phraseKindBadge } from './phraseOfDayCard.js';

interface PracticeState { items: PhraseQuizItem[]; index: number; correct: number; picked: string | null }
let practice: PracticeState | null = null;
let openPhraseId: string | null = null;
let tab: 'words' | 'phrases' = 'words';

/** Which Word Dex tab is open: the word cards or the phrases (kept apart). */
export function dexTab(): 'words' | 'phrases' {
  return tab;
}
export function setDexTab(next: 'words' | 'phrases'): void {
  tab = next;
}

/** Study's "Practice phrases" button: opens Word Dex > Phrases with a round started. */
export function openPhrasePractice(): boolean {
  tab = 'phrases';
  return startPhrasePractice();
}

export function seenPhrases(): DailyPhrase[] {
  const seen = loadSeenPhrases();
  return (app.dailyPhrases?.phrases ?? [])
    .filter((p) => seen[p.id])
    .sort((a, b) => (seen[b.id]! < seen[a.id]! ? -1 : seen[b.id]! > seen[a.id]! ? 1 : a.expression.localeCompare(b.expression)));
}

/** Starts a practice round on the seen phrases. False when there is nothing to practise. */
export function startPhrasePractice(): boolean {
  const all = app.dailyPhrases?.phrases ?? [];
  const items = buildPhraseQuiz(seenPhrases(), all, Math.random);
  practice = items.length > 0 ? { items, index: 0, correct: 0, picked: null } : null;
  return practice !== null;
}

function renderPractice(s: PracticeState): string {
  if (s.index >= s.items.length) {
    return `<div class="panel" style="margin-top:16px" data-testid="phrase-practice-done"><span class="eyebrow muted">PHRASE PRACTICE</span><h2 style="margin-top:6px">${s.correct}/${s.items.length} right</h2><p class="muted">Just practice -- nothing is recorded.</p><div class="actions" style="margin-top:12px"><button class="button" data-action="phrase-practice-start">Another round</button><button class="text-button" data-action="phrase-practice-end">Done</button></div></div>`;
  }
  const q = s.items[s.index]!;
  const p = app.dailyPhrases?.phrases.find((x) => x.id === q.phraseId);
  const options = q.options.map((o) => {
    let cls = 'mcq-option';
    if (s.picked !== null) cls += o === q.answer ? ' correct' : o === s.picked ? ' incorrect' : '';
    return `<button class="${cls}" data-action="phrase-practice-pick" data-option="${escapeHtml(o)}" ${s.picked !== null ? 'disabled' : ''}>${escapeHtml(o)}</button>`;
  }).join('');
  return `<div class="panel${p ? ` ${phraseBoxClass(p)}` : ''}" style="margin-top:16px" data-testid="phrase-practice">
    <div class="section-head"><span class="eyebrow muted">PHRASE PRACTICE · ${s.index + 1} of ${s.items.length}</span><button class="text-button" data-action="phrase-practice-end">Stop</button></div>
    <p class="mini-label" style="margin-top:8px">${q.type === 'blank' ? 'FILL THE BLANK' : 'WHICH PHRASE MEANS THIS?'}</p>
    <p class="definition" style="margin-top:6px">${escapeHtml(q.prompt)}</p>
    <div class="mcq-options">${options}</div>
    ${s.picked !== null ? `<div class="actions" style="margin-top:14px;justify-content:flex-end"><button class="button" data-action="phrase-practice-next">Next</button></div>` : ''}
  </div>`;
}

function renderDetail(p: DailyPhrase): string {
  return `<div class="panel ${phraseBoxClass(p)}" style="margin-top:16px">
    <div class="section-head"><h2>${escapeHtml(p.expression)}</h2><button class="text-button" data-action="phrase-close">Close</button></div>
    <div style="margin-top:6px">${phraseKindBadge(p)}</div>
    ${p.definition ? `<p class="definition" style="margin-top:10px">${escapeHtml(p.definition)}</p>` : ''}
    <p class="example" style="margin-top:6px">${escapeHtml(p.example)}</p>
  </div>`;
}

export function renderPhraseTab(): string {
  const phrases = seenPhrases();
  if (phrases.length === 0) {
    return `<p class="muted" style="margin-top:16px">Phrases you meet on Home and after lessons will collect here.</p>`;
  }
  const open = openPhraseId ? phrases.find((p) => p.id === openPhraseId) : undefined;
  const cards = phrases.map((p) => `<button class="dex-card phrase-card ${phraseBoxClass(p)}" data-action="phrase-open" data-phrase="${escapeHtml(p.id)}"><span class="dex-spelling">${escapeHtml(p.expression)}</span>${phraseKindBadge(p)}</button>`).join('');
  return `<div class="actions" style="margin-top:14px;align-items:center"><span class="muted">${phrases.length} phrase${phrases.length === 1 ? '' : 's'} met so far.</span>${practice ? '' : `<button class="button small" data-action="phrase-practice-start">Practice phrases</button>`}</div>
    ${practice ? renderPractice(practice) : ''}
    ${open && !practice ? renderDetail(open) : ''}
    <div class="dex-grid">${cards}</div>`;
}

/** Handles the Phrases tab's actions; false when the action isn't one of them. */
export function onPhraseDexAction(action: string, target: HTMLElement): boolean {
  if (action === 'phrase-practice-start') startPhrasePractice();
  else if (action === 'phrase-practice-end') practice = null;
  else if (action === 'phrase-practice-pick' && practice && practice.picked === null) {
    practice.picked = target.dataset.option ?? '';
    if (practice.picked === practice.items[practice.index]?.answer) practice.correct++;
  } else if (action === 'phrase-practice-next' && practice) {
    practice.index++;
    practice.picked = null;
  } else if (action === 'phrase-open') openPhraseId = target.dataset.phrase ?? null;
  else if (action === 'phrase-close') openPhraseId = null;
  else return false;
  return true;
}
