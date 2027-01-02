/** Lesson pre-check: an optional quick check, offered when a lesson starts, of the lesson's new
 * words. One multiple-choice question per word (the level test's question pool, peek-only) plus a
 * Sure / Not sure / Guessed rating. Nothing here records an FSRS card or question history.
 *
 * Outcome (stage14 levelTest/precheck.ts decides what passes):
 *  - Some words passed (right + Sure): those senses are skipped as before, and the words' slots
 *    are dropped from this lesson. No new word is pulled in to fill them.
 *  - Every word passed: nothing is skipped yet. A deep check follows -- per word, a question on
 *    another of its senses or, failing that, a collocation of it. A sure right answer there marks
 *    the word mastered (app.markMasteredByCheck: graduated, so shown in the Word Dex, and skipped
 *    from lessons). A word with no such question falls back to the plain pre-check skip. If every
 *    word ends up mastered or skipped, the lesson completes at once.
 *  - A word answered but not passed (in the pre-check or the deep check) goes straight to the
 *    teach screen in the lesson -- for the sense it missed -- without "Do you know this word?".
 */
import { app } from '../../appState.js';
import { escapeHtml } from '../dom.js';
import { render } from '../renderLoop.js';
import type { Card, GeneratedQuestion } from '../../../../stage10/src/types.js';
import type { EnrichedSense } from '../../../../stage14/src/types.js';
import type { LevelTestCategory } from '../../../../stage14/src/lessonWave/slotQuestions.js';
import { CONFIDENCES, isCorrectChoice, type Confidence, type Tier } from '../../../../stage14/src/levelTest/levelTest.js';
import { allPrecheckPassed, isLikelyKnown, isSurePass, PRECHECK_CONFIG, precheckSkippedSenses, type PrecheckAnswer } from '../../../../stage14/src/levelTest/precheck.js';
import { CONFIDENCE_BUTTONS, levelTestResolver } from './levelTest.js';

interface PrecheckItem {
  headwordId: string;
  senseId: string;
  tier: Tier | undefined;
  spelling: string;
  question: GeneratedQuestion;
}

interface DeepAnswer {
  headwordId: string;
  senseId: string;
  passed: boolean;
}

/** What happened to each offered word, for the result screen. */
type WordOutcome = 'skipped' | 'mastered' | 'teach' | 'not_asked';

/** What the lesson does with the pre-check: drop these words' slots, send these words straight to
 * the teach screen (for this sense, or the intro sense when null), or complete right away. */
export interface PrecheckOutcome {
  removedHeadwordIds: Set<string>;
  teachDirect: Map<string, string | null>;
  completeLesson: boolean;
}

interface PrecheckState {
  stage: 'offer' | 'question' | 'deep' | 'result';
  items: PrecheckItem[];
  index: number;
  chosen: string | null;
  answers: PrecheckAnswer[];
  deepItems: PrecheckItem[];
  deepAnswers: DeepAnswer[];
  outcomes: Map<string, WordOutcome>;
  outcome: PrecheckOutcome | null;
  onDone: (outcome: PrecheckOutcome) => void;
  /** False for a practice lesson: the check only shapes that lesson -- nothing is marked
   * mastered, skipped or saved. */
  record: boolean;
}

const CATEGORY_ORDER: readonly LevelTestCategory[] = ['vocabulary', 'nuance', 'collocation'];
/** The deep check asks nuance and collocation (deepening) questions before plain vocabulary. */
const DEEP_CATEGORY_ORDER: readonly LevelTestCategory[] = ['nuance', 'collocation', 'vocabulary'];
const NO_OUTCOME: PrecheckOutcome = { removedHeadwordIds: new Set(), teachDirect: new Map(), completeLesson: false };

let state: PrecheckState | null = null;

/** Words to send straight to the teach screen, handed to the next lesson once by
 * takePrecheckTeachDirect, so the list never reaches a later lesson. */
let teachDirect = new Map<string, string | null>();

/** Returns the words to teach directly (headwordId -> sense to teach, null for the intro sense)
 * and clears the list. */
export function takePrecheckTeachDirect(): Map<string, string | null> {
  const out = teachDirect;
  teachDirect = new Map();
  return out;
}

function questionFor(headwordId: string, card: Card, sense: EnrichedSense, categories: readonly LevelTestCategory[], seed: number): GeneratedQuestion | null {
  for (const category of categories) {
    const q = levelTestResolver.levelTestQuestion(headwordId, card, sense, category, seed);
    if (q) return q;
  }
  return null;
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
    const question = questionFor(headwordId, card, sense, CATEGORY_ORDER, seed);
    if (question) items.push({ headwordId, senseId: sense.senseId, tier, spelling: card.word.spelling, question });
  }
  return items;
}

