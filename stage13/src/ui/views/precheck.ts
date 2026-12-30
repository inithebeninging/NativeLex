/** Lesson pre-check: an optional quick check, offered when a lesson starts, of the lesson's new
 * words. One multiple-choice question per word (the level test's question pool, peek-only) plus a
 * Sure / Not sure / Guessed rating. A sure right answer on a sense the learner very likely knows
 * at their start tier skips that sense (stage14 levelTest/precheck.ts); the lesson is then built
 * again without it. Nothing here records a learning event: FSRS, graduation, question history
 * and Word Dex are untouched -- only the pre-check skip list changes (app.applyPrecheckSkips).
 */
import { app } from '../../appState.js';
import { escapeHtml } from '../dom.js';
import { render } from '../renderLoop.js';
import type { GeneratedQuestion } from '../../../../stage10/src/types.js';
import type { LevelTestCategory } from '../../../../stage14/src/lessonWave/slotQuestions.js';
import { CONFIDENCES, isCorrectChoice, type Confidence, type Tier } from '../../../../stage14/src/levelTest/levelTest.js';
import { isLikelyKnown, PRECHECK_CONFIG, precheckSkippedSenses, type PrecheckAnswer } from '../../../../stage14/src/levelTest/precheck.js';
import { CONFIDENCE_BUTTONS, levelTestResolver } from './levelTest.js';

interface PrecheckItem {
  headwordId: string;
  senseId: string;
  tier: Tier | undefined;
  spelling: string;
  question: GeneratedQuestion;
}

interface PrecheckState {
  stage: 'offer' | 'question' | 'result';
  items: PrecheckItem[];
  index: number;
  chosen: string | null;
  answers: PrecheckAnswer[];
  skipped: string[];
  /** Starts the lesson; `changed` is true when senses were skipped, so the plan is rebuilt. */
  onDone: (changed: boolean) => void;
}

const CATEGORY_ORDER: readonly LevelTestCategory[] = ['vocabulary', 'nuance', 'collocation'];

let state: PrecheckState | null = null;

/** Words answered in the last pre-check but not skipped (not right-and-sure). The learner has
 * already been asked about them, so the lesson's intro goes straight to the teach screen instead
 * of asking "Do you know this word?" again. Handed to the lesson once, by takePrecheckTeachDirect. */
let teachDirect = new Set<string>();

/** Returns the words to teach directly and clears the list, so it never reaches a later lesson. */
export function takePrecheckTeachDirect(): Set<string> {
  const out = teachDirect;
  teachDirect = new Set();
  return out;
}

/** One question per new word whose intro sense could be skipped at all (likely known at the
 * current start tier); words without such a question are simply left out. */
export function buildPrecheckItems(headwordIds: readonly string[], seed: number): PrecheckItem[] {
  const items: PrecheckItem[] = [];
  for (const headwordId of headwordIds) {
    if (items.length >= PRECHECK_CONFIG.maxWords) break;
    const sense = app.introSense(headwordId);
    const card = app.contentStore.getCard(headwordId);
    if (!sense || !card) continue;
    const tier = sense.tier as Tier | undefined;
    if (!isLikelyKnown(tier, app.startTier)) continue;
    let question: GeneratedQuestion | null = null;
    for (const category of CATEGORY_ORDER) {
      question = levelTestResolver.levelTestQuestion(headwordId, card, sense, category, seed);
      if (question) break;
    }
    if (question) items.push({ headwordId, senseId: sense.senseId, tier, spelling: card.word.spelling, question });
  }
  return items;
}

export function isPrecheckActive(): boolean {
  return state !== null;
}

/** Shows the offer screen; the learner may start the check or go straight to the lesson. */
export function offerPrecheck(items: PrecheckItem[], onDone: (changed: boolean) => void): void {
  state = { stage: 'offer', items, index: 0, chosen: null, answers: [], skipped: [], onDone };
  teachDirect = new Set();
}

function finish(): void {
  if (!state) return;
  const skipped = precheckSkippedSenses(state.answers, app.startTier);
  app.applyPrecheckSkips(skipped);
  state = { ...state, stage: 'result', skipped };
  app.persist().catch(() => undefined);
}

