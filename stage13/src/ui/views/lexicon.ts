/** Stage 13 My Lexicon: register/match/edit/study personal vocabulary, reusing Stage12's real
 * matching logic (myLexicon.ts) against the real Pilot50 word pool -- never auto-resolving an
 * ambiguous (multi-sense) match, never fabricating content for unmatched entries.
 */
import { app, ensureAllChaptersLoadedForMatching } from '../../appState.js';
import * as lex from '../../../../stage12/src/myLexicon.js';
import type { LearningEvent, LexiconEntry, LexiconStatus, LexiconType } from '../../../../stage12/src/types.js';
import { weightedPick } from '../../../../stage11/src/adaptivePractice.js';
import { buildMatchingPolicy, loadLexiconPolicy } from '../../engine/lexiconPolicyLoader.js';
import { escapeHtml, openDialog, closeDialog, closeButton, toast } from '../dom.js';
import { icon } from '../icons.js';
import { render } from '../renderLoop.js';
import { startLessonWithPlan } from './study.js';
import type { LessonPlan } from '../../../../stage12/src/types.js';

let statusFilter: LexiconStatus | 'all' = 'all';
let typeFilter: LexiconType | 'all' = 'all';
let statusList: LexiconStatus[] = ['new_to_me', 'forgotten', 'know_it_dont_use_it'];
let typeList: LexiconType[] = ['word', 'phrasal_verb', 'idiom', 'collocation', 'chunk', 'sentence', 'other'];
let statusWeightPolicy = { statusInitialWeight: { new_to_me: 1.6, forgotten: 1.8, know_it_dont_use_it: 0.8 } as Partial<Record<LexiconStatus, number>> };

const STATUS_LABELS: Record<LexiconStatus, string> = {
  new_to_me: 'New to me',
  forgotten: 'Forgotten',
  know_it_dont_use_it: "Know it, don't use it",
};
const TYPE_LABELS: Record<LexiconType, string> = {
  word: 'Word',
  phrasal_verb: 'Phrasal verb',
  idiom: 'Idiom',
  collocation: 'Collocation',
  chunk: 'Chunk',
  sentence: 'Sentence',
  other: 'Other',
};

interface PersonalPracticeSession {
  entries: LexiconEntry[];
  index: number;
  revealed: boolean;
  shownAt: number;
}
let personalSession: PersonalPracticeSession | null = null;

/** Weighted-random order favoring lower status weight (new_to_me/forgotten over
 * know_it_dont_use_it) -- reuses Stage11's weightedPick, same pattern as study.ts's
 * weightedShuffleWithinBands, just weighted by lexicon status instead of mastery estimate. */
export function weightedOrderEntries(entries: LexiconEntry[], rand: () => number = Math.random): LexiconEntry[] {
  const remaining = [...entries];
  const out: LexiconEntry[] = [];
  while (remaining.length > 0) {
    const weights: Record<string, number> = {};
    for (const e of remaining) weights[e.id] = lex.statusWeight(e.status, statusWeightPolicy);
    const pickedId = weightedPick(weights, rand) ?? remaining[0]!.id;
    const idx = remaining.findIndex((e) => e.id === pickedId);
    out.push(remaining[idx]!);
    remaining.splice(idx, 1);
  }
  return out;
}

let policyLoaded = false;
async function ensurePolicyLoaded(): Promise<void> {
  if (policyLoaded) return;
  const raw = await loadLexiconPolicy();
  statusList = raw.statusList;
  typeList = raw.typeList;
  statusWeightPolicy = { statusInitialWeight: raw.statusInitialWeight as Partial<Record<LexiconStatus, number>> };
  policyLoaded = true;
}

