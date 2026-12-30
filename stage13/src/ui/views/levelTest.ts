/** Level test (#leveltest): Part 1 (12 questions, 4 each at B2/C1/C2) then Part 2 (6 at the
 * Part 1 level), multiple choice only, graded locally by option. After choosing an option the
 * learner rates it Sure / Not sure / Guessed; the rating weights the score (stage14 levelTest.ts). Nothing here records a
 * learning event -- FSRS, graduation, question history and Word Dex are untouched; only the
 * resulting start tier is saved (localStorage, via app.applyLevelTestResult).
 *
 * Also the first-visit onboarding dialog: [Start] or [Skip -- start from B2_1].
 */
import { app } from '../../appState.js';
import { closeDialog, escapeHtml, openDialog } from '../dom.js';
import { navigateTo } from '../router.js';
import { render } from '../renderLoop.js';
import { createSlotQuestionResolver } from '../../../../stage14/src/lessonWave/slotQuestions.js';
import { linkToCoreSense } from '../../../../stage14/src/generators/questionGuards.js';
import { buildLevelTestPool } from '../../../../stage14/src/levelTest/pool.js';
import {
  buildPart1, buildPart2, CONFIDENCES, isCorrectChoice, judgePart1, scoreLevelTest,
  type Confidence, type LevelTestAnswer, type LevelTestItem, type LevelTestResult,
} from '../../../../stage14/src/levelTest/levelTest.js';
import { mulberry32 } from '../../../../stage10/src/rng.js';
import { hasTakenLevelTest, DEFAULT_START_TIER } from '../../storage/levelTestStore.js';

interface TestSession {
  pool: LevelTestItem[];
  rand: () => number;
  part: 1 | 2;
  items: LevelTestItem[];
  index: number;
  chosen: string | null;
  part1: LevelTestItem[];
  part1Answers: LevelTestAnswer[];
  part2Answers: LevelTestAnswer[];
  result: LevelTestResult | null;
}

let session: TestSession | null = null;

export const CONFIDENCE_BUTTONS: ReadonlyArray<{ value: Confidence; label: string; cls: string }> = [
  { value: 'sure', label: 'Sure', cls: '' },
  { value: 'unsure', label: 'Not sure', cls: 'secondary' },
  { value: 'guess', label: 'Guessed', cls: 'ghost' },
];

/** The test's own resolver: the FULL enrichment (every sense, skipped or not), so the test is
 * the same whatever start point was saved before. Peek-only runtime calls -- nothing recorded. */
export const levelTestResolver = createSlotQuestionResolver({
  enrichment: (h) => app.enrichment.get(h),
  card: (h) => app.contentStore.getCard(h),
  graduationFor: (h, senseId) => app.graduationFor(h, senseId),
  get masterySignalConfig() {
    return app.masterySignalConfig;
  },
  forcedType: (h, card, type, seed) =>
    app.runtime.peekForcedType(card, type, seed, (q) => linkToCoreSense(q, app.enrichment.get(h), app.contentStore.getCard(h))),
  adaptive: () => null,
});

async function startTest(): Promise<void> {
  await app.contentStore.ensureChaptersLoadedUpTo(app.manifest.chapters.length - 1);
  const seed = Date.now() % 100000;
  const pool = buildLevelTestPool(levelTestResolver, app.enrichment.values(), (h) => app.contentStore.getCard(h), seed);
  const rand = mulberry32(seed);
  const part1 = buildPart1(pool, rand);
  session = { pool, rand, part: 1, items: part1, index: 0, chosen: null, part1, part1Answers: [], part2Answers: [], result: null };
  navigateTo('leveltest');
  render();
}

/** First visit only: offer the test once. */
export function maybeShowLevelTestOnboarding(): void {
  if (hasTakenLevelTest()) return;
  openDialog(`<div class="dialog-body" data-testid="level-test-onboarding">
    <h2>Find your starting point</h2>
    <p class="muted">An 18-question multiple-choice check (about 5 minutes). Lessons then start at your level and skip the senses you already know. You can retake it anytime from Settings.</p>
    <div class="actions" style="margin-top:16px">
      <button class="button" data-action="level-test-start">Start</button>
      <button class="button ghost" data-action="level-test-skip">Skip — start from B2_1</button>
    </div>
  </div>`);
}