function close(): void {
  if (!state) return;
  const { onDone, skipped, answers, items } = state;
  const skippedSet = new Set(skipped);
  teachDirect = new Set(items.filter((it) => answers.some((a) => a.senseId === it.senseId) && !skippedSet.has(it.senseId)).map((it) => it.headwordId));
  state = null;
  onDone(skipped.length > 0);
}

/** Handles precheck-* actions; returns true when it handled one. */
export function onPrecheckAction(action: string, target: HTMLElement): boolean {
  if (!state || !action.startsWith('precheck-')) return false;
  if (action === 'precheck-start') {
    state = { ...state, stage: 'question' };
  } else if (action === 'precheck-skip' || action === 'precheck-continue') {
    // "Skip the rest" mid-check still applies what was already answered.
    if (state.stage === 'question' && state.answers.length > 0) finish();
    close();
    return true;
  } else if (action === 'precheck-choose' && state.stage === 'question' && !state.chosen) {
    state = { ...state, chosen: target.dataset.option ?? null };
  } else if (action === 'precheck-confidence' && state.chosen) {
    const confidence = target.dataset.confidence as Confidence | undefined;
    if (!confidence || !CONFIDENCES.includes(confidence)) return true;
    const item = state.items[state.index]!;
    state.answers.push({ senseId: item.senseId, tier: item.tier, correct: isCorrectChoice(item.question, state.chosen), confidence });
    state = { ...state, chosen: null, index: state.index + 1 };
    if (state.index >= state.items.length) finish();
  } else {
    return true;
  }
  render();
  return true;
}

export function renderPrecheck(main: HTMLElement): void {
  if (!state) return;
  if (state.stage === 'offer') {
    main.innerHTML = `<div class="study-wrap" data-testid="precheck-offer">
      <span class="eyebrow muted">BEFORE THIS LESSON</span>
      <h1 style="margin-top:10px">Quick pre-check</h1>
      <p class="muted">${state.items.length} new word${state.items.length === 1 ? '' : 's'} in this lesson. Already know some? Answer one question each -- words you get right and are sure of are skipped. Optional, and nothing you answer counts against you.</p>
      <div class="actions" style="margin-top:16px">
        <button class="button" data-action="precheck-start">Start pre-check</button>
        <button class="button ghost" data-action="precheck-skip">Skip -- go to the lesson</button>
      </div>
    </div>`;
    return;
  }
  if (state.stage === 'result') {
    const skipped = new Set(state.skipped);
    main.innerHTML = `<div class="study-wrap" data-testid="precheck-result">
      <span class="eyebrow muted">PRE-CHECK</span>
      <h1 style="margin-top:10px">${skipped.size > 0 ? `${skipped.size} skipped as known` : 'All words stay in the lesson'}</h1>
      <ul class="precheck-list">${state.items
        .map((it) => `<li><strong>${escapeHtml(it.spelling)}</strong> <span class="muted">${skipped.has(it.senseId) ? 'already known -- skipped' : 'taught in this lesson'}</span></li>`)
        .join('')}</ul>
      <p class="muted">Skipped words can be brought back from Settings.</p>
      <div class="actions" style="margin-top:16px"><button class="button" data-action="precheck-continue">Continue to the lesson</button></div>
    </div>`;
    return;
  }
  const item = state.items[state.index];
  if (!item) return;
  const q = item.question;
  const chosen = state.chosen;
  main.innerHTML = `<div class="study-wrap" data-testid="precheck-question">
    <div class="study-meta"><span>Pre-check · ${state.index + 1}/${state.items.length}</span><button class="text-button" data-action="precheck-skip">Skip the rest</button></div>
    <section class="study-card">
      <p class="definition" style="margin-top:4px">${escapeHtml(q.prompt)}</p>
      <div class="mcq-options">${(q.options ?? [])
        .map((o) => `<button class="mcq-option${chosen && o.id === chosen ? ' selected' : ''}" data-action="precheck-choose" data-option="${escapeHtml(o.id)}" ${chosen ? 'disabled' : ''}>${escapeHtml(o.label)}</button>`)
        .join('')}</div>
    </section>
    ${chosen
      ? `<p class="muted" style="margin-top:14px">How sure are you?</p>
    <div class="actions confidence-actions">${CONFIDENCE_BUTTONS.map((b) => `<button class="button ${b.cls}" data-action="precheck-confidence" data-confidence="${b.value}">${b.label}</button>`).join('')}</div>`
      : ''}
  </div>`;
}