export async function renderLexicon(main: HTMLElement): Promise<void> {
  if (personalSession) {
    renderPersonalPractice(main);
    return;
  }
  await ensurePolicyLoaded();
  const filtered = lex.filterEntries(app.lexiconEntries, {
    status: statusFilter === 'all' ? undefined : statusFilter,
    type: typeFilter === 'all' ? undefined : typeFilter,
  });
  const ordered = lex.orderByStatusWeight(filtered, statusWeightPolicy).reverse();

  main.innerHTML = `
  <div class="section-head"><div><span class="eyebrow muted">FROM YOUR EVERYDAY ENGLISH</span><h1 style="margin-top:10px">Keep what catches you.</h1></div><div class="actions"><button class="button secondary" data-action="lexicon-study-session">${icon('layers')}Study saved words</button><button class="button" data-action="lexicon-add">${icon('plus')}Capture</button></div></div>
  <p class="muted">Words you discover, forget, or understand but don't yet use. Studying here favors what's new to you or forgotten -- not a strict first-in-first-out order.</p>
  <div class="toolbar">
    <label><span class="sr-only">Status</span><select id="lexicon-status-filter"><option value="all">All statuses</option>${statusList.map((s) => `<option value="${s}" ${statusFilter === s ? 'selected' : ''}>${STATUS_LABELS[s]}</option>`).join('')}</select></label>
    <label><span class="sr-only">Type</span><select id="lexicon-type-filter"><option value="all">All types</option>${typeList.map((t) => `<option value="${t}" ${typeFilter === t ? 'selected' : ''}>${TYPE_LABELS[t]}</option>`).join('')}</select></label>
    <span class="muted" style="font-size:14px">${ordered.length} shown</span>
  </div>
  ${ordered.length ? ordered.map(entryCard).join('') : `<div class="empty"><strong>Your next discovery belongs here.</strong><p>Save an expression with its original context. We'll try to connect it to the words you already have.</p><button class="button secondary" data-action="lexicon-add">Capture an expression</button></div>`}
  `;
}

function entryCard(entry: LexiconEntry): string {
  const confidencePill = entry.matchConfidence === 'needs_confirmation'
    ? `<span class="pill warm">Needs confirmation</span>`
    : entry.matchConfidence === 'auto_high'
      ? `<span class="pill">Linked</span>`
      : `<span class="pill">Personal</span>`;
  return `<article class="collection-card">
    <div class="section-head"><h3>${escapeHtml(entry.expression)}</h3><span class="pill">${STATUS_LABELS[entry.status]}</span></div>
    <span class="muted" style="font-size:13px">${TYPE_LABELS[entry.type]} · ${confidencePill}</span>
    ${entry.originalContexts.length ? `<p class="context">${escapeHtml(entry.originalContexts[entry.originalContexts.length - 1]!.text)}</p>` : ''}
    ${entry.meaning ? `<p class="muted" style="font-size:13px">${escapeHtml(entry.meaning)}</p>` : ''}
    <div class="actions" style="margin-top:16px">
      ${entry.matchConfidence === 'needs_confirmation' ? `<button class="button small" data-action="lexicon-confirm" data-id="${escapeHtml(entry.id)}">Confirm match</button>` : `<button class="button secondary small" data-action="lexicon-study" data-id="${escapeHtml(entry.id)}">Study</button>`}
      <button class="button ghost small" data-action="lexicon-edit" data-id="${escapeHtml(entry.id)}">Edit</button>
    </div>
  </article>`;
}

function openForm(existing: LexiconEntry | null): void {
  const e = existing;
  openDialog(`<div class="dialog-head"><h2>${e ? 'Edit your discovery' : 'Capture a discovery'}</h2>${closeButton()}</div>
    <form id="lexicon-form" data-id="${escapeHtml(e?.id ?? '')}"><div class="form-grid">
      <label class="field">Expression<input name="expression" value="${escapeHtml(e?.expression ?? '')}" required ${e ? 'readonly' : ''}></label>
      <label class="field">Status<select name="status">${statusList.map((s) => `<option value="${s}" ${e?.status === s ? 'selected' : ''}>${STATUS_LABELS[s]}</option>`).join('')}</select></label>
      <label class="field">Type<select name="type">${typeList.map((t) => `<option value="${t}" ${e?.type === t ? 'selected' : ''}>${TYPE_LABELS[t]}</option>`).join('')}</select></label>
      <label class="field">Meaning (your own words)<textarea name="meaning">${escapeHtml(e?.meaning ?? '')}</textarea></label>
      <label class="field">Original context<textarea name="context" placeholder="The sentence or conversation where you found it"></textarea></label>
      <label class="field">Source<input name="source" value="${escapeHtml(e?.source ?? '')}" placeholder="A book, video link, time stamp, or conversation"></label>
      <label class="field">Personal note<textarea name="personalNote">${escapeHtml(e?.personalNote ?? '')}</textarea></label>
      <button class="button" type="submit">${e ? 'Save changes' : 'Save discovery'}</button>
      ${e ? `<button class="text-button" type="button" data-action="lexicon-delete" data-id="${escapeHtml(e.id)}">Delete this discovery</button>` : ''}
    </div></form>`);
}

export async function onLexiconAction(action: string, target: HTMLElement): Promise<void> {
  if (action === 'lexicon-add') {
    await ensureAllChaptersLoadedForMatching();
    openForm(null);
  } else if (action === 'lexicon-edit') {
    const entry = app.lexiconEntries.find((e) => e.id === target.dataset.id) ?? null;
    openForm(entry);
  } else if (action === 'lexicon-delete') {
    const id = target.dataset.id;
    app.lexiconEntries = app.lexiconEntries.filter((e) => e.id !== id);
    await app.persist();
    closeDialog();
    render();
    toast('Discovery deleted.');
  } else if (action === 'lexicon-confirm') {
    await ensureAllChaptersLoadedForMatching();
    await openConfirmDialog(target.dataset.id!);
  } else if (action === 'lexicon-reject') {
    const entry = app.lexiconEntries.find((e) => e.id === target.dataset.id);
    if (!entry) return;
    app.lexiconEntries = app.lexiconEntries.map((e) => (e.id === entry.id ? lex.rejectMatch(e) : e));
    await app.persist();
    closeDialog();
    render();
  } else if (action === 'lexicon-pick-sense') {
    const entryId = target.dataset.id!;
    const headwordId = target.dataset.headword!;
    const senseId = target.dataset.sense || null;
    const entry = app.lexiconEntries.find((e) => e.id === entryId);
    if (!entry) return;
    app.lexiconEntries = app.lexiconEntries.map((e) => (e.id === entryId ? lex.confirmMatch(e, headwordId, senseId) : e));
    await app.persist();
    closeDialog();
    render();
    toast('Linked to your existing word pool.');
  } else if (action === 'lexicon-study') {
    await studyEntry(target.dataset.id!);
  } else if (action === 'lexicon-study-session') {
    await startLexiconSession();
  } else if (action === 'personal-reveal' && personalSession) {
    personalSession.revealed = true;
    render();
  } else if (action === 'personal-rate') {
    submitPersonalRating(Number(target.dataset.rating) as 1 | 2 | 3 | 4);
  } else if (action === 'personal-end') {
    personalSession = null;
    render();
  }
}

async function openConfirmDialog(entryId: string): Promise<void> {
  const entry = app.lexiconEntries.find((e) => e.id === entryId);
  if (!entry) return;
  const policy = await buildMatchingPolicy();
  const pool = app.contentStore.getWordSummaries(app.chapters.flatMap((c) => c.headwordIds));
  const resolution = lex.resolveMatch(entry.expression, pool, policy);
  const candidateCards = resolution.candidates.map((c) => ({ c, card: app.contentStore.getCard(c.headwordId) }));

  openDialog(`<div class="dialog-head"><h2>Which one did you mean?</h2>${closeButton()}</div>
    <p class="muted">"${escapeHtml(entry.expression)}" could match more than one entry, or has more than one sense. Pick the right one, or keep it as your own independent entry.</p>
    <div class="sense-picker">
      ${candidateCards.map(({ c, card }) => (card ? card.senses.map((s) => `<button class="match-card" data-action="lexicon-pick-sense" data-id="${escapeHtml(entry.id)}" data-headword="${escapeHtml(c.headwordId)}" data-sense="${escapeHtml(s.sense_id)}"><span><strong>${escapeHtml(card.word.spelling)}</strong><br><span class="muted" style="font-size:13px">${escapeHtml(s.english_definition)}</span></span>${icon('check')}</button>`).join('') : '')).join('')}
    </div>
    <button class="button ghost" data-action="lexicon-reject" data-id="${escapeHtml(entry.id)}">None of these -- keep as my own entry</button>`);
}

async function studyEntry(entryId: string): Promise<void> {
  const entry = app.lexiconEntries.find((e) => e.id === entryId);
  if (!entry) return;
  const identity = lex.identityForLexiconEntry(entry);
  const card = app.contentStore.getCard(identity.headwordId);
  if (!card) {
    // Not linked to a prepared word -- study it from the learner's OWN notes only, via the
    // personal-practice flow below. Never fabricates a definition/example for it.
    startPersonalPractice([entry]);
    return;
  }
  const plan: LessonPlan = {
    lessonId: `lex-${entry.id}`,
    path: 'my_lexicon',
    kind: 'normal',
    waveId: null,
    items: [{ headwordId: identity.headwordId, group: 'my_lexicon', priorityScore: 50 }],
    targetQuestionCount: 1,
    estimatedMinutes: 0.5,
  };
  location.hash = 'study';
  startLessonWithPlan(plan);
}

/** Dedicated "study my saved words" session (real-usage feature request). Partitions entries
 * into those linked to a real, loaded Stage10 card (studied through the exact same real
 * question/grading pipeline as Study, just entered from here) and personal-only entries (no
 * real card exists -- studied from the learner's own expression/meaning/context text only,
 * self-rated, never a fabricated question). Order within each group is weighted-random favoring
 * new_to_me/forgotten over know_it_dont_use_it. */
export async function startLexiconSession(): Promise<void> {
  await ensureAllChaptersLoadedForMatching();
  await ensurePolicyLoaded();
  if (app.lexiconEntries.length === 0) {
    toast('Save a few expressions first.');
    return;
  }
  const matched: LexiconEntry[] = [];
  const personalOnly: LexiconEntry[] = [];
  for (const entry of app.lexiconEntries) {
    const identity = lex.identityForLexiconEntry(entry);
    if (app.contentStore.getCard(identity.headwordId)) matched.push(entry);
    else personalOnly.push(entry);
  }

  if (matched.length > 0) {
    const ordered = weightedOrderEntries(matched);
    const plan: LessonPlan = {
      lessonId: `lex-session-${Date.now()}`,
      path: 'my_lexicon',
      kind: 'normal',
      waveId: null,
      items: ordered.map((e) => ({ headwordId: lex.identityForLexiconEntry(e).headwordId, group: 'my_lexicon', priorityScore: lex.statusWeight(e.status, statusWeightPolicy) })),
      targetQuestionCount: ordered.length,
      estimatedMinutes: Math.round(((ordered.length * 18) / 60) * 10) / 10,
    };
    location.hash = 'study';
    startLessonWithPlan(plan);
    if (personalOnly.length > 0) {
      toast(`${personalOnly.length} saved expression(s) aren't linked to a prepared word -- practice those separately from My Lexicon when you're ready.`);
    }
  } else {
    startPersonalPractice(personalOnly);
  }
}

function startPersonalPractice(entries: LexiconEntry[]): void {
  personalSession = { entries: weightedOrderEntries(entries), index: 0, revealed: false, shownAt: Date.now() };
  render();
}

function renderPersonalPractice(main: HTMLElement): void {
  if (!personalSession) return;
  if (personalSession.index >= personalSession.entries.length) {
    main.innerHTML = `<div class="study-wrap result"><span class="eyebrow muted">SESSION COMPLETE</span><div class="result-big">${personalSession.entries.length}</div><h1>Personal entries reviewed.</h1><p class="muted">Your self-ratings are saved and feed the same review schedule as everything else.</p><div class="actions" style="justify-content:center;margin-top:20px"><button class="button" data-action="personal-end">Back to My Lexicon</button></div></div>`;
    return;
  }
  const entry = personalSession.entries[personalSession.index]!;
  const latestContext = entry.originalContexts[entry.originalContexts.length - 1];
  main.innerHTML = `<div class="study-wrap">
    <div class="study-meta"><span>Personal practice</span><button class="text-button" data-action="personal-end">End session</button></div>
    <progress value="${personalSession.index}" max="${personalSession.entries.length}"></progress>
    <div class="study-meta"><span>${personalSession.index + 1} of ${personalSession.entries.length}</span><span class="pill">${STATUS_LABELS[entry.status]}</span></div>
    <section class="study-card">
      <span class="eyebrow muted">${TYPE_LABELS[entry.type]} · not yet linked to a prepared word</span>
      <h2 style="font:44px Georgia;margin:10px 0">${escapeHtml(entry.expression)}</h2>
      ${latestContext ? `<blockquote class="example">${escapeHtml(latestContext.text)}</blockquote>` : ''}
      ${personalSession.revealed ? `
        ${entry.meaning ? `<p class="definition">${escapeHtml(entry.meaning)}</p>` : '<p class="muted">You didn\'t save a meaning for this one -- just rate your own recall.</p>'}
        ${entry.personalNote ? `<p class="muted" style="font-size:14px">${escapeHtml(entry.personalNote)}</p>` : ''}
        <div class="ratings" style="margin-top:20px">
          <button class="rating again" data-action="personal-rate" data-rating="1">Didn't recall<small>Again</small></button>
          <button class="rating" data-action="personal-rate" data-rating="2">Partly<small>Hard</small></button>
          <button class="rating known" data-action="personal-rate" data-rating="3">Remembered<small>Good</small></button>
        </div>` : `
        <div class="reveal-prompt"><p class="muted">Try to recall the meaning before checking.</p><button class="button" data-action="personal-reveal">Show meaning</button></div>`}
    </section>
  </div>`;
}

function submitPersonalRating(rating: 1 | 2 | 3 | 4): void {
  if (!personalSession) return;
  const entry = personalSession.entries[personalSession.index];
  if (!entry) return;
  const identity = lex.identityForLexiconEntry(entry);
  const responseTimeMs = Date.now() - personalSession.shownAt;
  const event: LearningEvent = {
    questionId: `personal-${entry.id}-${Date.now()}`,
    headwordId: identity.headwordId,
    senseId: identity.senseId,
    // Nominal placeholder type -- no real Stage10 question was generated for this personal
    // entry, this only needs to be a valid enum value so ability-mapping lookups don't choke.
    questionType: 'word_to_definition',
    result: 'self_rated',
    userAnswer: null,
    selectedDistractor: null,
    responseTimeMs,
    hintUsed: false,
    attemptCount: 1,
    answeredAt: Date.now(),
    selfRating: rating,
    errorType: null,
    answerMode: 'self_assessment',
  };
  app.orch.recordAnswer(event.questionId, event, null, {});
  app.persist().catch(() => undefined);
  personalSession.index++;
  personalSession.revealed = false;
  personalSession.shownAt = Date.now();
  render();
}

export async function handleLexiconFormSubmit(form: HTMLFormElement): Promise<void> {
  const data = new FormData(form);
  const expression = String(data.get('expression') ?? '').trim();
  if (!expression) return;
  const id = form.dataset.id;
  const contextText = String(data.get('context') ?? '').trim();

  if (id) {
    app.lexiconEntries = app.lexiconEntries.map((e) => e.id !== id ? e : {
      ...e,
      status: data.get('status') as LexiconStatus,
      type: data.get('type') as LexiconType,
      meaning: String(data.get('meaning') ?? '').trim() || null,
      personalNote: String(data.get('personalNote') ?? '').trim() || null,
      source: String(data.get('source') ?? '').trim() || null,
      originalContexts: contextText ? [...e.originalContexts, { text: contextText, source: String(data.get('source') ?? '') || null, capturedAtUtc: new Date().toISOString() }] : e.originalContexts,
    });
  } else {
    const policy = await buildMatchingPolicy();
    const raw = await loadLexiconPolicy();
    const pool = app.contentStore.getWordSummaries(app.chapters.flatMap((c) => c.headwordIds));
    const result = lex.registerExpression(app.lexiconEntries, {
      expression,
      status: data.get('status') as LexiconStatus,
      type: data.get('type') as LexiconType,
      meaning: String(data.get('meaning') ?? '').trim() || null,
      personalNote: String(data.get('personalNote') ?? '').trim() || null,
      source: String(data.get('source') ?? '').trim() || null,
      contextText: contextText || null,
    }, pool, policy, raw.maxOriginalContextsStored, new Date().toISOString(), () => crypto.randomUUID());
    app.lexiconEntries = result.entries;
    if (!result.isNew) toast('You already had this one -- added your new context to the existing entry.');
    else if (result.entry.matchConfidence === 'needs_confirmation') toast('Saved -- this one needs you to confirm which word/sense it matches.');
  }

  await app.persist();
  closeDialog();
  render();
  toast('Discovery saved.');
}

export function onLexiconFilterChange(select: HTMLSelectElement): void {
  if (select.id === 'lexicon-status-filter') statusFilter = select.value as LexiconStatus | 'all';
  if (select.id === 'lexicon-type-filter') typeFilter = select.value as LexiconType | 'all';
  render();
}