/** The deep-check question for a word that passed the pre-check: another, not-skipped sense of
 * it first (any category), else a collocation question on the sense already checked. Null when
 * the word has neither -- it then falls back to the plain pre-check skip. */
function buildDeepItem(item: PrecheckItem, seed: number): PrecheckItem | null {
  const card = app.contentStore.getCard(item.headwordId);
  const senses = app.enrichment.get(item.headwordId)?.coreSenses ?? [];
  if (!card) return null;
  for (const sense of senses) {
    if (sense.senseId === item.senseId || app.skippedSenses.has(sense.senseId)) continue;
    const q = questionFor(item.headwordId, card, sense, DEEP_CATEGORY_ORDER, seed);
    if (q) return { ...item, senseId: sense.senseId, tier: sense.tier as Tier | undefined, question: q };
  }
  const checked = senses.find((s) => s.senseId === item.senseId);
  const q = checked ? questionFor(item.headwordId, card, checked, ['collocation'], seed + 1) : null;
  // A collocation question only counts as "deeper" when the pre-check did not already ask one.
  return q && q.questionType !== item.question.questionType ? { ...item, question: q } : null;
}

export function isPrecheckActive(): boolean {
  return state !== null;
}

/** Shows the offer screen; the learner may start the check or go straight to the lesson. */
export function offerPrecheck(items: PrecheckItem[], onDone: (outcome: PrecheckOutcome) => void, record = true): void {
  state = { stage: 'offer', items, index: 0, chosen: null, answers: [], deepItems: [], deepAnswers: [], outcomes: new Map(), outcome: null, onDone, record };
  teachDirect = new Map();
}

/** After the last pre-check answer (or "skip the rest"): either starts the deep check or settles. */
function finishPrecheck(): void {
  if (!state) return;
  if (allPrecheckPassed(state.answers, state.items.length, app.startTier)) {
    const seed = Date.now() % 100000;
    const deepItems = state.items.map((it) => buildDeepItem(it, seed)).filter((d): d is PrecheckItem => d !== null);
    if (deepItems.length > 0) {
      state = { ...state, stage: 'deep', deepItems, index: 0, chosen: null };
      return;
    }
  }
  settle();
}

/** Applies the results and shows the result screen. */
function settle(): void {
  if (!state) return;
  const removed = new Set<string>();
  const teach = new Map<string, string | null>();
  const outcomes = new Map<string, WordOutcome>();
  if (state.stage === 'deep') {
    // Every word passed the pre-check. Deep-checked words are mastered or taught; words with no
    // deep question fall back to the plain pre-check skip.
    const deep = new Map(state.deepAnswers.map((d) => [d.headwordId, d]));
    const deepAsked = new Set(state.deepItems.map((d) => d.headwordId));
    const fallbackSkips: string[] = [];
    for (const it of state.items) {
      const d = deep.get(it.headwordId);
      if (d?.passed) {
        if (state.record) app.markMasteredByCheck(it.headwordId);
        removed.add(it.headwordId);
        outcomes.set(it.headwordId, 'mastered');
      } else if (d) {
        teach.set(it.headwordId, d.senseId);
        outcomes.set(it.headwordId, 'teach');
      } else if (deepAsked.has(it.headwordId)) {
        // "Skip the rest" during the deep check: nothing is decided for this word.
        outcomes.set(it.headwordId, 'not_asked');
      } else {
        fallbackSkips.push(it.senseId);
        removed.add(it.headwordId);
        outcomes.set(it.headwordId, 'skipped');
      }
    }
    if (state.record) app.applyPrecheckSkips(fallbackSkips);
  } else {
    const answered = new Set(state.answers.map((a) => a.senseId));
    const skipped = new Set(precheckSkippedSenses(state.answers, app.startTier));
    if (state.record) app.applyPrecheckSkips([...skipped]);
    for (const it of state.items) {
      if (skipped.has(it.senseId)) {
        removed.add(it.headwordId);
        outcomes.set(it.headwordId, 'skipped');
      } else if (answered.has(it.senseId)) {
        teach.set(it.headwordId, null);
        outcomes.set(it.headwordId, 'teach');
      } else {
        outcomes.set(it.headwordId, 'not_asked');
      }
    }
  }
  const completeLesson = state.items.length > 0 && state.items.every((it) => removed.has(it.headwordId));
  teachDirect = teach;
  state = { ...state, stage: 'result', outcomes, outcome: { removedHeadwordIds: removed, teachDirect: teach, completeLesson } };
  if (state.record) app.persist().catch(() => undefined);
}