/** Handles level-test actions from anywhere in the app; returns true when it handled one. */
export async function onLevelTestAction(action: string, target: HTMLElement): Promise<boolean> {
  if (action === 'level-test-start') {
    closeDialog();
    await startTest();
    return true;
  }
  if (action === 'level-test-skip') {
    closeDialog();
    app.applyLevelTestResult(DEFAULT_START_TIER, null);
    await app.persist();
    render();
    return true;
  }
  if (action === 'level-test-choose' && session && !session.chosen) {
    session.chosen = target.dataset.option ?? null;
    render();
    return true;
  }
  if (action === 'level-test-confidence' && session?.chosen) {
    const confidence = target.dataset.confidence as Confidence | undefined;
    if (!confidence || !CONFIDENCES.includes(confidence)) return true;
    const item = session.items[session.index]!;
    const answer: LevelTestAnswer = { correct: isCorrectChoice(item.question, session.chosen), confidence };
    (session.part === 1 ? session.part1Answers : session.part2Answers).push(answer);
    session.chosen = null;
    session.index++;
    if (session.index >= session.items.length) {
      if (session.part === 1) {
        const level = judgePart1(session.part1, session.part1Answers).level;
        session.part = 2;
        session.items = buildPart2(session.pool, level, session.part1, session.rand);
        session.index = 0;
      }
      if (session.part === 2 && session.index >= session.items.length) {
        session.result = scoreLevelTest(session.part1, session.part1Answers, session.part2Answers, session.items);
        app.applyLevelTestResult(session.result.startTier, session.result);
        await app.persist();
      }
    }
    render();
    return true;
  }
  if (action === 'level-test-done') {
    session = null;
    navigateTo('study');
    return true;
  }
  if (action === 'level-test-retake') {
    await startTest();
    return true;
  }
  return false;
}

export function renderLevelTest(main: HTMLElement): void {
  if (!session) {
    main.innerHTML = `<section class="panel"><h1>Level test</h1><p class="muted">18 multiple-choice questions. Your learning records are kept as they are; only where lessons start changes.</p><div class="actions"><button class="button" data-action="level-test-retake">Start</button></div></section>`;
    return;
  }
  if (session.result) {
    const r = session.result;
    main.innerHTML = `<section class="panel" data-testid="level-test-result">
      <span class="eyebrow muted">LEVEL TEST</span>
      <h1 style="margin-top:10px">Start from ${escapeHtml(r.startTier)}</h1>
      <p>Part 1: B2 ${r.part1CorrectByLevel.B2}/4 · C1 ${r.part1CorrectByLevel.C1}/4 · C2 ${r.part1CorrectByLevel.C2}/4 → ${escapeHtml(r.part1Level)}</p>
      <p>Part 2: ${r.part2Correct}/${session.part2Answers.length} at ${escapeHtml(r.part1Level)}</p>
      <p class="muted">Answers you were sure of count most; guesses count little.${r.adjustedFrom ? ` A confident wrong answer moved the start from ${escapeHtml(r.adjustedFrom)} to ${escapeHtml(r.startTier)}, so you review that range.` : ''}</p>
      <p class="muted">${app.skippedSenses.size} sense(s) before ${escapeHtml(r.startTier)} are skipped. Everything you already studied is kept.</p>
      <div class="actions"><button class="button" data-action="level-test-done">Go to lessons</button></div>
    </section>`;
    return;
  }
  const item = session.items[session.index];
  if (!item) {
    main.innerHTML = `<section class="panel"><p>No questions available right now.</p><button class="button" data-action="level-test-done">Go to lessons</button></section>`;
    return;
  }
  const q = item.question;
  const total = session.part === 1 ? session.part1.length : session.items.length;
  const chosen = session.chosen;
  main.innerHTML = `<section class="panel" data-testid="level-test-question">
    <span class="eyebrow muted">LEVEL TEST · PART ${session.part} · ${session.index + 1}/${total}</span>
    <p class="definition" style="margin-top:14px">${escapeHtml(q.prompt)}</p>
    <div class="mcq-options">${(q.options ?? []).map((o) => {
      let cls = 'mcq-option';
      if (chosen && o.id === chosen) cls += ' selected';
      return `<button class="${cls}" data-action="level-test-choose" data-option="${escapeHtml(o.id)}" ${chosen ? 'disabled' : ''}>${escapeHtml(o.label)}</button>`;
    }).join('')}</div>
    ${chosen
      ? `<p class="muted" style="margin-top:14px">How sure are you?</p>
    <div class="actions confidence-actions" data-testid="level-test-confidence">${CONFIDENCE_BUTTONS.map((b) => `<button class="button ${b.cls}" data-action="level-test-confidence" data-confidence="${b.value}">${b.label}</button>`).join('')}</div>`
      : ''}
  </section>`;
}