function close(): void {
  if (!state) return;
  const { onDone, outcome } = state;
  state = null;
  onDone(outcome ?? NO_OUTCOME);
}

/** Handles precheck-* actions; returns true when it handled one. */
export function onPrecheckAction(action: string, target: HTMLElement): boolean {
  if (!state || !action.startsWith('precheck-')) return false;
  if (action === 'precheck-start') {
    state = { ...state, stage: 'question' };
  } else if (action === 'precheck-skip' || action === 'precheck-continue') {
    // "Skip the rest" mid-check still applies what was already answered.
    if (state.stage === 'question' && state.answers.length > 0) finishPrecheck();
    if (state.stage === 'deep') settle();
    close();
    return true;
  } else if (action === 'precheck-choose' && (state.stage === 'question' || state.stage === 'deep') && !state.chosen) {
    state = { ...state, chosen: target.dataset.option ?? null };
  } else if (action === 'precheck-confidence' && state.chosen) {
    const confidence = target.dataset.confidence as Confidence | undefined;
    if (!confidence || !CONFIDENCES.includes(confidence)) return true;
    if (state.stage === 'deep') {
      const item = state.deepItems[state.index]!;
      state.deepAnswers.push({ headwordId: item.headwordId, senseId: item.senseId, passed: isSurePass({ correct: isCorrectChoice(item.question, state.chosen), confidence }) });
      state = { ...state, chosen: null, index: state.index + 1 };
      if (state.index >= state.deepItems.length) settle();
    } else {
      const item = state.items[state.index]!;
      state.answers.push({ senseId: item.senseId, tier: item.tier, correct: isCorrectChoice(item.question, state.chosen), confidence });
      state = { ...state, chosen: null, index: state.index + 1 };
      if (state.index >= state.items.length) finishPrecheck();
    }
  } else {
    return true;
  }
  render();
  return true;
}

const OUTCOME_LABELS: Record<WordOutcome, string> = {
  mastered: 'mastered -- added to your Word Dex',
  skipped: 'already known -- skipped',
  teach: 'taught in this lesson',
  not_asked: 'in this lesson as usual',
};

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
    const outcome = state.outcome;
    const gone = outcome?.removedHeadwordIds.size ?? 0;
    const mastered = [...state.outcomes.values()].filter((o) => o === 'mastered').length;
    const heading = outcome?.completeLesson
      ? (state.record ? 'Lesson complete -- you knew them all' : 'Practice complete -- you knew them all')
      : gone > 0
        ? `${gone} word${gone === 1 ? '' : 's'} out of this lesson`
        : 'All words stay in the lesson';
    main.innerHTML = `<div class="study-wrap" data-testid="precheck-result">
      <span class="eyebrow muted">PRE-CHECK</span>
      <h1 style="margin-top:10px">${heading}</h1>
      <ul class="precheck-list">${state.items
        .map((it) => `<li><strong>${escapeHtml(it.spelling)}</strong> <span class="muted">${OUTCOME_LABELS[state!.outcomes.get(it.headwordId) ?? 'not_asked']}</span></li>`)
        .join('')}</ul>
      <p class="muted">${!state.record ? 'Practice lesson: known words just leave this practice -- nothing is recorded.' : `${mastered > 0 ? 'Mastered words stay in your Word Dex. ' : ''}Skipped words can be brought back from Settings.`}</p>
      <div class="actions" style="margin-top:16px"><button class="button" data-action="precheck-continue">${outcome?.completeLesson ? 'Finish the lesson' : 'Continue to the lesson'}</button></div>
    </div>`;
    return;
  }
  const deep = state.stage === 'deep';
  const list = deep ? state.deepItems : state.items;
  const item = list[state.index];
  if (!item) return;
  const q = item.question;
  const chosen = state.chosen;
  main.innerHTML = `<div class="study-wrap" data-testid="${deep ? 'precheck-deep' : 'precheck-question'}">
    <div class="study-meta"><span>${deep ? 'Deep check' : 'Pre-check'} · ${state.index + 1}/${list.length}</span><button class="text-button" data-action="precheck-skip">Skip the rest</button></div>
    ${deep && state.index === 0 ? `<p class="muted">You knew every word. One more each -- another meaning or a collocation -- and a sure right answer marks the word mastered.</p>` : ''}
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
